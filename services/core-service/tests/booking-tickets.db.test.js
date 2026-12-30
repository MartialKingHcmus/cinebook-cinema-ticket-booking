import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createBookingTicketsModule,
  deriveQrToken,
  hashQrToken,
} from '../src/modules/booking-tickets/index.js';
import { createPostgresBookingStore, createRefundService } from '../src/modules/bookings/index.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const QR_SECRET_V1 = 'pg-test-qr-secret-v1-at-least-16-chars';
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

async function seedBookingTicketsFixtures(db) {
  const customer1Id = randomUUID();
  const customer2Id = randomUUID();
  const staffAId = randomUUID();
  const managerAId = randomUUID();
  const clusterAId = randomUUID();
  const clusterBId = randomUUID();
  const cinemaAId = randomUUID();
  const cinemaBId = randomUUID();
  const roomAId = randomUUID();
  const roomBId = randomUUID();
  const vipTypeId = randomUUID();
  const seatF05Id = randomUUID();
  const seatF06Id = randomUUID();
  const seatB01Id = randomUUID();
  const pricingRuleId = randomUUID();
  const comboId = randomUUID();
  const movieId = randomUUID();
  const showtimeCheckInId = randomUUID();
  const showtimeFutureId = randomUUID();
  const showtimeOtherClusterId = randomUUID();

  await db('users').insert([
    {
      id: customer1Id,
      email: 'cust1@example.com',
      password_hash: 'fixture-hash',
      full_name: 'Nguyen Van An',
      phone: '0901234567',
      status: 'ACTIVE',
    },
    {
      id: customer2Id,
      email: 'cust2@example.com',
      password_hash: 'fixture-hash',
      full_name: 'Tran Thi Binh',
      phone: null,
      status: 'ACTIVE',
    },
    {
      id: staffAId,
      email: 'staffa@example.com',
      password_hash: 'fixture-hash',
      full_name: 'Staff Cluster A',
      status: 'ACTIVE',
    },
    {
      id: managerAId,
      email: 'managera@example.com',
      password_hash: 'fixture-hash',
      full_name: 'Manager Cluster A',
      status: 'ACTIVE',
    },
  ]);

  await db('cinema_clusters').insert([
    { id: clusterAId, code: `CLA-${clusterAId.slice(0, 6)}`, name: 'Cluster A' },
    { id: clusterBId, code: `CLB-${clusterBId.slice(0, 6)}`, name: 'Cluster B' },
  ]);

  await db('user_cluster_assignments').insert([
    {
      id: randomUUID(),
      user_id: staffAId,
      cluster_id: clusterAId,
      assignment_role: 'staff',
      active: true,
    },
    {
      id: randomUUID(),
      user_id: managerAId,
      cluster_id: clusterAId,
      assignment_role: 'manager',
      active: true,
    },
  ]);

  await db('cinemas').insert([
    { id: cinemaAId, cluster_id: clusterAId, name: 'Cinebook Nguyen Du', address: '116 Nguyen Du' },
    { id: cinemaBId, cluster_id: clusterBId, name: 'Cinebook Thu Duc', address: '240 Vo Van Ngan' },
  ]);

  await db('rooms').insert([
    {
      id: roomAId,
      cinema_id: cinemaAId,
      name: 'Phong 01',
      screen_type: '2D',
      supported_formats: ['2D'],
      total_rows: 1,
      total_cols: 2,
    },
    {
      id: roomBId,
      cinema_id: cinemaBId,
      name: 'Phong 02',
      screen_type: '2D',
      supported_formats: ['2D'],
      total_rows: 1,
      total_cols: 1,
    },
  ]);

  await db('seat_types').insert({ id: vipTypeId, code: 'VIP', name: 'VIP' });
  await db('seats').insert([
    {
      id: seatF05Id,
      room_id: roomAId,
      seat_type_id: vipTypeId,
      row_label: 'F',
      seat_number: 5,
      seat_code: 'F05',
      display_order: 1,
      position_x: 0,
      position_y: 0,
      status: 'ACTIVE',
    },
    {
      id: seatF06Id,
      room_id: roomAId,
      seat_type_id: vipTypeId,
      row_label: 'F',
      seat_number: 6,
      seat_code: 'F06',
      display_order: 2,
      position_x: 1,
      position_y: 0,
      status: 'ACTIVE',
    },
    {
      id: seatB01Id,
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
    id: pricingRuleId,
    name: 'VIP Default',
    scope_type: 'GLOBAL',
    seat_type_id: vipTypeId,
    price_vnd: 115000,
    status: 'ACTIVE',
  });

  await db('combos').insert({
    id: comboId,
    name: 'Combo Bap Nuoc 1',
    price_vnd: 65000,
    status: 'ACTIVE',
  });

  await db('movies').insert({
    id: movieId,
    title: 'Dune: Part Two',
    slug: `dune-${movieId.slice(0, 8)}`,
    duration_minutes: 120,
    status: 'now_showing',
  });

  const nowMs = Date.now();
  // Check-in open showtime: starts in 30 minutes (within 60-minute lead window).
  const checkInStart = new Date(nowMs + 30 * 60 * 1000);
  const checkInEnd = new Date(checkInStart.getTime() + 120 * 60 * 1000);
  // Future showtime: starts in 4 hours (outside check-in window, eligible for 2h cancel cutoff).
  const futureStart = new Date(nowMs + 4 * 60 * 60 * 1000);
  const futureEnd = new Date(futureStart.getTime() + 120 * 60 * 1000);

  await db('showtimes').insert([
    {
      id: showtimeCheckInId,
      movie_id: movieId,
      cinema_id: cinemaAId,
      room_id: roomAId,
      format: '2D',
      start_at: checkInStart.toISOString(),
      end_at: checkInEnd.toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(checkInEnd.getTime() + 15 * 60 * 1000).toISOString(),
      sellable_seat_count: 2,
      status: 'on_sale',
      created_by: customer1Id,
    },
    {
      id: showtimeFutureId,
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
      created_by: customer1Id,
    },
    {
      id: showtimeOtherClusterId,
      movie_id: movieId,
      cinema_id: cinemaBId,
      room_id: roomBId,
      format: '2D',
      start_at: checkInStart.toISOString(),
      end_at: checkInEnd.toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(checkInEnd.getTime() + 15 * 60 * 1000).toISOString(),
      sellable_seat_count: 1,
      status: 'on_sale',
      created_by: customer1Id,
    },
  ]);

  await db('showtime_seats').insert([
    { showtime_id: showtimeCheckInId, seat_id: seatF05Id, status: 'AVAILABLE' },
    { showtime_id: showtimeCheckInId, seat_id: seatF06Id, status: 'AVAILABLE' },
    { showtime_id: showtimeFutureId, seat_id: seatF05Id, status: 'AVAILABLE' },
    { showtime_id: showtimeFutureId, seat_id: seatF06Id, status: 'AVAILABLE' },
    { showtime_id: showtimeOtherClusterId, seat_id: seatB01Id, status: 'AVAILABLE' },
  ]);

  // Seed holds (CONVERTED for booked seats, EXPIRED for stale pending booking).
  const holdCustCheckInId = randomUUID();
  const holdGuestFutureId = randomUUID();
  const holdExpiredPendingId = randomUUID();
  const activeCreatedAt = new Date(nowMs - 2 * 60 * 1000).toISOString();
  const activeExpiresAt = new Date(nowMs + 5 * 60 * 1000).toISOString();
  const expiredCreatedAt = new Date(nowMs - 10 * 60 * 1000).toISOString();
  const expiredExpiresAt = new Date(nowMs - 3 * 60 * 1000).toISOString();
  await db('seat_holds').insert([
    {
      id: holdCustCheckInId,
      showtime_id: showtimeCheckInId,
      actor_type: 'CUSTOMER',
      user_id: customer1Id,
      status: 'CONVERTED',
      created_at: activeCreatedAt,
      expires_at: activeExpiresAt,
    },
    {
      id: holdGuestFutureId,
      showtime_id: showtimeFutureId,
      actor_type: 'GUEST',
      client_ip_hash: 'a'.repeat(64),
      status: 'CONVERTED',
      created_at: activeCreatedAt,
      expires_at: activeExpiresAt,
    },
    {
      id: holdExpiredPendingId,
      showtime_id: showtimeFutureId,
      actor_type: 'CUSTOMER',
      user_id: customer1Id,
      status: 'EXPIRED',
      created_at: expiredCreatedAt,
      expires_at: expiredExpiresAt,
    },
  ]);

  // 1. Confirmed customer booking in check-in window.
  const bookingCustId = randomUUID();
  const bsCustId = randomUUID();
  const ticketCustId = randomUUID();
  const ticketCustQr = deriveQrToken(ticketCustId, 1, QR_SECRET_V1);

  // 2. Confirmed guest booking on future showtime (outside check-in window, with combo).
  const bookingGuestId = randomUUID();
  const bsGuestId = randomUUID();
  const ticketGuestId = randomUUID();
  const ticketGuestQr = deriveQrToken(ticketGuestId, 1, QR_SECRET_V1);

  // 3. Stale PENDING_PAYMENT customer booking whose expires_at is in the past -> effective EXPIRED.
  const bookingStalePendingId = randomUUID();
  const bsStalePendingId = randomUUID();

  await db('bookings').insert([
    {
      id: bookingCustId,
      booking_code: 'CBKCUSTCHECK1',
      hold_id: holdCustCheckInId,
      user_id: customer1Id,
      showtime_id: showtimeCheckInId,
      showtime_start_at: checkInStart.toISOString(),
      showtime_end_at: checkInEnd.toISOString(),
      status: 'CONFIRMED',
      notification_status: 'SENT',
      subtotal_vnd: 115000,
      total_vnd: 115000,
      expires_at: new Date(nowMs + 5 * 60 * 1000).toISOString(),
      confirmed_at: new Date(nowMs - 60 * 1000).toISOString(),
    },
    {
      id: bookingGuestId,
      booking_code: 'CBK9F4K2M8',
      hold_id: holdGuestFutureId,
      user_id: null,
      guest_name: 'Nguyen Van Khach',
      guest_email: 'khach@example.com',
      guest_phone: '0987654321',
      showtime_id: showtimeFutureId,
      showtime_start_at: futureStart.toISOString(),
      showtime_end_at: futureEnd.toISOString(),
      status: 'CONFIRMED',
      notification_status: 'SENT',
      subtotal_vnd: 180000,
      total_vnd: 180000,
      expires_at: new Date(nowMs + 5 * 60 * 1000).toISOString(),
      confirmed_at: new Date(nowMs - 60 * 1000).toISOString(),
    },
    {
      id: bookingStalePendingId,
      booking_code: 'CBKSTALE0001',
      hold_id: holdExpiredPendingId,
      user_id: customer1Id,
      showtime_id: showtimeFutureId,
      showtime_start_at: futureStart.toISOString(),
      showtime_end_at: futureEnd.toISOString(),
      status: 'PENDING_PAYMENT',
      payment_url: 'https://pay.example.test/stale',
      subtotal_vnd: 115000,
      total_vnd: 115000,
      expires_at: new Date(nowMs - 60 * 1000).toISOString(),
    },
  ]);

  await db('showtime_seats')
    .where({ showtime_id: showtimeCheckInId, seat_id: seatF05Id })
    .update({ status: 'BOOKED', current_booking_id: bookingCustId });
  await db('showtime_seats')
    .where({ showtime_id: showtimeFutureId, seat_id: seatF06Id })
    .update({ status: 'BOOKED', current_booking_id: bookingGuestId });

  await db('booking_seats').insert([
    {
      id: bsCustId,
      booking_id: bookingCustId,
      showtime_id: showtimeCheckInId,
      seat_id: seatF05Id,
      seat_code_snapshot: 'F05',
      seat_type_snapshot: 'VIP',
      price_vnd: 115000,
      pricing_rule_id: pricingRuleId,
    },
    {
      id: bsGuestId,
      booking_id: bookingGuestId,
      showtime_id: showtimeFutureId,
      seat_id: seatF06Id,
      seat_code_snapshot: 'F06',
      seat_type_snapshot: 'VIP',
      price_vnd: 115000,
      pricing_rule_id: pricingRuleId,
    },
    {
      id: bsStalePendingId,
      booking_id: bookingStalePendingId,
      showtime_id: showtimeFutureId,
      seat_id: seatF05Id,
      seat_code_snapshot: 'F05',
      seat_type_snapshot: 'VIP',
      price_vnd: 115000,
      pricing_rule_id: pricingRuleId,
    },
  ]);

  await db('booking_combos').insert({
    booking_id: bookingGuestId,
    combo_id: comboId,
    name_snapshot: 'Combo Bap Nuoc 1',
    quantity: 1,
    unit_price_vnd: 65000,
  });

  await db('tickets').insert([
    {
      id: ticketCustId,
      booking_id: bookingCustId,
      booking_seat_id: bsCustId,
      showtime_id: showtimeCheckInId,
      ticket_code: 'TKCUSTCHK01',
      qr_token_hash: hashQrToken(ticketCustQr),
      qr_key_version: 1,
      status: 'VALID',
    },
    {
      id: ticketGuestId,
      booking_id: bookingGuestId,
      booking_seat_id: bsGuestId,
      showtime_id: showtimeFutureId,
      ticket_code: 'TKGSTFUT001',
      qr_token_hash: hashQrToken(ticketGuestQr),
      qr_key_version: 1,
      status: 'VALID',
    },
  ]);

  return {
    customer1Id,
    customer2Id,
    staffAId,
    managerAId,
    clusterAId,
    clusterBId,
    showtimeCheckInId,
    showtimeFutureId,
    showtimeOtherClusterId,
    bookingCustId,
    bookingGuestId,
    bookingStalePendingId,
    ticketCustId,
    ticketCustCode: 'TKCUSTCHK01',
    ticketCustQr,
    ticketGuestId,
    ticketGuestCode: 'TKGSTFUT001',
    ticketGuestQr,
  };
}

function createTestApp(db, fixtures) {
  const usersByToken = new Map([
    ['customer-1', { id: fixtures.customer1Id, roles: ['customer'] }],
    ['customer-2', { id: fixtures.customer2Id, roles: ['customer'] }],
    // Intentionally omit clusterIds here so DB fallback queries user_cluster_assignments!
    ['staff-a', { id: fixtures.staffAId, roles: ['staff'] }],
    ['manager-a', { id: fixtures.managerAId, roles: ['manager'] }],
    ['admin-1', { id: randomUUID(), roles: ['admin'] }],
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
          error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: req.id },
        });
      }
      return next();
    };

  const mod = createBookingTicketsModule({
    database: db,
    qrSecrets: { 1: QR_SECRET_V1 },
    authenticate,
    authorize,
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.id = randomUUID();
    next();
  });
  app.use('/api/v1', mod.publicRouter);
  app.use('/api/v1', mod.customerRouter);
  app.use('/api/v1', mod.staffRouter);
  app.use((error, req, res, _next) => {
    res.status(error.status ?? 500).json({
      error: { code: error.code ?? 'INTERNAL_ERROR', message: error.message, requestId: req.id },
    });
  });

  return { app, ...mod };
}

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV4 Booking Lookup, History, Ticket QR & Staff Check-in PostgreSQL 17 integration',
  () => {
    let context;

    async function withFixtures(run) {
      const schema = await context.createSchema();
      try {
        await schema.db.migrate.latest(migrationOptions(schema.name));
        const fixtures = await seedBookingTicketsFixtures(schema.db);
        const env = createTestApp(schema.db, fixtures);
        await run({ db: schema.db, fixtures, ...env });
      } finally {
        await schema.close();
      }
    }

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv4_tkt_',
        requiredExtension: 'btree_gist',
      });
    }, 60000);

    afterAll(async () => {
      await context?.close();
    }, 30000);

    it('serves masked public lookup, effective EXPIRED customer history, and owner/guest QR tokens on PG17', async () => {
      await withFixtures(async ({ app, db, fixtures }) => {
        // 1. Public lookup masks PII and omits qrToken.
        const pubRes = await request(app).get('/api/v1/bookings/CBK9F4K2M8');
        expect(pubRes.status).toBe(200);
        expect(pubRes.body.data.contactMasked).toEqual({
          name: 'N*** Khach',
          email: 'kh***@example.com',
          phone: '******4321',
        });
        expect(pubRes.body.data.canCancel).toBe(true);
        expect(pubRes.body.data.combos).toEqual([
          { name: 'Combo Bap Nuoc 1', quantity: 1, unitPriceVnd: 65000 },
        ]);
        expect(pubRes.body.data.tickets).toEqual([
          { ticketCode: fixtures.ticketGuestCode, seatCode: 'F06', status: 'VALID' },
        ]);
        expect(JSON.stringify(pubRes.body)).not.toContain('qrToken');

        // 2. Customer history computes effective EXPIRED without FOR UPDATE write locks.
        const expiredFilter = await request(app)
          .get('/api/v1/users/me/bookings?status=EXPIRED')
          .set('Authorization', 'Bearer customer-1');
        expect(expiredFilter.status).toBe(200);
        expect(expiredFilter.body.data).toHaveLength(1);
        expect(expiredFilter.body.data[0]).toMatchObject({
          bookingCode: 'CBKSTALE0001',
          status: 'EXPIRED',
          paymentUrl: null,
        });

        // Stale row in DB stays PENDING_PAYMENT (endpoint is strictly read-only).
        const staleRow = await db('bookings').where({ id: fixtures.bookingStalePendingId }).first();
        expect(staleRow.status).toBe('PENDING_PAYMENT');

        const pendingFilter = await request(app)
          .get('/api/v1/users/me/bookings?status=PENDING_PAYMENT')
          .set('Authorization', 'Bearer customer-1');
        expect(pendingFilter.status).toBe(200);
        expect(pendingFilter.body.data).toHaveLength(0);

        // 3. Customer & Guest QR ticket endpoints enforce ownership & case-insensitive email match.
        const custTicket = await request(app)
          .get(`/api/v1/tickets/${fixtures.ticketCustCode}`)
          .set('Authorization', 'Bearer customer-1');
        expect(custTicket.status).toBe(200);
        expect(custTicket.body.data.qrToken).toBe(fixtures.ticketCustQr);

        const idorTicket = await request(app)
          .get(`/api/v1/tickets/${fixtures.ticketCustCode}`)
          .set('Authorization', 'Bearer customer-2');
        expect(idorTicket.status).toBe(404);

        const guestTicket = await request(app)
          .post(`/api/v1/tickets/${fixtures.ticketGuestCode}/access`)
          .send({ bookingCode: 'CBK9F4K2M8', email: 'KHACH@example.com' });
        expect(guestTicket.status).toBe(200);
        expect(guestTicket.body.data.qrToken).toBe(fixtures.ticketGuestQr);

        const wrongEmail = await request(app)
          .post(`/api/v1/tickets/${fixtures.ticketGuestCode}/access`)
          .send({ bookingCode: 'CBK9F4K2M8', email: 'other@example.com' });
        expect(wrongEmail.status).toBe(404);
      });
    }, 15000);

    it('enforces staff cluster scope via user_cluster_assignments and atomic double check-in guard', async () => {
      await withFixtures(async ({ app, db, fixtures }) => {
        // Out-of-cluster showtime rejected with 404 SHOWTIME_NOT_FOUND (anti-IDOR) on attendees, verify, and check-ins.
        const missingShowtimeId = randomUUID();
        const crossAttendees = await request(app)
          .get(`/api/v1/staff/showtimes/${fixtures.showtimeOtherClusterId}/attendees`)
          .set('Authorization', 'Bearer staff-a');
        expect(crossAttendees.status).toBe(404);
        expect(crossAttendees.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        const missingAttendees = await request(app)
          .get(`/api/v1/staff/showtimes/${missingShowtimeId}/attendees`)
          .set('Authorization', 'Bearer staff-a');
        expect(missingAttendees.status).toBe(404);
        expect(missingAttendees.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        const crossVerify = await request(app)
          .post('/api/v1/staff/check-ins/verify')
          .set('Authorization', 'Bearer staff-a')
          .send({
            showtimeId: fixtures.showtimeOtherClusterId,
            qrToken: fixtures.ticketCustQr,
          });
        expect(crossVerify.status).toBe(404);
        expect(crossVerify.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        const crossCheckIn = await request(app)
          .post('/api/v1/staff/check-ins')
          .set('Authorization', 'Bearer staff-a')
          .send({
            showtimeId: fixtures.showtimeOtherClusterId,
            qrToken: fixtures.ticketCustQr,
          });
        expect(crossCheckIn.status).toBe(404);
        expect(crossCheckIn.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        // Customer gets 403 FORBIDDEN even for missing showtimes.
        const custDenied = await request(app)
          .get(`/api/v1/staff/showtimes/${missingShowtimeId}/attendees`)
          .set('Authorization', 'Bearer customer-1');
        expect(custDenied.status).toBe(403);
        expect(custDenied.body.error.code).toBe('FORBIDDEN');

        // Admin has global read access across clusters.
        const adminOtherCluster = await request(app)
          .get(`/api/v1/staff/showtimes/${fixtures.showtimeOtherClusterId}/attendees`)
          .set('Authorization', 'Bearer admin-1');
        expect(adminOtherCluster.status).toBe(200);

        // Staff attendees excludes PENDING_PAYMENT/EXPIRED and omits qrToken.
        const okAttendees = await request(app)
          .get(`/api/v1/staff/showtimes/${fixtures.showtimeCheckInId}/attendees?q=F05`)
          .set('Authorization', 'Bearer staff-a');
        expect(okAttendees.status).toBe(200);
        expect(okAttendees.body.data).toHaveLength(1);
        expect(okAttendees.body.data[0].ticketCode).toBe(fixtures.ticketCustCode);
        expect(JSON.stringify(okAttendees.body)).not.toContain('qrToken');

        // Manager resolved via user_cluster_assignments(assignment_role='manager') has cluster A scope only.
        const managerAttendeesOk = await request(app)
          .get(`/api/v1/staff/showtimes/${fixtures.showtimeCheckInId}/attendees`)
          .set('Authorization', 'Bearer manager-a');
        expect(managerAttendeesOk.status).toBe(200);

        const managerAttendeesDenied = await request(app)
          .get(`/api/v1/staff/showtimes/${fixtures.showtimeOtherClusterId}/attendees`)
          .set('Authorization', 'Bearer manager-a');
        expect(managerAttendeesDenied.status).toBe(404);
        expect(managerAttendeesDenied.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        // Future showtime (> 60m before startAt) rejected with 422 CHECKIN_WINDOW_CLOSED.
        const earlyCheckIn = await request(app)
          .post('/api/v1/staff/check-ins')
          .set('Authorization', 'Bearer staff-a')
          .send({
            showtimeId: fixtures.showtimeFutureId,
            qrToken: fixtures.ticketGuestQr,
          });
        expect(earlyCheckIn.status).toBe(422);
        expect(earlyCheckIn.body.error.code).toBe('CHECKIN_WINDOW_CLOSED');

        // Concurrent double QR check-in -> strictly one 200 and one 409 TICKET_ALREADY_USED.
        const [r1, r2] = await Promise.all([
          request(app)
            .post('/api/v1/staff/check-ins')
            .set('Authorization', 'Bearer staff-a')
            .send({ showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr }),
          request(app)
            .post('/api/v1/staff/check-ins')
            .set('Authorization', 'Bearer staff-a')
            .send({ showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr }),
        ]);

        expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 409]);
        const failed = r1.status === 409 ? r1 : r2;
        expect(failed.body.error.code).toBe('TICKET_ALREADY_USED');

        const events = await db('booking_events').where({
          booking_id: fixtures.bookingCustId,
          event_type: 'TICKET_CHECKED_IN',
        });
        expect(events).toHaveLength(1);
      });
    }, 15000);

    it('serializes check-in on bookings FOR UPDATE with cancel/refund flow via pg_blocking_pids', async () => {
      await withFixtures(async ({ app, db, fixtures }) => {
        let resolveLocked;
        let resolveCommit;
        const lockedPromise = new Promise((r) => {
          resolveLocked = r;
        });
        const commitPromise = new Promise((r) => {
          resolveCommit = r;
        });
        let blockerPid = null;
        let checkInPromise = null;

        // Simulate concurrent UC-TV4-03C cancel locking bookings FOR UPDATE first -> refund PENDING.
        const cancelTx = db.transaction(async (trx) => {
          const [{ pid }] = (await trx.raw('SELECT pg_backend_pid() AS pid')).rows;
          blockerPid = pid;
          await trx('bookings').where({ id: fixtures.bookingCustId }).forUpdate().first();
          resolveLocked();
          await commitPromise;
          await trx('bookings')
            .where({ id: fixtures.bookingCustId })
            .update({
              refund_status: 'PENDING',
              refund_reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
              refund_requested_at: trx.fn.now(),
              refund_next_retry_at: new Date(Date.now() + 20_000).toISOString(),
            });
        });

        try {
          await lockedPromise;
          let blockedOnBookings = false;
          checkInPromise = request(app)
            .post('/api/v1/staff/check-ins')
            .set('Authorization', 'Bearer staff-a')
            .send({
              showtimeId: fixtures.showtimeCheckInId,
              qrToken: fixtures.ticketCustQr,
            })
            .then((res) => res);

          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            const { rows } = await db.raw(
              `
                  SELECT pid, query
                  FROM pg_stat_activity
                  WHERE pid <> ?
                    AND ? = ANY(pg_blocking_pids(pid))
                    AND query LIKE '%bookings%'
                  LIMIT 1
                `,
              [blockerPid, blockerPid],
            );
            if (rows.length > 0) {
              blockedOnBookings = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 15));
          }
          expect(blockedOnBookings).toBe(true);
        } finally {
          resolveCommit();
        }

        await cancelTx;
        const res = await checkInPromise;
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('REFUND_IN_PROGRESS');

        const ticketRow = await db('tickets').where({ id: fixtures.ticketCustId }).first();
        expect(ticketRow.status).toBe('VALID');
        expect(ticketRow.checked_in_at).toBeNull();
      });
    }, 15000);

    it('R37-F01/F03/F04: verifies short email masking, revoked DB cluster assignment vs stale JWT claim, and versioned/tampered QR 503 fail-closed on PG17', async () => {
      await withFixtures(async ({ app, db, fixtures, service }) => {
        // R37-F01: update guest email to 2-char local part on PG17 and verify ***@example.com
        await db('bookings')
          .where({ id: fixtures.bookingGuestId })
          .update({ guest_email: 'ab@example.com' });
        const lookupShort = await request(app).get('/api/v1/bookings/CBK9F4K2M8');
        expect(lookupShort.status).toBe(200);
        expect(lookupShort.body.data.contactMasked.email).toBe('***@example.com');

        // R37-F03: revoke staff & manager assignments in DB -> 404 SHOWTIME_NOT_FOUND (anti-IDOR) on BOTH reads AND check-in mutation
        await db('user_cluster_assignments')
          .whereIn('user_id', [fixtures.staffAId, fixtures.managerAId])
          .update({ active: false });

        const staleStaffRes = await request(app)
          .get(`/api/v1/staff/showtimes/${fixtures.showtimeCheckInId}/attendees`)
          .set('Authorization', 'Bearer staff-a');
        expect(staleStaffRes.status).toBe(404);
        expect(staleStaffRes.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        const revokedCheckIn = await request(app)
          .post('/api/v1/staff/check-ins')
          .set('Authorization', 'Bearer staff-a')
          .send({ showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr });
        expect(revokedCheckIn.status).toBe(404);
        expect(revokedCheckIn.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        await expect(
          service.checkInStaffTicket(
            { id: fixtures.managerAId, roles: ['MANAGER'], clusterIds: [fixtures.clusterAId] },
            { showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr },
          ),
        ).rejects.toMatchObject({ status: 404, code: 'SHOWTIME_NOT_FOUND' });

        // Restore staff assignment to verify lock-wait exceeding check-in window closes cleanly without mutating ticket
        await db('user_cluster_assignments')
          .where({ user_id: fixtures.staffAId })
          .update({ active: true });

        let resolveLocked;
        let resolveRelease;
        let blockerPid = null;
        const lockedPromise = new Promise((r) => {
          resolveLocked = r;
        });
        const releasePromise = new Promise((r) => {
          resolveRelease = r;
        });
        const blockerTx = db.transaction(async (trx) => {
          const pidRes = await trx.raw('SELECT pg_backend_pid() AS pid');
          blockerPid = pidRes.rows[0].pid;
          await trx('bookings').where({ id: fixtures.bookingCustId }).forUpdate().first();
          resolveLocked();
          await releasePromise;
          await trx('bookings')
            .where({ id: fixtures.bookingCustId })
            .update({
              showtime_start_at: new Date(Date.now() - 120 * 60 * 1000).toISOString(),
              showtime_end_at: new Date(Date.now() - 1000).toISOString(),
            });
        });
        await lockedPromise;
        const delayedCheckIn = request(app)
          .post('/api/v1/staff/check-ins')
          .set('Authorization', 'Bearer staff-a')
          .send({ showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr })
          .then((res) => res);
        try {
          let blockedOnWindowLock = false;
          for (let i = 0; i < 80; i += 1) {
            const { rows } = await db.raw(
              `
                SELECT pid
                FROM pg_stat_activity
                WHERE pid <> ?
                  AND ? = ANY(pg_blocking_pids(pid))
                  AND query LIKE '%bookings%'
                LIMIT 1
              `,
              [blockerPid, blockerPid],
            );
            if (rows.length > 0) {
              blockedOnWindowLock = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 15));
          }
          expect(blockedOnWindowLock).toBe(true);
        } finally {
          resolveRelease();
        }
        await blockerTx;
        const windowExpiredAfterLock = await delayedCheckIn;
        expect(windowExpiredAfterLock.status).toBe(422);
        expect(windowExpiredAfterLock.body.error.code).toBe('CHECKIN_WINDOW_CLOSED');
        const stillValid = await db('tickets').where({ id: fixtures.ticketCustId }).first();
        expect(stillValid.status).toBe('VALID');

        // R37-F04: key version without secret in qrSecrets & tampered qr_token_hash -> 503 QR_SIGNING_UNAVAILABLE
        await db('tickets').where({ id: fixtures.ticketCustId }).update({ qr_key_version: 2 });
        const missingVersionRes = await request(app)
          .get(`/api/v1/tickets/${fixtures.ticketCustCode}`)
          .set('Authorization', 'Bearer customer-1');
        expect(missingVersionRes.status).toBe(503);
        expect(missingVersionRes.body.error.code).toBe('QR_SIGNING_UNAVAILABLE');
        expect(JSON.stringify(missingVersionRes.body)).not.toContain(QR_SECRET_V1);

        // Tampered qr_token_hash on valid v1 ticket -> 503 fail-closed
        await db('tickets')
          .where({ id: fixtures.ticketCustId })
          .update({ qr_key_version: 1, qr_token_hash: '0'.repeat(64) });
        const tamperedRes = await request(app)
          .get(`/api/v1/tickets/${fixtures.ticketCustCode}`)
          .set('Authorization', 'Bearer customer-1');
        expect(tamperedRes.status).toBe(503);
        expect(tamperedRes.body.error.code).toBe('QR_SIGNING_UNAVAILABLE');
      });
    }, 15000);

    it('R37.6 PG17: serializes canonical refundService with live Staff check-in handler using pg_blocking_pids', async () => {
      // Case 1: Canonical refundService.requestCancellation claims PENDING (timeout) -> live Staff check-in returns 409 REFUND_IN_PROGRESS
      //         Then canonical refundService.executeRefundAttempt holds bookings FOR UPDATE while check-in waits (pg_blocking_pids)
      //         and commits CANCELLED/SUCCEEDED -> Staff check-in unblocks and returns 409 TICKET_CANCELLED.
      await withFixtures(async ({ app, db, fixtures }) => {
        const ensuredPaymentId = randomUUID();
        await db('bookings')
          .where({ id: fixtures.bookingCustId })
          .update({ payment_id: ensuredPaymentId });
        const custBooking = await db('bookings').where({ id: fixtures.bookingCustId }).first();
        const beforeCutoffClock = new Date(
          Date.parse(custBooking.showtime_start_at) - 3 * 60 * 60 * 1000,
        );
        const baseStore = createPostgresBookingStore(db);

        let pauseOnCompleteLock = false;
        let blockerPid = null;
        let resolveLocked;
        let resolveRelease;
        const lockedPromise = new Promise((r) => {
          resolveLocked = r;
        });
        const releasePromise = new Promise((r) => {
          resolveRelease = r;
        });

        const controlledStore = {
          ...baseStore,
          withTransaction(cb) {
            return baseStore.withTransaction(async (tx) => {
              const wrappedTx = {
                ...tx,
                async getClock() {
                  return beforeCutoffClock;
                },
                async lockBookingForUpdate(id) {
                  const locked = await tx.lockBookingForUpdate(id);
                  if (pauseOnCompleteLock && id === fixtures.bookingCustId) {
                    pauseOnCompleteLock = false;
                    resolveLocked();
                    await releasePromise;
                  }
                  return locked;
                },
              };
              return cb(wrappedTx);
            });
          },
        };

        const paymentClient = {
          refundPayment: vi
            .fn()
            .mockImplementationOnce(async () => {
              throw Object.assign(new Error('Gateway timeout'), {
                status: 504,
                code: 'GATEWAY_TIMEOUT',
              });
            })
            .mockImplementationOnce(async (paymentId, payload) => ({
              status: 'REFUNDED',
              refundId: randomUUID(),
              paymentId,
              bookingReference: payload.bookingReference,
              amountVnd: payload.amountVnd,
            })),
        };
        const refundService = createRefundService({ store: controlledStore, paymentClient });

        // Step 1A: Valid cancellation claim before cutoff (timeout -> persisted PENDING attempt 1)
        const pendingRes = await refundService.requestCancellation({
          bookingId: fixtures.bookingCustId,
          userId: fixtures.customer1Id,
        });
        expect(pendingRes.statusCode).toBe(202);
        expect(pendingRes.data.refundStatus).toBe('PENDING');
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);

        // Live Staff check-in inside valid check-in window is blocked by PENDING refund
        const blockedByPending = await request(app)
          .post('/api/v1/staff/check-ins')
          .set('Authorization', 'Bearer staff-a')
          .send({ showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr });
        expect(blockedByPending.status).toBe(409);
        expect(blockedByPending.body.error.code).toBe('REFUND_IN_PROGRESS');

        const ticketStillValid = await db('tickets').where({ id: fixtures.ticketCustId }).first();
        expect(ticketStillValid.status).toBe('VALID');
        expect(
          await db('booking_events').where({
            booking_id: fixtures.bookingCustId,
            event_type: 'TICKET_CHECKED_IN',
          }),
        ).toHaveLength(0);

        // Step 1B: Canonical executeRefundAttempt holds bookings FOR UPDATE while live Staff check-in waits (pg_blocking_pids)
        pauseOnCompleteLock = true;
        const completePromise = refundService.executeRefundAttempt({
          bookingId: fixtures.bookingCustId,
          bookingCode: custBooking.booking_code,
          paymentId: custBooking.payment_id,
          amountVnd: custBooking.total_vnd,
          attempt: 1,
          reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
        });
        await lockedPromise;

        const concurrentCheckIn = request(app)
          .post('/api/v1/staff/check-ins')
          .set('Authorization', 'Bearer staff-a')
          .send({ showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr })
          .then((res) => res);

        try {
          let observedLockWait = false;
          for (let i = 0; i < 80; i += 1) {
            const { rows } = await db.raw(`
              SELECT pid, pg_blocking_pids(pid) AS blockers
              FROM pg_stat_activity
              WHERE cardinality(pg_blocking_pids(pid)) > 0
                AND query LIKE '%bookings%'
              LIMIT 1
            `);
            if (rows.length > 0) {
              blockerPid = rows[0].blockers[0];
              observedLockWait = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 15));
          }
          expect(observedLockWait).toBe(true);
          expect(blockerPid).toBeTruthy();
        } finally {
          resolveRelease();
        }
        const completedOutcome = await completePromise;
        expect(completedOutcome.outcome).toBe('REFUNDED');

        const checkInAfterRefund = await concurrentCheckIn;
        expect(checkInAfterRefund.status).toBe(409);
        expect(checkInAfterRefund.body.error.code).toBe('TICKET_CANCELLED');

        const finalBooking = await db('bookings').where({ id: fixtures.bookingCustId }).first();
        expect(finalBooking.status).toBe('CANCELLED');
        expect(finalBooking.refund_status).toBe('SUCCEEDED');
        expect(finalBooking.refund_attempt).toBe(1);
        const finalTicket = await db('tickets').where({ id: fixtures.ticketCustId }).first();
        expect(finalTicket.status).toBe('CANCELLED');
        expect(finalTicket.checked_in_at).toBeNull();
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(2);
        expect(
          await db('booking_events').where({
            booking_id: fixtures.bookingCustId,
            event_type: 'TICKET_CHECKED_IN',
          }),
        ).toHaveLength(0);
        expect(
          await db('booking_events').where({
            booking_id: fixtures.bookingCustId,
            event_type: 'BOOKING_CANCELLED',
          }),
        ).toHaveLength(1);
      });

      // Case 2: Live Staff check-in wins first (200 OK) -> canonical refundService.requestCancellation rejects 409 TICKET_ALREADY_CHECKED_IN
      await withFixtures(async ({ app, db, fixtures }) => {
        const ensuredPaymentId = randomUUID();
        await db('bookings')
          .where({ id: fixtures.bookingCustId })
          .update({ payment_id: ensuredPaymentId });
        const custBooking = await db('bookings').where({ id: fixtures.bookingCustId }).first();
        const beforeCutoffClock = new Date(
          Date.parse(custBooking.showtime_start_at) - 3 * 60 * 60 * 1000,
        );
        const baseStore = createPostgresBookingStore(db);
        const controlledStore = {
          ...baseStore,
          withTransaction(cb) {
            return baseStore.withTransaction((tx) =>
              cb({
                ...tx,
                async getClock() {
                  return beforeCutoffClock;
                },
              }),
            );
          },
        };
        const paymentClient = { refundPayment: vi.fn() };
        const refundService = createRefundService({ store: controlledStore, paymentClient });

        const checkInRes = await request(app)
          .post('/api/v1/staff/check-ins')
          .set('Authorization', 'Bearer staff-a')
          .send({ showtimeId: fixtures.showtimeCheckInId, qrToken: fixtures.ticketCustQr });
        expect(checkInRes.status).toBe(200);

        await expect(
          refundService.requestCancellation({
            bookingId: fixtures.bookingCustId,
            userId: fixtures.customer1Id,
          }),
        ).rejects.toMatchObject({ status: 409, code: 'TICKET_ALREADY_CHECKED_IN' });

        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(0);
        const finalBooking = await db('bookings').where({ id: fixtures.bookingCustId }).first();
        expect(finalBooking.status).toBe('CONFIRMED');
        expect(finalBooking.refund_status).toBe('NONE');
        expect(finalBooking.refund_attempt).toBe(0);
        const finalTicket = await db('tickets').where({ id: fixtures.ticketCustId }).first();
        expect(finalTicket.status).toBe('CHECKED_IN');
        expect(
          await db('booking_events').where({
            booking_id: fixtures.bookingCustId,
            event_type: 'TICKET_CHECKED_IN',
          }),
        ).toHaveLength(1);
        expect(
          await db('booking_events').where({
            booking_id: fixtures.bookingCustId,
            event_type: 'BOOKING_CANCELLED',
          }),
        ).toHaveLength(0);
      });
    }, 30000);
  },
);
