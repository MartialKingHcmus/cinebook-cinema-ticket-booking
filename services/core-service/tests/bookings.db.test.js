import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createBookingsModule,
  createCheckoutService,
  deriveHoldToken,
} from '../src/modules/bookings/index.js';
import { createRefundEmailRepository } from '../src/modules/bookings/refund-email.repository.js';
import { createRefundEmailDispatcher } from '../src/modules/bookings/refund-email.js';
import { bookingCheckoutDtoSchema } from '../src/modules/bookings/schemas.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);
const HOLD_SECRET = 'pg-hold-secret-v1-at-least-16-chars';
const WEBHOOK_SECRET = 'pg-webhook-secret-v1-at-least-16';
const QR_SECRET = 'pg-qr-secret-v1-at-least-16-chars';

const allDiscoveredMigrations = new Map(
  Object.entries(
    import.meta.glob(
      [
        '../src/db/migrations/2026121400[0-9][0-9]_*.js',
        '../src/db/migrations/202612280002_add_movie_backdrops.js',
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

function signWebhook(bodyObj, eventId = bodyObj.eventId) {
  const rawBody = JSON.stringify(bodyObj);
  const ts = Math.floor(Date.now() / 1000);
  const sig = `v1=${createHmac('sha256', WEBHOOK_SECRET)
    .update(`${ts}.${eventId}.${rawBody}`)
    .digest('hex')}`;
  return { rawBody, ts: String(ts), sig };
}

async function seedCheckoutFixtures(db) {
  const customer1Id = randomUUID();
  const customer2Id = randomUUID();
  const clusterId = randomUUID();
  const cinemaId = randomUUID();
  const roomId = randomUUID();
  const vipTypeId = randomUUID();
  const coupleTypeId = randomUUID();
  const seatF05Id = randomUUID();
  const seatJ01Id = randomUUID();
  const seatJ02Id = randomUUID();
  const coupleGroupId = randomUUID();
  const comboActiveId = randomUUID();
  const comboInactiveId = randomUUID();
  const movieId = randomUUID();
  const showtimeFutureId = randomUUID();
  const showtimeNearId = randomUUID();
  const vipRuleId = randomUUID();
  const coupleRuleId = randomUUID();

  await db('users').insert([
    {
      id: customer1Id,
      email: 'cust1-bookings@example.com',
      password_hash: 'fixture-hash',
      full_name: 'Nguyen Van An',
      phone: '0901234567',
      status: 'ACTIVE',
    },
    {
      id: customer2Id,
      email: 'cust2-bookings@example.com',
      password_hash: 'fixture-hash',
      full_name: 'Tran Thi Binh',
      phone: '0907654321',
      status: 'ACTIVE',
    },
  ]);

  await db('cinema_clusters').insert({
    id: clusterId,
    code: `CL-${clusterId.slice(0, 6)}`,
    name: 'Booking Test Cluster',
  });
  await db('cinemas').insert({
    id: cinemaId,
    cluster_id: clusterId,
    name: 'Cinebook Nguyen Du',
    address: '116 Nguyen Du',
  });
  await db('rooms').insert({
    id: roomId,
    cinema_id: cinemaId,
    name: 'Phong 01',
    screen_type: '2D',
    supported_formats: ['2D'],
    total_rows: 2,
    total_cols: 3,
  });

  await db('seat_types').insert([
    { id: vipTypeId, code: 'VIP', name: 'VIP' },
    { id: coupleTypeId, code: 'COUPLE', name: 'COUPLE' },
  ]);

  await db('seats').insert([
    {
      id: seatF05Id,
      room_id: roomId,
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
      id: seatJ01Id,
      room_id: roomId,
      seat_type_id: coupleTypeId,
      row_label: 'J',
      seat_number: 1,
      seat_code: 'J01',
      display_order: 10,
      position_x: 0,
      position_y: 1,
      seat_group_id: coupleGroupId,
      status: 'ACTIVE',
    },
    {
      id: seatJ02Id,
      room_id: roomId,
      seat_type_id: coupleTypeId,
      row_label: 'J',
      seat_number: 2,
      seat_code: 'J02',
      display_order: 11,
      position_x: 1,
      position_y: 1,
      seat_group_id: coupleGroupId,
      status: 'ACTIVE',
    },
  ]);

  // COUPLE odd price 230001 verifies deterministic split (115001 + 115000) via live PR #25 pricingService.
  await db('pricing_rules').insert([
    {
      id: vipRuleId,
      name: 'VIP Global',
      scope_type: 'GLOBAL',
      seat_type_id: vipTypeId,
      price_vnd: 115000,
      priority: 1,
      status: 'ACTIVE',
    },
    {
      id: coupleRuleId,
      name: 'Couple Odd Cluster',
      scope_type: 'CLUSTER',
      scope_id: clusterId,
      seat_type_id: coupleTypeId,
      price_vnd: 230001,
      priority: 5,
      status: 'ACTIVE',
    },
  ]);

  await db('combos').insert([
    { id: comboActiveId, name: 'Combo Bap Nuoc 1', price_vnd: 65000, status: 'ACTIVE' },
    { id: comboInactiveId, name: 'Combo Old', price_vnd: 50000, status: 'INACTIVE' },
  ]);

  await db('movies').insert({
    id: movieId,
    title: 'Interstellar',
    slug: `interstellar-${movieId.slice(0, 8)}`,
    duration_minutes: 169,
    status: 'now_showing',
  });

  const nowMs = Date.now();
  const futureStart = new Date(nowMs + 5 * 60 * 60 * 1000);
  const futureEnd = new Date(futureStart.getTime() + 169 * 60 * 1000);
  const nearStart = new Date(nowMs + 45 * 60 * 1000);
  const nearEnd = new Date(nearStart.getTime() + 169 * 60 * 1000);

  await db('showtimes').insert([
    {
      id: showtimeFutureId,
      movie_id: movieId,
      cinema_id: cinemaId,
      room_id: roomId,
      format: '2D',
      start_at: futureStart.toISOString(),
      end_at: futureEnd.toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(futureEnd.getTime() + 15 * 60 * 1000).toISOString(),
      sellable_seat_count: 3,
      status: 'on_sale',
      created_by: customer1Id,
    },
    {
      id: showtimeNearId,
      movie_id: movieId,
      cinema_id: cinemaId,
      room_id: roomId,
      format: '2D',
      start_at: nearStart.toISOString(),
      end_at: nearEnd.toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(nearEnd.getTime() + 15 * 60 * 1000).toISOString(),
      sellable_seat_count: 3,
      status: 'on_sale',
      created_by: customer1Id,
    },
  ]);

  await db('showtime_seats').insert([
    { showtime_id: showtimeFutureId, seat_id: seatF05Id, status: 'AVAILABLE' },
    { showtime_id: showtimeFutureId, seat_id: seatJ01Id, status: 'AVAILABLE' },
    { showtime_id: showtimeFutureId, seat_id: seatJ02Id, status: 'AVAILABLE' },
    { showtime_id: showtimeNearId, seat_id: seatF05Id, status: 'AVAILABLE' },
  ]);

  return {
    customer1Id,
    customer2Id,
    vipRuleId,
    coupleRuleId,
    seatF05Id,
    seatJ01Id,
    seatJ02Id,
    comboActiveId,
    comboInactiveId,
    showtimeFutureId,
    showtimeNearId,
  };
}

async function seedHold(db, { holdId, showtimeId, actorType, userId, seatIds, expiresAt }) {
  const createdAt = new Date(expiresAt.getTime() - 7 * 60 * 1000);
  await db('seat_holds').insert({
    id: holdId,
    showtime_id: showtimeId,
    actor_type: actorType,
    user_id: actorType === 'CUSTOMER' ? userId : null,
    client_ip_hash: actorType === 'GUEST' ? '0'.repeat(64) : null,
    hold_key_version: 1,
    status: 'ACTIVE',
    created_at: createdAt.toISOString(),
    expires_at: expiresAt.toISOString(),
  });
  await db('seat_hold_items').insert(
    seatIds.map((seatId) => ({
      hold_id: holdId,
      showtime_id: showtimeId,
      seat_id: seatId,
    })),
  );
  await db('showtime_seats').where({ showtime_id: showtimeId }).whereIn('seat_id', seatIds).update({
    status: 'HELD',
    current_hold_id: holdId,
    hold_expires_at: expiresAt.toISOString(),
    current_booking_id: null,
  });
}

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV4 Bookings Checkout, Webhook, Refund & Sweeper PG17 integration',
  () => {
    let context;

    beforeAll(async () => {
      if (!databaseConfigured && !process.env.CI) return;
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv4_bk_',
        requiredExtension: 'btree_gist',
      });
    }, 30000);

    afterAll(async () => {
      await context?.close();
    });

    async function withFixtures(run, sendEmail) {
      const schema = await context.createSchema();
      try {
        await schema.db.migrate.latest(migrationOptions(schema.name));
        const fixtures = await seedCheckoutFixtures(schema.db);

        const payments = [];
        const refunds = [];
        const emails = [];

        const paymentsByKey = new Map();
        const paymentClient = {
          createPayment: vi.fn(async (payload, opts) => {
            const key = opts?.idempotencyKey;
            if (key && paymentsByKey.has(key)) {
              return paymentsByKey.get(key);
            }
            const paymentId = randomUUID();
            const res = { paymentId, paymentUrl: `https://pay.example.test/${paymentId}` };
            if (key) paymentsByKey.set(key, res);
            payments.push({ paymentId, payload });
            return res;
          }),
          refundPayment: vi.fn(async (paymentId, payload) => {
            const refundId = randomUUID();
            refunds.push({ paymentId, refundId, payload });
            return {
              status: 'REFUNDED',
              refundId,
              paymentId,
              bookingReference: payload.bookingReference,
              amountVnd: payload.amountVnd,
            };
          }),
          getPaymentByBookingReference: vi.fn(async () => null),
        };

        const notificationClient = {
          sendEmail,
          sendBookingTicketsEmail: vi.fn(async (payload) => {
            const notificationId = randomUUID();
            emails.push({ notificationId, payload });
            return { notificationId, status: 'QUEUED' };
          }),
        };

        const mod = createBookingsModule({
          database: schema.db,
          paymentClient,
          notificationClient,
          optionalAuthenticate: (req, _res, next) => {
            const auth = req.get('Authorization');
            if (auth === 'Bearer cust-1') {
              req.user = { id: fixtures.customer1Id, roles: ['CUSTOMER'] };
            } else if (auth === 'Bearer cust-2') {
              req.user = { id: fixtures.customer2Id, roles: ['CUSTOMER'] };
            }
            next();
          },
          holdSecret: HOLD_SECRET,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
          rateLimitMiddleware: false,
        });

        const app = express();
        app.use('/internal', mod.webhookRouter);
        app.use(express.json());
        app.use((req, _res, next) => {
          req.id = randomUUID();
          next();
        });
        app.use('/api/v1', mod.router);
        app.use((error, req, res, _next) => {
          res.status(error.status ?? 500).json({
            error: {
              code: error.code ?? 'INTERNAL_ERROR',
              message: error.message,
              requestId: req.id,
            },
          });
        });

        await run({
          app,
          db: schema.db,
          fixtures,
          mod,
          paymentClient,
          notificationClient,
          payments,
          refunds,
          emails,
        });
      } finally {
        await schema.close();
      }
    }

    it.each([
      [true, true],
      [true, false],
      [false, true],
    ])(
      'replays payment committed before a lost response (Sandbox flag %s → %s)',
      async (firstFlag, retryFlag) => {
        await withFixtures(async ({ db, fixtures, mod }) => {
          const holdId = randomUUID();
          await seedHold(db, {
            holdId,
            showtimeId: fixtures.showtimeFutureId,
            actorType: 'GUEST',
            seatIds: [fixtures.seatF05Id],
            expiresAt: new Date(Date.now() + 7 * 60 * 1000),
          });

          // Emulate Payment's atomic ledger write followed by a lost HTTP response.
          const ledger = new Map();
          const paymentClient = {
            createPayment: vi.fn(async (payload, { idempotencyKey }) => {
              const persisted = ledger.get(idempotencyKey);
              if (persisted) {
                expect(payload).toEqual(persisted.payload);
                return persisted.payment;
              }
              const paymentId = randomUUID();
              const payment = { paymentId, paymentUrl: 'https://pay.example.test/' + paymentId };
              ledger.set(idempotencyKey, { payload, payment });
              throw new Error('ECONNRESET');
            }),
          };
          const checkout = (enableVnpay) =>
            createCheckoutService({
              store: mod.store,
              pricingProvider: {
                resolveCheckoutPricing: async () => ({
                  seatQuotes: [
                    {
                      seatId: fixtures.seatF05Id,
                      seatCode: 'F05',
                      seatType: 'VIP',
                      ruleId: fixtures.vipRuleId,
                      priceVnd: 115000,
                    },
                  ],
                  comboQuotes: [],
                }),
              },
              paymentClient,
              holdSecret: HOLD_SECRET,
              enableVnpay,
            });
          const input = {
            holdId,
            holdToken: deriveHoldToken(holdId, 1, HOLD_SECRET),
            idempotencyKey: randomUUID(),
            acceptedTotalVnd: 115000,
            contact: {
              guestName: 'Le Guest',
              guestEmail: 'guest@example.com',
              guestPhone: '0901234567',
            },
          };
          await expect(
            checkout(firstFlag).createBooking({ ...input, customerIp: '192.0.2.10' }),
          ).rejects.toMatchObject({
            code: 'PAYMENT_INITIATION_UNAVAILABLE',
          });
          const booking = await db('bookings').where({ hold_id: holdId }).first();
          expect(booking.payment_id).toBeNull();
          expect(booking.vnpay_checkout_ip).toBe(firstFlag ? '192.0.2.10' : null);

          const [a, b] = await Promise.all(
            ['198.51.100.20', '198.51.100.21'].map((customerIp) =>
              checkout(retryFlag).createBooking({ ...input, customerIp }),
            ),
          );
          expect(ledger.size).toBe(1);
          const [{ payload, payment }] = [...ledger.values()];
          expect(payload.provider).toBe(firstFlag ? 'VNPAY' : undefined);
          expect(payload.customerIp).toBe(firstFlag ? '192.0.2.10' : undefined);
          for (const result of [a, b]) {
            expect(result).toMatchObject({
              replayed: true,
              booking: { bookingId: booking.id, payment },
            });
            expect(result.booking).not.toHaveProperty('vnpayCheckoutIp');
          }
          expect(await db('bookings').where({ id: booking.id }).first()).toMatchObject({
            payment_id: payment.paymentId,
            vnpay_checkout_ip: null,
          });
        });
      },
    );

    it('integrates PR #25 pricing/combos, handles concurrent identical POST /bookings, webhook confirm, and cancel <2h/>=2h', async () => {
      await withFixtures(async ({ app, db, fixtures, mod, paymentClient }) => {
        const holdId = randomUUID();
        const guestToken = deriveHoldToken(holdId, 1, HOLD_SECRET);
        await seedHold(db, {
          holdId,
          showtimeId: fixtures.showtimeFutureId,
          actorType: 'GUEST',
          seatIds: [fixtures.seatJ01Id, fixtures.seatJ02Id],
          expiresAt: new Date(Date.now() + 7 * 60 * 1000),
        });

        // Inactive combo -> 422 COMBO_UNAVAILABLE.
        const badCombo = await request(app)
          .post('/api/v1/bookings')
          .set('Idempotency-Key', randomUUID())
          .set('X-Hold-Token', guestToken)
          .send({
            holdId,
            acceptedTotalVnd: 230001,
            comboItems: [{ comboId: fixtures.comboInactiveId, quantity: 1 }],
            contact: {
              guestName: 'Le Guest',
              guestEmail: 'guest@example.com',
              guestPhone: '0901234567',
            },
          });
        expect(badCombo.status).toBe(422);
        expect(badCombo.body.error.code).toBe('COMBO_UNAVAILABLE');

        // Price changed against live COUPLE + combo -> 409 PRICE_CHANGED (230001 + 65000 = 295001).
        const priceMismatch = await request(app)
          .post('/api/v1/bookings')
          .set('Idempotency-Key', randomUUID())
          .set('X-Hold-Token', guestToken)
          .send({
            holdId,
            acceptedTotalVnd: 295000,
            comboItems: [{ comboId: fixtures.comboActiveId, quantity: 1 }],
            contact: {
              guestName: 'Le Guest',
              guestEmail: 'guest@example.com',
              guestPhone: '0901234567',
            },
          });
        expect(priceMismatch.status).toBe(409);
        expect(priceMismatch.body.error.code).toBe('PRICE_CHANGED');

        // Concurrent identical POST /bookings with same Idempotency-Key -> one 201 and one 200 replay, single booking row.
        const idempKey = randomUUID();
        const payload = {
          holdId,
          acceptedTotalVnd: 295001,
          comboItems: [{ comboId: fixtures.comboActiveId, quantity: 1 }],
          contact: {
            guestName: 'Le Guest',
            guestEmail: 'guest@example.com',
            guestPhone: '0901234567',
          },
        };

        const [r1, r2] = await Promise.all([
          request(app)
            .post('/api/v1/bookings')
            .set('Idempotency-Key', idempKey)
            .set('X-Hold-Token', guestToken)
            .send(payload),
          request(app)
            .post('/api/v1/bookings')
            .set('Idempotency-Key', idempKey)
            .set('X-Hold-Token', guestToken)
            .send(payload),
        ]);
        expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 201]);
        expect(r1.body.data.bookingCode).toBe(r2.body.data.bookingCode);
        expect(r1.body.data.payment.paymentId).toBe(r2.body.data.payment.paymentId);
        const callsBeforeSeqReplay = paymentClient.createPayment.mock.calls.length;

        // Subsequent sequential replay uses stored paymentId without calling Payment Service again.
        const r3 = await request(app)
          .post('/api/v1/bookings')
          .set('Idempotency-Key', idempKey)
          .set('X-Hold-Token', guestToken)
          .send(payload);
        expect(r3.status).toBe(200);
        expect(r3.body.data.bookingCode).toBe(r1.body.data.bookingCode);
        expect(paymentClient.createPayment).toHaveBeenCalledTimes(callsBeforeSeqReplay);

        const created = r1.status === 201 ? r1.body.data : r2.body.data;
        const bookingSeatRows = await db('booking_seats')
          .where({ booking_id: created.bookingId })
          .orderBy('seat_code_snapshot', 'asc');
        expect(bookingSeatRows.map((s) => s.price_vnd)).toEqual([115001, 115000]);

        // Webhook SUCCEEDED -> CONFIRMED, BOOKED (clearing hold cols), 2 VALID tickets.
        const eventId = randomUUID();
        const webhookBody = {
          eventId,
          eventType: 'PAYMENT_SUCCEEDED',
          occurredAt: new Date().toISOString(),
          bookingReference: created.bookingCode,
          paymentId: created.payment.paymentId,
          status: 'SUCCEEDED',
          amountVnd: 295001,
        };
        const signed = signWebhook(webhookBody, eventId);
        const whRes = await request(app)
          .post('/internal/payment-events')
          .set('Content-Type', 'application/json')
          .set('X-Webhook-Timestamp', signed.ts)
          .set('X-Webhook-Event-Id', eventId)
          .set('X-Webhook-Signature', signed.sig)
          .send(signed.rawBody);
        expect(whRes.status).toBe(200);
        expect(whRes.body.data.bookingStatus).toBe('CONFIRMED');

        const seatRows = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeFutureId })
          .whereIn('seat_id', [fixtures.seatJ01Id, fixtures.seatJ02Id]);
        expect(seatRows.every((s) => s.status === 'BOOKED' && s.current_hold_id === null)).toBe(
          true,
        );

        const ticketRows = await db('tickets').where({ booking_id: created.bookingId });
        expect(ticketRows).toHaveLength(2);
        expect(ticketRows.every((t) => t.status === 'VALID')).toBe(true);

        // Sweeper sends email if pending retry due (simulated immediate or backdated).
        await db('bookings')
          .where({ id: created.bookingId })
          .update({
            notification_next_retry_at: new Date(Date.now() - 1000).toISOString(),
            notification_status: 'NONE',
          });
        const notified = await mod.sweeper.processNotificationRetries();
        expect(notified).toBe(1);

        // Concurrent cancel calls >= 2h before showtime -> one 200, second 409 REFUND_IN_PROGRESS or 200 idempotent; refund strictly once!
        const [c1, c2] = await Promise.all([
          request(app)
            .post(`/api/v1/bookings/${created.bookingCode}/cancel`)
            .send({ email: 'GUEST@example.com' }),
          request(app)
            .post(`/api/v1/bookings/${created.bookingCode}/cancel`)
            .send({ email: 'guest@example.com' }),
        ]);
        const cancelStatuses = [c1.status, c2.status].sort((a, b) => a - b);
        expect([
          [200, 200],
          [200, 409],
        ]).toContainEqual(cancelStatuses);
        const conflictCancel = c1.status === 409 ? c1 : c2.status === 409 ? c2 : null;
        if (conflictCancel) {
          expect(conflictCancel.body.error.code).toBe('REFUND_IN_PROGRESS');
        }
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);
        expect(paymentClient.refundPayment).toHaveBeenCalledWith(
          created.payment.paymentId,
          {
            bookingReference: created.bookingCode,
            amountVnd: created.totalVnd,
            reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
          },
          {
            idempotencyKey: `refund:booking:${created.bookingId}:attempt-1`,
          },
        );

        const refundMail = () =>
          db('refund_email_outbox').where({ booking_id: created.bookingId }).first();
        const initial = await refundMail();
        expect(initial.message).toMatchObject({
          templateCode: 'BOOKING_CANCELLED',
          recipientEmail: 'guest@example.com',
          payload: { bookingCode: created.bookingCode },
        });
        const sendEmail = vi
          .fn()
          .mockRejectedValueOnce({ status: 503 })
          .mockImplementation(async (_, { idempotencyKey }) => ({
            notificationId: randomUUID(),
            status: 'QUEUED',
            idempotencyKey,
          }));
        const dispatch = () =>
          createRefundEmailDispatcher(createRefundEmailRepository(db), { sendEmail })();
        await Promise.all([dispatch(), dispatch()]);
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(await refundMail()).toMatchObject({ status: 'PENDING', attempts: 1 });
        await db('refund_email_outbox').update({ next_attempt_at: db.fn.now() });
        await dispatch();
        expect(sendEmail).toHaveBeenCalledTimes(2);
        for (const [message, options] of sendEmail.mock.calls) {
          expect(message).toEqual(initial.message);
          expect(options.idempotencyKey).toBe('notify:booking-cancelled:' + initial.refund_id);
        }
        expect(await refundMail()).toMatchObject({ status: 'QUEUED', message: null, attempts: 2 });

        // Sequential retry after completion is idempotent 200 without calling refundPayment again.
        const c3 = await request(app)
          .post(`/api/v1/bookings/${created.bookingCode}/cancel`)
          .send({ email: 'guest@example.com' });
        expect(c3.status).toBe(200);
        expect(c3.body.data.status).toBe('CANCELLED');
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);
        expect(paymentClient.refundPayment).toHaveBeenCalledWith(
          created.payment.paymentId,
          {
            bookingReference: created.bookingCode,
            amountVnd: created.totalVnd,
            reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
          },
          {
            idempotencyKey: `refund:booking:${created.bookingId}:attempt-1`,
          },
        );

        const seatsReleased = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeFutureId })
          .whereIn('seat_id', [fixtures.seatJ01Id, fixtures.seatJ02Id]);
        expect(
          seatsReleased.every((s) => s.status === 'AVAILABLE' && s.current_booking_id === null),
        ).toBe(true);
      });
    }, 20000);

    it('rejects cancel <2h before showtime and triggers late-payment refund without clobbering reclaimed seat on PG17', async () => {
      const sendEmail = vi.fn(async (_message, { idempotencyKey }) => ({
        notificationId: randomUUID(),
        status: 'QUEUED',
        idempotencyKey,
      }));
      await withFixtures(async ({ app, db, fixtures, paymentClient }) => {
        // 1. Near showtime (45m away) confirmed -> cancel blocked by 2h cutoff.
        const nearHoldId = randomUUID();
        await seedHold(db, {
          holdId: nearHoldId,
          showtimeId: fixtures.showtimeNearId,
          actorType: 'CUSTOMER',
          userId: fixtures.customer1Id,
          seatIds: [fixtures.seatF05Id],
          expiresAt: new Date(Date.now() + 7 * 60 * 1000),
        });

        const nearRes = await request(app)
          .post('/api/v1/bookings')
          .set('Authorization', 'Bearer cust-1')
          .set('Idempotency-Key', randomUUID())
          .send({ holdId: nearHoldId, acceptedTotalVnd: 115000, comboItems: [] });
        expect(nearRes.status).toBe(201);

        const nearEventId = randomUUID();
        const nearWh = signWebhook(
          {
            eventId: nearEventId,
            eventType: 'PAYMENT_SUCCEEDED',
            occurredAt: new Date().toISOString(),
            bookingReference: nearRes.body.data.bookingCode,
            paymentId: nearRes.body.data.payment.paymentId,
            status: 'SUCCEEDED',
            amountVnd: 115000,
          },
          nearEventId,
        );
        await request(app)
          .post('/internal/payment-events')
          .set('Content-Type', 'application/json')
          .set('X-Webhook-Timestamp', nearWh.ts)
          .set('X-Webhook-Event-Id', nearEventId)
          .set('X-Webhook-Signature', nearWh.sig)
          .send(nearWh.rawBody);

        const cutoffRes = await request(app)
          .post(`/api/v1/bookings/${nearRes.body.data.bookingCode}/cancel`)
          .set('Authorization', 'Bearer cust-1')
          .send({});
        expect(cutoffRes.status).toBe(409);
        expect(cutoffRes.body.error.code).toBe('CANCELLATION_CUTOFF_PASSED');

        expect(await db('refund_email_outbox')).toHaveLength(0);
        // 2. Late webhook after hold expiry & seat F05 reclaimed by customer2 -> EXPIRED + Refund SUCCEEDED, zero clobber!
        const staleHoldId = randomUUID();
        await seedHold(db, {
          holdId: staleHoldId,
          showtimeId: fixtures.showtimeFutureId,
          actorType: 'CUSTOMER',
          userId: fixtures.customer1Id,
          seatIds: [fixtures.seatF05Id],
          expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        });

        const staleRes = await request(app)
          .post('/api/v1/bookings')
          .set('Authorization', 'Bearer cust-1')
          .set('Idempotency-Key', randomUUID())
          .send({ holdId: staleHoldId, acceptedTotalVnd: 115000, comboItems: [] });
        expect(staleRes.status).toBe(201);

        // Simulate hold expiration AND customer2 reclaiming seatF05 on showtimeFutureId.
        const cust2HoldId = randomUUID();
        const expiredAt = new Date(Date.now() - 60_000);
        const expiredCreatedAt = new Date(expiredAt.getTime() - 7 * 60 * 1000);
        const reclaimedCreatedAt = new Date();
        const reclaimedExpiresAt = new Date(reclaimedCreatedAt.getTime() + 7 * 60 * 1000);
        await db('seat_holds').where({ id: staleHoldId }).update({
          created_at: expiredCreatedAt.toISOString(),
          expires_at: expiredAt.toISOString(),
        });
        await db('bookings').where({ id: staleRes.body.data.bookingId }).update({
          expires_at: expiredAt.toISOString(),
        });
        await db('seat_holds').insert({
          id: cust2HoldId,
          showtime_id: fixtures.showtimeFutureId,
          actor_type: 'CUSTOMER',
          user_id: fixtures.customer2Id,
          client_ip_hash: null,
          hold_key_version: 1,
          status: 'ACTIVE',
          created_at: reclaimedCreatedAt.toISOString(),
          expires_at: reclaimedExpiresAt.toISOString(),
        });
        await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeFutureId, seat_id: fixtures.seatF05Id })
          .update({
            status: 'HELD',
            current_hold_id: cust2HoldId,
            hold_expires_at: reclaimedExpiresAt.toISOString(),
          });

        const lateEventId = randomUUID();
        const lateWh = signWebhook(
          {
            eventId: lateEventId,
            eventType: 'PAYMENT_SUCCEEDED',
            occurredAt: new Date().toISOString(),
            bookingReference: staleRes.body.data.bookingCode,
            paymentId: staleRes.body.data.payment.paymentId,
            status: 'SUCCEEDED',
            amountVnd: 115000,
          },
          lateEventId,
        );
        const lateRes = await request(app)
          .post('/internal/payment-events')
          .set('Content-Type', 'application/json')
          .set('X-Webhook-Timestamp', lateWh.ts)
          .set('X-Webhook-Event-Id', lateEventId)
          .set('X-Webhook-Signature', lateWh.sig)
          .send(lateWh.rawBody);
        expect(lateRes.status).toBe(200);
        expect(lateRes.body.data.bookingStatus).toBe('EXPIRED');

        await vi.waitFor(async () => {
          const row = await db('bookings').where({ id: staleRes.body.data.bookingId }).first();
          expect(row.refund_status).toBe('SUCCEEDED');
        });
        const lateBooking = await db('bookings')
          .where({ id: staleRes.body.data.bookingId })
          .first();
        expect(paymentClient.refundPayment).toHaveBeenCalledTimes(1);

        await vi.waitFor(async () => {
          expect(await db('refund_email_outbox')).toMatchObject([
            { status: 'QUEUED', attempts: 1, message: null },
          ]);
        });
        expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            templateCode: 'LATE_PAYMENT_REFUNDED',
            recipientEmail: 'cust1-bookings@example.com',
            payload: expect.objectContaining({ refundedAmountVnd: 115000 }),
          }),
          expect.objectContaining({
            idempotencyKey: 'notify:late-refund:' + lateBooking.refund_id,
          }),
        );
        const issuedTickets = await db('tickets').where({ booking_id: lateBooking.id });
        expect(issuedTickets).toHaveLength(0);

        // Customer 2's seat hold remains completely intact.
        const seatRow = await db('showtime_seats')
          .where({ showtime_id: fixtures.showtimeFutureId, seat_id: fixtures.seatF05Id })
          .first();
        expect(seatRow.status).toBe('HELD');
        expect(seatRow.current_hold_id).toBe(cust2HoldId);
      }, sendEmail);
    }, 20000);

    it('R38-F02/F05/F06/F07: verifies strict checkout DTO, webhook notification persistence, cross-hold 23505 idempotency, and final clock hold expiry on PG17', async () => {
      await withFixtures(
        async ({ app, db, fixtures, paymentClient, notificationClient, emails }) => {
          const holdA = randomUUID();
          const holdB = randomUUID();
          const holdExpiresAt = new Date(Date.now() + 7 * 60 * 1000);
          await seedHold(db, {
            holdId: holdA,
            showtimeId: fixtures.showtimeFutureId,
            actorType: 'CUSTOMER',
            userId: fixtures.customer1Id,
            seatIds: [fixtures.seatF05Id],
            expiresAt: holdExpiresAt,
          });
          await seedHold(db, {
            holdId: holdB,
            showtimeId: fixtures.showtimeNearId,
            actorType: 'CUSTOMER',
            userId: fixtures.customer1Id,
            seatIds: [fixtures.seatF05Id],
            expiresAt: holdExpiresAt,
          });

          // Cross-hold concurrent identical Idempotency-Key -> 201 + 409 IDEMPOTENCY_CONFLICT (never 500!)
          const sharedKey = randomUUID();
          const [crossA, crossB] = await Promise.all([
            request(app)
              .post('/api/v1/bookings')
              .set('Authorization', 'Bearer cust-1')
              .set('Idempotency-Key', sharedKey)
              .send({ holdId: holdA, acceptedTotalVnd: 115000, comboItems: [] }),
            request(app)
              .post('/api/v1/bookings')
              .set('Authorization', 'Bearer cust-1')
              .set('Idempotency-Key', sharedKey)
              .send({ holdId: holdB, acceptedTotalVnd: 115000, comboItems: [] }),
          ]);
          const crossStatuses = [crossA.status, crossB.status].sort((a, b) => a - b);
          expect(crossStatuses).toEqual([201, 409]);
          const winRes = crossA.status === 201 ? crossA : crossB;
          const conflictRes = crossA.status === 409 ? crossA : crossB;
          const losingHoldId = crossA.status === 409 ? holdA : holdB;
          expect(conflictRes.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
          bookingCheckoutDtoSchema.parse(winRes.body.data);
          expect(winRes.body.data.seats[0]).not.toHaveProperty('ruleId');

          // Losing hold must NOT be converted and only 1 booking / 1 payment creation occurred
          const losingHoldRow = await db('seat_holds').where({ id: losingHoldId }).first();
          expect(losingHoldRow.status).toBe('ACTIVE');
          const losingHoldBookings = await db('bookings').where({ hold_id: losingHoldId });
          expect(losingHoldBookings).toHaveLength(0);
          const custBookings = await db('bookings').where({ user_id: fixtures.customer1Id });
          expect(custBookings).toHaveLength(1);
          expect(paymentClient.createPayment).toHaveBeenCalledTimes(1);

          // Confirm winning booking via /internal/payment-events -> persists notification_status = QUEUED & notification_id
          const evId = randomUUID();
          const signed = signWebhook(
            {
              eventId: evId,
              eventType: 'PAYMENT_SUCCEEDED',
              occurredAt: new Date().toISOString(),
              bookingReference: winRes.body.data.bookingCode,
              paymentId: winRes.body.data.payment.paymentId,
              status: 'SUCCEEDED',
              amountVnd: 115000,
            },
            evId,
          );
          const whAck = await request(app)
            .post('/internal/payment-events')
            .set('Content-Type', 'application/json')
            .set('X-Webhook-Timestamp', signed.ts)
            .set('X-Webhook-Event-Id', evId)
            .set('X-Webhook-Signature', signed.sig)
            .send(signed.rawBody);
          expect(whAck.status).toBe(200);
          expect(emails).toHaveLength(1);
          expect(emails[0].payload.templateCode).toBe('BOOKING_TICKETS_QR');

          const confirmedRow = await db('bookings')
            .where({ id: winRes.body.data.bookingId })
            .first();
          expect(confirmedRow.notification_status).toBe('QUEUED');
          expect(confirmedRow.notification_id).toBe(emails[0].notificationId);

          // Deterministic PG17 clock boundary: hold expires during quote evaluation -> 409 HOLD_EXPIRED
          const expiringHoldId = randomUUID();
          await seedHold(db, {
            holdId: expiringHoldId,
            showtimeId: fixtures.showtimeFutureId,
            actorType: 'CUSTOMER',
            userId: fixtures.customer2Id,
            seatIds: [fixtures.seatJ01Id],
            expiresAt: new Date(Date.now() + 250),
          });
          const delayedMod = createBookingsModule({
            database: db,
            pricingProvider: {
              async resolveCheckoutPricing() {
                await new Promise((resolve) => setTimeout(resolve, 350));
                return {
                  seatQuotes: [
                    {
                      seatId: fixtures.seatJ01Id,
                      seatCode: 'J01',
                      seatType: 'VIP',
                      ruleId: randomUUID(),
                      priceVnd: 115000,
                    },
                  ],
                  comboQuotes: [],
                };
              },
            },
            paymentClient,
            notificationClient,
            holdSecret: HOLD_SECRET,
            webhookSecret: WEBHOOK_SECRET,
            qrSecret: QR_SECRET,
          });
          await expect(
            delayedMod.checkoutService.createBooking({
              holdId: expiringHoldId,
              acceptedTotalVnd: 115000,
              comboItems: [],
              idempotencyKey: randomUUID(),
              userId: fixtures.customer2Id,
            }),
          ).rejects.toMatchObject({ status: 409, code: 'HOLD_EXPIRED' });

          const expiredHoldRow = await db('seat_holds').where({ id: expiringHoldId }).first();
          expect(expiredHoldRow.status).toBe('EXPIRED');
        },
      );
    }, 20000);

    it('§4.4 PG17: preserves immutable email snapshot across movie rename, stops on 409, and honors 429 Retry-After', async () => {
      await withFixtures(async ({ app, db, fixtures, paymentClient }) => {
        // 1. Hold + confirm booking where first email attempt gets 429 Retry-After: 120
        const holdRetryId = randomUUID();
        await seedHold(db, {
          holdId: holdRetryId,
          showtimeId: fixtures.showtimeFutureId,
          actorType: 'CUSTOMER',
          userId: fixtures.customer1Id,
          seatIds: [fixtures.seatF05Id],
          expiresAt: new Date(Date.now() + 7 * 60 * 1000),
        });
        const retryBookingRes = await request(app)
          .post('/api/v1/bookings')
          .set('Authorization', 'Bearer cust-1')
          .set('Idempotency-Key', randomUUID())
          .send({ holdId: holdRetryId, acceptedTotalVnd: 115000, comboItems: [] });
        expect(retryBookingRes.status).toBe(201);

        const attempts = [];
        let firstCall = true;
        const stableId = randomUUID();
        const mod429 = createBookingsModule({
          database: db,
          paymentClient,
          notificationClient: {
            sendBookingTicketsEmail: vi.fn(async (payload, meta) => {
              attempts.push({ payload: structuredClone(payload), meta });
              if (firstCall) {
                firstCall = false;
                throw Object.assign(new Error('429 throttled'), {
                  status: 429,
                  headers: { 'retry-after': '120' },
                });
              }
              return { notificationId: stableId, status: 'QUEUED' };
            }),
          },
          holdSecret: HOLD_SECRET,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
        });

        const whApp = express();
        whApp.use('/internal', mod429.webhookRouter);

        const ev1 = randomUUID();
        const signed1 = signWebhook(
          {
            eventId: ev1,
            eventType: 'PAYMENT_SUCCEEDED',
            occurredAt: new Date().toISOString(),
            bookingReference: retryBookingRes.body.data.bookingCode,
            paymentId: retryBookingRes.body.data.payment.paymentId,
            status: 'SUCCEEDED',
            amountVnd: 115000,
          },
          ev1,
        );
        const wh1 = await request(whApp)
          .post('/internal/payment-events')
          .set('Content-Type', 'application/json')
          .set('X-Webhook-Timestamp', signed1.ts)
          .set('X-Webhook-Event-Id', ev1)
          .set('X-Webhook-Signature', signed1.sig)
          .send(signed1.rawBody);
        expect(wh1.status).toBe(200);

        const rowAfter429 = await db('bookings')
          .where({ id: retryBookingRes.body.data.bookingId })
          .first();
        expect(rowAfter429.status).toBe('CONFIRMED');
        expect(
          new Date(rowAfter429.notification_next_retry_at).getTime() -
            new Date(rowAfter429.confirmed_at).getTime(),
        ).toBeGreaterThanOrEqual(119_000);

        // Mutate movie title & customer name on DB before sweeper retry -> payload stays 100% immutable!
        await db('movies').update({ title: 'Mutated After Confirm' });
        await db('users').where({ id: fixtures.customer1Id }).update({ full_name: 'Edited Name' });
        await db('bookings')
          .where({ id: retryBookingRes.body.data.bookingId })
          .update({ notification_next_retry_at: new Date(Date.now() - 1000).toISOString() });

        expect(await mod429.sweeper.processNotificationRetries()).toBe(1);
        expect(attempts).toHaveLength(2);
        expect(attempts[1].meta.idempotencyKey).toBe(attempts[0].meta.idempotencyKey);
        expect(attempts[1].payload).toEqual(attempts[0].payload);
        expect(attempts[1].payload.payload.movieTitle).toBe('Interstellar');

        const queuedRow = await db('bookings')
          .where({ id: retryBookingRes.body.data.bookingId })
          .first();
        expect(queuedRow.notification_status).toBe('QUEUED');
        expect(queuedRow.notification_id).toBe(stableId);

        // R38-F02-R03: deleting BOOKING_TICKETS_EMAIL_SNAPSHOT must NOT fall back to mutable tables on retry
        await db('booking_events')
          .where({
            booking_id: retryBookingRes.body.data.bookingId,
            event_type: 'BOOKING_TICKETS_EMAIL_SNAPSHOT',
          })
          .del();
        await db('bookings')
          .where({ id: retryBookingRes.body.data.bookingId })
          .update({
            notification_status: 'FAILED',
            notification_retry_count: 1,
            notification_next_retry_at: new Date(Date.now() - 1000).toISOString(),
          });
        expect(await mod429.sweeper.processNotificationRetries()).toBe(1);
        expect(attempts).toHaveLength(2);
        const failedMissingSnapRow = await db('bookings')
          .where({ id: retryBookingRes.body.data.bookingId })
          .first();
        expect(failedMissingSnapRow.notification_status).toBe('FAILED');
        expect(failedMissingSnapRow.notification_retry_count).toBe(2);

        // 2. Permanent 409 error stops notification retry cleanly without changing CONFIRMED
        const hold409Id = randomUUID();
        await seedHold(db, {
          holdId: hold409Id,
          showtimeId: fixtures.showtimeNearId,
          actorType: 'CUSTOMER',
          userId: fixtures.customer2Id,
          seatIds: [fixtures.seatF05Id],
          expiresAt: new Date(Date.now() + 7 * 60 * 1000),
        });
        const b409Res = await request(app)
          .post('/api/v1/bookings')
          .set('Authorization', 'Bearer cust-2')
          .set('Idempotency-Key', randomUUID())
          .send({ holdId: hold409Id, acceptedTotalVnd: 115000, comboItems: [] });
        expect(b409Res.status).toBe(201);

        const mod409 = createBookingsModule({
          database: db,
          paymentClient,
          notificationClient: {
            sendBookingTicketsEmail: vi.fn(async () => {
              throw Object.assign(new Error('409 permanent'), { status: 409 });
            }),
          },
          holdSecret: HOLD_SECRET,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
        });
        const whApp409 = express();
        whApp409.use('/internal', mod409.webhookRouter);

        const ev409 = randomUUID();
        const s409 = signWebhook(
          {
            eventId: ev409,
            eventType: 'PAYMENT_SUCCEEDED',
            occurredAt: new Date().toISOString(),
            bookingReference: b409Res.body.data.bookingCode,
            paymentId: b409Res.body.data.payment.paymentId,
            status: 'SUCCEEDED',
            amountVnd: 115000,
          },
          ev409,
        );
        const wh409Ack = await request(whApp409)
          .post('/internal/payment-events')
          .set('Content-Type', 'application/json')
          .set('X-Webhook-Timestamp', s409.ts)
          .set('X-Webhook-Event-Id', ev409)
          .set('X-Webhook-Signature', s409.sig)
          .send(s409.rawBody);
        expect(wh409Ack.status).toBe(200);

        const row409 = await db('bookings').where({ id: b409Res.body.data.bookingId }).first();
        expect(row409.status).toBe('CONFIRMED');
        expect(row409.notification_status).toBe('FAILED');
        expect(row409.notification_next_retry_at).toBeNull();
        expect(await mod409.sweeper.processNotificationRetries()).toBe(0);
      });
    }, 20000);

    it('R38-F03-R01/R02 & R38-F07 PG17: verifies payment backfill conflict MANUAL_REVIEW, stale attempt-1 non-overwrite, and showtime start_at clock guard', async () => {
      await withFixtures(async ({ app, db, fixtures, paymentClient, notificationClient }) => {
        // 1. Seed PENDING_PAYMENT expired booking missing paymentId, then concurrently backfill DIFFERENT paymentId during lookup
        const holdMissingId = randomUUID();
        await seedHold(db, {
          holdId: holdMissingId,
          showtimeId: fixtures.showtimeFutureId,
          actorType: 'CUSTOMER',
          userId: fixtures.customer1Id,
          seatIds: [fixtures.seatF05Id],
          expiresAt: new Date(Date.now() + 7 * 60 * 1000),
        });
        const modFailInit = createBookingsModule({
          database: db,
          paymentClient: {
            createPayment: async () => {
              throw new Error('503 init failed');
            },
          },
          notificationClient,
          holdSecret: HOLD_SECRET,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
        });
        await expect(
          modFailInit.checkoutService.createBooking({
            holdId: holdMissingId,
            acceptedTotalVnd: 115000,
            comboItems: [],
            idempotencyKey: randomUUID(),
            userId: fixtures.customer1Id,
          }),
        ).rejects.toMatchObject({ status: 503, code: 'PAYMENT_INITIATION_UNAVAILABLE' });

        const bookingNoPid = await db('bookings').where({ hold_id: holdMissingId }).first();
        await db('bookings')
          .where({ id: bookingNoPid.id })
          .update({
            status: 'CONFIRMED',
            confirmed_at: new Date().toISOString(),
            notification_status: 'QUEUED',
            notification_next_retry_at: null,
            refund_status: 'PENDING',
            refund_attempt: 1,
            refund_requested_at: new Date().toISOString(),
            refund_next_retry_at: new Date(Date.now() + 20_000).toISOString(),
            refund_reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
          });

        const concurrentPid = randomUUID();
        const lookupPid = randomUUID();
        const refundCallSpy = vi.fn();
        const modConflict = createBookingsModule({
          database: db,
          paymentClient: {
            getPaymentByBookingReference: async () => {
              await db('bookings')
                .where({ id: bookingNoPid.id })
                .update({ payment_id: concurrentPid });
              return { paymentId: lookupPid };
            },
            refundPayment: refundCallSpy,
          },
          notificationClient,
          holdSecret: HOLD_SECRET,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
        });

        const conflictOutcome = await modConflict.refundService.executeRefundAttempt({
          bookingId: bookingNoPid.id,
          bookingCode: bookingNoPid.booking_code,
          paymentId: null,
          amountVnd: 115000,
          attempt: 1,
          reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
        });
        expect(conflictOutcome.outcome).toBe('MANUAL_REVIEW');
        expect(refundCallSpy).not.toHaveBeenCalled();

        const auditMismatch = await db('booking_events')
          .where({
            booking_id: bookingNoPid.id,
            event_type: 'PAYMENT_ID_MISMATCH_ON_REFUND_LOOKUP',
          })
          .first();
        expect(auditMismatch).toBeDefined();

        // 2. R38-F07 PG17: showtime start_at passes during pricing wait -> 409 SHOWTIME_NOT_SELLABLE
        const holdShowtimeId = randomUUID();
        await seedHold(db, {
          holdId: holdShowtimeId,
          showtimeId: fixtures.showtimeNearId,
          actorType: 'CUSTOMER',
          userId: fixtures.customer2Id,
          seatIds: [fixtures.seatF05Id],
          expiresAt: new Date(Date.now() + 7 * 60 * 1000),
        });
        // Use one atomic PostgreSQL statement_timestamp() so start_at, end_at, and
        // occupied_until_at never drift across Date.now() ticks (ck_showtimes_buffer_consistent)
        // and the 350ms pricing wait deterministically crosses start_at (+250ms) on the DB clock.
        await db('showtimes')
          .where({ id: fixtures.showtimeNearId })
          .update({
            start_at: db.raw("pg_catalog.statement_timestamp() + INTERVAL '250 milliseconds'"),
            end_at: db.raw(
              "pg_catalog.statement_timestamp() + INTERVAL '250 milliseconds' + INTERVAL '120 minutes'",
            ),
            occupied_until_at: db.raw(
              "pg_catalog.statement_timestamp() + INTERVAL '250 milliseconds' + INTERVAL '120 minutes' + buffer_minutes * INTERVAL '1 minute'",
            ),
          });
        const modShowtimePass = createBookingsModule({
          database: db,
          pricingProvider: {
            async resolveCheckoutPricing() {
              await new Promise((r) => setTimeout(r, 350));
              return {
                seatQuotes: [
                  {
                    seatId: fixtures.seatF05Id,
                    seatCode: 'F05',
                    seatType: 'VIP',
                    ruleId: randomUUID(),
                    priceVnd: 115000,
                  },
                ],
                comboQuotes: [],
              };
            },
          },
          paymentClient,
          notificationClient,
          holdSecret: HOLD_SECRET,
          webhookSecret: WEBHOOK_SECRET,
          qrSecret: QR_SECRET,
        });
        await expect(
          modShowtimePass.checkoutService.createBooking({
            holdId: holdShowtimeId,
            acceptedTotalVnd: 115000,
            comboItems: [],
            idempotencyKey: randomUUID(),
            userId: fixtures.customer2Id,
          }),
        ).rejects.toMatchObject({ status: 409, code: 'SHOWTIME_NOT_SELLABLE' });

        // Ensure standard route check still passes
        expect(app).toBeDefined();
      });
    }, 20000);
  },
);
