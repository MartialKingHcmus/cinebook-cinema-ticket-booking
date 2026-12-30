import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createSafeHttpSerializers } from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';
import { loadVnpayConfig } from '../src/config/vnpay-env.js';
import { issueDemoGrant, simulatePayment } from '../src/modules/payments/gateway.service.js';
import {
  paymentFacts,
  refundPayment,
  reviewRefund,
} from '../src/modules/payments/ledger.service.js';
import { settleProviderRefund } from '../src/modules/payments/ledger.repository.js';
import { buildVnpayCheckoutUrl, vnpayDate } from '../src/modules/payments/vnpay.js';
import {
  createPaymentInternalRouter,
  loadPaymentRuntimeEntrypointOptions,
} from '../src/shared/runtime-assembly.js';
import * as providerMigration from '../src/db/migrations/202612270001_add_payment_provider.js';
import { createOpenApi } from '../src/shared/openapi.js';
import { describePaymentDatabase } from './payment-database.js';

const config = { tmnCode: 'CINEBOOK', hashSecret: randomBytes(32).toString('hex') };
const key = randomUUID();
const webOrigin = 'https://cinema.example.test';
const ipn = '/api/v1/payments/vnpay/ipn';

function hmac(query) {
  return createHmac('sha512', config.hashSecret).update(query).digest('hex');
}

function sign(fields) {
  const query = new URLSearchParams(Object.entries(fields));
  query.sort();
  return query.toString() + '&vnp_SecureHash=' + hmac(query.toString());
}

function payload() {
  return {
    bookingId: randomUUID(),
    bookingReference: 'CBK' + randomUUID().slice(0, 8).toUpperCase(),
    amountVnd: 95_000,
    currency: 'VND',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    provider: 'VNPAY',
    customerIp: '192.0.2.1',
  };
}

function buildApp(database, vnpayConfig = config) {
  const settings = { webOrigin };
  const internalRouter = createPaymentInternalRouter({
    database,
    settings,
    internalConfig: { coreToPaymentApiKey: key },
    vnpayConfig,
  });
  return request(createApp({ database, settings, internalRouter, vnpayConfig }));
}

function auth(call) {
  return call.set('X-Api-Key', key).set('X-Request-Id', randomUUID());
}

function create(api, body) {
  return auth(api.post('/internal/payments'))
    .set('Idempotency-Key', 'payment:booking:' + body.bookingId)
    .send(body);
}

function ipnFields(paymentUrl) {
  const q = new URL(paymentUrl).searchParams;
  return {
    vnp_TmnCode: config.tmnCode,
    vnp_TxnRef: q.get('vnp_TxnRef'),
    vnp_Amount: q.get('vnp_Amount'),
    vnp_ResponseCode: '00',
    vnp_TransactionStatus: '00',
    vnp_TransactionNo: '987654321',
    vnp_PayDate: q.get('vnp_CreateDate'),
  };
}

function signedRefundResponse(command, fields, overrides = {}) {
  const result = {
    vnp_ResponseId: randomUUID().replaceAll('-', ''),
    vnp_Command: command,
    vnp_ResponseCode: '00',
    vnp_Message: 'Request processed',
    vnp_TmnCode: config.tmnCode,
    vnp_TxnRef: fields.vnp_TxnRef,
    vnp_Amount: fields.vnp_Amount,
    vnp_BankCode: 'NCB',
    vnp_PayDate: vnpayDate(new Date()),
    vnp_TransactionNo: String(1_000_000_000 + parseInt(fields.vnp_TxnRef.slice(0, 8), 16)),
    vnp_TransactionType: '02',
    vnp_TransactionStatus: '00',
    vnp_OrderInfo: 'Cinebook full refund',
    ...(command === 'querydr' && { vnp_PromotionCode: '', vnp_PromotionAmount: '' }),
    ...overrides,
  };
  return Response.json({ ...result, vnp_SecureHash: hmac(Object.values(result).join('|')) });
}

