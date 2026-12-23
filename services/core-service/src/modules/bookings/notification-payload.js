import { DomainError } from './errors.js';
import { deriveQrToken } from './crypto.js';

export function resolveQrSecret({ qrSecrets, qrSecret, keyVersion = 1, defaultKeyVersion = 1 }) {
  let candidate;
  if (qrSecrets instanceof Map) {
    candidate = qrSecrets.get(keyVersion) ?? qrSecrets.get(String(keyVersion));
  } else if (qrSecrets && typeof qrSecrets === 'object') {
    candidate = qrSecrets[keyVersion] ?? qrSecrets[String(keyVersion)];
  } else if (defaultKeyVersion == null || Number(keyVersion) === Number(defaultKeyVersion)) {
    candidate = qrSecret;
  }

  if (typeof candidate !== 'string' || candidate.length < 16) {
    throw new DomainError(
      503,
      'QR_SIGNING_UNAVAILABLE',
      'QR signing secret is unavailable for requested ticket key version',
    );
  }
  return candidate;
}

export function isValidNotificationAck(ack) {
  return Boolean(
    ack &&
    typeof ack === 'object' &&
    typeof ack.notificationId === 'string' &&
    ack.notificationId.length > 0 &&
    ['QUEUED', 'SENT'].includes(ack.status),
  );
}

export function buildBookingTicketsEmailRequest({
  snapshot,
  qrSecrets,
  qrSecret,
  qrKeyVersion = 1,
}) {
  if (
    !snapshot ||
    !snapshot.bookingCode ||
    !snapshot.recipientEmail ||
    !snapshot.recipientName ||
    !snapshot.movieTitle ||
    !snapshot.cinemaName ||
    !snapshot.roomName ||
    !snapshot.showtimeStartIso ||
    !Array.isArray(snapshot.seats) ||
    snapshot.seats.length === 0 ||
    !Array.isArray(snapshot.tickets) ||
    snapshot.tickets.length === 0
  ) {
    throw new DomainError(
      500,
      'INTERNAL_ERROR',
      'Incomplete booking ticket snapshot for email notification',
    );
  }

  const tickets = snapshot.tickets.map((ticket) => {
    const version = Number(ticket.qrKeyVersion ?? qrKeyVersion ?? 1);
    const secret = resolveQrSecret({
      qrSecrets,
      qrSecret,
      keyVersion: version,
      defaultKeyVersion: qrKeyVersion,
    });
    const qrToken = ticket.qrToken ?? deriveQrToken(ticket.id ?? ticket.ticketId, version, secret);
    return {
      ticketCode: ticket.ticketCode,
      seatCode: ticket.seatCode,
      qrToken,
    };
  });

  return {
    templateCode: 'BOOKING_TICKETS_QR',
    recipientEmail: snapshot.recipientEmail,
    recipientName: snapshot.recipientName,
    payload: {
      bookingCode: snapshot.bookingCode,
      movieTitle: snapshot.movieTitle,
      cinemaName: snapshot.cinemaName,
      roomName: snapshot.roomName,
      showtimeStartIso: snapshot.showtimeStartIso,
      seats: [...snapshot.seats],
      combos: (snapshot.combos ?? []).map((combo) => ({
        name: combo.name,
        quantity: combo.quantity,
      })),
      totalVnd: snapshot.totalVnd,
      tickets,
    },
  };
}
