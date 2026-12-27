import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadVnpayConfig } from '../src/config/vnpay-env.js';
import { issueDemoGrant, simulatePayment } from '../src/modules/payments/gateway.service.js';
import { paymentFacts } from '../src/modules/payments/ledger.service.js';
import { buildVnpayCheckoutUrl } from '../src/modules/payments/vnpay.js';
import { createPaymentInternalRouter } from '../src/shared/runtime-assembly.js';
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

describe('VNPAY configuration and checkout', () => {
  it('requires opt-in and Sandbox credentials in development or test', () => {
    expect(loadVnpayConfig({})).toBeUndefined();
    const env = {
      ENABLE_PAYMENT_VNPAY: 'true',
      NODE_ENV: 'test',
      PAYMENT_VNPAY_TMN_CODE: config.tmnCode,
      PAYMENT_VNPAY_HASH_SECRET: config.hashSecret,
    };
    expect(loadVnpayConfig(env)).toEqual(config);
    expect(() => loadVnpayConfig({ ...env, NODE_ENV: 'production' })).toThrow();
    expect(() => loadVnpayConfig({ ...env, PAYMENT_VNPAY_HASH_SECRET: 'invalid' })).toThrow();
  });

  it('signs the VNPAY sandbox URL with server amount, UTC+7 dates and a result route', () => {
    const url = new URL(
      buildVnpayCheckoutUrl(
        config,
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
    expect(url.origin + url.pathname).toBe('https://sandbox.vnpayment.vn/paymentv2/vpcpay.html');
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
      [sign({ ...fields, vnp_TxnRef: randomUUID().replaceAll('-', '') }), '01'],
      [sign({ ...fields, vnp_ResponseCode: '07', vnp_TransactionStatus: '07' }), '99'],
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
    expect((await db('payment_transactions').where({ id }).first()).status).toBe('PENDING');
    const saved = await api.get(ipn + '?' + sign(fields)).expect(200);
    expect(saved.body.RspCode).toBe('00');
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
    expect(refund.body.error.code).toBe('REFUND_REJECTED');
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
