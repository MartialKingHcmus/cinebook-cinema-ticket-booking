import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  createPaginatedResponseSchema,
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { createApp as createCoreApp } from '../src/app.js';
import {
  createBookingTicketsModule,
  createBookingTicketsService,
  createCustomerBookingTicketsRouter,
  createPublicBookingTicketsRouter,
  createStaffBookingTicketsRouter,
  deriveQrToken,
  hashQrToken,
} from '../src/modules/booking-tickets/index.js';
import {
  customerBookingHistoryItemSchema,
  publicBookingSummaryDtoSchema,
  staffAttendeeItemSchema,
  staffCheckInResultDtoSchema,
  staffCheckInVerifyResultDtoSchema,
  ticketDetailDtoSchema,
} from '../src/modules/booking-tickets/schemas.js';

const QR_SECRET = 'test-qr-secret-v1-at-least-16-chars';
const USER_1 = '01937610-0001-7000-8000-000000000001';
const USER_2 = '01937610-0001-7000-8000-000000000002';
const STAFF_CLUSTER_A = '01937610-0001-7000-8000-000000000099';
const MANAGER_CLUSTER_A = '01937610-0001-7000-8000-000000000098';
const CLUSTER_A = '01937640-1111-7000-8000-000000000001';
const CLUSTER_B = '01937640-1111-7000-8000-000000000002';
const SHOWTIME_A = '01937650-1111-7000-8000-000000000001';
const SHOWTIME_B = '01937650-1111-7000-8000-000000000002';
const BOOKING_GUEST_ID = '01937651-0001-7000-8000-000000000010';
const BOOKING_CUST_ID = '01937651-0001-7000-8000-000000000020';
const BOOKING_EXPIRED_ID = '01937651-0001-7000-8000-000000000030';
const TICKET_GUEST_ID = '01937652-0001-7000-8000-000000000001';
const TICKET_CUST_ID = '01937652-0001-7000-8000-000000000002';

