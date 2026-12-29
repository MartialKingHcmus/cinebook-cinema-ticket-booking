import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { DomainError } from './errors.js';
import { generateBookingCode, hashCreateBookingRequest, verifyHoldToken } from './crypto.js';
import { evaluateCheckoutPricing } from './pricing.js';

export const VNPAY_MIN_VND = 5_000;
const MAX_LOCK_SET_RETRIES = 2;

class RetryLockSetChangedError extends Error {}

function sameIdSet(left, right) {
  if (left.length !== right.length) return false;
  const setLeft = new Set(left);
  return right.every((id) => setLeft.has(id));
}

function assertActorOwnsHold(hold, { userId, holdToken }, holdSecret) {
  if (!hold) {
    throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
  }
  if (hold.actorType === 'CUSTOMER') {
    if (!userId || userId !== hold.userId) {
      throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
    }
    return;
  }
  if (userId || !verifyHoldToken(holdToken, hold.id, hold.holdKeyVersion ?? 1, holdSecret)) {
    throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
  }
}

function formatCheckoutResponse(booking) {
  const rawSeats = booking.seats ?? booking.seatLines ?? [];
  const rawCombos = booking.combos ?? [];
  return {
    bookingId: booking.id,
    bookingCode: booking.bookingCode,
    status: booking.status,
    showtimeId: booking.showtimeId,
    seats: rawSeats.map((seat) => ({
      seatId: seat.seatId,
      seatCode: seat.seatCode,
      seatType: seat.seatType,
      priceVnd: seat.priceVnd,
    })),
    combos: rawCombos.map((combo) => ({
      comboId: combo.comboId,
      name: combo.name,
      quantity: combo.quantity,
      unitPriceVnd: combo.unitPriceVnd,
    })),
    subtotalVnd: booking.subtotalVnd,
    totalVnd: booking.totalVnd,
    expiresAt: booking.expiresAt,
    payment: booking.paymentId
      ? {
          paymentId: booking.paymentId,
          paymentUrl: booking.paymentUrl,
        }
      : null,
  };
}

function isIdempotencyUniqueViolation(error) {
  const code = error?.code ?? error?.cause?.code;
  if (code !== '23505') return false;
  const constraint = error?.constraint ?? error?.cause?.constraint ?? '';
  return (
    !constraint ||
    constraint === 'uq_idempotency_actor_op_key' ||
    constraint.includes('idempotency')
  );
}

