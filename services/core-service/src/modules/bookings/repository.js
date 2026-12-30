import { ADMIN_CANCEL_REASON_LABELS, recordRefundEmail } from './refund-email.repository.js';
import { DomainError } from './errors.js';

function toIso(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

function mapBookingRow(row, seatLines = [], comboLines = []) {
  if (!row) return null;
  return {
    id: row.id,
    bookingCode: row.booking_code,
    holdId: row.hold_id,
    userId: row.user_id,
    guestName: row.guest_name,
    guestEmail: row.guest_email,
    guestPhone: row.guest_phone,
    showtimeId: row.showtime_id,
    showtimeStartAt: toIso(row.showtime_start_at),
    showtimeEndAt: toIso(row.showtime_end_at),
    status: row.status,
    refundStatus: row.refund_status,
    refundAttempt: Number(row.refund_attempt ?? 0),
    refundRequestedAt: toIso(row.refund_requested_at),
    refundNextRetryAt: toIso(row.refund_next_retry_at),
    refundReason: row.refund_reason,
    refundAmountVnd: row.refund_amount_vnd,
    refundId: row.refund_id,
    lastRefundError: row.last_refund_error,
    notificationStatus: row.notification_status,
    notificationRetryCount: Number(row.notification_retry_count ?? 0),
    notificationResendCount: Number(row.notification_resend_count ?? 0),
    notificationNextRetryAt: toIso(row.notification_next_retry_at),
    paymentId: row.payment_id,
    paymentUrl: row.payment_url,
    vnpayCheckoutIp: row.vnpay_checkout_ip ?? null,
    notificationId: row.notification_id,
    subtotalVnd: row.subtotal_vnd,
    totalVnd: row.total_vnd,
    expiresAt: toIso(row.expires_at),
    confirmedAt: toIso(row.confirmed_at),
    cancelledAt: toIso(row.cancelled_at),
    seatIds: seatLines.map((s) => s.seatId),
    seatLines,
    combos: comboLines,
  };
}

export function createPostgresBookingStore(db) {
  async function loadBookingLines(runner, bookingId) {
    const [seatRows, comboRows] = await Promise.all([
      runner('booking_seats')
        .select(
          'id',
          'seat_id as seatId',
          'seat_code_snapshot as seatCode',
          'seat_type_snapshot as seatType',
          'price_vnd as priceVnd',
          'pricing_rule_id as ruleId',
        )
        .where({ booking_id: bookingId })
        .orderBy('seat_id', 'asc'),
      runner('booking_combos')
        .select(
          'combo_id as comboId',
          'name_snapshot as name',
          'quantity',
          'unit_price_vnd as unitPriceVnd',
        )
        .where({ booking_id: bookingId })
        .orderBy('combo_id', 'asc'),
    ]);
    return { seatRows, comboRows };
  }

  function createTxHandle(trx) {
    return {
      getTransaction() {
        return trx;
      },

      async getClock() {
        const res = await trx.raw('SELECT clock_timestamp() AS now');
        return new Date(res.rows[0].now);
      },

      async findIdempotencyRecord(actorKey, operation, idempotencyKey) {
        return trx('idempotency_keys')
          .select(
            'request_hash as requestHash',
            'resource_id as resourceId',
            'status_code as statusCode',
          )
          .where({ actor_key: actorKey, operation, idempotency_key: idempotencyKey })
          .first();
      },

      async readHoldSummaryUnlocked(holdId) {
        const hold = await trx('seat_holds').where({ id: holdId }).first();
        if (!hold) return null;
        const items = await trx('seat_hold_items')
          .select('seat_id as seatId')
          .where({ hold_id: hold.id })
          .orderBy('seat_id', 'asc');
        return {
          id: hold.id,
          showtimeId: hold.showtime_id,
          actorType: hold.actor_type,
          userId: hold.user_id,
          holdKeyVersion: hold.hold_key_version,
          status: hold.status,
          expiresAt: toIso(hold.expires_at),
          seatIds: items.map((item) => item.seatId),
        };
      },

      async lockShowtimeScopeForHold(showtimeId) {
        const showtime = await trx('showtimes')
          .select(
            'id',
            'room_id as roomId',
            'cinema_id as cinemaId',
            'format',
            'start_at as startAt',
            'end_at as endAt',
            'status',
          )
          .where({ id: showtimeId })
          .first();
        if (!showtime) return null;

        await trx('rooms').select('id').where({ id: showtime.roomId }).forShare();
        const locked = await trx('showtimes')
          .select(
            'id',
            'room_id as roomId',
            'cinema_id as cinemaId',
            'format',
            'start_at as startAt',
            'end_at as endAt',
            'status',
          )
          .where({ id: showtimeId })
          .forShare()
          .first();
        if (!locked) return null;
        if (locked.roomId !== showtime.roomId) {
          throw new DomainError(
            409,
            'SEAT_CONFLICT',
            'Showtime room changed concurrently, please retry',
          );
        }
        return { ...locked, startAt: toIso(locked.startAt), endAt: toIso(locked.endAt) };
      },

      async lockShowtimeSeats(showtimeId, seatIds) {
        if (!seatIds || seatIds.length === 0) return [];
        const rows = await trx('showtime_seats')
          .select(
            'id',
            'showtime_id as showtimeId',
            'seat_id as seatId',
            'status',
            'current_hold_id as currentHoldId',
            'hold_expires_at as holdExpiresAt',
            'current_booking_id as currentBookingId',
          )
          .where({ showtime_id: showtimeId })
          .whereIn('seat_id', seatIds)
          .orderBy('id', 'asc')
          .forUpdate();
        return rows.map((r) => ({ ...r, holdExpiresAt: toIso(r.holdExpiresAt) }));
      },

      async lockHoldForUpdate(holdId) {
        const hold = await trx('seat_holds').where({ id: holdId }).forUpdate().first();
        if (!hold) return null;
        const items = await trx('seat_hold_items')
          .select('seat_id as seatId')
          .where({ hold_id: hold.id })
          .orderBy('seat_id', 'asc');
        return {
          id: hold.id,
          showtimeId: hold.showtime_id,
          actorType: hold.actor_type,
          userId: hold.user_id,
          holdKeyVersion: hold.hold_key_version,
          status: hold.status,
          expiresAt: toIso(hold.expires_at),
          seatIds: items.map((item) => item.seatId),
        };
      },

      async expireHoldAndReleaseSeatsCas({ showtimeId, holdId, seatIds, now }) {
        await trx('seat_holds')
          .where({ id: holdId, status: 'ACTIVE' })
          .update({ status: 'EXPIRED', updated_at: now });

        if (seatIds.length > 0) {
          await trx('showtime_seats')
            .where({ showtime_id: showtimeId, status: 'HELD', current_hold_id: holdId })
            .whereIn('seat_id', seatIds)
            .update({
              status: 'AVAILABLE',
              current_hold_id: null,
              hold_expires_at: null,
              updated_at: now,
            });
        }
      },

      async createPendingBooking({
        bookingId,
        bookingCode,
        holdId,
        userId,
        guestName,
        guestEmail,
        guestPhone,
        showtimeId,
        showtimeStartAt,
        showtimeEndAt,
        expiresAt,
        subtotalVnd,
        totalVnd,
        vnpayCheckoutIp,
        seatLines,
        comboLines,
        actorKey,
        idempotencyKey,
        requestHash,
        now,
      }) {
        await trx('seat_holds')
          .where({ id: holdId, status: 'ACTIVE' })
          .update({ status: 'CONVERTED', updated_at: now });

        const [inserted] = await trx('bookings')
          .insert({
            id: bookingId,
            booking_code: bookingCode,
            hold_id: holdId,
            user_id: userId,
            guest_name: guestName,
            guest_email: guestEmail,
            guest_phone: guestPhone,
            showtime_id: showtimeId,
            showtime_start_at: showtimeStartAt,
            showtime_end_at: showtimeEndAt,
            status: 'PENDING_PAYMENT',
            refund_status: 'NONE',
            refund_attempt: 0,
            notification_status: 'NONE',
            subtotal_vnd: subtotalVnd,
            total_vnd: totalVnd,
            vnpay_checkout_ip: vnpayCheckoutIp,
            expires_at: expiresAt,
            created_at: now,
            updated_at: now,
          })
          .returning('*');

        await trx('booking_seats').insert(
          seatLines.map((line) => ({
            booking_id: bookingId,
            showtime_id: showtimeId,
            seat_id: line.seatId,
            seat_code_snapshot: line.seatCode,
            seat_type_snapshot: line.seatType,
            price_vnd: line.priceVnd,
            pricing_rule_id: line.ruleId,
          })),
        );

        if (comboLines.length > 0) {
          await trx('booking_combos').insert(
            comboLines.map((combo) => ({
              booking_id: bookingId,
              combo_id: combo.comboId,
              name_snapshot: combo.name,
              quantity: combo.quantity,
              unit_price_vnd: combo.unitPriceVnd,
            })),
          );
        }

        await trx('idempotency_keys').insert({
          actor_key: actorKey,
          operation: 'CREATE_BOOKING',
          idempotency_key: idempotencyKey,
          request_hash: requestHash,
          resource_id: bookingId,
          status_code: 201,
          created_at: now,
          expires_at: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
        });

        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'BOOKING_CREATED',
          payload: JSON.stringify({ bookingCode, totalVnd }),
          created_at: now,
        });

        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(inserted, seatRows, comboRows);
      },

      async readBookingWithLines(bookingId) {
        const row = await trx('bookings').where({ id: bookingId }).first();
        if (!row) return null;
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(row, seatRows, comboRows);
      },

      async readBookingSummaryUnlocked(bookingId) {
        return this.readBookingWithLines(bookingId);
      },

      async findBookingSummaryByCodeUnlocked(bookingCode) {
        const row = await trx('bookings').where({ booking_code: bookingCode }).first();
        if (!row) return null;
        const { seatRows, comboRows } = await loadBookingLines(trx, row.id);
        return mapBookingRow(row, seatRows, comboRows);
      },

      async lockBookingForUpdate(bookingId) {
        const row = await trx('bookings').where({ id: bookingId }).forUpdate().first();
        if (!row) return null;
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(row, seatRows, comboRows);
      },

      async lockTicketsByBookingForUpdate(bookingId) {
        return trx('tickets')
          .select('id', 'ticket_code as ticketCode', 'status')
          .where({ booking_id: bookingId })
          .orderBy('id', 'asc')
          .forUpdate();
      },

      async backfillBookingPaymentCoalesce({ bookingId, paymentId, paymentUrl }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            payment_id: trx.raw('COALESCE(payment_id, ?)', [paymentId]),
            payment_url: trx.raw('COALESCE(payment_url, ?)', [paymentUrl]),
            vnpay_checkout_ip: null,
            updated_at: trx.raw('clock_timestamp()'),
          })
          .returning('*');
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async scheduleRefundSync(id, at) {
        await trx('bookings').where({ id }).update({ refund_sync_at: at });
      },
      async insertBookingEvent({ bookingId, ticketId, eventType, payload, createdAt }) {
        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: ticketId,
          event_type: eventType,
          payload: JSON.stringify(payload ?? {}),
          created_at: createdAt,
        });
      },

      async insertWebhookEventIfNew({
        eventId,
        bookingId,
        paymentId,
        bookingReference,
        amountVnd,
        eventType,
        payload,
      }) {
        const inserted = await trx('payment_webhook_events')
          .insert({
            event_id: eventId,
            booking_id: bookingId,
            payment_id: paymentId,
            booking_reference: bookingReference,
            amount_vnd: amountVnd,
            event_type: eventType,
            payload: JSON.stringify(payload),
          })
          .onConflict('event_id')
          .ignore()
          .returning('id');
        return inserted.length > 0;
      },

      async markBookingPaymentFailedAndReleaseSeatsCas({
        bookingId,
        holdId,
        showtimeId,
        seatIds,
        now,
      }) {
        await trx('bookings')
          .where({ id: bookingId, status: 'PENDING_PAYMENT' })
          .update({ status: 'PAYMENT_FAILED', vnpay_checkout_ip: null, updated_at: now });
        await trx('seat_holds')
          .where({ id: holdId })
          .whereIn('status', ['ACTIVE', 'CONVERTED'])
          .update({ status: 'EXPIRED', updated_at: now });
        if (seatIds.length > 0) {
          await trx('showtime_seats')
            .where({ showtime_id: showtimeId, status: 'HELD', current_hold_id: holdId })
            .whereIn('seat_id', seatIds)
            .update({
              status: 'AVAILABLE',
              current_hold_id: null,
              hold_expires_at: null,
              updated_at: now,
            });
        }
        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'BOOKING_PAYMENT_FAILED',
          payload: JSON.stringify({ holdId }),
          created_at: now,
        });
      },

      async confirmBookingBookSeatsAndIssueTickets({
        bookingId,
        showtimeId,
        seatIds,
        tickets,
        notificationNextRetryAt,
        now,
      }) {
        await trx('bookings').where({ id: bookingId }).update({
          status: 'CONFIRMED',
          vnpay_checkout_ip: null,
          confirmed_at: now,
          notification_status: 'NONE',
          notification_next_retry_at: notificationNextRetryAt,
          updated_at: now,
        });

        await trx('showtime_seats')
          .where({ showtime_id: showtimeId })
          .whereIn('seat_id', seatIds)
          .update({
            status: 'BOOKED',
            current_booking_id: bookingId,
            current_hold_id: null,
            hold_expires_at: null,
            updated_at: now,
          });

        await trx('tickets').insert(
          tickets.map((t) => ({
            id: t.id,
            booking_id: t.bookingId,
            booking_seat_id: t.bookingSeatId,
            showtime_id: t.showtimeId,
            ticket_code: t.ticketCode,
            qr_token_hash: t.qrTokenHash,
            qr_key_version: t.qrKeyVersion,
            status: 'VALID',
            created_at: now,
          })),
        );

        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'BOOKING_CONFIRMED',
          payload: JSON.stringify({ ticketCount: tickets.length }),
          created_at: now,
        });
      },

      async markLatePaymentRefundPending({
        bookingId,
        holdId,
        showtimeId,
        seatIds,
        wasPendingPayment,
        nextBookingStatus,
        refundAttempt,
        refundNextRetryAt,
        now,
      }) {
        await trx('bookings').where({ id: bookingId }).update({
          status: nextBookingStatus,
          vnpay_checkout_ip: null,
          refund_status: 'PENDING',
          refund_attempt: refundAttempt,
          refund_requested_at: now,
          refund_next_retry_at: refundNextRetryAt,
          refund_reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
          updated_at: now,
        });

        if (wasPendingPayment) {
          await trx('seat_holds')
            .where({ id: holdId })
            .whereIn('status', ['ACTIVE', 'CONVERTED'])
            .update({ status: 'EXPIRED', updated_at: now });

          if (seatIds.length > 0) {
            await trx('showtime_seats')
              .where({ showtime_id: showtimeId, status: 'HELD', current_hold_id: holdId })
              .whereIn('seat_id', seatIds)
              .update({
                status: 'AVAILABLE',
                current_hold_id: null,
                hold_expires_at: null,
                updated_at: now,
              });
          }
        }

        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'LATE_PAYMENT_REFUND_QUEUED',
          payload: JSON.stringify({ refundAttempt, nextBookingStatus }),
          created_at: now,
        });
      },

      async flagBookingManualReviewAnomaly({
        bookingId,
        refundReason,
        refundAmountVnd,
        lastError,
        now,
      }) {
        await trx('bookings').where({ id: bookingId }).update({
          refund_status: 'MANUAL_REVIEW',
          refund_reason: refundReason,
          refund_amount_vnd: refundAmountVnd,
          refund_next_retry_at: null,
          last_refund_error: lastError,
          updated_at: now,
        });
      },

      async claimConfirmedBookingRefund({
        bookingId,
        refundAttempt,
        refundReason,
        nextRetryAt,
        adminActor,
        adminReason,
        now,
      }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            refund_status: 'PENDING',
            refund_attempt: refundAttempt,
            refund_requested_at: now,
            refund_next_retry_at: nextRetryAt,
            refund_reason: refundReason,
            last_refund_error: null,
            updated_at: now,
          })
          .returning('*');

        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'REFUND_REQUESTED',
          payload: JSON.stringify({
            refundAttempt,
            refundReason,
            ...(adminActor ? { adminUserId: adminActor.id, adminReason } : {}),
          }),
          created_at: now,
        });

        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async claimLateBookingRefund({ bookingId, refundAttempt, nextRetryAt, now }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            refund_status: 'PENDING',
            refund_attempt: refundAttempt,
            refund_requested_at: now,
            refund_next_retry_at: nextRetryAt,
            last_refund_error: null,
            updated_at: now,
          })
          .returning('*');
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async updateBookingRefundSchedule({ bookingId, nextRetryAt, lastError, now }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            refund_next_retry_at: nextRetryAt,
            last_refund_error: lastError ?? null,
            updated_at: now,
          })
          .returning('*');
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async completeConfirmedBookingRefund({
        method,
        bookingId,
        showtimeId,
        seatIds,
        refundId,
        refundedAmountVnd,
        refundedAt,
        cancelReasonLabel = null,
        now,
      }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            status: 'CANCELLED',
            ...(method && { refund_method: method }),
            refund_status: 'SUCCEEDED',
            refund_next_retry_at: null,
            refund_id: refundId,
            refund_amount_vnd: refundedAmountVnd,
            cancelled_at: now,
            last_refund_error: null,
            updated_at: now,
          })
          .returning('*');

        if (seatIds.length > 0) {
          await trx('showtime_seats')
            .where({ showtime_id: showtimeId, status: 'BOOKED', current_booking_id: bookingId })
            .whereIn('seat_id', seatIds)
            .update({
              status: 'AVAILABLE',
              current_booking_id: null,
              updated_at: now,
            });
        }

        let resolvedReasonLabel = cancelReasonLabel;
        if (!resolvedReasonLabel) {
          const reqEvent = await trx('booking_events')
            .where({ booking_id: bookingId, event_type: 'REFUND_REQUESTED' })
            .orderBy('created_at', 'desc')
            .first('payload');
          const parsed =
            typeof reqEvent?.payload === 'string'
              ? JSON.parse(reqEvent.payload)
              : reqEvent?.payload;
          if (parsed?.adminReason && ADMIN_CANCEL_REASON_LABELS[parsed.adminReason]) {
            resolvedReasonLabel = ADMIN_CANCEL_REASON_LABELS[parsed.adminReason];
          } else if (
            parsed?.refundReason === 'CUSTOMER_CANCELLED_BEFORE_CUTOFF' ||
            updated.refund_reason === 'CUSTOMER_CANCELLED_BEFORE_CUTOFF'
          ) {
            resolvedReasonLabel = ADMIN_CANCEL_REASON_LABELS.CUSTOMER_REQUEST;
          }
        }

        await recordRefundEmail(trx, updated, 'BOOKING_CANCELLED', refundedAt, now, {
          reasonLabel: resolvedReasonLabel,
        });
        await trx('tickets').where({ booking_id: bookingId }).update({ status: 'CANCELLED' });
        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'BOOKING_CANCELLED',
          payload: JSON.stringify({ refundId, refundedAmountVnd }),
          created_at: now,
        });

        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async recordRefundRejectedEmail({
        bookingId,
        refundId,
        reasonLabel = null,
        rejectedAt,
        now,
      }) {
        const booking = await trx('bookings').where({ id: bookingId }).first('*');
        if (!booking || !refundId) return;
        await recordRefundEmail(trx, booking, 'REFUND_REJECTED', rejectedAt, now, {
          refundId,
          reasonLabel,
          amountVnd: booking.total_vnd,
        });
      },

      async recordCancellationReceivedEmail({
        bookingId,
        refundId,
        reasonLabel = null,
        requestedAt,
        now,
      }) {
        const booking = await trx('bookings').where({ id: bookingId }).first('*');
        if (!booking || !refundId) return;
        await recordRefundEmail(trx, booking, 'CANCELLATION_RECEIVED', requestedAt, now, {
          refundId,
          reasonLabel,
          amountVnd: booking.total_vnd,
        });
      },

      async completeNonConfirmedBookingRefund({
        bookingId,
        refundId,
        refundedAmountVnd,
        refundedAt,
        now,
      }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            refund_status: 'SUCCEEDED',
            refund_next_retry_at: null,
            refund_id: refundId,
            refund_amount_vnd: refundedAmountVnd,
            last_refund_error: null,
            updated_at: now,
          })
          .returning('*');

        await recordRefundEmail(trx, updated, 'LATE_PAYMENT_REFUNDED', refundedAt, now);
        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'LATE_REFUND_SUCCEEDED',
          payload: JSON.stringify({ refundId }),
          created_at: now,
        });

        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async markBookingRefundFailed({ bookingId, errorCode, nextRetryAt, now }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            refund_status: 'FAILED',
            refund_next_retry_at: nextRetryAt,
            last_refund_error: errorCode,
            updated_at: now,
          })
          .returning('*');
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async markBookingRefundManualReview({ bookingId, errorCode, now }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            refund_status: 'MANUAL_REVIEW',
            refund_next_retry_at: null,
            last_refund_error: errorCode,
            updated_at: now,
          })
          .returning('*');
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async incrementBookingNotificationResendCount({ bookingId, expectedCount, now }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId, notification_resend_count: expectedCount })
          .update({
            notification_resend_count: expectedCount + 1,
            updated_at: now,
          })
          .returning('*');
        if (!updated) return null;
        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        return mapBookingRow(updated, seatRows, comboRows);
      },

      async expirePendingBookingAndHoldCas({ bookingId, holdId, showtimeId, seatIds, now }) {
        await trx('bookings')
          .where({ id: bookingId, status: 'PENDING_PAYMENT' })
          .update({ status: 'EXPIRED', vnpay_checkout_ip: null, updated_at: now });
        await trx('seat_holds')
          .where({ id: holdId })
          .whereIn('status', ['ACTIVE', 'CONVERTED'])
          .update({ status: 'EXPIRED', updated_at: now });

        if (seatIds.length > 0) {
          await trx('showtime_seats')
            .where({ showtime_id: showtimeId, status: 'HELD', current_hold_id: holdId })
            .whereIn('seat_id', seatIds)
            .update({
              status: 'AVAILABLE',
              current_hold_id: null,
              hold_expires_at: null,
              updated_at: now,
            });
        }
      },

      async updateBookingNotificationState({
        bookingId,
        notificationStatus,
        notificationRetryCount,
        notificationNextRetryAt,
        notificationId,
        now,
      }) {
        const query = trx('bookings')
          .where({ id: bookingId, status: 'CONFIRMED' })
          .whereIn('notification_status', ['NONE', 'FAILED']);

        await query.update({
          notification_status: notificationStatus,
          notification_retry_count: notificationRetryCount,
          notification_next_retry_at: notificationNextRetryAt,
          notification_id: notificationId,
          updated_at: now,
        });
      },

      async saveBookingTicketEmailSnapshot(bookingId, snapshot, now) {
        if (!snapshot || !snapshot.bookingCode || !Array.isArray(snapshot.tickets)) {
          return;
        }
        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'BOOKING_TICKETS_EMAIL_SNAPSHOT',
          payload: JSON.stringify({
            bookingCode: snapshot.bookingCode,
            recipientEmail: snapshot.recipientEmail,
            recipientName: snapshot.recipientName,
            movieTitle: snapshot.movieTitle,
            ...(typeof snapshot.posterUrl === 'string' && snapshot.posterUrl.trim()
              ? { posterUrl: snapshot.posterUrl.trim() }
              : {}),
            ...(typeof snapshot.backdropUrl === 'string' && snapshot.backdropUrl.trim()
              ? { backdropUrl: snapshot.backdropUrl.trim() }
              : {}),
            cinemaName: snapshot.cinemaName,
            roomName: snapshot.roomName,
            showtimeStartIso: snapshot.showtimeStartIso,
            ...(typeof snapshot.showtimeEndIso === 'string' && snapshot.showtimeEndIso.trim()
              ? { showtimeEndIso: snapshot.showtimeEndIso.trim() }
              : {}),
            seats: snapshot.seats,
            combos: snapshot.combos,
            totalVnd: snapshot.totalVnd,
            tickets: snapshot.tickets.map((t) => ({
              id: t.id ?? t.ticketId,
              ticketCode: t.ticketCode,
              seatCode: t.seatCode,
              qrKeyVersion: Number(t.qrKeyVersion ?? 1),
            })),
          }),
          created_at: now,
        });
      },

      // Retry retrieval strictly reads the immutable BOOKING_TICKETS_EMAIL_SNAPSHOT
      // and never silently rebuilds a mutable payload under the same idempotency key.
      async readBookingTicketEmailSnapshot(bookingId) {
        const persisted = await trx('booking_events')
          .select('payload')
          .where({ booking_id: bookingId, event_type: 'BOOKING_TICKETS_EMAIL_SNAPSHOT' })
          .orderBy('created_at', 'asc')
          .first();
        if (!persisted?.payload) {
          return null;
        }
        let parsedPayload;
        try {
          parsedPayload =
            typeof persisted.payload === 'string'
              ? JSON.parse(persisted.payload)
              : persisted.payload;
        } catch {
          return null;
        }
        if (
          !parsedPayload ||
          typeof parsedPayload !== 'object' ||
          !parsedPayload.bookingCode ||
          !parsedPayload.recipientEmail ||
          !parsedPayload.recipientName ||
          !Array.isArray(parsedPayload.tickets) ||
          parsedPayload.tickets.length === 0
        ) {
          return null;
        }

        const persistedTicketRows = await trx('tickets')
          .select('id', 'qr_token_hash as qrTokenHash', 'qr_key_version as qrKeyVersion')
          .where({ booking_id: bookingId });
        const ticketMetaById = new Map(persistedTicketRows.map((row) => [row.id, row]));
        return {
          bookingId,
          ...parsedPayload,
          tickets: parsedPayload.tickets.map((t) => {
            const id = t.id ?? t.ticketId;
            const dbRow = ticketMetaById.get(id);
            return {
              id,
              ticketCode: t.ticketCode,
              seatCode: t.seatCode,
              qrKeyVersion: Number(dbRow?.qrKeyVersion ?? t.qrKeyVersion ?? 1),
              qrTokenHash: dbRow?.qrTokenHash ?? t.qrTokenHash ?? null,
            };
          }),
        };
      },

      // Initial snapshot creation at booking confirmation time only.
      async buildInitialBookingTicketEmailSnapshot(bookingId) {
        const row = await trx('bookings as b')
          .join('showtimes as st', 'st.id', 'b.showtime_id')
          .join('movies as m', 'm.id', 'st.movie_id')
          .join('cinemas as c', 'c.id', 'st.cinema_id')
          .join('rooms as r', 'r.id', 'st.room_id')
          .leftJoin('users as u', 'u.id', 'b.user_id')
          .select(
            'b.id',
            'b.booking_code as bookingCode',
            'b.guest_email as guestEmail',
            'b.guest_name as guestName',
            'u.email as userEmail',
            'u.full_name as userName',
            'b.showtime_start_at as showtimeStartAt',
            'b.showtime_end_at as showtimeEndAt',
            'b.total_vnd as totalVnd',
            'm.title as movieTitle',
            'm.poster_url as posterUrl',
            'm.backdrop_url as backdropUrl',
            'c.name as cinemaName',
            'r.name as roomName',
          )
          .where('b.id', bookingId)
          .first();
        if (!row) return null;

        const { seatRows, comboRows } = await loadBookingLines(trx, bookingId);
        const ticketRows = await trx('tickets as t')
          .join('booking_seats as bs', 'bs.id', 't.booking_seat_id')
          .select(
            't.id',
            't.ticket_code as ticketCode',
            't.qr_key_version as qrKeyVersion',
            't.qr_token_hash as qrTokenHash',
            'bs.seat_code_snapshot as seatCode',
          )
          .where('t.booking_id', bookingId)
          .orderBy([
            { column: 'bs.seat_code_snapshot', order: 'asc' },
            { column: 't.id', order: 'asc' },
          ]);

        return {
          bookingId: row.id,
          bookingCode: row.bookingCode,
          recipientEmail: row.userEmail ?? row.guestEmail,
          recipientName: row.userName ?? row.guestName,
          movieTitle: row.movieTitle,
          posterUrl:
            typeof row.posterUrl === 'string' && row.posterUrl.trim() ? row.posterUrl.trim() : null,
          backdropUrl:
            typeof row.backdropUrl === 'string' && row.backdropUrl.trim()
              ? row.backdropUrl.trim()
              : null,
          cinemaName: row.cinemaName,
          roomName: row.roomName,
          showtimeStartIso: toIso(row.showtimeStartAt),
          showtimeEndIso: toIso(row.showtimeEndAt),
          seats: [...seatRows.map((s) => s.seatCode)].sort(),
          combos: comboRows.map((c) => ({ name: c.name, quantity: c.quantity })),
          totalVnd: row.totalVnd,
          tickets: ticketRows,
        };
      },
    };
  }

  return {
    async findExpiredPendingBookingIds(limit) {
      const rows = await db('bookings')
        .select('id')
        .where({ status: 'PENDING_PAYMENT' })
        .andWhereRaw('expires_at <= clock_timestamp()')
        .orderBy('expires_at', 'asc')
        .limit(limit);
      return rows.map((r) => r.id);
    },

    async findExpiredActiveHoldIds(limit) {
      const rows = await db('seat_holds')
        .select('id')
        .where({ status: 'ACTIVE' })
        .andWhereRaw('expires_at <= clock_timestamp()')
        .orderBy('expires_at', 'asc')
        .limit(limit);
      return rows.map((r) => r.id);
    },

    async claimReviewSync(limit) {
      return db.transaction(async (trx) => {
        const ids = await trx('bookings')
          .where({ refund_status: 'MANUAL_REVIEW' })
          .where('refund_sync_at', '<=', trx.fn.now())
          .orderBy('refund_sync_at')
          .limit(limit)
          .forUpdate()
          .skipLocked()
          .pluck('id');
        if (ids.length)
          await trx('bookings')
            .whereIn('id', ids)
            .update({ refund_sync_at: trx.raw("clock_timestamp() + interval '60 seconds'") });
        return ids;
      });
    },
    async findRefundRetryCandidateIds(limit) {
      const rows = await db('bookings')
        .select('id')
        .whereNotNull('refund_next_retry_at')
        .andWhereRaw('refund_next_retry_at <= clock_timestamp()')
        .orderBy('refund_next_retry_at', 'asc')
        .limit(limit);
      return rows.map((r) => r.id);
    },

    async findNotificationRetryCandidateIds(limit) {
      const rows = await db('bookings')
        .select('id')
        .whereNotNull('notification_next_retry_at')
        .andWhereRaw('notification_next_retry_at <= clock_timestamp()')
        .orderBy('notification_next_retry_at', 'asc')
        .limit(limit);
      return rows.map((r) => r.id);
    },

    withTransaction(callback) {
      return db.transaction((trx) => callback(createTxHandle(trx)));
    },
  };
}
