import { createHmac, randomUUID } from 'node:crypto';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  createBookingsRouter,
  createBookingSweeper,
  createCheckoutService,
  createPaymentWebhookRouter,
  createRefundService,
  createWebhookService,
  deriveHoldToken,
  DomainError,
} from '../src/modules/bookings/index.js';

const HOLD_SECRET = 'test-hold-secret-at-least-16-chars';
const WEBHOOK_SECRET = 'test-webhook-secret-at-least-16';
const QR_SECRET = 'test-qr-secret-at-least-16-chars';

const SHOWTIME_ID = '01937650-1111-7000-8000-000000000001';
const ROOM_ID = '01937640-3333-7000-8000-000000000003';
const HOLD_ID = '01937651-8f2a-7c10-9a11-000000000004';
const SEAT_F05 = '01937640-4444-7000-8000-000000000101';
const SEAT_F06 = '01937640-4444-7000-8000-000000000102';
const RULE_ID = '60000000-0000-4000-8000-000000000002';
const USER_1 = '01937610-0001-7000-8000-000000000001';

function createBookingMemoryStore(initialNow = '2026-12-18T08:00:00.000Z') {
  let nowMs = Date.parse(initialNow);
  let lockChain = Promise.resolve();

  const state = {
    showtimes: new Map([
      [
        SHOWTIME_ID,
        {
          id: SHOWTIME_ID,
          roomId: ROOM_ID,
          cinemaId: '01937640-2222-7000-8000-000000000002',
          format: '2D',
          startAt: '2026-12-18T13:00:00.000Z',
          endAt: '2026-12-18T15:25:00.000Z',
          status: 'on_sale',
        },
      ],
    ]),
    showtimeSeats: new Map([
      [
        SEAT_F05,
        {
          id: randomUUID(),
          showtimeId: SHOWTIME_ID,
          seatId: SEAT_F05,
          status: 'HELD',
          currentHoldId: HOLD_ID,
          holdExpiresAt: '2026-12-18T08:07:00.000Z',
          currentBookingId: null,
        },
      ],
      [
        SEAT_F06,
        {
          id: randomUUID(),
          showtimeId: SHOWTIME_ID,
          seatId: SEAT_F06,
          status: 'HELD',
          currentHoldId: HOLD_ID,
          holdExpiresAt: '2026-12-18T08:07:00.000Z',
          currentBookingId: null,
        },
      ],
    ]),
    seatHolds: new Map([
      [
        HOLD_ID,
        {
          id: HOLD_ID,
          showtimeId: SHOWTIME_ID,
          actorType: 'GUEST',
          userId: null,
          holdKeyVersion: 1,
          status: 'ACTIVE',
          expiresAt: '2026-12-18T08:07:00.000Z',
          seatIds: [SEAT_F05, SEAT_F06],
        },
      ],
    ]),
    bookings: new Map(),
    tickets: new Map(),
    webhookEvents: new Map(),
    idempotency: new Map(),
    events: [],
  };

  function toBookingWithLines(b) {
    if (!b) return null;
    return {
      ...b,
      seatIds: [...b.seatIds],
      seatLines: b.seatLines.map((l) => ({ ...l })),
      combos: b.combos.map((c) => ({ ...c })),
    };
  }

  return {
    state,
    advanceClockMs(ms) {
      nowMs += ms;
    },
    async findExpiredPendingBookingIds(limit) {
      return [...state.bookings.values()]
        .filter((b) => b.status === 'PENDING_PAYMENT' && Date.parse(b.expiresAt) <= nowMs)
        .slice(0, limit)
        .map((b) => b.id);
    },
    async findExpiredActiveHoldIds(limit) {
      return [...state.seatHolds.values()]
        .filter((h) => h.status === 'ACTIVE' && Date.parse(h.expiresAt) <= nowMs)
        .slice(0, limit)
        .map((h) => h.id);
    },
    async findRefundRetryCandidateIds(limit) {
      return [...state.bookings.values()]
        .filter((b) => b.refundNextRetryAt && Date.parse(b.refundNextRetryAt) <= nowMs)
        .slice(0, limit)
        .map((b) => b.id);
    },
    async findNotificationRetryCandidateIds(limit) {
      return [...state.bookings.values()]
        .filter((b) => b.notificationNextRetryAt && Date.parse(b.notificationNextRetryAt) <= nowMs)
        .slice(0, limit)
        .map((b) => b.id);
    },
    async withTransaction(callback) {
      const next = lockChain.then(async () => {
        const snapshot = {
          showtimeSeats: new Map([...state.showtimeSeats.entries()].map(([k, v]) => [k, { ...v }])),
          seatHolds: new Map(
            [...state.seatHolds.entries()].map(([k, v]) => [k, { ...v, seatIds: [...v.seatIds] }]),
          ),
          bookings: new Map(
            [...state.bookings.entries()].map(([k, v]) => [k, toBookingWithLines(v)]),
          ),
          tickets: new Map([...state.tickets.entries()].map(([k, v]) => [k, { ...v }])),
          webhookEvents: new Map(state.webhookEvents),
          idempotency: new Map(state.idempotency),
          eventsLength: state.events.length,
        };

        try {
          const tx = {
            async getClock() {
              return new Date(nowMs);
            },
            async findIdempotencyRecord(actorKey, operation, key) {
              return state.idempotency.get(`${actorKey}:${operation}:${key}`) ?? null;
            },
            async readHoldSummaryUnlocked(holdId) {
              const h = state.seatHolds.get(holdId);
              return h ? { ...h, seatIds: [...h.seatIds] } : null;
            },
            async lockShowtimeScopeForHold(showtimeId) {
              return state.showtimes.get(showtimeId) ?? null;
            },
            async lockShowtimeSeats(showtimeId, seatIds) {
              return seatIds
                .map((id) => state.showtimeSeats.get(id))
                .filter((s) => s && s.showtimeId === showtimeId);
            },
            async lockHoldForUpdate(holdId) {
              const h = state.seatHolds.get(holdId);
              return h ? { ...h, seatIds: [...h.seatIds] } : null;
            },
            async expireHoldAndReleaseSeatsCas({ showtimeId, holdId, seatIds }) {
              const h = state.seatHolds.get(holdId);
              if (h && h.status === 'ACTIVE') h.status = 'EXPIRED';
              for (const id of seatIds) {
                const s = state.showtimeSeats.get(id);
                if (
                  s &&
                  s.showtimeId === showtimeId &&
                  s.status === 'HELD' &&
                  s.currentHoldId === holdId
                ) {
                  s.status = 'AVAILABLE';
                  s.currentHoldId = null;
                  s.holdExpiresAt = null;
                }
              }
            },
            async createPendingBooking(data) {
              const hold = state.seatHolds.get(data.holdId);
              hold.status = 'CONVERTED';
              const booking = {
                id: data.bookingId,
                bookingCode: data.bookingCode,
                holdId: data.holdId,
                userId: data.userId,
                guestName: data.guestName,
                guestEmail: data.guestEmail,
                guestPhone: data.guestPhone,
                showtimeId: data.showtimeId,
                showtimeStartAt: data.showtimeStartAt,
                showtimeEndAt: data.showtimeEndAt,
                status: 'PENDING_PAYMENT',
                refundStatus: 'NONE',
                refundAttempt: 0,
                refundRequestedAt: null,
                refundNextRetryAt: null,
                refundReason: null,
                refundAmountVnd: null,
                refundId: null,
                lastRefundError: null,
                notificationStatus: 'NONE',
                notificationRetryCount: 0,
                notificationResendCount: 0,
                notificationNextRetryAt: null,
                paymentId: null,
                paymentUrl: null,
                notificationId: null,
                subtotalVnd: data.subtotalVnd,
                totalVnd: data.totalVnd,
                expiresAt: data.expiresAt,
                confirmedAt: null,
                cancelledAt: null,
                seatIds: data.seatLines.map((l) => l.seatId),
                seatLines: data.seatLines.map((l) => ({ ...l, id: randomUUID() })),
                combos: data.comboLines,
              };
              state.bookings.set(booking.id, booking);
              state.idempotency.set(`${data.actorKey}:CREATE_BOOKING:${data.idempotencyKey}`, {
                requestHash: data.requestHash,
                resourceId: booking.id,
                statusCode: 201,
              });
              state.events.push({ bookingId: booking.id, eventType: 'BOOKING_CREATED' });
              return toBookingWithLines(booking);
            },
            async readBookingWithLines(bookingId) {
              return toBookingWithLines(state.bookings.get(bookingId));
            },
            async readBookingSummaryUnlocked(bookingId) {
              return toBookingWithLines(state.bookings.get(bookingId));
            },
            async findBookingSummaryByCodeUnlocked(code) {
              for (const b of state.bookings.values()) {
                if (b.bookingCode === code) return toBookingWithLines(b);
              }
              return null;
            },
            async lockBookingForUpdate(bookingId) {
              return toBookingWithLines(state.bookings.get(bookingId));
            },
            async lockTicketsByBookingForUpdate(bookingId) {
              return [...state.tickets.values()].filter((t) => t.bookingId === bookingId);
            },
            async backfillBookingPaymentCoalesce({ bookingId, paymentId, paymentUrl }) {
              const b = state.bookings.get(bookingId);
              if (!b.paymentId) b.paymentId = paymentId;
              if (!b.paymentUrl) b.paymentUrl = paymentUrl;
              return toBookingWithLines(b);
            },
            async insertBookingEvent(ev) {
              state.events.push(ev);
            },
            async insertWebhookEventIfNew(ev) {
              if (state.webhookEvents.has(ev.eventId)) return false;
              state.webhookEvents.set(ev.eventId, ev);
              return true;
            },
            async markBookingPaymentFailedAndReleaseSeatsCas({
              bookingId,
              holdId,
              showtimeId,
              seatIds,
            }) {
              const b = state.bookings.get(bookingId);
              b.status = 'PAYMENT_FAILED';
              const h = state.seatHolds.get(holdId);
              if (h) h.status = 'EXPIRED';
              for (const id of seatIds) {
                const s = state.showtimeSeats.get(id);
                if (
                  s &&
                  s.showtimeId === showtimeId &&
                  s.status === 'HELD' &&
                  s.currentHoldId === holdId
                ) {
                  s.status = 'AVAILABLE';
                  s.currentHoldId = null;
                  s.holdExpiresAt = null;
                }
              }
            },
            async confirmBookingBookSeatsAndIssueTickets({
              bookingId,
              showtimeId,
              seatIds,
              tickets,
              notificationNextRetryAt,
              now,
            }) {
              const b = state.bookings.get(bookingId);
              b.status = 'CONFIRMED';
              b.confirmedAt = now.toISOString();
              b.notificationStatus = 'NONE';
              b.notificationNextRetryAt = notificationNextRetryAt.toISOString();
              for (const id of seatIds) {
                const s = state.showtimeSeats.get(id);
                if (s && s.showtimeId === showtimeId) {
                  s.status = 'BOOKED';
                  s.currentBookingId = bookingId;
                  s.currentHoldId = null;
                  s.holdExpiresAt = null;
                }
              }
              for (const t of tickets) {
                state.tickets.set(t.id, { ...t, status: 'VALID' });
              }
            },
            async markLatePaymentRefundPending({
              bookingId,
              holdId,
              showtimeId,
              seatIds,
              wasPendingPayment,
              nextBookingStatus,
              refundAttempt,
              refundNextRetryAt,
              now,
            }) {
              const b = state.bookings.get(bookingId);
              b.status = nextBookingStatus;
              b.refundStatus = 'PENDING';
              b.refundAttempt = refundAttempt;
              b.refundRequestedAt = now.toISOString();
              b.refundNextRetryAt = refundNextRetryAt.toISOString();
              b.refundReason = 'LATE_PAYMENT_AFTER_HOLD_EXPIRY';
              if (wasPendingPayment) {
                const h = state.seatHolds.get(holdId);
                if (h) h.status = 'EXPIRED';
                for (const id of seatIds) {
                  const s = state.showtimeSeats.get(id);
                  if (
                    s &&
                    s.showtimeId === showtimeId &&
                    s.status === 'HELD' &&
                    s.currentHoldId === holdId
                  ) {
                    s.status = 'AVAILABLE';
                    s.currentHoldId = null;
                    s.holdExpiresAt = null;
                  }
                }
              }
            },
            async flagBookingManualReviewAnomaly({
              bookingId,
              refundReason,
              refundAmountVnd,
              lastError,
            }) {
              const b = state.bookings.get(bookingId);
              b.refundStatus = 'MANUAL_REVIEW';
              b.refundReason = refundReason;
              b.refundAmountVnd = refundAmountVnd;
              b.refundNextRetryAt = null;
              b.lastRefundError = lastError;
            },
            async claimConfirmedBookingRefund({
              bookingId,
              refundAttempt,
              refundReason,
              nextRetryAt,
              now,
            }) {
              const b = state.bookings.get(bookingId);
              b.refundStatus = 'PENDING';
              b.refundAttempt = refundAttempt;
              b.refundRequestedAt = now.toISOString();
              b.refundNextRetryAt = nextRetryAt.toISOString();
              b.refundReason = refundReason;
              return toBookingWithLines(b);
            },
            async claimLateBookingRefund({ bookingId, refundAttempt, nextRetryAt, now }) {
              const b = state.bookings.get(bookingId);
              b.refundStatus = 'PENDING';
              b.refundAttempt = refundAttempt;
              b.refundRequestedAt = now.toISOString();
              b.refundNextRetryAt = nextRetryAt.toISOString();
              return toBookingWithLines(b);
            },
            async updateBookingRefundSchedule({ bookingId, nextRetryAt, lastError }) {
              const b = state.bookings.get(bookingId);
              b.refundNextRetryAt = nextRetryAt ? nextRetryAt.toISOString() : null;
              b.lastRefundError = lastError ?? null;
              return toBookingWithLines(b);
            },
            async completeConfirmedBookingRefund({
              bookingId,
              showtimeId,
              seatIds,
              refundId,
              refundedAmountVnd,
              now,
            }) {
              const b = state.bookings.get(bookingId);
              b.status = 'CANCELLED';
              b.refundStatus = 'SUCCEEDED';
              b.refundNextRetryAt = null;
              b.refundId = refundId;
              b.refundAmountVnd = refundedAmountVnd;
              b.cancelledAt = now.toISOString();
              for (const id of seatIds) {
                const s = state.showtimeSeats.get(id);
                if (
                  s &&
                  s.showtimeId === showtimeId &&
                  s.status === 'BOOKED' &&
                  s.currentBookingId === bookingId
                ) {
                  s.status = 'AVAILABLE';
                  s.currentBookingId = null;
                }
              }
              for (const t of state.tickets.values()) {
                if (t.bookingId === bookingId) t.status = 'CANCELLED';
              }
              return toBookingWithLines(b);
            },
            async completeNonConfirmedBookingRefund({ bookingId, refundId }) {
              const b = state.bookings.get(bookingId);
              b.refundStatus = 'SUCCEEDED';
              b.refundNextRetryAt = null;
              b.refundId = refundId;
              return toBookingWithLines(b);
            },
            async markBookingRefundFailed({ bookingId, errorCode, nextRetryAt }) {
              const b = state.bookings.get(bookingId);
              b.refundStatus = 'FAILED';
              b.refundNextRetryAt = nextRetryAt ? nextRetryAt.toISOString() : null;
              b.lastRefundError = errorCode;
              return toBookingWithLines(b);
            },
            async markBookingRefundManualReview({ bookingId, errorCode }) {
              const b = state.bookings.get(bookingId);
              b.refundStatus = 'MANUAL_REVIEW';
              b.refundNextRetryAt = null;
              b.lastRefundError = errorCode;
              return toBookingWithLines(b);
            },
            async expirePendingBookingAndHoldCas({ bookingId, holdId, showtimeId, seatIds }) {
              const b = state.bookings.get(bookingId);
              if (b && b.status === 'PENDING_PAYMENT') b.status = 'EXPIRED';
              const h = state.seatHolds.get(holdId);
              if (h) h.status = 'EXPIRED';
              for (const id of seatIds) {
                const s = state.showtimeSeats.get(id);
                if (
                  s &&
                  s.showtimeId === showtimeId &&
                  s.status === 'HELD' &&
                  s.currentHoldId === holdId
                ) {
                  s.status = 'AVAILABLE';
                  s.currentHoldId = null;
                  s.holdExpiresAt = null;
                }
              }
            },
            async updateBookingNotificationState({
              bookingId,
              notificationStatus,
              notificationRetryCount,
              notificationNextRetryAt,
              notificationId,
            }) {
              const b = state.bookings.get(bookingId);
              b.notificationStatus = notificationStatus;
              b.notificationRetryCount = notificationRetryCount;
              b.notificationNextRetryAt = notificationNextRetryAt
                ? notificationNextRetryAt.toISOString()
                : null;
              b.notificationId = notificationId;
            },
            async readBookingTicketEmailSnapshot(bookingId) {
              const b = state.bookings.get(bookingId);
              if (!b) return null;
              const tickets = [...state.tickets.values()].filter((t) => t.bookingId === bookingId);
              return {
                bookingId: b.id,
                bookingCode: b.bookingCode,
                recipientEmail: b.guestEmail ?? 'customer@example.test',
                recipientName: b.guestName ?? 'Customer',
                movieTitle: 'Dune: Part Two',
                cinemaName: 'Cinebook Nguyen Du',
                roomName: 'Phong 02',
                showtimeStartIso: b.showtimeStartAt,
                seats: b.seatLines.map((s) => s.seatCode),
                combos: [],
                totalVnd: b.totalVnd,
                tickets,
              };
            },
          };

          return await callback(tx);
        } catch (err) {
          state.showtimeSeats = snapshot.showtimeSeats;
          state.seatHolds = snapshot.seatHolds;
          state.bookings = snapshot.bookings;
          state.tickets = snapshot.tickets;
          state.webhookEvents = snapshot.webhookEvents;
          state.idempotency = snapshot.idempotency;
          state.events.length = snapshot.eventsLength;
          throw err;
        }
      });
      lockChain = next.catch(() => {});
      return next;
    },
  };
}

