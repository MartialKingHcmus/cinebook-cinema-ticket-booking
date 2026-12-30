import { randomUUID } from 'node:crypto';
import { generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { DEMO_USERS } from '../src/db/fixtures/auth-demo.js';
import { seed as seedRoles } from '../src/db/seeds/01_tv1_roles_and_demo_users.js';
import {
  CINEMA_IDS,
  ROOM_IDS,
  seed as seedCatalog,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedAssignments } from '../src/db/seeds/03_tv1_demo_cluster_assignments.js';
import { seed as seedPricingCombo } from '../src/db/seeds/04_tv2_pricing_combo.js';
import { seed as seedMovies } from '../src/db/seeds/05_tv3_movie_genre.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(
    import.meta.glob(
      [
        '../src/db/migrations/2026121400[0-9][0-9]_*.js',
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
const demoPassword = 'DemoPassword#12345';

const describeDb = describe.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI);

describeDb('M06.7 & M08 PostgreSQL 17 Full Protected Runtime Integration', () => {
  let context;
  let schema;
  let app;
  let authKeyPair;
  let adminToken;
  let managerToken;
  let staffToken;
  let customerToken;
  let hnShowtimeId;
  let hcmPublishedShowtimeId;

  async function loginAs(email) {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: demoPassword });
    expect(res.status).toBe(200);
    return res.body.data.accessToken;
  }

  beforeAll(async () => {
    context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'm067_m08_',
      requiredExtension: 'btree_gist',
    });
    schema = await context.createSchema('m067_m08_');
    await schema.db.migrate.latest({
      schemaName: schema.name,
      migrationSource: {
        getMigrations: () => allMigrations,
        getMigrationName: (n) => n,
        getMigration: (n) => migrations.get(n),
      },
    });
    process.env.CORE_SEED_DEMO_PASSWORD = demoPassword;
    await seedRoles(schema.db);
    await seedCatalog(schema.db);
    await seedAssignments(schema.db);
    await seedPricingCombo(schema.db);
    await seedMovies(schema.db);

    authKeyPair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    app = createApp({
      database: schema.db,
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKeyPair.privateKey,
        publicKey: authKeyPair.publicKey,
        keyId: 'm067-k1',
        webOrigin: 'http://localhost:5173',
        bcryptCost: 4,
      },
      featureConfig: {
        seatReservations: {
          holdSecret: 'pg17-seat-hold-secret-at-least-32-chars!!',
          ipHashPepper: 'pg17-ip-hash-pepper-secret-value-!!',
          holdKeyVersion: 1,
        },
        bookingTickets: {
          qrSecrets: { 1: 'pg17-ticket-qr-secret-at-least-32-chars!' },
        },
        adminBookings: {
          refundService: {
            requestCancellation: vi.fn(),
          },
        },
      },
    });

    adminToken = await loginAs(DEMO_USERS.admin.email);
    managerToken = await loginAs(DEMO_USERS.manager.email);
    staffToken = await loginAs(DEMO_USERS.staff.email);
    customerToken = await loginAs(DEMO_USERS.customer.email);

    const createHnRes = await request(app)
      .post('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        movieId: '10000000-0000-4000-8000-000000000001',
        cinemaId: CINEMA_IDS.HOAN_KIEM,
        roomId: ROOM_IDS.HK_3D_01,
        format: '3D',
        startAt: '2027-02-01T17:00:00+07:00',
      });
    expect(createHnRes.status).toBe(201);
    hnShowtimeId = createHnRes.body.data.id;

    const createHcmPublished = await request(app)
      .post('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        movieId: '10000000-0000-4000-8000-000000000001',
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '2D',
        startAt: '2027-02-01T20:00:00+07:00',
      });
    expect(createHcmPublished.status).toBe(201);
    hcmPublishedShowtimeId = createHcmPublished.body.data.id;

    await schema.db('showtimes').where({ id: hcmPublishedShowtimeId }).update({
      status: 'on_sale',
      sellable_seat_count: 1,
    });
    await schema.db('showtime_seats').insert({
      showtime_id: hcmPublishedShowtimeId,
      seat_id: '50000000-0000-4000-8000-000000000001',
      status: 'AVAILABLE',
    });
  }, 60_000);

  afterAll(async () => {
    delete process.env.CORE_SEED_DEMO_PASSWORD;
    await context?.close().catch(() => {});
  });

  it('enforces TV2 admin RBAC on mounted admin routes against PostgreSQL 17', async () => {
    const unauth = await request(app).get('/api/v1/admin/cinema-clusters');
    expect(unauth.status).toBe(401);

    const customerRes = await request(app)
      .get('/api/v1/admin/cinema-clusters')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(customerRes.status).toBe(403);

    const managerRes = await request(app)
      .get('/api/v1/admin/cinema-clusters')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(managerRes.status).toBe(403);

    const adminRes = await request(app)
      .get('/api/v1/admin/cinema-clusters')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
  });

  it('enforces TV3 showtime RBAC and manager cluster scopeToCinema with 404 out-of-scope', async () => {
    const createHcm = await request(app)
      .post('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        movieId: '10000000-0000-4000-8000-000000000001',
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_2D_02,
        format: '2D',
        startAt: '2027-02-02T14:00:00+07:00',
      });
    expect(createHcm.status).toBe(201);
    const createdId = createHcm.body.data.id;

    const getOwn = await request(app)
      .get(`/api/v1/manager/showtimes/${createdId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(getOwn.status).toBe(200);

    const getCrossCluster = await request(app)
      .get(`/api/v1/manager/showtimes/${hnShowtimeId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(getCrossCluster.status).toBe(404);

    const adminBypass = await request(app)
      .get(`/api/v1/manager/showtimes/${hnShowtimeId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminBypass.status).toBe(200);

    const staffDenied = await request(app)
      .get(`/api/v1/manager/showtimes/${createdId}`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(staffDenied.status).toBe(403);
  });

  it('protects TV4 mounted seat-reservations, booking-tickets, and admin-bookings while keeping deferred endpoints unmounted', async () => {
    const guestSeats = await request(app).get(`/api/v1/showtimes/${hcmPublishedShowtimeId}/seats`);
    expect(guestSeats.status).toBe(200);
    expect(guestSeats.headers['set-cookie']?.some((c) => c.startsWith('cbk_guest_sid='))).toBe(
      true,
    );

    const customerBookings = await request(app)
      .get('/api/v1/users/me/bookings')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(customerBookings.status).toBe(200);

    const unauthBookings = await request(app).get('/api/v1/users/me/bookings');
    expect(unauthBookings.status).toBe(401);

    const managerOps = await request(app)
      .get('/api/v1/manager/bookings')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(managerOps.status).toBe(200);

    const customerOpsDenied = await request(app)
      .get('/api/v1/manager/bookings')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(customerOpsDenied.status).toBe(403);

    const managerCancelDenied = await request(app)
      .post(`/api/v1/admin/bookings/${randomUUID()}/cancel`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'not allowed' });
    expect(managerCancelDenied.status).toBe(403);

    const deferredWebhook = await request(app).post('/internal/payment-events').send({});
    expect(deferredWebhook.status).toBe(404);
  });
});
