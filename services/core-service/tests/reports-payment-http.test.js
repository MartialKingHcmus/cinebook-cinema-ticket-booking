import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Router } from 'express';
import { generateKeyPair, SignJWT } from 'jose';
import { it, expect } from 'vitest';
import {
  seedReportBookings,
  withReportsDatabase,
  withIsolatedDatabase,
} from './support/reports-fixture.js';
import { reportRepository } from '../src/modules/reports/reports.repository.js';
import { buildReport } from '../src/modules/reports/reports.service.js';
import {
  createPaymentFactsReader,
  PaymentFactsUnavailable,
} from '../src/modules/reports/payment-facts.client.js';
import { createApp } from '../../payment-service/src/app.js';
import { paymentRoutes } from '../../payment-service/src/modules/payments/payments.routes.js';
import { simulatePayment } from '../../payment-service/src/modules/payments/gateway.service.js';

// Only the Payment harness receives the Payment connection. The gateway has no public route.
async function withPayment(publicKey, run) {
  const migrations = import.meta.glob('../../payment-service/src/db/migrations/*.js', {
    eager: true,
  });
  await withIsolatedDatabase('payment', migrations, async (db) => {
    const apiKey = randomUUID();
    const webOrigin = 'https://web.example.test';
    const internalRouter = Router();
    const batches = [];
    internalRouter.use('/payments/facts/batch', (req, res, next) => {
      const refs = req.body.bookingReferences;
      res.once('finish', () => batches.push({ refs, status: res.statusCode }));
      next();
    });
    internalRouter.use('/payments', paymentRoutes({ db, apiKey, publicKey, webOrigin }));
    const app = createApp({ database: db, settings: { webOrigin }, internalRouter });
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      async function post(path, key, body, status) {
        const res = await fetch(origin + '/internal/payments' + path, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
          headers: {
            'Content-Type': 'application/json',
            'X-Request-Id': randomUUID(),
            'X-Api-Key': apiKey,
            'Idempotency-Key': key,
          },
          body: JSON.stringify(body),
        });
        const result = await res.json();
        expect(res.status).toBe(status);
        return result.data;
      }
      await run({
        origin,
        batches,
        post,
        capture: (paymentId) => simulatePayment(db, { paymentId, status: 'SUCCEEDED' }),
      });
    } finally {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
  });
}

