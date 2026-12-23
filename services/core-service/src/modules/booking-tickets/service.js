import { timingSafeEqual } from 'node:crypto';
import {
  deriveQrToken,
  hashQrToken,
  isValidQrTokenFormat,
  maskEmail,
  maskName,
  maskPhone,
  resolveQrSecret,
} from './crypto.js';
import { AppError } from './errors.js';

const CANCEL_CUTOFF_MS = 2 * 60 * 60 * 1000;
const CHECKIN_LEAD_MS = 60 * 60 * 1000;

function extractNormalizedRoles(actor) {
  const rawRoles = Array.isArray(actor?.roles) ? actor.roles : actor?.role ? [actor.role] : [];
  return new Set(rawRoles.map((role) => String(role).toUpperCase()));
}

function buildTicketDetailDto(row, qrSecrets) {
  const canIssueQr = row.bookingStatus === 'CONFIRMED' && row.status !== 'CANCELLED';
  let qrToken = null;
  if (canIssueQr) {
    const secret = resolveQrSecret(qrSecrets, row.qrKeyVersion);
    const derived = deriveQrToken(row.id, row.qrKeyVersion, secret);
    if (!row.qrTokenHash || hashQrToken(derived) !== row.qrTokenHash) {
      throw new AppError(
        503,
        'QR_SIGNING_UNAVAILABLE',
        'QR signing secret is unavailable for ticket verification',
      );
    }
    qrToken = derived;
  }

  return {
    ticketCode: row.ticketCode,
    bookingCode: row.bookingCode,
    status: row.status,
    seatCode: row.seatCode,
    seatType: row.seatType,
    qrToken,
    showtime: {
      movieTitle: row.movieTitle,
      cinemaName: row.cinemaName,
      roomName: row.roomName,
      startAt: row.showtimeStartAt,
    },
    checkedInAt: row.checkedInAt,
  };
}

