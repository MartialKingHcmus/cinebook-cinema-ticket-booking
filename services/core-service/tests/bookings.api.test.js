import { createHmac, randomUUID } from 'node:crypto';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { bookingCheckoutDtoSchema } from '../src/modules/bookings/schemas.js';
import {
  createBookingsRouter,
  createBookingSweeper,
  createCheckoutService,
  createPaymentWebhookRouter,
  createRefundService,
  createWebhookService,
  deriveHoldToken,
  deriveQrToken,
  DomainError,
  hashQrToken,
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
                vnpayCheckoutIp: data.vnpayCheckoutIp,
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
              if (
                !b ||
                b.status !== 'CONFIRMED' ||
                !['NONE', 'FAILED'].includes(b.notificationStatus)
              ) {
                return;
              }
              b.notificationStatus = notificationStatus;
              b.notificationRetryCount = notificationRetryCount;
              b.notificationNextRetryAt = notificationNextRetryAt
                ? notificationNextRetryAt.toISOString()
                : null;
              b.notificationId = notificationId;
            },
            async saveBookingTicketEmailSnapshot(bookingId, emailSnapshot) {
              state.events.push({
                type: 'BOOKING_TICKETS_EMAIL_SNAPSHOT',
                bookingId,
                payload: structuredClone(emailSnapshot),
              });
            },
            async readBookingTicketEmailSnapshot(bookingId) {
              const saved = state.events.find(
                (evt) =>
                  evt.type === 'BOOKING_TICKETS_EMAIL_SNAPSHOT' && evt.bookingId === bookingId,
              );
              if (saved) {
                return structuredClone(saved.payload);
              }
              const b = state.bookings.get(bookingId);
              if (!b) return null;
              const tickets = [...state.tickets.values()]
                .filter((t) => t.bookingId === bookingId)
                .sort((a, bTicket) => a.seatCode.localeCompare(bTicket.seatCode));
              return {
                bookingId: b.id,
                bookingCode: b.bookingCode,
                recipientEmail: b.guestEmail ?? 'customer@example.test',
                recipientName: b.guestName ?? 'Customer',
                movieTitle: state.movieTitle ?? 'Dune: Part Two',
                cinemaName: state.cinemaName ?? 'Cinebook Nguyen Du',
                roomName: state.roomName ?? 'Phong 02',
                showtimeStartIso: b.showtimeStartAt,
                seats: [...b.seatLines.map((s) => s.seatCode)].sort(),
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

function createHarness(
  store,
  { paymentClient, notificationClient, enableVnpay = false, enableMockPayment = !enableVnpay } = {},
) {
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
    enableVnpay,
    enableMockPayment,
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
    onSendBookingTicketsEmail: (emailRequest, { bookingId, idempotencyKey } = {}) =>
      notificationClient?.sendBookingTicketsEmail(emailRequest, {
        idempotencyKey: idempotencyKey ?? `notify:booking-confirmed:${bookingId}`,
      }),
  });
  const sweeper = createBookingSweeper({
    store,
    refundService,
    notificationClient,
    qrSecret: QR_SECRET,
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
  it('selects Sandbox on Core and ignores spoofed forwarding headers', async () => {
    const store = createBookingMemoryStore();
    const createPayment = vi.fn(async () => ({
      paymentId: randomUUID(),
      paymentUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
    }));
    const { app } = createHarness(store, { paymentClient: { createPayment }, enableVnpay: true });
    await request(app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Forwarded-For', '203.0.113.77')
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({
        holdId: HOLD_ID,
        acceptedTotalVnd: 230000,
        comboItems: [],
        contact: {
          guestName: 'Nguyen Van A',
          guestEmail: 'khachhang@example.com',
          guestPhone: '0901234567',
        },
      })
      .expect(201);
    expect(createPayment.mock.calls[0][0]).toMatchObject({
      provider: 'VNPAY',
      customerIp: expect.stringMatching(/^127[.]0[.]0[.]1$|^::1$/),
    });
  });

  it('supports dual-provider MOCK (default) and VNPAY checkout and rejects provider swap on same Idempotency-Key', async () => {
    const store = createBookingMemoryStore();
    const createPayment = vi.fn(async (body) => ({
      paymentId: randomUUID(),
      paymentUrl:
        body.provider === 'VNPAY'
          ? 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html'
          : '/payment/mock?paymentId=test',
    }));
    const { app } = createHarness(store, {
      paymentClient: { createPayment },
      enableVnpay: true,
      enableMockPayment: true,
    });

    const optionsRes = await request(app).get('/api/v1/bookings/payment-options').expect(200);
    expect(optionsRes.body.data).toEqual({
      providers: ['MOCK', 'VNPAY'],
      defaultProvider: 'MOCK',
    });

    const sharedKey = randomUUID();
    const baseBody = {
      holdId: HOLD_ID,
      acceptedTotalVnd: 230000,
      comboItems: [],
      contact: {
        guestName: 'Nguyen Van A',
        guestEmail: 'khachhang@example.com',
        guestPhone: '0901234567',
      },
    };
    await request(app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', sharedKey)
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'MOCK' })
      .expect(201);
    expect(createPayment.mock.calls[0][0]).not.toHaveProperty('provider');

    const conflictRes = await request(app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', sharedKey)
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'VNPAY' })
      .expect(409);
    expect(conflictRes.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    const vnpayStore = createBookingMemoryStore();
    const vnpayCreatePayment = vi.fn(async () => ({
      paymentId: randomUUID(),
      paymentUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
    }));
    const { app: vnpayApp } = createHarness(vnpayStore, {
      paymentClient: { createPayment: vnpayCreatePayment },
      enableVnpay: true,
      enableMockPayment: true,
    });
    await request(vnpayApp)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'VNPAY' })
      .expect(201);
    expect(vnpayCreatePayment.mock.calls[0][0]).toMatchObject({
      provider: 'VNPAY',
      customerIp: expect.stringMatching(/^127[.]0[.]0[.]1$|^::1$/),
    });

    const mockOnlyStore = createBookingMemoryStore();
    const { app: mockOnlyApp } = createHarness(mockOnlyStore, {
      paymentClient: { createPayment: vi.fn() },
      enableVnpay: false,
      enableMockPayment: true,
    });
    const unavailableRes = await request(mockOnlyApp)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'VNPAY' })
      .expect(422);
    expect(unavailableRes.body.error.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');

    // Replay succeeds for already-created VNPAY booking even after Core disables VNPAY flag
    const replayStore = createBookingMemoryStore();
    const replayCreatePayment = vi.fn(async () => ({
      paymentId: randomUUID(),
      paymentUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
    }));
    const { app: vnpayOnApp } = createHarness(replayStore, {
      paymentClient: { createPayment: replayCreatePayment },
      enableVnpay: true,
      enableMockPayment: true,
    });
    const replayKey = randomUUID();
    const createdRes = await request(vnpayOnApp)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', replayKey)
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'VNPAY' })
      .expect(201);
    const { app: vnpayOffApp } = createHarness(replayStore, {
      paymentClient: { createPayment: replayCreatePayment },
      enableVnpay: false,
      enableMockPayment: true,
    });
    const replayedRes = await request(vnpayOffApp)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', replayKey)
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'VNPAY' })
      .expect(200);
    expect(replayedRes.body.data.bookingId).toBe(createdRes.body.data.bookingId);
    expect(replayCreatePayment).toHaveBeenCalledTimes(1);

    // Pending init replay (paymentId still null) also succeeds after Core disables VNPAY flag
    const pendingStore = createBookingMemoryStore();
    const pendingCreatePayment = vi
      .fn()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({
        paymentId: randomUUID(),
        paymentUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
      });
    const { app: pendingOnApp } = createHarness(pendingStore, {
      paymentClient: { createPayment: pendingCreatePayment },
      enableVnpay: true,
      enableMockPayment: true,
    });
    const pendingKey = randomUUID();
    await request(pendingOnApp)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', pendingKey)
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'VNPAY' })
      .expect(503);
    const { app: pendingOffApp } = createHarness(pendingStore, {
      paymentClient: { createPayment: pendingCreatePayment },
      enableVnpay: false,
      enableMockPayment: true,
    });
    const pendingRetryRes = await request(pendingOffApp)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', pendingKey)
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({ ...baseBody, paymentProvider: 'VNPAY' })
      .expect(200);
    expect(pendingRetryRes.body.data.payment.paymentUrl).toContain('sandbox.vnpayment.vn');
    expect(pendingCreatePayment).toHaveBeenCalledTimes(2);
    expect(pendingCreatePayment.mock.calls[1][0]).toMatchObject({ provider: 'VNPAY' });

    // No enabled providers -> payment-options fails closed empty and POST returns 503
    const noneStore = createBookingMemoryStore();
    const { app: noneApp } = createHarness(noneStore, {
      paymentClient: { createPayment: vi.fn() },
      enableVnpay: false,
      enableMockPayment: false,
    });
    const noneOpts = await request(noneApp).get('/api/v1/bookings/payment-options').expect(200);
    expect(noneOpts.body.data).toEqual({ providers: [], defaultProvider: null });
    const nonePost = await request(noneApp)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send(baseBody)
      .expect(503);
    expect(nonePost.body.error.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
  });

  it('enforces VNPay minimum 5000 VND before creating booking or consuming hold', async () => {
    const makeMinApp = (totalPrice) => {
      const store = createBookingMemoryStore();
      const createPayment = vi.fn(async () => ({
        paymentId: randomUUID(),
        paymentUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
      }));
      const checkoutService = createCheckoutService({
        enableVnpay: true,
        enableMockPayment: true,
        store,
        pricingProvider: {
          async resolveCheckoutPricing() {
            return {
              seatQuotes: [
                {
                  seatId: SEAT_F05,
                  seatCode: 'F05',
                  seatType: 'NORMAL',
                  ruleId: RULE_ID,
                  priceVnd: totalPrice,
                },
                {
                  seatId: SEAT_F06,
                  seatCode: 'F06',
                  seatType: 'NORMAL',
                  ruleId: RULE_ID,
                  priceVnd: 0,
                },
              ],
              comboQuotes: [],
            };
          },
        },
        paymentClient: { createPayment },
        holdSecret: HOLD_SECRET,
      });
      const app = express();
      app.use((req, _res, next) => {
        req.id = 'req_min_vnpay';
        next();
      });
      app.use(express.json());
      app.use('/api/v1', createBookingsRouter({ checkoutService, refundService: {} }));
      return { app, store, createPayment };
    };

    const contact = {
      guestName: 'Nguyen Van A',
      guestEmail: 'khachhang@example.com',
      guestPhone: '0901234567',
    };

    const below = makeMinApp(4999);
    const belowRes = await request(below.app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({
        holdId: HOLD_ID,
        acceptedTotalVnd: 4999,
        comboItems: [],
        contact,
        paymentProvider: 'VNPAY',
      })
      .expect(422);
    expect(belowRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(below.store.state.bookings.size).toBe(0);
    expect(below.store.state.seatHolds.get(HOLD_ID).status).toBe('ACTIVE');
    expect(below.createPayment).not.toHaveBeenCalled();

    const exact = makeMinApp(5000);
    await request(exact.app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Hold-Token', deriveHoldToken(HOLD_ID, 1, HOLD_SECRET))
      .send({
        holdId: HOLD_ID,
        acceptedTotalVnd: 5000,
        comboItems: [],
        contact,
        paymentProvider: 'VNPAY',
      })
      .expect(201);
    expect(exact.createPayment).toHaveBeenCalledTimes(1);
    expect(exact.createPayment.mock.calls[0][0]).toMatchObject({
      provider: 'VNPAY',
      amountVnd: 5000,
    });
  });

  it('stops automatic retries for late captures requiring provider reconciliation', async () => {
    const store = createBookingMemoryStore();
    const bookingId = randomUUID();
    const bookingCode = 'CBKLATEACK1';
    store.state.bookings.set(bookingId, {
      id: bookingId,
      bookingCode,
      seatIds: [],
      seatLines: [],
      combos: [],
      status: 'EXPIRED',
      refundStatus: 'PENDING',
      refundAttempt: 1,
      refundRequestedAt: '2026-12-18T08:00:00.000Z',
    });
    const refundService = createRefundService({
      store,
      paymentClient: {
        refundPayment: async () => {
          throw new DomainError(409, 'REFUND_MANUAL_REVIEW', 'Manual reconciliation');
        },
      },
    });
    await refundService.executeRefundAttempt({
      bookingId,
      bookingCode,
      paymentId: randomUUID(),
      amountVnd: 230000,
      attempt: 1,
      reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
    });
    expect(store.state.bookings.get(bookingId)).toMatchObject({
      status: 'EXPIRED',
      refundStatus: 'MANUAL_REVIEW',
      refundNextRetryAt: null,
      lastRefundError: 'REFUND_MANUAL_REVIEW',
    });
  });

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
    const crashedTicketId = randomUUID();
    store.state.tickets.set(crashedTicketId, {
      id: crashedTicketId,
      bookingId: crashedBookingId,
      ticketCode: 'TKCRASH01',
      seatCode: 'F05',
      qrKeyVersion: 1,
      qrTokenHash: hashQrToken(deriveQrToken(crashedTicketId, 1, QR_SECRET)),
      status: 'VALID',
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
      '/internal',
      createPaymentWebhookRouter({
        webhookService: createWebhookService({
          store,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
        }),
      }),
    );
    const nonRawRes = await request(parsedApp)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .send({ hello: 'world' });
    expect(nonRawRes.status).toBe(400);
    expect(nonRawRes.body.error.code).toBe('INVALID_REQUEST');
  });

  it('R38-F02..F05: enforces strict checkout DTO, canonical BOOKING_TICKETS_QR + ACK guard, refund lookup recovery, and non-blocking late refund webhook', async () => {
    const store = createBookingMemoryStore('2026-12-18T08:00:00.000Z');
    const guestHoldToken = deriveHoldToken(HOLD_ID, 1, HOLD_SECRET);
    const paymentId = '01937651-9100-7b3a-9d22-112233445588';

    let lookupCalls = 0;
    let resolveDeferredRefund;
    const deferredRefundGate = new Promise((resolve) => {
      resolveDeferredRefund = resolve;
    });
    const receivedRefundJobs = [];

    const paymentClient = {
      createPayment: async () => ({
        paymentId,
        paymentUrl: `https://pay.test/${paymentId}`,
      }),
      getPaymentByBookingReference: vi.fn(async () => {
        lookupCalls += 1;
        if (lookupCalls === 1) {
          throw Object.assign(new Error('lookup timeout'), { status: 504, code: 'TIMEOUT' });
        }
        return { paymentId };
      }),
      refundPayment: vi.fn(async (pid, body) => {
        receivedRefundJobs.push({ pid, body });
        await deferredRefundGate;
        return {
          paymentId: pid,
          refundId: '01937653-1122-4344-8a55-777788889999',
          bookingReference: body.bookingReference,
          amountVnd: body.amountVnd,
          status: 'REFUNDED',
        };
      }),
    };

    let failFirstEmail = true;
    const emailCalls = [];
    const notificationClient = {
      sendBookingTicketsEmail: vi.fn(async (payload, meta) => {
        emailCalls.push({ payload, meta });
        if (failFirstEmail) {
          failFirstEmail = false;
          throw new Error('notification 503');
        }
        return {
          notificationId: '01937652-4455-4677-8a11-223344556611',
          status: 'QUEUED',
        };
      }),
    };

    const { app, refundService, sweeper } = createHarness(store, {
      paymentClient,
      notificationClient,
    });

    const createdRes = await request(app)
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
    expect(createdRes.status).toBe(201);
    const parsedBooking = bookingCheckoutDtoSchema.parse(createdRes.body.data);
    expect(parsedBooking.seats).toHaveLength(2);
    expect(parsedBooking.seats[0]).not.toHaveProperty('ruleId');

    // Webhook confirm: first email delivery fails -> remains NONE and retry scheduled
    const whEventId = randomUUID();
    const whBody = {
      eventId: whEventId,
      eventType: 'PAYMENT_SUCCEEDED',
      occurredAt: '2026-12-18T08:01:00.000Z',
      bookingReference: parsedBooking.bookingCode,
      paymentId,
      status: 'SUCCEEDED',
      amountVnd: 230000,
    };
    const signedWh = buildWebhookHeaders(whBody, Math.floor(Date.now() / 1000));
    const whRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', signedWh.headers['X-Webhook-Timestamp'])
      .set('X-Webhook-Event-Id', whEventId)
      .set('X-Webhook-Signature', signedWh.headers['X-Webhook-Signature'])
      .send(signedWh.rawBody);
    expect(whRes.status).toBe(200);
    expect(emailCalls).toHaveLength(1);
    expect(emailCalls[0].payload.templateCode).toBe('BOOKING_TICKETS_QR');
    expect(emailCalls[0].payload.payload.bookingCode).toBe(parsedBooking.bookingCode);

    const bookingObj = store.state.bookings.get(parsedBooking.bookingId);
    expect(bookingObj.notificationStatus).toBe('NONE');

    // Sweeper retries after 60s with identical idempotency key and canonical payload -> persists QUEUED
    store.advanceClockMs(65_000);
    expect(await sweeper.processNotificationRetries()).toBe(1);
    expect(emailCalls).toHaveLength(2);
    expect(emailCalls[1].meta.idempotencyKey).toBe(emailCalls[0].meta.idempotencyKey);
    expect(emailCalls[1].payload).toEqual(emailCalls[0].payload);
    expect(bookingObj.notificationStatus).toBe('QUEUED');
    expect(bookingObj.notificationId).toBe('01937652-4455-4677-8a11-223344556611');

    // Stale error guard: even if updateBookingNotificationState is called while QUEUED, it must not clobber to FAILED
    await store.withTransaction(async (tx) => {
      await tx.updateBookingNotificationState({
        bookingId: parsedBooking.bookingId,
        notificationStatus: 'FAILED',
        notificationRetryCount: 1,
        notificationNextRetryAt: new Date(Date.now() + 60_000),
        notificationId: null,
        now: new Date(),
      });
    });
    expect(bookingObj.notificationStatus).toBe('QUEUED');

    // R38-F03: refund lookup error keeps PENDING instead of crashing
    bookingObj.status = 'EXPIRED';
    bookingObj.refundStatus = 'PENDING';
    bookingObj.refundAttempt = 1;
    bookingObj.refundRequestedAt = '2026-12-18T08:01:00.000Z';
    const lookupOutcome = await refundService.executeRefundAttempt({
      bookingId: parsedBooking.bookingId,
      bookingCode: parsedBooking.bookingCode,
      paymentId: null,
      amountVnd: 230000,
      attempt: 1,
      reason: 'CUSTOMER_CANCELLATION',
    });
    expect(lookupOutcome.outcome).toBe('PENDING');
    expect(bookingObj.refundStatus).toBe('PENDING');
    expect(bookingObj.refundAttempt).toBe(1);
    expect(bookingObj.lastRefundError).toBe('TIMEOUT');

    // R38-F04: Late payment webhook must return 200 ACK WITHOUT awaiting deferred refundPayment
    const lateHoldId = randomUUID();
    const lateBookingId = randomUUID();
    const lateBookingCode = 'CBKLATEACK1';
    const latePaymentId = randomUUID();
    store.state.seatHolds.set(lateHoldId, {
      id: lateHoldId,
      showtimeId: SHOWTIME_ID,
      actorType: 'GUEST',
      userId: null,
      holdKeyVersion: 1,
      status: 'CONVERTED',
      expiresAt: '2026-12-18T07:55:00.000Z',
      seatIds: [SEAT_F05],
    });
    store.state.bookings.set(lateBookingId, {
      id: lateBookingId,
      bookingCode: lateBookingCode,
      holdId: lateHoldId,
      userId: null,
      guestName: 'Late Guest',
      guestEmail: 'late@example.com',
      guestPhone: '0909998888',
      showtimeId: SHOWTIME_ID,
      showtimeStartAt: '2026-12-18T13:00:00.000Z',
      showtimeEndAt: '2026-12-18T15:25:00.000Z',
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
      paymentId: latePaymentId,
      paymentUrl: 'https://pay.test/late',
      notificationId: null,
      subtotalVnd: 115000,
      totalVnd: 115000,
      expiresAt: '2026-12-18T07:55:00.000Z',
      confirmedAt: null,
      cancelledAt: null,
      seatIds: [SEAT_F05],
      seatLines: [{ id: randomUUID(), seatId: SEAT_F05, seatCode: 'F05', priceVnd: 115000 }],
      combos: [],
    });

    const lateEventId = randomUUID();
    const signedLate = buildWebhookHeaders(
      {
        eventId: lateEventId,
        eventType: 'PAYMENT_SUCCEEDED',
        occurredAt: '2026-12-18T08:05:00.000Z',
        bookingReference: lateBookingCode,
        paymentId: latePaymentId,
        status: 'SUCCEEDED',
        amountVnd: 115000,
      },
      Math.floor(Date.now() / 1000),
    );
    const lateAckRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', signedLate.headers['X-Webhook-Timestamp'])
      .set('X-Webhook-Event-Id', lateEventId)
      .set('X-Webhook-Signature', signedLate.headers['X-Webhook-Signature'])
      .send(signedLate.rawBody);

    expect(lateAckRes.status).toBe(200);
    expect(lateAckRes.body.data.bookingStatus).toBe('EXPIRED');
    await vi.waitFor(() => {
      expect(receivedRefundJobs).toHaveLength(1);
    });
    expect(receivedRefundJobs[0].body.bookingReference).toBe(lateBookingCode);
    expect(store.state.bookings.get(lateBookingId).refundStatus).toBe('PENDING');

    resolveDeferredRefund();
    await vi.waitFor(() => {
      expect(store.state.bookings.get(lateBookingId).refundStatus).toBe('SUCCEEDED');
    });
  });

  it('enforces §4.4 immutable first-send snapshot, permanent 4xx stop, 429 Retry-After 120s, and bounded backoff', async () => {
    // 1. 429 with Retry-After: 120 on initial webhook -> preserves schedule >= 120s; mutating source metadata never alters retry payload
    const store = createBookingMemoryStore('2026-12-18T08:00:00.000Z');
    const guestHoldToken = deriveHoldToken(HOLD_ID, 1, HOLD_SECRET);
    const paymentId = randomUUID();
    const sent = [];
    let attemptNum = 0;

    const notificationClient = {
      sendBookingTicketsEmail: vi.fn(async (payload, meta) => {
        attemptNum += 1;
        sent.push({ payload: structuredClone(payload), meta });
        if (attemptNum === 1) {
          throw Object.assign(new Error('429 rate limited'), {
            status: 429,
            headers: { 'retry-after': '120' },
          });
        }
        return {
          notificationId: '01937652-9999-4677-8a11-223344556600',
          status: 'QUEUED',
        };
      }),
    };

    const { app, sweeper } = createHarness(store, {
      paymentClient: {
        createPayment: async () => ({ paymentId, paymentUrl: 'https://pay.test/ok' }),
        refundPayment: async () => ({}),
      },
      notificationClient,
    });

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
    const bookingId = created.body.data.bookingId;

    const evId = randomUUID();
    const whSigned = buildWebhookHeaders(
      {
        eventId: evId,
        eventType: 'PAYMENT_SUCCEEDED',
        occurredAt: '2026-12-18T08:01:00.000Z',
        bookingReference: created.body.data.bookingCode,
        paymentId,
        status: 'SUCCEEDED',
        amountVnd: 230000,
      },
      Math.floor(Date.now() / 1000),
    );
    const whRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', whSigned.headers['X-Webhook-Timestamp'])
      .set('X-Webhook-Event-Id', evId)
      .set('X-Webhook-Signature', whSigned.headers['X-Webhook-Signature'])
      .send(whSigned.rawBody);
    expect(whRes.status).toBe(200);

    const b1 = store.state.bookings.get(bookingId);
    expect(b1.status).toBe('CONFIRMED');
    expect(Date.parse(b1.notificationNextRetryAt) - Date.parse('2026-12-18T08:00:00.000Z')).toBe(
      120_000,
    );

    // Mutate mutable metadata & guest contact on booking after confirm
    store.state.movieTitle = 'Renamed Movie Title';
    b1.guestEmail = 'mutated@example.com';

    // +70s: still respects Retry-After 120s -> sweeper does NOT run yet
    store.advanceClockMs(70_000);
    expect(await sweeper.processNotificationRetries()).toBe(0);

    // +130s: sweeper sends IDENTICAL payload & key -> persists QUEUED
    store.advanceClockMs(60_000);
    expect(await sweeper.processNotificationRetries()).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1].meta.idempotencyKey).toBe(sent[0].meta.idempotencyKey);
    expect(sent[1].payload).toEqual(sent[0].payload);
    expect(sent[1].payload.payload.movieTitle).toBe('Dune: Part Two');
    expect(b1.notificationStatus).toBe('QUEUED');

    // 2. Permanent 409 on initial webhook stops retries immediately without changing CONFIRMED
    const store2 = createBookingMemoryStore('2026-12-18T08:00:00.000Z');
    const h2 = createHarness(store2, {
      paymentClient: {
        createPayment: async () => ({ paymentId, paymentUrl: 'https://pay.test/409' }),
        refundPayment: async () => ({}),
      },
      notificationClient: {
        sendBookingTicketsEmail: vi.fn(async () => {
          throw Object.assign(new Error('409 idempotency conflict'), { status: 409 });
        }),
      },
    });
    const c2 = await request(h2.app)
      .post('/api/v1/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Hold-Token', guestHoldToken)
      .send({
        holdId: HOLD_ID,
        acceptedTotalVnd: 230000,
        comboItems: [],
        contact: {
          guestName: 'Nguyen Van B',
          guestEmail: 'b@example.com',
          guestPhone: '0901234568',
        },
      });
    const ev409 = randomUUID();
    const wh409 = buildWebhookHeaders(
      {
        eventId: ev409,
        eventType: 'PAYMENT_SUCCEEDED',
        occurredAt: '2026-12-18T08:01:00.000Z',
        bookingReference: c2.body.data.bookingCode,
        paymentId,
        status: 'SUCCEEDED',
        amountVnd: 230000,
      },
      Math.floor(Date.now() / 1000),
    );
    const res409 = await request(h2.app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', wh409.headers['X-Webhook-Timestamp'])
      .set('X-Webhook-Event-Id', ev409)
      .set('X-Webhook-Signature', wh409.headers['X-Webhook-Signature'])
      .send(wh409.rawBody);
    expect(res409.status).toBe(200);
    const b2 = store2.state.bookings.get(c2.body.data.bookingId);
    expect(b2.status).toBe('CONFIRMED');
    expect(b2.notificationStatus).toBe('FAILED');
    expect(b2.notificationNextRetryAt).toBeNull();
    store2.advanceClockMs(120_000);
    expect(await h2.sweeper.processNotificationRetries()).toBe(0);
  });

  it('R38-F02-R01 & R38-F03-R01/R02: isolates sweeper candidate errors, fails closed on conflicting payment backfill, and ignores stale refund responses', async () => {
    // 1. Sweeper per-candidate isolation: bad hash on candidate 1 must NOT block candidate 2
    const store = createBookingMemoryStore('2026-12-18T08:00:00.000Z');
    const bBadId = randomUUID();
    const bGoodId = randomUUID();
    const tBadId = randomUUID();
    const tGoodId = randomUUID();
    const dueIso = '2026-12-18T07:59:00.000Z';

    for (const [bId, bCode, tId, tCode, hash] of [
      [bBadId, 'CBKBADHASH1', tBadId, 'TKBAD001', '0'.repeat(64)],
      [
        bGoodId,
        'CBKGOOD001',
        tGoodId,
        'TKGOOD01',
        hashQrToken(deriveQrToken(tGoodId, 1, QR_SECRET)),
      ],
    ]) {
      store.state.bookings.set(bId, {
        id: bId,
        bookingCode: bCode,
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
        notificationNextRetryAt: dueIso,
        paymentId: randomUUID(),
        paymentUrl: null,
        notificationId: null,
        subtotalVnd: 115000,
        totalVnd: 115000,
        expiresAt: '2026-12-18T08:07:00.000Z',
        confirmedAt: '2026-12-18T07:58:00.000Z',
        cancelledAt: null,
        seatIds: [SEAT_F05],
        seatLines: [{ id: randomUUID(), seatId: SEAT_F05, seatCode: 'F05', priceVnd: 115000 }],
        combos: [],
      });
      store.state.tickets.set(tId, {
        id: tId,
        bookingId: bId,
        ticketCode: tCode,
        seatCode: 'F05',
        qrKeyVersion: 1,
        qrTokenHash: hash,
        status: 'VALID',
      });
    }

    const goodNtfId = randomUUID();
    const { sweeper } = createHarness(store, {
      paymentClient: { createPayment: async () => ({}), refundPayment: async () => ({}) },
      notificationClient: {
        sendBookingTicketsEmail: vi.fn(async () => ({
          notificationId: goodNtfId,
          status: 'QUEUED',
        })),
      },
    });
    expect(await sweeper.processNotificationRetries()).toBe(2);
    expect(store.state.bookings.get(bBadId).notificationStatus).toBe('FAILED');
    expect(store.state.bookings.get(bGoodId).notificationStatus).toBe('QUEUED');
    expect(store.state.bookings.get(bGoodId).notificationId).toBe(goodNtfId);

    // 2. R38-F03-R01: conflicting concurrent backfill -> MANUAL_REVIEW without calling refundPayment
    const conflictBookingId = randomUUID();
    store.state.bookings.set(conflictBookingId, {
      id: conflictBookingId,
      bookingCode: 'CBKCONFL01',
      holdId: HOLD_ID,
      userId: USER_1,
      guestName: null,
      guestEmail: null,
      guestPhone: null,
      showtimeId: SHOWTIME_ID,
      showtimeStartAt: '2026-12-18T13:00:00.000Z',
      showtimeEndAt: '2026-12-18T15:25:00.000Z',
      status: 'CONFIRMED',
      refundStatus: 'PENDING',
      refundAttempt: 1,
      refundRequestedAt: '2026-12-18T08:00:00.000Z',
      refundNextRetryAt: '2026-12-18T08:00:20.000Z',
      refundReason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      refundAmountVnd: null,
      refundId: null,
      lastRefundError: null,
      notificationStatus: 'QUEUED',
      notificationRetryCount: 0,
      notificationResendCount: 0,
      notificationNextRetryAt: null,
      paymentId: null,
      paymentUrl: null,
      notificationId: randomUUID(),
      subtotalVnd: 115000,
      totalVnd: 115000,
      expiresAt: '2026-12-18T08:07:00.000Z',
      confirmedAt: '2026-12-18T07:58:00.000Z',
      cancelledAt: null,
      seatIds: [SEAT_F05],
      seatLines: [{ id: randomUUID(), seatId: SEAT_F05, seatCode: 'F05', priceVnd: 115000 }],
      combos: [],
    });

    const refundSpy = vi.fn();
    const rsConflict = createRefundService({
      store,
      paymentClient: {
        getPaymentByBookingReference: vi.fn(async () => {
          // Concurrent process persisted a DIFFERENT paymentId first before COALESCE runs
          store.state.bookings.get(conflictBookingId).paymentId = randomUUID();
          return { paymentId: randomUUID() };
        }),
        refundPayment: refundSpy,
      },
    });
    const conflictRes = await rsConflict.executeRefundAttempt({
      bookingId: conflictBookingId,
      bookingCode: 'CBKCONFL01',
      paymentId: null,
      amountVnd: 115000,
      attempt: 1,
      reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
    });
    expect(conflictRes.outcome).toBe('MANUAL_REVIEW');
    expect(refundSpy).not.toHaveBeenCalled();
    expect(store.state.bookings.get(conflictBookingId).refundStatus).toBe('MANUAL_REVIEW');

    // 3. R38-F03-R02: stale attempt-1 success/rejection arriving while attempt 2 is active must NOT return REFUNDED or REJECTED
    const staleBookingId = randomUUID();
    const stalePaymentId = randomUUID();
    store.state.bookings.set(staleBookingId, {
      id: staleBookingId,
      bookingCode: 'CBKSTALE01',
      holdId: HOLD_ID,
      userId: USER_1,
      guestName: null,
      guestEmail: null,
      guestPhone: null,
      showtimeId: SHOWTIME_ID,
      showtimeStartAt: '2026-12-18T13:00:00.000Z',
      showtimeEndAt: '2026-12-18T15:25:00.000Z',
      status: 'CONFIRMED',
      refundStatus: 'PENDING',
      refundAttempt: 1,
      refundRequestedAt: '2026-12-18T08:00:00.000Z',
      refundNextRetryAt: '2026-12-18T08:00:20.000Z',
      refundReason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      refundAmountVnd: null,
      refundId: null,
      lastRefundError: null,
      notificationStatus: 'QUEUED',
      notificationRetryCount: 0,
      notificationResendCount: 0,
      notificationNextRetryAt: null,
      paymentId: stalePaymentId,
      paymentUrl: null,
      notificationId: randomUUID(),
      subtotalVnd: 115000,
      totalVnd: 115000,
      expiresAt: '2026-12-18T08:07:00.000Z',
      confirmedAt: '2026-12-18T07:58:00.000Z',
      cancelledAt: null,
      seatIds: [SEAT_F05],
      seatLines: [{ id: randomUUID(), seatId: SEAT_F05, seatCode: 'F05', priceVnd: 115000 }],
      combos: [],
    });

    const rsStale = createRefundService({
      store,
      paymentClient: {
        refundPayment: async (_pid, body) => {
          // Before response settles, attempt-2 started on this booking
          store.state.bookings.get(staleBookingId).refundAttempt = 2;
          return {
            status: 'REFUNDED',
            refundId: randomUUID(),
            paymentId: stalePaymentId,
            bookingReference: body.bookingReference,
            amountVnd: body.amountVnd,
          };
        },
      },
    });
    const staleOutcome = await rsStale.executeRefundAttempt({
      bookingId: staleBookingId,
      bookingCode: 'CBKSTALE01',
      paymentId: stalePaymentId,
      amountVnd: 115000,
      attempt: 1,
      reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
    });
    expect(staleOutcome.outcome).toBe('PENDING');
    expect(store.state.bookings.get(staleBookingId).status).toBe('CONFIRMED');
    expect(store.state.bookings.get(staleBookingId).refundAttempt).toBe(2);
  });

  it('isolates snapshot read errors and null snapshots per candidate so remaining batch bookings still send cleanly', async () => {
    const baseStore = createBookingMemoryStore('2026-12-18T10:00:00.000Z');
    const bThrowId = randomUUID();
    const bNullId = randomUUID();
    const bOkId = randomUUID();
    const tOkId = randomUUID();
    const dueIso = '2026-12-18T09:59:00.000Z';

    for (const [bId, code] of [
      [bThrowId, 'CBKSNPERR01'],
      [bNullId, 'CBKSNPNUL02'],
      [bOkId, 'CBKSNPOKK03'],
    ]) {
      baseStore.state.bookings.set(bId, {
        id: bId,
        bookingCode: code,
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
        notificationNextRetryAt: dueIso,
        paymentId: randomUUID(),
        paymentUrl: null,
        notificationId: null,
        subtotalVnd: 115000,
        totalVnd: 115000,
        expiresAt: '2026-12-18T08:07:00.000Z',
        confirmedAt: '2026-12-18T07:58:00.000Z',
        cancelledAt: null,
        seatIds: [SEAT_F05],
        seatLines: [{ id: randomUUID(), seatId: SEAT_F05, seatCode: 'F05', priceVnd: 115000 }],
        combos: [],
      });
    }
    baseStore.state.tickets.set(tOkId, {
      id: tOkId,
      bookingId: bOkId,
      ticketCode: 'TKSNPOKK1',
      seatCode: 'F05',
      qrKeyVersion: 1,
      qrTokenHash: hashQrToken(deriveQrToken(tOkId, 1, QR_SECRET)),
      status: 'VALID',
    });

    const wrappedStore = {
      ...baseStore,
      withTransaction(callback) {
        return baseStore.withTransaction((tx) =>
          callback({
            ...tx,
            async readBookingTicketEmailSnapshot(bookingId) {
              if (bookingId === bThrowId) {
                throw new Error('transient snapshot db error');
              }
              if (bookingId === bNullId) {
                return null;
              }
              return tx.readBookingTicketEmailSnapshot(bookingId);
            },
          }),
        );
      },
    };

    const okNtfId = randomUUID();
    const sweeper = createBookingSweeper({
      store: wrappedStore,
      refundService: createRefundService({
        store: wrappedStore,
        paymentClient: { createPayment: async () => ({}), refundPayment: async () => ({}) },
      }),
      notificationClient: {
        sendBookingTicketsEmail: vi.fn(async () => ({
          notificationId: okNtfId,
          status: 'QUEUED',
        })),
      },
      qrSecret: QR_SECRET,
    });

    const processed = await sweeper.processNotificationRetries();
    expect(processed).toBe(3);

    const errBooking = baseStore.state.bookings.get(bThrowId);
    expect(errBooking.notificationStatus).toBe('FAILED');
    expect(errBooking.notificationRetryCount).toBe(1);
    expect(errBooking.notificationNextRetryAt).not.toBeNull();

    const nullBooking = baseStore.state.bookings.get(bNullId);
    expect(nullBooking.notificationStatus).toBe('FAILED');
    expect(nullBooking.notificationRetryCount).toBe(1);
    expect(nullBooking.notificationNextRetryAt).not.toBeNull();

    const okBooking = baseStore.state.bookings.get(bOkId);
    expect(okBooking.notificationStatus).toBe('QUEUED');
    expect(okBooking.notificationId).toBe(okNtfId);
  });

  it('R38-F02-R03: invalid/null snapshot at confirmation keeps booking CONFIRMED and marks notification FAILED without rolling back', async () => {
    const store = createBookingMemoryStore('2026-12-18T10:00:00.000Z');
    const bookingId = '00000000-0000-4000-8000-000000004401';
    const paymentId = '00000000-0000-4000-8000-000000007701';

    store.state.seatHolds.set(HOLD_ID, {
      id: HOLD_ID,
      showtimeId: SHOWTIME_ID,
      status: 'ACTIVE',
      expiresAt: '2026-12-18T10:07:00.000Z',
      seatIds: [SEAT_F05],
    });
    store.state.showtimeSeats.set(`${SHOWTIME_ID}:${SEAT_F05}`, {
      showtimeId: SHOWTIME_ID,
      seatId: SEAT_F05,
      status: 'HELD',
      currentHoldId: HOLD_ID,
      currentBookingId: null,
    });
    store.state.bookings.set(bookingId, {
      id: bookingId,
      bookingCode: 'CBK-INV-01',
      holdId: HOLD_ID,
      showtimeId: SHOWTIME_ID,
      userId: null,
      guestEmail: 'not-an-email',
      guestName: '',
      status: 'PENDING_PAYMENT',
      paymentId,
      totalVnd: 115000,
      expiresAt: '2026-12-18T10:07:00.000Z',
      showtimeStartAt: '2026-12-18T13:00:00.000Z',
      refundStatus: 'NONE',
      refundAttempt: 0,
      refundNextRetryAt: null,
      notificationStatus: 'NONE',
      notificationRetryCount: 0,
      notificationNextRetryAt: null,
      notificationId: null,
      seatIds: [SEAT_F05],
      seatLines: [{ id: 'line-inv-1', seatId: SEAT_F05, seatCode: 'F05' }],
      comboLines: [],
      combos: [],
    });

    const onSendEmail = vi.fn();
    const onOpsAlert = vi.fn();
    const webhookService = createWebhookService({
      store,
      webhookSecret: WEBHOOK_SECRET,
      qrSecret: QR_SECRET,
      onSendBookingTicketsEmail: onSendEmail,
      onOpsAlert,
    });

    const payload = {
      eventId: '00000000-0000-4000-8000-000000009901',
      eventType: 'PAYMENT_SUCCEEDED',
      occurredAt: '2026-12-18T10:01:00.000Z',
      bookingReference: 'CBK-INV-01',
      paymentId,
      status: 'SUCCEEDED',
      amountVnd: 115000,
    };
    const nowSeconds = Math.floor(Date.now() / 1000);
    const signed = buildWebhookHeaders(payload, nowSeconds);
    const ack = await webhookService.handlePaymentEvent({
      rawBody: signed.rawBody,
      headers: {
        ...signed.headers,
        'X-Webhook-Event-Id': payload.eventId,
      },
      nowSeconds,
    });

    expect(ack).toMatchObject({ received: true, bookingStatus: 'CONFIRMED', duplicate: false });
    const booking = store.state.bookings.get(bookingId);
    expect(booking.status).toBe('CONFIRMED');
    expect(
      Array.from(store.state.tickets.values()).filter((t) => t.bookingId === bookingId),
    ).toHaveLength(1);
    expect(booking.notificationStatus).toBe('FAILED');
    expect(booking.notificationNextRetryAt).toBeNull();
    expect(onSendEmail).not.toHaveBeenCalled();
    expect(onOpsAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'BOOKING_EMAIL_SNAPSHOT_INVALID', bookingId }),
    );
  });

  it('R38-F03-R02: stale refund outcome when persisted refundStatus is FAILED throws 409 REFUND_REJECTED and unscheduled PENDING returns accurate message', async () => {
    const store = createBookingMemoryStore('2026-12-18T10:00:00.000Z');
    const bookingId = '00000000-0000-4000-8000-000000004402';
    const paymentId = '00000000-0000-4000-8000-000000007702';

    store.state.bookings.set(bookingId, {
      id: bookingId,
      bookingCode: 'CBK-STALE-FAIL',
      holdId: '00000000-0000-4000-8000-000000003002',
      showtimeId: SHOWTIME_ID,
      userId: USER_1,
      guestEmail: null,
      status: 'CONFIRMED',
      paymentId,
      totalVnd: 115000,
      showtimeStartAt: '2026-12-18T13:00:00.000Z',
      refundStatus: 'NONE',
      refundAttempt: 0,
      refundNextRetryAt: null,
      notificationStatus: 'QUEUED',
      seatIds: ['00000000-0000-4000-8000-000000002001'],
      seatLines: [],
      comboLines: [],
      combos: [],
    });

    const refundService = createRefundService({
      store,
      paymentClient: {
        createPayment: async () => ({}),
        refundPayment: async () => {
          const b = store.state.bookings.get(bookingId);
          b.refundAttempt = 2;
          b.refundStatus = 'FAILED';
          b.refundNextRetryAt = null;
          return { refundId: 'ref-stale', status: 'SUCCEEDED', amountVnd: 115000 };
        },
      },
    });

    await expect(
      refundService.requestCancellation({
        bookingCode: 'CBK-STALE-FAIL',
        userId: USER_1,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'REFUND_REJECTED' });

    const b2Id = '00000000-0000-4000-8000-000000004403';
    store.state.bookings.set(b2Id, {
      id: b2Id,
      bookingCode: 'CBK-UNSCHED-PEND',
      holdId: '00000000-0000-4000-8000-000000003003',
      showtimeId: SHOWTIME_ID,
      userId: USER_1,
      guestEmail: null,
      status: 'CONFIRMED',
      paymentId: '00000000-0000-4000-8000-000000007703',
      totalVnd: 115000,
      showtimeStartAt: '2026-12-18T13:00:00.000Z',
      refundStatus: 'NONE',
      refundAttempt: 0,
      refundNextRetryAt: null,
      notificationStatus: 'QUEUED',
      seatIds: ['00000000-0000-4000-8000-000000002001'],
      seatLines: [],
      comboLines: [],
      combos: [],
    });

    const refundServiceUnsched = createRefundService({
      store,
      paymentClient: {
        createPayment: async () => ({}),
        refundPayment: async () => {
          const b = store.state.bookings.get(b2Id);
          b.refundAttempt = 2;
          b.refundStatus = 'PENDING';
          b.refundNextRetryAt = null;
          return { refundId: 'ref-stale-2', status: 'SUCCEEDED', amountVnd: 115000 };
        },
      },
    });

    const res2 = await refundServiceUnsched.requestCancellation({
      bookingCode: 'CBK-UNSCHED-PEND',
      userId: USER_1,
    });
    expect(res2.statusCode).toBe(202);
    expect(res2.data.refundStatus).toBe('PENDING');
    expect(res2.data.message).toBe(
      'Refund is pending reconciliation; automatic retry is not scheduled',
    );
  });
});