function createMemoryRepository(initialNowIso = '2026-12-22T10:30:00.000Z') {
  const startFutureIso = '2026-12-22T11:00:00.000Z';
  const endFutureIso = '2026-12-22T13:00:00.000Z';

  const state = {
    nowIso: initialNowIso,
    staffClusterAssignments: new Map([
      [STAFF_CLUSTER_A, [CLUSTER_A]],
      [MANAGER_CLUSTER_A, [CLUSTER_A]],
    ]),
    showtimes: new Map([
      [SHOWTIME_A, { id: SHOWTIME_A, cinemaId: 'cin-a', clusterId: CLUSTER_A }],
      [SHOWTIME_B, { id: SHOWTIME_B, cinemaId: 'cin-b', clusterId: CLUSTER_B }],
    ]),
    bookings: new Map([
      [
        BOOKING_GUEST_ID,
        {
          id: BOOKING_GUEST_ID,
          bookingCode: 'CBK9F4K2M8',
          status: 'CONFIRMED',
          refundStatus: 'NONE',
          paymentUrl: null,
          userId: null,
          guestName: 'Nguyen Van A',
          guestEmail: 'khach@example.com',
          guestPhone: '0901234567',
          showtimeId: SHOWTIME_A,
          showtimeStartAt: '2026-12-22T15:00:00.000Z',
          showtimeEndAt: '2026-12-22T17:00:00.000Z',
          totalVnd: 295000,
          expiresAt: '2026-12-22T10:15:00.000Z',
          confirmedAt: '2026-12-22T10:05:00.000Z',
          createdAt: '2026-12-22T10:00:00.000Z',
          movieTitle: 'Dune: Part Two',
          cinemaName: 'Cinebook Nguyen Du',
          roomName: 'Phong 02',
          seats: [{ seatCode: 'F05', seatType: 'VIP', priceVnd: 115000 }],
          combos: [{ name: 'Combo Bap Nuoc 1', quantity: 1, unitPriceVnd: 65000 }],
        },
      ],
      [
        BOOKING_CUST_ID,
        {
          id: BOOKING_CUST_ID,
          bookingCode: 'CBKCUST0001',
          status: 'CONFIRMED',
          refundStatus: 'NONE',
          paymentUrl: null,
          userId: USER_1,
          userFullName: 'Customer One',
          userEmail: 'cust1@example.com',
          userPhone: '0912345678',
          showtimeId: SHOWTIME_A,
          showtimeStartAt: startFutureIso,
          showtimeEndAt: endFutureIso,
          totalVnd: 115000,
          expiresAt: '2026-12-22T10:15:00.000Z',
          confirmedAt: '2026-12-22T10:05:00.000Z',
          createdAt: '2026-12-22T10:01:00.000Z',
          movieTitle: 'Dune: Part Two',
          cinemaName: 'Cinebook Nguyen Du',
          roomName: 'Phong 02',
          seats: [{ seatCode: 'A01', seatType: 'NORMAL', priceVnd: 115000 }],
          combos: [],
        },
      ],
      [
        BOOKING_EXPIRED_ID,
        {
          id: BOOKING_EXPIRED_ID,
          bookingCode: 'CBKEXP00001',
          status: 'PENDING_PAYMENT',
          refundStatus: 'NONE',
          paymentUrl: 'https://pay.test/cbkexp',
          userId: USER_1,
          userFullName: 'Customer One',
          userEmail: 'cust1@example.com',
          userPhone: null,
          showtimeId: SHOWTIME_A,
          showtimeStartAt: startFutureIso,
          showtimeEndAt: endFutureIso,
          totalVnd: 115000,
          expiresAt: '2026-12-22T10:20:00.000Z',
          confirmedAt: null,
          createdAt: '2026-12-22T10:10:00.000Z',
          movieTitle: 'Dune: Part Two',
          cinemaName: 'Cinebook Nguyen Du',
          roomName: 'Phong 02',
          seats: [{ seatCode: 'A02', seatType: 'NORMAL', priceVnd: 115000 }],
          combos: [],
        },
      ],
    ]),
    tickets: new Map([
      [
        TICKET_GUEST_ID,
        {
          id: TICKET_GUEST_ID,
          bookingId: BOOKING_GUEST_ID,
          ticketCode: 'TK7M9P2Q8X',
          showtimeId: SHOWTIME_A,
          seatCode: 'F05',
          seatType: 'VIP',
          qrKeyVersion: 1,
          qrTokenHash: hashQrToken(deriveQrToken(TICKET_GUEST_ID, 1, QR_SECRET)),
          status: 'VALID',
          checkedInAt: null,
          checkedInBy: null,
        },
      ],
      [
        TICKET_CUST_ID,
        {
          id: TICKET_CUST_ID,
          bookingId: BOOKING_CUST_ID,
          ticketCode: 'TKCUST0001',
          showtimeId: SHOWTIME_A,
          seatCode: 'A01',
          seatType: 'NORMAL',
          qrKeyVersion: 1,
          qrTokenHash: hashQrToken(deriveQrToken(TICKET_CUST_ID, 1, QR_SECRET)),
          status: 'VALID',
          checkedInAt: null,
          checkedInBy: null,
        },
      ],
    ]),
    events: [],
  };

  return {
    state,
    async findPublicBookingSummary(bookingCode) {
      const b = [...state.bookings.values()].find((item) => item.bookingCode === bookingCode);
      if (!b) return null;
      const tickets = [...state.tickets.values()]
        .filter((t) => t.bookingId === b.id)
        .map((t) => ({ ticketCode: t.ticketCode, seatCode: t.seatCode, status: t.status }));
      return { ...b, serverNow: state.nowIso, tickets };
    },
    async listCustomerBookings(userId, { page, pageSize, status }) {
      const nowMs = Date.parse(state.nowIso);
      let list = [...state.bookings.values()]
        .filter((b) => b.userId === userId)
        .map((b) => {
          const effectiveStatus =
            b.status === 'PENDING_PAYMENT' && Date.parse(b.expiresAt) <= nowMs
              ? 'EXPIRED'
              : b.status;
          return {
            bookingId: b.id,
            bookingCode: b.bookingCode,
            status: effectiveStatus,
            refundStatus: b.refundStatus,
            paymentUrl: effectiveStatus === 'PENDING_PAYMENT' ? b.paymentUrl : null,
            movieTitle: b.movieTitle,
            cinemaName: b.cinemaName,
            roomName: b.roomName,
            showtimeStartAt: b.showtimeStartAt,
            seatCodes: b.seats.map((s) => s.seatCode),
            totalVnd: b.totalVnd,
            createdAt: b.createdAt,
          };
        });
      if (status) {
        list = list.filter((item) => item.status === status);
      }
      const totalItems = list.length;
      const offset = (page - 1) * pageSize;
      return { totalItems, items: list.slice(offset, offset + pageSize) };
    },
    async findTicketDetailForCustomer(ticketCode, userId) {
      const t = [...state.tickets.values()].find((item) => item.ticketCode === ticketCode);
      if (!t) return null;
      const b = state.bookings.get(t.bookingId);
      if (!b || b.userId !== userId) return null;
      return {
        id: t.id,
        ticketCode: t.ticketCode,
        bookingCode: b.bookingCode,
        bookingStatus: b.status,
        status: t.status,
        seatCode: t.seatCode,
        seatType: t.seatType,
        qrKeyVersion: t.qrKeyVersion,
        qrTokenHash: t.qrTokenHash,
        movieTitle: b.movieTitle,
        cinemaName: b.cinemaName,
        roomName: b.roomName,
        showtimeStartAt: b.showtimeStartAt,
        checkedInAt: t.checkedInAt,
      };
    },
    async findTicketDetailForGuest(ticketCode, bookingCode, email) {
      const t = [...state.tickets.values()].find((item) => item.ticketCode === ticketCode);
      if (!t) return null;
      const b = state.bookings.get(t.bookingId);
      if (
        !b ||
        b.userId !== null ||
        b.bookingCode !== bookingCode ||
        b.guestEmail.toLowerCase() !== email
      ) {
        return null;
      }
      return {
        id: t.id,
        ticketCode: t.ticketCode,
        bookingCode: b.bookingCode,
        bookingStatus: b.status,
        status: t.status,
        seatCode: t.seatCode,
        seatType: t.seatType,
        qrKeyVersion: t.qrKeyVersion,
        qrTokenHash: t.qrTokenHash,
        movieTitle: b.movieTitle,
        cinemaName: b.cinemaName,
        roomName: b.roomName,
        showtimeStartAt: b.showtimeStartAt,
        checkedInAt: t.checkedInAt,
      };
    },
    async findShowtimeScope(showtimeId) {
      return state.showtimes.get(showtimeId) ?? null;
    },
    async listStaffUserActiveClusterIds(userId) {
      return state.staffClusterAssignments.get(userId) ?? [];
    },
    async listShowtimeAttendees(showtimeId, { page, pageSize, q, status }) {
      let rows = [...state.tickets.values()]
        .map((t) => ({ ticket: t, booking: state.bookings.get(t.bookingId) }))
        .filter(
          ({ booking }) =>
            booking &&
            booking.showtimeId === showtimeId &&
            ['CONFIRMED', 'CANCELLED'].includes(booking.status),
        );
      if (status) {
        rows = rows.filter(({ ticket }) => ticket.status === status);
      }
      if (q) {
        const needle = q.trim().toLowerCase();
        rows = rows.filter(
          ({ ticket, booking }) =>
            booking.bookingCode.toLowerCase().includes(needle) ||
            ticket.ticketCode.toLowerCase().includes(needle) ||
            ticket.seatCode.toLowerCase().includes(needle),
        );
      }
      const totalItems = rows.length;
      const offset = (page - 1) * pageSize;
      return {
        totalItems,
        items: rows.slice(offset, offset + pageSize).map(({ ticket, booking }) => ({
          ticketCode: ticket.ticketCode,
          bookingCode: booking.bookingCode,
          bookingStatus: booking.status,
          ticketStatus: ticket.status,
          seatCode: ticket.seatCode,
          seatType: ticket.seatType,
          customerName: booking.userId ? booking.userFullName : booking.guestName,
          checkedInAt: ticket.checkedInAt,
        })),
      };
    },
    async findTicketByQrHash(qrTokenHash) {
      const t = [...state.tickets.values()].find((item) => item.qrTokenHash === qrTokenHash);
      if (!t) return null;
      const b = state.bookings.get(t.bookingId);
      return {
        ticketId: t.id,
        ticketCode: t.ticketCode,
        bookingId: t.bookingId,
        bookingCode: b.bookingCode,
        showtimeId: t.showtimeId,
        ticketStatus: t.status,
        checkedInAt: t.checkedInAt,
        qrKeyVersion: t.qrKeyVersion,
        qrTokenHash: t.qrTokenHash,
        bookingStatus: b.status,
        refundStatus: b.refundStatus,
        showtimeStartAt: b.showtimeStartAt,
        showtimeEndAt: b.showtimeEndAt,
        seatCode: t.seatCode,
        customerName: b.userId ? b.userFullName : b.guestName,
        serverNow: state.nowIso,
      };
    },
    async checkInTicketAtomically({ ticketId, bookingId, showtimeId, staffId }) {
      const b = state.bookings.get(bookingId);
      const t = state.tickets.get(ticketId);
      if (!b || !t) throw new Error('Missing record');
      if (b.status === 'CANCELLED' || t.status === 'CANCELLED') {
        const err = new Error('Cancelled');
        err.isAppError = true;
        err.status = 409;
        err.code = 'TICKET_CANCELLED';
        throw err;
      }
      if (!['NONE', 'FAILED'].includes(b.refundStatus)) {
        const err = new Error('Refunding');
        err.isAppError = true;
        err.status = 409;
        err.code = 'REFUND_IN_PROGRESS';
        throw err;
      }
      if (t.status !== 'VALID') {
        const err = new Error('Used');
        err.isAppError = true;
        err.status = 409;
        err.code = 'TICKET_ALREADY_USED';
        err.details = { ticketCode: t.ticketCode, checkedInAt: t.checkedInAt };
        throw err;
      }
      t.status = 'CHECKED_IN';
      t.checkedInAt = state.nowIso;
      t.checkedInBy = staffId;
      state.events.push({ type: 'TICKET_CHECKED_IN', showtimeId, ticketCode: t.ticketCode });
      return {
        ticketCode: t.ticketCode,
        bookingCode: b.bookingCode,
        seatCode: t.seatCode,
        customerName: b.userId ? b.userFullName : b.guestName,
        status: 'CHECKED_IN',
        checkedInAt: t.checkedInAt,
      };
    },
  };
}