function buildWebhookHeaders(body, nowSeconds) {
  const rawBody = JSON.stringify(body);
  const signature = `v1=${createHmac('sha256', WEBHOOK_SECRET)
    .update(`${nowSeconds}.${body.eventId}.${rawBody}`)
    .digest('hex')}`;
  return {
    rawBody,
    headers: {
      'Content-Type': 'application/json',
      'X-Webhook-Timestamp': String(nowSeconds),
      'X-Webhook-Event-Id': body.eventId,
      'X-Webhook-Signature': signature,
    },
  };
}

function createHarness(store, { paymentClient, notificationClient } = {}) {
  const pricingProvider = {
    async resolveCheckoutPricing() {
      return {
        seatQuotes: [
          {
            seatId: SEAT_F05,
            seatCode: 'F05',
            seatType: 'VIP',
            ruleId: RULE_ID,
            priceVnd: 115000,
          },
          {
            seatId: SEAT_F06,
            seatCode: 'F06',
            seatType: 'VIP',
            ruleId: RULE_ID,
            priceVnd: 115000,
          },
        ],
        comboQuotes: [],
      };
    },
  };

  const refundService = createRefundService({ store, paymentClient });
  const checkoutService = createCheckoutService({
    store,
    pricingProvider,
    paymentClient,
    holdSecret: HOLD_SECRET,
  });
  const webhookService = createWebhookService({
    store,
    webhookSecret: WEBHOOK_SECRET,
    qrSecret: QR_SECRET,
    onAsyncRefundNeeded: (job) => refundService.executeRefundAttempt(job),
    onSendBookingTicketsEmail: (job) =>
      notificationClient?.sendBookingTicketsEmail(job, {
        idempotencyKey: `notify:booking-confirmed:${job.bookingId}`,
      }),
  });
  const sweeper = createBookingSweeper({
    store,
    refundService,
    notificationClient,
  });

  const app = express();
  app.use((req, _res, next) => {
    req.id = 'req_test_bookings';
    next();
  });
  app.use('/internal', createPaymentWebhookRouter({ webhookService }));
  app.use(express.json());
  app.use('/api/v1', createBookingsRouter({ checkoutService, refundService }));

  return { app, checkoutService, webhookService, refundService, sweeper };
}

