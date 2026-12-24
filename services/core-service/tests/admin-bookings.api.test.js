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
  adminCancelPendingDtoSchema,
  adminCancelSucceededDtoSchema,
  bookingOpsDetailDtoSchema,
  bookingOpsSummaryDtoSchema,
  createAdminBookingsModule,
  createAdminBookingsRouter,
  createAdminBookingsService,
  createManagerBookingsRouter,
} from '../src/modules/admin-bookings/index.js';
import { createRefundService } from '../src/modules/bookings/refund-service.js';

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

  const activeClusters = new Map([
    [MANAGER_A, [CLUSTER_A]],
    [MANAGER_EMPTY, []],
  ]);

  return {
    activeClusters,
    async listManagerActiveClusterIds(userId) {
      return activeClusters.get(userId) ?? [];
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
      createdFrom,
      createdTo,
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
          if (createdFrom && entry.detail.createdAt < createdFrom) return false;
          if (createdTo && entry.detail.createdAt >= createdTo) return false;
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
  const effectiveRefundService = refundService ?? {
    requestCancellation: vi.fn(async () => ({
      statusCode: 200,
      data: {
        bookingCode: 'CBK9F4K2M8',
        status: 'CANCELLED',
        refundStatus: 'SUCCEEDED',
        refundedAmountVnd: 180000,
        cancelledAt: '2026-12-20T12:00:00.000Z',
      },
    })),
  };
  const service = createAdminBookingsService({
    repository: repo,
    refundService: effectiveRefundService,
  });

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

    // Fail closed if auth guards or shared refundService omitted.
    expect(() => createManagerBookingsRouter({ service })).toThrow(/authenticate/);
    expect(() => createAdminBookingsRouter({ service })).toThrow(/authenticate/);
    expect(() => createAdminBookingsModule({ database: {} })).toThrow(/authenticate/);
    expect(() =>
      createAdminBookingsModule({
        database: {},
        authenticate: () => {},
        authorize: () => {},
      }),
    ).toThrow(/refundService/);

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

  it('R39-F02..F06: enforces exclusive createdTo, stale clusterIds bypass rejection, split 200/202 cancel DTOs, and Cache-Control no-store on all errors', async () => {
    const repository = createMemoryRepository();
    const requestCancellation = vi
      .fn()
      .mockResolvedValueOnce({
        statusCode: 200,
        data: {
          bookingCode: 'CBK9F4K2M8',
          status: 'CANCELLED',
          refundStatus: 'SUCCEEDED',
          refundedAmountVnd: 180000,
          cancelledAt: '2026-12-20T12:00:00.000Z',
        },
      })
      .mockResolvedValueOnce({
        statusCode: 202,
        data: {
          bookingCode: 'CBK9F4K2M8',
          status: 'CONFIRMED',
          refundStatus: 'MANUAL_REVIEW',
          message: 'Refund is pending manual reconciliation',
        },
      });
    const { app, service } = createTestApp({ repository, refundService: { requestCancellation } });

    // R39-F05: createdTo is exclusive ([createdFrom, createdTo))
    const excludedAtBoundary = await request(app)
      .get('/api/v1/manager/bookings?createdTo=2026-12-20T10:00:00.000Z')
      .set('Authorization', 'Bearer manager-a');
    expect(excludedAtBoundary.status).toBe(200);
    expect(excludedAtBoundary.body.data).toEqual([]);

    const includedBeforeEnd = await request(app)
      .get(
        '/api/v1/manager/bookings?createdFrom=2026-12-20T10:00:00.000Z&createdTo=2026-12-20T10:00:00.001Z',
      )
      .set('Authorization', 'Bearer manager-a');
    expect(includedBeforeEnd.status).toBe(200);
    expect(includedBeforeEnd.body.data).toHaveLength(1);

    // R39-F04: revoked DB cluster ignores stale actor.clusterIds
    repository.activeClusters.set(MANAGER_A, []);
    await expect(
      service.getOperationsBookingDetail(
        { id: MANAGER_A, roles: ['MANAGER'], clusterIds: [CLUSTER_A] },
        BOOKING_A,
      ),
    ).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });

    // R39-F04-R01: repository without listManagerActiveClusterIds fails closed even with actor.clusterIds
    const serviceWithoutVerifier = createAdminBookingsService({
      repository: {
        findCinemaScope: repository.findCinemaScope,
        findShowtimeScope: repository.findShowtimeScope,
        listOperationsBookings: repository.listOperationsBookings,
        findOperationsBookingDetail: repository.findOperationsBookingDetail,
      },
      refundService: { requestCancellation },
    });
    await expect(
      serviceWithoutVerifier.listOperationsBookings(
        { id: MANAGER_A, roles: ['MANAGER'], clusterIds: [CLUSTER_A] },
        { page: 1, pageSize: 20 },
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // R39-F02 / R39-F03: 200 vs 202 split DTO validation including MANUAL_REVIEW
    const ok200 = await request(app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .set('Authorization', 'Bearer admin')
      .send({ reason: 'CUSTOMER_REQUEST' });
    expect(ok200.status).toBe(200);
    expect(createSuccessResponseSchema(adminCancelSucceededDtoSchema).parse(ok200.body)).toEqual(
      ok200.body,
    );

    const manual202 = await request(app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .set('Authorization', 'Bearer admin')
      .send({ reason: 'OPERATIONAL_ISSUE' });
    expect(manual202.status).toBe(202);
    expect(createSuccessResponseSchema(adminCancelPendingDtoSchema).parse(manual202.body)).toEqual(
      manual202.body,
    );
    expect(manual202.body.data.refundStatus).toBe('MANUAL_REVIEW');

    // R39-F06: Cache-Control: no-store on every module error class (400, 401, 403, 404, 422)
    const noIdApp = express();
    noIdApp.use(express.json());
    noIdApp.use((req, _res, next) => {
      req.id = 'req_noid';
      req.user = { roles: ['CUSTOMER'] };
      next();
    });
    noIdApp.use(
      '/api/v1',
      createManagerBookingsRouter({
        service,
        authenticate: (_req, _res, next) => next(),
        authorize: () => (_req, _res, next) => next(),
      }),
    );

    const roleApp = express();
    roleApp.use(express.json());
    roleApp.use((req, _res, next) => {
      req.id = 'req_role';
      req.user = { id: STAFF_ID, roles: ['STAFF'] };
      next();
    });
    roleApp.use(
      '/api/v1',
      createManagerBookingsRouter({
        service,
        authenticate: (_req, _res, next) => next(),
        authorize: () => (_req, _res, next) => next(),
      }),
    );

    for (const errRes of [
      await request(app)
        .get('/api/v1/manager/bookings/not-a-uuid')
        .set('Authorization', 'Bearer admin'),
      await request(noIdApp).get('/api/v1/manager/bookings'),
      await request(roleApp).get('/api/v1/manager/bookings'),
      await request(app)
        .get(`/api/v1/manager/bookings/${BOOKING_B}`)
        .set('Authorization', 'Bearer manager-a'),
      await request(app)
        .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
        .set('Authorization', 'Bearer admin')
        .send({ reason: 'BAD' }),
    ]) {
      expect(errRes.headers['cache-control']).toBe('no-store');
    }
  });

  it('R39-F02: maps authoritative shared refundService outcomes through POST /api/v1/admin/bookings/:bookingId/cancel', async () => {
    function buildAdminCancelApp(initialBooking, refundPaymentImpl) {
      let current = structuredClone(initialBooking);
      const events = [];
      const store = {
        async withTransaction(callback) {
          const tx = {
            async getClock() {
              return new Date('2026-12-24T01:00:00.000Z');
            },
            async readBookingSummaryUnlocked(id) {
              return current && current.id === id ? structuredClone(current) : null;
            },
            async lockBookingForUpdate(id) {
              return current && current.id === id ? structuredClone(current) : null;
            },
            async lockTicketsByBookingForUpdate() {
              return [];
            },
            async lockShowtimeSeats() {
              return [];
            },
            async insertBookingEvent(evt) {
              events.push(evt);
            },
            async claimConfirmedBookingRefund({ bookingId, refundAttempt, nextRetryAt, now }) {
              if (!current || current.id !== bookingId) return null;
              current.refundStatus = 'PENDING';
              current.refundAttempt = refundAttempt;
              current.refundRequestedAt = now.toISOString();
              current.refundNextRetryAt = nextRetryAt.toISOString();
              return structuredClone(current);
            },
            async completeConfirmedBookingRefund({ refundId, refundedAmountVnd, now }) {
              current.status = 'CANCELLED';
              current.refundStatus = 'SUCCEEDED';
              current.refundId = refundId;
              current.refundAmountVnd = refundedAmountVnd;
              current.cancelledAt = now.toISOString();
              current.refundNextRetryAt = null;
              return structuredClone(current);
            },
            async markBookingRefundManualReview() {
              return structuredClone(current);
            },
            async updateBookingRefundSchedule() {
              return structuredClone(current);
            },
            async markBookingRefundFailed() {
              return structuredClone(current);
            },
          };
          return callback(tx);
        },
      };

      const refundPayment = vi.fn(async (...args) =>
        refundPaymentImpl(
          () => current,
          (next) => {
            current = next;
          },
          ...args,
        ),
      );
      const refundService = createRefundService({
        store,
        paymentClient: {
          createPayment: async () => ({}),
          refundPayment,
        },
      });
      const service = createAdminBookingsService({
        repository: {
          listManagerActiveClusterIds: async () => [],
          findCinemaScope: async () => null,
          findShowtimeScope: async () => null,
          listOperationsBookings: async () => ({ items: [], total: 0 }),
          findOperationsBookingDetail: async () => null,
        },
        refundService,
      });

      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        req.id = '01937651-8f2a-7c10-9a11-000000000201';
        req.user = { id: ADMIN_ID, roles: ['ADMIN'] };
        next();
      });
      app.use(
        '/api/v1',
        createAdminBookingsRouter({
          service,
          authenticate: (_req, _res, next) => next(),
          authorize: () => (_req, _res, next) => next(),
        }),
      );
      return { app, getCurrent: () => current, refundPayment };
    }

    const baseBooking = {
      id: BOOKING_A,
      bookingCode: 'CBK-ADM-R39',
      userId: null,
      guestEmail: null,
      status: 'CONFIRMED',
      paymentId: '01937651-9999-7000-8000-000000000001',
      totalVnd: 115000,
      showtimeStartAt: '2026-12-25T10:00:00.000Z',
      refundStatus: 'NONE',
      refundAttempt: 0,
      refundRequestedAt: null,
      refundNextRetryAt: null,
      refundAmountVnd: null,
      cancelledAt: null,
      seatIds: [],
    };

    // 1. Stale attempt times out after another attempt persisted FAILED -> 409 REFUND_REJECTED (no false 202, no overwrite, no new attempt)
    const staleFailed = buildAdminCancelApp(baseBooking, async (getB) => {
      const b = getB();
      b.refundAttempt = 2;
      b.refundStatus = 'FAILED';
      b.refundNextRetryAt = null;
      throw Object.assign(new Error('timeout'), { status: 504, code: 'TIMEOUT' });
    });
    const staleFailedRes = await request(staleFailed.app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .send({ reason: 'OPERATIONAL_ISSUE' });
    expect(staleFailedRes.status).toBe(409);
    expect(staleFailedRes.body.error.code).toBe('REFUND_REJECTED');
    expect(staleFailed.refundPayment).toHaveBeenCalledTimes(1);
    expect(staleFailed.getCurrent().refundStatus).toBe('FAILED');
    expect(staleFailed.getCurrent().refundAttempt).toBe(2);

    // 2. Persisted SUCCEEDED -> 200 CANCELLED / SUCCEEDED
    const succeeded = buildAdminCancelApp(baseBooking, async () => ({
      refundId: '01937651-9999-7000-8000-000000000099',
      paymentId: baseBooking.paymentId,
      bookingReference: baseBooking.bookingCode,
      status: 'REFUNDED',
      amountVnd: 115000,
    }));
    const okRes = await request(succeeded.app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .send({ reason: 'CUSTOMER_REQUEST' });
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.status).toBe('CANCELLED');
    expect(okRes.body.data.refundStatus).toBe('SUCCEEDED');

    // 3. Persisted MANUAL_REVIEW -> 202 MANUAL_REVIEW (automatic retry stopped)
    const manualReview = buildAdminCancelApp(baseBooking, async (getB) => {
      const b = getB();
      b.refundAttempt = 2;
      b.refundStatus = 'MANUAL_REVIEW';
      b.refundNextRetryAt = null;
      throw Object.assign(new Error('timeout'), { status: 504, code: 'TIMEOUT' });
    });
    const manualRes = await request(manualReview.app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .send({ reason: 'OPERATIONAL_ISSUE' });
    expect(manualRes.status).toBe(202);
    expect(manualRes.body.data.refundStatus).toBe('MANUAL_REVIEW');
    expect(manualRes.body.data.message).toBe(
      'Refund requires manual reconciliation; automatic retry has stopped',
    );

    // 4. Persisted PENDING scheduled vs unscheduled -> distinct messages
    const scheduledPending = buildAdminCancelApp(baseBooking, async (getB) => {
      const b = getB();
      b.refundAttempt = 2;
      b.refundStatus = 'PENDING';
      b.refundNextRetryAt = '2026-12-24T01:05:00.000Z';
      throw Object.assign(new Error('timeout'), { status: 504, code: 'TIMEOUT' });
    });
    const schedRes = await request(scheduledPending.app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .send({ reason: 'CUSTOMER_REQUEST' });
    expect(schedRes.status).toBe(202);
    expect(schedRes.body.data.refundStatus).toBe('PENDING');
    expect(schedRes.body.data.message).toBe('Refund is being processed, please check back shortly');

    const unschedPending = buildAdminCancelApp(baseBooking, async (getB) => {
      const b = getB();
      b.refundAttempt = 2;
      b.refundStatus = 'PENDING';
      b.refundNextRetryAt = null;
      throw Object.assign(new Error('timeout'), { status: 504, code: 'TIMEOUT' });
    });
    const unschedRes = await request(unschedPending.app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .send({ reason: 'CUSTOMER_REQUEST' });
    expect(unschedRes.status).toBe(202);
    expect(unschedRes.body.data.refundStatus).toBe('PENDING');
    expect(unschedRes.body.data.message).toBe(
      'Refund is pending reconciliation; automatic retry is not scheduled',
    );

    // 5. Missing / inconsistent persisted state -> 409 REFUND_STATE_CONFLICT (never false 202 PENDING)
    const missingState = buildAdminCancelApp(baseBooking, async (_getB, setB) => {
      setB(null);
      throw Object.assign(new Error('timeout'), { status: 504, code: 'TIMEOUT' });
    });
    const missingRes = await request(missingState.app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .send({ reason: 'CUSTOMER_REQUEST' });
    expect(missingRes.status).toBe(409);
    expect(missingRes.body.error.code).toBe('REFUND_STATE_CONFLICT');
    expect(missingState.refundPayment).toHaveBeenCalledTimes(1);

    // 6. Stale attempt times out after authoritative persisted CANCELLED/SUCCEEDED -> 200 CANCELLED/SUCCEEDED, 1 refund call
    const staleSucceeded = buildAdminCancelApp(baseBooking, async (getB) => {
      const b = getB();
      b.status = 'CANCELLED';
      b.refundStatus = 'SUCCEEDED';
      b.refundAttempt = 2;
      b.refundAmountVnd = 115000;
      b.cancelledAt = '2026-12-24T01:30:00.000Z';
      b.refundNextRetryAt = null;
      throw Object.assign(new Error('timeout'), { status: 504, code: 'TIMEOUT' });
    });
    const staleOkRes = await request(staleSucceeded.app)
      .post(`/api/v1/admin/bookings/${BOOKING_A}/cancel`)
      .send({ reason: 'CUSTOMER_REQUEST' });
    expect(staleOkRes.status).toBe(200);
    expect(staleOkRes.body.data.status).toBe('CANCELLED');
    expect(staleOkRes.body.data.refundStatus).toBe('SUCCEEDED');
    expect(staleSucceeded.refundPayment).toHaveBeenCalledTimes(1);
    expect(staleSucceeded.getCurrent().refundAttempt).toBe(2);
  });
});
