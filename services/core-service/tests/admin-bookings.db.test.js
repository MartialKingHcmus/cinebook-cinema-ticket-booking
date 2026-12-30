import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAdminBookingsModule } from '../src/modules/admin-bookings/index.js';
import { createBookingsModule } from '../src/modules/bookings/index.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

const allDiscoveredMigrations = new Map(
  Object.entries(
    import.meta.glob(
      [
        '../src/db/migrations/2026121400[0-9][0-9]_*.js',
        '../src/db/migrations/*_manual_refund.js',
        '../src/db/migrations/*_refund_email_outbox.js',
      ],
      { eager: true },
    ),
  )
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...allDiscoveredMigrations.keys()];

function migrationOptions(schemaName) {
  return {
    schemaName,
    migrationSource: {
      getMigrations: () => allMigrations,
      getMigrationName: (name) => name,
      getMigration: (name) => allDiscoveredMigrations.get(name),
    },
  };
}

async function seedAdminBookingsFixtures(db) {
  const managerAId = randomUUID();
  const managerEmptyId = randomUUID();
  const adminId = randomUUID();
  const customerId = randomUUID();
  const clusterAId = randomUUID();
  const clusterBId = randomUUID();
  const cinemaAId = randomUUID();
  const cinemaBId = randomUUID();
  const roomAId = randomUUID();
  const roomBId = randomUUID();
  const vipTypeId = randomUUID();
  const seatA1Id = randomUUID();
  const seatA2Id = randomUUID();
  const seatB1Id = randomUUID();
  const ruleId = randomUUID();
  const comboId = randomUUID();
  const movieId = randomUUID();
  const showtimeFutureAId = randomUUID();
  const showtimeNearAId = randomUUID();
  const showtimeBId = randomUUID();

  await db('users').insert([
    {
      id: managerAId,
      email: 'mgra@example.com',
      password_hash: 'h',
      full_name: 'Mgr A',
      status: 'ACTIVE',
    },
    {
      id: managerEmptyId,
      email: 'mgre@example.com',
      password_hash: 'h',
      full_name: 'Mgr E',
      status: 'ACTIVE',
    },
    {
      id: adminId,
      email: 'admin-ops@example.com',
      password_hash: 'h',
      full_name: 'Admin Ops',
      status: 'ACTIVE',
    },
    {
      id: customerId,
      email: 'vip-customer-pii@example.com',
      password_hash: 'h',
      full_name: 'Customer Secret Name',
      phone: '0909999888',
      status: 'ACTIVE',
    },
  ]);

  await db('cinema_clusters').insert([
    { id: clusterAId, code: `OA-${clusterAId.slice(0, 6)}`, name: 'Ops Cluster A' },
    { id: clusterBId, code: `OB-${clusterBId.slice(0, 6)}`, name: 'Ops Cluster B' },
  ]);

  await db('user_cluster_assignments').insert({
    id: randomUUID(),
    user_id: managerAId,
    cluster_id: clusterAId,
    assignment_role: 'manager',
    active: true,
  });

  await db('cinemas').insert([
    { id: cinemaAId, cluster_id: clusterAId, name: 'Cinema A', address: '1 A St' },
    { id: cinemaBId, cluster_id: clusterBId, name: 'Cinema B', address: '2 B St' },
  ]);

  await db('rooms').insert([
    {
      id: roomAId,
      cinema_id: cinemaAId,
      name: 'Room A',
      screen_type: '2D',
      supported_formats: ['2D'],
      total_rows: 1,
      total_cols: 2,
    },
    {
      id: roomBId,
      cinema_id: cinemaBId,
      name: 'Room B',
      screen_type: '2D',
      supported_formats: ['2D'],
      total_rows: 1,
      total_cols: 1,
    },
  ]);

  await db('seat_types').insert({ id: vipTypeId, code: 'VIP', name: 'VIP' });
  await db('seats').insert([
    {
      id: seatA1Id,
      room_id: roomAId,
      seat_type_id: vipTypeId,
      row_label: 'A',
      seat_number: 1,
      seat_code: 'A01',
      display_order: 1,
      position_x: 0,
      position_y: 0,
      status: 'ACTIVE',
    },
    {
      id: seatA2Id,
      room_id: roomAId,
      seat_type_id: vipTypeId,
      row_label: 'A',
      seat_number: 2,
      seat_code: 'A02',
      display_order: 2,
      position_x: 1,
      position_y: 0,
      status: 'ACTIVE',
    },
    {
      id: seatB1Id,
      room_id: roomBId,
      seat_type_id: vipTypeId,
      row_label: 'B',
      seat_number: 1,
      seat_code: 'B01',
      display_order: 1,
      position_x: 0,
      position_y: 0,
      status: 'ACTIVE',
    },
  ]);

  await db('pricing_rules').insert({
    id: ruleId,
    name: 'VIP Ops Rule',
    scope_type: 'GLOBAL',
    seat_type_id: vipTypeId,
    price_vnd: 120000,
    status: 'ACTIVE',
  });
  await db('combos').insert({
    id: comboId,
    name: 'Ops Combo 1',
    price_vnd: 65000,
    status: 'ACTIVE',
  });
  await db('movies').insert({
    id: movieId,
    title: 'Blade Runner 2049',
    slug: `br2049-${movieId.slice(0, 8)}`,
    duration_minutes: 164,
    status: 'now_showing',
  });

  const nowMs = Date.now();
  const futureStart = new Date(nowMs + 5 * 60 * 60 * 1000);
  const futureEnd = new Date(futureStart.getTime() + 164 * 60 * 1000);
  const nearStart = new Date(nowMs + 45 * 60 * 1000);
  const nearEnd = new Date(nearStart.getTime() + 164 * 60 * 1000);

  await db('showtimes').insert([
    {
      id: showtimeFutureAId,
      movie_id: movieId,
      cinema_id: cinemaAId,
      room_id: roomAId,
      format: '2D',
      start_at: futureStart.toISOString(),
      end_at: futureEnd.toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(futureEnd.getTime() + 15 * 60 * 1000).toISOString(),
      sellable_seat_count: 2,
      status: 'on_sale',
      created_by: adminId,
    },
    {
      id: showtimeNearAId,
      movie_id: movieId,
      cinema_id: cinemaAId,
      room_id: roomAId,
      format: '2D',
      start_at: nearStart.toISOString(),
      end_at: nearEnd.toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(nearEnd.getTime() + 15 * 60 * 1000).toISOString(),
      sellable_seat_count: 2,
      status: 'on_sale',
      created_by: adminId,
    },
    {
      id: showtimeBId,
      movie_id: movieId,
      cinema_id: cinemaBId,
      room_id: roomBId,
      format: '2D',
      start_at: futureStart.toISOString(),
      end_at: futureEnd.toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(futureEnd.getTime() + 15 * 60 * 1000).toISOString(),
      sellable_seat_count: 1,
      status: 'on_sale',
      created_by: adminId,
    },
  ]);

  await db('showtime_seats').insert([
    { showtime_id: showtimeFutureAId, seat_id: seatA1Id, status: 'AVAILABLE' },
    { showtime_id: showtimeFutureAId, seat_id: seatA2Id, status: 'AVAILABLE' },
    { showtime_id: showtimeNearAId, seat_id: seatA1Id, status: 'AVAILABLE' },
    { showtime_id: showtimeBId, seat_id: seatB1Id, status: 'AVAILABLE' },
  ]);

  const holdCancellableId = randomUUID();
  const holdCheckedInId = randomUUID();
  const holdNearId = randomUUID();
  const holdClusterBId = randomUUID();
  const createdAt = new Date(nowMs - 5 * 60 * 1000);
  const expiresAt = new Date(createdAt.getTime() + 7 * 60 * 1000);

  await db('seat_holds').insert([
    {
      id: holdCancellableId,
      showtime_id: showtimeFutureAId,
      actor_type: 'GUEST',
      client_ip_hash: 'a'.repeat(64),
      status: 'CONVERTED',
      created_at: createdAt.toISOString(),
      expires_at: expiresAt.toISOString(),
    },
    {
      id: holdCheckedInId,
      showtime_id: showtimeFutureAId,
      actor_type: 'CUSTOMER',
      user_id: customerId,
      status: 'CONVERTED',
      created_at: createdAt.toISOString(),
      expires_at: expiresAt.toISOString(),
    },
    {
      id: holdNearId,
      showtime_id: showtimeNearAId,
      actor_type: 'CUSTOMER',
      user_id: customerId,
      status: 'CONVERTED',
      created_at: createdAt.toISOString(),
      expires_at: expiresAt.toISOString(),
    },
    {
      id: holdClusterBId,
      showtime_id: showtimeBId,
      actor_type: 'CUSTOMER',
      user_id: customerId,
      status: 'CONVERTED',
      created_at: createdAt.toISOString(),
      expires_at: expiresAt.toISOString(),
    },
  ]);

  const bookingCancellableId = randomUUID();
  const bookingCheckedInId = randomUUID();
  const bookingNearId = randomUUID();
  const bookingClusterBId = randomUUID();

  await db('bookings').insert([
    {
      id: bookingCancellableId,
      booking_code: 'CBKOPSCANC1',
      hold_id: holdCancellableId,
      user_id: null,
      guest_name: 'Secret Guest Name',
      guest_email: 'secret-guest@example.com',
      guest_phone: '0901112222',
      showtime_id: showtimeFutureAId,
      showtime_start_at: futureStart.toISOString(),
      showtime_end_at: futureEnd.toISOString(),
      status: 'CONFIRMED',
      notification_status: 'SENT',
      payment_id: randomUUID(),
      subtotal_vnd: 185000,
      total_vnd: 185000,
      expires_at: expiresAt.toISOString(),
      confirmed_at: new Date(nowMs - 60_000).toISOString(),
    },
    {
      id: bookingCheckedInId,
      booking_code: 'CBKOPSCHK02',
      hold_id: holdCheckedInId,
      user_id: customerId,
      showtime_id: showtimeFutureAId,
      showtime_start_at: futureStart.toISOString(),
      showtime_end_at: futureEnd.toISOString(),
      status: 'CONFIRMED',
      notification_status: 'SENT',
      payment_id: randomUUID(),
      subtotal_vnd: 120000,
      total_vnd: 120000,
      expires_at: expiresAt.toISOString(),
      confirmed_at: new Date(nowMs - 60_000).toISOString(),
    },
    {
      id: bookingNearId,
      booking_code: 'CBKOPSCUT03',
      hold_id: holdNearId,
      user_id: customerId,
      showtime_id: showtimeNearAId,
      showtime_start_at: nearStart.toISOString(),
      showtime_end_at: nearEnd.toISOString(),
      status: 'CONFIRMED',
      notification_status: 'SENT',
      payment_id: randomUUID(),
      subtotal_vnd: 120000,
      total_vnd: 120000,
      expires_at: expiresAt.toISOString(),
      confirmed_at: new Date(nowMs - 60_000).toISOString(),
    },
    {
      id: bookingClusterBId,
      booking_code: 'CBKOPSB9999',
      hold_id: holdClusterBId,
      user_id: customerId,
      showtime_id: showtimeBId,
      showtime_start_at: futureStart.toISOString(),
      showtime_end_at: futureEnd.toISOString(),
      status: 'PENDING_PAYMENT',
      payment_id: randomUUID(),
      subtotal_vnd: 120000,
      total_vnd: 120000,
      expires_at: expiresAt.toISOString(),
    },
  ]);

  await db('showtime_seats')
    .where({ showtime_id: showtimeFutureAId, seat_id: seatA1Id })
    .update({ status: 'BOOKED', current_booking_id: bookingCancellableId });
  await db('showtime_seats')
    .where({ showtime_id: showtimeFutureAId, seat_id: seatA2Id })
    .update({ status: 'BOOKED', current_booking_id: bookingCheckedInId });
  await db('showtime_seats')
    .where({ showtime_id: showtimeNearAId, seat_id: seatA1Id })
    .update({ status: 'BOOKED', current_booking_id: bookingNearId });

  const bsCancId = randomUUID();
  const bsChkId = randomUUID();
  const bsNearId = randomUUID();
  const bsBId = randomUUID();

  await db('booking_seats').insert([
    {
      id: bsCancId,
      booking_id: bookingCancellableId,
      showtime_id: showtimeFutureAId,
      seat_id: seatA1Id,
      seat_code_snapshot: 'A01',
      seat_type_snapshot: 'VIP',
      price_vnd: 120000,
      pricing_rule_id: ruleId,
    },
    {
      id: bsChkId,
      booking_id: bookingCheckedInId,
      showtime_id: showtimeFutureAId,
      seat_id: seatA2Id,
      seat_code_snapshot: 'A02',
      seat_type_snapshot: 'VIP',
      price_vnd: 120000,
      pricing_rule_id: ruleId,
    },
    {
      id: bsNearId,
      booking_id: bookingNearId,
      showtime_id: showtimeNearAId,
      seat_id: seatA1Id,
      seat_code_snapshot: 'A01',
      seat_type_snapshot: 'VIP',
      price_vnd: 120000,
      pricing_rule_id: ruleId,
    },
    {
      id: bsBId,
      booking_id: bookingClusterBId,
      showtime_id: showtimeBId,
      seat_id: seatB1Id,
      seat_code_snapshot: 'B01',
      seat_type_snapshot: 'VIP',
      price_vnd: 120000,
      pricing_rule_id: ruleId,
    },
  ]);

  await db('booking_combos').insert({
    booking_id: bookingCancellableId,
    combo_id: comboId,
    name_snapshot: 'Ops Combo 1',
    quantity: 1,
    unit_price_vnd: 65000,
  });

  await db('tickets').insert([
    {
      id: randomUUID(),
      booking_id: bookingCancellableId,
      booking_seat_id: bsCancId,
      showtime_id: showtimeFutureAId,
      ticket_code: 'TKOPSCNC01',
      qr_token_hash: 'b'.repeat(64),
      qr_key_version: 1,
      status: 'VALID',
    },
    {
      id: randomUUID(),
      booking_id: bookingCheckedInId,
      booking_seat_id: bsChkId,
      showtime_id: showtimeFutureAId,
      ticket_code: 'TKOPSCHK02',
      qr_token_hash: 'c'.repeat(64),
      qr_key_version: 1,
      status: 'CHECKED_IN',
      checked_in_at: new Date(nowMs - 30_000).toISOString(),
      checked_in_by: adminId,
    },
  ]);

  return {
    managerAId,
    managerEmptyId,
    adminId,
    cinemaAId,
    cinemaBId,
    seatA1Id,
    showtimeFutureAId,
    showtimeBId,
    bookingCancellableId,
    customerId,
    bookingCheckedInId,
    bookingNearId,
    bookingClusterBId,
  };
}

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV4 Operations Manager & Admin Bookings PostgreSQL 17 integration',
  () => {
    let context;

    beforeAll(async () => {
      if (!databaseConfigured && !process.env.CI) return;
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv4_ops_',
        requiredExtension: 'btree_gist',
      });
    }, 30000);

    afterAll(async () => {
      await context?.close();
    });

    async function withFixtures(run, refundMode = 'SUCCEED') {
      const schema = await context.createSchema();
      try {
        await schema.db.migrate.latest(migrationOptions(schema.name));
        const fixtures = await seedAdminBookingsFixtures(schema.db);

        const paymentClient = {
          refundPayment: vi.fn(async (paymentId, payload) => {
            if (refundMode === 'TIMEOUT') {
              const err = new Error('Gateway timeout');
              err.status = 504;
              err.code = 'GATEWAY_TIMEOUT';
              throw err;
            }
            if (refundMode === 'IDEMPOTENCY_CONFLICT') {
              const err = new Error('Idempotency key conflict');
              err.status = 409;
              err.code = 'IDEMPOTENCY_CONFLICT';
              throw err;
            }
            return {
              status: 'REFUNDED',
              refundId: randomUUID(),
              paymentId,
              bookingReference: payload.bookingReference,
              amountVnd: payload.amountVnd,
            };
          }),
        };

        const usersByToken = new Map([
          ['manager-a', { id: fixtures.managerAId, roles: ['MANAGER'] }],
          ['manager-stale', { id: fixtures.managerAId, roles: ['MANAGER'], clusterIds: ['stale'] }],
          ['manager-empty', { id: fixtures.managerEmptyId, roles: ['MANAGER'] }],
          ['admin', { id: fixtures.adminId, roles: ['ADMIN'] }],
        ]);

        const authenticate = (req, res, next) => {
          const auth = req.get('Authorization');
          if (!auth?.startsWith('Bearer ')) {
            return res.status(401).json({
              error: { code: 'UNAUTHENTICATED', message: 'Auth required', requestId: req.id },
            });
          }
          req.user = usersByToken.get(auth.slice('Bearer '.length));
          return req.user
            ? next()
            : res.status(401).json({
                error: { code: 'UNAUTHENTICATED', message: 'Invalid', requestId: req.id },
              });
        };

        const authorize =
          (...allowed) =>
          (req, res, next) => {
            const set = new Set(allowed.map((r) => r.toUpperCase()));
            const roles = (req.user?.roles ?? []).map((r) => r.toUpperCase());
            return roles.some((r) => set.has(r))
              ? next()
              : res
                  .status(403)
                  .json({ error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: req.id } });
          };

        const bookingsMod = createBookingsModule({
          database: schema.db,
          paymentClient,
          holdSecret: 'pg-admin-hold-secret-16-chars',
          webhookSecret: 'pg-admin-wh-secret-16-chars',
          qrSecret: 'pg-admin-qr-secret-16-chars',
        });

        const mod = createAdminBookingsModule({
          database: schema.db,
          refundService: bookingsMod.refundService,
          authenticate,
          authorize,
        });

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
          req.id = randomUUID();
          next();
        });
        app.use('/api/v1', mod.managerRouter);
        app.use('/api/v1', mod.adminRouter);
        app.use((error, req, res, _next) => {
          res.status(error.status ?? 500).json({
            error: {
              code: error.code ?? 'INTERNAL_ERROR',
              message: error.message,
              requestId: req.id,
            },
          });
        });

        await run({ app, db: schema.db, fixtures, paymentClient, bookingsMod });
      } finally {
        await schema.close();
      }
    }

    it.each(['APPROVE', 'REJECT'])(
      'reconciles a manual cancellation: %s',
      async (decision) => {
        await withFixtures(async ({ app, db, fixtures, paymentClient }) => {
          const id = fixtures.bookingCancellableId;
          const url = '/api/v1/admin/bookings/' + id;
          const admin = (call) => call.set('Authorization', 'Bearer admin');
          await admin(request(app).post(url + '/cancel'))
            .send({ reason: 'CUSTOMER_REQUEST' })
            .expect(202);
          const booking = await db('bookings').where({ id }).first();
          const path = url + '/refund-review';
          await request(app).get(path).set('Authorization', 'Bearer manager-a').expect(403);
          const snapshot = {
            paymentId: booking.payment_id,
            bookingReference: booking.booking_code,
            amountVnd: booking.total_vnd,
            attempt: 1,
            refundId: randomUUID(),
            method: 'MANUAL_SIMULATED',
            originalReference: '1234',
            manualReference: null,
            resolvedBy: null,
            sentToProvider: true,
            enabled: true,
            refundedAt: null,
            status: 'PENDING',
          };
          paymentClient.reviewRefund = vi
            .fn()
            .mockResolvedValueOnce(snapshot)
            .mockResolvedValueOnce({
              ...snapshot,
              status: decision === 'APPROVE' ? 'REFUNDED' : 'FAILED',
              resolvedBy: fixtures.adminId,
              refundedAt: decision === 'APPROVE' ? new Date().toISOString() : null,
            });
          await admin(request(app).get(path)).expect(200);
          await admin(request(app).post(path))
            .send({ decision, attempt: 2, note: 'test' })
            .expect(409);
          await admin(request(app).post(path))
            .send({
              decision,
              attempt: 1,
              note: 'test',
              ...(decision === 'APPROVE' ? { acknowledgeSimulation: true } : { evidence: 'demo' }),
            })
            .expect(200);
          expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);
          expect(paymentClient.reviewRefund.mock.calls[1][2].actorId).toBe(fixtures.adminId);
          const saved = await db('bookings').where({ id }).first();
          expect(saved.refund_status).toBe(decision === 'APPROVE' ? 'SUCCEEDED' : 'FAILED');
          expect(saved.status).toBe(decision === 'APPROVE' ? 'CANCELLED' : 'CONFIRMED');
          const mails = await db('refund_email_outbox');
          const byCode = (code) => mails.filter((m) => m.message?.templateCode === code);
          expect(byCode('CANCELLATION_RECEIVED')).toHaveLength(1);
          if (decision === 'APPROVE') {
            const cancelled = byCode('BOOKING_CANCELLED');
            expect(cancelled).toHaveLength(1);
            expect(cancelled[0].message.payload.refundMethod).toBe('MANUAL_SIMULATED');
          } else {
            expect(byCode('REFUND_REJECTED')).toHaveLength(1);
            expect(byCode('BOOKING_CANCELLED')).toHaveLength(0);
          }
        }, 'IDEMPOTENCY_CONFLICT');
      },
      30000,
    );
    it('uses a read-only lookup after a lost approval response', async () => {
      await withFixtures(async ({ app, db, fixtures, paymentClient, bookingsMod }) => {
        const id = fixtures.bookingCancellableId;
        const url = '/api/v1/admin/bookings/' + id;
        const admin = (call) => call.set('Authorization', 'Bearer admin');
        await admin(request(app).post(url + '/cancel'))
          .send({ reason: 'CUSTOMER_REQUEST' })
          .expect(202);
        const booking = await db('bookings').where({ id }).first();
        paymentClient.reviewRefund = vi
          .fn()
          .mockRejectedValueOnce(new Error('timeout'))
          .mockResolvedValueOnce({
            paymentId: booking.payment_id,
            bookingReference: booking.booking_code,
            amountVnd: booking.total_vnd,
            attempt: 1,
            refundId: randomUUID(),
            method: 'MANUAL_SIMULATED',
            originalReference: '1234',
            manualReference: 'SIM-123',
            resolvedBy: fixtures.adminId,
            sentToProvider: false,
            enabled: true,
            refundedAt: new Date().toISOString(),
            status: 'REFUNDED',
          });
        await admin(request(app).post(url + '/refund-review'))
          .send({ decision: 'APPROVE', attempt: 1, note: 'test', acknowledgeSimulation: true })
          .expect(503);
        const beforeSync = await db('refund_email_outbox');
        expect(beforeSync.map((m) => m.message?.templateCode)).toEqual(['CANCELLATION_RECEIVED']);
        await db('bookings').where({ id }).update({ refund_sync_at: db.fn.now() });
        await bookingsMod.sweeper.processRefundRetries();
        expect(paymentClient.reviewRefund.mock.calls[1][2]).toBeNull();
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);
        const afterSync = await db('refund_email_outbox');
        expect(afterSync.map((m) => m.message?.templateCode).sort()).toEqual([
          'BOOKING_CANCELLED',
          'CANCELLATION_RECEIVED',
        ]);
      }, 'IDEMPOTENCY_CONFLICT');
    }, 30000);
    it('enforces PG17 cluster scope, redacted DTOs, and admin cancel audit/guards', async () => {
      await withFixtures(async ({ app, db, fixtures, paymentClient }) => {
        // Manager A sees 3 Cluster A bookings (not Cluster B) and NO guest PII or QR.
        const mgrRes = await request(app)
          .get('/api/v1/manager/bookings')
          .set('Authorization', 'Bearer manager-a');
        expect(mgrRes.status).toBe(200);
        expect(mgrRes.body.meta.totalItems).toBe(3);
        const rawMgr = JSON.stringify(mgrRes.body);
        expect(rawMgr).not.toContain('secret-guest@example.com');
        expect(rawMgr).not.toContain('Secret Guest Name');
        expect(rawMgr).not.toContain('0901112222');
        expect(rawMgr).not.toContain('CBKOPSB9999');

        // Admin sees all 4 clusters' bookings.
        const adminRes = await request(app)
          .get('/api/v1/manager/bookings')
          .set('Authorization', 'Bearer admin');
        expect(adminRes.status).toBe(200);
        expect(adminRes.body.meta.totalItems).toBe(4);

        // Manager A reading Cluster B detail or filtering Cluster B cinema -> 404.
        expect(
          (
            await request(app)
              .get(`/api/v1/manager/bookings/${fixtures.bookingClusterBId}`)
              .set('Authorization', 'Bearer manager-a')
          ).status,
        ).toBe(404);
        expect(
          (
            await request(app)
              .get(`/api/v1/manager/bookings?cinemaId=${fixtures.cinemaBId}`)
              .set('Authorization', 'Bearer manager-a')
          ).status,
        ).toBe(404);

        // Empty-assignment manager without filters gets empty page; with Cluster A cinema -> 404.
        const emptyMgr = await request(app)
          .get('/api/v1/manager/bookings')
          .set('Authorization', 'Bearer manager-empty');
        expect(emptyMgr.status).toBe(200);
        expect(emptyMgr.body.meta.totalItems).toBe(0);
        expect(
          (
            await request(app)
              .get(`/api/v1/manager/bookings?cinemaId=${fixtures.cinemaAId}`)
              .set('Authorization', 'Bearer manager-empty')
          ).status,
        ).toBe(404);

        // Manager A detail of Cluster A booking includes seatCodes + combos without PII/QR.
        const detailOk = await request(app)
          .get(`/api/v1/manager/bookings/${fixtures.bookingCancellableId}`)
          .set('Authorization', 'Bearer manager-a');
        expect(detailOk.status).toBe(200);
        expect(detailOk.body.data.seatCodes).toEqual(['A01']);
        expect(detailOk.body.data.combos).toEqual([
          { name: 'Ops Combo 1', quantity: 1, unitPriceVnd: 65000 },
        ]);

        // Manager calling Admin cancel -> 403 FORBIDDEN.
        expect(
          (
            await request(app)
              .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
              .set('Authorization', 'Bearer manager-a')
              .send({ reason: 'OPERATIONAL_ISSUE' })
          ).status,
        ).toBe(403);

        // Admin cancel blocked for CHECKED_IN, <2h cutoff, and PENDING_PAYMENT -> 409.
        const chkCancel = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCheckedInId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'CUSTOMER_REQUEST' });
        expect(chkCancel.status).toBe(409);
        expect(chkCancel.body.error.code).toBe('TICKET_ALREADY_CHECKED_IN');

        const cutoffCancel = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingNearId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'OPERATIONAL_ISSUE' });
        expect(cutoffCancel.status).toBe(409);
        expect(cutoffCancel.body.error.code).toBe('CANCELLATION_CUTOFF_PASSED');

        const pendingCancel = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingClusterBId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'OPERATIONAL_ISSUE' });
        expect(pendingCancel.status).toBe(409);
        expect(pendingCancel.body.error.code).toBe('BOOKING_NOT_CANCELLABLE');

        expect(await db('refund_email_outbox')).toHaveLength(0);
        // Admin cancel on valid booking -> 200 CANCELLED + audit event + idempotent retry.
        const okCancel = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'OPERATIONAL_ISSUE' });
        expect(okCancel.status).toBe(200);
        expect(okCancel.body.data.status).toBe('CANCELLED');
        expect(okCancel.body.data.refundStatus).toBe('SUCCEEDED');

        const [mail] = await db('refund_email_outbox');
        expect(mail.message.recipientEmail).toBe('secret-guest@example.com');
        expect(mail.message.payload).not.toHaveProperty('adminReason');
        const auditEvents = await db('booking_events')
          .where({ booking_id: fixtures.bookingCancellableId })
          .orderBy('created_at', 'asc');
        const requested = auditEvents.find((e) => e.event_type === 'REFUND_REQUESTED');
        expect(requested.payload).toMatchObject({
          adminUserId: fixtures.adminId,
          adminReason: 'OPERATIONAL_ISSUE',
        });

        const seatRow = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeFutureAId, seat_id: fixtures.seatA1Id })
          .first();
        expect(seatRow.status).toBe('AVAILABLE');

        // Repeating cancel is idempotent 200 without invoking refundPayment a second time.
        const replayCancel = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'OPERATIONAL_ISSUE' });
        expect(replayCancel.status).toBe(200);
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);
      });
    }, 20000);

    it('recovers customer cancellation email after a restart using the original contact', async () => {
      await withFixtures(async ({ db, fixtures, bookingsMod, paymentClient }) => {
        await db('bookings').where({ id: fixtures.bookingCancellableId }).update({
          user_id: fixtures.customerId,
          guest_email: null,
          guest_phone: null,
          guest_name: null,
        });
        const result = await bookingsMod.refundService.requestCancellation({
          bookingId: fixtures.bookingCancellableId,
          userId: fixtures.customerId,
        });
        expect(result.data.status).toBe('CANCELLED');
        await db('users')
          .where({ id: fixtures.customerId })
          .update({ email: 'changed@example.test' });
        const sendEmail = vi.fn(async (_message, { idempotencyKey }) => ({
          status: 'QUEUED',
          notificationId: randomUUID(),
          idempotencyKey,
        }));
        const restarted = createBookingsModule({
          database: db,
          paymentClient,
          notificationClient: { sendEmail },
          holdSecret: 'pg-admin-hold-secret-16-chars',
          webhookSecret: 'pg-admin-wh-secret-16-chars',
          qrSecret: 'pg-admin-qr-secret-16-chars',
        });
        await restarted.sweeper.runCycle();
        await restarted.sweeper.runCycle();
        expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            templateCode: 'BOOKING_CANCELLED',
            recipientEmail: 'vip-customer-pii@example.com',
          }),
          expect.any(Object),
        );
        expect(await db('refund_email_outbox')).toMatchObject([
          { status: 'QUEUED', message: null },
        ]);
      });
    }, 20000);

    it('returns 202 PENDING and keeps CONFIRMED/BOOKED intact when Payment refund times out', async () => {
      await withFixtures(async ({ app, db, fixtures }) => {
        const res = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'CUSTOMER_REQUEST' });
        expect(res.status).toBe(202);
        expect(res.body.data).toMatchObject({
          bookingCode: 'CBKOPSCANC1',
          status: 'CONFIRMED',
          refundStatus: 'PENDING',
        });

        const booking = await db('bookings').where({ id: fixtures.bookingCancellableId }).first();
        expect(booking.status).toBe('CONFIRMED');
        expect(booking.refund_status).toBe('PENDING');
        expect(await db('refund_email_outbox')).toHaveLength(0);

        const seat = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeFutureAId, seat_id: fixtures.seatA1Id })
          .first();
        expect(seat.status).toBe('BOOKED');
      }, 'TIMEOUT');
    }, 15000);

    it('R39-F01/F03/F04/F05/F06: verifies MANUAL_REVIEW 202 escalation, exclusive createdTo boundary, revoked manager stale claims, and Cache-Control no-store on PG17', async () => {
      await withFixtures(async ({ app, db, fixtures, bookingsMod }) => {
        // R39-F05: exclusive createdTo vs inclusive createdFrom on PG17
        const exactRow = await db('bookings').where({ id: fixtures.bookingCancellableId }).first();
        const exactCreatedIso = new Date(exactRow.created_at).toISOString();
        const afterCreatedIso = new Date(new Date(exactRow.created_at).getTime() + 1).toISOString();

        const excludedAtUpper = await request(app)
          .get(
            `/api/v1/manager/bookings?bookingCode=CBKOPSCANC1&createdTo=${encodeURIComponent(exactCreatedIso)}`,
          )
          .set('Authorization', 'Bearer admin');
        expect(excludedAtUpper.status).toBe(200);
        expect(excludedAtUpper.body.meta.totalItems).toBe(0);

        const includedInHalfOpen = await request(app)
          .get(
            `/api/v1/manager/bookings?bookingCode=CBKOPSCANC1&createdFrom=${encodeURIComponent(exactCreatedIso)}&createdTo=${encodeURIComponent(afterCreatedIso)}`,
          )
          .set('Authorization', 'Bearer admin');
        expect(includedInHalfOpen.status).toBe(200);
        expect(includedInHalfOpen.body.meta.totalItems).toBe(1);

        // R39-F03: ambiguous IDEMPOTENCY_CONFLICT escalates immediately to 202 MANUAL_REVIEW via canonical refundService
        const manualRes = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'OPERATIONAL_ISSUE' });
        expect(manualRes.status).toBe(202);
        expect(manualRes.body.data).toMatchObject({
          bookingCode: 'CBKOPSCANC1',
          status: 'CONFIRMED',
          refundStatus: 'MANUAL_REVIEW',
          message: 'Refund requires manual reconciliation; automatic retry has stopped',
        });

        const manualRow = await db('bookings').where({ id: fixtures.bookingCancellableId }).first();
        expect(manualRow.refund_next_retry_at).toBeNull();
        const manualMails = await db('refund_email_outbox');
        expect(manualMails.map((m) => m.message?.templateCode)).toEqual(['CANCELLATION_RECEIVED']);
        expect(await bookingsMod.sweeper.processRefundRetries()).toBe(0);

        // R39-F04 & R39-F06: revoking manager cluster assignment blocks even with stale req.user.clusterIds & returns no-store on errors
        await db('user_cluster_assignments')
          .where({ user_id: fixtures.managerAId })
          .update({ active: false });

        const revokedDetail = await request(app)
          .get(`/api/v1/manager/bookings/${fixtures.bookingCheckedInId}`)
          .set('Authorization', 'Bearer manager-stale');
        expect(revokedDetail.status).toBe(404);
        expect(revokedDetail.headers['cache-control']).toBe('no-store');
      }, 'IDEMPOTENCY_CONFLICT');
    }, 15000);

    it('R39-F02-R01 PG17: serializes concurrent Guest and Admin cancellation via shared refundService without double refund', async () => {
      await withFixtures(async ({ app, db, fixtures, paymentClient, bookingsMod }) => {
        const guestCancelPromise = bookingsMod.refundService
          .requestCancellation({
            bookingCode: 'CBKOPSCANC1',
            email: 'secret-guest@example.com',
          })
          .then((r) => ({ status: r.statusCode, body: r.data }))
          .catch((err) => ({ status: err.status ?? 500, code: err.code }));

        const adminCancelPromise = request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'OPERATIONAL_ISSUE' })
          .then((res) => ({
            status: res.status,
            code: res.body?.error?.code,
            body: res.body?.data,
          }));

        const [guestOutcome, adminOutcome] = await Promise.all([
          guestCancelPromise,
          adminCancelPromise,
        ]);
        const statuses = [guestOutcome.status, adminOutcome.status].sort((a, b) => a - b);
        expect([
          [200, 200],
          [200, 409],
        ]).toContainEqual(statuses);
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);

        const cancelEvents = await db('booking_events').where({
          booking_id: fixtures.bookingCancellableId,
          event_type: 'BOOKING_CANCELLED',
        });
        expect(cancelEvents).toHaveLength(1);
        expect(
          await db('refund_email_outbox').where({ booking_id: fixtures.bookingCancellableId }),
        ).toMatchObject([
          {
            status: 'PENDING',
            message: {
              templateCode: 'BOOKING_CANCELLED',
              recipientEmail: 'secret-guest@example.com',
            },
          },
        ]);

        const seatRow = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeFutureAId, seat_id: fixtures.seatA1Id })
          .first();
        expect(seatRow.status).toBe('AVAILABLE');
      });
    }, 15000);

    it('R39.5 PG17: stale admin cancel outcomes match authoritative FAILED, CANCELLED/SUCCEEDED, and inconsistent state without extra refund calls', async () => {
      // 1. Stale attempt times out after authoritative persisted FAILED -> 409 REFUND_REJECTED, 1 refund call, no overwrite, no new attempt
      await withFixtures(async ({ app, db, fixtures, paymentClient }) => {
        paymentClient.refundPayment.mockImplementationOnce(async () => {
          await db('bookings').where({ id: fixtures.bookingCancellableId }).update({
            refund_attempt: 2,
            refund_status: 'FAILED',
            refund_next_retry_at: null,
          });
          throw Object.assign(new Error('Gateway timeout'), {
            status: 504,
            code: 'GATEWAY_TIMEOUT',
          });
        });

        const res = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'OPERATIONAL_ISSUE' });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('REFUND_REJECTED');
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);

        const row = await db('bookings').where({ id: fixtures.bookingCancellableId }).first();
        expect(row.status).toBe('CONFIRMED');
        expect(row.refund_status).toBe('FAILED');
        expect(row.refund_attempt).toBe(2);
        expect(row.refund_next_retry_at).toBeNull();
      });

      // 2. Stale attempt times out after authoritative persisted CANCELLED/SUCCEEDED -> 200 CANCELLED/SUCCEEDED, 1 refund call, no overwrite
      await withFixtures(async ({ app, db, fixtures, paymentClient }) => {
        const persistedCancelledAt = new Date('2026-12-24T01:30:00.000Z');
        paymentClient.refundPayment.mockImplementationOnce(async () => {
          await db('bookings').where({ id: fixtures.bookingCancellableId }).update({
            status: 'CANCELLED',
            refund_status: 'SUCCEEDED',
            refund_attempt: 2,
            refund_amount_vnd: 115000,
            cancelled_at: persistedCancelledAt.toISOString(),
            refund_next_retry_at: null,
          });
          throw Object.assign(new Error('Gateway timeout'), {
            status: 504,
            code: 'GATEWAY_TIMEOUT',
          });
        });

        const res = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'CUSTOMER_REQUEST' });

        expect(res.status).toBe(200);
        expect(res.body.data.status).toBe('CANCELLED');
        expect(res.body.data.refundStatus).toBe('SUCCEEDED');
        expect(res.body.data.refundedAmountVnd).toBe(115000);
        expect(res.body.data.cancelledAt).toBe(persistedCancelledAt.toISOString());
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);

        const row = await db('bookings').where({ id: fixtures.bookingCancellableId }).first();
        expect(row.status).toBe('CANCELLED');
        expect(row.refund_status).toBe('SUCCEEDED');
        expect(row.refund_attempt).toBe(2);
      });

      // 3. Inconsistent persisted state after stale attempt -> 409 REFUND_STATE_CONFLICT, 1 refund call, never false 202 PENDING
      await withFixtures(async ({ app, db, fixtures, paymentClient }) => {
        paymentClient.refundPayment.mockImplementationOnce(async () => {
          await db('bookings').where({ id: fixtures.bookingCancellableId }).update({
            status: 'CONFIRMED',
            refund_status: 'NONE',
            refund_reason: null,
            refund_attempt: 2,
            refund_next_retry_at: null,
          });
          throw Object.assign(new Error('Gateway timeout'), {
            status: 504,
            code: 'GATEWAY_TIMEOUT',
          });
        });

        const res = await request(app)
          .post(`/api/v1/admin/bookings/${fixtures.bookingCancellableId}/cancel`)
          .set('Authorization', 'Bearer admin')
          .send({ reason: 'CUSTOMER_REQUEST' });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('REFUND_STATE_CONFLICT');
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);
      });
    }, 30000);
  },
);