describe('bookings checkout M03, webhook, STEP03B refund and sweeper', () => {
  it('creates booking before payment HTTP call, recovers paymentId on 503 replay, and handles full webhook + STEP03B cancel flow', async () => {
    const store = createBookingMemoryStore();
    const guestHoldToken = deriveHoldToken(HOLD_ID, 1, HOLD_SECRET);
    const paymentId = '01937651-9100-7b3a-9d22-112233445566';
    const refundId = '01937653-1122-4344-8a55-667788990011';

    let failFirstPayment = true;
    let failFirstRefund = true;
    const paymentClient = {
      createPayment: vi.fn(async () => {
        if (failFirstPayment) {
          failFirstPayment = false;
          throw new Error('ECONNRESET');
        }
        return {
          paymentId,
          paymentUrl: `http://localhost:5173/payment/mock?paymentId=${paymentId}`,
        };
      }),
      refundPayment: vi.fn(async () => {
        if (failFirstRefund) {
          failFirstRefund = false;
          throw Object.assign(new Error('timeout'), { status: 504, code: 'TIMEOUT' });
        }
        const b = [...store.state.bookings.values()][0];
        return {
          paymentId,
          refundId,
          bookingReference: b.bookingCode,
          amountVnd: 230000,
          status: 'REFUNDED',
        };
      }),
    };

    const notificationClient = {
      sendBookingTicketsEmail: vi.fn(async () => ({
        notificationId: '01937652-4455-4677-8a11-223344556688',
        status: 'QUEUED',
      })),
    };

    const { app, webhookService } = createHarness(store, { paymentClient, notificationClient });
    const idempKey = randomUUID();
    const payload = {
      holdId: HOLD_ID,
      acceptedTotalVnd: 230000,
      comboItems: [],
      contact: {
        guestName: 'Nguyen Van A',
        guestEmail: 'khachhang@example.com',
        guestPhone: '0901234567',
      },
    };

    // 1. Payment timeout returns 503 after booking DB commit
    const firstTry = await request(app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', idempKey)
      .set('X-Hold-Token', guestHoldToken)
      .send(payload);
    expect(firstTry.status).toBe(503);
    expect(store.state.bookings.size).toBe(1);
    const bookingCode = firstTry.body.error.details.bookingCode;

    // 2. Replay same Idempotency-Key succeeds with 200 and same bookingId + payment:booking:<id> key
    const replay = await request(app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', idempKey)
      .set('X-Hold-Token', guestHoldToken)
      .send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.data.bookingCode).toBe(bookingCode);
    expect(replay.body.data.payment.paymentId).toBe(paymentId);

    // 3. Deliver PAYMENT_SUCCEEDED webhook -> CONFIRMED, seats BOOKED, tickets issued, email sent
    const eventBody = {
      eventId: '01937652-aabb-4cdd-8e11-223344556677',
      eventType: 'PAYMENT_SUCCEEDED',
      occurredAt: '2026-12-18T08:01:00.000Z',
      bookingReference: bookingCode,
      paymentId,
      status: 'SUCCEEDED',
      amountVnd: 230000,
      providerReference: 'MOCK_GW_1',
    };
    const nowSec = Math.floor(Date.now() / 1000);
    const signed = buildWebhookHeaders(eventBody, nowSec);
    const whRes = await webhookService.handlePaymentEvent({
      rawBody: signed.rawBody,
      headers: signed.headers,
      nowSeconds: nowSec,
    });
    expect(whRes).toMatchObject({ received: true, bookingStatus: 'CONFIRMED', duplicate: false });

    // Duplicate eventId -> 200 duplicate without second ticket batch
    const whDup = await webhookService.handlePaymentEvent({
      rawBody: signed.rawBody,
      headers: signed.headers,
      nowSeconds: nowSec,
    });
    expect(whDup.duplicate).toBe(true);
    expect(store.state.tickets.size).toBe(2);

    // 4. STEP03B commitThenLostResponse: first cancel times out -> 202 PENDING, attempt = 1
    const cancel1 = await request(app)
      .post(`/api/v1/bookings/${bookingCode}/cancel`)
      .send({ email: 'khachhang@example.com' });
    expect(cancel1.status).toBe(202);
    expect(cancel1.body.data.refundStatus).toBe('PENDING');

    // Immediate retry < 15s -> 409 REFUND_IN_PROGRESS
    const cancelTooFast = await request(app)
      .post(`/api/v1/bookings/${bookingCode}/cancel`)
      .send({ email: 'khachhang@example.com' });
    expect(cancelTooFast.status).toBe(409);
    expect(cancelTooFast.body.error.code).toBe('REFUND_IN_PROGRESS');

    // Advance >= 15s: Branch 2 keeps exact same attempt-1 idempotency key and succeeds -> CANCELLED
    store.advanceClockMs(16_000);
    const cancel2 = await request(app)
      .post(`/api/v1/bookings/${bookingCode}/cancel`)
      .send({ email: 'khachhang@example.com' });
    expect(cancel2.status).toBe(200);
    expect(cancel2.body.data.status).toBe('CANCELLED');
    expect(cancel2.body.data.refundStatus).toBe('SUCCEEDED');
    expect(paymentClient.refundPayment).toHaveBeenCalledTimes(2);
    expect(paymentClient.refundPayment.mock.calls[0][2].idempotencyKey).toBe(
      paymentClient.refundPayment.mock.calls[1][2].idempotencyKey,
    );
    expect(store.state.showtimeSeats.get(SEAT_F05).status).toBe('AVAILABLE');
    expect([...store.state.tickets.values()].every((t) => t.status === 'CANCELLED')).toBe(true);
  });

  it('enforces STEP03B definite REFUND_REJECTED vs ambiguous 422/IDEMPOTENCY_CONFLICT and AMOUNT_MISMATCH', async () => {
    const store = createBookingMemoryStore();
    const guestHoldToken = deriveHoldToken(HOLD_ID, 1, HOLD_SECRET);
    const paymentId = '01937651-9100-7b3a-9d22-112233445577';

    const refundResponses = [
      // Attempt 1: ambiguous 422 VALIDATION_ERROR -> must stay PENDING (NOT FAILED!)
      async () => {
        throw new DomainError(422, 'VALIDATION_ERROR', 'Ambiguous 422');
      },
      // Replay same attempt-1: definite 409 REFUND_REJECTED -> transitions to FAILED, seats stay BOOKED
      async () => {
        throw new DomainError(409, 'REFUND_REJECTED', 'Cannot refund in current state', {
          paymentStatus: 'PENDING',
        });
      },
      // Retry after FAILED -> attempt-2 succeeds
      async (_pid, body) => ({
        paymentId,
        refundId: '01937653-1122-4344-8a55-667788990099',
        bookingReference: body.bookingReference,
        amountVnd: 230000,
        status: 'REFUNDED',
      }),
    ];

    const paymentClient = {
      createPayment: async () => ({
        paymentId,
        paymentUrl: `http://localhost:5173/payment/mock?paymentId=${paymentId}`,
      }),
      refundPayment: vi.fn(async (pid, body) => refundResponses.shift()(pid, body)),
    };

    const { app, webhookService, sweeper } = createHarness(store, { paymentClient });

    const created = await request(app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Hold-Token', guestHoldToken)
      .send({
        holdId: HOLD_ID,
        acceptedTotalVnd: 230000,
        comboItems: [],
        contact: {
          guestName: 'Nguyen Van A',
          guestEmail: 'khachhang@example.com',
          guestPhone: '0901234567',
        },
      });
    const bookingCode = created.body.data.bookingCode;

    // Wrong webhook amountVnd (200000 !== 230000) -> rolls back main TX & sets MANUAL_REVIEW in separate TX
    const mismatchBody = {
      eventId: '01937652-aabb-4cdd-8e11-223344556600',
      eventType: 'PAYMENT_SUCCEEDED',
      occurredAt: '2026-12-18T08:01:00.000Z',
      bookingReference: bookingCode,
      paymentId,
      status: 'SUCCEEDED',
      amountVnd: 200000,
    };
    const nowSec = Math.floor(Date.now() / 1000);
    const mismatchReq = buildWebhookHeaders(mismatchBody, nowSec);
    await expect(
      webhookService.handlePaymentEvent({
        rawBody: mismatchReq.rawBody,
        headers: mismatchReq.headers,
        nowSeconds: nowSec,
      }),
    ).rejects.toMatchObject({ status: 422, code: 'AMOUNT_MISMATCH' });

    const bAfterMismatch = [...store.state.bookings.values()][0];
    expect(bAfterMismatch.refundStatus).toBe('MANUAL_REVIEW');
    expect(bAfterMismatch.refundReason).toBe('AMOUNT_MISMATCH');
    expect(bAfterMismatch.refundAmountVnd).toBe(200000);

    // Reset back for normal SUCCEEDED webhook and STEP03B tests
    bAfterMismatch.refundStatus = 'NONE';
    bAfterMismatch.refundReason = null;
    bAfterMismatch.refundAmountVnd = null;

    const okEvent = {
      ...mismatchBody,
      eventId: '01937652-aabb-4cdd-8e11-223344556601',
      amountVnd: 230000,
    };
    const okReq = buildWebhookHeaders(okEvent, nowSec);
    await webhookService.handlePaymentEvent({
      rawBody: okReq.rawBody,
      headers: okReq.headers,
      nowSeconds: nowSec,
    });

    // 1. Ambiguous 422 -> stays PENDING (NOT FAILED), attempt remains 1
    const ambig = await request(app)
      .post(`/api/v1/bookings/${bookingCode}/cancel`)
      .send({ email: 'khachhang@example.com' });
    expect(ambig.status).toBe(202);
    expect(bAfterMismatch.refundStatus).toBe('PENDING');
    expect(bAfterMismatch.refundAttempt).toBe(1);

    // 2. After 15s, definite REFUND_REJECTED -> moves to FAILED with refundNextRetryAt = null
    store.advanceClockMs(16_000);
    const rejected = await request(app)
      .post(`/api/v1/bookings/${bookingCode}/cancel`)
      .send({ email: 'khachhang@example.com' });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('REFUND_REJECTED');
    expect(bAfterMismatch.refundStatus).toBe('FAILED');
    expect(bAfterMismatch.refundNextRetryAt).toBeNull();
    expect(store.state.showtimeSeats.get(SEAT_F05).status).toBe('BOOKED');

    // Sweeper must NOT auto-retry CONFIRMED + FAILED
    expect(await sweeper.processRefundRetries()).toBe(0);

    // 3. Customer explicitly retries after FAILED -> increments to attempt-2 and succeeds
    const retryOk = await request(app)
      .post(`/api/v1/bookings/${bookingCode}/cancel`)
      .send({ email: 'khachhang@example.com' });
    expect(retryOk.status).toBe(200);
    expect(bAfterMismatch.refundAttempt).toBe(2);
    expect(bAfterMismatch.status).toBe('CANCELLED');
  });

  it('commits HOLD_EXPIRED cleanup and runs sweeper expiry + notification recovery', async () => {
    const store = createBookingMemoryStore('2026-12-18T08:00:00.000Z');
    // Switch hold to customer for variety and advance past 7m TTL
    const hold = store.state.seatHolds.get(HOLD_ID);
    hold.actorType = 'CUSTOMER';
    hold.userId = USER_1;
    store.advanceClockMs(7 * 60 * 1000 + 5000);

    const notificationClient = {
      sendBookingTicketsEmail: vi.fn(async () => ({
        notificationId: '01937652-4455-4677-8a11-223344556699',
        status: 'QUEUED',
      })),
    };
    const { checkoutService, sweeper } = createHarness(store, {
      paymentClient: {
        createPayment: async () => ({}),
        refundPayment: async () => ({}),
      },
      notificationClient,
    });

    await expect(
      checkoutService.createBooking({
        holdId: HOLD_ID,
        acceptedTotalVnd: 230000,
        comboItems: [],
        idempotencyKey: randomUUID(),
        userId: USER_1,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'HOLD_EXPIRED' });

    // Cleanup committed despite throwing 409 HOLD_EXPIRED
    expect(store.state.seatHolds.get(HOLD_ID).status).toBe('EXPIRED');
    expect(store.state.showtimeSeats.get(SEAT_F05).status).toBe('AVAILABLE');

    // Add a CONFIRMED booking whose email crashed (notificationStatus = NONE, retry scheduled)
    const crashedBookingId = randomUUID();
    store.state.bookings.set(crashedBookingId, {
      id: crashedBookingId,
      bookingCode: 'CBKCRASH0001',
      holdId: HOLD_ID,
      userId: USER_1,
      guestName: null,
      guestEmail: null,
      guestPhone: null,
      showtimeId: SHOWTIME_ID,
      showtimeStartAt: '2026-12-18T13:00:00.000Z',
      showtimeEndAt: '2026-12-18T15:25:00.000Z',
      status: 'CONFIRMED',
      refundStatus: 'NONE',
      refundAttempt: 0,
      refundRequestedAt: null,
      refundNextRetryAt: null,
      refundReason: null,
      refundAmountVnd: null,
      refundId: null,
      lastRefundError: null,
      notificationStatus: 'NONE',
      notificationRetryCount: 0,
      notificationResendCount: 0,
      notificationNextRetryAt: new Date(Date.parse('2026-12-18T08:05:00.000Z')).toISOString(),
      paymentId: randomUUID(),
      paymentUrl: null,
      notificationId: null,
      subtotalVnd: 115000,
      totalVnd: 115000,
      expiresAt: '2026-12-18T08:07:00.000Z',
      confirmedAt: '2026-12-18T08:01:00.000Z',
      cancelledAt: null,
      seatIds: [SEAT_F05],
      seatLines: [{ id: randomUUID(), seatId: SEAT_F05, seatCode: 'F05', priceVnd: 115000 }],
      combos: [],
    });

    const cycle = await sweeper.runCycle();
    expect(cycle.notifyRetries).toBe(1);
    const recovered = store.state.bookings.get(crashedBookingId);
    expect(recovered.notificationStatus).toBe('QUEUED');
    expect(recovered.notificationNextRetryAt).toBeNull();
  });

  it('rejects non-UUIDv4 Idempotency-Key, non-raw webhooks, and enforces cancel rate limit', async () => {
    const store = createBookingMemoryStore('2026-12-18T08:00:00.000Z');
    const { app } = createHarness(store, {
      paymentClient: {
        createPayment: async () => ({ paymentId: randomUUID(), paymentUrl: 'https://pay.test/ok' }),
        refundPayment: async () => ({}),
      },
      notificationClient: { sendBookingTicketsEmail: async () => ({}) },
    });

    // UUIDv7 header rejected -> 400 INVALID_REQUEST matching @cinebook/contracts.
    const badIdempRes = await request(app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', '01937651-8f2a-7c10-9a11-000000000004')
      .send({
        holdId: HOLD_ID,
        acceptedTotalVnd: 230000,
        comboItems: [],
        contact: { guestName: 'Guest', guestEmail: 'g@example.com', guestPhone: '0901234567' },
      });
    expect(badIdempRes.status).toBe(400);
    expect(validationErrorResponseSchema.parse(badIdempRes.body).error.code).toBe(
      'INVALID_REQUEST',
    );

    // Rate limiter on cancel ignores spoofed X-Forwarded-For and responds 429 RATE_LIMITED.
    for (let i = 0; i < 30; i += 1) {
      const attempt = await request(app)
        .post('/api/v1/bookings/CBKUNKNOWN01/cancel')
        .set('X-Forwarded-For', `198.51.102.${i + 1}`)
        .send({ email: 'g@example.com' });
      expect(attempt.status).toBe(404);
    }

    const rateLimited = await request(app)
      .post('/api/v1/bookings/CBKUNKNOWN01/cancel')
      .set('X-Forwarded-For', '203.0.113.252')
      .send({ email: 'g@example.com' });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers['cache-control']).toBe('no-store');
    expect(errorResponseSchema.parse(rateLimited.body).error.code).toBe('RATE_LIMITED');

    // Webhook mounted after express.json without req.rawBody fails closed with 400 INVALID_REQUEST.
    const parsedApp = express();
    parsedApp.use(express.json());
    parsedApp.use(
      '/api/v1/webhooks',
      createPaymentWebhookRouter({
        webhookService: createWebhookService({
          store,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
        }),
      }),
    );
    const nonRawRes = await request(parsedApp)
      .post('/api/v1/webhooks/payment-events')
      .set('Content-Type', 'application/json')
      .send({ hello: 'world' });
    expect(nonRawRes.status).toBe(400);
    expect(nonRawRes.body.error.code).toBe('INVALID_REQUEST');
  });
});
