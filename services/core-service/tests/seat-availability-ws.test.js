import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createLifecycleController } from '@cinebook/contracts/lifecycle';
import { startServer } from '../src/server.js';
import {
  createSeatAvailabilityBus,
  createSeatAvailabilityWsServer,
  createSeatReservationsService,
} from '../src/modules/seat-reservations/index.js';
import {
  createBookingSweeper,
  createCheckoutService,
  createRefundService,
  createWebhookService,
} from '../src/modules/bookings/index.js';
import { loadCoreRuntimeEntrypointOptions } from '../src/shared/runtime-assembly.js';

const WEB_ORIGIN = 'http://localhost:5173';
const HOLD_SECRET = 'test-hold-secret-at-least-32-characters-long';
const IP_PEPPER = 'test-ip-pepper-at-least-32-characters-long';
const WEBHOOK_SECRET = 'test-webhook-secret-at-least-32-chars';
const QR_SECRET = 'test-qr-secret-at-least-32-characters-long';

const SHOWTIME_A = '31000000-0000-4000-8000-000000000001';
const SHOWTIME_B = '31000000-0000-4000-8000-000000000002';
const SHOWTIME_DRAFT = '31000000-0000-4000-8000-000000000007';
const SEAT_1 = '50000000-0000-4000-8000-000000000001';
const SEAT_2 = '50000000-0000-4000-8000-000000000002';
const USER_A = '10000000-0000-4000-8000-000000000001';
const USER_B = '10000000-0000-4000-8000-000000000002';

