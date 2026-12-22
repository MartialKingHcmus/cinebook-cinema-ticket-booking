import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSeatReservationsModule } from '../src/modules/seat-reservations/index.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const HOLD_SECRET = 'pg-test-hold-secret-at-least-16-chars';
const IP_PEPPER = 'pg-test-ip-pepper-at-least-16-chars';

const allDiscoveredMigrations = new Map(
  Object.entries(
    import.meta.glob('../src/db/migrations/2026121400[0-9][0-9]_*.js', { eager: true }),
  )
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...allDiscoveredMigrations.keys()];

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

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

async function seedShowtimeFixtures(db, { showtimeStatus = 'on_sale' } = {}) {
  const user1Id = randomUUID();
  const user2Id = randomUUID();
  const clusterId = randomUUID();
  const cinemaId = randomUUID();
  const roomId = randomUUID();
  const movieId = randomUUID();
  const vipTypeId = randomUUID();
  const coupleTypeId = randomUUID();
  const seatA1Id = randomUUID();
  const seatA2Id = randomUUID();
  const seatA3Id = randomUUID();
  const seatCouple1Id = randomUUID();
  const seatCouple2Id = randomUUID();
  const seatInactiveId = randomUUID();
  const coupleGroupId = randomUUID();
  const showtimeId = randomUUID();

  await db('users').insert([
    {
      id: user1Id,
      email: `tv4-sr-1-${user1Id}@example.test`,
      full_name: 'Customer One',
      password_hash: 'fixture-hash',
    },
    {
      id: user2Id,
      email: `tv4-sr-2-${user2Id}@example.test`,
      full_name: 'Customer Two',
      password_hash: 'fixture-hash',
    },
  ]);

  await db('cinema_clusters').insert({
    id: clusterId,
    code: `CL-${clusterId.slice(0, 8)}`,
    name: 'Cinebook Test Cluster',
  });
  await db('cinemas').insert({
    id: cinemaId,
    cluster_id: clusterId,
    name: 'Cinebook Nguyễn Trãi',
    address: '123 Nguyễn Trãi',
  });
  await db('rooms').insert({
    id: roomId,
    cinema_id: cinemaId,
    name: 'Phòng 01 IMAX',
    screen_type: 'IMAX',
    supported_formats: ['2D', 'IMAX'],
    total_rows: 2,
    total_cols: 4,
  });
  await db('seat_types').insert([
    { id: vipTypeId, code: 'VIP', name: 'VIP' },
    { id: coupleTypeId, code: 'COUPLE', name: 'Couple' },
  ]);
  await db('seats').insert([
    {
      id: seatA1Id,
      room_id: roomId,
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
      room_id: roomId,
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
      id: seatA3Id,
      room_id: roomId,
      seat_type_id: vipTypeId,
      row_label: 'A',
      seat_number: 3,
      seat_code: 'A03',
      display_order: 3,
      position_x: 2,
      position_y: 0,
      status: 'ACTIVE',
    },
    {
      id: seatInactiveId,
      room_id: roomId,
      seat_type_id: vipTypeId,
      row_label: 'A',
      seat_number: 4,
      seat_code: 'A04',
      display_order: 4,
      position_x: 3,
      position_y: 0,
      status: 'INACTIVE',
    },
    {
      id: seatCouple1Id,
      room_id: roomId,
      seat_type_id: coupleTypeId,
      row_label: 'B',
      seat_number: 1,
      seat_code: 'B01',
      display_order: 5,
      position_x: 0,
      position_y: 1,
      seat_group_id: coupleGroupId,
      status: 'ACTIVE',
    },
    {
      id: seatCouple2Id,
      room_id: roomId,
      seat_type_id: coupleTypeId,
      row_label: 'B',
      seat_number: 2,
      seat_code: 'B02',
      display_order: 6,
      position_x: 1,
      position_y: 1,
      seat_group_id: coupleGroupId,
      status: 'ACTIVE',
    },
  ]);
  await db('movies').insert({
    id: movieId,
    title: 'Chuyến tàu cuối cùng',
    slug: `chuyen-tau-${movieId.slice(0, 8)}`,
    duration_minutes: 120,
    status: 'now_showing',
  });

  const startAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const endAt = new Date(startAt.getTime() + 120 * 60 * 1000);
  const occupiedUntilAt = new Date(endAt.getTime() + 15 * 60 * 1000);

  await db('showtimes').insert({
    id: showtimeId,
    movie_id: movieId,
    cinema_id: cinemaId,
    room_id: roomId,
    format: 'IMAX',
    start_at: startAt.toISOString(),
    end_at: endAt.toISOString(),
    buffer_minutes: 15,
    occupied_until_at: occupiedUntilAt.toISOString(),
    sellable_seat_count: showtimeStatus === 'draft' ? null : 5,
    status: showtimeStatus,
    created_by: user1Id,
  });

  return {
    user1Id,
    user2Id,
    cinemaId,
    roomId,
    movieId,
    showtimeId,
    seatA1Id,
    seatA2Id,
    seatA3Id,
    seatInactiveId,
    seatCouple1Id,
    seatCouple2Id,
    coupleGroupId,
  };
}

