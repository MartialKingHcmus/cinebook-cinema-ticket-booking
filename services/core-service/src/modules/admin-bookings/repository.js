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
    ...(row.refundMethod && { refundMethod: row.refundMethod }),
    totalVnd: Number(row.totalVnd),
    createdAt: toIso(row.createdAt),
  };
}

export function createPostgresAdminBookingsRepository(database) {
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
      refundStatus,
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
        if (refundStatus) qb.where('b.refund_status', refundStatus);
        if (status) qb.where('b.status', status);
        if (bookingCode) qb.where('b.booking_code', bookingCode);
        if (createdFrom) qb.where('b.created_at', '>=', createdFrom);
        if (createdTo) qb.where('b.created_at', '<', createdTo);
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
            'b.refund_method as refundMethod',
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
            'b.refund_method as refundMethod',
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
  };
}