function createUnifiedMemoryStore({
  initialNow = '2026-12-27T10:00:00.000Z',
  failCommit = false,
  buildEmailSnapshot = () => null,
} = {}) {
  let nowMs = Date.parse(initialNow);
  let nextSeqId = 1;
  const idempMap = new Map();
  const holds = new Map();
  const bookings = new Map();
  const webhookEvents = new Set();

  const showtimes = new Map([
    [
      SHOWTIME_A,
      {
        id: SHOWTIME_A,
        cinemaId: '30000000-0000-4000-8000-000000000001',
        roomId: '40000000-0000-4000-8000-000000000001',
        movieTitle: 'Bong Toi Cat Do',
        movieStatus: 'now_showing',
        format: 'IMAX',
        startAt: '2027-06-15T19:00:00.000Z',
        endAt: '2027-06-15T21:00:00.000Z',
        status: 'on_sale',
      },
    ],
    [
      SHOWTIME_B,
      {
        id: SHOWTIME_B,
        cinemaId: '30000000-0000-4000-8000-000000000001',
        roomId: '40000000-0000-4000-8000-000000000001',
        movieTitle: 'Dem Mua Ben Nghe',
        movieStatus: 'now_showing',
        format: '2D',
        startAt: '2027-06-15T21:30:00.000Z',
        endAt: '2027-06-15T23:10:00.000Z',
        status: 'on_sale',
      },
    ],
    [
      SHOWTIME_DRAFT,
      {
        id: SHOWTIME_DRAFT,
        cinemaId: '30000000-0000-4000-8000-000000000001',
        roomId: '40000000-0000-4000-8000-000000000001',
        movieTitle: 'Draft Film',
        movieStatus: 'now_showing',
        format: '2D',
        startAt: '2027-06-16T18:00:00.000Z',
        endAt: '2027-06-16T19:35:00.000Z',
        status: 'draft',
      },
    ],
  ]);

  const showtimeSeats = new Map([
    [
      `${SHOWTIME_A}:${SEAT_1}`,
      {
        seatId: SEAT_1,
        seatCode: 'A01',
        rowLabel: 'A',
        seatNumber: 1,
        positionX: 0,
        positionY: 0,
        seatType: 'NORMAL',
        physicalStatus: 'ACTIVE',
        status: 'AVAILABLE',
        currentHoldId: null,
        holdExpiresAt: null,
        currentBookingId: null,
      },
    ],
    [
      `${SHOWTIME_A}:${SEAT_2}`,
      {
        seatId: SEAT_2,
        seatCode: 'A02',
        rowLabel: 'A',
        seatNumber: 2,
        positionX: 1,
        positionY: 0,
        seatType: 'VIP',
        physicalStatus: 'ACTIVE',
        status: 'AVAILABLE',
        currentHoldId: null,
        holdExpiresAt: null,
        currentBookingId: null,
      },
    ],
    [
      `${SHOWTIME_B}:${SEAT_1}`,
      {
        seatId: SEAT_1,
        seatCode: 'A01',
        rowLabel: 'A',
        seatNumber: 1,
        positionX: 0,
        positionY: 0,
        seatType: 'NORMAL',
        physicalStatus: 'ACTIVE',
        status: 'AVAILABLE',
        currentHoldId: null,
        holdExpiresAt: null,
        currentBookingId: null,
      },
    ],
  ]);

  const txApi = {
    getClock: async () => new Date(nowMs),
    acquireGuestSessionAdvisoryLock: async () => {},
    acquireGuestIpAdvisoryLock: async () => {},
    acquireCustomerShowtimeAdvisoryLock: async () => {},
    readHoldSummaryUnlocked: async (holdId) => holds.get(holdId) ?? null,
    findCustomerActiveHoldUnlocked: async (userId, showtimeId) =>
      [...holds.values()].find(
        (h) => h.userId === userId && h.showtimeId === showtimeId && h.status === 'ACTIVE',
      ) ?? null,
    findIdempotencyRecord: async (actorKey, scope, key) =>
      idempMap.get(`${actorKey}:${scope}:${key}`) ?? null,
    lockShowtimeScopeForHold: async (showtimeId) => showtimes.get(showtimeId) ?? null,
    lockShowtimeForCheckout: async (showtimeId) => showtimes.get(showtimeId) ?? null,
    lockShowtimeSeats: async (showtimeId, seatIds) =>
      seatIds.map((id) => showtimeSeats.get(`${showtimeId}:${id}`)).filter(Boolean),
    lockHoldForUpdate: async (holdId) => holds.get(holdId) ?? null,
    releaseHoldAndSeatsCas: async ({ showtimeId, holdId, releaseSeatIds, nextHoldStatus }) => {
      const hold = holds.get(holdId);
      if (hold) hold.status = nextHoldStatus;
      for (const seatId of releaseSeatIds) {
        const seat = showtimeSeats.get(`${showtimeId}:${seatId}`);
        if (seat && seat.currentHoldId === holdId) {
          seat.status = 'AVAILABLE';
          seat.currentHoldId = null;
          seat.holdExpiresAt = null;
        }
      }
    },
    expireHoldAndReleaseSeatsCas: async ({ showtimeId, holdId, seatIds }) => {
      await txApi.releaseHoldAndSeatsCas({
        showtimeId,
        holdId,
        releaseSeatIds: seatIds,
        nextHoldStatus: 'EXPIRED',
      });
    },
    insertHoldWithSeats: async ({
      showtimeId,
      actorType,
      userId,
      holdKeyVersion,
      seatIds,
      now,
      actorKey,
      idempotencyKey,
      requestHash,
    }) => {
      const id = randomUUID();
      const expiresAt = new Date(now.getTime() + 7 * 60 * 1000).toISOString();
      const hold = {
        id,
        showtimeId,
        actorType,
        userId,
        holdKeyVersion,
        seatIds: [...seatIds],
        status: 'ACTIVE',
        expiresAt,
      };
      holds.set(id, hold);
      idempMap.set(`${actorKey}:CREATE_HOLD:${idempotencyKey}`, { requestHash, resourceId: id });
      for (const seatId of seatIds) {
        const seat = showtimeSeats.get(`${showtimeId}:${seatId}`);
        if (seat) {
          seat.status = 'HELD';
          seat.currentHoldId = id;
          seat.holdExpiresAt = expiresAt;
        }
      }
      return hold;
    },
    recordHoldReleasedEvent: async () => {},
    createPendingBooking: async ({
      bookingId,
      bookingCode,
      holdId,
      userId,
      guestName,
      guestEmail,
      guestPhone,
      showtimeId,
      expiresAt,
      subtotalVnd,
      totalVnd,
      seatLines,
      actorKey,
      idempotencyKey,
      requestHash,
    }) => {
      const hold = holds.get(holdId);
      if (hold) hold.status = 'CONVERTED';
      const booking = {
        id: bookingId,
        bookingCode,
        holdId,
        userId,
        guestName,
        guestEmail,
        guestPhone,
        showtimeId,
        status: 'PENDING_PAYMENT',
        refundStatus: 'NONE',
        refundAttempt: 0,
        expiresAt,
        subtotalVnd,
        totalVnd,
        paymentId: null,
        paymentUrl: null,
        seatLines: seatLines.map((line, idx) => ({ ...line, id: `line-${nextSeqId++}-${idx}` })),
        seatIds: seatLines.map((line) => line.seatId),
        combos: [],
        notificationRetryCount: 0,
        notificationStatus: 'NONE',
      };
      bookings.set(bookingId, booking);
      idempMap.set(`${actorKey}:CREATE_BOOKING:${idempotencyKey}`, {
        requestHash,
        resourceId: bookingId,
      });
      return booking;
    },
    backfillBookingPaymentCoalesce: async ({ bookingId, paymentId, paymentUrl }) => {
      const b = bookings.get(bookingId);
      if (b && !b.paymentId) {
        b.paymentId = paymentId;
        b.paymentUrl = paymentUrl;
      }
      return b;
    },
    findBookingSummaryByCodeUnlocked: async (code) =>
      [...bookings.values()].find((b) => b.bookingCode === code) ?? null,
    readBookingSummaryUnlocked: async (id) => bookings.get(id) ?? null,
    lockBookingForUpdate: async (id) => bookings.get(id) ?? null,
    lockTicketsByBookingForUpdate: async () => [],
    insertWebhookEventIfNew: async ({ eventId }) => {
      if (webhookEvents.has(eventId)) return false;
      webhookEvents.add(eventId);
      return true;
    },
    confirmBookingBookSeatsAndIssueTickets: async ({
      bookingId,
      showtimeId,
      seatIds,
      tickets = [],
      now,
    }) => {
      const b = bookings.get(bookingId);
      if (b) {
        b.status = 'CONFIRMED';
        b.confirmedAt = now.toISOString();
        b.tickets = tickets;
      }
      for (const seatId of seatIds) {
        const seat = showtimeSeats.get(`${showtimeId}:${seatId}`);
        if (seat) {
          seat.status = 'BOOKED';
          seat.currentHoldId = null;
          seat.holdExpiresAt = null;
          seat.currentBookingId = bookingId;
        }
      }
    },
    markBookingPaymentFailedAndReleaseSeatsCas: async ({
      bookingId,
      holdId,
      showtimeId,
      seatIds,
    }) => {
      const b = bookings.get(bookingId);
      if (b) b.status = 'PAYMENT_FAILED';
      await txApi.releaseHoldAndSeatsCas({
        showtimeId,
        holdId,
        releaseSeatIds: seatIds,
        nextHoldStatus: 'RELEASED',
      });
    },
    claimConfirmedBookingRefund: async ({ bookingId, refundAttempt, now }) => {
      const b = bookings.get(bookingId);
      if (b) {
        b.refundStatus = 'PENDING';
        b.refundAttempt = refundAttempt;
        b.refundRequestedAt = now.toISOString();
      }
      return b;
    },
    expirePendingBookingAndHoldCas: async ({ bookingId, holdId, showtimeId, seatIds }) => {
      const b = bookings.get(bookingId);
      if (b) b.status = 'EXPIRED';
      await txApi.expireHoldAndReleaseSeatsCas({ showtimeId, holdId, seatIds });
    },
    completeConfirmedBookingRefund: async ({
      bookingId,
      showtimeId,
      seatIds,
      refundId,
      refundedAmountVnd,
    }) => {
      const b = bookings.get(bookingId);
      if (b) {
        b.status = 'CANCELLED';
        b.refundStatus = 'SUCCEEDED';
        b.refundId = refundId;
        b.refundedAmountVnd = refundedAmountVnd;
      }
      for (const seatId of seatIds) {
        const seat = showtimeSeats.get(`${showtimeId}:${seatId}`);
        if (seat) {
          seat.status = 'AVAILABLE';
          seat.currentBookingId = null;
          seat.currentHoldId = null;
        }
      }
      return b;
    },
    buildInitialBookingTicketEmailSnapshot: async (bookingId) =>
      buildEmailSnapshot(bookingId, bookings.get(bookingId)),
    updateBookingNotificationState: async () => {},
  };

  return {
    advanceMs: (ms) => {
      nowMs += ms;
    },
    setFailCommit: (val) => {
      failCommit = val;
    },
    withTransaction: async (fn) => {
      const out = await fn(txApi);
      if (failCommit) {
        throw new Error('Simulated transaction commit failure');
      }
      return out;
    },
    getSeatMapData: async (showtimeId) => {
      const st = showtimes.get(showtimeId);
      if (!st) return null;
      return {
        showtime: st,
        serverNow: new Date(nowMs).toISOString(),
        seats: [...showtimeSeats.entries()]
          .filter(([k]) => k.startsWith(`${showtimeId}:`))
          .map(([, v]) => ({ ...v })),
      };
    },
    findExpiredPendingBookingIds: async () =>
      [...bookings.values()]
        .filter((b) => b.status === 'PENDING_PAYMENT' && Date.parse(b.expiresAt) <= nowMs)
        .map((b) => b.id),
    findExpiredActiveHoldIds: async () =>
      [...holds.values()]
        .filter((h) => h.status === 'ACTIVE' && Date.parse(h.expiresAt) <= nowMs)
        .map((h) => h.id),
    findRefundRetryCandidateIds: async () => [],
    findNotificationRetryCandidateIds: async () => [],
  };
}