function createTestApp(repository) {
  const service = createBookingTicketsService({
    repository,
    qrSecrets: { 1: QR_SECRET },
  });

  const usersByToken = new Map([
    ['customer-1', { id: USER_1, roles: ['CUSTOMER'] }],
    ['customer-2', { id: USER_2, roles: ['CUSTOMER'] }],
    ['staff-a', { id: STAFF_CLUSTER_A, roles: ['STAFF'], clusterIds: [CLUSTER_A] }],
    ['manager-a', { id: MANAGER_CLUSTER_A, roles: ['MANAGER'], clusterIds: [CLUSTER_A] }],
    ['admin-1', { id: '01937650-0000-7000-8000-000000000099', roles: ['ADMIN'] }],
  ]);

  const authenticate = (req, res, next) => {
    const auth = req.get('Authorization');
    if (!auth?.startsWith('Bearer ')) {
      return res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'Authentication required', requestId: req.id },
      });
    }
    const user = usersByToken.get(auth.slice('Bearer '.length));
    if (!user) {
      return res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'Invalid token', requestId: req.id },
      });
    }
    req.user = user;
    return next();
  };

  const authorize =
    (...allowedRoles) =>
    (req, res, next) => {
      const allowed = new Set(allowedRoles.map((r) => r.toUpperCase()));
      const userRoles = (req.user?.roles ?? []).map((r) => String(r).toUpperCase());
      if (!userRoles.some((r) => allowed.has(r))) {
        return res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'Insufficient role', requestId: req.id },
        });
      }
      return next();
    };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.id = 'req_test_01';
    next();
  });

  app.use('/api/v1', createPublicBookingTicketsRouter({ service }));
  app.use('/api/v1', createCustomerBookingTicketsRouter({ service, authenticate, authorize }));
  app.use('/api/v1', createStaffBookingTicketsRouter({ service, authenticate, authorize }));
  return { app, service };
}

