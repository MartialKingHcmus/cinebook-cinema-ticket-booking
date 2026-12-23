function toIso(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapSummaryRow(row) {
  return {
    id: row.id,
    bookingCode: row.bookingCode,
    cinemaId: row.cinemaId,
    showtimeId: row.showtimeId,
    startAt: toIso(row.startAt),
    status: row.status,
    refundStatus: row.refundStatus,
    totalVnd: Number(row.totalVnd),
    createdAt: toIso(row.createdAt),
  };
}

export function createPostgresAdminBookingsRepository(database) {
  function createTxHandle(trx) {
    return {
      async getClock() {
        const res = await trx.raw('SELECT clock_timestamp() AS now');
        return new Date(res.rows[0].now);
      },

      async readBookingForCancelUnlocked(bookingId) {
        const row = await trx('bookings').where({ id: bookingId }).first();
        if (!row) return null;
        const seats = await trx('booking_seats')
          .select('seat_id as seatId')
          .where({ booking_id: row.id })
          .orderBy('seat_id', 'asc');
        return {
          id: row.id,
          bookingCode: row.booking_code,
          showtimeId: row.showtime_id,
          status: row.status,
          refundStatus: row.refund_status,
          refundAttempt: Number(row.refund_attempt ?? 0),
          seatIds: seats.map((s) => s.seatId),
        };
      },

      async lockShowtimeSeats(showtimeId, seatIds) {
        if (!seatIds || seatIds.length === 0) return [];
        return trx('showtime_seats')
          .where({ showtime_id: showtimeId })
          .whereIn('seat_id', seatIds)
          .orderBy('id', 'asc')
          .forUpdate();
      },

      async lockBookingForUpdate(bookingId) {
        const row = await trx('bookings').where({ id: bookingId }).forUpdate().first();
        if (!row) return null;
        return {
          id: row.id,
          bookingCode: row.booking_code,
          showtimeId: row.showtime_id,
          showtimeStartAt: toIso(row.showtime_start_at),
          status: row.status,
          refundStatus: row.refund_status,
          refundAttempt: Number(row.refund_attempt ?? 0),
          refundRequestedAt: toIso(row.refund_requested_at),
          refundNextRetryAt: toIso(row.refund_next_retry_at),
          refundReason: row.refund_reason,
          refundAmountVnd: row.refund_amount_vnd,
          lastRefundError: row.last_refund_error,
          paymentId: row.payment_id,
          paymentUrl: row.payment_url,
          totalVnd: Number(row.total_vnd),
          cancelledAt: toIso(row.cancelled_at),
        };
      },

      async lockTicketsByBookingForUpdate(bookingId) {
        return trx('tickets')
          .select('id', 'status')
          .where({ booking_id: bookingId })
          .orderBy('id', 'asc')
          .forUpdate();
      },

      async backfillBookingPaymentCoalesce({ bookingId, paymentId, paymentUrl }) {
        await trx('bookings')
          .where({ id: bookingId })
          .update({
            payment_id: trx.raw('COALESCE(payment_id, ?)', [paymentId]),
            payment_url: trx.raw('COALESCE(payment_url, ?)', [paymentUrl]),
            updated_at: trx.raw('clock_timestamp()'),
          });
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
        return {
          id: updated.id,
          bookingCode: updated.booking_code,
          status: updated.status,
          refundStatus: updated.refund_status,
          refundAttempt: Number(updated.refund_attempt ?? 0),
          refundReason: updated.refund_reason,
          paymentId: updated.payment_id,
          totalVnd: Number(updated.total_vnd),
        };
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
            adminUserId: adminActor.id,
            adminReason,
          }),
          created_at: now,
        });

        return {
          id: updated.id,
          bookingCode: updated.booking_code,
          status: updated.status,
          refundStatus: updated.refund_status,
          refundAttempt: Number(updated.refund_attempt ?? 0),
          refundReason: updated.refund_reason,
          paymentId: updated.payment_id,
          totalVnd: Number(updated.total_vnd),
        };
      },

      async completeConfirmedBookingRefund({
        bookingId,
        showtimeId,
        seatIds,
        refundId,
        refundedAmountVnd,
        now,
      }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            status: 'CANCELLED',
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

        await trx('tickets').where({ booking_id: bookingId }).update({ status: 'CANCELLED' });
        await trx('booking_events').insert({
          booking_id: bookingId,
          ticket_id: null,
          event_type: 'BOOKING_CANCELLED',
          payload: JSON.stringify({ refundId, refundedAmountVnd }),
          created_at: now,
        });

        return {
          id: updated.id,
          bookingCode: updated.booking_code,
          status: updated.status,
          refundStatus: updated.refund_status,
          refundAmountVnd: updated.refund_amount_vnd,
          cancelledAt: toIso(updated.cancelled_at),
          totalVnd: Number(updated.total_vnd),
        };
      },

      async markBookingRefundFailed({ bookingId, errorCode, now }) {
        const [updated] = await trx('bookings')
          .where({ id: bookingId })
          .update({
            refund_status: 'FAILED',
            refund_next_retry_at: null,
            last_refund_error: errorCode,
            updated_at: now,
          })
          .returning('*');
        return {
          id: updated.id,
          bookingCode: updated.booking_code,
          status: updated.status,
          refundStatus: updated.refund_status,
        };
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
        return {
          id: updated.id,
          bookingCode: updated.booking_code,
          status: updated.status,
          refundStatus: updated.refund_status,
        };
      },
    };
  }

  return {
    async listManagerActiveClusterIds(userId) {
      const rows = await database('user_cluster_assignments')
        .select('cluster_id as clusterId')
        .where({ user_id: userId, assignment_role: 'manager', active: true });
      return rows.map((row) => row.clusterId);
    },

    async findCinemaScope(cinemaId) {
      const row = await database('cinemas')
        .select('id', 'cluster_id as clusterId')
        .where({ id: cinemaId })
        .first();
      return row ?? null;
    },

    async findShowtimeScope(showtimeId) {
      const row = await database('showtimes as st')
        .join('cinemas as c', 'c.id', 'st.cinema_id')
        .select('st.id', 'st.cinema_id as cinemaId', 'c.cluster_id as clusterId')
        .where('st.id', showtimeId)
        .first();
      return row ?? null;
    },

    async listOperationsBookings({
      scopedClusterIds,
      page,
      pageSize,
      cinemaId,
      showtimeId,
      status,
      bookingCode,
      createdFrom,
      createdTo,
    }) {
      if (Array.isArray(scopedClusterIds) && scopedClusterIds.length === 0) {
        return { items: [], totalItems: 0 };
      }

      const applyFilters = (qb) => {
        if (Array.isArray(scopedClusterIds)) {
          qb.whereIn('c.cluster_id', scopedClusterIds);
        }
        if (cinemaId) qb.where('st.cinema_id', cinemaId);
        if (showtimeId) qb.where('b.showtime_id', showtimeId);
        if (status) qb.where('b.status', status);
        if (bookingCode) qb.where('b.booking_code', bookingCode);
        if (createdFrom) qb.where('b.created_at', '>=', createdFrom);
        if (createdTo) qb.where('b.created_at', '<=', createdTo);
      };

      return database.transaction(async (trx) => {
        await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

        const [{ count }] = await trx('bookings as b')
          .join('showtimes as st', 'st.id', 'b.showtime_id')
          .join('cinemas as c', 'c.id', 'st.cinema_id')
          .modify(applyFilters)
          .count({ count: 'b.id' });

        const rows = await trx('bookings as b')
          .join('showtimes as st', 'st.id', 'b.showtime_id')
          .join('cinemas as c', 'c.id', 'st.cinema_id')
          .select(
            'b.id',
            'b.booking_code as bookingCode',
            'st.cinema_id as cinemaId',
            'b.showtime_id as showtimeId',
            'b.showtime_start_at as startAt',
            'b.status',
            'b.refund_status as refundStatus',
            'b.total_vnd as totalVnd',
            'b.created_at as createdAt',
          )
          .modify(applyFilters)
          .orderBy('b.created_at', 'desc')
          .orderBy('b.id', 'desc')
          .limit(pageSize)
          .offset((page - 1) * pageSize);

        return {
          items: rows.map(mapSummaryRow),
          totalItems: Number(count),
        };
      });
    },

    async findOperationsBookingDetail(bookingId) {
      return database.transaction(async (trx) => {
        await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

        const row = await trx('bookings as b')
          .join('showtimes as st', 'st.id', 'b.showtime_id')
          .join('cinemas as c', 'c.id', 'st.cinema_id')
          .select(
            'b.id',
            'b.booking_code as bookingCode',
            'st.cinema_id as cinemaId',
            'c.cluster_id as clusterId',
            'b.showtime_id as showtimeId',
            'b.showtime_start_at as startAt',
            'b.status',
            'b.refund_status as refundStatus',
            'b.total_vnd as totalVnd',
            'b.created_at as createdAt',
          )
          .where('b.id', bookingId)
          .first();

        if (!row) return null;

        const [seatRows, comboRows] = await Promise.all([
          trx('booking_seats')
            .select('seat_code_snapshot as seatCode')
            .where({ booking_id: bookingId })
            .orderBy('seat_code_snapshot', 'asc'),
          trx('booking_combos')
            .select('name_snapshot as name', 'quantity', 'unit_price_vnd as unitPriceVnd')
            .where({ booking_id: bookingId })
            .orderBy('name_snapshot', 'asc'),
        ]);

        return {
          clusterId: row.clusterId,
          detail: {
            ...mapSummaryRow(row),
            seatCodes: seatRows.map((s) => s.seatCode),
            combos: comboRows.map((c) => ({
              name: c.name,
              quantity: Number(c.quantity),
              unitPriceVnd: Number(c.unitPriceVnd),
            })),
          },
        };
      });
    },

    withTransaction(callback) {
      return database.transaction((trx) => callback(createTxHandle(trx)));
    },
  };
}
