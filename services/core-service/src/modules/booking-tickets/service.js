import { timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import {
  deriveQrToken,
  hashQrToken,
  isValidQrTokenFormat,
  maskEmail,
  maskName,
  maskPhone,
  resolveQrSecret,
  verifyEmailQrSignature,
} from './crypto.js';
import { AppError } from './errors.js';

const CANCEL_CUTOFF_MS = 2 * 60 * 60 * 1000;
const CHECKIN_LEAD_MS = 60 * 60 * 1000;

function extractNormalizedRoles(actor) {
  const rawRoles = Array.isArray(actor?.roles) ? actor.roles : actor?.role ? [actor.role] : [];
  return new Set(rawRoles.map((role) => String(role).toUpperCase()));
}

function buildTicketDetailDto(row, qrSecrets) {
  const canIssueQr =
    !['PENDING', 'MANUAL_REVIEW'].includes(row.refundStatus) &&
    row.bookingStatus === 'CONFIRMED' &&
    row.status !== 'CANCELLED';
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
    ...(row.refundStatus && { refundStatus: row.refundStatus }),
    ...(row.refundMethod && { refundMethod: row.refundMethod }),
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
    const roles = extractNormalizedRoles(actor);
    const isAdmin = roles.has('ADMIN');
    if (!isAdmin && !roles.has('STAFF') && !roles.has('MANAGER')) {
      throw new AppError(403, 'FORBIDDEN', 'Staff, manager, or admin role required');
    }

    if (
      !isAdmin &&
      (!actor?.id || typeof repository.listStaffUserActiveClusterIds !== 'function')
    ) {
      throw new AppError(403, 'FORBIDDEN', 'Staff cluster authorization is unavailable');
    }

    const scope = await repository.findShowtimeScope(showtimeId);
    if (!scope) {
      throw new AppError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found');
    }

    if (isAdmin) {
      return scope;
    }

    const assignmentRoles = ['STAFF', 'MANAGER']
      .filter((role) => roles.has(role))
      .map((role) => role.toLowerCase());
    const allowedClusterIds = await repository.listStaffUserActiveClusterIds(
      actor.id,
      assignmentRoles,
    );

    if (!allowedClusterIds || !allowedClusterIds.includes(scope.clusterId)) {
      throw new AppError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found');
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
        ...(booking.refundMethod && { refundMethod: booking.refundMethod }),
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

    async getEmailQrPngBuffer(ticketId, signature) {
      if (typeof repository.findTicketForEmailQr !== 'function') {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      const ticket = await repository.findTicketForEmailQr(ticketId);
      if (!ticket) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      const serverNowMs = new Date(ticket.serverNow).getTime();
      const showtimeEndMs = new Date(ticket.showtimeEndAt).getTime();
      if (
        ticket.bookingStatus !== 'CONFIRMED' ||
        ticket.ticketStatus !== 'VALID' ||
        !['NONE', 'FAILED'].includes(ticket.refundStatus) ||
        !Number.isFinite(showtimeEndMs) ||
        !Number.isFinite(serverNowMs) ||
        showtimeEndMs <= serverNowMs
      ) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }

      let secret;
      try {
        secret = resolveQrSecret(qrSecrets, ticket.qrKeyVersion);
      } catch {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      if (
        !verifyEmailQrSignature(
          signature,
          ticket.id,
          ticket.showtimeEndAt,
          ticket.qrKeyVersion,
          secret,
        )
      ) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      const qrToken = deriveQrToken(ticket.id, ticket.qrKeyVersion, secret);
      if (!ticket.qrTokenHash || hashQrToken(qrToken) !== ticket.qrTokenHash) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }

      return QRCode.toBuffer(qrToken, {
        type: 'png',
        margin: 4,
        width: 280,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });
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

    async verifyStaffTicket(actor, { showtimeId, qrToken }) {
      // 1. Check staff role & cluster scope BEFORE validating/revealing ticket existence.
      await assertStaffClusterAccess(actor, showtimeId);

      // 2. Validate QR token format & look up by hash (strictly read-only).
      if (!isValidQrTokenFormat(qrToken)) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      const normalizedQrToken = qrToken.trim();
      const qrTokenHash = hashQrToken(normalizedQrToken);
      const ticketRecord = await repository.findTicketByQrHash(qrTokenHash);
      if (!ticketRecord) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      const keyVersion = Number(ticketRecord.qrKeyVersion);
      if (!Number.isInteger(keyVersion) || keyVersion < 1) {
        throw new AppError(
          503,
          'QR_SIGNING_UNAVAILABLE',
          'QR signing secret or key version metadata is unavailable',
        );
      }
      const secret = resolveQrSecret(qrSecrets, keyVersion);
      const expectedQr = deriveQrToken(ticketRecord.ticketId, keyVersion, secret);
      const actualBuf = Buffer.from(normalizedQrToken, 'utf8');
      const expectedBuf = Buffer.from(expectedQr, 'utf8');
      if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }

      // 3. Check showtime match. Expose targetShowtimeId ONLY if staff has cluster access to it.
      if (ticketRecord.showtimeId !== showtimeId) {
        let canAccessTargetShowtime = false;
        try {
          await assertStaffClusterAccess(actor, ticketRecord.showtimeId);
          canAccessTargetShowtime = true;
        } catch {
          canAccessTargetShowtime = false;
        }
        if (canAccessTargetShowtime) {
          return {
            eligible: false,
            status: 'WRONG_SHOWTIME',
            reasonCode: 'TICKET_WRONG_SHOWTIME',
            targetShowtimeId: ticketRecord.showtimeId,
            showtimeStartAt: ticketRecord.showtimeStartAt,
            showtimeEndAt: ticketRecord.showtimeEndAt,
            ticketCode: ticketRecord.ticketCode,
            bookingCode: ticketRecord.bookingCode,
            seatCode: ticketRecord.seatCode ?? 'UNKNOWN',
            customerName: ticketRecord.customerName ?? 'Guest',
          };
        }
        throw new AppError(422, 'TICKET_WRONG_SHOWTIME', 'Ticket does not belong to this showtime');
      }

      // 4. Server clock check for check-in window [startAt - 60m, endAt].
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

      // 5. Read-only business status checks matching checkInTicketAtomically precedence.
      if (ticketRecord.bookingStatus === 'CANCELLED' || ticketRecord.ticketStatus === 'CANCELLED') {
        throw new AppError(409, 'TICKET_CANCELLED', 'Ticket has been cancelled');
      }
      if (ticketRecord.bookingStatus && ticketRecord.bookingStatus !== 'CONFIRMED') {
        throw new AppError(409, 'BOOKING_NOT_CONFIRMED', 'Booking is not confirmed');
      }
      if (ticketRecord.refundStatus && !['NONE', 'FAILED'].includes(ticketRecord.refundStatus)) {
        throw new AppError(
          409,
          'REFUND_IN_PROGRESS',
          'Booking is currently undergoing refund or manual review',
        );
      }
      if (ticketRecord.ticketStatus && ticketRecord.ticketStatus !== 'VALID') {
        throw new AppError(409, 'TICKET_ALREADY_USED', 'Ticket has already been checked in', {
          ticketCode: ticketRecord.ticketCode,
          checkedInAt: ticketRecord.checkedInAt,
        });
      }

      return {
        eligible: true,
        status: 'PENDING_CONFIRMATION',
        ticketCode: ticketRecord.ticketCode,
        bookingCode: ticketRecord.bookingCode,
        seatCode: ticketRecord.seatCode ?? 'UNKNOWN',
        customerName: ticketRecord.customerName ?? 'Guest',
        showtimeId: ticketRecord.showtimeId,
        showtimeStartAt: ticketRecord.showtimeStartAt,
        showtimeEndAt: ticketRecord.showtimeEndAt,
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
      const keyVersion = Number(ticketRecord.qrKeyVersion);
      if (!Number.isInteger(keyVersion) || keyVersion < 1) {
        throw new AppError(
          503,
          'QR_SIGNING_UNAVAILABLE',
          'QR signing secret or key version metadata is unavailable',
        );
      }
      const secret = resolveQrSecret(qrSecrets, keyVersion);
      const expectedQr = deriveQrToken(ticketRecord.ticketId, keyVersion, secret);
      const actualBuf = Buffer.from(normalizedQrToken, 'utf8');
      const expectedBuf = Buffer.from(expectedQr, 'utf8');
      if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
        throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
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
