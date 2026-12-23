import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  createPaginatedResponseSchema,
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import {
  bookingOpsDetailDtoSchema,
  bookingOpsSummaryDtoSchema,
  createAdminBookingsModule,
  createAdminBookingsRouter,
  createAdminBookingsService,
  createManagerBookingsRouter,
} from '../src/modules/admin-bookings/index.js';

const CLUSTER_A = '01937640-1111-7000-8000-000000000001';
const CLUSTER_B = '01937640-1111-7000-8000-000000000002';
const CINEMA_A = '01937640-2222-7000-8000-000000000001';
const CINEMA_B = '01937640-2222-7000-8000-000000000002';
const SHOWTIME_A = '01937650-1111-7000-8000-000000000001';
const SHOWTIME_B = '01937650-1111-7000-8000-000000000002';
const BOOKING_A = '01937651-8f2a-7c10-9a11-000000000003';
const BOOKING_B = '01937651-8f2a-7c10-9a11-000000000004';
const MANAGER_A = '01937610-0001-7000-8000-000000000011';
const MANAGER_EMPTY = '01937610-0001-7000-8000-000000000012';
const ADMIN_ID = '01937610-0001-7000-8000-000000000099';
const STAFF_ID = '01937610-0001-7000-8000-000000000088';

function createMemoryRepository() {
  const cinemas = new Map([
    [CINEMA_A, { id: CINEMA_A, clusterId: CLUSTER_A }],
    [CINEMA_B, { id: CINEMA_B, clusterId: CLUSTER_B }],
  ]);
  const showtimes = new Map([
    [SHOWTIME_A, { id: SHOWTIME_A, cinemaId: CINEMA_A, clusterId: CLUSTER_A }],
    [SHOWTIME_B, { id: SHOWTIME_B, cinemaId: CINEMA_B, clusterId: CLUSTER_B }],
  ]);
  const bookings = [
    {
      clusterId: CLUSTER_A,
      detail: {
        id: BOOKING_A,
        bookingCode: 'CBK9F4K2M8',
        cinemaId: CINEMA_A,
        showtimeId: SHOWTIME_A,
        startAt: '2026-12-25T13:00:00.000Z',
        status: 'CONFIRMED',
        refundStatus: 'NONE',
        totalVnd: 180000,
        createdAt: '2026-12-20T10:00:00.000Z',
        seatCodes: ['F05'],
        combos: [{ name: 'Combo 1', quantity: 1, unitPriceVnd: 65000 }],
      },
    },
    {
      clusterId: CLUSTER_B,
      detail: {
        id: BOOKING_B,
        bookingCode: 'CBKOTHB999',
        cinemaId: CINEMA_B,
        showtimeId: SHOWTIME_B,
        startAt: '2026-12-25T15:00:00.000Z',
        status: 'CONFIRMED',
        refundStatus: 'NONE',
        totalVnd: 115000,
        createdAt: '2026-12-20T11:00:00.000Z',
        seatCodes: ['B01'],
        combos: [],
      },
    },
  ];

  return {
    async listManagerActiveClusterIds(userId) {
      return userId === MANAGER_A ? [CLUSTER_A] : [];
    },
    async findCinemaScope(cinemaId) {
      return cinemas.get(cinemaId) ?? null;
    },
    async findShowtimeScope(showtimeId) {
      return showtimes.get(showtimeId) ?? null;
    },
    async listOperationsBookings({
      scopedClusterIds,
      page,
      pageSize,
      cinemaId,
      showtimeId,
      status,
      bookingCode,
    }) {
      if (Array.isArray(scopedClusterIds) && scopedClusterIds.length === 0) {
        return { items: [], totalItems: 0 };
      }
      const filtered = bookings
        .filter((entry) => {
          if (Array.isArray(scopedClusterIds) && !scopedClusterIds.includes(entry.clusterId)) {
            return false;
          }
          if (cinemaId && entry.detail.cinemaId !== cinemaId) return false;
          if (showtimeId && entry.detail.showtimeId !== showtimeId) return false;
          if (status && entry.detail.status !== status) return false;
          if (bookingCode && entry.detail.bookingCode !== bookingCode) return false;
          return true;
        })
        .sort((a, b) => b.detail.createdAt.localeCompare(a.detail.createdAt))
        .map(({ detail: { seatCodes: _s, combos: _c, ...summary } }) => summary);

      return {
        items: filtered.slice((page - 1) * pageSize, page * pageSize),
        totalItems: filtered.length,
      };
    },
    async findOperationsBookingDetail(bookingId) {
      return bookings.find((b) => b.detail.id === bookingId) ?? null;
    },
  };
}