function createTestApp(db, { guestMaxActiveHolds = 3 } = {}) {
  const pricingProvider = {
    async quoteShowtimeSeats() {
      return [
        { seatType: 'VIP', priceVnd: 115000 },
        { seatType: 'COUPLE', groupPriceVnd: 220001 },
      ];
    },
  };

  const optionalAuthenticate = (req, _res, next) => {
    const mockUserId = req.get('X-Test-User-Id');
    if (mockUserId) {
      req.user = { id: mockUserId };
    }
    next();
  };

  const mod = createSeatReservationsModule({
    database: db,
    pricingProvider,
    optionalAuthenticate,
    holdSecret: HOLD_SECRET,
    ipHashPepper: IP_PEPPER,
    holdKeyVersion: 1,
    guestMaxActiveHolds,
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.id = randomUUID();
    next();
  });
  app.use('/api/v1', mod.router);
  app.use((error, _req, res, _next) => {
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: error.message } });
  });

  return { app, ...mod };
}

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV4 Seat Reservations PostgreSQL 17 integration',
  () => {
    let context;

    async function withFreshShowtime(run, options = {}) {
      const schema = await context.createSchema();
      try {
        await schema.db.migrate.latest(migrationOptions(schema.name));
        const fixtures = await seedShowtimeFixtures(schema.db, options);
        const testEnv = createTestApp(schema.db, options);
        if (options.initializeSeats !== false) {
          await schema.db.transaction((trx) =>
            testEnv.service.initializeShowtimeSeats(trx, {
              showtimeId: fixtures.showtimeId,
              roomId: fixtures.roomId,
            }),
          );
        }
        await run({ db: schema.db, fixtures, ...testEnv });
      } finally {
        await schema.close();
      }
    }

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv4_hold_',
        requiredExtension: 'btree_gist',
      });
    }, 60000);

    afterAll(async () => {
      await context?.close();
    }, 30000);

    it('initializes showtime_seats idempotently for both legacy and PR #22 adapter signatures', async () => {
      await withFreshShowtime(
        async ({ db, fixtures, service }) => {
          const first = await db.transaction((trx) =>
            service.initializeShowtimeSeats(trx, {
              showtime: { id: fixtures.showtimeId, room_id: fixtures.roomId },
            }),
          );
          expect(first).toEqual({ totalSeats: 6, sellableSeatCount: 5 });

          const replay = await db.transaction((trx) =>
            service.initializeShowtimeSeats(trx, {
              showtimeId: fixtures.showtimeId,
              roomId: fixtures.roomId,
            }),
          );
          expect(replay).toEqual({ totalSeats: 6, sellableSeatCount: 5 });

          const rows = await db('showtime_seats').where({ showtime_id: fixtures.showtimeId });
          expect(rows).toHaveLength(6);
          expect(rows.filter((r) => r.status === 'AVAILABLE')).toHaveLength(5);
          expect(rows.filter((r) => r.status === 'BLOCKED')).toHaveLength(1);
        },
        { initializeSeats: false },
      );
    });

    it('serves seat map with movie title, couple odd-VND split, ETag 304, and draft 404', async () => {
      await withFreshShowtime(async ({ app, db, fixtures }) => {
        const res1 = await request(app).get(`/api/v1/showtimes/${fixtures.showtimeId}/seats`);
        expect(res1.status).toBe(200);
        expect(res1.body.data.showtime.movieTitle).toBe('Chuyến tàu cuối cùng');
        expect(res1.body.data.showtime.cinemaName).toBe('Cinebook Nguyễn Trãi');
        expect(res1.body.data.showtime.roomName).toBe('Phòng 01 IMAX');
        expect(res1.headers.etag).toBeTruthy();

        const b1 = res1.body.data.seatMap.seats.find((s) => s.seatCode === 'B01');
        const b2 = res1.body.data.seatMap.seats.find((s) => s.seatCode === 'B02');
        expect(b1.priceVnd).toBe(110001);
        expect(b2.priceVnd).toBe(110000);
        expect(b1.groupPriceVnd).toBe(220001);

        const res304 = await request(app)
          .get(`/api/v1/showtimes/${fixtures.showtimeId}/seats`)
          .set('If-None-Match', res1.headers.etag);
        expect(res304.status).toBe(304);

        await db('showtimes').where({ id: fixtures.showtimeId }).update({
          status: 'draft',
          sellable_seat_count: null,
        });
        const resDraft = await request(app).get(`/api/v1/showtimes/${fixtures.showtimeId}/seats`);
        expect(resDraft.status).toBe(404);
      });
    });

    it('runs customer hold create, replay, conflict, couple check, replace, release, and converted guard', async () => {
      await withFreshShowtime(async ({ app, db, fixtures }) => {
        // Half couple pair rejected with 422.
        const halfCouple = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', randomUUID())
          .send({ seatIds: [fixtures.seatCouple1Id] });
        expect(halfCouple.status).toBe(422);
        expect(halfCouple.body.error.code).toBe('INVALID_COUPLE_GROUP');

        // Inactive seat rejected with 409.
        const inactiveSeat = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', randomUUID())
          .send({ seatIds: [fixtures.seatInactiveId] });
        expect(inactiveSeat.status).toBe(409);
        expect(inactiveSeat.body.error.code).toBe('SEAT_CONFLICT');

        // Create valid hold.
        const key1 = randomUUID();
        const created = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', key1)
          .send({ seatIds: [fixtures.seatA1Id, fixtures.seatA2Id] });
        expect(created.status).toBe(201);
        expect(created.body.data.holdToken).toBeNull();
        const hold1Id = created.body.data.holdId;

        const holdBeforeReplay = await db('seat_holds').where({ id: hold1Id }).first();
        expect(
          new Date(holdBeforeReplay.expires_at).getTime() -
            new Date(holdBeforeReplay.created_at).getTime(),
        ).toBe(7 * 60 * 1000);

        await new Promise((resolve) => setTimeout(resolve, 120));

        // Idempotent replay with same key returns 200, same holdId, and does NOT extend 7-min TTL.
        const replayed = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', key1)
          .send({ seatIds: [fixtures.seatA2Id, fixtures.seatA1Id] });
        expect(replayed.status).toBe(200);
        expect(replayed.body.data.holdId).toBe(hold1Id);
        expect(replayed.body.data.expiresAt).toBe(created.body.data.expiresAt);

        const holdAfterReplay = await db('seat_holds').where({ id: hold1Id }).first();
        expect(new Date(holdAfterReplay.expires_at).toISOString()).toBe(
          new Date(holdBeforeReplay.expires_at).toISOString(),
        );
        const seatAfterReplay = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeId, seat_id: fixtures.seatA1Id })
          .first();
        expect(new Date(seatAfterReplay.hold_expires_at).toISOString()).toBe(
          new Date(holdBeforeReplay.expires_at).toISOString(),
        );

        // Same key with different payload returns 409 IDEMPOTENCY_CONFLICT.
        const mismatch = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', key1)
          .send({ seatIds: [fixtures.seatA3Id] });
        expect(mismatch.status).toBe(409);
        expect(mismatch.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

        // Customer replaces own active hold atomically (keeps A02, releases A01, adds B01+B02).
        const replaced = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', randomUUID())
          .send({ seatIds: [fixtures.seatA2Id, fixtures.seatCouple1Id, fixtures.seatCouple2Id] });
        expect(replaced.status).toBe(201);
        const hold2Id = replaced.body.data.holdId;
        expect(hold2Id).not.toBe(hold1Id);

        const oldHoldRow = await db('seat_holds').where({ id: hold1Id }).first();
        expect(oldHoldRow.status).toBe('RELEASED');

        const seatA1Row = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeId, seat_id: fixtures.seatA1Id })
          .first();
        expect(seatA1Row).toMatchObject({
          status: 'AVAILABLE',
          current_hold_id: null,
          hold_expires_at: null,
        });

        // Release active hold -> 204, repeat -> 204 idempotent.
        const released = await request(app)
          .delete(`/api/v1/seat-holds/${hold2Id}`)
          .set('X-Test-User-Id', fixtures.user1Id);
        expect(released.status).toBe(204);

        const releasedAgain = await request(app)
          .delete(`/api/v1/seat-holds/${hold2Id}`)
          .set('X-Test-User-Id', fixtures.user1Id);
        expect(releasedAgain.status).toBe(204);

        // Converted hold cannot be deleted -> 409 HOLD_ALREADY_CONVERTED.
        const hold3 = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', randomUUID())
          .send({ seatIds: [fixtures.seatA3Id] });
        await db('seat_holds')
          .where({ id: hold3.body.data.holdId })
          .update({ status: 'CONVERTED' });

        const delConverted = await request(app)
          .delete(`/api/v1/seat-holds/${hold3.body.data.holdId}`)
          .set('X-Test-User-Id', fixtures.user1Id);
        expect(delConverted.status).toBe(409);
        expect(delConverted.body.error.code).toBe('HOLD_ALREADY_CONVERTED');
      });
    });

    it('enforces guest token checks, IP quota advisory lock, and expired hold reclaim', async () => {
      await withFreshShowtime(
        async ({ app, db, fixtures }) => {
          const guestHold1 = await request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Forwarded-For', '203.0.113.10')
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA1Id] });
          expect(guestHold1.status).toBe(201);
          expect(guestHold1.body.data.holdToken).toMatch(/^hld_v1\./);

          // Wrong token rejected with 404 (anti-IDOR).
          const badDel = await request(app)
            .delete(`/api/v1/seat-holds/${guestHold1.body.data.holdId}`)
            .set('X-Hold-Token', 'hld_v1.invalidtokenvalue123456');
          expect(badDel.status).toBe(404);

          // Spoofed X-Forwarded-For must NOT bypass guestMaxActiveHolds = 1 when trust proxy is off.
          const overQuota = await request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Forwarded-For', '198.51.100.99')
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA2Id] });
          expect(overQuota.status).toBe(429);
          expect(overQuota.body.error.code).toBe('GUEST_HOLD_LIMIT_REACHED');

          // Replacing own hold succeeds without tripping quota.
          const replaceKey = randomUUID();
          const replaced = await request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Forwarded-For', '203.0.113.10')
            .set('Idempotency-Key', replaceKey)
            .send({
              seatIds: [fixtures.seatA2Id],
              replaceHoldId: guestHold1.body.data.holdId,
              replaceHoldToken: guestHold1.body.data.holdToken,
            });
          expect(replaced.status).toBe(201);

          // Replaying replace Idempotency-Key with wrong replaceHoldToken must NOT leak new holdToken.
          const badReplay = await request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('Idempotency-Key', replaceKey)
            .send({
              seatIds: [fixtures.seatA2Id],
              replaceHoldId: guestHold1.body.data.holdId,
              replaceHoldToken: 'hld_v1.invalidreplaytoken000000000000',
            });
          expect(badReplay.status).toBe(404);
          expect(badReplay.body.data).toBeUndefined();

          // Backdate hold & seat expiration by 8 minutes -> seat map projects AVAILABLE & another user reclaims it.
          const expiredCreatedAt = new Date(Date.now() - 10 * 60 * 1000);
          const expiredAt = new Date(expiredCreatedAt.getTime() + 7 * 60 * 1000);
          await db('seat_holds')
            .where({ id: replaced.body.data.holdId })
            .update({ created_at: expiredCreatedAt, expires_at: expiredAt });
          await db('showtime_seats')
            .where({ showtime_id: fixtures.showtimeId, seat_id: fixtures.seatA2Id })
            .update({ hold_expires_at: expiredAt });

          const seatMapAfterExpiry = await request(app).get(
            `/api/v1/showtimes/${fixtures.showtimeId}/seats`,
          );
          const a2 = seatMapAfterExpiry.body.data.seatMap.seats.find((s) => s.seatCode === 'A02');
          expect(a2.status).toBe('AVAILABLE');
          expect(a2.holdExpiresAt).toBeNull();

          const reclaimed = await request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Test-User-Id', fixtures.user1Id)
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA2Id] });
          expect(reclaimed.status).toBe(201);
        },
        { guestMaxActiveHolds: 1 },
      );
    });

    it('allows only one winner when two customers concurrently compete for the same seat', async () => {
      await withFreshShowtime(async ({ app, db, fixtures }) => {
        const [r1, r2] = await Promise.all([
          request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Test-User-Id', fixtures.user1Id)
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA1Id] }),
          request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Test-User-Id', fixtures.user2Id)
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA1Id] }),
        ]);

        const statuses = [r1.status, r2.status].sort((a, b) => a - b);
        expect(statuses).toEqual([201, 409]);

        const loser = r1.status === 409 ? r1 : r2;
        expect(loser.body.error.code).toBe('SEAT_CONFLICT');

        const activeHolds = await db('seat_holds').where({
          showtime_id: fixtures.showtimeId,
          status: 'ACTIVE',
        });
        expect(activeHolds).toHaveLength(1);
      });
    });

    it('deduplicates concurrent identical requests from the same customer and enforces guest IP quota concurrently', async () => {
      await withFreshShowtime(
        async ({ app, db, fixtures }) => {
          const sharedKey = randomUUID();
          const [c1, c2] = await Promise.all([
            request(app)
              .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
              .set('X-Test-User-Id', fixtures.user1Id)
              .set('Idempotency-Key', sharedKey)
              .send({ seatIds: [fixtures.seatA1Id] }),
            request(app)
              .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
              .set('X-Test-User-Id', fixtures.user1Id)
              .set('Idempotency-Key', sharedKey)
              .send({ seatIds: [fixtures.seatA1Id] }),
          ]);
          expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([200, 201]);
          expect(c1.body.data.holdId).toBe(c2.body.data.holdId);

          const [g1, g2] = await Promise.all([
            request(app)
              .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
              .set('X-Forwarded-For', '203.0.113.55')
              .set('Idempotency-Key', randomUUID())
              .send({ seatIds: [fixtures.seatA2Id] }),
            request(app)
              .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
              .set('X-Forwarded-For', '203.0.113.55')
              .set('Idempotency-Key', randomUUID())
              .send({ seatIds: [fixtures.seatA3Id] }),
          ]);
          expect([g1.status, g2.status].sort((a, b) => a - b)).toEqual([201, 429]);

          const guestActive = await db('seat_holds').where({
            actor_type: 'GUEST',
            status: 'ACTIVE',
          });
          expect(guestActive).toHaveLength(1);
        },
        { guestMaxActiveHolds: 1 },
      );
    });

    it('enforces public visibility (404), server-clock sellability (409), and idempotency replay rules across lifecycle transitions', async () => {
      await withFreshShowtime(async ({ app, db, fixtures }) => {
        // 1. Create a valid hold and save its idempotency key while on_sale + now_showing.
        const replayKey = randomUUID();
        const created = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', replayKey)
          .send({ seatIds: [fixtures.seatA1Id] });
        expect(created.status).toBe(201);

        // 2. Hidden movie hides existence on both GET (404) and fresh POST (404) while showtime is still on_sale.
        await db('movies').where({ id: fixtures.movieId }).update({ status: 'hidden' });
        const hiddenGet = await request(app).get(`/api/v1/showtimes/${fixtures.showtimeId}/seats`);
        expect(hiddenGet.status).toBe(404);
        expect(hiddenGet.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        const hiddenPost = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user2Id)
          .set('Idempotency-Key', randomUUID())
          .send({ seatIds: [fixtures.seatA2Id] });
        expect(hiddenPost.status).toBe(404);
        expect(hiddenPost.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        // Replay of previously created valid idempotency key still preserves replay contract.
        const hiddenReplay = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user1Id)
          .set('Idempotency-Key', replayKey)
          .send({ seatIds: [fixtures.seatA1Id] });
        expect(hiddenReplay.status).toBe(200);
        expect(hiddenReplay.body.data.holdId).toBe(created.body.data.holdId);

        // 3. Draft showtime (even with public movie) hides existence on both GET and POST -> 404.
        await db('movies').where({ id: fixtures.movieId }).update({ status: 'coming_soon' });
        await db('showtimes')
          .where({ id: fixtures.showtimeId })
          .update({ status: 'draft', sellable_seat_count: null });
        expect(
          (await request(app).get(`/api/v1/showtimes/${fixtures.showtimeId}/seats`)).status,
        ).toBe(404);
        const draftPost = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user2Id)
          .set('Idempotency-Key', randomUUID())
          .send({ seatIds: [fixtures.seatA2Id] });
        expect(draftPost.status).toBe(404);
        expect(draftPost.body.error.code).toBe('SHOWTIME_NOT_FOUND');

        // 4. Started / completed showtimes return 409 SHOWTIME_NOT_ON_SALE on GET and 409 SHOWTIME_NOT_SELLABLE on POST.
        for (const stStatus of ['started', 'completed']) {
          await db('showtimes')
            .where({ id: fixtures.showtimeId })
            .update({ status: stStatus, sellable_seat_count: 5 });
          const resGet = await request(app).get(`/api/v1/showtimes/${fixtures.showtimeId}/seats`);
          expect(resGet.status).toBe(409);
          expect(resGet.body.error.code).toBe('SHOWTIME_NOT_ON_SALE');

          const resPost = await request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Test-User-Id', fixtures.user2Id)
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA2Id] });
          expect(resPost.status).toBe(409);
          expect(resPost.body.error.code).toBe('SHOWTIME_NOT_SELLABLE');
        }

        // 5. Time boundary: on_sale showtime whose start_at <= server clock -> 409 on both GET and POST.
        const pastStart = new Date(Date.now() - 5000);
        const pastEnd = new Date(pastStart.getTime() + 120 * 60 * 1000);
        const pastOccupied = new Date(pastEnd.getTime() + 15 * 60 * 1000);
        await db('showtimes').where({ id: fixtures.showtimeId }).update({
          status: 'on_sale',
          sellable_seat_count: 5,
          start_at: pastStart.toISOString(),
          end_at: pastEnd.toISOString(),
          occupied_until_at: pastOccupied.toISOString(),
        });
        const boundaryGet = await request(app).get(
          `/api/v1/showtimes/${fixtures.showtimeId}/seats`,
        );
        expect(boundaryGet.status).toBe(409);
        expect(boundaryGet.body.error.code).toBe('SHOWTIME_NOT_ON_SALE');

        const boundaryPost = await request(app)
          .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
          .set('X-Test-User-Id', fixtures.user2Id)
          .set('Idempotency-Key', randomUUID())
          .send({ seatIds: [fixtures.seatA2Id] });
        expect(boundaryPost.status).toBe(409);
        expect(boundaryPost.body.error.code).toBe('SHOWTIME_NOT_SELLABLE');
      });
    });

    it('acquires movies lock before rooms/showtimes and handles concurrent hide & lock-set changes cleanly on PostgreSQL 17', async () => {
      await withFreshShowtime(async ({ app, db, fixtures }) => {
        // Case A: Concurrent movie hide while hold transaction waits on movies FOR SHARE lock.
        let resolveLocked;
        let resolveCommit;
        const lockedPromise = new Promise((r) => {
          resolveLocked = r;
        });
        const commitPromise = new Promise((r) => {
          resolveCommit = r;
        });
        let blockerPid = null;
        let holdResPromise = null;

        const hideTx = db.transaction(async (trx) => {
          const [{ pid }] = (await trx.raw('SELECT pg_backend_pid() AS pid')).rows;
          blockerPid = pid;
          await trx('movies').where({ id: fixtures.movieId }).forUpdate().first();
          resolveLocked();
          await commitPromise;
          await trx('movies').where({ id: fixtures.movieId }).update({ status: 'hidden' });
        });

        try {
          await lockedPromise;
          let waiterObservedOnMovies = false;
          holdResPromise = request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Test-User-Id', fixtures.user1Id)
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA1Id] })
            .then((res) => res);

          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            const { rows } = await db.raw(
              `
                  SELECT pid, query
                  FROM pg_stat_activity
                  WHERE pid <> ?
                    AND ? = ANY(pg_blocking_pids(pid))
                    AND query LIKE '%movies%'
                  LIMIT 1
                `,
              [blockerPid, blockerPid],
            );
            if (rows.length > 0) {
              waiterObservedOnMovies = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 15));
          }
          expect(waiterObservedOnMovies).toBe(true);
        } finally {
          resolveCommit();
        }

        await hideTx;
        const concurrentHideRes = await holdResPromise;
        expect(concurrentHideRes.status).toBe(404);
        expect(concurrentHideRes.body.error.code).toBe('SHOWTIME_NOT_FOUND');
        expect(await db('seat_holds').where({ showtime_id: fixtures.showtimeId })).toHaveLength(0);

        // Case B: Concurrent movie_id swap triggers lockSetChanged -> rollback -> Movie-first retry succeeds.
        const secondMovieId = randomUUID();
        await db('movies').insert({
          id: secondMovieId,
          title: 'Phim mới thay thế',
          slug: `phim-moi-${secondMovieId.slice(0, 8)}`,
          duration_minutes: 120,
          status: 'now_showing',
        });
        await db('movies').where({ id: fixtures.movieId }).update({ status: 'now_showing' });

        let resolveSwapLocked;
        let resolveSwapCommit;
        const swapLockedPromise = new Promise((r) => {
          resolveSwapLocked = r;
        });
        const swapCommitPromise = new Promise((r) => {
          resolveSwapCommit = r;
        });
        let swapBlockerPid = null;
        let swapHoldPromise = null;

        const swapTx = db.transaction(async (trx) => {
          const [{ pid }] = (await trx.raw('SELECT pg_backend_pid() AS pid')).rows;
          swapBlockerPid = pid;
          await trx('movies').where({ id: fixtures.movieId }).forUpdate().first();
          await trx('showtimes').where({ id: fixtures.showtimeId }).forUpdate().first();
          resolveSwapLocked();
          await swapCommitPromise;
          await trx('showtimes')
            .where({ id: fixtures.showtimeId })
            .update({ movie_id: secondMovieId });
        });

        try {
          await swapLockedPromise;
          let blockedOnMovieBeforeShowtime = false;
          swapHoldPromise = request(app)
            .post(`/api/v1/showtimes/${fixtures.showtimeId}/seat-holds`)
            .set('X-Test-User-Id', fixtures.user1Id)
            .set('Idempotency-Key', randomUUID())
            .send({ seatIds: [fixtures.seatA1Id] })
            .then((res) => res);

          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            const { rows } = await db.raw(
              `
                  SELECT pid, query
                  FROM pg_stat_activity
                  WHERE pid <> ?
                    AND ? = ANY(pg_blocking_pids(pid))
                    AND query LIKE '%movies%'
                  LIMIT 1
                `,
              [swapBlockerPid, swapBlockerPid],
            );
            if (rows.length > 0) {
              blockedOnMovieBeforeShowtime = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 15));
          }
          expect(blockedOnMovieBeforeShowtime).toBe(true);
        } finally {
          resolveSwapCommit();
        }

        await swapTx;
        const swapRes = await swapHoldPromise;
        expect(swapRes.status).toBe(201);
      });
    }, 15000);
  },
);
