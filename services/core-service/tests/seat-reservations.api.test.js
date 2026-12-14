import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  createSeatReservationsRouter,
  createSeatReservationsService,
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

function createTestApp(store) {
  const pricingProvider = {
    async quoteShowtimeSeats(_showtime, seats) {
      return seats.map((seat) => ({
        seatId: seat.seatId,
        priceVnd: seat.seatType === 'VIP' ? 115000 : 110000,
        ...(seat.seatType === 'COUPLE' ? { groupPriceVnd: 220001 } : {}),
      }));
    },
  };
  const service = createSeatReservationsService({
    store,
    pricingProvider,
    holdSecret: HOLD_SECRET,
    ipHashPepper: IP_PEPPER,
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.id = 'req_test_01';
    next();
  });

  const optionalAuthenticate = (req, _res, next) => {
    const auth = req.get('Authorization');
    if (auth?.startsWith('Bearer user:')) {
      req.user = { id: auth.slice('Bearer user:'.length) };
    }
    next();
  };

  app.use('/api/v1', createSeatReservationsRouter({ service, optionalAuthenticate }));
  return { app, service };
}

describe('seat-reservations API & concurrency scenarios', () => {
  it('returns seat map with deterministic COUPLE split and supports ETag 304', async () => {
    const store = createInMemoryStore();
    const { app } = createTestApp(store);

    const res1 = await request(app).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
    expect(res1.status).toBe(200);
    expect(res1.headers.etag).toBeTruthy();

    const j01 = res1.body.data.seatMap.seats.find((s) => s.seatId === SEAT_J01);
    const j02 = res1.body.data.seatMap.seats.find((s) => s.seatId === SEAT_J02);
    expect([j01.priceVnd, j02.priceVnd]).toEqual([110001, 110000]);
    expect(j01.groupPriceVnd).toBe(220001);

    const res304 = await request(app)
      .get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`)
      .set('If-None-Match', res1.headers.etag);
    expect(res304.status).toBe(304);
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
    const key = randomUUID();

    const first = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Idempotency-Key', key)
      .send({ seatIds: [SEAT_F05, SEAT_F06] });
    expect(first.status).toBe(201);
    expect(first.body.data.holdToken).toMatch(/^hld_v1\./);

    store.advanceClockMs(60_000);

    const replay = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Idempotency-Key', key)
      .send({ seatIds: [SEAT_F06, SEAT_F05] });
    expect(replay.status).toBe(200);
    expect(replay.body.data.holdId).toBe(first.body.data.holdId);
    expect(replay.body.data.expiresAt).toBe(first.body.data.expiresAt);
    expect(replay.body.data.holdToken).toBe(first.body.data.holdToken);

    const mismatch = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Idempotency-Key', key)
      .send({ seatIds: [SEAT_F05] });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('reclaims expired holds and preserves old guest hold if replacement seats fail', async () => {
    const store = createInMemoryStore('2026-12-14T10:00:00.000Z');
    const { app } = createTestApp(store);

    const guestHold = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    expect(guestHold.status).toBe(201);

    const failedReplace = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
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

    const mapAfterExpiry = await request(app).get(`/api/v1/showtimes/${SHOWTIME_ID}/seats`);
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

  it('enforces guest max 3 active holds per IP and returns 404/409/204 properly on DELETE', async () => {
    const store = createInMemoryStore();
    const { app } = createTestApp(store);

    const h1 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F05] });
    const h2 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Idempotency-Key', randomUUID())
      .send({ seatIds: [SEAT_F06] });
    const h3 = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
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

    // Re-hold SEAT_F05 (3rd active hold), then 4th from same IP must return 429
    const h3Again = await request(app)
      .post(`/api/v1/showtimes/${SHOWTIME_ID}/seat-holds`)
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
});