function connectWs(url, { origin = WEB_ORIGIN, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin, headers });
    const messages = [];
    ws.on('message', (data) => {
      messages.push(JSON.parse(String(data)));
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('unexpected-response', (_req, res) => {
      reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { statusCode: res.statusCode }));
    });
    ws.once('error', (err) => reject(err));
  });
}

async function waitForMessage(messages, predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for WS message. Received: ${JSON.stringify(messages)}`);
}

function signWebhook({ rawBody, eventId, secret = WEBHOOK_SECRET, timestamp }) {
  const mac = createHmac('sha256', secret)
    .update(`${timestamp}.${eventId}.${rawBody}`)
    .digest('hex');
  return {
    'content-type': 'application/json',
    'x-webhook-timestamp': String(timestamp),
    'x-webhook-event-id': eventId,
    'x-webhook-signature': `v1=${mac}`,
  };
}

describe('EXT-04 WebSocket Seat Availability integration & security', () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()();
    }
  });

  async function startTestRuntime({
    maxConnectionsPerIp = 10,
    maxTotalConnections = 500,
    maxConnectionsPerShowtime = 200,
    trustedProxyIps = [],
    maxBufferedAmountBytes = 64 * 1024,
    upgradeTimeoutMs = 5_000,
    checkShowtimeAccess,
    availabilityBusOverride,
    buildEmailSnapshot,
    onSendBookingTicketsEmail,
    onOpsAlert,
  } = {}) {
    const store = createUnifiedMemoryStore(buildEmailSnapshot ? { buildEmailSnapshot } : undefined);
    const bus = availabilityBusOverride ?? createSeatAvailabilityBus();
    const pricingProvider = {
      quoteShowtimeSeats: async (_st, seats) =>
        seats.map((s) => ({ seatId: s.seatId, seatType: s.seatType, priceVnd: 100000 })),
      resolveCheckoutPricing: async ({ seatIds }) => ({
        seatQuotes: seatIds.map((seatId, idx) => ({
          seatId,
          seatCode: `A0${idx + 1}`,
          seatType: 'NORMAL',
          ruleId: '60000000-0000-4000-8000-000000000001',
          priceVnd: 100000,
        })),
        comboQuotes: [],
      }),
    };
    const paymentClient = {
      createPayment: async ({ bookingReference }) => ({
        paymentId: randomUUID(),
        paymentUrl: `http://localhost:5173/payment/mock?paymentId=${randomUUID()}&ref=${bookingReference}`,
      }),
      refundPayment: async (paymentId, { bookingReference, amountVnd }) => ({
        status: 'REFUNDED',
        refundId: randomUUID(),
        paymentId,
        bookingReference,
        amountVnd,
      }),
    };

    const srService = createSeatReservationsService({
      store,
      pricingProvider,
      holdSecret: HOLD_SECRET,
      ipHashPepper: IP_PEPPER,
      availabilityBus: bus,
    });
    const checkoutService = createCheckoutService({
      store,
      pricingProvider,
      paymentClient,
      holdSecret: HOLD_SECRET,
      availabilityBus: bus,
    });
    const webhookService = createWebhookService({
      store,
      webhookSecret: WEBHOOK_SECRET,
      qrSecret: QR_SECRET,
      availabilityBus: bus,
      ...(onSendBookingTicketsEmail ? { onSendBookingTicketsEmail } : {}),
      ...(onOpsAlert ? { onOpsAlert } : {}),
    });
    const refundService = createRefundService({
      store,
      paymentClient,
      availabilityBus: bus,
    });
    const sweeper = createBookingSweeper({
      store,
      refundService,
      notificationClient: null,
      qrSecret: QR_SECRET,
      availabilityBus: bus,
    });

    const server = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    const lifecycle = createLifecycleController({
      service: 'core-ws-test',
      shutdownTimeoutMs: 500,
    });
    const wsServer = createSeatAvailabilityWsServer({
      bus,
      checkShowtimeAccess: checkShowtimeAccess
        ? (id, options) => checkShowtimeAccess(id, srService, options)
        : (id, options) => srService.checkShowtimeAccessForWs(id, options),
      allowedOrigins: [WEB_ORIGIN],
      trustedProxyIps,
      maxConnectionsPerIp,
      maxTotalConnections,
      maxConnectionsPerShowtime,
      maxBufferedAmountBytes,
      upgradeTimeoutMs,
    });
    wsServer.attachToServer(server, { lifecycle });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    cleanups.push(async () => {
      await wsServer.close();
      await new Promise((resolve) => server.close(resolve));
    });

    return {
      port,
      baseUrl: `ws://127.0.0.1:${port}/ws/v1/showtimes`,
      store,
      bus,
      srService,
      checkoutService,
      webhookService,
      refundService,
      sweeper,
      wsServer,
      lifecycle,
    };
  }

  it('broadcasts sanitized HOLD_CREATED, conflict-safe, HOLD_RELEASED, BOOKING_CONFIRMED, BOOKING_CANCELLED, PAYMENT_FAILED & BOOKING_EXPIRED events and keeps showtimes isolated', async () => {
    const rt = await startTestRuntime();

    const clientA1 = await connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    const clientA2 = await connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    const clientB = await connectWs(`${rt.baseUrl}/${SHOWTIME_B}/seats`);
    cleanups.push(
      async () => clientA1.ws.close(),
      async () => clientA2.ws.close(),
      async () => clientB.ws.close(),
    );

    const connMsg = await waitForMessage(
      clientA1.messages,
      (m) => m.type === 'seat_availability.connected',
    );
    expect(connMsg.showtimeId).toBe(SHOWTIME_A);

    // 1. User A holds SEAT_1 -> Client A2 receives sanitized HOLD_CREATED
    const holdRes = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_1],
      idempotencyKey: randomUUID(),
      userId: USER_A,
      clientIp: '127.0.0.1',
    });

    const evHold = await waitForMessage(clientA2.messages, (m) => m.reason === 'HOLD_CREATED');
    expect(evHold).toMatchObject({
      type: 'seat_availability.changed',
      version: 1,
      showtimeId: SHOWTIME_A,
      reason: 'HOLD_CREATED',
      seatIds: [SEAT_1],
    });
    for (const forbidden of ['holdId', 'holdToken', 'userId', 'bookingCode', 'guestEmail']) {
      expect(Object.hasOwn(evHold, forbidden)).toBe(false);
    }

    // 2. Concurrent conflicting hold from User B is rejected (409 SEAT_CONFLICT) without spurious WS event
    await expect(
      rt.srService.createSeatHold({
        showtimeId: SHOWTIME_A,
        seatIds: [SEAT_1],
        idempotencyKey: randomUUID(),
        userId: USER_B,
        clientIp: '127.0.0.1',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'SEAT_CONFLICT' });

    // 3. Release -> HOLD_RELEASED
    await rt.srService.releaseSeatHold({ holdId: holdRes.hold.holdId, userId: USER_A });
    const evRelease = await waitForMessage(clientA2.messages, (m) => m.reason === 'HOLD_RELEASED');
    expect(evRelease.seatIds).toEqual([SEAT_1]);

    // 4. Hold -> Checkout -> Webhook SUCCEEDED -> BOOKING_CONFIRMED -> Refund -> BOOKING_CANCELLED
    const hold2 = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_2],
      idempotencyKey: randomUUID(),
      userId: USER_A,
      clientIp: '127.0.0.1',
    });
    const booked = await rt.checkoutService.createBooking({
      holdId: hold2.hold.holdId,
      acceptedTotalVnd: 100000,
      comboItems: [],
      idempotencyKey: randomUUID(),
      userId: USER_A,
    });
    const eventId1 = randomUUID();
    const body1 = JSON.stringify({
      eventId: eventId1,
      eventType: 'PAYMENT_SUCCEEDED',
      occurredAt: '2026-12-27T10:01:00.000Z',
      bookingReference: booked.booking.bookingCode,
      paymentId: booked.booking.payment.paymentId,
      status: 'SUCCEEDED',
      amountVnd: 100000,
    });
    const ts1 = Math.floor(Date.now() / 1000);
    await rt.webhookService.handlePaymentEvent({
      rawBody: body1,
      headers: signWebhook({ rawBody: body1, eventId: eventId1, timestamp: ts1 }),
      nowSeconds: ts1,
    });
    const evConfirmed = await waitForMessage(
      clientA2.messages,
      (m) => m.reason === 'BOOKING_CONFIRMED',
    );
    expect(evConfirmed.seatIds).toEqual([SEAT_2]);
    expect(evConfirmed.bookingCode).toBeUndefined();

    // Refund (CONFIRMED -> CANCELLED) -> BOOKING_CANCELLED
    const refundOut = await rt.refundService.requestCancellation({
      bookingId: booked.booking.bookingId,
      userId: USER_A,
    });
    expect(refundOut.data.status).toBe('CANCELLED');
    const evCancelled = await waitForMessage(
      clientA2.messages,
      (m) => m.reason === 'BOOKING_CANCELLED',
    );
    expect(evCancelled.seatIds).toEqual([SEAT_2]);

    // 5. Failed payment returns seats and broadcasts PAYMENT_FAILED.
    const holdFailed = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_2],
      idempotencyKey: randomUUID(),
      userId: USER_B,
      clientIp: '127.0.0.1',
    });
    const failedBooking = await rt.checkoutService.createBooking({
      holdId: holdFailed.hold.holdId,
      acceptedTotalVnd: 100000,
      comboItems: [],
      idempotencyKey: randomUUID(),
      userId: USER_B,
    });
    const failedEventId = randomUUID();
    const failedBody = JSON.stringify({
      eventId: failedEventId,
      eventType: 'PAYMENT_FAILED',
      occurredAt: '2026-12-27T10:02:00.000Z',
      bookingReference: failedBooking.booking.bookingCode,
      paymentId: failedBooking.booking.payment.paymentId,
      status: 'FAILED',
      amountVnd: 100000,
    });
    const failedTimestamp = Math.floor(Date.now() / 1000);
    await rt.webhookService.handlePaymentEvent({
      rawBody: failedBody,
      headers: signWebhook({
        rawBody: failedBody,
        eventId: failedEventId,
        timestamp: failedTimestamp,
      }),
      nowSeconds: failedTimestamp,
    });
    const evFailed = await waitForMessage(clientA2.messages, (m) => m.reason === 'PAYMENT_FAILED');
    expect(evFailed.seatIds).toEqual([SEAT_2]);

    // 6. Checkout cleanup of an expired hold broadcasts HOLD_EXPIRED after commit.
    const expiredHold = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_1],
      idempotencyKey: randomUUID(),
      userId: USER_B,
      clientIp: '127.0.0.1',
    });
    rt.store.advanceMs(8 * 60 * 1000);
    await expect(
      rt.checkoutService.createBooking({
        holdId: expiredHold.hold.holdId,
        acceptedTotalVnd: 100000,
        comboItems: [],
        idempotencyKey: randomUUID(),
        userId: USER_B,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'HOLD_EXPIRED' });
    const evHoldExpired = await waitForMessage(
      clientA2.messages,
      (m) => m.reason === 'HOLD_EXPIRED',
    );
    expect(evHoldExpired.seatIds).toEqual([SEAT_1]);

    // 7. Expiry via sweeper -> BOOKING_EXPIRED.
    const hold3 = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_1],
      idempotencyKey: randomUUID(),
      userId: USER_B,
      clientIp: '127.0.0.1',
    });
    await rt.checkoutService.createBooking({
      holdId: hold3.hold.holdId,
      acceptedTotalVnd: 100000,
      comboItems: [],
      idempotencyKey: randomUUID(),
      userId: USER_B,
    });
    rt.store.advanceMs(8 * 60 * 1000);
    await rt.sweeper.expirePendingBookings();
    const evExpired = await waitForMessage(
      clientA2.messages,
      (m) => m.reason === 'BOOKING_EXPIRED',
    );
    expect(evExpired.seatIds).toEqual([SEAT_1]);

    // 8. Rolled-back transaction emits 0 events.
    const seqBeforeRollback = rt.bus.getStats().lastSeq;
    rt.store.setFailCommit(true);
    await expect(
      rt.srService.createSeatHold({
        showtimeId: SHOWTIME_A,
        seatIds: [SEAT_1],
        idempotencyKey: randomUUID(),
        userId: USER_A,
        clientIp: '127.0.0.1',
      }),
    ).rejects.toThrow(/commit failure/);
    rt.store.setFailCommit(false);
    expect(rt.bus.getStats().lastSeq).toBe(seqBeforeRollback);

    // 7. Showtime B subscriber received zero events from Showtime A
    expect(clientB.messages.filter((m) => m.type === 'seat_availability.changed')).toHaveLength(0);
  });

  it('enforces origin allowlist, UUID path validation, showtime status, per-IP caps, frame guard, and graceful shutdown', async () => {
    const rt = await startTestRuntime({ maxConnectionsPerIp: 1 });

    await expect(
      connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`, { origin: 'https://evil.example' }),
    ).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(connectWs(`${rt.baseUrl}/not-a-uuid/seats`)).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(connectWs(`${rt.baseUrl}/${SHOWTIME_DRAFT}/seats`)).rejects.toMatchObject({
      statusCode: 404,
    });

    const first = await connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    cleanups.push(async () => first.ws.close());

    // Second connection from same IP exceeds maxConnectionsPerIp=1 -> 429
    await expect(connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`)).rejects.toMatchObject({
      statusCode: 429,
    });

    // Supports tiny ping control frame
    first.ws.send(JSON.stringify({ type: 'ping' }));
    const pong = await waitForMessage(first.messages, (m) => m.type === 'pong');
    expect(pong.type).toBe('pong');

    // Rejects disallowed client message with 1008
    const closedPromise = new Promise((resolve) => first.ws.once('close', (code) => resolve(code)));
    first.ws.send(JSON.stringify({ type: 'spoof_hold' }));
    expect(await closedPromise).toBe(1008);

    // Fail-closed runtime assembly guard when WS flag is enabled without ENABLE_TV4_SEAT_RESERVATIONS
    await expect(
      loadCoreRuntimeEntrypointOptions({
        NODE_ENV: 'test',
        ENABLE_CORE_AUTH: 'true',
        ENABLE_TV4_SEAT_AVAILABILITY_WS: 'true',
        JWT_ACCESS_PRIVATE_KEY: 'unused',
      }),
    ).rejects.toThrow(/ENABLE_TV4_SEAT_RESERVATIONS/);

    const shutdownClient = await connectWs(`${rt.baseUrl}/${SHOWTIME_B}/seats`);
    const shutdownCode = new Promise((resolve) => {
      shutdownClient.ws.once('close', (code) => resolve(code));
    });
    await rt.wsServer.close();
    expect(await shutdownCode).toBe(1001);
    expect(rt.bus.getStats().subscriberCount).toBe(0);
  });

  it('reserves connection capacity while showtime authorization is pending', async () => {
    let releaseAccessCheck;
    let markAccessCheckStarted;
    const accessCheckStarted = new Promise((resolve) => {
      markAccessCheckStarted = resolve;
    });
    const accessCheckGate = new Promise((resolve) => {
      releaseAccessCheck = resolve;
    });
    const rt = await startTestRuntime({
      maxConnectionsPerIp: 1,
      checkShowtimeAccess: async (showtimeId, srService) => {
        markAccessCheckStarted();
        await accessCheckGate;
        return srService.checkShowtimeAccessForWs(showtimeId);
      },
    });

    const firstAttempt = connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    await accessCheckStarted;
    await expect(connectWs(`${rt.baseUrl}/${SHOWTIME_B}/seats`)).rejects.toMatchObject({
      statusCode: 429,
    });

    releaseAccessCheck();
    const first = await firstAttempt;
    cleanups.push(async () => first.ws.close());
  });

  it('closes upgrades awaiting showtime verification during shutdown', async () => {
    let releaseAccessCheck;
    let markAccessCheckStarted;
    const accessCheckStarted = new Promise((resolve) => {
      markAccessCheckStarted = resolve;
    });
    const accessCheckGate = new Promise((resolve) => {
      releaseAccessCheck = resolve;
    });
    const rt = await startTestRuntime({
      checkShowtimeAccess: async (showtimeId, srService) => {
        markAccessCheckStarted();
        await accessCheckGate;
        return srService.checkShowtimeAccessForWs(showtimeId);
      },
    });

    const pendingAttempt = connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    await accessCheckStarted;
    await rt.wsServer.close();
    await expect(pendingAttempt).rejects.toBeInstanceOf(Error);
    releaseAccessCheck();
  });

  it('enforces total and per-showtime connection limits', async () => {
    const totalLimited = await startTestRuntime({
      maxTotalConnections: 1,
      maxConnectionsPerIp: 10,
    });
    const first = await connectWs(`${totalLimited.baseUrl}/${SHOWTIME_A}/seats`);
    cleanups.push(async () => first.ws.close());
    await expect(connectWs(`${totalLimited.baseUrl}/${SHOWTIME_B}/seats`)).rejects.toMatchObject({
      statusCode: 503,
    });

    const showtimeLimited = await startTestRuntime({
      maxConnectionsPerIp: 10,
      maxConnectionsPerShowtime: 1,
    });
    const firstOnShowtime = await connectWs(`${showtimeLimited.baseUrl}/${SHOWTIME_A}/seats`);
    cleanups.push(async () => firstOnShowtime.ws.close());
    await expect(connectWs(`${showtimeLimited.baseUrl}/${SHOWTIME_A}/seats`)).rejects.toMatchObject(
      { statusCode: 429 },
    );
  });

  it('normalizes uppercase showtime UUIDs on WS subscribe so lowercase booking events deliver exactly once', async () => {
    const upperShowtimeId = '31000000-0000-4000-8000-00000000000A';
    const lowerShowtimeId = upperShowtimeId.toLowerCase();

    const rt = await startTestRuntime({
      checkShowtimeAccess: async (requestedShowtimeId, srService) => {
        expect(requestedShowtimeId).toBe(lowerShowtimeId);
        return srService.checkShowtimeAccessForWs(SHOWTIME_A);
      },
    });

    // 1. Direct bus normalization: subscribe with uppercase UUID, publish BOOKING_CONFIRMED with lowercase DB UUID
    const directEvents = [];
    const unsubscribeDirect = rt.bus.subscribe(upperShowtimeId, (ev) => directEvents.push(ev));
    const directOut = rt.bus.publishSeatAvailabilityChanged({
      showtimeId: lowerShowtimeId,
      reason: 'BOOKING_CONFIRMED',
      seatIds: [SEAT_1],
    });
    expect(directOut.deliveredCount).toBe(1);
    expect(directEvents).toHaveLength(1);
    expect(directEvents[0]).toMatchObject({
      showtimeId: lowerShowtimeId,
      reason: 'BOOKING_CONFIRMED',
      seatIds: [SEAT_1],
    });
    unsubscribeDirect();

    // 2. End-to-end WS client subscribed with uppercase UUID receives lowercase BOOKING_CONFIRMED once
    const upperClient = await connectWs(`${rt.baseUrl}/${upperShowtimeId}/seats`);
    cleanups.push(async () => upperClient.ws.close());
    const connectedMsg = await waitForMessage(
      upperClient.messages,
      (m) => m.type === 'seat_availability.connected',
    );
    expect(connectedMsg.showtimeId).toBe(lowerShowtimeId);

    const publishOut = rt.bus.publishSeatAvailabilityChanged({
      showtimeId: lowerShowtimeId,
      reason: 'BOOKING_CONFIRMED',
      seatIds: [SEAT_2],
    });
    expect(publishOut.deliveredCount).toBe(1);

    const evConfirmed = await waitForMessage(
      upperClient.messages,
      (m) => m.reason === 'BOOKING_CONFIRMED',
    );
    expect(evConfirmed).toMatchObject({
      type: 'seat_availability.changed',
      showtimeId: lowerShowtimeId,
      reason: 'BOOKING_CONFIRMED',
      seatIds: [SEAT_2],
    });
    expect(upperClient.messages.filter((m) => m.type === 'seat_availability.changed')).toHaveLength(
      1,
    );
  });

  it('WS-03: isolates post-commit event bus validation errors and throwing publish calls across all booking flows', async () => {
    const warnings = [];
    const realBus = createSeatAvailabilityBus({
      logger: { warn: (meta, msg) => warnings.push({ meta, msg }) },
    });
    expect(
      realBus.publishSeatAvailabilityChanged({ showtimeId: '', reason: 'HOLD_CREATED' }),
    ).toEqual({ event: null, deliveredCount: 0 });
    expect(
      realBus.publishSeatAvailabilityChanged({ showtimeId: SHOWTIME_A, reason: 'INVALID_REASON' }),
    ).toEqual({ event: null, deliveredCount: 0 });
    expect(
      realBus.publishSeatAvailabilityChanged({
        showtimeId: SHOWTIME_A,
        reason: 'HOLD_CREATED',
        occurredAt: 'not-a-timestamp',
      }),
    ).toEqual({ event: null, deliveredCount: 0 });
    expect(warnings).toHaveLength(3);

    const throwingBus = {
      subscribe: () => () => {},
      publishSeatAvailabilityChanged: () => {
        throw new Error('simulated event bus failure');
      },
      getStats: () => ({ showtimeCount: 0, subscriberCount: 0, lastSeq: 0 }),
    };
    const emailJobs = [];
    const opsAlerts = [];
    const rt = await startTestRuntime({
      availabilityBusOverride: throwingBus,
      buildEmailSnapshot: (_bookingId, booking) => ({
        bookingCode: booking.bookingCode,
        recipientEmail: 'ws-customer@example.test',
        recipientName: 'WS Customer',
        movieTitle: 'Bong Toi Cat Do',
        cinemaName: 'Cinebook Test Cinema',
        roomName: 'Room 01',
        showtimeStartIso: '2027-06-15T19:00:00.000Z',
        seats: ['A02'],
        combos: [],
        totalVnd: booking.totalVnd,
        tickets: (booking.tickets ?? []).map((t) => ({
          id: t.id,
          ticketCode: t.ticketCode,
          seatCode: t.seatCode,
          qrTokenHash: t.qrTokenHash,
          qrKeyVersion: t.qrKeyVersion,
        })),
      }),
      onSendBookingTicketsEmail: async (job) => {
        emailJobs.push(job);
        return { status: 'QUEUED', notificationId: randomUUID() };
      },
      onOpsAlert: (alert) => {
        opsAlerts.push(alert);
      },
    });

    // 1. createSeatHold & releaseSeatHold still succeed
    const holdRes = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_1],
      idempotencyKey: randomUUID(),
      userId: USER_A,
      clientIp: '127.0.0.1',
    });
    expect(holdRes.hold.holdId).toBeTruthy();

    const relRes = await rt.srService.releaseSeatHold({
      holdId: holdRes.hold.holdId,
      userId: USER_A,
    });
    expect(relRes).toEqual({ released: true, status: 'RELEASED' });

    // 2. checkout expired-hold cleanup still throws 409 HOLD_EXPIRED (never bus error)
    const expHold = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_1],
      idempotencyKey: randomUUID(),
      userId: USER_A,
      clientIp: '127.0.0.1',
    });
    rt.store.advanceMs(8 * 60 * 1000);
    await expect(
      rt.checkoutService.createBooking({
        holdId: expHold.hold.holdId,
        acceptedTotalVnd: 100000,
        idempotencyKey: randomUUID(),
        userId: USER_A,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'HOLD_EXPIRED' });

    // 3. webhook PAYMENT_SUCCEEDED still confirms booking & triggers email job
    const okHold = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_2],
      idempotencyKey: randomUUID(),
      userId: USER_A,
      clientIp: '127.0.0.1',
    });
    const booked = await rt.checkoutService.createBooking({
      holdId: okHold.hold.holdId,
      acceptedTotalVnd: 100000,
      comboItems: [],
      idempotencyKey: randomUUID(),
      userId: USER_A,
    });
    const confirmEventId = randomUUID();
    const confirmBody = JSON.stringify({
      eventId: confirmEventId,
      eventType: 'PAYMENT_SUCCEEDED',
      occurredAt: '2026-12-27T10:01:00.000Z',
      bookingReference: booked.booking.bookingCode,
      paymentId: booked.booking.payment.paymentId,
      status: 'SUCCEEDED',
      amountVnd: 100000,
    });
    const confirmTs = Math.floor(Date.now() / 1000);
    const whConfirm = await rt.webhookService.handlePaymentEvent({
      rawBody: confirmBody,
      headers: signWebhook({ rawBody: confirmBody, eventId: confirmEventId, timestamp: confirmTs }),
      nowSeconds: confirmTs,
    });
    expect(whConfirm.bookingStatus).toBe('CONFIRMED');
    expect(emailJobs).toHaveLength(1);
    expect(opsAlerts.some((a) => a.code === 'SEAT_AVAILABILITY_PUBLISH_FAILED')).toBe(true);

    // 4. refundService still cancels CONFIRMED booking cleanly
    const cancelRes = await rt.refundService.requestCancellation({
      bookingId: booked.booking.bookingId,
      userId: USER_A,
    });
    expect(cancelRes.data.status).toBe('CANCELLED');

    // 5. sweeper still expires pending bookings and active holds without throwing
    const pendHold = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_A,
      seatIds: [SEAT_1],
      idempotencyKey: randomUUID(),
      userId: USER_A,
      clientIp: '127.0.0.1',
    });
    await rt.checkoutService.createBooking({
      holdId: pendHold.hold.holdId,
      acceptedTotalVnd: 100000,
      comboItems: [],
      idempotencyKey: randomUUID(),
      userId: USER_A,
    });
    const expOnlyHold = await rt.srService.createSeatHold({
      showtimeId: SHOWTIME_B,
      seatIds: [SEAT_1],
      idempotencyKey: randomUUID(),
      userId: USER_B,
      clientIp: '127.0.0.1',
    });
    expect(expOnlyHold.hold.holdId).toBeTruthy();
    rt.store.advanceMs(20 * 60 * 1000);
    expect(await rt.sweeper.expirePendingBookings()).toBe(1);
    expect(await rt.sweeper.expireActiveSeatHolds()).toBe(1);
  });

  it('WS-04: terminates slow consumers exceeding maxBufferedAmountBytes and cleans up bus subscriptions', async () => {
    // 180 bytes allows seat_availability.connected (~140 bytes) while blocking a changed event (~230+ bytes).
    const rt = await startTestRuntime({ maxBufferedAmountBytes: 180 });
    const client = await connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    cleanups.push(async () => {
      if (client.ws.readyState < WebSocket.CLOSING) client.ws.close();
    });
    await waitForMessage(client.messages, (m) => m.type === 'seat_availability.connected');
    expect(rt.bus.getStats().subscriberCount).toBe(1);

    const closedPromise = new Promise((resolve) => {
      client.ws.once('close', () => resolve(true));
    });
    rt.bus.publishSeatAvailabilityChanged({
      showtimeId: SHOWTIME_A,
      reason: 'HOLD_CREATED',
      seatIds: [SEAT_1, SEAT_2],
    });

    await closedPromise;
    expect(rt.bus.getStats().subscriberCount).toBe(0);
    // Allow ws server-side close handler to remove the terminated socket from wss.clients.
    const waitStart = Date.now();
    while (rt.wsServer.getStats().connectedClients > 0 && Date.now() - waitStart < 1000) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(rt.wsServer.getStats().connectedClients).toBe(0);
  });

  it('WS-05: enforces trusted proxy policy fail-closed and parses X-Forwarded-For right-to-left only from trusted proxies', async () => {
    // Untrusted immediate peer: spoofed X-Forwarded-For MUST be ignored.
    const untrusted = await startTestRuntime({ maxConnectionsPerIp: 1, trustedProxyIps: [] });
    const u1 = await connectWs(`${untrusted.baseUrl}/${SHOWTIME_A}/seats`, {
      headers: { 'X-Forwarded-For': '198.51.100.1' },
    });
    cleanups.push(async () => u1.ws.close());
    await expect(
      connectWs(`${untrusted.baseUrl}/${SHOWTIME_B}/seats`, {
        headers: { 'X-Forwarded-For': '198.51.100.2' },
      }),
    ).rejects.toMatchObject({ statusCode: 429 });

    // Trusted proxy peer: walk right-to-left skipping trusted hops.
    const trusted = await startTestRuntime({
      maxConnectionsPerIp: 1,
      trustedProxyIps: ['127.0.0.1'],
    });
    const t1 = await connectWs(`${trusted.baseUrl}/${SHOWTIME_A}/seats`, {
      headers: { 'X-Forwarded-For': '203.0.113.1, 198.51.100.10' },
    });
    const t2 = await connectWs(`${trusted.baseUrl}/${SHOWTIME_A}/seats`, {
      headers: { 'X-Forwarded-For': '203.0.113.1, 198.51.100.11' },
    });
    cleanups.push(
      async () => t1.ws.close(),
      async () => t2.ws.close(),
    );
    await expect(
      connectWs(`${trusted.baseUrl}/${SHOWTIME_B}/seats`, {
        headers: { 'X-Forwarded-For': '203.0.113.99, 198.51.100.10' },
      }),
    ).rejects.toMatchObject({ statusCode: 429 });

    // Runtime env parsing defaults to empty array (fail-closed) and trims comma-separated list.
    const defaultRuntime = await loadCoreRuntimeEntrypointOptions(
      {
        ENABLE_TV4_SEAT_RESERVATIONS: 'true',
        ENABLE_TV4_SEAT_AVAILABILITY_WS: 'true',
        SEAT_HOLD_SECRET: HOLD_SECRET,
        SEAT_IP_HASH_PEPPER: IP_PEPPER,
      },
      undefined,
      { loadAuthConfigFn: () => undefined },
    );
    expect(defaultRuntime.wsConfig.trustedProxyIps).toEqual([]);

    const configuredRuntime = await loadCoreRuntimeEntrypointOptions(
      {
        ENABLE_TV4_SEAT_RESERVATIONS: 'true',
        ENABLE_TV4_SEAT_AVAILABILITY_WS: 'true',
        SEAT_HOLD_SECRET: HOLD_SECRET,
        SEAT_IP_HASH_PEPPER: IP_PEPPER,
        WS_TRUSTED_PROXY_IPS: ' 172.18.0.5 , 127.0.0.1 ',
      },
      undefined,
      { loadAuthConfigFn: () => undefined },
    );
    expect(configuredRuntime.wsConfig.trustedProxyIps).toEqual(['172.18.0.5', '127.0.0.1']);
  });

  it('WS-06: times out hanging checkShowtimeAccess with 503, aborts signal, and releases slot once settled', async () => {
    let shouldHang = true;
    let capturedSignal = null;
    let capturedTimeoutMs = null;
    const rt = await startTestRuntime({
      maxConnectionsPerIp: 1,
      upgradeTimeoutMs: 60,
      checkShowtimeAccess: async (showtimeId, srService, options) => {
        if (shouldHang) {
          capturedSignal = options?.signal ?? null;
          capturedTimeoutMs = options?.timeoutMs ?? null;
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => reject(new Error('Query cancelled on timeout')),
              { once: true },
            );
          });
        }
        return srService.checkShowtimeAccessForWs(showtimeId, options);
      },
    });

    await expect(connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`)).rejects.toMatchObject({
      statusCode: 503,
    });
    expect(capturedTimeoutMs).toBe(60);
    expect(capturedSignal?.aborted).toBe(true);

    // Wait one tick so the aborted promise settles and releases the in-flight quota.
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(rt.wsServer.getStats().inFlightChecks).toBe(0);

    shouldHang = false;
    const recovered = await connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    cleanups.push(async () => recovered.ws.close());
    await waitForMessage(recovered.messages, (m) => m.type === 'seat_availability.connected');
    expect(rt.wsServer.getStats().connectedClients).toBe(1);
  });

  it('P2: holds in-flight check quota across rapid disconnects until the DB check actually settles', async () => {
    let checkCalls = 0;
    let resolvePendingCheck;
    const rt = await startTestRuntime({
      maxConnectionsPerIp: 1,
      upgradeTimeoutMs: 5_000,
      checkShowtimeAccess: async () => {
        checkCalls += 1;
        return new Promise((resolve) => {
          resolvePendingCheck = resolve;
        });
      },
    });

    // Fire 1 initial connection, disconnect it immediately while DB check is still pending.
    const firstSocket = new WebSocket(`${rt.baseUrl}/${SHOWTIME_A}/seats`, { origin: WEB_ORIGIN });
    firstSocket.on('error', () => {});
    await new Promise((resolve) => setTimeout(resolve, 25));
    firstSocket.terminate();
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(checkCalls).toBe(1);
    expect(rt.wsServer.getStats().inFlightChecks).toBe(1);

    // 3 more rapid upgrade attempts while the first DB check has NOT settled must be rejected 429
    // without triggering additional DB checks.
    for (let i = 0; i < 3; i += 1) {
      await expect(connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`)).rejects.toMatchObject({
        statusCode: 429,
      });
    }
    expect(checkCalls).toBe(1);
    expect(rt.wsServer.getStats().inFlightChecks).toBe(1);

    // Once the in-flight check finally settles, quota releases and a new upgrade succeeds.
    resolvePendingCheck?.({
      id: SHOWTIME_A,
      status: 'on_sale',
      serverTime: new Date().toISOString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(rt.wsServer.getStats().inFlightChecks).toBe(0);

    const allowedPromise = connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checkCalls).toBe(2);
    resolvePendingCheck?.({
      id: SHOWTIME_A,
      status: 'on_sale',
      serverTime: new Date().toISOString(),
    });
    const allowed = await allowedPromise;
    cleanups.push(async () => allowed.ws.close());
    await waitForMessage(allowed.messages, (m) => m.type === 'seat_availability.connected');
  });

  it('P1: attaches WebSocket upgrade handler on real startServer() lifecycle after listen and shuts down cleanly', async () => {
    const bus = createSeatAvailabilityBus();
    const quietLogger = { info() {}, warn() {}, error() {}, debug() {} };
    const started = await startServer({
      loadConfigFn: () => ({
        port: 0,
        webOrigin: WEB_ORIGIN,
        nodeEnv: 'test',
        databaseUrl: 'postgresql://unused:unused@127.0.0.1:5432/unused',
      }),
      createDbClientFn: () => ({
        raw: async () => ({ rows: [{ ok: 1 }] }),
        destroy: async () => {},
      }),
      resolveRuntimeOptionsFn: async () => ({
        wsConfig: {
          enableSeatAvailabilityWs: true,
          trustedProxyIps: [],
        },
      }),
      createAppFn: () => {
        const app = express();
        app.locals.coreFeatureAssembly = {
          availabilityBus: bus,
          seatReservationsModule: {
            service: {
              checkShowtimeAccessForWs: async (showtimeId) => ({
                id: showtimeId,
                status: 'on_sale',
                serverTime: new Date().toISOString(),
              }),
            },
          },
        };
        return app;
      },
      logger: quietLogger,
      attachSignalHandlers: false,
    });

    cleanups.push(async () => {
      await started.stop('test_cleanup').catch(() => {});
    });

    const port = started.server.address().port;
    const client = await connectWs(`ws://127.0.0.1:${port}/ws/v1/showtimes/${SHOWTIME_A}/seats`);
    const connected = await waitForMessage(
      client.messages,
      (m) => m.type === 'seat_availability.connected',
    );
    expect(connected.showtimeId).toBe(SHOWTIME_A);

    bus.publishSeatAvailabilityChanged({
      showtimeId: SHOWTIME_A,
      reason: 'HOLD_CREATED',
      seatIds: [SEAT_1],
    });
    const changed = await waitForMessage(
      client.messages,
      (m) => m.type === 'seat_availability.changed',
    );
    expect(changed.reason).toBe('HOLD_CREATED');

    const closeCodePromise = new Promise((resolve) => {
      client.ws.once('close', (code) => resolve(code));
    });
    await started.stop('test');
    expect(await closeCodePromise).toBe(1001);
  });

  it('WS-06: cleanly releases pending upgrade reservation when server closes mid-flight', async () => {
    let resolvePending;
    const rt = await startTestRuntime({
      upgradeTimeoutMs: 5_000,
      checkShowtimeAccess: () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    });

    const pendingAttempt = connectWs(`${rt.baseUrl}/${SHOWTIME_A}/seats`).catch((err) => err);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await rt.wsServer.close();
    const err = await pendingAttempt;
    expect(err).toBeTruthy();

    // Resolving after shutdown must not throw or leak state.
    resolvePending?.({ id: SHOWTIME_A, status: 'on_sale', serverTime: new Date().toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(rt.wsServer.getStats().connectedClients).toBe(0);
    expect(rt.wsServer.getStats().closed).toBe(true);
  });

  it('SIGTERM: invokes bound original httpServer.close() without TypeError when closing while WS is open', async () => {
    const bus = createSeatAvailabilityBus();
    const server = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    const wsServer = createSeatAvailabilityWsServer({
      bus,
      checkShowtimeAccess: async (showtimeId) => ({
        id: showtimeId,
        status: 'on_sale',
        serverTime: new Date().toISOString(),
      }),
      allowedOrigins: [WEB_ORIGIN],
    });
    wsServer.attachToServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const client = await connectWs(`ws://127.0.0.1:${port}/ws/v1/showtimes/${SHOWTIME_A}/seats`);
    await waitForMessage(client.messages, (m) => m.type === 'seat_availability.connected');
    expect(bus.getStats().subscriberCount).toBe(1);
    const closeCodePromise = new Promise((resolve) => {
      client.ws.once('close', (code) => resolve(code));
    });
    const httpClosed = new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    const shutdown = wsServer.close();
    expect(wsServer.close()).toBe(shutdown);
    await Promise.all([httpClosed, shutdown]);
    expect(await closeCodePromise).toBe(1001);
    expect(wsServer.getStats().closed).toBe(true);
    expect(wsServer.getStats().connectedClients).toBe(0);
    expect(bus.getStats().subscriberCount).toBe(0);
  });
});
