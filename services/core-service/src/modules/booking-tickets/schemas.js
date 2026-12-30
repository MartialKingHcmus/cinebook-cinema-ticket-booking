import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import {
  createPaginatedResponseSchema,
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';

extendZodWithOpenApi(z);

export const BOOKING_STATUS_VALUES = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'PAYMENT_FAILED',
  'EXPIRED',
  'CANCELLED',
];
export const REFUND_STATUS_VALUES = ['NONE', 'PENDING', 'SUCCEEDED', 'FAILED', 'MANUAL_REVIEW'];
export const TICKET_STATUS_VALUES = ['VALID', 'CHECKED_IN', 'CANCELLED'];

const bookingCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^CBK[A-Z0-9]{4,13}$/, 'Invalid bookingCode format');

const ticketCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^TK[A-Z0-9]{4,14}$/, 'Invalid ticketCode format');

export const bookingCodeParamSchema = z.object({
  bookingCode: bookingCodeSchema,
});

export const ticketCodeParamSchema = z.object({
  ticketCode: ticketCodeSchema,
});

export const showtimeIdParamSchema = z.object({
  showtimeId: z.uuid('Invalid showtimeId UUID'),
});

export const emailQrParamsSchema = z.object({
  ticketId: z.uuid('Invalid ticketId UUID'),
  signature: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, 'Invalid signature format'),
});

export const customerBookingsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(BOOKING_STATUS_VALUES).optional(),
    sort: z.enum(['createdAt', 'showtimeStartAt']).default('createdAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export const guestTicketAccessBodySchema = z
  .object({
    bookingCode: bookingCodeSchema,
    email: z.string().trim().toLowerCase().email('Valid booking email is required').max(255),
  })
  .strict();

export const staffAttendeesQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    q: z.string().trim().max(100).optional(),
    status: z.enum(TICKET_STATUS_VALUES).optional(),
  })
  .strict();

export const staffCheckInBodySchema = z
  .object({
    showtimeId: z.uuid('Invalid showtimeId UUID'),
    qrToken: z.string().trim().min(1, 'qrToken is required').max(200),
  })
  .strict();

export const publicBookingSummaryDtoSchema = z.object({
  bookingCode: bookingCodeSchema,
  status: z.enum(BOOKING_STATUS_VALUES),
  refundMethod: z.enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED']).optional(),
  refundStatus: z.enum(REFUND_STATUS_VALUES),
  paymentUrl: z.string().nullable(),
  showtime: z.object({
    id: z.uuid(),
    movieTitle: z.string(),
    cinemaName: z.string(),
    roomName: z.string(),
    startAt: z.string(),
    endAt: z.string(),
  }),
  contactMasked: z.object({
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
  }),
  seats: z.array(
    z.object({
      seatCode: z.string(),
      seatType: z.enum(['NORMAL', 'VIP', 'COUPLE']),
      priceVnd: z.number().int().min(0),
    }),
  ),
  combos: z.array(
    z.object({
      name: z.string(),
      quantity: z.number().int().positive(),
      unitPriceVnd: z.number().int().min(0),
    }),
  ),
  totalVnd: z.number().int().positive(),
  tickets: z.array(
    z.object({
      ticketCode: z.string(),
      seatCode: z.string(),
      status: z.enum(TICKET_STATUS_VALUES),
    }),
  ),
  canCancel: z.boolean(),
  expiresAt: z.string(),
  confirmedAt: z.string().nullable(),
});

export const customerBookingHistoryItemSchema = z.object({
  bookingId: z.uuid(),
  bookingCode: bookingCodeSchema,
  status: z.enum(BOOKING_STATUS_VALUES),
  refundMethod: z.enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED']).optional(),
  refundStatus: z.enum(REFUND_STATUS_VALUES),
  paymentUrl: z.string().nullable(),
  movieTitle: z.string(),
  cinemaName: z.string(),
  roomName: z.string(),
  showtimeStartAt: z.string(),
  seatCodes: z.array(z.string()),
  totalVnd: z.number().int().positive(),
  createdAt: z.string(),
});

export const ticketDetailDtoSchema = z.object({
  ticketCode: ticketCodeSchema,
  bookingCode: bookingCodeSchema,
  status: z.enum(TICKET_STATUS_VALUES),
  seatCode: z.string(),
  seatType: z.enum(['NORMAL', 'VIP', 'COUPLE']),
  refundStatus: z.enum(REFUND_STATUS_VALUES).optional(),
  refundMethod: z.enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED']).optional(),
  qrToken: z.string().nullable(),
  showtime: z.object({
    movieTitle: z.string(),
    cinemaName: z.string(),
    roomName: z.string(),
    startAt: z.string(),
  }),
  checkedInAt: z.string().nullable(),
});

