import { DomainError } from './errors.js';

const CANCEL_CUTOFF_MS = 2 * 60 * 60 * 1000;
const PENDING_RETRY_MIN_AGE_MS = 15 * 1000;
const REFUND_RETRY_DELAY_MS = 20 * 1000;
const DEFAULT_REFUND_SLA_MS = 5 * 60 * 1000;

function extractNormalizedRoles(actor) {
  const rawRoles = Array.isArray(actor?.roles) ? actor.roles : actor?.role ? [actor.role] : [];
  return new Set(rawRoles.map((role) => String(role).toUpperCase()));
}

function isValidRefundSuccess(response, expected) {
  return (
    response &&
    response.status === 'REFUNDED' &&
    typeof response.refundId === 'string' &&
    response.refundId.length > 0 &&
    response.paymentId === expected.paymentId &&
    response.bookingReference === expected.bookingReference &&
    response.amountVnd === expected.amountVnd
  );
}

export function createAdminBookingsService({
  repository,
  paymentClient,
  refundService = null,
  refundSlaMs = DEFAULT_REFUND_SLA_MS,
}) {
  if (!repository) {
    throw new TypeError('createAdminBookingsService requires a repository');
  }

  async function resolveOperationsScope(actor) {
    const roles = extractNormalizedRoles(actor);
    if (roles.has('ADMIN')) {
      return { isAdmin: true, scopedClusterIds: null };
    }
    if (!roles.has('MANAGER')) {
      throw new DomainError(403, 'FORBIDDEN', 'Manager or Admin role required');
    }

    let clusterIds = Array.isArray(actor?.clusterIds)
      ? actor.clusterIds.map((id) => String(id))
      : Array.isArray(actor?.cluster_ids)
        ? actor.cluster_ids.map((id) => String(id))
        : null;

    if (
      clusterIds === null &&
      actor?.id &&
      typeof repository.listManagerActiveClusterIds === 'function'
    ) {
      clusterIds = await repository.listManagerActiveClusterIds(actor.id);
    }

    return {
      isAdmin: false,
      scopedClusterIds: clusterIds ?? [],
    };
  }

  async function validateScopedResourceFilters({
    isAdmin,
    scopedClusterIds,
    cinemaId,
    showtimeId,
  }) {
    if (cinemaId) {
      const cinema = await repository.findCinemaScope(cinemaId);
      if (!cinema || (!isAdmin && !scopedClusterIds.includes(cinema.clusterId))) {
        throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
      }
    }
    if (showtimeId) {
      const showtime = await repository.findShowtimeScope(showtimeId);
      if (!showtime || (!isAdmin && !scopedClusterIds.includes(showtime.clusterId))) {
        throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Showtime not found');
      }
    }
  }

  async function executeStandaloneAdminCancel({ bookingId, actor, reason }) {
    if (!paymentClient) {
      throw new DomainError(
        503,
        'PAYMENT_INITIATION_UNAVAILABLE',
        'Payment client is unavailable for operational refund',
      );
    }

    const claim = await repository.withTransaction(async (tx) => {
      const unlocked = await tx.readBookingForCancelUnlocked(bookingId);
      if (!unlocked) {
        throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Booking not found');
      }

      const booking = await tx.lockBookingForUpdate(unlocked.id);
      const tickets = await tx.lockTicketsByBookingForUpdate(unlocked.id);
      const now = await tx.getClock();

      if (booking.status === 'CANCELLED' && booking.refundStatus === 'SUCCEEDED') {
        return { alreadyCancelled: true, booking };
      }

      if (booking.status !== 'CONFIRMED') {
        throw new DomainError(
          409,
          'BOOKING_NOT_CANCELLABLE',
          'Booking cannot be cancelled in its current state',
        );
      }

      if (tickets.some((ticket) => ticket.status === 'CHECKED_IN')) {
        throw new DomainError(
          409,
          'TICKET_ALREADY_CHECKED_IN',
          'Cannot cancel booking because one or more tickets are already checked in',
        );
      }

      if (booking.refundStatus === 'MANUAL_REVIEW') {
        throw new DomainError(409, 'REFUND_IN_PROGRESS', 'Refund is pending manual reconciliation');
      }

      if (booking.refundStatus === 'PENDING') {
        const requestedAtMs = booking.refundRequestedAt
          ? Date.parse(booking.refundRequestedAt)
          : now.getTime();
        if (now.getTime() - requestedAtMs < PENDING_RETRY_MIN_AGE_MS) {
          throw new DomainError(
            409,
            'REFUND_IN_PROGRESS',
            'Cancellation refund is already in progress',
          );
        }

        const rescheduled = await tx.updateBookingRefundSchedule({
          bookingId: booking.id,
          nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
          lastError: booking.lastRefundError,
          now,
        });
        return { alreadyCancelled: false, booking: rescheduled, seatIds: unlocked.seatIds };
      }

      const showtimeStartMs = Date.parse(booking.showtimeStartAt);
      if (showtimeStartMs - now.getTime() < CANCEL_CUTOFF_MS) {
        throw new DomainError(
          409,
          'CANCELLATION_CUTOFF_PASSED',
          'Bookings can only be cancelled at least 2 hours before showtime',
          { showtimeStartAt: booking.showtimeStartAt },
        );
      }

      const nextAttempt = (booking.refundAttempt ?? 0) + 1;
      const claimed = await tx.claimConfirmedBookingRefund({
        bookingId: booking.id,
        refundAttempt: nextAttempt,
        refundReason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
        nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
        adminActor: actor,
        adminReason: reason,
        now,
      });

      return { alreadyCancelled: false, booking: claimed, seatIds: unlocked.seatIds };
    });

    if (claim.alreadyCancelled) {
      return {
        statusCode: 200,
        data: {
          bookingCode: claim.booking.bookingCode,
          status: 'CANCELLED',
          refundStatus: 'SUCCEEDED',
          refundedAmountVnd: claim.booking.refundAmountVnd ?? claim.booking.totalVnd,
          cancelledAt: claim.booking.cancelledAt,
        },
      };
    }

    let resolvedPaymentId = claim.booking.paymentId;
    if (!resolvedPaymentId && typeof paymentClient.getPaymentByBookingReference === 'function') {
      const found = await paymentClient
        .getPaymentByBookingReference(claim.booking.bookingCode)
        .catch(() => null);
      if (found?.paymentId) {
        resolvedPaymentId = found.paymentId;
        await repository.withTransaction((tx) =>
          tx.backfillBookingPaymentCoalesce({
            bookingId: claim.booking.id,
            paymentId: found.paymentId,
            paymentUrl: found.paymentUrl ?? null,
          }),
        );
      }
    }

    if (!resolvedPaymentId) {
      await repository.withTransaction(async (tx) => {
        const booking = await tx.lockBookingForUpdate(claim.booking.id);
        if (
          !booking ||
          booking.refundAttempt !== claim.booking.refundAttempt ||
          booking.refundStatus !== 'PENDING'
        ) {
          return;
        }
        const now = await tx.getClock();
        const requestedAtMs = booking.refundRequestedAt
          ? Date.parse(booking.refundRequestedAt)
          : now.getTime();
        if (now.getTime() - requestedAtMs > refundSlaMs) {
          await tx.markBookingRefundManualReview({
            bookingId: booking.id,
            errorCode: 'PAYMENT_ID_UNAVAILABLE',
            now,
          });
        } else {
          await tx.updateBookingRefundSchedule({
            bookingId: booking.id,
            nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
            lastError: 'PAYMENT_ID_UNAVAILABLE',
            now,
          });
        }
      });

      return {
        statusCode: 202,
        data: {
          bookingCode: claim.booking.bookingCode,
          status: 'CONFIRMED',
          refundStatus: 'PENDING',
          message: 'Refund is being processed',
        },
      };
    }

    try {
      const refundResponse = await paymentClient.refundPayment(
        resolvedPaymentId,
        {
          bookingReference: claim.booking.bookingCode,
          amountVnd: claim.booking.totalVnd,
          reason: claim.booking.refundReason ?? 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
        },
        {
          idempotencyKey: `refund:booking:${claim.booking.id}:attempt-${claim.booking.refundAttempt}`,
        },
      );

      if (
        !isValidRefundSuccess(refundResponse, {
          paymentId: resolvedPaymentId,
          bookingReference: claim.booking.bookingCode,
          amountVnd: claim.booking.totalVnd,
        })
      ) {
        await repository.withTransaction(async (tx) => {
          const booking = await tx.lockBookingForUpdate(claim.booking.id);
          if (
            !booking ||
            booking.refundAttempt !== claim.booking.refundAttempt ||
            booking.refundStatus !== 'PENDING'
          ) {
            return;
          }
          const now = await tx.getClock();
          await tx.markBookingRefundManualReview({
            bookingId: booking.id,
            errorCode: 'INVALID_REFUND_RESPONSE',
            now,
          });
        });

        return {
          statusCode: 202,
          data: {
            bookingCode: claim.booking.bookingCode,
            status: 'CONFIRMED',
            refundStatus: 'MANUAL_REVIEW',
            message: 'Refund reconciliation is queued for manual review',
          },
        };
      }

      const completed = await repository.withTransaction(async (tx) => {
        const unlocked = await tx.readBookingForCancelUnlocked(claim.booking.id);
        if (!unlocked) return null;
        const seatIds = [...unlocked.seatIds].sort();
        await tx.lockShowtimeSeats(unlocked.showtimeId, seatIds);
        const booking = await tx.lockBookingForUpdate(claim.booking.id);
        await tx.lockTicketsByBookingForUpdate(claim.booking.id);
        if (
          !booking ||
          booking.refundAttempt !== claim.booking.refundAttempt ||
          booking.refundStatus === 'SUCCEEDED'
        ) {
          return booking;
        }
        const now = await tx.getClock();
        return tx.completeConfirmedBookingRefund({
          bookingId: booking.id,
          showtimeId: booking.showtimeId,
          seatIds,
          refundId: refundResponse.refundId,
          refundedAmountVnd: refundResponse.amountVnd,
          now,
        });
      });

      return {
        statusCode: 200,
        data: {
          bookingCode: completed.bookingCode,
          status: 'CANCELLED',
          refundStatus: 'SUCCEEDED',
          refundedAmountVnd: completed.refundAmountVnd ?? completed.totalVnd,
          cancelledAt: completed.cancelledAt,
        },
      };
    } catch (error) {
      const status = error?.status ?? 500;
      const code = error?.code ?? 'REFUND_TRANSPORT_ERROR';

      if (status === 409 && code === 'REFUND_REJECTED') {
        await repository.withTransaction(async (tx) => {
          const booking = await tx.lockBookingForUpdate(claim.booking.id);
          if (
            !booking ||
            booking.refundAttempt !== claim.booking.refundAttempt ||
            booking.refundStatus !== 'PENDING'
          ) {
            return;
          }
          const now = await tx.getClock();
          await tx.markBookingRefundFailed({
            bookingId: booking.id,
            errorCode: code,
            now,
          });
        });
        throw new DomainError(409, 'REFUND_REJECTED', 'Payment service rejected the refund');
      }

      const updatedStatus = await repository.withTransaction(async (tx) => {
        const booking = await tx.lockBookingForUpdate(claim.booking.id);
        if (
          !booking ||
          booking.refundAttempt !== claim.booking.refundAttempt ||
          booking.refundStatus !== 'PENDING'
        ) {
          return booking?.refundStatus ?? 'PENDING';
        }
        const now = await tx.getClock();
        const requestedAtMs = booking.refundRequestedAt
          ? Date.parse(booking.refundRequestedAt)
          : now.getTime();
        if (code === 'IDEMPOTENCY_CONFLICT' || now.getTime() - requestedAtMs > refundSlaMs) {
          await tx.markBookingRefundManualReview({
            bookingId: booking.id,
            errorCode: code,
            now,
          });
          return 'MANUAL_REVIEW';
        }
        await tx.updateBookingRefundSchedule({
          bookingId: booking.id,
          nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
          lastError: code,
          now,
        });
        return 'PENDING';
      });

      return {
        statusCode: 202,
        data: {
          bookingCode: claim.booking.bookingCode,
          status: 'CONFIRMED',
          refundStatus: updatedStatus,
          message: 'Refund is being processed',
        },
      };
    }
  }

  return {
    async listOperationsBookings(actor, query) {
      const { isAdmin, scopedClusterIds } = await resolveOperationsScope(actor);
      await validateScopedResourceFilters({
        isAdmin,
        scopedClusterIds,
        cinemaId: query.cinemaId,
        showtimeId: query.showtimeId,
      });

      const result = await repository.listOperationsBookings({
        scopedClusterIds,
        page: query.page,
        pageSize: query.pageSize,
        cinemaId: query.cinemaId,
        showtimeId: query.showtimeId,
        status: query.status,
        bookingCode: query.bookingCode,
        createdFrom: query.createdFrom,
        createdTo: query.createdTo,
      });

      return {
        ...result,
        page: query.page,
        pageSize: query.pageSize,
      };
    },

    async getOperationsBookingDetail(actor, bookingId) {
      const { isAdmin, scopedClusterIds } = await resolveOperationsScope(actor);
      const record = await repository.findOperationsBookingDetail(bookingId);
      if (!record || (!isAdmin && !scopedClusterIds.includes(record.clusterId))) {
        throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Booking not found');
      }
      return record.detail;
    },

    async cancelBookingAsAdmin(actor, bookingId, { reason }) {
      const roles = extractNormalizedRoles(actor);
      if (!roles.has('ADMIN')) {
        throw new DomainError(403, 'FORBIDDEN', 'Admin role required for operational cancellation');
      }

      if (refundService && typeof refundService.requestCancellation === 'function') {
        try {
          return await refundService.requestCancellation({
            bookingId,
            adminActor: actor,
            adminReason: reason,
          });
        } catch (error) {
          if (error?.code === 'BOOKING_NOT_FOUND') {
            throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Booking not found');
          }
          throw error;
        }
      }

      return executeStandaloneAdminCancel({ bookingId, actor, reason });
    },
  };
}