it.skipIf(
  !process.env.CI && !(process.env.CORE_TEST_DATABASE_URL && process.env.PAYMENT_TEST_DATABASE_URL),
)(
  'reconciles two scoped Core bookings through signed Payment HTTP, including replayed refunds',
  async () => {
    const { privateKey, publicKey } = await generateKeyPair('EdDSA');
    const sign = ({ scope, audience }) =>
      new SignJWT({ scope })
        .setIssuer('core-service')
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime('45s')
        .setProtectedHeader({ alg: 'EdDSA' })
        .sign(privateKey);
    await withReportsDatabase(async (db) => {
      const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
      const now = Date.now();
      const from = day.format(new Date(now));
      const to = day.format(new Date(now + 86400000));
      const { a, b } = await seedReportBookings(db, from);
      await withPayment(publicKey, async ({ origin, batches, post, capture }) => {
        const report = (cluster, issueToken = sign) =>
          buildReport(
            {
              repository: reportRepository(db),
              limits: { maxBookings: 100, maxBatches: 1, timeoutMs: 5000, maxDays: 2 },
              readFacts: createPaymentFactsReader({
                origin,
                requestId: randomUUID(),
                timeoutMs: 5000,
                issueToken,
              }),
            },
            {
              authorized: true,
              isAdmin: !cluster,
              effectiveRoles: [cluster ? 'manager' : 'admin'],
              clusterIds: cluster ? [cluster] : null,
            },
            { from, to },
          );

        const create = ({ booking, reference }) =>
          post(
            '',
            'payment:booking:' + booking,
            {
              bookingId: booking,
              bookingReference: reference,
              amountVnd: 95000,
              currency: 'VND',
              expiresAt: new Date(Date.now() + 420000).toISOString(),
            },
            201,
          );
        // These holds expired before Core received a payment link. No tickets or Payment rows exist.
        const source = await db('bookings').where({ id: a.booking }).first();
        const hold = await db('seat_holds').where({ id: source.hold_id }).first();
        for (let i = 0; i < 3; i++) {
          const holdId = randomUUID();
          await db('seat_holds').insert({ ...hold, id: holdId });
          await db('bookings').insert({
            ...source,
            id: randomUUID(),
            hold_id: holdId,
            booking_code: 'CBKEXPIRED' + i,
            status: 'EXPIRED',
            confirmed_at: null,
            notification_status: 'NONE',
            payment_id: null,
          });
        }
        const expiredRefs = ['CBKEXPIRED0', 'CBKEXPIRED1', 'CBKEXPIRED2'];
        const clusterRefs = [...expiredRefs, a.reference].sort();
        const first = await create(a);
        await db('bookings').where({ id: a.booking }).update({ payment_id: first.paymentId });
        expect((await report(a.cluster)).totals.revenueVnd).toBe(0);
        expect(batches.at(-1)).toEqual({ refs: clusterRefs, status: 200 });
        // Any evidence of payment must keep even an expired checkout in reconciliation.
        const expired = () => db('bookings').where({ booking_code: 'CBKEXPIRED0' });
        const original = await expired().first();
        for (const evidence of [
          { payment_id: randomUUID() },
          { payment_url: 'https://example.test/pay' },
          { confirmed_at: source.confirmed_at },
          { refund_id: randomUUID() },
          { refund_status: 'SUCCEEDED', refund_reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF' },
        ]) {
          await expired().update(evidence);
          await expect(report(a.cluster)).rejects.toThrow(PaymentFactsUnavailable);
          expect(batches.at(-1).refs).toContain(original.booking_code);
          await expired().update(
            Object.fromEntries(Object.keys(evidence).map((k) => [k, original[k]])),
          );
        }
        // The other confirmed booking still lacks a payment ID. Never publish partial admin totals.
        await expect(report()).rejects.toThrow(PaymentFactsUnavailable);
        expect(batches.at(-1)).toEqual({ refs: [...clusterRefs, b.reference].sort(), status: 200 });
        await expect(
          report(a.cluster, (opts) => sign({ ...opts, scope: 'notifications:send' })),
        ).rejects.toThrow(PaymentFactsUnavailable);
        expect(batches.at(-1).status).toBe(401);

        const second = await create(b);
        for (const { paymentId } of [first, second]) {
          expect((await capture(paymentId)).outcome).toBe('RECORDED');
        }
        expect((await report()).totals.revenueVnd).toBe(190000);
        expect((await report(a.cluster)).totals.revenueVnd).toBe(95000);
        expect(batches.at(-1).refs).toEqual(clusterRefs);
        const refund = () =>
          post(
            '/' + first.paymentId + '/refund',
            'refund:booking:' + a.booking + ':attempt-1',
            {
              bookingReference: a.reference,
              amountVnd: 95000,
              reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
            },
            200,
          );
        const result = await refund();
        expect(result.status).toBe('REFUNDED');
        expect(await refund()).toEqual(result);
        // A cancelled booking with no local link still contributes its capture and refund.
        await db('bookings').where({ id: a.booking }).update({
          status: 'CANCELLED',
          cancelled_at: new Date(),
          payment_id: null,
        });
        expect((await report(a.cluster)).totals.revenueVnd).toBe(0);
        expect(batches.at(-1).refs).toEqual(clusterRefs);
        const all = await report();
        expect(all.totals.revenueVnd).toBe(95000);
        expect(all.byCinema.find((c) => c.id === b.cinema).revenueVnd).toBe(95000);

        // The ticket alone still links this expired checkout to a possible sale.
        await db('bookings').where({ id: a.booking }).update({
          status: 'EXPIRED',
          confirmed_at: null,
          cancelled_at: null,
        });
        await report(a.cluster);
        expect(batches.at(-1).refs).toEqual(clusterRefs);

        // Payment committed but Core never received the response or webhook.
        const lost = await db('bookings').where({ booking_code: 'CBKEXPIRED1' }).first();
        const late = await create({ booking: lost.id, reference: lost.booking_code });
        expect((await capture(late.paymentId)).outcome).toBe('RECORDED');
        expect((await report(a.cluster)).totals.revenueVnd).toBe(95000);
        expect((await report()).totals.revenueVnd).toBe(190000);
        expect((await report(b.cluster)).totals.revenueVnd).toBe(95000);
        await post(
          '/' + late.paymentId + '/refund',
          'refund:booking:' + lost.id + ':attempt-1',
          {
            bookingReference: lost.booking_code,
            amountVnd: 95000,
            reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
          },
          200,
        );
        expect((await report(a.cluster)).totals.revenueVnd).toBe(0);
        expect((await report()).totals.revenueVnd).toBe(95000);

        // A webhook can arrive before Core persists the payment ID.
        await db('payment_webhook_events').insert({
          event_id: randomUUID(),
          booking_reference: original.booking_code,
          payment_id: randomUUID(),
          amount_vnd: original.total_vnd,
          event_type: 'PAYMENT_SUCCEEDED',
          payload: {},
        });
        await expect(report(a.cluster)).rejects.toThrow(PaymentFactsUnavailable);
        expect(batches.at(-1).refs).toContain(original.booking_code);
      });
    });
  },
  30000,
);