function createTestApp({ repository, refundService } = {}) {
  const repo = repository ?? createMemoryRepository();
  const service = createAdminBookingsService({ repository: repo, refundService });

  const usersByToken = new Map([
    ['manager-a', { id: MANAGER_A, roles: ['MANAGER'] }],
    ['manager-empty', { id: MANAGER_EMPTY, roles: ['MANAGER'] }],
    ['admin', { id: ADMIN_ID, roles: ['ADMIN'] }],
    ['staff', { id: STAFF_ID, roles: ['STAFF'] }],
  ]);

  const authenticate = (req, res, next) => {
    const auth = req.get('Authorization');
    if (!auth?.startsWith('Bearer ')) {
      return res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'Authentication required', requestId: req.id },
      });
    }
    const actor = usersByToken.get(auth.slice('Bearer '.length));
    if (!actor) {
      return res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'Invalid token', requestId: req.id },
      });
    }
    req.user = actor;
    return next();
  };

  const authorize =
    (...allowed) =>
    (req, res, next) => {
      const set = new Set(allowed.map((r) => r.toUpperCase()));
      const userRoles = (req.user?.roles ?? []).map((r) => String(r).toUpperCase());
      if (!userRoles.some((r) => set.has(r))) {
        return res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'Insufficient role', requestId: req.id },
        });
      }
      return next();
    };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.id = 'req_admin_bookings_01';
    next();
  });
  app.use('/api/v1', createManagerBookingsRouter({ service, authenticate, authorize }));
  app.use('/api/v1', createAdminBookingsRouter({ service, authenticate, authorize }));
  return { app, service };
}

