import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp as createCoreApp } from '../src/app.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  createSeatReservationsModule,
  createSeatReservationsRouter,
  createSeatReservationsService,
  createTv2PricingProvider,
  issueGuestSessionCookie,
} from '../src/modules/seat-reservations/index.js';

const HOLD_SECRET = 'test-hold-secret-at-least-16-chars';
const IP_PEPPER = 'test-ip-pepper-at-least-16-chars';

const SHOWTIME_ID = '01937650-1111-7000-8000-000000000001';
const ROOM_ID = '01937640-3333-7000-8000-000000000003';
const CINEMA_ID = '01937640-2222-7000-8000-000000000002';

const SEAT_F05 = '01937640-4444-7000-8000-000000000101';
const SEAT_F06 = '01937640-4444-7000-8000-000000000102';
const SEAT_J01 = '01937640-4444-7000-8000-000000000201';
const SEAT_J02 = '01937640-4444-7000-8000-000000000202';
const SEAT_BAD = '01937640-4444-7000-8000-000000000301';
const GROUP_COUPLE = '01937640-5555-7000-8000-000000000099';

const USER_1 = '01937610-0001-7000-8000-000000000001';
const USER_2 = '01937610-0001-7000-8000-000000000002';

function createInMemoryStore(initialNow = '2026-12-14T10:00:00.000Z') {
  let currentNowMs = Date.parse(initialNow);
  let lockChain = Promise.resolve();

  const state = {
    showtimes: new Map([
      [
        SHOWTIME_ID,
        {
          id: SHOWTIME_ID,
          cinemaId: CINEMA_ID,
          cinemaName: 'Cinebook Nguyen Du',
          roomId: ROOM_ID,
          roomName: 'Phong 02',
          movieTitle: 'Dune: Part Two',
          movieStatus: 'now_showing',
          format: '2D',
          startAt: '2026-12-14T13:00:00.000Z',
          endAt: '2026-12-14T15:25:00.000Z',
          status: 'on_sale',
        },
      ],
    ]),
    roomSeats: [
      {
        seatId: SEAT_F05,
        seatCode: 'F05',
        rowLabel: 'F',
        seatNumber: 5,
        displayOrder: 1,
        positionX: 5,
        positionY: 6,
        seatType: 'VIP',
        seatGroupId: null,
        physicalStatus: 'ACTIVE',
      },
      {
        seatId: SEAT_F06,
        seatCode: 'F06',
        rowLabel: 'F',
        seatNumber: 6,
        displayOrder: 2,
        positionX: 6,
        positionY: 6,
        seatType: 'VIP',
        seatGroupId: null,
        physicalStatus: 'ACTIVE',
      },
      {
        seatId: SEAT_J01,
        seatCode: 'J01',
        rowLabel: 'J',
        seatNumber: 1,
        displayOrder: 3,
        positionX: 1,
        positionY: 10,
        seatType: 'COUPLE',
        seatGroupId: GROUP_COUPLE,
        physicalStatus: 'ACTIVE',
      },
      {
        seatId: SEAT_J02,
        seatCode: 'J02',
        rowLabel: 'J',
        seatNumber: 2,
        displayOrder: 4,
        positionX: 2,
        positionY: 10,
        seatType: 'COUPLE',
        seatGroupId: GROUP_COUPLE,
        physicalStatus: 'ACTIVE',
      },
      {
        seatId: SEAT_BAD,
        seatCode: 'A01',
        rowLabel: 'A',
        seatNumber: 1,
        displayOrder: 5,
        positionX: 1,
        positionY: 1,
        seatType: 'NORMAL',
        seatGroupId: null,
        physicalStatus: 'INACTIVE',
      },
    ],
    showtimeSeats: new Map(),
    seatHolds: new Map(),
    idempotency: new Map(),
    events: [],
  };

  function seedShowtimeSeats() {
    for (const seat of state.roomSeats) {
      state.showtimeSeats.set(seat.seatId, {
        id: randomUUID(),
        showtimeId: SHOWTIME_ID,
        ...seat,
        status: seat.physicalStatus === 'ACTIVE' ? 'AVAILABLE' : 'BLOCKED',
        currentHoldId: null,
        holdExpiresAt: null,
        currentBookingId: null,
      });
    }
  }
  seedShowtimeSeats();

  function cloneHold(hold) {
    return hold ? { ...hold, seatIds: [...hold.seatIds] } : null;
  }

  return {
    state,
    advanceClockMs(ms) {
      currentNowMs += ms;
    },
    async initializeShowtimeSeatsForPublish(trxState, { showtimeId, roomId }) {
      const roomMatches = trxState.roomSeatsByRoom.get(roomId) ?? [];
      let totalSeats = 0;
      let sellableSeatCount = 0;
      for (const seat of roomMatches) {
        const key = `${showtimeId}:${seat.seatId}`;
        if (!trxState.published.has(key)) {
          trxState.published.set(key, {
            showtimeId,
            seatId: seat.seatId,
            status: seat.status === 'ACTIVE' ? 'AVAILABLE' : 'BLOCKED',
          });
        }
        totalSeats += 1;
        if (seat.status === 'ACTIVE') sellableSeatCount += 1;
      }
      return { totalSeats, sellableSeatCount };
    },
    async getSeatMapData(showtimeId) {
      const showtime = state.showtimes.get(showtimeId);
      if (!showtime) return null;
      const nowMs = currentNowMs;
      const seats = [...state.showtimeSeats.values()].map((row) => {
        const expired =
          row.status === 'HELD' && row.holdExpiresAt && Date.parse(row.holdExpiresAt) <= nowMs;
        const effectiveStatus = expired ? 'AVAILABLE' : row.status;
        return {
          ...row,
          status: effectiveStatus,
          holdExpiresAt: effectiveStatus === 'HELD' ? row.holdExpiresAt : null,
        };
      });
      return { serverNow: new Date(nowMs).toISOString(), showtime, seats };
    },
    async withTransaction(callback) {
      // Serialize commits to emulate row locking and yield between async steps.
      const next = lockChain.then(async () => {
        const snapshot = {
          showtimeSeats: new Map([...state.showtimeSeats.entries()].map(([k, v]) => [k, { ...v }])),
          seatHolds: new Map([...state.seatHolds.entries()].map(([k, v]) => [k, cloneHold(v)])),
          idempotency: new Map(state.idempotency),
          eventsCount: state.events.length,
        };
        try {
          const tx = {
            async getClock() {
              return new Date(currentNowMs);
            },
            async acquireGuestIpAdvisoryLock() {},
            async findIdempotencyRecord(actorKey, operation, idempotencyKey) {
              return state.idempotency.get(`${actorKey}:${operation}:${idempotencyKey}`) ?? null;
            },
            async readHoldSummaryUnlocked(holdId) {
              return cloneHold(state.seatHolds.get(holdId));
            },
            async findCustomerActiveHoldUnlocked(userId, showtimeId) {
              for (const hold of state.seatHolds.values()) {
                if (
                  hold.actorType === 'CUSTOMER' &&
                  hold.userId === userId &&
                  hold.showtimeId === showtimeId &&
                  hold.status === 'ACTIVE'
                ) {
                  return cloneHold(hold);
                }
              }
              return null;
            },
            async lockShowtimeScopeForHold(showtimeId) {
              return state.showtimes.get(showtimeId) ?? null;
            },
            async lockShowtimeSeats(showtimeId) {
              return [...state.showtimeSeats.values()]
                .filter((s) => s.showtimeId === showtimeId)
                .map((s) => ({ ...s }));
            },
            async lockHoldForUpdate(holdId) {
              return cloneHold(state.seatHolds.get(holdId));
            },
            async countActiveUnexpiredGuestHolds(clientIpHash, now, excludeHoldId = null) {
              let count = 0;
              for (const hold of state.seatHolds.values()) {
                if (
                  hold.actorType === 'GUEST' &&
                  hold.clientIpHash === clientIpHash &&
                  hold.status === 'ACTIVE' &&
                  Date.parse(hold.expiresAt) > now.getTime() &&
                  hold.id !== excludeHoldId
                ) {
                  count += 1;
                }
              }
              return count;
            },
            async releaseHoldAndSeatsCas({ showtimeId, holdId, releaseSeatIds, nextHoldStatus }) {
              const hold = state.seatHolds.get(holdId);
              if (hold && hold.status === 'ACTIVE') {
                hold.status = nextHoldStatus;
              }
              for (const seatId of releaseSeatIds) {
                const row = state.showtimeSeats.get(seatId);
                if (
                  row &&
                  row.showtimeId === showtimeId &&
                  row.status === 'HELD' &&
                  row.currentHoldId === holdId
                ) {
                  row.status = 'AVAILABLE';
                  row.currentHoldId = null;
                  row.holdExpiresAt = null;
                }
              }
            },
            async insertHoldWithSeats({
              showtimeId,
              actorType,
              userId,
              clientIpHash,
              holdKeyVersion,
              seatIds,
              now,
              actorKey,
              idempotencyKey,
              requestHash,
            }) {
              const holdId = randomUUID();
              const expiresAt = new Date(now.getTime() + 7 * 60 * 1000).toISOString();
              const hold = {
                id: holdId,
                showtimeId,
                actorType,
                userId,
                clientIpHash,
                holdKeyVersion,
                status: 'ACTIVE',
                expiresAt,
                seatIds: [...seatIds],
              };
              state.seatHolds.set(holdId, hold);
              for (const seatId of seatIds) {
                const row = state.showtimeSeats.get(seatId);
                row.status = 'HELD';
                row.currentHoldId = holdId;
                row.holdExpiresAt = expiresAt;
              }
              state.idempotency.set(`${actorKey}:CREATE_HOLD:${idempotencyKey}`, {
                requestHash,
                resourceId: holdId,
                statusCode: 201,
              });
              state.events.push({ type: 'SEAT_HOLD_CREATED', holdId });
              return cloneHold(hold);
            },
            async recordHoldReleasedEvent({ holdId }) {
              state.events.push({ type: 'SEAT_HOLD_RELEASED', holdId });
            },
          };
          return await callback(tx);
        } catch (err) {
          state.showtimeSeats = snapshot.showtimeSeats;
          state.seatHolds = snapshot.seatHolds;
          state.idempotency = snapshot.idempotency;
          state.events.length = snapshot.eventsCount;
          throw err;
        }
      });
      lockChain = next.catch(() => {});
      return next;
    },
  };
}