export const staffAttendeeItemSchema = z.object({
  ticketCode: ticketCodeSchema,
  bookingCode: bookingCodeSchema,
  bookingStatus: z.enum(['CONFIRMED', 'CANCELLED']),
  ticketStatus: z.enum(TICKET_STATUS_VALUES),
  seatCode: z.string(),
  seatType: z.enum(['NORMAL', 'VIP', 'COUPLE']),
  customerName: z.string(),
  checkedInAt: z.string().nullable(),
});

export const staffCheckInVerifyEligibleDtoSchema = z.object({
  eligible: z.literal(true),
  status: z.literal('PENDING_CONFIRMATION'),
  ticketCode: ticketCodeSchema,
  bookingCode: bookingCodeSchema,
  seatCode: z.string(),
  customerName: z.string(),
  showtimeId: z.uuid(),
  showtimeStartAt: z.string(),
  showtimeEndAt: z.string(),
});

export const staffCheckInVerifyWrongShowtimeDtoSchema = z.object({
  eligible: z.literal(false),
  status: z.literal('WRONG_SHOWTIME'),
  reasonCode: z.literal('TICKET_WRONG_SHOWTIME'),
  targetShowtimeId: z.uuid(),
  showtimeStartAt: z.string(),
  showtimeEndAt: z.string(),
  ticketCode: ticketCodeSchema,
  bookingCode: bookingCodeSchema,
  seatCode: z.string(),
  customerName: z.string(),
});

export const staffCheckInVerifyResultDtoSchema = z.union([
  staffCheckInVerifyEligibleDtoSchema,
  staffCheckInVerifyWrongShowtimeDtoSchema,
]);

export const staffCheckInResultDtoSchema = z.object({
  ticketCode: ticketCodeSchema,
  bookingCode: bookingCodeSchema,
  seatCode: z.string(),
  customerName: z.string(),
  status: z.literal('CHECKED_IN'),
  checkedInAt: z.string(),
});

