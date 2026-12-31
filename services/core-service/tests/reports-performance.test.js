import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { generateKeyPair } from 'jose';
import request from 'supertest';
import { it, expect } from 'vitest';
import { createRequestIdMiddleware } from '@cinebook/contracts/request-context';
import {
  withReportsDatabase,
  withIsolatedDatabase,
  seedReportBookings,
} from './support/reports-fixture.js';
import { createReportsRouter } from '../src/modules/reports/reports.routes.js';
import { reportRepository } from '../src/modules/reports/reports.repository.js';
import { createM065PaymentFactsReader } from '../src/modules/reports/payment-facts.client.js';
import { createEd25519ServiceTokenSigner } from '../src/shared/service-auth.js';
import { createHttpPaymentFactsClient } from '../src/shared/s2s-clients.js';
import { paymentRoutes } from '../../payment-service/src/modules/payments/payments.routes.js';
import { createApp } from '../../payment-service/src/app.js';

const migrations = import.meta.glob('../../payment-service/src/db/migrations/*.js', {
  eager: true,
});
const day = '2026-12-20';
const measure = process.env.TV5_REPORT_BENCHMARK === '1';

// Each cluster has one sold ticket and 100 failed attempts. The extra attempts
// cross a batch boundary without inventing extra capacity or ticket revenue.
async function populate(core, pay) {
  const { a } = await seedReportBookings(core, day);
  const confirmed = await core('bookings').select('*');
  const holds = [],
    attempts = [];
  for (const booking of confirmed) {
    for (let i = 0; i < 100; i++) {
      const hold_id = randomUUID();
      const { showtime_id, user_id, created_at, expires_at } = booking;
      holds.push({
        id: hold_id,
        showtime_id,
        user_id,
        created_at,
        expires_at,
        actor_type: 'CUSTOMER',
        status: 'CONVERTED',
      });
      attempts.push({
        ...booking,
        id: randomUUID(),
        hold_id,
        booking_code: booking.booking_code + String(i).padStart(3, '0'),
        status: 'PAYMENT_FAILED',
        notification_status: 'NONE',
        confirmed_at: null,
      });
    }
  }
  await core('seat_holds').insert(holds);
  await core('bookings').insert(attempts);
  await pay('payment_transactions').insert(
    [...confirmed, ...attempts].map((row) => ({
      id: randomUUID(),
      booking_id: row.id,
      booking_reference: row.booking_code,
      amount_vnd: row.total_vnd,
      status: row.confirmed_at ? 'SUCCEEDED' : 'FAILED',
      idempotency_key: 'payment:booking:' + row.id,
      request_hash: '0'.repeat(64),
      created_at: row.created_at,
      expires_at: row.expires_at,
      captured_at: row.confirmed_at,
    })),
  );
  await core.raw('ANALYZE bookings');
  await pay.raw('ANALYZE payment_transactions');
  return a;
}

function summary(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (p) => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
  return { medianMs: rank(0.5), p95Ms: rank(0.95) };
}

async function explain(db, { sql, bindings }) {
  // Knex emits native PostgreSQL placeholders ($1, $2, ...) on the query event.
  const connection = await db.client.acquireConnection();
  let result;
  try {
    result = await connection.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql, bindings);
  } finally {
    await db.client.releaseConnection(connection);
  }
  const plan = result.rows[0]['QUERY PLAN'][0];
  const scans = [];
  function visit(node) {
    if (node['Relation Name']) scans.push(node['Relation Name'] + ' ' + node['Node Type']);
    for (const child of node.Plans ?? []) visit(child);
  }
  visit(plan.Plan);
  return {
    rows: plan.Plan['Actual Rows'],
    hits: plan.Plan['Shared Hit Blocks'],
    reads: plan.Plan['Shared Read Blocks'],
    ms: plan['Execution Time'],
    scans,
  };
}