function createTestApp(
  store,
  {
    pricingProvider: customPricingProvider,
    optionalAuthenticate: customAuth,
    trustProxy,
    cookieSecure = false,
  } = {},
) {
  const pricingProvider =
    customPricingProvider === undefined
      ? {
          async quoteShowtimeSeats(_showtime, seats) {
            return seats.map((seat) => ({
              seatId: seat.seatId,
              priceVnd: seat.seatType === 'VIP' ? 115000 : 110000,
              ...(seat.seatType === 'COUPLE' ? { groupPriceVnd: 220001 } : {}),
            }));
          },
        }
      : customPricingProvider;
  const service = createSeatReservationsService({
    store,
    pricingProvider,
    holdSecret: HOLD_SECRET,
    ipHashPepper: IP_PEPPER,
  });

  const app = express();
  if (trustProxy !== undefined) {
    app.set('trust proxy', trustProxy);
  }
  app.use((_req, res, next) => {
    res.vary('Origin');
    next();
  });
  app.use(express.json());
  app.use((req, _res, next) => {
    req.id = 'req_test_01';
    next();
  });

  const optionalAuthenticate =
    customAuth ??
    ((req, _res, next) => {
      const auth = req.get('Authorization');
      if (auth?.startsWith('Bearer user:')) {
        req.user = { id: auth.slice('Bearer user:'.length) };
      }
      next();
    });

  app.use('/api/v1', createSeatReservationsRouter({ service, optionalAuthenticate, cookieSecure }));
  return { app, service };
}