describe('booking-tickets API routes and wire contracts', () => {
  it('returns masked public booking lookup without leaking qrToken or full PII', async () => {
    const repository = createMemoryRepository();
    const { app } = createTestApp(repository);

    const res = await request(app).get('/api/v1/bookings/cbk9f4k2m8');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(createSuccessResponseSchema(publicBookingSummaryDtoSchema).parse(res.body)).toEqual(
      res.body,
    );
    expect(res.body.data.contactMasked).toEqual({
      name: 'N*** A',
      email: 'kh***@example.com',
      phone: '******4567',
    });
    expect(res.body.data.canCancel).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('qrToken');
    expect(JSON.stringify(res.body)).not.toContain('khach@example.com');

    const badCode = await request(app).get('/api/v1/bookings/INVALID');
    expect(badCode.status).toBe(400);
    expect(validationErrorResponseSchema.parse(badCode.body).error.code).toBe('INVALID_REQUEST');

    const missing = await request(app).get('/api/v1/bookings/CBKZZZZZZZ');
    expect(missing.status).toBe(404);
    expect(errorResponseSchema.parse(missing.body).error.code).toBe('BOOKING_NOT_FOUND');
  });

  it('projects effective EXPIRED status on customer booking history without mutating DB', async () => {
    const repository = createMemoryRepository();
    const { app } = createTestApp(repository);

    const resAll = await request(app)
      .get('/api/v1/users/me/bookings')
      .set('Authorization', 'Bearer customer-1');
    expect(resAll.status).toBe(200);
    expect(resAll.headers['cache-control']).toBe('no-store');
    expect(
      createPaginatedResponseSchema(customerBookingHistoryItemSchema).parse(resAll.body),
    ).toEqual(resAll.body);

    const expiredItem = resAll.body.data.find((b) => b.bookingCode === 'CBKEXP00001');
    expect(expiredItem.status).toBe('EXPIRED');
    expect(expiredItem.paymentUrl).toBeNull();
    // Raw record remained PENDING_PAYMENT (zero write locks in read endpoint).
    expect(repository.state.bookings.get(BOOKING_EXPIRED_ID).status).toBe('PENDING_PAYMENT');

    const onlyExpired = await request(app)
      .get('/api/v1/users/me/bookings?status=EXPIRED')
      .set('Authorization', 'Bearer customer-1');
    expect(onlyExpired.status).toBe(200);
    expect(onlyExpired.body.data).toHaveLength(1);
    expect(onlyExpired.body.meta.totalItems).toBe(1);

    const invalidQuery = await request(app)
      .get('/api/v1/users/me/bookings?pageSize=200')
      .set('Authorization', 'Bearer customer-1');
    expect(invalidQuery.status).toBe(400);
    expect(validationErrorResponseSchema.parse(invalidQuery.body).error.code).toBe(
      'INVALID_REQUEST',
    );
  });

  it('issues qrToken only to verified owner customer or guest with matching bookingCode+email', async () => {
    const repository = createMemoryRepository();
    const { app } = createTestApp(repository);

    const custOk = await request(app)
      .get('/api/v1/tickets/TKCUST0001')
      .set('Authorization', 'Bearer customer-1');
    expect(custOk.status).toBe(200);
    expect(custOk.headers['cache-control']).toBe('no-store');
    expect(createSuccessResponseSchema(ticketDetailDtoSchema).parse(custOk.body)).toEqual(
      custOk.body,
    );
    expect(custOk.body.data.qrToken).toMatch(/^CBK\./);

    // Anti-IDOR for another customer.
    const custIdor = await request(app)
      .get('/api/v1/tickets/TKCUST0001')
      .set('Authorization', 'Bearer customer-2');
    expect(custIdor.status).toBe(404);

    // Guest ticket access via POST body (never email in query).
    const guestOk = await request(app)
      .post('/api/v1/tickets/TK7M9P2Q8X/access')
      .send({ bookingCode: 'CBK9F4K2M8', email: 'KHACH@example.com' });
    expect(guestOk.status).toBe(200);
    expect(guestOk.body.data.qrToken).toMatch(/^CBK\./);

    const guestWrongEmail = await request(app)
      .post('/api/v1/tickets/TK7M9P2Q8X/access')
      .send({ bookingCode: 'CBK9F4K2M8', email: 'wrong@example.com' });
    expect(guestWrongEmail.status).toBe(404);
  });

  it('enforces staff cluster scope, window boundaries, check-in error precedence, and fails closed', async () => {
    const repository = createMemoryRepository();
    const { app, service } = createTestApp(repository);

    // Fail closed if authenticate or authorize middleware omitted.
    expect(() => createCustomerBookingTicketsRouter({ service })).toThrow(/authenticate/);
    expect(() => createStaffBookingTicketsRouter({ service })).toThrow(/authenticate/);
    expect(() =>
      createBookingTicketsModule({
        database: {},
        qrSecrets: { 1: 'short' },
        authenticate: (_r, _s, n) => n(),
        authorize: () => (_r, _s, n) => n(),
      }),
    ).toThrow(/QR secret/);

    // Staff attendees list matches schema and excludes qrToken.
    const attendeesRes = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_A}/attendees`)
      .set('Authorization', 'Bearer staff-a');
    expect(attendeesRes.status).toBe(200);
    expect(createPaginatedResponseSchema(staffAttendeeItemSchema).parse(attendeesRes.body)).toEqual(
      attendeesRes.body,
    );
    expect(JSON.stringify(attendeesRes.body)).not.toContain('qrToken');

    // Out-of-cluster showtime -> 404 SHOWTIME_NOT_FOUND (anti-IDOR) on both attendees and check-ins.
    const MISSING_SHOWTIME_ID = '01937650-1111-7000-8000-000000000999';
    const crossClusterAttendees = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_B}/attendees`)
      .set('Authorization', 'Bearer staff-a');
    expect(crossClusterAttendees.status).toBe(404);
    expect(errorResponseSchema.parse(crossClusterAttendees.body).error.code).toBe(
      'SHOWTIME_NOT_FOUND',
    );
    const missingShowtimeAttendees = await request(app)
      .get(`/api/v1/staff/showtimes/${MISSING_SHOWTIME_ID}/attendees`)
      .set('Authorization', 'Bearer staff-a');
    expect(missingShowtimeAttendees.status).toBe(404);
    expect(errorResponseSchema.parse(missingShowtimeAttendees.body).error).toMatchObject({
      code: 'SHOWTIME_NOT_FOUND',
      message: crossClusterAttendees.body.error.message,
    });

    const custQr = deriveQrToken(TICKET_CUST_ID, 1, QR_SECRET);
    const crossClusterCheckIn = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_B, qrToken: custQr });
    expect(crossClusterCheckIn.status).toBe(404);
    expect(errorResponseSchema.parse(crossClusterCheckIn.body).error.code).toBe(
      'SHOWTIME_NOT_FOUND',
    );

    // Unauthenticated requests -> 401 UNAUTHENTICATED.
    const unauthAttendees = await request(app).get(
      `/api/v1/staff/showtimes/${SHOWTIME_A}/attendees`,
    );
    expect(unauthAttendees.status).toBe(401);
    expect(errorResponseSchema.parse(unauthAttendees.body).error.code).toBe('UNAUTHENTICATED');

    const unauthVerify = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(unauthVerify.status).toBe(401);
    expect(errorResponseSchema.parse(unauthVerify.body).error.code).toBe('UNAUTHENTICATED');

    const unauthCheckIn = await request(app)
      .post('/api/v1/staff/check-ins')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(unauthCheckIn.status).toBe(401);
    expect(errorResponseSchema.parse(unauthCheckIn.body).error.code).toBe('UNAUTHENTICATED');

    // Malformed / unknown QR -> 404 TICKET_NOT_FOUND.
    const badQr = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: 'not-a-valid-qr' });
    expect(badQr.status).toBe(404);

    // Ticket from another showtime or closed window -> 422.
    const guestQr = deriveQrToken(TICKET_GUEST_ID, 1, QR_SECRET);
    const closedWindow = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: guestQr });
    expect(closedWindow.status).toBe(422);
    expect(closedWindow.body.error.code).toBe('CHECKIN_WINDOW_CLOSED');

    // Valid check-in succeeds -> 200, second check-in fails -> 409 TICKET_ALREADY_USED.
    const checkInOk = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(checkInOk.status).toBe(200);
    expect(checkInOk.headers['cache-control']).toBe('no-store');
    expect(createSuccessResponseSchema(staffCheckInResultDtoSchema).parse(checkInOk.body)).toEqual(
      checkInOk.body,
    );

    const checkInTwice = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(checkInTwice.status).toBe(409);
    expect(checkInTwice.body.error.code).toBe('TICKET_ALREADY_USED');

    // Shared core app must stay untouched / not mount TV4 routes prematurely.
    const coreApp = createCoreApp({
      database: { raw: async () => ({ rows: [{ '?column?': 1 }] }) },
      settings: {
        nodeEnv: 'test',
        port: 3001,
        databaseUrl: 'postgresql://localhost/cinebook_test',
        webOrigin: 'http://localhost:5173',
      },
    });
    const unmounted = await request(coreApp).get(`/api/v1/bookings/${randomUUID()}`);
    expect(unmounted.status).toBe(404);
  });

  it('allows MANAGER cluster access per registry and enforces service-level role check', async () => {
    const repository = createMemoryRepository();
    const { app, service } = createTestApp(repository);

    const managerOk = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_A}/attendees`)
      .set('Authorization', 'Bearer manager-a');
    expect(managerOk.status).toBe(200);

    const MISSING_SHOWTIME_ID = '01937650-1111-7000-8000-000000000999';
    const managerOut = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_B}/attendees`)
      .set('Authorization', 'Bearer manager-a');
    expect(managerOut.status).toBe(404);
    expect(errorResponseSchema.parse(managerOut.body).error.code).toBe('SHOWTIME_NOT_FOUND');

    const managerMissing = await request(app)
      .get(`/api/v1/staff/showtimes/${MISSING_SHOWTIME_ID}/attendees`)
      .set('Authorization', 'Bearer manager-a');
    expect(managerMissing.status).toBe(404);
    expect(errorResponseSchema.parse(managerMissing.body).error).toMatchObject({
      code: 'SHOWTIME_NOT_FOUND',
      message: managerOut.body.error.message,
    });

    // Admin has global access across clusters, and still gets 404 on nonexistent showtimes.
    const adminA = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_A}/attendees`)
      .set('Authorization', 'Bearer admin-1');
    expect(adminA.status).toBe(200);
    const adminB = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_B}/attendees`)
      .set('Authorization', 'Bearer admin-1');
    expect(adminB.status).toBe(200);
    const adminMissing = await request(app)
      .get(`/api/v1/staff/showtimes/${MISSING_SHOWTIME_ID}/attendees`)
      .set('Authorization', 'Bearer admin-1');
    expect(adminMissing.status).toBe(404);
    expect(errorResponseSchema.parse(adminMissing.body).error.code).toBe('SHOWTIME_NOT_FOUND');

    // Customer gets 403 FORBIDDEN on both existing AND nonexistent showtimes (no existence probe).
    const customerExisting = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_A}/attendees`)
      .set('Authorization', 'Bearer customer-1');
    expect(customerExisting.status).toBe(403);
    expect(errorResponseSchema.parse(customerExisting.body).error.code).toBe('FORBIDDEN');
    const customerMissing = await request(app)
      .get(`/api/v1/staff/showtimes/${MISSING_SHOWTIME_ID}/attendees`)
      .set('Authorization', 'Bearer customer-1');
    expect(customerMissing.status).toBe(403);
    expect(errorResponseSchema.parse(customerMissing.body).error.code).toBe('FORBIDDEN');

    await expect(
      service.listStaffShowtimeAttendees(
        { id: USER_1, roles: ['CUSTOMER'], clusterIds: [CLUSTER_A] },
        SHOWTIME_A,
        { page: 1, pageSize: 20, sort: 'seatCode', order: 'asc' },
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      service.listStaffShowtimeAttendees(
        { id: USER_1, roles: ['CUSTOMER'], clusterIds: [CLUSTER_A] },
        MISSING_SHOWTIME_ID,
        { page: 1, pageSize: 20, sort: 'seatCode', order: 'asc' },
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('enforces built-in rate limits on public endpoints and ignores spoofed X-Forwarded-For', async () => {
    const repository = createMemoryRepository();
    const { app } = createTestApp(repository);

    for (let i = 0; i < 30; i += 1) {
      const ok = await request(app)
        .get('/api/v1/bookings/CBK9F4K2M8')
        .set('X-Forwarded-For', `198.51.100.${i + 1}`);
      expect(ok.status).toBe(200);
    }

    const blockedLookup = await request(app)
      .get('/api/v1/bookings/CBK9F4K2M8')
      .set('X-Forwarded-For', '203.0.113.250');
    expect(blockedLookup.status).toBe(429);
    expect(blockedLookup.headers['cache-control']).toBe('no-store');
    expect(errorResponseSchema.parse(blockedLookup.body).error.code).toBe('RATE_LIMITED');

    for (let i = 0; i < 30; i += 1) {
      const okGuest = await request(app)
        .post('/api/v1/tickets/TK7M9P2Q8X/access')
        .set('X-Forwarded-For', `198.51.101.${i + 1}`)
        .send({ bookingCode: 'CBK9F4K2M8', email: 'khach@example.com' });
      expect(okGuest.status).toBe(200);
    }

    const blockedGuest = await request(app)
      .post('/api/v1/tickets/TK7M9P2Q8X/access')
      .set('X-Forwarded-For', '203.0.113.251')
      .send({ bookingCode: 'CBK9F4K2M8', email: 'khach@example.com' });
    expect(blockedGuest.status).toBe(429);
    expect(blockedGuest.headers['cache-control']).toBe('no-store');
    expect(errorResponseSchema.parse(blockedGuest.body).error.code).toBe('RATE_LIMITED');
  });

  it('R37-F01..F05: enforces short-email/unicode masking, bookingCode rate limit across IPs, authoritative cluster lookup, QR integrity 503, and OpenAPI error schemas', async () => {
    const repository = createMemoryRepository();
    const shortBooking = repository.state.bookings.get(BOOKING_GUEST_ID);
    shortBooking.guestEmail = 'ab@example.com';

    const { app, service } = createTestApp(repository);

    // R37-F01: <=2 local-part chars mask completely without revealing local prefix
    const maskedRes = await request(app).get('/api/v1/bookings/CBK9F4K2M8');
    expect(maskedRes.status).toBe(200);
    expect(maskedRes.body.data.contactMasked.email).toBe('***@example.com');

    // R37-F02: per-bookingCode rate limiter blocks across distinct client IPs and case variants
    const multiIpService = createBookingTicketsService({
      repository,
      qrSecrets: { 1: QR_SECRET },
    });
    const multiIpApp = express();
    multiIpApp.set('trust proxy', (ip) => ip === '127.0.0.1' || ip === '::ffff:127.0.0.1');
    multiIpApp.use((req, _res, next) => {
      req.id = 'req_code_rl';
      next();
    });
    multiIpApp.use('/api/v1', createPublicBookingTicketsRouter({ service: multiIpService }));
    for (let i = 0; i < 30; i += 1) {
      const code = i % 2 === 0 ? 'cbk9f4k2m8' : 'CBK9F4K2M8';
      const ok = await request(multiIpApp)
        .get(`/api/v1/bookings/${code}`)
        .set('X-Forwarded-For', `198.51.120.${i + 1}`);
      expect(ok.status).toBe(200);
    }
    const blockedByCode = await request(multiIpApp)
      .get('/api/v1/bookings/cbk9f4k2m8')
      .set('X-Forwarded-For', '203.0.113.199');
    expect(blockedByCode.status).toBe(429);
    expect(blockedByCode.headers['cache-control']).toBe('no-store');
    expect(errorResponseSchema.parse(blockedByCode.body).error.code).toBe('RATE_LIMITED');

    // R37-F03: stale actor.clusterIds cannot bypass revoked DB assignment (reads AND check-ins -> 404 anti-IDOR)
    repository.state.staffClusterAssignments.set(STAFF_CLUSTER_A, []);
    const staleRes = await request(app)
      .get(`/api/v1/staff/showtimes/${SHOWTIME_A}/attendees`)
      .set('Authorization', 'Bearer staff-a');
    expect(staleRes.status).toBe(404);
    expect(errorResponseSchema.parse(staleRes.body).error.code).toBe('SHOWTIME_NOT_FOUND');

    const custQrValid = deriveQrToken(TICKET_CUST_ID, 1, QR_SECRET);
    const staleCheckIn = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQrValid });
    expect(staleCheckIn.status).toBe(404);
    expect(errorResponseSchema.parse(staleCheckIn.body).error.code).toBe('SHOWTIME_NOT_FOUND');

    // R37-F03-R01: missing authoritative assignment verifier fails closed even with actor.clusterIds
    const serviceWithoutVerifier = createBookingTicketsService({
      repository: {
        findShowtimeScope: repository.findShowtimeScope,
        findTicketByQrHash: repository.findTicketByQrHash,
      },
      qrSecrets: { 1: QR_SECRET },
    });
    await expect(
      serviceWithoutVerifier.checkInStaffTicket(
        { id: MANAGER_CLUSTER_A, roles: ['MANAGER'], clusterIds: [CLUSTER_A] },
        { showtimeId: SHOWTIME_A, qrToken: custQrValid },
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Restore staff assignment and test R37-F04/F05-R01 QR integrity & missing keyVersion metadata -> 503
    repository.state.staffClusterAssignments.set(STAFF_CLUSTER_A, [CLUSTER_A]);
    const custTicket = repository.state.tickets.get(TICKET_CUST_ID);
    const origKeyVersion = custTicket.qrKeyVersion;
    custTicket.qrKeyVersion = undefined;
    const missingMetaCheckIn = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQrValid });
    expect(missingMetaCheckIn.status).toBe(503);
    expect(errorResponseSchema.parse(missingMetaCheckIn.body).error.code).toBe(
      'QR_SIGNING_UNAVAILABLE',
    );
    custTicket.qrKeyVersion = origKeyVersion;

    custTicket.qrTokenHash = '0'.repeat(64);
    const tamperedQrRes = await request(app)
      .get(`/api/v1/tickets/${custTicket.ticketCode}`)
      .set('Authorization', 'Bearer customer-1');
    expect(tamperedQrRes.status).toBe(503);
    expect(errorResponseSchema.parse(tamperedQrRes.body).error.code).toBe('QR_SIGNING_UNAVAILABLE');
    expect(JSON.stringify(tamperedQrRes.body)).not.toContain(QR_SECRET);
    expect(JSON.stringify(tamperedQrRes.body)).not.toContain('0'.repeat(64));

    custTicket.qrKeyVersion = 99;
    await expect(
      service.getCustomerTicketByCode(custTicket.ticketCode, USER_1),
    ).rejects.toMatchObject({
      status: 503,
      code: 'QR_SIGNING_UNAVAILABLE',
    });

    // R37-F05-R01: legacy single-string secret rejects v2 tickets & customer history invalid query returns 400 INVALID_REQUEST
    const badHistoryQuery = await request(app)
      .get('/api/v1/users/me/bookings?pageSize=101')
      .set('Authorization', 'Bearer customer-1');
    expect(badHistoryQuery.status).toBe(400);
    expect(validationErrorResponseSchema.parse(badHistoryQuery.body).error.code).toBe(
      'INVALID_REQUEST',
    );

    // R37-F05: domain 422 matches errorResponseSchema while validation 422 matches validationErrorResponseSchema
    const validation422 = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: 'not-a-uuid' });
    expect(validation422.status).toBe(422);
    expect(validationErrorResponseSchema.parse(validation422.body).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const guestQr = deriveQrToken(TICKET_GUEST_ID, 1, QR_SECRET);
    const domain422 = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: guestQr });
    expect(domain422.status).toBe(422);
    expect(errorResponseSchema.parse(domain422.body).error.code).toBe('CHECKIN_WINDOW_CLOSED');
  });

  it('BE-02: POST /api/v1/staff/check-ins/verify is strictly read-only and matches OpenAPI contract across all status/scope cases', async () => {
    const SHOWTIME_A2 = '01937650-1111-7000-8000-000000000003';
    const repository = createMemoryRepository();
    const origCheckIn = repository.checkInTicketAtomically.bind(repository);
    let checkInCalls = 0;
    repository.checkInTicketAtomically = async (...args) => {
      checkInCalls += 1;
      return origCheckIn(...args);
    };
    const origFindShowtime = repository.findShowtimeScope.bind(repository);
    repository.findShowtimeScope = async (sid) => {
      if (sid === SHOWTIME_A2) {
        const aScope = await origFindShowtime(SHOWTIME_A);
        return { ...aScope, showtimeId: SHOWTIME_A2 };
      }
      return origFindShowtime(sid);
    };
    const origFindByHash = repository.findTicketByQrHash.bind(repository);
    const ticketOverrides = new Map();
    repository.findTicketByQrHash = async (hash) => {
      const base = await origFindByHash(hash);
      if (!base) return null;
      const ov = ticketOverrides.get(base.ticketId);
      return ov ? { ...base, ...ov } : base;
    };

    const { app } = createTestApp(repository);
    const custQr = deriveQrToken(TICKET_CUST_ID, 1, QR_SECRET);
    const guestQr = deriveQrToken(TICKET_GUEST_ID, 1, QR_SECRET);

    // 1. Valid read-only verify -> 200 PENDING_CONFIRMATION, zero mutation.
    const okRes = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(okRes.status).toBe(200);
    expect(okRes.headers['cache-control']).toBe('no-store');
    expect(
      createSuccessResponseSchema(staffCheckInVerifyResultDtoSchema).parse(okRes.body).data,
    ).toMatchObject({
      eligible: true,
      status: 'PENDING_CONFIRMATION',
      showtimeId: SHOWTIME_A,
    });
    expect(checkInCalls).toBe(0);

    // Subsequent official check-in still succeeds (verify did NOT consume the ticket).
    const officialRes = await request(app)
      .post('/api/v1/staff/check-ins')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(officialRes.status).toBe(200);
    expect(checkInCalls).toBe(1);

    // 2. Duplicate already-checked-in -> 409 TICKET_ALREADY_USED.
    const dupRes = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(dupRes.status).toBe(409);
    expect(errorResponseSchema.parse(dupRes.body).error.code).toBe('TICKET_ALREADY_USED');

    // 3. Invalid QR -> 404 TICKET_NOT_FOUND; cross-cluster staff -> 403.
    const invalidRes = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: 'invalid-qr' });
    expect(invalidRes.status).toBe(404);
    expect(errorResponseSchema.parse(invalidRes.body).error.code).toBe('TICKET_NOT_FOUND');

    const crossClusterRes = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_B, qrToken: custQr });
    expect(crossClusterRes.status).toBe(404);
    expect(errorResponseSchema.parse(crossClusterRes.body).error.code).toBe('SHOWTIME_NOT_FOUND');

    // 4. Wrong showtime in SAME cluster -> 200 WRONG_SHOWTIME with targetShowtimeId.
    ticketOverrides.set(TICKET_CUST_ID, { showtimeId: SHOWTIME_A2 });
    const sameClusterWrong = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(sameClusterWrong.status).toBe(200);
    expect(
      createSuccessResponseSchema(staffCheckInVerifyResultDtoSchema).parse(sameClusterWrong.body)
        .data,
    ).toMatchObject({
      eligible: false,
      status: 'WRONG_SHOWTIME',
      reasonCode: 'TICKET_WRONG_SHOWTIME',
      targetShowtimeId: SHOWTIME_A2,
    });

    // 5. Wrong showtime in OTHER cluster -> 422 without leaking targetShowtimeId.
    ticketOverrides.set(TICKET_CUST_ID, { showtimeId: SHOWTIME_B });
    const otherClusterWrong = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(otherClusterWrong.status).toBe(422);
    expect(errorResponseSchema.parse(otherClusterWrong.body).error.code).toBe(
      'TICKET_WRONG_SHOWTIME',
    );
    expect(JSON.stringify(otherClusterWrong.body)).not.toContain(SHOWTIME_B);

    // 6. Closed window -> 422; cancelled / refund-in-progress -> 409.
    const closedRes = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: guestQr });
    expect(closedRes.status).toBe(422);
    expect(errorResponseSchema.parse(closedRes.body).error.code).toBe('CHECKIN_WINDOW_CLOSED');

    ticketOverrides.set(TICKET_CUST_ID, { showtimeId: SHOWTIME_A, bookingStatus: 'CANCELLED' });
    const cancelRes = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(cancelRes.status).toBe(409);
    expect(errorResponseSchema.parse(cancelRes.body).error.code).toBe('TICKET_CANCELLED');

    ticketOverrides.set(TICKET_CUST_ID, {
      showtimeId: SHOWTIME_A,
      bookingStatus: 'CONFIRMED',
      refundStatus: 'PENDING',
      ticketStatus: 'VALID',
    });
    const refundRes = await request(app)
      .post('/api/v1/staff/check-ins/verify')
      .set('Authorization', 'Bearer staff-a')
      .send({ showtimeId: SHOWTIME_A, qrToken: custQr });
    expect(refundRes.status).toBe(409);
    expect(errorResponseSchema.parse(refundRes.body).error.code).toBe('REFUND_IN_PROGRESS');
  });
});