async function runScope(core, pay, client, cluster) {
  const role = cluster ? 'manager' : 'admin';
  const user = { id: randomUUID(), sessionId: randomUUID(), roles: [role] };
  const app = express();
  const batchTimes = [],
    sizes = [];
  app.use(createRequestIdMiddleware());
  // Fixed test identities isolate the report cost from login and JWT verification.
  app.use(
    '/api/v1/reports',
    createReportsRouter({
      authenticate: () => (req, res, next) => {
        req.user = user;
        next();
      },
      authorize: () => (req, res, next) => next(),
      resolveManagerScope: () => ({
        authorized: true,
        isAdmin: !cluster,
        effectiveRoles: [role],
        clusterIds: cluster ? [cluster] : null,
      }),
      repository: reportRepository(core),
      limits: { maxDays: 31, maxBookings: 5000, maxBatches: 50, timeoutMs: 5000 },
      createReader: ({ requestId }) => {
        const read = createM065PaymentFactsReader({ client, requestId, timeoutMs: 5000 });
        return async (input, options) => {
          const count = input.bookingReferences.length;
          sizes.push(count);
          const start = performance.now();
          const result = await read(input, options);
          if (count === 100) batchTimes.push(performance.now() - start);
          return result;
        };
      },
    }),
  );
  const sql = [],
    facts = [],
    elapsed = [];
  const onCore = (q) => {
    if (/^select .* from /is.test(q.sql)) sql.push(q);
  };
  const onPay = (q) => {
    if (/^select .* from /is.test(q.sql)) facts.push(q);
  };
  core.on('query', onCore);
  pay.on('query', onPay);
  try {
    // 23 requests per role × (3 + 2) batches = 115 of the 120 requests/minute budget.
    for (let i = measure ? -3 : 0; i < (measure ? 20 : 1); i++) {
      if (i === 0) batchTimes.length = 0;
      sizes.length = 0;
      sql.length = 0;
      facts.length = 0;
      const start = performance.now();
      const res = await request(app)
        .get('/api/v1/reports/overview')
        .query({ from: day, to: day })
        .expect(200);
      if (i >= 0) elapsed.push(performance.now() - start);
      expect(res.body.data.totals).toEqual({
        sold: cluster ? 1 : 2,
        revenueVnd: cluster ? 95000 : 190000,
        occupancyPercent: 50,
      });
      expect(sizes).toEqual(cluster ? [100, 1] : [100, 100, 2]);
      expect(sql).toHaveLength(2);
      expect(facts).toHaveLength(cluster ? 2 : 3);
      const references = facts.flatMap((q) =>
        q.bindings.filter((v) => String(v).startsWith('CBK')),
      );
      expect(new Set(references).size).toBe(cluster ? 101 : 202);
      if (cluster) expect(references.every((v) => v.startsWith('CBKTESTA'))).toBe(true);
    }
  } finally {
    core.off('query', onCore);
    pay.off('query', onPay);
  }
  if (measure) {
    const plans = [];
    for (const q of sql) plans.push(await explain(core, q));
    plans.push(await explain(pay, facts[0]));
    console.info(
      'REPORT_BENCH ' +
        JSON.stringify({ role, ...summary(elapsed), batch100: summary(batchTimes), plans }),
    );
  }
}

it.skipIf(
  !measure &&
    !process.env.CI &&
    !(process.env.CORE_TEST_DATABASE_URL && process.env.PAYMENT_TEST_DATABASE_URL),
)(
  'bounds overview SQL and reconciles scoped Payment facts across batch boundaries',
  async () => {
    await withReportsDatabase((core) =>
      withIsolatedDatabase('payment', migrations, async (pay) => {
        const a = await populate(core, pay);
        const { privateKey, publicKey } = await generateKeyPair('EdDSA');
        const signer = await createEd25519ServiceTokenSigner({ privateKey, keyId: 'bench' });
        const webOrigin = 'https://web.example.test';
        const internalRouter = express.Router();
        internalRouter.use(
          '/payments',
          paymentRoutes({ db: pay, apiKey: randomUUID(), publicKey, webOrigin }),
        );
        const server = createApp({ database: pay, settings: { webOrigin }, internalRouter }).listen(
          0,
          '127.0.0.1',
        );
        try {
          await once(server, 'listening');
          const client = createHttpPaymentFactsClient({
            baseUrl: 'http://127.0.0.1:' + server.address().port,
            signer,
          });
          await runScope(core, pay, client, null);
          await runScope(core, pay, client, a.cluster);
        } finally {
          const closed = once(server, 'close');
          server.close();
          server.closeAllConnections();
          await closed;
        }
      }),
    );
  },
  60000,
);