async function bootstrapGuestSession(app, showtimeId = SHOWTIME_ID, headers = {}) {
  let req = request(app).get(`/api/v1/showtimes/${showtimeId}/seats`);
  for (const [key, val] of Object.entries(headers)) {
    req = req.set(key, val);
  }
  const res = await req;
  expect(res.status).toBe(200);
  const rawSetCookie = res.headers['set-cookie'] ?? [];
  const guestSetCookie = rawSetCookie.find((entry) =>
    entry.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`),
  );
  expect(guestSetCookie).toBeTruthy();
  return {
    res,
    rawSetCookie: guestSetCookie,
    cookieHeader: guestSetCookie.split(';')[0],
  };
}

describe('seat-reservations API & concurrency scenarios', () => {
  it('bootstraps HttpOnly guest session cookie without 304, preserves Vary, and supports ETag 304 on polling', async () => {
    const store = createInMemoryStore();
    const { app } = createTestApp(store);

    // Sending If-None-Match on unauthenticated bootstrap must NOT return 304 and must issue cookie with private, no-store.
    const res1 = await request(app)
      .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
      .set('If-None-Match', '"anything"');
    expect(res1.status).toBe(200);
    expect(res1.headers.etag).toBeTruthy();
    expect(res1.headers['cache-control']).toBe('private, no-store');
    expect(res1.headers.vary).toContain('Origin');
    expect(res1.headers.vary).toContain('Cookie');
    expect(res1.headers.vary).toContain('Authorization');

    const rawSetCookie = (res1.headers['set-cookie'] ?? []).find((entry) =>
      entry.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`),
    );
    expect(rawSetCookie).toContain('HttpOnly');
    expect(rawSetCookie).toContain('SameSite=Lax');
    expect(rawSetCookie).toContain('Path=/api/v1');
    expect(rawSetCookie).toContain('Max-Age=86400');
    expect(rawSetCookie).not.toContain('Domain=');
    const cookieHeader = rawSetCookie.split(';')[0];

    const j01 = res1.body.data.seatMap.seats.find((s) => s.seatId === SEAT_J01);
    const j02 = res1.body.data.seatMap.seats.find((s) => s.seatId === SEAT_J02);
    expect([j01.priceVnd, j02.priceVnd]).toEqual([110001, 110000]);
    expect(j01.groupPriceVnd).toBe(220001);

    // Subsequent poll with valid cbk_guest_sid supports ETag/304 with private, no-cache and does not re-mint cookie.
    const res304 = await request(app)
      .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
      .set('Cookie', cookieHeader)
      .set('If-None-Match', res1.headers.etag);
    expect(res304.status).toBe(304);
    expect(res304.headers['cache-control']).toBe('private, no-cache');
    expect(res304.headers.vary).toContain('Origin');
    expect(res304.headers.vary).toContain('Cookie');
    expect(res304.headers.vary).toContain('Authorization');
    expect(res304.headers['set-cookie']).toBeUndefined();

    // Production configuration emits Secure flag, and authenticated customers do not bootstrap guest cookies.
    const { app: prodApp } = createTestApp(store, { cookieSecure: true });
    const prodRes = await request(prodApp).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
    expect(prodRes.status).toBe(200);
    expect(prodRes.headers['set-cookie'][0]).toContain('Secure');

    const authRes = await request(app)
      .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
      .set('Authorization', `Bearer user:${USER_1}`);
    expect(authRes.status).toBe(200);
    expect(authRes.headers['set-cookie']).toBeUndefined();
    expect(authRes.headers['cache-control']).toBe('private, no-cache');
  });

  it('allows only one request to win when two customers hold the same seat concurrently', async () => {
    const store = createInMemoryStore();
    const { app } = createTestApp(store);

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
        .set('Authorization', `Bearer user:${USER_1}`)
        .set('Idempotency-Key', randomUUID())
        .send({ seatIds: [SEAT_F05] }),
      request(app)
        .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
        .set('Authorization', `Bearer user:${USER_2}`)
        .set('Idempotency-Key', randomUUID())
        .send({ seatIds: [SEAT_F05, SEAT_F06] }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const conflictRes = r1.status === 409 ? r1 : r2;
    expect(conflictRes.body.error.code).toBe('SEAT_CONFLICT');
    expect(conflictRes.body.error.details.conflictSeatIds).toEqual([SEAT_F05]);
  });

  it('replays Idempotency-Key without extending TTL and rejects mismatched payload with 409', async () => {
    const store = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app } = createTestApp(store);
    const { cookieHeader } = await bootstrapGuestSession(app);
    const key = randomUUID();

    const first = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', key)
      .send({ seatIds: [SEAT_F05, SEAT_F06] });
    expect(first.status).toBe(201);
    expect(first.body.data.holdToken).toMatch(/^hld_v1\./);

    store.advanceClockMs(60_000);

    const replay = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', key)
      .send({ seatIds: [SEAT_F06, SEAT_F05] });
    expect(replay.status).toBe(200);
    expect(replay.body.data.holdId).toBe(first.body.data.holdId);
    expect(replay.body.data.expiresAt).toBe(first.body.data.expiresAt);
    expect(replay.body.data.holdToken).toBe(first.body.data.holdToken);

    const mismatch = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', key)
      .send({ seatIds: [SEAT_F05] });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('reclaims expired holds and preserves old guest hold if replacement seats fail', async () => {
    const store = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app } = createTestApp(store);
    const { cookieHeader } = await bootstrapGuestSession(app);

    const guestHold = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(guestHold.status).toBe(201);

    const failedReplace = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', randomUUID())
      .send({
        seatIds: [SEAT_BAD],
        replaceHoldId: guestHold.body.data.holdId,
        replaceHoldToken: guestHold.body.data.holdToken,
      });
    expect(failedReplace.status).toBe(409);
    expect(store.state.seatHolds.get(guestHold.body.data.holdId).status).toBe('ACTIVE');

    // Advance past 7 minutes TTL and verify seat becomes effectively AVAILABLE + reclaimable.
    store.advanceClockMs(7 * 60 * 1000 + 1000);

    const mapAfterExpiry = await request(app)
      .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
      .set('Cookie', cookieHeader);
    expect(mapAfterExpiry.body.data.seatMap.seats.find((s) => s.seatId === SEAT_F05).status).toBe(
      'AVAILABLE',
    );

    const reclaim = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(reclaim.status).toBe(201);
  });

  it('enforces guest max 3 active holds per IP across distinct sessions and returns 404/409/204 properly on DELETE', async () => {
    const store = createInMemoryStore();
    const { app } = createTestApp(store);
    const { cookieHeader: guestCookie1 } = await bootstrapGuestSession(app);
    const { cookieHeader: guestCookie2 } = await bootstrapGuestSession(app);

    const h1 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guestCookie1)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    const h2 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guestCookie1)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F06] });
    const h3 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guestCookie2)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_J01, SEAT_J02] });

    expect([h1.status, h2.status, h3.status]).toEqual([201, 201, 201]);

    // Release hold h1 with wrong token -> 404
    const badDelete = await request(app)
      .delete(`/api/v1/seat-holds/${h1.body.data.holdId}`)
      .set('X-Hold-Token', 'hld_v1.wrongtoken000000000000000');
    expect(badDelete.status).toBe(404);

    // Release hold h1 with correct token -> 204, and idempotent repeat -> 204
    const okDelete = await request(app)
      .delete(`/api/v1/seat-holds/${h1.body.data.holdId}`)
      .set('X-Hold-Token', h1.body.data.holdToken);
    expect(okDelete.status).toBe(204);

    const repeatDelete = await request(app)
      .delete(`/api/v1/seat-holds/${h1.body.data.holdId}`)
      .set('X-Hold-Token', h1.body.data.holdToken);
    expect(repeatDelete.status).toBe(204);

    // Re-hold SEAT_F05 (3rd active hold), then 4th from another guest on same IP must return 429
    const h3Again = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guestCookie1)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(h3Again.status).toBe(201);

    store.state.roomSeats.push({
      seatId: '01937640-4444-7000-8000-000000000999',
      seatCode: 'G01',
      rowLabel: 'G',
      seatNumber: 1,
      displayOrder: 6,
      positionX: 1,
      positionY: 7,
      seatType: 'NORMAL',
      seatGroupId: null,
      physicalStatus: 'ACTIVE',
    });
    store.state.showtimeSeats.set('01937640-4444-7000-8000-000000000999', {
      id: randomUUID(),
      showtimeId: SHOWTIME_ID,
      seatId: '01937640-4444-7000-8000-000000000999',
      seatCode: 'G01',
      rowLabel: 'G',
      seatNumber: 1,
      displayOrder: 6,
      positionX: 1,
      positionY: 7,
      seatType: 'NORMAL',
      seatGroupId: null,
      physicalStatus: 'ACTIVE',
      status: 'AVAILABLE',
      currentHoldId: null,
      holdExpiresAt: null,
      currentBookingId: null,
    });

    const fourthHold = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guestCookie2)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: ['01937640-4444-7000-8000-000000000999'] });
    expect(fourthHold.status).toBe(429);
    expect(fourthHold.body.error.code).toBe('GUEST_HOLD_LIMIT_REACHED');

    // Mark h2 CONVERTED and check DELETE -> 409 HOLD_ALREADY_CONVERTED
    store.state.seatHolds.get(h2.body.data.holdId).status = 'CONVERTED';
    const deleteConverted = await request(app)
      .delete(`/api/v1/seat-holds/${h2.body.data.holdId}`)
      .set('X-Hold-Token', h2.body.data.holdToken);
    expect(deleteConverted.status).toBe(409);
    expect(deleteConverted.body.error.code).toBe('HOLD_ALREADY_CONVERTED');
  });

  it('initializes showtime seats idempotently for TV3 publish and counts sellable seats', async () => {
    const store = createInMemoryStore();
    const { service } = createTestApp(store);
    const fakePublishTx = {
      roomSeatsByRoom: new Map([
        [
          ROOM_ID,
          [
            { seatId: SEAT_F05, status: 'ACTIVE' },
            { seatId: SEAT_F06, status: 'ACTIVE' },
            { seatId: SEAT_BAD, status: 'INACTIVE' },
          ],
        ],
      ]),
      published: new Map(),
    };

    const first = await service.initializeShowtimeSeats(fakePublishTx, {
      showtimeId: SHOWTIME_ID,
      roomId: ROOM_ID,
    });
    const second = await service.initializeShowtimeSeats(fakePublishTx, {
      showtimeId: SHOWTIME_ID,
      roomId: ROOM_ID,
    });

    expect(first).toEqual({ totalSeats: 3, sellableSeatCount: 2 });
    expect(second).toEqual({ totalSeats: 3, sellableSeatCount: 2 });
    expect(fakePublishTx.published.get(`${SHOWTIME_ID}:${SEAT_BAD}`).status).toBe('BLOCKED');
  });

  it('ignores spoofed X-Forwarded-For when trust proxy is off and respects trusted proxy when enabled', async () => {
    const store = createInMemoryStore();
    const { app } = createTestApp(store);
    const { cookieHeader } = await bootstrapGuestSession(app);

    const h1 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('X-Forwarded-For', '198.51.100.1')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    const h2 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('X-Forwarded-For', '198.51.100.2')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F06] });
    const h3 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('X-Forwarded-For', '198.51.100.3')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_J01, SEAT_J02] });
    expect([h1.status, h2.status, h3.status]).toEqual([201, 201, 201]);

    store.state.roomSeats.push({
      seatId: '01937640-4444-7000-8000-000000000998',
      seatCode: 'G02',
      rowLabel: 'G',
      seatNumber: 2,
      displayOrder: 7,
      positionX: 2,
      positionY: 7,
      seatType: 'NORMAL',
      seatGroupId: null,
      physicalStatus: 'ACTIVE',
    });
    store.state.showtimeSeats.set('01937640-4444-7000-8000-000000000998', {
      id: randomUUID(),
      showtimeId: SHOWTIME_ID,
      seatId: '01937640-4444-7000-8000-000000000998',
      seatCode: 'G02',
      rowLabel: 'G',
      seatNumber: 2,
      displayOrder: 7,
      positionX: 2,
      positionY: 7,
      seatType: 'NORMAL',
      seatGroupId: null,
      physicalStatus: 'ACTIVE',
      status: 'AVAILABLE',
      currentHoldId: null,
      holdExpiresAt: null,
      currentBookingId: null,
    });

    const fourthSpoofed = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('X-Forwarded-For', '198.51.100.4')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: ['01937640-4444-7000-8000-000000000998'] });
    expect(fourthSpoofed.status).toBe(429);
    expect(fourthSpoofed.body.error.code).toBe('GUEST_HOLD_LIMIT_REACHED');

    // Trusted proxy enabled isolates client IPs forwarded by loopback proxy.
    const trustedStore = createInMemoryStore();
    trustedStore.state.roomSeats.push(store.state.roomSeats.at(-1));
    trustedStore.state.showtimeSeats.set('01937640-4444-7000-8000-000000000998', {
      ...store.state.showtimeSeats.get('01937640-4444-7000-8000-000000000998'),
      id: randomUUID(),
    });
    const { app: trustedApp } = createTestApp(trustedStore, { trustProxy: 'loopback' });
    const { cookieHeader: trustedGuest1 } = await bootstrapGuestSession(trustedApp);
    const { cookieHeader: trustedGuest2 } = await bootstrapGuestSession(trustedApp);
    for (const [idx, sId] of [
      SEAT_F05,
      SEAT_F06,
      '01937640-4444-7000-8000-000000000998',
    ].entries()) {
      const r = await request(trustedApp)
        .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
        .set('Cookie', trustedGuest1)
        .set('X-Forwarded-For', '203.0.113.10')
        .set('Idempotency-Key', randomUUID())
        .send({ seatIds: [sId] });
      expect(r.status, `seat ${idx}`).toBe(201);
    }
    const diffTrustedClient = await request(trustedApp)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', trustedGuest2)
      .set('X-Forwarded-For', '203.0.113.11')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_J01, SEAT_J02] });
    expect(diffTrustedClient.status).toBe(201);
  });

  it('rejects guest replacement idempotency replay when replaceHoldToken is invalid', async () => {
    const store = createInMemoryStore();
    const { app } = createTestApp(store);
    const { cookieHeader } = await bootstrapGuestSession(app);

    const firstHold = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(firstHold.status).toBe(201);

    const replaceKey = randomUUID();
    const replaced = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', replaceKey)
      .send({
        seatIds: [SEAT_F06],
        replaceHoldId: firstHold.body.data.holdId,
        replaceHoldToken: firstHold.body.data.holdToken,
      });
    expect(replaced.status).toBe(201);

    const replayInvalidToken = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', replaceKey)
      .send({
        seatIds: [SEAT_F06],
        replaceHoldId: firstHold.body.data.holdId,
        replaceHoldToken: 'hld_v1.wrongtoken0000000000000000000000',
      });
    expect(replayInvalidToken.status).toBe(404);
    expect(replayInvalidToken.body.data).toBeUndefined();

    const replayValidToken = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', replaceKey)
      .send({
        seatIds: [SEAT_F06],
        replaceHoldId: firstHold.body.data.holdId,
        replaceHoldToken: firstHold.body.data.holdToken,
      });
    expect(replayValidToken.status).toBe(200);
    expect(replayValidToken.body.data.holdId).toBe(replaced.body.data.holdId);
    expect(replayValidToken.body.data.holdToken).toBe(replaced.body.data.holdToken);
  });

  it('fails closed when pricingProvider/quote/groupPriceVnd is missing and invalidates ETag on price changes', async () => {
    const store = createInMemoryStore();
    const { app: noPricingApp } = createTestApp(store, { pricingProvider: null });
    const missingProviderRes = await request(noPricingApp).get(
      `/api/v1/showtimes/${SHOWTIME_ID}/seats`,
    );
    expect(missingProviderRes.status).toBe(503);
    expect(missingProviderRes.body.error.code).toBe('PRICING_UNAVAILABLE');

    const incompleteProvider = {
      async quoteShowtimeSeats() {
        return [{ seatType: 'VIP', priceVnd: 115000 }];
      },
    };
    const { app: incompleteApp } = createTestApp(store, { pricingProvider: incompleteProvider });
    const incompleteRes = await request(incompleteApp).get(
      `/api/v1/showtimes/${SHOWTIME_ID}/seats`,
    );
    expect(incompleteRes.status).toBe(503);
    expect(incompleteRes.body.error.code).toBe('PRICING_UNAVAILABLE');

    // COUPLE quote missing groupPriceVnd must never derive priceVnd * 2.
    const coupleNoGroupProvider = createTv2PricingProvider({
      pricingService: {
        async quoteSeatPrices() {
          return {
            pricesBySeatType: {
              NORMAL: { ruleId: 'rule-normal', priceVnd: 90000, groupPriceVnd: null },
              VIP: { ruleId: 'rule-vip', priceVnd: 115000, groupPriceVnd: null },
              COUPLE: { ruleId: 'rule-couple', priceVnd: 110000, groupPriceVnd: null },
            },
          };
        },
      },
    });
    const { app: coupleBadApp } = createTestApp(store, { pricingProvider: coupleNoGroupProvider });
    const coupleBadRes = await request(coupleBadApp).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
    expect(coupleBadRes.status).toBe(503);

    // Dynamic pricing change must bust ETag even when seat statuses remain unchanged.
    let currentVipPrice = 115000;
    const dynamicProvider = createTv2PricingProvider({
      pricingService: {
        async quoteSeatPrices() {
          return {
            pricesBySeatType: {
              NORMAL: { ruleId: 'rule-normal', priceVnd: 90000, groupPriceVnd: null },
              VIP: { ruleId: 'rule-vip', priceVnd: currentVipPrice, groupPriceVnd: null },
              COUPLE: { ruleId: 'rule-couple', priceVnd: 110000, groupPriceVnd: 220001 },
            },
          };
        },
      },
    });
    const { app: dynamicApp } = createTestApp(store, { pricingProvider: dynamicProvider });
    const firstMap = await request(dynamicApp).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
    expect(firstMap.status).toBe(200);
    expect(firstMap.headers['cache-control']).toBe('private, no-store');
    const dynamicGuestCookie = firstMap.headers['set-cookie'][0].split(';')[0];

    currentVipPrice = 140000;
    const changedPriceRes = await request(dynamicApp)
      .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
      .set('Cookie', dynamicGuestCookie)
      .set('If-None-Match', firstMap.headers.etag);
    expect(changedPriceRes.status).toBe(200);
    expect(changedPriceRes.headers['cache-control']).toBe('private, no-cache');
    expect(changedPriceRes.headers.etag).not.toBe(firstMap.headers.etag);
    expect(
      changedPriceRes.body.data.seatMap.seats.find((s) => s.seatId === SEAT_F05).priceVnd,
    ).toBe(140000);
  });

  it('requires optionalAuthenticate, fails closed on unverified Authorization headers, and keeps core app unmounted', async () => {
    const store = createInMemoryStore();
    const { service, app } = createTestApp(store, {
      optionalAuthenticate: (_req, _res, next) => next(),
    });

    expect(() => createSeatReservationsRouter({ service })).toThrow(/optionalAuthenticate/);
    expect(() =>
      createSeatReservationsModule({
        database: {},
        pricingProvider: { quoteShowtimeSeats: async () => [] },
        holdSecret: HOLD_SECRET,
        ipHashPepper: IP_PEPPER,
      }),
    ).toThrow(/optionalAuthenticate/);

    const spoofedAuthPost = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', 'Bearer tampered.jwt.token')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(spoofedAuthPost.status).toBe(401);
    expect(spoofedAuthPost.body.error.code).toBe('UNAUTHORIZED');
    expect(spoofedAuthPost.headers['cache-control']).toBe('no-store');

    const spoofedAuthDelete = await request(app)
      .delete(`/api/v1/seat-holds/${randomUUID()}`)
      .set('Authorization', 'Bearer tampered.jwt.token');
    expect(spoofedAuthDelete.status).toBe(401);

    // Core app must NOT mount seat-reservations routes until TV1 shared Auth/RBAC runtime is ready.
    const coreApp = createCoreApp({
      database: { raw: async () => ({ rows: [{ '?column?': 1 }] }) },
      settings: {
        nodeEnv: 'test',
        port: 3001,
        databaseUrl: 'postgresql://localhost/cinebook_test',
        webOrigin: 'http://localhost:5173',
      },
    });
    const unmountedRes = await request(coreApp).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
    expect(unmountedRes.status).toBe(404);
    expect(unmountedRes.body.error.code).toBe('NOT_FOUND');
  });

  it('enforces public visibility (404), sellability (409), and lock-set-changed retry semantics', async () => {
    const store = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app } = createTestApp(store);
    const { cookieHeader } = await bootstrapGuestSession(app);

    // Draft showtime hides existence on both GET and POST -> 404 SHOWTIME_NOT_FOUND.
    store.state.showtimes.get(SHOWTIME_ID).status = 'draft';
    expect((await request(app).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)).status).toBe(404);
    const postDraft = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(postDraft.status).toBe(404);
    expect(postDraft.body.error.code).toBe('SHOWTIME_NOT_FOUND');

    // Hidden movie hides existence on both GET and POST -> 404 SHOWTIME_NOT_FOUND.
    store.state.showtimes.get(SHOWTIME_ID).status = 'on_sale';
    store.state.showtimes.get(SHOWTIME_ID).movieStatus = 'hidden';
    expect((await request(app).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)).status).toBe(404);
    const postHidden = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(postHidden.status).toBe(404);

    // Public movie + started/past startAt -> GET 409 SHOWTIME_NOT_ON_SALE, POST 409 SHOWTIME_NOT_SELLABLE.
    store.state.showtimes.get(SHOWTIME_ID).movieStatus = 'now_showing';
    store.state.showtimes.get(SHOWTIME_ID).status = 'started';
    const getStarted = await request(app).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
    expect(getStarted.status).toBe(409);
    expect(getStarted.body.error.code).toBe('SHOWTIME_NOT_ON_SALE');
    const postStarted = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(postStarted.status).toBe(409);
    expect(postStarted.body.error.code).toBe('SHOWTIME_NOT_SELLABLE');

    // Lock set changed during lock acquisition triggers rollback + bounded retry cleanly.
    store.state.showtimes.get(SHOWTIME_ID).status = 'on_sale';
    let firstAttempt = true;
    const origWithTx = store.withTransaction;
    store.withTransaction = (cb) =>
      origWithTx(async (tx) => {
        const wrappedTx = {
          ...tx,
          async lockShowtimeScopeForHold(id) {
            if (firstAttempt) {
              firstAttempt = false;
              return { lockSetChanged: true };
            }
            return tx.lockShowtimeScopeForHold(id);
          },
        };
        return cb(wrappedTx);
      });

    const retried = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', cookieHeader)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(retried.status).toBe(201);
  });

  it('rejects missing, malformed, and non-v4 UUID Idempotency-Key headers with 400 INVALID_REQUEST', async () => {
    const store = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app } = createTestApp(store);

    const missing = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .send({ seatIds: [SEAT_F05] });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('INVALID_REQUEST');
    expect(missing.body.error.details[0].issue).toBe('Idempotency-Key header is required');

    for (const badKey of [
      '',
      'not-a-uuid',
      '01937651-0001-7000-8000-000000000010', // UUIDv7
      '550e8400-e29b-11d4-a716-446655440000', // UUIDv1
      '00000000-0000-0000-0000-000000000000', // nil UUID
    ]) {
      const res = await request(app)
        .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
        .set('Authorization', `Bearer user:${USER_1}`)
        .set('Idempotency-Key', badKey)
        .send({ seatIds: [SEAT_F05] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_REQUEST');
      expect(store.state.seatHolds.size).toBe(0);
    }
  });

  it('maps createSeatHold and releaseSeatHold retry exhaustion to controlled 409 SEAT_CONFLICT without 500 or partial mutations', async () => {
    // 1. Failure-injection on createSeatHold: always returns lockSetChanged -> retries 3 attempts, rolls back, returns 409.
    const createStore = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const origCreateWithTx = createStore.withTransaction;
    let createTxAttempts = 0;
    createStore.withTransaction = (cb) => {
      createTxAttempts += 1;
      return origCreateWithTx(async (tx) =>
        cb({
          ...tx,
          async lockShowtimeScopeForHold() {
            return { lockSetChanged: true };
          },
        }),
      );
    };
    const { app: createApp } = createTestApp(createStore);

    const createExhausted = await request(createApp)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(createTxAttempts).toBe(3);
    expect(createExhausted.status).toBe(409);
    expect(createExhausted.body.error.code).toBe('SEAT_CONFLICT');
    expect(createStore.state.seatHolds.size).toBe(0);
    expect(createStore.state.showtimeSeats.get(SEAT_F05).status).toBe('AVAILABLE');

    // 2. Failure-injection on releaseSeatHold:
    //    2a. Exhausted mismatch -> retries 3 attempts, rolls back, returns 409 SEAT_CONFLICT (never 500) and keeps hold ACTIVE.
    const releaseStore = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app: releaseApp } = createTestApp(releaseStore);
    const created = await request(releaseApp)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(created.status).toBe(201);
    const holdId = created.body.data.holdId;

    const origReleaseWithTx = releaseStore.withTransaction;
    let releaseAttempts = 0;
    let injectMismatches = 99;
    releaseStore.withTransaction = (cb) => {
      releaseAttempts += 1;
      return origReleaseWithTx(async (tx) =>
        cb({
          ...tx,
          async lockHoldForUpdate(id) {
            const hold = await tx.lockHoldForUpdate(id);
            if (hold && injectMismatches > 0) {
              injectMismatches -= 1;
              return { ...hold, seatIds: [SEAT_F06] };
            }
            return hold;
          },
        }),
      );
    };

    const releaseExhausted = await request(releaseApp)
      .delete(`/api/v1/seat-holds/${holdId}`)
      .set('Authorization', `Bearer user:${USER_1}`);
    expect(releaseAttempts).toBe(3);
    expect(releaseExhausted.status).toBe(409);
    expect(releaseExhausted.body.error.code).toBe('SEAT_CONFLICT');
    expect(releaseStore.state.seatHolds.get(holdId).status).toBe('ACTIVE');
    expect(releaseStore.state.showtimeSeats.get(SEAT_F05)).toMatchObject({
      status: 'HELD',
      currentHoldId: holdId,
    });
    expect(releaseStore.state.events.filter((e) => e.type === 'SEAT_HOLD_RELEASED')).toHaveLength(
      0,
    );

    //    2b. Transient mismatch (1 failed attempt, then succeeds on attempt 2) -> returns 204 and releases cleanly.
    releaseAttempts = 0;
    injectMismatches = 1;
    const releaseRecovered = await request(releaseApp)
      .delete(`/api/v1/seat-holds/${holdId}`)
      .set('Authorization', `Bearer user:${USER_1}`);
    expect(releaseAttempts).toBe(2);
    expect(releaseRecovered.status).toBe(204);
    expect(releaseStore.state.seatHolds.get(holdId).status).toBe('RELEASED');
    expect(releaseStore.state.showtimeSeats.get(SEAT_F05)).toMatchObject({
      status: 'AVAILABLE',
      currentHoldId: null,
      holdExpiresAt: null,
    });
    expect(releaseStore.state.events.filter((e) => e.type === 'SEAT_HOLD_RELEASED')).toHaveLength(
      1,
    );
  });

  it('enforces F01 guest session ownership: rejects missing/invalid/expired cookies, blocks NAT hijack, and replays across IPs', async () => {
    const store = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app } = createTestApp(store, { trustProxy: 'loopback' });

    // 1. Missing, tampered, and expired cbk_guest_sid -> 401 GUEST_SESSION_REQUIRED with Cache-Control: no-store.
    const missingCookie = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(missingCookie.status).toBe(401);
    expect(missingCookie.body.error.code).toBe('GUEST_SESSION_REQUIRED');
    expect(missingCookie.headers['cache-control']).toBe('no-store');

    const invalidCookie = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', `${GUEST_SESSION_COOKIE_NAME}=gsd_v1.tampered.123.sig`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(invalidCookie.status).toBe(401);
    expect(invalidCookie.body.error.code).toBe('GUEST_SESSION_REQUIRED');

    const expiredIssued = issueGuestSessionCookie({
      now: new Date(Date.now() - 25 * 60 * 60 * 1000),
      holdSecret: HOLD_SECRET,
    });
    const expiredCookieRes = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', `${GUEST_SESSION_COOKIE_NAME}=${expiredIssued.cookieValue}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(expiredCookieRes.status).toBe(401);
    expect(expiredCookieRes.body.error.code).toBe('GUEST_SESSION_REQUIRED');

    // 2. Two distinct guests sharing the exact same NAT IP, Idempotency-Key, and payload -> Guest 2 MUST NOT steal holdToken.
    const { cookieHeader: guest1 } = await bootstrapGuestSession(app);
    const { cookieHeader: guest2 } = await bootstrapGuestSession(app);
    const sharedKey = randomUUID();

    const g1Create = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guest1)
      .set('X-Forwarded-For', '203.0.113.50')
      .set('Idempotency-Key', sharedKey)
      .send({ seatIds: [SEAT_F05] });
    expect(g1Create.status).toBe(201);
    expect(g1Create.body.data.holdToken).toMatch(/^hld_v1\./);

    const g2HijackAttempt = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guest2)
      .set('X-Forwarded-For', '203.0.113.50')
      .set('Idempotency-Key', sharedKey)
      .send({ seatIds: [SEAT_F05] });
    expect(g2HijackAttempt.status).toBe(409);
    expect(g2HijackAttempt.body.error.code).toBe('SEAT_CONFLICT');
    expect(g2HijackAttempt.body.data).toBeUndefined();

    // 3. Guest 1 retries after losing first response (even from a new IP) -> replays 200 with same holdToken without extending TTL.
    store.advanceClockMs(90_000);
    const g1RetryFromNewIp = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Cookie', guest1)
      .set('X-Forwarded-For', '198.51.100.77')
      .set('Idempotency-Key', sharedKey)
      .send({ seatIds: [SEAT_F05] });
    expect(g1RetryFromNewIp.status).toBe(200);
    expect(g1RetryFromNewIp.body.data.holdId).toBe(g1Create.body.data.holdId);
    expect(g1RetryFromNewIp.body.data.holdToken).toBe(g1Create.body.data.holdToken);
    expect(g1RetryFromNewIp.body.data.expiresAt).toBe(g1Create.body.data.expiresAt);
  });

  it('returns 200 JSON bootstrap for all 6 missing/tampered/expired guest cookie cases with matching or wildcard ETag, while preserving ETag/304 polling', async () => {
    const store = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app } = createTestApp(store);

    const baseline = await request(app).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
    expect(baseline.status).toBe(200);
    const matchingEtag = baseline.headers.etag;
    const validCookie = baseline.headers['set-cookie'][0].split(';')[0];

    const tamperedCookieValue = `${GUEST_SESSION_COOKIE_NAME}=gsd_v1.550e8400-e29b-41d4-a716-446655440000.9999999999999.tamperedsig000000`;
    const expiredCookieValue = `${GUEST_SESSION_COOKIE_NAME}=${
      issueGuestSessionCookie({
        now: new Date(Date.now() - 25 * 60 * 60 * 1000),
        holdSecret: HOLD_SECRET,
      }).cookieValue
    }`;

    const bootstrapCases = [
      { label: 'missing + matching ETag', cookie: null, ifNoneMatch: matchingEtag },
      { label: 'tampered + matching ETag', cookie: tamperedCookieValue, ifNoneMatch: matchingEtag },
      { label: 'expired + matching ETag', cookie: expiredCookieValue, ifNoneMatch: matchingEtag },
      { label: 'missing + wildcard ETag', cookie: null, ifNoneMatch: '*' },
      { label: 'tampered + wildcard ETag', cookie: tamperedCookieValue, ifNoneMatch: '*' },
      { label: 'expired + wildcard ETag', cookie: expiredCookieValue, ifNoneMatch: '*' },
    ];

    for (const testCase of bootstrapCases) {
      let req = request(app)
        .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
        .set('If-None-Match', testCase.ifNoneMatch);
      if (testCase.cookie) {
        req = req.set('Cookie', testCase.cookie);
      }
      const res = await req;
      expect(res.status, testCase.label).toBe(200);
      expect(res.headers['cache-control'], testCase.label).toBe('private, no-store');
      expect(res.headers.vary, testCase.label).toContain('Origin');
      expect(res.headers.vary, testCase.label).toContain('Cookie');
      expect(res.headers.vary, testCase.label).toContain('Authorization');
      expect(res.headers.etag, testCase.label).toBe(matchingEtag);
      const mintedCookie = (res.headers['set-cookie'] ?? []).find((entry) =>
        entry.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`),
      );
      expect(mintedCookie, testCase.label).toBeTruthy();
      expect(mintedCookie.split(';')[0], testCase.label).not.toBe(testCase.cookie);
      expect(res.body?.data?.showtime?.id, testCase.label).toBe(SHOWTIME_ID);
      expect(res.body?.data?.seatMap?.seats?.length, testCase.label).toBeGreaterThan(0);
      expect(res.body?.meta?.requestId, testCase.label).toBeTruthy();
    }

    // Valid guest session AND authenticated caller keep ETag/304 behavior for matching, wildcard, multi-ETag, and non-matching.
    for (const caller of [
      { label: 'valid guest', headerName: 'Cookie', headerValue: validCookie },
      {
        label: 'authenticated customer',
        headerName: 'Authorization',
        headerValue: `Bearer user:${USER_1}`,
      },
    ]) {
      for (const ifNoneMatch of [matchingEtag, '*', `"stale-other", ${matchingEtag}`]) {
        const res304 = await request(app)
          .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
          .set(caller.headerName, caller.headerValue)
          .set('If-None-Match', ifNoneMatch);
        expect(res304.status, `${caller.label} (${ifNoneMatch})`).toBe(304);
        expect(res304.text).toBe('');
        expect(res304.headers['cache-control']).toBe('private, no-cache');
        expect(res304.headers.etag).toBe(matchingEtag);
        expect(res304.headers.vary).toContain('Cookie');
        expect(res304.headers.vary).toContain('Authorization');
        expect(res304.headers['set-cookie']).toBeUndefined();
      }

      const res200 = await request(app)
        .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
        .set(caller.headerName, caller.headerValue)
        .set('If-None-Match', '"non-matching-etag"');
      expect(res200.status, `${caller.label} (non-matching)`).toBe(200);
      expect(res200.headers['cache-control']).toBe('private, no-cache');
      expect(res200.headers['set-cookie']).toBeUndefined();
      expect(res200.body?.data?.seatMap?.seats?.length).toBeGreaterThan(0);
      expect(res200.body?.meta?.requestId).toBeTruthy();
    }
  });

  it('rejects HTTP seat holds that isolate a single empty seat (422 ORPHAN_SEAT_NOT_ALLOWED) and preserves 409 SEAT_CONFLICT precedence', async () => {
    const store = createInMemoryStore();
    const rowE = [1, 2, 3, 4].map((n) => ({
      seatId: `01937640-4444-7000-8000-00000000040${n}`,
      seatCode: `E0${n}`,
      rowLabel: 'E',
      seatNumber: n,
      displayOrder: 10 + n,
      positionX: n,
      positionY: 5,
      seatType: 'NORMAL',
      seatGroupId: null,
      physicalStatus: 'ACTIVE',
    }));
    for (const s of rowE) {
      store.state.roomSeats.push(s);
      store.state.showtimeSeats.set(s.seatId, {
        id: randomUUID(),
        showtimeId: SHOWTIME_ID,
        ...s,
        status: 'AVAILABLE',
        currentHoldId: null,
        holdExpiresAt: null,
        currentBookingId: null,
      });
    }
    const { app } = createTestApp(store);

    // Holding [E01, E03] leaves E02 isolated -> 422 ORPHAN_SEAT_NOT_ALLOWED.
    const orphanPair = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [rowE[0].seatId, rowE[2].seatId] });
    expect(orphanPair.status).toBe(422);
    expect(orphanPair.body.error.code).toBe('ORPHAN_SEAT_NOT_ALLOWED');
    expect(orphanPair.body.error.details.orphanSeatCodes).toEqual(['E02']);

    // Customer 1 holds E01 legitimately.
    const holdE1 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [rowE[0].seatId] });
    expect(holdE1.status).toBe(201);

    // Customer 2 holding E03 alone would trap E02 between E01 (HELD) and E03 (SELECTED) -> 422.
    const orphanAgainstHold = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_2}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [rowE[2].seatId] });
    expect(orphanAgainstHold.status).toBe(422);
    expect(orphanAgainstHold.body.error.code).toBe('ORPHAN_SEAT_NOT_ALLOWED');

    // Sending [E01, E03] while E01 is already HELD must fail with 409 SEAT_CONFLICT (not 422).
    const conflictFirst = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_2}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [rowE[0].seatId, rowE[2].seatId] });
    expect(conflictFirst.status).toBe(409);
    expect(conflictFirst.body.error.code).toBe('SEAT_CONFLICT');

    // Customer 2 holding adjacent E02 succeeds cleanly.
    const holdE2 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_2}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [rowE[1].seatId] });
    expect(holdE2.status).toBe(201);
  });

  it('rejects hold replacement that releases an old-hold seat into an isolated gap while preserving the old hold on 422/409', async () => {
    const store = createInMemoryStore();
    const mkSeat = (prefix, n) => ({
      seatId: `01937640-4444-7000-8000-000000000${prefix}${n}`,
      seatCode: `${prefix === '50' ? 'G' : 'H'}0${n}`,
      rowLabel: prefix === '50' ? 'G' : 'H',
      seatNumber: n,
      displayOrder: (prefix === '50' ? 20 : 30) + n,
      positionX: n,
      positionY: prefix === '50' ? 7 : 8,
      seatType: 'NORMAL',
      seatGroupId: null,
      physicalStatus: 'ACTIVE',
    });
    const rowG = [1, 2, 3].map((n) => mkSeat('50', n));
    const rowH = [1, 2].map((n) => mkSeat('60', n));
    for (const seat of [...rowG, ...rowH]) {
      store.state.roomSeats.push(seat);
      store.state.showtimeSeats.set(seat.seatId, {
        id: randomUUID(),
        showtimeId: SHOWTIME_ID,
        ...seat,
        status: 'AVAILABLE',
        currentHoldId: null,
        holdExpiresAt: null,
        currentBookingId: null,
      });
    }
    // G01 and G03 are already BOOKED (occupied, never requested by this customer).
    for (const seat of [rowG[0], rowG[2]]) {
      const showtimeSeat = store.state.showtimeSeats.get(seat.seatId);
      showtimeSeat.status = 'BOOKED';
      showtimeSeat.currentBookingId = randomUUID();
    }
    const { app } = createTestApp(store);

    // Customer 1 holds the middle seat G02 between two BOOKED seats.
    const initialHold = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [rowG[1].seatId] });
    expect(initialHold.status).toBe(201);
    const oldHoldId = initialHold.body.data.holdId;
    const baselineIdempotencySize = store.state.idempotency.size;
    const baselineEventCount = store.state.events.length;

    // Replacing with H01 releases G02, which would become a lone empty seat between G01 and G03.
    const failedKey = randomUUID();
    const failedReplace = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', failedKey)
      .send({ seatIds: [rowH[0].seatId] });
    expect(failedReplace.status).toBe(422);
    expect(failedReplace.body.error.code).toBe('ORPHAN_SEAT_NOT_ALLOWED');
    expect(failedReplace.body.error.details).toEqual({
      orphanSeatIds: [rowG[1].seatId],
      orphanSeatCodes: ['G02'],
    });

    // Rejected replace must not release the old hold or mutate seats/idempotency/events.
    expect(store.state.seatHolds.get(oldHoldId)).toMatchObject({
      status: 'ACTIVE',
      seatIds: [rowG[1].seatId],
    });
    expect(store.state.showtimeSeats.get(rowG[1].seatId)).toMatchObject({
      status: 'HELD',
      currentHoldId: oldHoldId,
    });
    expect(store.state.showtimeSeats.get(rowH[0].seatId)).toMatchObject({
      status: 'AVAILABLE',
      currentHoldId: null,
    });
    expect(store.state.showtimeSeats.get(rowH[1].seatId)).toMatchObject({
      status: 'AVAILABLE',
      currentHoldId: null,
    });
    expect(store.state.idempotency.size).toBe(baselineIdempotencySize);
    expect(store.state.events.length).toBe(baselineEventCount);
    expect(
      [...store.state.seatHolds.values()].filter(
        (hold) =>
          hold.actorType === 'CUSTOMER' &&
          hold.userId === USER_1 &&
          hold.showtimeId === SHOWTIME_ID &&
          hold.status === 'ACTIVE',
      ),
    ).toHaveLength(1);

    // 409 SEAT_CONFLICT precedence: selecting a BOOKED seat fails before orphan checks and rolls back.
    const conflictKey = randomUUID();
    const conflictReplace = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', conflictKey)
      .send({ seatIds: [rowG[0].seatId, rowH[0].seatId] });
    expect(conflictReplace.status).toBe(409);
    expect(conflictReplace.body.error.code).toBe('SEAT_CONFLICT');
    expect(conflictReplace.body.error.details.conflictSeatIds).toEqual([rowG[0].seatId]);
    expect(store.state.seatHolds.get(oldHoldId).status).toBe('ACTIVE');
    expect(store.state.showtimeSeats.get(rowG[1].seatId)).toMatchObject({
      status: 'HELD',
      currentHoldId: oldHoldId,
    });
    expect(store.state.showtimeSeats.get(rowH[0].seatId).status).toBe('AVAILABLE');
    expect(store.state.idempotency.size).toBe(baselineIdempotencySize);
    expect(store.state.events.length).toBe(baselineEventCount);

    // A valid replace retaining G02 and adding H01 succeeds and releases only the old hold row.
    const validReplace = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Authorization', `Bearer user:${USER_1}`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [rowG[1].seatId, rowH[0].seatId] });
    expect(validReplace.status).toBe(201);
    const newHoldId = validReplace.body.data.holdId;
    expect(newHoldId).not.toBe(oldHoldId);
    expect(validReplace.body.data.seatIds).toEqual([rowG[1].seatId, rowH[0].seatId]);
    expect(store.state.seatHolds.get(oldHoldId).status).toBe('RELEASED');
    expect(store.state.seatHolds.get(newHoldId)).toMatchObject({
      status: 'ACTIVE',
      seatIds: [rowG[1].seatId, rowH[0].seatId],
    });
    expect(store.state.showtimeSeats.get(rowG[1].seatId)).toMatchObject({
      status: 'HELD',
      currentHoldId: newHoldId,
    });
    expect(store.state.showtimeSeats.get(rowH[0].seatId)).toMatchObject({
      status: 'HELD',
      currentHoldId: newHoldId,
    });
  });
});