function normalizeCustomerIp(rawIp) {
  const trimmed = typeof rawIp === 'string' ? rawIp.trim() : '';
  if (!trimmed) return '';
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

export function createCheckoutService({
  store,
  pricingProvider,
  enableVnpay = false,
  enableMockPayment = !enableVnpay,
  paymentClient,
  holdSecret,
  availabilityBus = null,
  onInternalError = () => {},
}) {
  const availableProviders = [
    ...(enableMockPayment ? ['MOCK'] : []),
    ...(enableVnpay ? ['VNPAY'] : []),
  ];
  const defaultProvider = enableMockPayment ? 'MOCK' : enableVnpay ? 'VNPAY' : null;

  function getPaymentOptions() {
    return {
      providers: [...availableProviders],
      defaultProvider,
    };
  }

  function resolvePaymentProvider(requestedProvider) {
    if (availableProviders.length === 0) {
      throw new DomainError(
        503,
        'PAYMENT_PROVIDER_UNAVAILABLE',
        'No payment providers are currently enabled',
      );
    }
    const provider = requestedProvider ?? defaultProvider;
    if (provider === 'VNPAY' && !enableVnpay) {
      throw new DomainError(
        422,
        'PAYMENT_PROVIDER_UNAVAILABLE',
        'VNPay Sandbox checkout is not enabled',
      );
    }
    if (provider === 'MOCK' && !enableMockPayment) {
      throw new DomainError(
        422,
        'PAYMENT_PROVIDER_UNAVAILABLE',
        'Mock payment checkout is not enabled',
      );
    }
    return provider;
  }
  async function initiatePaymentForBooking(booking) {
    let paymentResponse;
    try {
      paymentResponse = await paymentClient.createPayment(
        {
          ...(booking.vnpayCheckoutIp && {
            provider: 'VNPAY',
            customerIp: booking.vnpayCheckoutIp,
          }),
          bookingReference: booking.bookingCode,
          bookingId: booking.id,
          amountVnd: booking.totalVnd,
          currency: 'VND',
          expiresAt: booking.expiresAt,
          description: `Cinebook booking ${booking.bookingCode}`,
        },
        {
          idempotencyKey: `payment:booking:${booking.id}`,
        },
      );
    } catch (error) {
      if (error instanceof DomainError && error.status === 422) {
        throw error;
      }
      throw new DomainError(
        503,
        'PAYMENT_INITIATION_UNAVAILABLE',
        'Payment service temporarily unavailable; please retry with the same Idempotency-Key',
        {
          bookingCode: booking.bookingCode,
          expiresAt: booking.expiresAt,
        },
      );
    }

    const updated = await store.withTransaction(async (tx) => {
      const result = await tx.backfillBookingPaymentCoalesce({
        bookingId: booking.id,
        paymentId: paymentResponse.paymentId,
        paymentUrl: paymentResponse.paymentUrl,
      });

      if (result.paymentId !== paymentResponse.paymentId) {
        const now = await tx.getClock();
        await tx.insertBookingEvent({
          bookingId: booking.id,
          ticketId: null,
          eventType: 'PAYMENT_ID_MISMATCH_ON_INIT',
          payload: {
            expectedPaymentId: paymentResponse.paymentId,
            existingPaymentId: result.paymentId,
          },
          createdAt: now,
        });
      }

      return result;
    });

    return {
      ...booking,
      paymentId: updated.paymentId,
      paymentUrl: updated.paymentUrl,
    };
  }

  async function runCreateBookingAttempt({
    customerIp,
    holdId,
    acceptedTotalVnd,
    comboItems = [],
    contact,
    paymentProvider,
    idempotencyKey,
    userId,
    holdToken,
  }) {
    const normalizedCustomerIp = normalizeCustomerIp(customerIp);
    const requestHash = hashCreateBookingRequest({
      holdId,
      acceptedTotalVnd,
      comboItems,
      contact: userId ? null : contact,
      paymentProvider,
    });
    const actorKey = userId ? `customer:${userId}` : `guest:hold:${holdId}`;

    let txOutcome;
    try {
      txOutcome = await store.withTransaction(async (tx) => {
        const unlockedHold = await tx.readHoldSummaryUnlocked(holdId);
        assertActorOwnsHold(unlockedHold, { userId, holdToken }, holdSecret);

        if (
          !userId &&
          (!contact || !contact.guestName || !contact.guestEmail || !contact.guestPhone)
        ) {
          throw new DomainError(
            422,
            'VALIDATION_ERROR',
            'Guest contact (guestName, guestEmail, guestPhone) is required',
          );
        }

        const existingIdemp = await tx.findIdempotencyRecord(
          actorKey,
          'CREATE_BOOKING',
          idempotencyKey,
        );
        if (existingIdemp) {
          if (existingIdemp.requestHash !== requestHash) {
            throw new DomainError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Idempotency-Key already used with a different payload',
            );
          }
          const replayedBooking = await tx.readBookingWithLines(existingIdemp.resourceId);
          if (!replayedBooking) {
            throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
          }
          const now = await tx.getClock();
          const needsPaymentInit =
            replayedBooking.status === 'PENDING_PAYMENT' &&
            !replayedBooking.paymentId &&
            Date.parse(replayedBooking.expiresAt) > now.getTime();
          return { replayed: true, needsPaymentInit, booking: replayedBooking };
        }

        const showtime = await tx.lockShowtimeScopeForHold(unlockedHold.showtimeId);
        if (!showtime) {
          throw new DomainError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found');
        }

        const seatsToLock = [...unlockedHold.seatIds].sort();
        const lockedSeats = await tx.lockShowtimeSeats(unlockedHold.showtimeId, seatsToLock);
        const lockedHold = await tx.lockHoldForUpdate(holdId);
        assertActorOwnsHold(lockedHold, { userId, holdToken }, holdSecret);

        // Re-check idempotency after acquiring locks so concurrent identical requests replay cleanly.
        const lockedIdemp = await tx.findIdempotencyRecord(
          actorKey,
          'CREATE_BOOKING',
          idempotencyKey,
        );
        if (lockedIdemp) {
          if (lockedIdemp.requestHash !== requestHash) {
            throw new DomainError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Idempotency-Key already used with a different payload',
            );
          }
          const replayedBooking = await tx.readBookingWithLines(lockedIdemp.resourceId);
          if (!replayedBooking) {
            throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
          }
          const now = await tx.getClock();
          const needsPaymentInit =
            replayedBooking.status === 'PENDING_PAYMENT' &&
            !replayedBooking.paymentId &&
            Date.parse(replayedBooking.expiresAt) > now.getTime();
          return { replayed: true, needsPaymentInit, booking: replayedBooking };
        }

        if (!sameIdSet(lockedHold.seatIds, unlockedHold.seatIds)) {
          throw new RetryLockSetChangedError();
        }

        if (lockedHold.status === 'CONVERTED') {
          throw new DomainError(
            409,
            'HOLD_ALREADY_CONVERTED',
            'Seat hold has already been converted to a booking',
          );
        }

        const now = await tx.getClock();
        const isExpired =
          lockedHold.status === 'EXPIRED' || Date.parse(lockedHold.expiresAt) <= now.getTime();
        if (lockedHold.status === 'RELEASED' || isExpired) {
          let releasedSeatIds = [];
          if (lockedHold.status === 'ACTIVE') {
            await tx.expireHoldAndReleaseSeatsCas({
              showtimeId: lockedHold.showtimeId,
              holdId: lockedHold.id,
              seatIds: lockedHold.seatIds,
              now,
            });
            releasedSeatIds = lockedHold.seatIds;
          }
          // Commit cleanup first, then throw 409 HOLD_EXPIRED outside transaction.
          return {
            holdExpiredCleanup: true,
            showtimeId: lockedHold.showtimeId,
            releasedSeatIds,
            occurredAt: now,
          };
        }

        if (showtime.status !== 'on_sale' || Date.parse(showtime.startAt) <= now.getTime()) {
          throw new DomainError(409, 'SHOWTIME_NOT_SELLABLE', 'Showtime is not open for booking');
        }

        const seatStateById = new Map(lockedSeats.map((s) => [s.seatId, s]));
        const missingOwnership = lockedHold.seatIds.filter((seatId) => {
          const s = seatStateById.get(seatId);
          return !s || s.status !== 'HELD' || s.currentHoldId !== lockedHold.id;
        });
        if (missingOwnership.length > 0) {
          throw new DomainError(
            409,
            'SEAT_CONFLICT',
            'One or more held seats are no longer owned by this hold',
            { conflictSeatIds: missingOwnership },
          );
        }

        const quoteData = await pricingProvider.resolveCheckoutPricing({
          showtime,
          seatIds: lockedHold.seatIds,
          comboItems,
          atTime: now,
          trx: typeof tx.getTransaction === 'function' ? tx.getTransaction() : undefined,
        });

        let evaluated;
        try {
          evaluated = evaluateCheckoutPricing({
            seatQuotes: quoteData.seatQuotes,
            comboQuotes: quoteData.comboQuotes,
            acceptedTotalVnd,
          });
        } catch (error) {
          if (error instanceof DomainError && error.status === 500) {
            onInternalError(error, { holdId, showtimeId: showtime.id });
          }
          throw error;
        }

        const finalNow = await tx.getClock();
        if (Date.parse(lockedHold.expiresAt) <= finalNow.getTime()) {
          let releasedSeatIds = [];
          if (lockedHold.status === 'ACTIVE') {
            await tx.expireHoldAndReleaseSeatsCas({
              showtimeId: lockedHold.showtimeId,
              holdId: lockedHold.id,
              seatIds: lockedHold.seatIds,
              now: finalNow,
            });
            releasedSeatIds = lockedHold.seatIds;
          }
          return {
            holdExpiredCleanup: true,
            showtimeId: lockedHold.showtimeId,
            releasedSeatIds,
            occurredAt: finalNow,
          };
        }

        if (showtime.status !== 'on_sale' || Date.parse(showtime.startAt) <= finalNow.getTime()) {
          throw new DomainError(409, 'SHOWTIME_NOT_SELLABLE', 'Showtime is not open for booking');
        }

        const selectedProvider = resolvePaymentProvider(paymentProvider);
        if (selectedProvider === 'VNPAY' && evaluated.totalVnd < VNPAY_MIN_VND) {
          throw new DomainError(
            422,
            'VALIDATION_ERROR',
            `VNPay Sandbox requires a minimum total of ${VNPAY_MIN_VND} VND`,
            { minAmountVnd: VNPAY_MIN_VND, totalVnd: evaluated.totalVnd },
          );
        }
        if (selectedProvider === 'VNPAY' && !isIP(normalizedCustomerIp)) {
          throw new DomainError(
            503,
            'PAYMENT_INITIATION_UNAVAILABLE',
            'Customer IP unavailable for Sandbox checkout',
          );
        }

        const bookingId = randomUUID();
        const bookingCode = generateBookingCode();
        const created = await tx.createPendingBooking({
          bookingId,
          bookingCode,
          holdId: lockedHold.id,
          userId: userId ?? null,
          guestName: userId ? null : contact.guestName.trim(),
          guestEmail: userId ? null : contact.guestEmail.trim(),
          guestPhone: userId ? null : contact.guestPhone.trim(),
          showtimeId: showtime.id,
          showtimeStartAt: showtime.startAt,
          showtimeEndAt: showtime.endAt,
          expiresAt: lockedHold.expiresAt,
          subtotalVnd: evaluated.subtotalVnd,
          totalVnd: evaluated.totalVnd,
          vnpayCheckoutIp: selectedProvider === 'VNPAY' ? normalizedCustomerIp : null,
          seatLines: evaluated.seatLines,
          comboLines: evaluated.comboLines,
          actorKey,
          idempotencyKey,
          requestHash,
          now: finalNow,
        });

        return { replayed: false, needsPaymentInit: true, booking: created };
      });
    } catch (error) {
      if (!isIdempotencyUniqueViolation(error)) {
        throw error;
      }
      txOutcome = await store.withTransaction(async (tx) => {
        const existing = await tx.findIdempotencyRecord(actorKey, 'CREATE_BOOKING', idempotencyKey);
        if (!existing || existing.requestHash !== requestHash) {
          throw new DomainError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency-Key already used with a different payload',
          );
        }
        const replayedBooking = await tx.readBookingWithLines(existing.resourceId);
        if (!replayedBooking) {
          throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
        }
        const now = await tx.getClock();
        const needsPaymentInit =
          replayedBooking.status === 'PENDING_PAYMENT' &&
          !replayedBooking.paymentId &&
          Date.parse(replayedBooking.expiresAt) > now.getTime();
        return { replayed: true, needsPaymentInit, booking: replayedBooking };
      });
    }

    if (txOutcome.holdExpiredCleanup) {
      if (txOutcome.releasedSeatIds?.length > 0) {
        try {
          availabilityBus?.publishSeatAvailabilityChanged({
            showtimeId: txOutcome.showtimeId,
            reason: 'HOLD_EXPIRED',
            seatIds: txOutcome.releasedSeatIds,
            occurredAt: txOutcome.occurredAt,
          });
        } catch (err) {
          onInternalError('seat_availability_publish_failed', {
            reason: 'HOLD_EXPIRED',
            showtimeId: txOutcome.showtimeId,
            errorMessage: err?.message,
          });
        }
      }
      throw new DomainError(
        409,
        'HOLD_EXPIRED',
        'Seat hold has expired, please select seats again',
        { holdId },
      );
    }

    let finalBooking = txOutcome.booking;
    if (txOutcome.needsPaymentInit) {
      finalBooking = await initiatePaymentForBooking(finalBooking);
    }

    return {
      replayed: txOutcome.replayed,
      booking: formatCheckoutResponse(finalBooking),
    };
  }

  async function createBooking(params) {
    for (let attempt = 0; attempt <= MAX_LOCK_SET_RETRIES; attempt += 1) {
      try {
        return await runCreateBookingAttempt(params);
      } catch (error) {
        if (error instanceof RetryLockSetChangedError && attempt < MAX_LOCK_SET_RETRIES) {
          continue;
        }
        if (error instanceof RetryLockSetChangedError) {
          throw new DomainError(409, 'SEAT_CONFLICT', 'Hold changed concurrently, please retry');
        }
        throw error;
      }
    }
  }

  return { createBooking, getPaymentOptions };
}