describePaymentDatabase(
  'VNPAY refund recovery',
  (getDb) => {
    it('does not enable manual decisions when AUTO is explicitly configured', async () => {
      const db = getDb(),
        api = buildApp(db, { ...config, refundMode: 'AUTO', refundIp: '192.0.2.5' }),
        booking = payload();
      const {
        body: { data },
      } = await create(api, booking).expect(201);
      expect((await api.get(ipn + '?' + sign(ipnFields(data.paymentUrl)))).body.RspCode).toBe('00');
      const url = '/internal/payments/' + data.paymentId + '/refund-review';
      const call = (req) =>
        auth(req).set('Idempotency-Key', 'refund:booking:' + booking.bookingId + ':attempt-1');
      expect((await call(api.get(url)).expect(200)).body.data.enabled).toBe(false);
      await call(api.post(url))
        .send({
          bookingReference: booking.bookingReference,
          amountVnd: booking.amountVnd,
          actorId: randomUUID(),
          attempt: 1,
          note: 'test',
          decision: 'APPROVE',
          evidence: '55551111',
          refundedAt: new Date().toISOString(),
        })
        .expect(409);
      expect(await db('payment_refunds').where({ payment_id: data.paymentId })).toHaveLength(0);
    });
    it('requires valid evidence for legacy manual review without an existing row', async () => {
      const db = getDb(),
        api = buildApp(db, { ...config, refundMode: 'MANUAL' }),
        b = payload();
      const {
        body: { data },
      } = await create(api, b).expect(201);
      expect((await api.get(ipn + '?' + sign(ipnFields(data.paymentUrl)))).body.RspCode).toBe('00');
      const path = '/internal/payments/' + data.paymentId + '/refund-review';
      const input = {
        bookingReference: b.bookingReference,
        amountVnd: b.amountVnd,
        actorId: randomUUID(),
        attempt: 1,
        note: 'confirmed by operator',
        decision: 'APPROVE',
      };
      const submit = (extra) =>
        auth(api.post(path))
          .set('Idempotency-Key', 'refund:booking:' + b.bookingId + ':attempt-1')
          .send({ ...input, ...extra });
      await submit({}).expect(422);
      await submit({ attempt: 2 }).expect(409);
      const result = await submit({
        evidence: '1234123412',
        refundedAt: new Date().toISOString(),
      }).expect(200);
      expect(result.body.data).toMatchObject({
        status: 'REFUNDED',
        method: 'MANUAL',
        manualReference: '1234123412',
      });
    });
    it.each(['APPROVE', 'REJECT'])('manual Sandbox decision %s is atomic', async (decision) => {
      const db = getDb(),
        api = buildApp(db, { ...config, refundMode: 'MANUAL_SIMULATED' }),
        b = payload();
      const {
        body: { data },
      } = await create(api, b).expect(201);
      expect((await api.get(ipn + '?' + sign(ipnFields(data.paymentUrl)))).body.RspCode).toBe('00');
      const url = '/internal/payments/' + data.paymentId + '/refund';
      const call = (req) =>
        auth(req).set('Idempotency-Key', 'refund:booking:' + b.bookingId + ':attempt-1');
      const info = { bookingReference: b.bookingReference, amountVnd: b.amountVnd };
      await call(api.post(url))
        .send({ ...info, reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF' })
        .expect(409);
      const review = url + '-review';
      await api.get(review).expect(401);
      const current = await call(api.get(review)).expect(200);
      expect(current.body.data).toMatchObject({
        status: 'PENDING',
        sentToProvider: false,
        method: 'MANUAL_SIMULATED',
      });
      const input = {
        ...info,
        actorId: randomUUID(),
        attempt: 1,
        note: 'demo',
        decision,
        ...(decision === 'APPROVE' && { acknowledgeSimulation: true }),
      };
      const submit = () => call(api.post(review)).send(input);
      const [first, second] = await Promise.all([submit(), submit()]);
      expect(first.status).toBe(200);
      expect(first.body.data.status).toBe(decision === 'APPROVE' ? 'REFUNDED' : 'FAILED');
      expect(second.body.data).toEqual(first.body.data);
      await call(api.post(review))
        .send({ ...input, actorId: randomUUID() })
        .expect(409);
      expect(
        await db('refund_review_audit').where({ refund_id: first.body.data.refundId }),
      ).toHaveLength(1);
    });
    it.each([
      'timeout',
      'invalid signature',
      'bank is processing',
      'definitive rejection',
      'immediate success',
    ])('handles %s without resending the refund', async (scenario) => {
      const db = getDb();
      const api = buildApp(db);
      const body = payload();
      const {
        body: { data },
      } = await create(api, body).expect(201);
      const capture = ipnFields(data.paymentUrl);
      expect((await api.get(ipn + '?' + sign(capture))).body.RspCode).toBe('00');

      const input = {
        paymentId: data.paymentId,
        bookingReference: body.bookingReference,
        amountVnd: body.amountVnd,
        reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      };
      const refundKey = 'refund:booking:' + body.bookingId + ':attempt-1';
      const entered = Promise.withResolvers();
      const responseReady = Promise.withResolvers();
      const fetchImpl = vi.fn(async (_url, options) => {
        entered.resolve();
        await responseReady.promise;
        const requestBody = JSON.parse(options.body);
        const { vnp_SecureHash, ...unsigned } = requestBody;
        expect(vnp_SecureHash).toBe(hmac(Object.values(unsigned).join('|')));
        expect(unsigned.vnp_TransactionDate).toBe(capture.vnp_PayDate);
        const command = unsigned.vnp_Command;
        if (command === 'refund') {
          if (scenario === 'timeout') throw new Error('Provider response lost');
          if (scenario === 'invalid signature') {
            const unsignedResponse = await signedRefundResponse(command, unsigned).json();
            return Response.json({ ...unsignedResponse, vnp_SecureHash: '0'.repeat(128) });
          }
          return signedRefundResponse(command, unsigned, {
            vnp_TransactionStatus:
              {
                'definitive rejection': '09',
                'immediate success': '00',
              }[scenario] ?? '06',
          });
        }
        return signedRefundResponse(command, capture, {
          vnp_TransactionType: fetchImpl.mock.calls.length === 2 ? '01' : '02',
        });
      });
      const call = () =>
        refundPayment(db, input, refundKey, {
          vnpay: { ...config, refundIp: '192.0.2.5' },
          fetchImpl,
        });
      const firstRequest = call();
      let concurrentReplay;
      try {
        await Promise.race([entered.promise, firstRequest]);
        concurrentReplay = await call();
      } finally {
        responseReady.resolve();
      }
      const first = await firstRequest;
      const retry = await call();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(concurrentReplay).toEqual({ status: 503, code: 'REFUND_IN_PROGRESS' });
      if (scenario === 'definitive rejection') {
        expect(first).toEqual({ status: 409, code: 'REFUND_REJECTED' });
        expect(retry).toEqual(first);
        return;
      }
      if (scenario === 'immediate success') {
        expect(first).toMatchObject({ status: 200, data: { status: 'REFUNDED' } });
        expect(retry).toEqual(first);
        return;
      }
      expect(first).toEqual({ status: 503, code: 'REFUND_IN_PROGRESS' });
      expect(retry).toEqual(first);
      const makeQueryDue = () =>
        db('payment_refunds')
          .where({ payment_id: data.paymentId })
          .update({ provider_next_query_at: new Date(0) });
      await makeQueryDue();
      expect(await call()).toEqual(first);
      await makeQueryDue();
      const success = await call();
      expect(success).toMatchObject({
        status: 200,
        data: { status: 'REFUNDED', amountVnd: body.amountVnd },
      });
      expect(await call()).toEqual(success);
      expect(
        fetchImpl.mock.calls.map(([, options]) => JSON.parse(options.body).vnp_Command),
      ).toEqual(['refund', 'querydr', 'querydr']);
      expect(await db('payment_refunds').where({ payment_id: data.paymentId })).toHaveLength(1);
    });
  },
  { concurrentConnections: true },
);

describe('VNPAY configuration and checkout', () => {
  it('requires opt-in and Sandbox credentials in development or test', () => {
    expect(loadVnpayConfig({})).toBeUndefined();
    const env = {
      ENABLE_PAYMENT_VNPAY: 'true',
      NODE_ENV: 'test',
      PAYMENT_VNPAY_TMN_CODE: config.tmnCode,
      PAYMENT_VNPAY_HASH_SECRET: config.hashSecret,
    };
    expect(
      loadVnpayConfig({
        ...env,
        ENABLE_PAYMENT_VNPAY_REFUND: 'true',
        PAYMENT_VNPAY_REFUND_MODE: 'MANUAL_SIMULATED',
      }),
    ).toEqual({ ...config, refundMode: 'MANUAL_SIMULATED' });
    expect(() =>
      loadVnpayConfig({
        ...env,
        PAYMENT_VNPAY_REFUND_MODE: 'MANUAL_SIMULATED',
        NODE_ENV: 'production',
      }),
    ).toThrow();
    expect(() => loadVnpayConfig({ ...env, PAYMENT_VNPAY_REFUND_MODE: 'AUTO' })).toThrow();
    expect(loadVnpayConfig(env)).toEqual(config);
    expect(
      loadVnpayConfig({
        ...env,
        ENABLE_PAYMENT_VNPAY_REFUND: 'false',
        PAYMENT_VNPAY_REFUND_SERVER_IP: '192.0.2.5',
      }),
    ).toEqual(config);
    expect(() => loadVnpayConfig({ ...env, ENABLE_PAYMENT_VNPAY_REFUND: 'true' })).toThrow(
      /PAYMENT_VNPAY_REFUND_SERVER_IP/,
    );
    expect(
      loadVnpayConfig({
        ...env,
        ENABLE_PAYMENT_VNPAY_REFUND: 'true',
        PAYMENT_VNPAY_REFUND_SERVER_IP: '192.0.2.5',
      }),
    ).toEqual({ ...config, refundIp: '192.0.2.5' });
    const sandboxUrl = 'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html';
    expect(loadVnpayConfig({ ...env, PAYMENT_VNPAY_SANDBOX_URL: sandboxUrl })).toEqual({
      ...config,
      sandboxUrl,
    });
    expect(() =>
      loadVnpayConfig({ ...env, PAYMENT_VNPAY_SANDBOX_URL: 'https://example.test' }),
    ).toThrow();
    expect(() => loadVnpayConfig({ ...env, NODE_ENV: 'production' })).toThrow();
    expect(() => loadVnpayConfig({ ...env, PAYMENT_VNPAY_HASH_SECRET: 'invalid' })).toThrow();
  });

  it('validates the supplied environment and independently blocks pure production startup', async () => {
    const env = {
      ENABLE_PAYMENT_VNPAY: '1',
      NODE_ENV: 'development',
      PAYMENT_VNPAY_TMN_CODE: config.tmnCode,
      PAYMENT_VNPAY_HASH_SECRET: config.hashSecret,
    };
    for (const nodeEnv of [undefined, 'staging', 'production']) {
      expect(() => loadVnpayConfig({ ...env, NODE_ENV: nodeEnv })).toThrow(/development\/test/);
    }
    expect(
      loadVnpayConfig({
        ...env,
        NODE_ENV: 'production',
        CINEBOOK_DEPLOYMENT_PROFILE: 'cloud-demo',
      }),
    ).toEqual(config);
    expect(() =>
      loadVnpayConfig({
        ...env,
        NODE_ENV: 'production',
        CINEBOOK_DEPLOYMENT_PROFILE: 'production',
      }),
    ).toThrow(/development\/test/);

    const mappedUrl = new URL(
      buildVnpayCheckoutUrl(
        config,
        {
          id: '11111111-1111-4111-8111-111111111111',
          booking_reference: 'CBKIPV4MAP',
          amount_vnd: 95000,
          created_at: new Date('2026-12-29T00:00:00.000Z'),
          expires_at: new Date('2026-12-29T00:07:00.000Z'),
        },
        {
          webOrigin: 'https://cinebook-web.cinebook-hoang.workers.dev',
          customerIp: '::ffff:203.0.113.10',
        },
      ),
    );
    expect(mappedUrl.searchParams.get('vnp_IpAddr')).toBe('203.0.113.10');

    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => loadVnpayConfig(env)).toThrow(/development\/test/);
      await expect(loadPaymentRuntimeEntrypointOptions(env)).rejects.toThrow(
        /forbidden outside development\/test/,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('redacts signed IPN query parameters from access logs and sets no-store (VN92-F03)', async () => {
    const lines = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString('utf8'));
        callback();
      },
    });
    const testLogger = pino(
      { level: 'info', serializers: createSafeHttpSerializers() },
      destination,
    );
    const app = createApp({
      database: { raw: async () => ({ rows: [{ '?column?': 1 }] }) },
      settings: { webOrigin },
      logger: testLogger,
      vnpayConfig: config,
    });
    const sentinelRef = 'deadbeef'.repeat(4);
    const sentinelHash = 'cafebabe'.repeat(16);
    const res = await request(app)
      .get(`${ipn}?vnp_TxnRef=${sentinelRef}&vnp_SecureHash=${sentinelHash}&vnp_Amount=9500000`)
      .expect(200);

    expect(res.body.RspCode).toBe('97');
    expect(res.headers['cache-control']).toBe('no-store');
    const serializedLogs = lines.join('');
    expect(serializedLogs.length).toBeGreaterThan(0);
    expect(serializedLogs).not.toContain(sentinelRef);
    expect(serializedLogs).not.toContain(sentinelHash);
    expect(serializedLogs).not.toContain('vnp_SecureHash');
    expect(serializedLogs).not.toContain('vnp_TxnRef');
    expect(serializedLogs).toContain('/api/v1/payments/vnpay/ipn');
  });

  it('publishes the paired opt-in fields and case-insensitive hex constraints', () => {
    const { paths } = createOpenApi();
    const schema = paths['/internal/payments'].post.requestBody.content['application/json'].schema;
    expect(schema.dependentRequired).toEqual({
      provider: ['customerIp'],
      customerIp: ['provider'],
    });
    expect(schema.then.properties.amountVnd.minimum).toBe(5000);
    for (const [name, length] of [
      ['vnp_TxnRef', 32],
      ['vnp_SecureHash', 128],
    ]) {
      const param = paths[ipn].get.parameters.find((item) => item.name === name);
      const pattern = new RegExp(param.schema.pattern);
      expect(pattern.test('Aa'.repeat(length / 2))).toBe(true);
      expect(pattern.test('G'.repeat(length))).toBe(false);
    }
  });

  it.each([
    'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
    'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html',
  ])('signs checkout to %s with server amount, UTC+7 dates and a result route', (sandboxUrl) => {
    const url = new URL(
      buildVnpayCheckoutUrl(
        sandboxUrl.includes('.vnpayment.') ? config : { ...config, sandboxUrl },
        {
          id: 'a2f8dd14-70cb-49b3-b9c4-ce38e9b6ac77',
          booking_reference: 'CBKTEST',
          amount_vnd: 95000,
          created_at: new Date('2026-12-26T19:00:00.000Z'),
          expires_at: new Date('2026-12-26T19:07:00.000Z'),
        },
        { webOrigin, customerIp: '192.0.2.1' },
      ),
    );
    expect(url.origin + url.pathname).toBe(sandboxUrl);
    const [signedQuery, hash] = url.search.slice(1).split('&vnp_SecureHash=');
    expect(hash).toBe(hmac(signedQuery));
    expect(signedQuery).toContain('vnp_OrderInfo=Thanh+toan+don+');
    expect(url.searchParams.get('vnp_Amount')).toBe('9500000');
    expect(url.searchParams.get('vnp_CreateDate')).toBe('20261227020000');
    expect(url.searchParams.get('vnp_ExpireDate')).toBe('20261227020700');
    expect(url.searchParams.get('vnp_ReturnUrl')).toBe(
      webOrigin + '/payment/result?bookingCode=CBKTEST',
    );
  });
});