export function createBookingTicketsService({ repository, qrSecrets, checkInLeadMinutes = 60 }) {
  async function assertStaffClusterAccess(actor, showtimeId) {
    const scope = await repository.findShowtimeScope(showtimeId);
    if (!scope) {
      throw new AppError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found');
    }

    const roles = extractNormalizedRoles(actor);
    if (roles.has('ADMIN')) {
      return scope;
    }
    if (!roles.has('STAFF') && !roles.has('MANAGER')) {
      throw new AppError(403, 'FORBIDDEN', 'Staff or manager role required');
    }

    let allowedClusterIds;
    if (typeof repository.listStaffUserActiveClusterIds === 'function') {
      if (!actor?.id) {
        throw new AppError(403, 'FORBIDDEN', 'Staff identity is required');
      }
      const assignmentRoles = ['STAFF', 'MANAGER']
        .filter((role) => roles.has(role))
        .map((role) => role.toLowerCase());
      allowedClusterIds = await repository.listStaffUserActiveClusterIds(actor.id, assignmentRoles);
    } else {
      allowedClusterIds = Array.isArray(actor?.clusterIds)
        ? actor.clusterIds.map((id) => String(id))
        : Array.isArray(actor?.cluster_ids)
          ? actor.cluster_ids.map((id) => String(id))
          : null;
    }

    if (!allowedClusterIds || !allowedClusterIds.includes(scope.clusterId)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Staff user does not have access to this cinema cluster',
      );
    }
    return scope;
  }

  return {
    async getPublicBookingByCode(bookingCode) {
      const booking = await repository.findPublicBookingSummary(bookingCode);
      if (!booking) {
        throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
      }

      const serverNowMs = new Date(booking.serverNow).getTime();
      const expiresAtMs = new Date(booking.expiresAt).getTime();
      const startAtMs = new Date(booking.showtimeStartAt).getTime();

      const effectiveStatus =
        booking.status === 'PENDING_PAYMENT' && expiresAtMs <= serverNowMs
          ? 'EXPIRED'
          : booking.status;

      const rawName = booking.userId ? booking.userFullName : booking.guestName;
      const rawEmail = booking.userId ? booking.userEmail : booking.guestEmail;
      const rawPhone = booking.userId ? booking.userPhone : booking.guestPhone;

      const hasCheckedInTicket = booking.tickets.some((t) => t.status === 'CHECKED_IN');
      const canCancel =
        effectiveStatus === 'CONFIRMED' &&
        ['NONE', 'FAILED'].includes(booking.refundStatus) &&
        serverNowMs <= startAtMs - CANCEL_CUTOFF_MS &&
        !hasCheckedInTicket;

      return {
        bookingCode: booking.bookingCode,
        status: effectiveStatus,
        refundStatus: booking.refundStatus,
        paymentUrl: effectiveStatus === 'PENDING_PAYMENT' ? (booking.paymentUrl ?? null) : null,
        showtime: {
          id: booking.showtimeId,
          movieTitle: booking.movieTitle,
          cinemaName: booking.cinemaName,
          roomName: booking.roomName,
          startAt: booking.showtimeStartAt,
          endAt: booking.showtimeEndAt,
        },
        contactMasked: {
          name: maskName(rawName),
          email: maskEmail(rawEmail),
          phone: maskPhone(rawPhone),
        },
        seats: booking.seats,
        combos: booking.combos,
        totalVnd: booking.totalVnd,
        tickets: booking.tickets,
        canCancel,
        expiresAt: booking.expiresAt,
        confirmedAt: booking.confirmedAt,
      };
    },

    async listCustomerBookings(userId, query) {
      const result = await repository.listCustomerBookings(userId, query);
      return {
        ...result,
        page: query.page,
        pageSize: query.pageSize,
      };
    },

    async getCustomerTicketByCode(ticketCode, userId) {
      const ticket = await repository.findTicketDetailForCustomer(ticketCode, userId);
      if (!ticket) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      return buildTicketDetailDto(ticket, qrSecrets);
    },

    async accessGuestTicketByCode(ticketCode, { bookingCode, email }) {
      const ticket = await repository.findTicketDetailForGuest(ticketCode, bookingCode, email);
      if (!ticket) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      return buildTicketDetailDto(ticket, qrSecrets);
    },

    async listStaffShowtimeAttendees(actor, showtimeId, query) {
      await assertStaffClusterAccess(actor, showtimeId);
      const result = await repository.listShowtimeAttendees(showtimeId, query);
      return {
        ...result,
        page: query.page,
        pageSize: query.pageSize,
      };
    },

    async checkInStaffTicket(actor, { showtimeId, qrToken }) {
      // 1. Check staff role & cluster scope BEFORE validating/revealing ticket existence.
      await assertStaffClusterAccess(actor, showtimeId);

      // 2. Validate QR token format & look up by hash.
      if (!isValidQrTokenFormat(qrToken)) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      const normalizedQrToken = qrToken.trim();
      const qrTokenHash = hashQrToken(normalizedQrToken);
      const ticketRecord = await repository.findTicketByQrHash(qrTokenHash);
      if (!ticketRecord) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      if (ticketRecord.qrKeyVersion !== undefined) {
        const secret = resolveQrSecret(qrSecrets, ticketRecord.qrKeyVersion);
        const expectedQr = deriveQrToken(ticketRecord.ticketId, ticketRecord.qrKeyVersion, secret);
        const actualBuf = Buffer.from(normalizedQrToken, 'utf8');
        const expectedBuf = Buffer.from(expectedQr, 'utf8');
        if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
          throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
        }
      }

      // 3. Check showtime match.
      if (ticketRecord.showtimeId !== showtimeId) {
        throw new AppError(422, 'TICKET_WRONG_SHOWTIME', 'Ticket does not belong to this showtime');
      }

      // 4. Pre-lock server clock check for check-in window [startAt - 60m, endAt] (re-verified under lock).
      const leadMs =
        typeof checkInLeadMinutes === 'number' ? checkInLeadMinutes * 60 * 1000 : CHECKIN_LEAD_MS;
      const serverNowMs = new Date(ticketRecord.serverNow).getTime();
      const windowStartMs = new Date(ticketRecord.showtimeStartAt).getTime() - leadMs;
      const windowEndMs = new Date(ticketRecord.showtimeEndAt).getTime();
      if (serverNowMs < windowStartMs || serverNowMs > windowEndMs) {
        throw new AppError(
          422,
          'CHECKIN_WINDOW_CLOSED',
          'Check-in is only permitted from 60 minutes before startAt until endAt',
          {
            showtimeStartAt: ticketRecord.showtimeStartAt,
            showtimeEndAt: ticketRecord.showtimeEndAt,
          },
        );
      }

      // 5. Lock bookings FOR UPDATE -> lock tickets FOR UPDATE -> atomic CAS CHECKED_IN.
      return repository.checkInTicketAtomically({
        ticketId: ticketRecord.ticketId,
        bookingId: ticketRecord.bookingId,
        showtimeId,
        staffId: actor.id,
        checkInLeadMinutes,
      });
    },
  };
}
