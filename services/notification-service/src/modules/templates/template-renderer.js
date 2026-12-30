import { z } from 'zod';
import { renderAuthEmailHtml } from './html/auth-email.js';
import { renderBookingEmailHtml } from './html/booking-email.js';
import {
  renderCancellationReceivedEmailHtml,
  renderRefundEmailHtml,
  renderRefundRejectedEmailHtml,
} from './html/refund-email.js';

const VIETNAM_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const PLACEHOLDER_PATTERN = /\{\{([a-zA-Z0-9_]+)\}\}/g;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const MAX_PG_INT = 2_147_483_647;
export const EMAIL_QR_IMAGE_PATH_PATTERN =
  /^\/api\/v1\/tickets\/email-qr\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{32,128}$/i;

const vietnamDateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: VIETNAM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const nonEmptyTextSchema = z.string().trim().min(1);

const recipientNameSchema = z.string().transform(sanitizeInlineText).pipe(nonEmptyTextSchema);

const isoUtcSchema = z.iso
  .datetime()
  .regex(ISO_UTC_PATTERN, 'Must be an ISO-8601 UTC timestamp ending in Z');

export const actionUrlSchema = z
  .string()
  // Reject raw whitespace and controls before URL parsing can silently remove them.
  .refine((value) => !/\s/.test(value) && stripControlCharacters(value) === value)
  .url()
  .refine(
    (value) => value.startsWith('http://') || value.startsWith('https://'),
    'Must use http or https protocol',
  );

export const templateCodes = [
  'VERIFY_EMAIL',
  'PASSWORD_RESET',
  'BOOKING_TICKETS_QR',
  'BOOKING_CANCELLED',
  'LATE_PAYMENT_REFUNDED',
  'REFUND_REJECTED',
  'CANCELLATION_RECEIVED',
];
export const isAuthTemplate = (code) => code === 'VERIFY_EMAIL' || code === 'PASSWORD_RESET';
const artworkUrlFieldSchema = z.string().trim().min(1).max(2048).nullable().optional();
const reasonLabelFieldSchema = z.string().trim().min(1).max(200).optional();

export const refundPayloadSchema = z.strictObject({
  bookingCode: nonEmptyTextSchema,
  movieTitle: nonEmptyTextSchema,
  posterUrl: artworkUrlFieldSchema,
  cinemaName: nonEmptyTextSchema,
  roomName: nonEmptyTextSchema,
  showtimeStartIso: isoUtcSchema,
  refundMethod: z.enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED']).optional(),
  refundedAt: isoUtcSchema,
  refundedAmountVnd: z.int().min(1).max(MAX_PG_INT),
  reasonLabel: reasonLabelFieldSchema,
});

export const refundRejectedPayloadSchema = z.strictObject({
  bookingCode: nonEmptyTextSchema,
  movieTitle: nonEmptyTextSchema,
  posterUrl: artworkUrlFieldSchema,
  cinemaName: nonEmptyTextSchema,
  roomName: nonEmptyTextSchema,
  showtimeStartIso: isoUtcSchema,
  rejectedAt: isoUtcSchema,
  amountVnd: z.int().min(1).max(MAX_PG_INT),
  reasonLabel: reasonLabelFieldSchema,
});

export const cancellationReceivedPayloadSchema = z.strictObject({
  bookingCode: nonEmptyTextSchema,
  movieTitle: nonEmptyTextSchema,
  posterUrl: artworkUrlFieldSchema,
  cinemaName: nonEmptyTextSchema,
  roomName: nonEmptyTextSchema,
  showtimeStartIso: isoUtcSchema,
  requestedAt: isoUtcSchema,
  amountVnd: z.int().min(1).max(MAX_PG_INT),
  reasonLabel: reasonLabelFieldSchema,
});

const authPayloadSchema = z
  .object({
    actionUrl: actionUrlSchema,
    expiresAt: isoUtcSchema,
  })
  .strict();