describePaymentDatabase('VNPAY internal API and IPN against PostgreSQL 17', (getDb) => {
  it('keeps Mock as the default and validates opt-in before creating a VNPAY payment', async () => {
    const db = getDb();
    const api = buildApp(db);
    const disabled = buildApp(db, null);
    await create(disabled, payload()).expect(503);
    await disabled.get(ipn).expect(404);
    await create(api, { ...payload(), amountVnd: 4999 }).expect(422);
    await create(api, { ...payload(), customerIp: undefined }).expect(422);
    await create(api, { ...payload(), expiresAt: new Date(0).toISOString() }).expect(409);
    const created = await create(api, {
      ...payload(),
      provider: undefined,
      customerIp: undefined,
    }).expect(201);
    expect(new URL(created.body.data.paymentUrl).pathname).toBe('/payment/mock');
    expect(
      (await db('payment_transactions').where({ id: created.body.data.paymentId }).first())
        .provider,
    ).toBe('MOCK');
  });

  it.each(['MOCK', 'VNPAY'])('rejects switching away from %s on retry', async (first) => {
    const db = getDb();
    const api = buildApp(db);
    const vnpay = payload();
    const mock = { ...vnpay, provider: undefined, customerIp: undefined };
    const [original, changed] = first === 'MOCK' ? [mock, vnpay] : [vnpay, mock];
    const created = await create(api, original).expect(201);
    const conflict = await create(api, changed).expect(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const replay = await create(api, original).expect(200);
    expect(replay.body.data).toEqual(created.body.data);
    expect(
      await db('payment_transactions').where({ booking_id: vnpay.bookingId }).select('provider'),
    ).toEqual([{ provider: first }]);
  });

  it('preserves MOCK capture time across the ledger and event', async () => {
    const db = getDb();
    const created = await create(buildApp(db), {
      ...payload(),
      provider: undefined,
      customerIp: undefined,
      amountVnd: 4999,
    }).expect(201);
    const { paymentId } = created.body.data;
    const { event } = await simulatePayment(db, { paymentId, status: 'SUCCEEDED' });
    const row = await db('payment_transactions').where({ id: paymentId }).first();
    const stored = await db('payment_events').where({ transaction_id: paymentId }).first();
    expect(row.captured_at.toISOString()).toBe(event.occurredAt);
    expect(row.updated_at).toEqual(row.captured_at);
    expect(stored.occurred_at).toEqual(row.captured_at);
  });

  it('validates merchant, signature, amount and provider and emits one event for repeated IPNs', async () => {
    const db = getDb();
    const api = buildApp(db);
    const body = payload();
    const {
      body: { data },
    } = await create(api, body).expect(201);
    const replay = await create(api, body).expect(200);
    expect(replay.body.data.paymentUrl).toBe(data.paymentUrl);
    await create(api, { ...body, amountVnd: body.amountVnd + 1 }).expect(409);
    const id = data.paymentId;
    const fields = ipnFields(data.paymentUrl);
    await api.get(ipn + '?' + sign(fields) + '&vnp_Amount=0').expect(200, {
      RspCode: '97',
      Message: 'Invalid signature or parameters',
    });
    for (const [query, code] of [
      [sign(fields).replace('vnp_Amount=9500000', 'vnp_Amount=9600000'), '97'],
      [sign({ ...fields, vnp_TmnCode: 'OTHERPAY' }), '97'],
      [sign({ ...fields, vnp_Amount: '9600000' }), '04'],
      [sign({ ...fields, vnp_PayDate: '20260230000000' }), '99'],
      [sign({ ...fields, vnp_PayDate: '20000101000000' }), '99'],
      [sign({ ...fields, vnp_PayDate: '20990101000000' }), '99'],
      [sign({ ...fields, vnp_TxnRef: randomUUID().replaceAll('-', '') }), '01'],
      ...['01', '04', '05', '06', '09', '07'].map((status) => [
        sign({ ...fields, vnp_ResponseCode: status, vnp_TransactionStatus: status }),
        '00',
      ]),
    ]) {
      const res = await api.get(ipn + '?' + query).expect(200);
      expect(res.body.RspCode).toBe(code);
    }
    expect(await simulatePayment(db, { paymentId: id, status: 'SUCCEEDED' })).toEqual({
      outcome: 'NOT_FOUND',
    });
    expect(await issueDemoGrant(db, id, { secret: config.hashSecret, nodeEnv: 'test' })).toEqual({
      outcome: 'NOT_FOUND',
    });
    expect(await db('payment_transactions').where({ id }).first()).toMatchObject({
      status: 'PENDING',
      reconciliation_code: '07/07',
      captured_at: null,
    });
    expect(await db('payment_events').where({ transaction_id: id })).toHaveLength(0);
    const saved = await api.get(ipn + '?' + sign(fields)).expect(200);
    expect(saved.body.RspCode).toBe('00');
    expect((await db('payment_transactions').where({ id }).first()).reconciliation_code).toBeNull();
    expect(saved.headers['cache-control']).toBe('no-store');
    expect((await api.get(ipn + '?' + sign(fields)).expect(200)).body.RspCode).toBe('02');

    const events = await db('payment_events').where({ transaction_id: id });
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({
      status: 'SUCCEEDED',
      paymentId: id,
      amountVnd: body.amountVnd,
    });
    expect(await db('webhook_deliveries').where({ event_id: events[0].event_id })).toHaveLength(1);
    expect(await paymentFacts(db, { bookingReferences: [body.bookingReference] })).toEqual([
      {
        bookingReference: body.bookingReference,
        facts: [
          {
            kind: 'CAPTURE',
            factId: id,
            amountVnd: body.amountVnd,
            occurredAt: events[0].payload.occurredAt,
          },
        ],
      },
    ]);
    const refund = await auth(api.post('/internal/payments/' + id + '/refund'))
      .set('Idempotency-Key', 'refund:booking:' + body.bookingId + ':attempt-1')
      .send({
        bookingReference: body.bookingReference,
        amountVnd: body.amountVnd,
        reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
      })
      .expect(409);
    expect(refund.body.error.code).toBe('REFUND_MANUAL_REVIEW');
    expect(await db('payment_refunds').where({ payment_id: id })).toHaveLength(0);
  });

  it('records definitive failure and keeps a successful late IPN available for Core reconciliation', async () => {
    const db = getDb();
    const api = buildApp(db);
    const body = payload();
    const {
      body: { data: failed },
    } = await create(api, body).expect(201);
    const fields = {
      ...ipnFields(failed.paymentUrl),
      vnp_ResponseCode: '24',
      vnp_TransactionStatus: '02',
    };
    expect((await api.get(ipn + '?' + sign(fields)).expect(200)).body.RspCode).toBe('00');
    expect((await db('payment_transactions').where({ id: failed.paymentId }).first()).status).toBe(
      'FAILED',
    );
    const {
      body: { data: late },
    } = await create(api, payload()).expect(201);
    await db('payment_transactions')
      .where({ id: late.paymentId })
      .update({ expires_at: new Date(Date.now() - 1) });
    expect(
      (await api.get(ipn + '?' + sign(ipnFields(late.paymentUrl))).expect(200)).body.RspCode,
    ).toBe('00');
    expect((await db('payment_transactions').where({ id: late.paymentId }).first()).status).toBe(
      'SUCCEEDED',
    );
  });
});

describePaymentDatabase('P05 rollback on an isolated ledger', (getDb) => {
  it('preserves MOCK records and refuses to lose the VNPAY provider', async () => {
    const db = getDb();
    const api = buildApp(db);
    const mock = await create(api, {
      ...payload(),
      provider: undefined,
      customerIp: undefined,
    }).expect(201);
    const id = mock.body.data.paymentId;
    await providerMigration.down(db);
    expect(await db.schema.hasColumn('payment_transactions', 'provider')).toBe(false);
    await providerMigration.up(db);
    expect((await db('payment_transactions').where({ id }).first()).provider).toBe('MOCK');
    const vnpay = await create(api, payload()).expect(201);
    await expect(providerMigration.down(db)).rejects.toThrow('Cannot drop payment provider');
    expect(
      (await db('payment_transactions').where({ id: vnpay.body.data.paymentId }).first()).provider,
    ).toBe('VNPAY');
  });
});

describePaymentDatabase(
  'Concurrent VNPAY IPN delivery',
  (getDb) => {
    it('commits one capture, event and webhook for four duplicate notifications', async () => {
      const db = getDb();
      const api = buildApp(db);
      const body = payload();
      const {
        body: { data },
      } = await create(api, body).expect(201);
      const url = ipn + '?' + sign(ipnFields(data.paymentUrl));
      const blocker = await db.transaction();
      let replies;
      try {
        await blocker('payment_transactions').where({ id: data.paymentId }).forUpdate().first();
        replies = Promise.allSettled(Array.from({ length: 4 }, () => api.get(url).expect(200)));
        // Hold the row until all four handlers reach SELECT FOR UPDATE in this schema.
        await expect
          .poll(
            async () => {
              const row = await db('pg_locks')
                .whereRaw("relation = 'payment_transactions'::regclass")
                .where({ mode: 'RowShareLock', granted: true })
                .countDistinct('pid as holders')
                .first();
              return Number(row.holders);
            },
            { timeout: 5000 },
          )
          .toBe(5);
      } finally {
        await blocker.rollback();
        await replies;
      }
      const codes = (await replies).map((reply) => {
        if (reply.status === 'rejected') throw reply.reason;
        return reply.value.body.RspCode;
      });
      expect(codes.sort()).toEqual(['00', '02', '02', '02']);
      const events = await db('payment_events')
        .where({ transaction_id: data.paymentId })
        .select('event_id');
      expect(events).toHaveLength(1);
      expect(await db('webhook_deliveries').select('event_id')).toEqual(events);
      const [entry] = await paymentFacts(db, { bookingReferences: [body.bookingReference] });
      expect(entry.facts).toEqual([
        expect.objectContaining({
          kind: 'CAPTURE',
          factId: data.paymentId,
          amountVnd: body.amountVnd,
        }),
      ]);
    }, 15000);

    it('blocks MANUAL and MANUAL_SIMULATED terminal decisions on AUTO timeout and preserves late REFUNDED settlement', async () => {
      const db = getDb();
      const api = buildApp(db);
      const body = payload();
      const {
        body: { data },
      } = await create(api, body).expect(201);
      const ipnRes = await api.get(ipn + '?' + sign(ipnFields(data.paymentUrl))).expect(200);
      expect(ipnRes.body.RspCode).toBe('00');

      const refundKey = 'refund:booking:' + body.bookingId + ':attempt-1';
      const autoRes = await refundPayment(
        db,
        {
          paymentId: data.paymentId,
          bookingReference: body.bookingReference,
          amountVnd: body.amountVnd,
          reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
        },
        refundKey,
        {
          vnpay: { ...config, refundIp: '192.0.2.5' },
          fetchImpl: async () => {
            throw new Error('simulated timeout');
          },
        },
      );
      expect(autoRes).toEqual({ status: 503, code: 'REFUND_IN_PROGRESS' });

      const pendingRow = await db('payment_refunds')
        .where({ payment_id: data.paymentId, idempotency_key: refundKey })
        .first();
      expect(pendingRow.status).toBe('PENDING');
      expect(pendingRow.provider_requested_at).toBeTruthy();

      const actorId = randomUUID();
      for (const refundMode of ['MANUAL', 'MANUAL_SIMULATED']) {
        const snapshot = await reviewRefund(db, data.paymentId, refundKey, null, { refundMode });
        expect(snapshot.status).toBe(200);
        expect(snapshot.data).toMatchObject({
          status: 'PENDING',
          refundId: pendingRow.id,
          sentToProvider: true,
          method: 'AUTO',
          enabled: false,
        });

        const rejectRes = await reviewRefund(
          db,
          data.paymentId,
          refundKey,
          {
            decision: 'REJECT',
            attempt: 1,
            actorId,
            bookingReference: body.bookingReference,
            amountVnd: body.amountVnd,
            note: 'Attempt reject while AUTO pending',
            ...(refundMode === 'MANUAL' ? { evidence: 'BANK-CHECK-01' } : {}),
          },
          { refundMode },
        );
        expect(rejectRes).toEqual({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });

        const approveRes = await reviewRefund(
          db,
          data.paymentId,
          refundKey,
          {
            decision: 'APPROVE',
            attempt: 1,
            actorId,
            bookingReference: body.bookingReference,
            amountVnd: body.amountVnd,
            note: 'Attempt approve while AUTO pending',
            ...(refundMode === 'MANUAL_SIMULATED'
              ? { acknowledgeSimulation: true }
              : { evidence: '15499988', refundedAt: new Date().toISOString() }),
          },
          { refundMode },
        );
        expect(approveRes).toEqual({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
      }

      expect(await db('refund_review_audit').where({ refund_id: pendingRow.id })).toHaveLength(0);

      const settledAt = new Date(Math.max(Date.now(), pendingRow.provider_requested_at.getTime()));
      await settleProviderRefund(db, data.paymentId, pendingRow.id, {
        status: 'REFUNDED',
        reference: '15499988',
        refundedAt: settledAt,
      });

      const finalSnapshot = await reviewRefund(db, data.paymentId, refundKey, null, {
        refundMode: 'MANUAL',
      });
      expect(finalSnapshot.status).toBe(200);
      expect(finalSnapshot.data).toMatchObject({
        status: 'REFUNDED',
        refundId: pendingRow.id,
        sentToProvider: true,
        method: 'AUTO',
      });
      expect((await db('payment_transactions').where({ id: data.paymentId }).first()).status).toBe(
        'REFUNDED',
      );
    }, 15000);
  },
  { concurrentConnections: true },
);