export function registerPublicBookingTicketsOpenApi(registry) {
  const publicLookupResponse = registry.register(
    'PublicBookingLookupResponse',
    createSuccessResponseSchema(publicBookingSummaryDtoSchema),
  );
  const ticketDetailResponse = registry.register(
    'TicketDetailResponse',
    createSuccessResponseSchema(ticketDetailDtoSchema),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/bookings/{bookingCode}',
    operationId: 'getPublicBookingByCode',
    tags: ['Bookings'],
    security: [],
    summary: 'Lookup booking status and masked details by booking code',
    request: { params: bookingCodeParamSchema },
    responses: {
      200: {
        description: 'Masked booking summary without qrToken',
        content: { 'application/json': { schema: publicLookupResponse } },
      },
      400: {
        description: 'Invalid bookingCode format',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      404: {
        description: 'Booking not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/tickets/email-qr/{ticketId}/{signature}',
    operationId: 'getEmailTicketQrImage',
    tags: ['Tickets'],
    security: [],
    summary: 'Serve signed QR code PNG for an eligible ticket embedded in transactional email',
    description:
      'Read-only unauthenticated endpoint authenticated via HMAC-SHA256 signature bound to ticket UUID, showtime end time, and QR key version. Returns 404 when invalid, expired, cancelled, checked in, or undergoing refund.',
    request: { params: emailQrParamsSchema },
    responses: {
      200: {
        description: 'QR code PNG image',
        content: {
          'image/png': {
            schema: { type: 'string', format: 'binary' },
          },
        },
      },
      404: {
        description: 'Ticket not found, invalid signature, or ticket ineligible for QR display',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/tickets/{ticketCode}/access',
    operationId: 'accessGuestTicketQr',
    tags: ['Tickets'],
    security: [],
    summary: 'Access guest ticket and QR token using bookingCode and booking email in body',
    request: {
      params: ticketCodeParamSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: guestTicketAccessBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Ticket detail with qrToken when booking is CONFIRMED',
        content: { 'application/json': { schema: ticketDetailResponse } },
      },
      400: {
        description: 'Invalid ticketCode parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      404: {
        description: 'Ticket or guest verification mismatch',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation failed',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      503: {
        description: 'QR signing secret unavailable',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}

export function registerCustomerBookingTicketsOpenApi(registry) {
  const historyResponse = registry.register(
    'CustomerBookingHistoryResponse',
    createPaginatedResponseSchema(customerBookingHistoryItemSchema),
  );
  const ticketDetailResponse = registry.register(
    'CustomerTicketDetailResponse',
    createSuccessResponseSchema(ticketDetailDtoSchema),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/users/me/bookings',
    operationId: 'listMyBookings',
    tags: ['Bookings'],
    security: [{ bearerAuth: [] }],
    summary: 'List authenticated customer booking history with effective expiration status',
    request: { query: customerBookingsQuerySchema },
    responses: {
      200: {
        description: 'Paginated booking history',
        content: { 'application/json': { schema: historyResponse } },
      },
      400: {
        description: 'Invalid query parameters',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Customer role required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/tickets/{ticketCode}',
    operationId: 'getCustomerTicketByCode',
    tags: ['Tickets'],
    security: [{ bearerAuth: [] }],
    summary: 'Get ticket detail and QR token for authenticated customer owner',
    request: { params: ticketCodeParamSchema },
    responses: {
      200: {
        description: 'Customer ticket detail',
        content: { 'application/json': { schema: ticketDetailResponse } },
      },
      400: {
        description: 'Invalid ticketCode parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Customer role required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Ticket not found or not owned by customer',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      503: {
        description: 'QR signing secret unavailable',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}

export function registerStaffBookingTicketsOpenApi(registry) {
  const attendeesResponse = registry.register(
    'StaffAttendeesResponse',
    createPaginatedResponseSchema(staffAttendeeItemSchema),
  );
  const checkInResponse = registry.register(
    'StaffCheckInResponse',
    createSuccessResponseSchema(staffCheckInResultDtoSchema),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/staff/showtimes/{showtimeId}/attendees',
    operationId: 'listStaffShowtimeAttendees',
    tags: ['Staff Check-in'],
    security: [{ bearerAuth: [] }],
    summary:
      'List tickets for a showtime in authorized cluster (or all clusters for admin) without qrToken',
    request: { params: showtimeIdParamSchema, query: staffAttendeesQuerySchema },
    responses: {
      200: {
        description: 'Paginated showtime attendees',
        content: { 'application/json': { schema: attendeesResponse } },
      },
      400: {
        description: 'Invalid parameters or query',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Insufficient role (staff, manager, or admin required)',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Showtime not found or outside assigned cluster',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  const checkInVerifyResponse = registry.register(
    'StaffCheckInVerifyResponse',
    createSuccessResponseSchema(staffCheckInVerifyResultDtoSchema),
  );
  registry.registerPath({
    method: 'post',
    path: '/api/v1/staff/check-ins/verify',
    operationId: 'verifyStaffTicket',
    tags: ['Staff Check-in'],
    security: [{ bearerAuth: [] }],
    summary: 'Read-only pre-check of a QR ticket before official check-in confirmation',
    description:
      'Validates staff cluster scope, QR HMAC signature, showtime match, check-in window, and ticket/booking status without mutating ticket state. Returns eligible=false with targetShowtimeId only when the ticket belongs to another showtime within the same authorized cluster.',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: staffCheckInBodySchema } },
      },
    },
    responses: {
      200: {
        description:
          'Ticket verified read-only (PENDING_CONFIRMATION) or wrong showtime inside authorized cluster (WRONG_SHOWTIME)',
        content: { 'application/json': { schema: checkInVerifyResponse } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Insufficient role (staff, manager, or admin required)',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Showtime or ticket not found, or showtime outside assigned cluster',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Ticket already checked in, cancelled, unconfirmed, or refund in progress',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description:
          'Validation failed, wrong showtime outside authorized cluster, or check-in window closed',
        content: {
          'application/json': {
            schema: z.union([validationErrorResponseSchema, errorResponseSchema]),
          },
        },
      },
      503: {
        description: 'QR signing secret or key version metadata unavailable',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/staff/check-ins',
    operationId: 'checkInStaffTicket',
    tags: ['Staff Check-in'],
    security: [{ bearerAuth: [] }],
    summary: 'Verify QR token and atomically check in ticket',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: staffCheckInBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Ticket checked in atomically',
        content: { 'application/json': { schema: checkInResponse } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Insufficient role (staff, manager, or admin required)',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Showtime or ticket not found, or showtime outside assigned cluster',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Ticket already checked in, cancelled, unconfirmed, or refund in progress',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation failed, wrong showtime, or check-in window closed',
        content: {
          'application/json': {
            schema: z.union([validationErrorResponseSchema, errorResponseSchema]),
          },
        },
      },
      503: {
        description: 'QR signing secret or key version metadata unavailable',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}