const bookingTicketsPayloadSchema = z
  .object({
    bookingCode: nonEmptyTextSchema,
    movieTitle: nonEmptyTextSchema,
    posterUrl: artworkUrlFieldSchema,
    backdropUrl: artworkUrlFieldSchema,
    cinemaName: nonEmptyTextSchema,
    roomName: nonEmptyTextSchema,
    showtimeStartIso: isoUtcSchema,
    showtimeEndIso: isoUtcSchema.optional(),
    seats: z.array(nonEmptyTextSchema).min(1),
    combos: z.array(
      z
        .object({
          name: nonEmptyTextSchema,
          quantity: z.number().int().min(1).max(MAX_PG_INT),
        })
        .strict(),
    ),
    totalVnd: z.number().int().min(1).max(MAX_PG_INT),
    tickets: z
      .array(
        z
          .object({
            ticketCode: nonEmptyTextSchema,
            seatCode: nonEmptyTextSchema,
            qrToken: nonEmptyTextSchema,
            qrImagePath: z.string().trim().regex(EMAIL_QR_IMAGE_PATH_PATTERN).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const qrTokenSchema = z.string().regex(/^CBK\.[A-Za-z0-9_-]+$/);

// Structural checks must not depend on the current template state or the clock.
export function hasSafeActionUrl(value) {
  if (!URL.canParse(value)) return false;
  const link = new URL(value);
  return !link.username && !link.password && !value.includes('\\');
}

export function isValidEmailStructure({ templateCode, recipientName, payload }) {
  if (!templateCodes.includes(templateCode)) return false;
  if (!isAuthTemplate(templateCode) && templateCode !== 'BOOKING_TICKETS_QR') {
    const schema =
      templateCode === 'REFUND_REJECTED'
        ? refundRejectedPayloadSchema
        : templateCode === 'CANCELLATION_RECEIVED'
          ? cancellationReceivedPayloadSchema
          : refundPayloadSchema;
    return (
      recipientNameSchema.safeParse(recipientName).success && schema.safeParse(payload).success
    );
  }
  const schema =
    templateCode === 'BOOKING_TICKETS_QR' ? bookingTicketsPayloadSchema : authPayloadSchema;
  if (!recipientNameSchema.safeParse(recipientName).success || !schema.safeParse(payload).success)
    return false;
  if (templateCode === 'BOOKING_TICKETS_QR')
    return payload.tickets.every((ticket) => qrTokenSchema.safeParse(ticket.qrToken).success);
  return hasSafeActionUrl(payload.actionUrl);
}

const templateDefinitionSchema = z.object({
  code: z.enum(templateCodes),
  subject_template: nonEmptyTextSchema,
  body_template: nonEmptyTextSchema,
});

function stripControlCharacters(value) {
  let result = '';
  for (const ch of String(value)) {
    const code = ch.charCodeAt(0);
    if (code === 10 || code === 13) {
      result += ' ';
    } else if (code >= 32 && code !== 127) {
      result += ch;
    }
  }
  return result;
}

export function sanitizeInlineText(value) {
  return stripControlCharacters(value).replace(/\s+/g, ' ').trim();
}

export function formatVietnamDateTime(isoUtc) {
  const parsed = isoUtcSchema.parse(isoUtc);
  const parts = Object.fromEntries(
    vietnamDateTimeFormatter.formatToParts(new Date(parsed)).map((part) => [part.type, part.value]),
  );
  return `${parts.hour}:${parts.minute} ${parts.day}/${parts.month}/${parts.year} (GMT+7)`;
}

export function formatVndAmount(amountVnd) {
  const validAmount = z.number().int().min(1).max(MAX_PG_INT).parse(amountVnd);
  return String(validAmount).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatSeatList(seats) {
  const validSeats = z.array(nonEmptyTextSchema).min(1).parse(seats);
  return validSeats.map((seat) => sanitizeInlineText(seat)).join(', ');
}

export function formatComboList(combos) {
  const validCombos = bookingTicketsPayloadSchema.shape.combos.parse(combos);
  if (validCombos.length === 0) {
    return 'Không có';
  }
  return validCombos
    .map((combo) => `${sanitizeInlineText(combo.name)} x${combo.quantity}`)
    .join(', ');
}

export function formatTicketList(tickets) {
  const validTickets = bookingTicketsPayloadSchema.shape.tickets.parse(tickets);
  // Render only human-readable seat and ticket labels; qrToken is reserved for QR image generation.
  return validTickets
    .map(
      (ticket) =>
        `- Ghế ${sanitizeInlineText(ticket.seatCode)} | Mã vé: ${sanitizeInlineText(ticket.ticketCode)}`,
    )
    .join('\n');
}

function parseTemplate(templateText, values, isSubject = false) {
  // Capturing split alternates literal text and placeholder keys. Braces are reserved in templates.
  const parts = templateText.split(PLACEHOLDER_PATTERN);
  for (const [index, key] of parts.entries()) {
    if (index % 2 === 0) {
      if (/[{}]/.test(key)) {
        throw new Error('Malformed template placeholder');
      }
      continue;
    }
    if (!Object.hasOwn(values, key)) {
      throw new Error(`Unknown template placeholder: ${key}`);
    }
    if (isSubject && key === 'actionUrl') {
      throw new Error('Action URLs are only allowed in the email body');
    }
  }
  return parts;
}

function interpolateTemplate(parts, values) {
  return parts.map((part, index) => (index % 2 === 0 ? part : values[part])).join('');
}

function buildVariables(code, recipientName, payload) {
  const cleanRecipientName = recipientNameSchema.parse(recipientName);

  if (isAuthTemplate(code)) {
    const parsed = authPayloadSchema.parse(payload);
    return {
      recipientName: cleanRecipientName,
      actionUrl: parsed.actionUrl,
      expiresAt: formatVietnamDateTime(parsed.expiresAt),
    };
  }

  if (code === 'CANCELLATION_RECEIVED') {
    const data = cancellationReceivedPayloadSchema.parse(payload);
    return {
      recipientName: cleanRecipientName,
      bookingCode: sanitizeInlineText(data.bookingCode),
      movieTitle: sanitizeInlineText(data.movieTitle),
      cinemaName: sanitizeInlineText(data.cinemaName),
      roomName: sanitizeInlineText(data.roomName),
      showtimeStartIso: formatVietnamDateTime(data.showtimeStartIso),
      requestedAt: formatVietnamDateTime(data.requestedAt),
      amountVnd: formatVndAmount(data.amountVnd),
    };
  }
  if (code === 'REFUND_REJECTED') {
    const data = refundRejectedPayloadSchema.parse(payload);
    return {
      recipientName: cleanRecipientName,
      bookingCode: sanitizeInlineText(data.bookingCode),
      movieTitle: sanitizeInlineText(data.movieTitle),
      cinemaName: sanitizeInlineText(data.cinemaName),
      roomName: sanitizeInlineText(data.roomName),
      showtimeStartIso: formatVietnamDateTime(data.showtimeStartIso),
      rejectedAt: formatVietnamDateTime(data.rejectedAt),
      amountVnd: formatVndAmount(data.amountVnd),
    };
  }
  if (code !== 'BOOKING_TICKETS_QR') {
    const data = refundPayloadSchema.parse(payload);
    return {
      recipientName: cleanRecipientName,
      bookingCode: sanitizeInlineText(data.bookingCode),
      movieTitle: sanitizeInlineText(data.movieTitle),
      cinemaName: sanitizeInlineText(data.cinemaName),
      roomName: sanitizeInlineText(data.roomName),
      showtimeStartIso: formatVietnamDateTime(data.showtimeStartIso),
      refundedAt: formatVietnamDateTime(data.refundedAt),
      refundedAmountVnd: formatVndAmount(data.refundedAmountVnd),
    };
  }
  const parsed = bookingTicketsPayloadSchema.parse(payload);
  return {
    recipientName: cleanRecipientName,
    bookingCode: sanitizeInlineText(parsed.bookingCode),
    movieTitle: sanitizeInlineText(parsed.movieTitle),
    cinemaName: sanitizeInlineText(parsed.cinemaName),
    roomName: sanitizeInlineText(parsed.roomName),
    showtimeStartIso: formatVietnamDateTime(parsed.showtimeStartIso),
    seats: formatSeatList(parsed.seats),
    combos: formatComboList(parsed.combos),
    totalVnd: formatVndAmount(parsed.totalVnd),
    tickets: formatTicketList(parsed.tickets),
  };
}

export function renderPlainTextEmail({ template, recipientName, payload }) {
  const validTemplate = templateDefinitionSchema.parse(template);
  const variables = buildVariables(validTemplate.code, recipientName, payload);

  const reasonLine = payload.reasonLabel ? sanitizeInlineText(payload.reasonLabel) : null;
  if (validTemplate.code === 'BOOKING_CANCELLED' && payload.refundMethod === 'MANUAL_SIMULATED') {
    return {
      subject: '[Sandbox] Đã hủy vé và hoàn tiền mô phỏng',
      text: [
        'Cinebook đã hủy vé và vô hiệu hóa mã QR.',
        'Đây là giao dịch mô phỏng trên Sandbox. Không có chuyển tiền thực tế.',
        variables.bookingCode,
        variables.movieTitle,
        variables.cinemaName,
        variables.showtimeStartIso,
        variables.refundedAmountVnd + ' VND',
        variables.refundedAt,
        reasonLine ? `Lý do hủy: ${reasonLine}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  const subjectParts = parseTemplate(validTemplate.subject_template, variables, true);
  const bodyParts = parseTemplate(validTemplate.body_template, variables);
  const baseText = interpolateTemplate(bodyParts, variables);
  const reasonPrefix =
    validTemplate.code === 'BOOKING_CANCELLED' || validTemplate.code === 'CANCELLATION_RECEIVED'
      ? 'Lý do hủy'
      : validTemplate.code === 'REFUND_REJECTED'
        ? 'Lý do từ chối'
        : null;

  return {
    subject: sanitizeInlineText(interpolateTemplate(subjectParts, variables)),
    text: reasonLine && reasonPrefix ? `${baseText}\n\n${reasonPrefix}: ${reasonLine}` : baseText,
  };
}

export function renderHtmlEmail({
  templateCode,
  recipientName,
  payload,
  webOrigin,
  emailQrOrigin,
  logoUrl,
}) {
  const cleanRecipientName = recipientNameSchema.parse(recipientName);
  if (isAuthTemplate(templateCode)) {
    const parsed = authPayloadSchema.parse(payload);
    return renderAuthEmailHtml({
      templateCode,
      recipientName: cleanRecipientName,
      actionUrl: parsed.actionUrl,
      expiresAtLabel: formatVietnamDateTime(parsed.expiresAt),
      webOrigin,
      logoUrl,
    });
  }
  if (templateCode === 'BOOKING_TICKETS_QR') {
    const parsed = bookingTicketsPayloadSchema.parse(payload);
    return renderBookingEmailHtml({
      recipientName: cleanRecipientName,
      payload: parsed,
      seatsLabel: formatSeatList(parsed.seats),
      combosLabel: formatComboList(parsed.combos),
      totalVndLabel: formatVndAmount(parsed.totalVnd),
      webOrigin,
      emailQrOrigin,
      logoUrl,
    });
  }
  if (templateCode === 'BOOKING_CANCELLED' || templateCode === 'LATE_PAYMENT_REFUNDED') {
    const parsed = refundPayloadSchema.parse(payload);
    return renderRefundEmailHtml({
      templateCode,
      recipientName: cleanRecipientName,
      payload: {
        ...parsed,
        ...(parsed.reasonLabel ? { reasonLabel: sanitizeInlineText(parsed.reasonLabel) } : {}),
      },
      refundedAmountLabel: formatVndAmount(parsed.refundedAmountVnd),
      webOrigin,
      logoUrl,
    });
  }
  if (templateCode === 'REFUND_REJECTED') {
    const parsed = refundRejectedPayloadSchema.parse(payload);
    return renderRefundRejectedEmailHtml({
      recipientName: cleanRecipientName,
      payload: {
        ...parsed,
        ...(parsed.reasonLabel ? { reasonLabel: sanitizeInlineText(parsed.reasonLabel) } : {}),
      },
      amountLabel: formatVndAmount(parsed.amountVnd),
      webOrigin,
      logoUrl,
    });
  }
  if (templateCode === 'CANCELLATION_RECEIVED') {
    const parsed = cancellationReceivedPayloadSchema.parse(payload);
    return renderCancellationReceivedEmailHtml({
      recipientName: cleanRecipientName,
      payload: {
        ...parsed,
        ...(parsed.reasonLabel ? { reasonLabel: sanitizeInlineText(parsed.reasonLabel) } : {}),
      },
      amountLabel: formatVndAmount(parsed.amountVnd),
      webOrigin,
      logoUrl,
    });
  }
  throw new Error(`Unsupported email template code: ${templateCode}`);
}
