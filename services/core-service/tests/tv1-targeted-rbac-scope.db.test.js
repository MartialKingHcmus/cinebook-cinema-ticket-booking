import { randomUUID } from 'node:crypto';
import { SignJWT, generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAuthModule } from '../src/modules/auth/index.js';
import { deriveQrToken, hashQrToken } from '../src/modules/booking-tickets/crypto.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(
    import.meta.glob(
      [
        '../src/db/migrations/2026121400[01][0-9]_*.js',
        '../src/db/migrations/*_manual_refund.js',
        '../src/db/migrations/20261227000[12]_*.js',
      ],
      { eager: true },
    ),
  )
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => !name.startsWith('20261214') || Number(name.slice(10, 12)) <= 16)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);
const QR_SECRET_V1 = 'q'.repeat(32);
const HOLD_SECRET = 'h'.repeat(32);
const WEBHOOK_SECRET = 'w'.repeat(32);
const TEST_PASSWORD = 'QaTargetPass!2026';

describe.skipIf(!databaseConfigured)(
  'TV1 targeted role-specific RBAC & Manager cinema/room options (PG17)',
  () => {
    let context;
    let db;
    let app;
    let authKp;

    const ids = {
      clusters: { hcm: randomUUID(), hn: randomUUID(), dn: randomUUID() },
      cinemas: {
        hcmWithShowtime: randomUUID(),
        hcmNoShowtime: randomUUID(),
        hn: randomUUID(),
        dn: randomUUID(),
      },
      rooms: { hcm: randomUUID(), hcmEmpty: randomUUID(), hn: randomUUID(), dn: randomUUID() },
      seatTypeNormal: randomUUID(),
      seats: { hcm: randomUUID(), hn: randomUUID(), dn: randomUUID() },
      movie: randomUUID(),
      showtimes: { hcm: randomUUID(), hn: randomUUID(), dn: randomUUID() },
      users: {
        admin: randomUUID(),
        dualMgrHcmStaffHn: randomUUID(),
        staffOnlyOrphanMgrHcm: randomUUID(),
        mgrOnlyOrphanStaffHn: randomUUID(),
        customer: randomUUID(),
      },
      tickets: { hcm: randomUUID(), hn: randomUUID(), dn: randomUUID() },
    };

    const qrTokens = {};
    const tokens = {};
    let hcmShowtimeStartDate = null;
    let hcmConfirmedAtDate = null;

    async function seedUserWithSession(userId, email, roleCodes, clusterAssignments = []) {
      const roleRows = await db('roles').whereIn('code', roleCodes).select('id', 'code');
      await db('users').insert({
        id: userId,
        email,
        full_name: email.split('@')[0],
        password_hash: 'unused-bcrypt-placeholder',
        status: 'ACTIVE',
        email_verified_at: new Date(),
      });
      for (const r of roleRows) {
        await db('user_roles').insert({ user_id: userId, role_id: r.id });
      }
      for (const assign of clusterAssignments) {
        await db('user_cluster_assignments').insert({
          id: randomUUID(),
          user_id: userId,
          cluster_id: assign.clusterId,
          assignment_role: assign.role,
          active: true,
        });
      }
      const familyId = randomUUID();
      await db('refresh_token_families').insert({
        id: familyId,
        user_id: userId,
      });
      const signed = await new SignJWT({ roles: roleCodes, sid: familyId })
        .setProtectedHeader({ alg: 'EdDSA', kid: 'auth-k1' })
        .setIssuer('cinebook-core')
        .setAudience('cinebook-web')
        .setSubject(userId)
        .setJti(randomUUID())
        .setIssuedAt()
        .setNotBefore(Math.floor(Date.now() / 1000) - 5)
        .setExpirationTime('15m')
        .sign(authKp.privateKey);
      return signed;
    }

    async function seedShowtimeBookingTicket({
      clusterKey,
      cinemaId,
      roomId,
      seatId,
      showtimeId,
      ticketId,
      bookingCode,
      ticketCode,
    }) {
      const now = Date.now();
      const startAt = new Date(now + 10 * 60_000);
      const endAt = new Date(now + 130 * 60_000);
      const occupiedUntilAt = new Date(now + 145 * 60_000);
      await db('showtimes').insert({
        id: showtimeId,
        movie_id: ids.movie,
        cinema_id: cinemaId,
        room_id: roomId,
        format: '2D',
        start_at: startAt.toISOString(),
        end_at: endAt.toISOString(),
        buffer_minutes: 15,
        occupied_until_at: occupiedUntilAt.toISOString(),
        sellable_seat_count: 1,
        status: 'on_sale',
        created_by: ids.users.admin,
      });
      await db('showtime_seats').insert({
        showtime_id: showtimeId,
        seat_id: seatId,
        status: 'AVAILABLE',
      });
      const holdId = randomUUID();
      await db('seat_holds').insert({
        id: holdId,
        showtime_id: showtimeId,
        actor_type: 'CUSTOMER',
        user_id: ids.users.customer,
        status: 'CONVERTED',
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + 7 * 60_000).toISOString(),
      });
      const bookingId = randomUUID();
      const confirmedAtDate = new Date(now - 60_000);
      if (clusterKey === 'hcm') {
        hcmShowtimeStartDate = startAt;
        hcmConfirmedAtDate = confirmedAtDate;
      }
      await db('bookings').insert({
        id: bookingId,
        booking_code: bookingCode,
        hold_id: holdId,
        user_id: ids.users.customer,
        showtime_id: showtimeId,
        showtime_start_at: startAt.toISOString(),
        showtime_end_at: endAt.toISOString(),
        status: 'CONFIRMED',
        refund_status: 'NONE',
        notification_status: 'SENT',
        subtotal_vnd: 90000,
        total_vnd: 90000,
        expires_at: new Date(now + 15 * 60_000).toISOString(),
        confirmed_at: confirmedAtDate.toISOString(),
      });
      await db('showtime_seats')
        .where({ showtime_id: showtimeId, seat_id: seatId })
        .update({ status: 'BOOKED', current_booking_id: bookingId });
      const bookingSeatId = randomUUID();
      await db('booking_seats').insert({
        id: bookingSeatId,
        booking_id: bookingId,
        showtime_id: showtimeId,
        seat_id: seatId,
        seat_code_snapshot: 'A01',
        seat_type_snapshot: 'NORMAL',
        price_vnd: 90000,
        pricing_rule_id: randomUUID(),
      });
      const qrToken = deriveQrToken(ticketId, 1, QR_SECRET_V1);
      await db('tickets').insert({
        id: ticketId,
        booking_id: bookingId,
        booking_seat_id: bookingSeatId,
        showtime_id: showtimeId,
        ticket_code: ticketCode,
        qr_token_hash: hashQrToken(qrToken),
        qr_key_version: 1,
        status: 'VALID',
      });
      qrTokens[clusterKey] = qrToken;
    }

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv1_rbac_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());

      await db.migrate.latest({
        schemaName: context.schemaName,
        migrationSource: {
          getMigrations: () => allMigrations,
          getMigrationName: (name) => name,
          getMigration: (name) => migrations.get(name),
        },
      });

      authKp = await generateKeyPair('EdDSA', { extractable: true });
      const authModule = createAuthModule({
        database: db,
        privateKey: authKp.privateKey,
        publicKey: authKp.publicKey,
        keyId: 'auth-k1',
        issuer: 'cinebook-core',
        audience: 'cinebook-web',
        webOrigin: 'http://localhost:5173',
        bcryptCost: 4,
        rateLimitMiddleware: false,
      });

      app = createApp({
        database: db,
        settings: { webOrigin: 'http://localhost:5173' },
        authModule,
        featureConfig: {
          enableTv2Admin: true,
          enableTv2Manager: true,
          enableTv3Protected: true,
          seatReservations: {
            holdSecret: HOLD_SECRET,
          },
          bookingTickets: {
            qrSecrets: { 1: QR_SECRET_V1 },
            rateLimitMiddleware: false,
            checkInLeadMinutes: 60,
          },
          bookings: {
            holdSecret: HOLD_SECRET,
            webhookSecret: WEBHOOK_SECRET,
            qrSecrets: { 1: QR_SECRET_V1 },
            paymentClient: { createPayment: async () => null },
            notificationClient: { sendBookingTicketsEmail: async () => ({ status: 'QUEUED' }) },
            notifyPolicy: 'gov-d09',
            rateLimitMiddleware: false,
          },
          adminBookings: {
            paymentClient: { createRefund: async () => null },
          },
          reportsPaymentFactsClient: {
            getPaymentFactsBatch: async ({ bookingReferences }) =>
              bookingReferences.map((bookingReference) => ({
                bookingReference,
                facts:
                  bookingReference === 'CBKHCM0001'
                    ? [
                        {
                          kind: 'CAPTURE',
                          factId: randomUUID(),
                          occurredAt: (hcmConfirmedAtDate ?? new Date()).toISOString(),
                          amountVnd: 90000,
                        },
                      ]
                    : [],
              })),
          },
        },
      });

      await db('roles').insert([
        { id: randomUUID(), code: 'admin', name: 'Admin' },
        { id: randomUUID(), code: 'manager', name: 'Manager' },
        { id: randomUUID(), code: 'staff', name: 'Staff' },
        { id: randomUUID(), code: 'customer', name: 'Customer' },
      ]);

      await db('seat_types').insert({ id: ids.seatTypeNormal, code: 'NORMAL', name: 'Normal' });

      await db('cinema_clusters').insert([
        { id: ids.clusters.hcm, code: 'HCM_T1', name: 'HCM Cluster', status: 'ACTIVE' },
        { id: ids.clusters.hn, code: 'HN_T1', name: 'HN Cluster', status: 'ACTIVE' },
        { id: ids.clusters.dn, code: 'DN_T1', name: 'DN Cluster', status: 'ACTIVE' },
      ]);

      await db('cinemas').insert([
        {
          id: ids.cinemas.hcmWithShowtime,
          cluster_id: ids.clusters.hcm,
          name: 'HCM Main Cinema',
          address: '1 Le Loi',
          status: 'ACTIVE',
        },
        {
          id: ids.cinemas.hcmNoShowtime,
          cluster_id: ids.clusters.hcm,
          name: 'HCM Brand New Cinema (No Showtimes)',
          address: '2 Nguyen Hue',
          status: 'ACTIVE',
        },
        {
          id: ids.cinemas.hn,
          cluster_id: ids.clusters.hn,
          name: 'HN Cinema',
          address: '3 Trang Tien',
          status: 'ACTIVE',
        },
        {
          id: ids.cinemas.dn,
          cluster_id: ids.clusters.dn,
          name: 'DN Cinema',
          address: '4 Bach Dang',
          status: 'ACTIVE',
        },
      ]);

      await db('rooms').insert([
        {
          id: ids.rooms.hcm,
          cinema_id: ids.cinemas.hcmWithShowtime,
          name: 'HCM Room 1',
          screen_type: '2D',
          supported_formats: ['2D'],
          total_rows: 1,
          total_cols: 1,
          layout_version: 1,
          status: 'ACTIVE',
        },
        {
          id: ids.rooms.hcmEmpty,
          cinema_id: ids.cinemas.hcmNoShowtime,
          name: 'HCM Empty Cinema Room 1',
          screen_type: '2D',
          supported_formats: ['2D'],
          total_rows: 1,
          total_cols: 1,
          layout_version: 1,
          status: 'ACTIVE',
        },
        {
          id: ids.rooms.hn,
          cinema_id: ids.cinemas.hn,
          name: 'HN Room 1',
          screen_type: '2D',
          supported_formats: ['2D'],
          total_rows: 1,
          total_cols: 1,
          layout_version: 1,
          status: 'ACTIVE',
        },
        {
          id: ids.rooms.dn,
          cinema_id: ids.cinemas.dn,
          name: 'DN Room 1',
          screen_type: '2D',
          supported_formats: ['2D'],
          total_rows: 1,
          total_cols: 1,
          layout_version: 1,
          status: 'ACTIVE',
        },
      ]);

      await db('seats').insert([
        {
          id: ids.seats.hcm,
          room_id: ids.rooms.hcm,
          seat_type_id: ids.seatTypeNormal,
          row_label: 'A',
          seat_number: 1,
          seat_code: 'A01',
          display_order: 1,
          position_x: 0,
          position_y: 0,
          status: 'ACTIVE',
        },
        {
          id: ids.seats.hn,
          room_id: ids.rooms.hn,
          seat_type_id: ids.seatTypeNormal,
          row_label: 'A',
          seat_number: 1,
          seat_code: 'A01',
          display_order: 1,
          position_x: 0,
          position_y: 0,
          status: 'ACTIVE',
        },
        {
          id: ids.seats.dn,
          room_id: ids.rooms.dn,
          seat_type_id: ids.seatTypeNormal,
          row_label: 'A',
          seat_number: 1,
          seat_code: 'A01',
          display_order: 1,
          position_x: 0,
          position_y: 0,
          status: 'ACTIVE',
        },
      ]);

      await db('movies').insert({
        id: ids.movie,
        slug: 'tv1-rbac-test-movie',
        title: 'RBAC Test Movie',
        duration_minutes: 120,
        status: 'now_showing',
        release_date: '2026-12-01',
      });

      tokens.admin = await seedUserWithSession(ids.users.admin, 'admin@tv1.test', ['admin']);
      tokens.customer = await seedUserWithSession(ids.users.customer, 'cust@tv1.test', [
        'customer',
      ]);
      tokens.dual = await seedUserWithSession(
        ids.users.dualMgrHcmStaffHn,
        'dual@tv1.test',
        ['manager', 'staff'],
        [
          { clusterId: ids.clusters.hcm, role: 'manager' },
          { clusterId: ids.clusters.hn, role: 'staff' },
        ],
      );
      tokens.staffOnlyOrphanMgr = await seedUserWithSession(
        ids.users.staffOnlyOrphanMgrHcm,
        'staff-orphan@tv1.test',
        ['staff'],
        [{ clusterId: ids.clusters.hcm, role: 'manager' }],
      );
      tokens.mgrOnlyOrphanStaff = await seedUserWithSession(
        ids.users.mgrOnlyOrphanStaffHn,
        'mgr-orphan@tv1.test',
        ['manager'],
        [{ clusterId: ids.clusters.hn, role: 'staff' }],
      );

      await seedShowtimeBookingTicket({
        clusterKey: 'hcm',
        cinemaId: ids.cinemas.hcmWithShowtime,
        roomId: ids.rooms.hcm,
        seatId: ids.seats.hcm,
        showtimeId: ids.showtimes.hcm,
        ticketId: ids.tickets.hcm,
        bookingCode: 'CBKHCM0001',
        ticketCode: 'TCKHCM0001',
      });
      await seedShowtimeBookingTicket({
        clusterKey: 'hn',
        cinemaId: ids.cinemas.hn,
        roomId: ids.rooms.hn,
        seatId: ids.seats.hn,
        showtimeId: ids.showtimes.hn,
        ticketId: ids.tickets.hn,
        bookingCode: 'CBKHN00001',
        ticketCode: 'TCKHN00001',
      });
      await seedShowtimeBookingTicket({
        clusterKey: 'dn',
        cinemaId: ids.cinemas.dn,
        roomId: ids.rooms.dn,
        seatId: ids.seats.dn,
        showtimeId: ids.showtimes.dn,
        ticketId: ids.tickets.dn,
        bookingCode: 'CBKDN00001',
        ticketCode: 'TCKDN00001',
      });
    }, 60_000);

    afterAll(async () => {
      await context?.close();
    }, 30_000);

    it('serves role-scoped GET /api/v1/manager/cinemas including cinemas with zero showtimes', async () => {
      expect(TEST_PASSWORD.length).toBeGreaterThanOrEqual(12);
      await request(app).get('/api/v1/manager/cinemas').expect(401);
      await request(app)
        .get('/api/v1/manager/cinemas')
        .set('Authorization', `Bearer ${tokens.customer}`)
        .expect(403);
      await request(app)
        .get('/api/v1/manager/cinemas')
        .set('Authorization', `Bearer ${tokens.staffOnlyOrphanMgr}`)
        .expect(403);

      // Reject client-supplied clusterIds / allowedClusterIds
      await request(app)
        .get(`/api/v1/manager/cinemas?clusterIds=${ids.clusters.hn}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(400);
      await request(app)
        .get(`/api/v1/manager/cinemas?allowedClusterIds=${ids.clusters.hn}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(400);

      // Dual-role Manager@HCM + Staff@HN gets ONLY HCM cinemas (including the one without showtimes)
      const mgrRes = await request(app)
        .get('/api/v1/manager/cinemas?page=1&pageSize=20')
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(200);
      expect(mgrRes.headers['cache-control']).toBe('no-store');
      const mgrCinemaIds = mgrRes.body.data.map((c) => c.id).sort();
      expect(mgrCinemaIds).toEqual([ids.cinemas.hcmWithShowtime, ids.cinemas.hcmNoShowtime].sort());
      expect(mgrRes.body.meta).toMatchObject({ page: 1, pageSize: 20, totalItems: 2 });

      // Out-of-scope clusterId filter -> 404
      await request(app)
        .get(`/api/v1/manager/cinemas?clusterId=${ids.clusters.hn}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(404);

      // Admin sees all 4 cinemas
      const adminRes = await request(app)
        .get('/api/v1/manager/cinemas?page=1&pageSize=20')
        .set('Authorization', `Bearer ${tokens.admin}`)
        .expect(200);
      expect(adminRes.headers['cache-control']).toBe('no-store');
      expect(adminRes.body.data).toHaveLength(4);
    });

    it('isolates Manager A + Staff B across all Manager-only endpoints', async () => {
      // Manager rooms options
      const hcmRooms = await request(app)
        .get(`/api/v1/manager/cinemas/${ids.cinemas.hcmNoShowtime}/rooms`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(200);
      expect(hcmRooms.headers['cache-control']).toBe('no-store');
      expect(hcmRooms.body.data.map((r) => r.id)).toEqual([ids.rooms.hcmEmpty]);

      await request(app)
        .get(`/api/v1/manager/cinemas/${ids.cinemas.hn}/rooms`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(404);

      const adminHnRooms = await request(app)
        .get(`/api/v1/manager/cinemas/${ids.cinemas.hn}/rooms`)
        .set('Authorization', `Bearer ${tokens.admin}`)
        .expect(200);
      expect(adminHnRooms.body.data.map((r) => r.id)).toEqual([ids.rooms.hn]);

      // Manager showtimes
      await request(app)
        .get(`/api/v1/manager/showtimes/${ids.showtimes.hcm}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(200);
      await request(app)
        .get(`/api/v1/manager/showtimes/${ids.showtimes.hn}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(404);

      // Manager bookings
      const mgrBookings = await request(app)
        .get('/api/v1/manager/bookings')
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(200);
      expect(mgrBookings.body.data.map((b) => b.bookingCode)).toEqual(['CBKHCM0001']);
      await request(app)
        .get(`/api/v1/manager/bookings?cinemaId=${ids.cinemas.hn}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(404);

      // Manager reports (Asia/Ho_Chi_Minh local date window covering confirmedAt & showtime start)
      const fmtVn = (date) =>
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(date);
      const vnDays = [fmtVn(hcmConfirmedAtDate), fmtVn(hcmShowtimeStartDate)].sort();
      const vnFrom = vnDays[0];
      const vnTo = vnDays[vnDays.length - 1];
      const overviewRes = await request(app)
        .get(`/api/v1/reports/overview?from=${vnFrom}&to=${vnTo}&clusterId=${ids.clusters.hcm}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(200);
      expect(overviewRes.body.data.totals).toMatchObject({ sold: 1, revenueVnd: 90000 });
      await request(app)
        .get(`/api/v1/reports/overview?from=${vnFrom}&to=${vnTo}&clusterId=${ids.clusters.hn}`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(404);
    });

    it('enforces role-specific scope on Staff attendees and check-in endpoints', async () => {
      // Customer gets 403 FORBIDDEN on staff endpoints (wrong role).
      const custAttendees = await request(app)
        .get(`/api/v1/staff/showtimes/${ids.showtimes.hcm}/attendees`)
        .set('Authorization', `Bearer ${tokens.customer}`)
        .expect(403);
      expect(custAttendees.body.error.code).toBe('FORBIDDEN');
      const custCheckIn = await request(app)
        .post('/api/v1/staff/check-ins')
        .set('Authorization', `Bearer ${tokens.customer}`)
        .send({ showtimeId: ids.showtimes.hcm, qrToken: qrTokens.hcm })
        .expect(403);
      expect(custCheckIn.body.error.code).toBe('FORBIDDEN');

      // Admin has global access across clusters.
      await request(app)
        .get(`/api/v1/staff/showtimes/${ids.showtimes.dn}/attendees`)
        .set('Authorization', `Bearer ${tokens.admin}`)
        .expect(200);
      await request(app)
        .post('/api/v1/staff/check-ins/verify')
        .set('Authorization', `Bearer ${tokens.admin}`)
        .send({ showtimeId: ids.showtimes.dn, qrToken: qrTokens.dn })
        .expect(200);

      // Dual-role Manager@HCM + Staff@HN: allowed on HCM and HN, anti-IDOR 404 SHOWTIME_NOT_FOUND on DN
      await request(app)
        .get(`/api/v1/staff/showtimes/${ids.showtimes.hcm}/attendees`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(200);
      await request(app)
        .get(`/api/v1/staff/showtimes/${ids.showtimes.hn}/attendees`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(200);
      const dualOut = await request(app)
        .get(`/api/v1/staff/showtimes/${ids.showtimes.dn}/attendees`)
        .set('Authorization', `Bearer ${tokens.dual}`)
        .expect(404);
      expect(dualOut.body.error.code).toBe('SHOWTIME_NOT_FOUND');

      // Staff-only with orphaned assignment_role='manager' on HCM MUST be denied 404 SHOWTIME_NOT_FOUND
      const staffOrphanAtt = await request(app)
        .get(`/api/v1/staff/showtimes/${ids.showtimes.hcm}/attendees`)
        .set('Authorization', `Bearer ${tokens.staffOnlyOrphanMgr}`)
        .expect(404);
      expect(staffOrphanAtt.body.error.code).toBe('SHOWTIME_NOT_FOUND');
      const staffOrphanCheckIn = await request(app)
        .post('/api/v1/staff/check-ins')
        .set('Authorization', `Bearer ${tokens.staffOnlyOrphanMgr}`)
        .send({ showtimeId: ids.showtimes.hcm, qrToken: qrTokens.hcm })
        .expect(404);
      expect(staffOrphanCheckIn.body.error.code).toBe('SHOWTIME_NOT_FOUND');

      // Manager-only with orphaned assignment_role='staff' on HN MUST be denied 404 SHOWTIME_NOT_FOUND
      const mgrOrphanAtt = await request(app)
        .get(`/api/v1/staff/showtimes/${ids.showtimes.hn}/attendees`)
        .set('Authorization', `Bearer ${tokens.mgrOnlyOrphanStaff}`)
        .expect(404);
      expect(mgrOrphanAtt.body.error.code).toBe('SHOWTIME_NOT_FOUND');
      const mgrOrphanCheckIn = await request(app)
        .post('/api/v1/staff/check-ins')
        .set('Authorization', `Bearer ${tokens.mgrOnlyOrphanStaff}`)
        .send({ showtimeId: ids.showtimes.hn, qrToken: qrTokens.hn })
        .expect(404);
      expect(mgrOrphanCheckIn.body.error.code).toBe('SHOWTIME_NOT_FOUND');

      // Dual-role check-in on DN denied 404 SHOWTIME_NOT_FOUND; on HN (where staff) and HCM (where manager) allowed 200
      const dualCheckInDn = await request(app)
        .post('/api/v1/staff/check-ins')
        .set('Authorization', `Bearer ${tokens.dual}`)
        .send({ showtimeId: ids.showtimes.dn, qrToken: qrTokens.dn })
        .expect(404);
      expect(dualCheckInDn.body.error.code).toBe('SHOWTIME_NOT_FOUND');
      await request(app)
        .post('/api/v1/staff/check-ins')
        .set('Authorization', `Bearer ${tokens.dual}`)
        .send({ showtimeId: ids.showtimes.hn, qrToken: qrTokens.hn })
        .expect(200);
      await request(app)
        .post('/api/v1/staff/check-ins')
        .set('Authorization', `Bearer ${tokens.dual}`)
        .send({ showtimeId: ids.showtimes.hcm, qrToken: qrTokens.hcm })
        .expect(200);
    });
  },
);
