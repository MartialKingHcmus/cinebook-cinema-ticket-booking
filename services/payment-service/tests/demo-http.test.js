import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import request from 'supertest';
import { it, expect } from 'vitest';
import { createApp } from '../src/app.js';
import { createDemoRouter } from '../src/modules/payments/demo.routes.js';
import { createPayment } from '../src/modules/payments/ledger.service.js';
import { describePaymentDatabase } from './payment-database.js';

const origin = 'https://web.example.test';
function client(options) {
  const internalRouter = Router();
  internalRouter.use('/payments', createDemoRouter(options));
  return request(
    createApp({ database: options.db, settings: { webOrigin: origin }, internalRouter }),
  );
}
const path = (id) => '/internal/payments/' + id + '/mock-result';
it('does not expose the simulator by default or in production', async () => {
  for (const options of [{}, { enabled: true, nodeEnv: 'production' }])
    await client(options).post(path(randomUUID())).send({}).expect(404);
  expect(() => createDemoRouter({ enabled: true, nodeEnv: 'test' })).toThrow('verifier');
});
describePaymentDatabase('demo grant', (getDb) => {
  it('requires the right live grant and records exactly one event on replay', async () => {
    const db = getDb(),
      bookingId = randomUUID(),
      token = randomUUID();
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    const {
      data: { paymentId },
    } = await createPayment(
      db,
      { bookingId, bookingReference: 'CBKDEMO1', currency: 'VND', amountVnd: 95000, expiresAt },
      'payment:booking:' + bookingId,
      origin,
    );
    const api = client({
      db,
      enabled: true,
      nodeEnv: 'test',
      verifyGrant: (value) => (value === token ? { paymentId, expiresAt } : null),
    });
    const submit = (body, id = paymentId) =>
      api.post(path(id)).auth(token, { type: 'bearer' }).send(body);
    const result = { status: 'SUCCEEDED' };
    await api.post(path(paymentId)).send(result).expect(401);
    await submit(result, randomUUID()).expect(403);
    await submit({ ...result, amountVnd: 1 }).expect(422);
    const ok = await submit(result).expect(200);
    expect(ok.body.data).toEqual({ outcome: 'RECORDED' });
    expect((await submit(result).expect(200)).body.data).toEqual({ outcome: 'REPLAY' });
    await submit({ status: 'FAILED' }).expect(409);
    expect(await db('payment_events').where({ transaction_id: paymentId })).toHaveLength(1);
  });
});
