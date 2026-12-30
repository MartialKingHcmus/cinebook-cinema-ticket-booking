import { escapeLikeLiteral } from './crypto.js';
import { AppError } from './errors.js';

const EFFECTIVE_STATUS_SQL =
  "CASE WHEN b.status = 'PENDING_PAYMENT' AND b.expires_at <= clock_timestamp() THEN 'EXPIRED'::booking_status ELSE b.status END";

function toIso(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function createPostgresBookingTicketsRepository(db) {
  async function loadSeatCodesByBookingIds(bookingIds, runner = db) {
    const map = new Map();
    if (bookingIds.length === 0) return map;

    const rows = await runner('booking_seats')
      .select('booking_id as bookingId', 'seat_code_snapshot as seatCode')
      .whereIn('booking_id', bookingIds)
      .orderBy([
        { column: 'seat_code_snapshot', order: 'asc' },
        { column: 'id', order: 'asc' },
      ]);

    for (const row of rows) {
      const list = map.get(row.bookingId) ?? [];
      list.push(row.seatCode);
      map.set(row.bookingId, list);
    }
    return map;
  }

  return {
    async findPublicBookingSummary(bookingCode) {
      const booking = await db('bookings as b')
        .join('showtimes as st', 'st.id', 'b.showtime_id')
        .join('movies as m', 'm.id', 'st.movie_id')
        .join('cinemas as c', 'c.id', 'st.cinema_id')
        .join('rooms as r', 'r.id', 'st.room_id')
        .leftJoin('users as u', 'u.id', 'b.user_id')
        .select(
          'b.id',
          'b.booking_code as bookingCode',
          'b.status',
          'b.refund_status as refundStatus',
          'b.refund_method as refundMethod',
          'b.payment_url as paymentUrl',
          'b.user_id as userId',
          'b.guest_name as guestName',
          'b.guest_email as guestEmail',
          'b.guest_phone as guestPhone',
          'b.showtime_id as showtimeId',
          'b.showtime_start_at as showtimeStartAt',
          'b.showtime_end_at as showtimeEndAt',
          'b.total_vnd as totalVnd',
          'b.expires_at as expiresAt',
          'b.confirmed_at as confirmedAt',
          'm.title as movieTitle',
          'c.name as cinemaName',
          'r.name as roomName',
          'u.full_name as userFullName',
          'u.email as userEmail',
          'u.phone as userPhone',
          db.raw('clock_timestamp() AS "serverNow"'),
        )
        .where('b.booking_code', bookingCode)
        .first();

      if (!booking) return null;

      const [seats, combos, tickets] = await Promise.all([
        db('booking_seats')
          .select(
            'seat_code_snapshot as seatCode',
            'seat_type_snapshot as seatType',
            'price_vnd as priceVnd',
          )
          .where({ booking_id: booking.id })
          .orderBy([
            { column: 'seat_code_snapshot', order: 'asc' },
            { column: 'id', order: 'asc' },
          ]),
        db('booking_combos')
          .select('name_snapshot as name', 'quantity', 'unit_price_vnd as unitPriceVnd')
          .where({ booking_id: booking.id })
          .orderBy([
            { column: 'name_snapshot', order: 'asc' },
            { column: 'id', order: 'asc' },
          ]),
        db('tickets as t')
          .join('booking_seats as bs', 'bs.id', 't.booking_seat_id')
          .select('t.ticket_code as ticketCode', 'bs.seat_code_snapshot as seatCode', 't.status')
          .where('t.booking_id', booking.id)
          .orderBy([
            { column: 'bs.seat_code_snapshot', order: 'asc' },
            { column: 't.id', order: 'asc' },
          ]),
      ]);

      return {
        ...booking,
        totalVnd: Number(booking.totalVnd),
        showtimeStartAt: toIso(booking.showtimeStartAt),
        showtimeEndAt: toIso(booking.showtimeEndAt),
        expiresAt: toIso(booking.expiresAt),
        confirmedAt: toIso(booking.confirmedAt),
        serverNow: toIso(booking.serverNow),
        seats: seats.map((s) => ({ ...s, priceVnd: Number(s.priceVnd) })),
        combos: combos.map((c) => ({
          ...c,
          quantity: Number(c.quantity),
          unitPriceVnd: Number(c.unitPriceVnd),
        })),
        tickets,
      };
    },

    async listCustomerBookings(userId, { page, pageSize, status, sort, order }) {
      const sortColumn = sort === 'showtimeStartAt' ? 'b.showtime_start_at' : 'b.created_at';
      const direction = order === 'asc' ? 'asc' : 'desc';
      const offset = (page - 1) * pageSize;

      const applyFilters = (qb) => {
        qb.where('b.user_id', userId);
        if (status) {
          qb.whereRaw(`(${EFFECTIVE_STATUS_SQL}) = ?`, [status]);
        }
      };

      const countQuery = db('bookings as b');
      applyFilters(countQuery);
      const [{ count }] = await countQuery.count('* as count');
      const totalItems = Number(count);
      if (totalItems === 0) {
        return { items: [], totalItems: 0 };
      }

      const rowsQuery = db('bookings as b')
        .join('showtimes as st', 'st.id', 'b.showtime_id')
        .join('movies as m', 'm.id', 'st.movie_id')
        .join('cinemas as c', 'c.id', 'st.cinema_id')
        .join('rooms as r', 'r.id', 'st.room_id')
        .select(
          'b.id as bookingId',
          'b.booking_code as bookingCode',
          db.raw(`(${EFFECTIVE_STATUS_SQL}) AS "effectiveStatus"`),
          'b.refund_status as refundStatus',
          'b.refund_method as refundMethod',
          'b.payment_url as paymentUrl',
          'm.title as movieTitle',
          'c.name as cinemaName',
          'r.name as roomName',
          'b.showtime_start_at as showtimeStartAt',
          'b.total_vnd as totalVnd',
          'b.created_at as createdAt',
        );
      applyFilters(rowsQuery);

      const rows = await rowsQuery
        .orderBy([
          { column: sortColumn, order: direction },
          { column: 'b.id', order: 'desc' },
        ])
        .limit(pageSize)
        .offset(offset);

      const seatMap = await loadSeatCodesByBookingIds(rows.map((row) => row.bookingId));

      return {
        totalItems,
        items: rows.map((row) => ({
          bookingId: row.bookingId,
          bookingCode: row.bookingCode,
          status: row.effectiveStatus,
          refundStatus: row.refundStatus,
          ...(row.refundMethod && { refundMethod: row.refundMethod }),
          paymentUrl: row.effectiveStatus === 'PENDING_PAYMENT' ? (row.paymentUrl ?? null) : null,
          movieTitle: row.movieTitle,
          cinemaName: row.cinemaName,
          roomName: row.roomName,
          showtimeStartAt: toIso(row.showtimeStartAt),
          seatCodes: seatMap.get(row.bookingId) ?? [],
          totalVnd: Number(row.totalVnd),
          createdAt: toIso(row.createdAt),
        })),
      };
    },

    async findTicketDetailForCustomer(ticketCode, userId) {
      const row = await db('tickets as t')
        .join('bookings as b', 'b.id', 't.booking_id')
        .join('booking_seats as bs', 'bs.id', 't.booking_seat_id')
        .join('showtimes as st', 'st.id', 't.showtime_id')
        .join('movies as m', 'm.id', 'st.movie_id')
        .join('cinemas as c', 'c.id', 'st.cinema_id')
        .join('rooms as r', 'r.id', 'st.room_id')
        .select(
          't.id',
          't.ticket_code as ticketCode',
          'b.booking_code as bookingCode',
          'b.status as bookingStatus',
          'b.refund_status as refundStatus',
          'b.refund_method as refundMethod',
          't.status',
          'bs.seat_code_snapshot as seatCode',
          'bs.seat_type_snapshot as seatType',
          't.qr_key_version as qrKeyVersion',
          't.qr_token_hash as qrTokenHash',
          'm.title as movieTitle',
          'c.name as cinemaName',
          'r.name as roomName',
          'b.showtime_start_at as showtimeStartAt',
          't.checked_in_at as checkedInAt',
        )
        .where('t.ticket_code', ticketCode)
        .andWhere('b.user_id', userId)
        .first();

      if (!row) return null;
      return {
        ...row,
        qrKeyVersion: Number(row.qrKeyVersion),
        showtimeStartAt: toIso(row.showtimeStartAt),
        checkedInAt: toIso(row.checkedInAt),
      };
    },

    async findTicketDetailForGuest(ticketCode, bookingCode, email) {
      const row = await db('tickets as t')
        .join('bookings as b', 'b.id', 't.booking_id')
        .join('booking_seats as bs', 'bs.id', 't.booking_seat_id')
        .join('showtimes as st', 'st.id', 't.showtime_id')
        .join('movies as m', 'm.id', 'st.movie_id')
        .join('cinemas as c', 'c.id', 'st.cinema_id')
        .join('rooms as r', 'r.id', 'st.room_id')
        .select(
          't.id',
          't.ticket_code as ticketCode',
          'b.booking_code as bookingCode',
          'b.status as bookingStatus',
          'b.refund_status as refundStatus',
          'b.refund_method as refundMethod',
          't.status',
          'bs.seat_code_snapshot as seatCode',
          'bs.seat_type_snapshot as seatType',
          't.qr_key_version as qrKeyVersion',
          't.qr_token_hash as qrTokenHash',
          'm.title as movieTitle',
          'c.name as cinemaName',
          'r.name as roomName',
          'b.showtime_start_at as showtimeStartAt',
          't.checked_in_at as checkedInAt',
        )
        .where('t.ticket_code', ticketCode)
        .andWhere('b.booking_code', bookingCode)
        .whereNull('b.user_id')
        .whereRaw('lower(btrim(b.guest_email)) = ?', [email])
        .first();

      if (!row) return null;
      return {
        ...row,
        qrKeyVersion: Number(row.qrKeyVersion),
        showtimeStartAt: toIso(row.showtimeStartAt),
        checkedInAt: toIso(row.checkedInAt),
      };
    },

    async findShowtimeScope(showtimeId) {
      return db('showtimes as st')
        .join('cinemas as c', 'c.id', 'st.cinema_id')
        .select('st.id', 'st.cinema_id as cinemaId', 'c.cluster_id as clusterId')
        .where('st.id', showtimeId)
        .first();
    },

    async listStaffUserActiveClusterIds(userId, assignmentRoles = ['staff', 'manager']) {
      const normalizedRoles = Array.isArray(assignmentRoles)
        ? assignmentRoles.map((role) => String(role).toLowerCase()).filter(Boolean)
        : ['staff', 'manager'];
      if (normalizedRoles.length === 0) {
        return [];
      }
      const rows = await db('user_cluster_assignments')
        .select('cluster_id as clusterId')
        .where({ user_id: userId, active: true })
        .whereIn('assignment_role', normalizedRoles);
      return rows.map((row) => row.clusterId);
    },

    async listShowtimeAttendees(showtimeId, { page, pageSize, q, status }) {
      const offset = (page - 1) * pageSize;
      const normalizedQ = q?.trim();

      const buildBaseQuery = () => {
        const qb = db('tickets as t')
          .join('bookings as b', 'b.id', 't.booking_id')
          .join('booking_seats as bs', 'bs.id', 't.booking_seat_id')
          .leftJoin('users as u', 'u.id', 'b.user_id')
          .where('b.showtime_id', showtimeId)
          .whereIn('b.status', ['CONFIRMED', 'CANCELLED']);

        if (status) {
          qb.andWhere('t.status', status);
        }
        if (normalizedQ) {
          const pattern = `%${escapeLikeLiteral(normalizedQ)}%`;
          qb.andWhere((inner) => {
            inner
              .whereRaw("b.booking_code ILIKE ? ESCAPE '\\'", [pattern])
              .orWhereRaw("t.ticket_code ILIKE ? ESCAPE '\\'", [pattern])
              .orWhereRaw("bs.seat_code_snapshot ILIKE ? ESCAPE '\\'", [pattern])
              .orWhereRaw("COALESCE(u.full_name, b.guest_name, '') ILIKE ? ESCAPE '\\'", [pattern]);
          });
        }
        return qb;
      };

      const [{ count }] = await buildBaseQuery().count('* as count');
      const totalItems = Number(count);
      if (totalItems === 0) {
        return { items: [], totalItems: 0 };
      }

      const rows = await buildBaseQuery()
        .select(
          't.ticket_code as ticketCode',
          'b.booking_code as bookingCode',
          'b.status as bookingStatus',
          't.status as ticketStatus',
          'bs.seat_code_snapshot as seatCode',
          'bs.seat_type_snapshot as seatType',
          db.raw('COALESCE(u.full_name, b.guest_name, \'Guest\') as "customerName"'),
          't.checked_in_at as checkedInAt',
        )
        .orderBy([
          { column: 'bs.seat_code_snapshot', order: 'asc' },
          { column: 't.id', order: 'asc' },
        ])
        .limit(pageSize)
        .offset(offset);

      return {
        totalItems,
        items: rows.map((row) => ({
          ...row,
          checkedInAt: toIso(row.checkedInAt),
        })),
      };
    },

    async findTicketForEmailQr(ticketId) {
      const row = await db('tickets as t')
        .join('bookings as b', 'b.id', 't.booking_id')
        .select(
          't.id',
          't.status as ticketStatus',
          't.qr_key_version as qrKeyVersion',
          't.qr_token_hash as qrTokenHash',
          'b.status as bookingStatus',
          'b.refund_status as refundStatus',
          'b.showtime_end_at as showtimeEndAt',
          db.raw('clock_timestamp() AS "serverNow"'),
        )
        .where('t.id', ticketId)
        .first();

      if (!row) return null;
      return {
        ...row,
        qrKeyVersion: Number(row.qrKeyVersion),
        showtimeEndAt: toIso(row.showtimeEndAt),
        serverNow: toIso(row.serverNow),
      };
    },

    async findTicketByQrHash(qrTokenHash) {
      const row = await db('tickets as t')
        .join('bookings as b', 'b.id', 't.booking_id')
        .leftJoin('booking_seats as bs', 'bs.id', 't.booking_seat_id')
        .leftJoin('users as u', 'u.id', 'b.user_id')
        .select(
          't.id as ticketId',
          't.ticket_code as ticketCode',
          't.booking_id as bookingId',
          'b.booking_code as bookingCode',
          't.showtime_id as showtimeId',
          't.status as ticketStatus',
          't.checked_in_at as checkedInAt',
          't.qr_key_version as qrKeyVersion',
          't.qr_token_hash as qrTokenHash',
          'b.status as bookingStatus',
          'b.refund_status as refundStatus',
          'b.showtime_start_at as showtimeStartAt',
          'b.showtime_end_at as showtimeEndAt',
          db.raw('COALESCE(bs.seat_code_snapshot, \'UNKNOWN\') AS "seatCode"'),
          db.raw('COALESCE(u.full_name, b.guest_name, \'Guest\') AS "customerName"'),
          db.raw('clock_timestamp() AS "serverNow"'),
        )
        .where('t.qr_token_hash', qrTokenHash)
        .first();

      if (!row) return null;
      return {
        ...row,
        checkedInAt: toIso(row.checkedInAt),
        showtimeStartAt: toIso(row.showtimeStartAt),
        showtimeEndAt: toIso(row.showtimeEndAt),
        serverNow: toIso(row.serverNow),
      };
    },

    async checkInTicketAtomically({
      ticketId,
      bookingId,
      showtimeId,
      staffId,
      checkInLeadMinutes = 60,
    }) {
      return db.transaction(async (trx) => {
        // Lock bookings BEFORE tickets to stay strictly synchronized with Cancel/Refund (UC-TV4-03C).
        const lockedBooking = await trx('bookings')
          .select(
            'id',
            'booking_code as bookingCode',
            'user_id as userId',
            'guest_name as guestName',
            'status',
            'refund_status as refundStatus',
            'showtime_id as showtimeId',
            'showtime_start_at as showtimeStartAt',
            'showtime_end_at as showtimeEndAt',
          )
          .where({ id: bookingId })
          .forUpdate()
          .first();

        if (!lockedBooking) {
          throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
        }

        const lockedTicket = await trx('tickets')
          .select(
            'id',
            'ticket_code as ticketCode',
            'booking_seat_id as bookingSeatId',
            'showtime_id as showtimeId',
            'status',
            'checked_in_at as checkedInAt',
          )
          .where({ id: ticketId })
          .forUpdate()
          .first();

        if (!lockedTicket) {
          throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
        }

        const seatSnapshot = await trx('booking_seats')
          .select('seat_code_snapshot as seatCode')
          .where({ id: lockedTicket.bookingSeatId })
          .first();
        const seatCode = seatSnapshot?.seatCode ?? 'UNKNOWN';

        if (lockedTicket.showtimeId !== showtimeId) {
          throw new AppError(
            422,
            'TICKET_WRONG_SHOWTIME',
            'Ticket does not belong to this showtime',
          );
        }

        const clockRes = await trx.raw('SELECT clock_timestamp() AS now');
        const serverNow = new Date(clockRes.rows[0].now);
        const windowStartMs =
          new Date(lockedBooking.showtimeStartAt).getTime() - checkInLeadMinutes * 60 * 1000;
        const windowEndMs = new Date(lockedBooking.showtimeEndAt).getTime();

        if (serverNow.getTime() < windowStartMs || serverNow.getTime() > windowEndMs) {
          throw new AppError(
            422,
            'CHECKIN_WINDOW_CLOSED',
            'Check-in is only permitted from 60 minutes before startAt until endAt',
            {
              showtimeStartAt: toIso(lockedBooking.showtimeStartAt),
              showtimeEndAt: toIso(lockedBooking.showtimeEndAt),
            },
          );
        }

        if (lockedBooking.status === 'CANCELLED' || lockedTicket.status === 'CANCELLED') {
          throw new AppError(409, 'TICKET_CANCELLED', 'Ticket has been cancelled');
        }

        if (lockedBooking.status !== 'CONFIRMED') {
          throw new AppError(409, 'BOOKING_NOT_CONFIRMED', 'Booking is not confirmed');
        }

        if (!['NONE', 'FAILED'].includes(lockedBooking.refundStatus)) {
          throw new AppError(
            409,
            'REFUND_IN_PROGRESS',
            'Booking is currently undergoing refund or manual review',
          );
        }

        const updatedRows = await trx('tickets')
          .where({ id: lockedTicket.id, status: 'VALID' })
          .update({
            status: 'CHECKED_IN',
            checked_in_at: serverNow,
            checked_in_by: staffId,
          })
          .returning(['id', 'checked_in_at as checkedInAt']);

        if (updatedRows.length === 0) {
          throw new AppError(409, 'TICKET_ALREADY_USED', 'Ticket has already been checked in', {
            ticketCode: lockedTicket.ticketCode,
            checkedInAt: toIso(lockedTicket.checkedInAt),
          });
        }

        let customerName = lockedBooking.guestName ?? 'Guest';
        if (lockedBooking.userId) {
          const user = await trx('users')
            .select('full_name as fullName')
            .where({ id: lockedBooking.userId })
            .first();
          customerName = user?.fullName ?? customerName;
        }

        const checkedInAtIso = toIso(updatedRows[0].checkedInAt);
        await trx('booking_events').insert({
          booking_id: lockedBooking.id,
          ticket_id: lockedTicket.id,
          event_type: 'TICKET_CHECKED_IN',
          payload: JSON.stringify({
            showtimeId,
            ticketCode: lockedTicket.ticketCode,
            seatCode,
            staffId,
          }),
          created_at: serverNow,
        });

        return {
          ticketCode: lockedTicket.ticketCode,
          bookingCode: lockedBooking.bookingCode,
          seatCode,
          customerName,
          status: 'CHECKED_IN',
          checkedInAt: checkedInAtIso,
        };
      });
    },
  };
}