describe('admin-bookings API routes, RBAC, scope, and wire contracts', () => {
  it('enforces scope before count, redacted DTOs, 404 out-of-scope filters, and empty assignment handling', async () => {
    const { app, service } = createTestApp();

    // Fail closed if auth guards omitted.
    expect(() => createManagerBookingsRouter({ service })).toThrow(/authenticate/);
    expect(() => createAdminBookingsRouter({ service })).toThrow(/authenticate/);
    expect(() => createAdminBookingsModule({ database: {} })).toThrow(/authenticate/);

    // Manager A sees only cluster A booking and count = 1.
    const mgrList = await request(app)
      .get('/api/v1/manager/bookings')
      .set('Authorization', 'Bearer manager-a');
    expect(mgrList.status).toBe(200);
    expect(mgrList.headers['cache-control']).toBe('no-store');
    expect(createPaginatedResponseSchema(bookingOpsSummaryDtoSchema).parse(mgrList.body)).toEqual(
      mgrList.body,
    );
    expect(mgrList.body.data).toHaveLength(1);
    expect(mgrList.body.data[0].bookingCode).toBe('CBK9F4K2M8');
    expect(mgrList.body.meta.totalItems).toBe(1);

    // Out-of-scope cinemaId or bookingId returns 404 RESOURCE_NOT_FOUND.
    const crossCinema = await request(app)
      .get(`/api/v1/manager/bookings?cinemaId=${CINEMA_B}`)
      .set('Authorization', 'Bearer manager-a');
    expect(crossCinema.status).toBe(404);
    expect(errorResponseSchema.parse(crossCinema.body).error.code).toBe('RESOURCE_NOT_FOUND');

    const crossDetail = await request(app)
      .get(`/api/v1/manager/bookings/${BOOKING_B}`)
      .set('Authorization', 'Bearer manager-a');
    expect(crossDetail.status).toBe(404);

    // Empty-assignment manager without resource filters gets empty list; with filter gets 404.
    const emptyList = await request(app)
      .get('/api/v1/manager/bookings')
      .set('Authorization', 'Bearer manager-empty');
    expect(emptyList.status).toBe(200);
    expect(emptyList.body.data).toEqual([]);
    expect(emptyList.body.meta.totalItems).toBe(0);

    const emptyWithFilter = await request(app)
      .get(`/api/v1/manager/bookings?cinemaId=${CINEMA_A}`)
      .set('Authorization', 'Bearer manager-empty');
    expect(emptyWithFilter.status).toBe(404);

    // Detail in scope matches BookingOpsDetail schema cleanly.
    const mgrDetail = await request(app)
      .get(`/api/v1/manager/bookings/${BOOKING_A}`)
      .set('Authorization', 'Bearer manager-a');
    expect(mgrDetail.status).toBe(200);
    expect(mgrDetail.headers['cache-control']).toBe('no-store');
    expect(createSuccessResponseSchema(bookingOpsDetailDtoSchema).parse(mgrDetail.body)).toEqual(
      mgrDetail.body,
    );

    // Admin sees both clusters; Staff gets 403; invalid query/param gets 400.
    const adminList = await request(app)
      .get('/api/v1/manager/bookings')
      .set('Authorization', 'Bearer admin');
    expect(adminList.status).toBe(200);
    expect(adminList.body.meta.totalItems).toBe(2);

    const staffDenied = await request(app)
      .get('/api/v1/manager/bookings')
      .set('Authorization', 'Bearer staff');
    expect(staffDenied.status).toBe(403);

    const badParam = await request(app)
      .get('/api/v1/manager/bookings/not-a-uuid')
      .set('Authorization', 'Bearer admin');
    expect(badParam.status).toBe(400);
    expect(validationErrorResponseSchema.parse(badParam.body).error.code).toBe('INVALID_REQUEST');
  });

  it('restricts admin cancel to ADMIN, delegates to shared refundService if injected, and validates body', async () => {
    const requestCancellation = vi.fn(async () => ({
      statusCode: 202,
      data: {
        bookingCode: 'CBK9F4K2M8',
        status: 'CONFIRMED',
        refundStatus: 'PENDING',
        message: 'Refund queued',
      },
    }));

    const { app } = createTestApp({ refundService: { requestCancellation } });

    const mgrCancel = await request(app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .set('Authorization', 'Bearer manager-a')
      .send({ reason: 'OPERATIONAL_ISSUE' });
    expect(mgrCancel.status).toBe(403);

    const badBody = await request(app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .set('Authorization', 'Bearer admin')
      .send({ reason: 'INVALID_REASON' });
    expect(badBody.status).toBe(422);
    expect(validationErrorResponseSchema.parse(badBody.body).error.code).toBe('VALIDATION_ERROR');

    const adminCancel = await request(app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .set('Authorization', 'Bearer admin')
      .send({ reason: 'OPERATIONAL_ISSUE' });
    expect(adminCancel.status).toBe(202);
    expect(adminCancel.headers['cache-control']).toBe('no-store');
    expect(requestCancellation).toHaveBeenCalledWith({
      bookingId: BOOKING_A,
      adminActor: { id: ADMIN_ID, roles: ['ADMIN'] },
      adminReason: 'OPERATIONAL_ISSUE',
    });

    const unauthCancel = await request(app)
      .post(`/api/v1/admin/bookings/${randomUUID()}/cancel`)
      .send({ reason: 'CUSTOMER_REQUEST' });
    expect(unauthCancel.status).toBe(401);
  });
});
