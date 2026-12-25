import { createHmac, randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { STEP03B_WEBHOOK_429 as fixture } from '../../../docs/api-contracts/examples/merge-readiness-examples.json';
import { planDelivery, signDelivery } from '../src/modules/webhooks/delivery.js';

const now = Date.parse(fixture.first.request.body.occurredAt);
const budget = { now, backoffMs: [5000, 10000], attemptCount: 1, deadlineMs: now + 60000 };
it('retains the exact payload and signs again after the 429 fixture delay', () => {
  const rawBody = JSON.stringify(fixture.first.request.body, null, 2);
  const secret = randomUUID();
  const sign = (request, time) =>
    signDelivery({ rawBody, requestId: request.headers['X-Request-Id'], secret, now: time });
  const first = sign(fixture.first.request, now);
  const response = fixture.first.response;
  const next = planDelivery({
    ...budget,
    status: response.status,
    retryAfter: response.headers['Retry-After'],
  });
  expect(next.nextRetryAt.toISOString()).toBe(fixture.first.given.limiterWindowEndsAt);
  const retry = sign(fixture.retry.request, next.nextRetryAt.getTime());
  expect(retry.body).toBe(first.body);
  expect(retry.headers['X-Webhook-Event-Id']).toBe(first.headers['X-Webhook-Event-Id']);
  const stamp = fixture.retry.request.headers['X-Webhook-Timestamp'];
  expect(retry.headers['X-Webhook-Timestamp']).toBe(stamp);
  const signature = createHmac('sha256', secret)
    .update([stamp, fixture.first.request.body.eventId, rawBody].join('.'))
    .digest('hex');
  expect(retry.headers['X-Webhook-Signature']).toBe('v1=' + signature);
  expect(retry.headers['X-Webhook-Signature']).not.toBe(first.headers['X-Webhook-Signature']);
  expect(
    planDelivery({ ...budget, status: fixture.retry.response.status, attemptCount: 2 }),
  ).toEqual({ status: 'DELIVERED' });
});
it.each(['1', '0', '-4', 'oops', undefined])(
  'keeps the backoff for Retry-After %s',
  (retryAfter) => {
    expect(planDelivery({ ...budget, status: 429, retryAfter }).nextRetryAt).toEqual(
      new Date(now + 5000),
    );
  },
);
it('honours an HTTP date and stops at either budget limit', () => {
  expect(
    planDelivery({ ...budget, status: 429, retryAfter: new Date(now + 30000).toUTCString() })
      .nextRetryAt,
  ).toEqual(new Date(now + 30000));
  expect(planDelivery({ ...budget, status: 429, retryAfter: '61' })).toEqual({ status: 'FAILED' });
  expect(planDelivery({ ...budget, status: 503, attemptCount: 3 })).toEqual({ status: 'FAILED' });
});
it.each([400, 401, 404, 422])('stops on permanent HTTP %i', (status) => {
  expect(planDelivery({ ...budget, status })).toEqual({ status: 'FAILED' });
});
it.each([
  { status: 401, code: 'STALE_TIMESTAMP' },
  { status: 503 },
  { status: 500 },
  { code: 'TIMEOUT' },
])('retries %o', (response) => {
  expect(planDelivery({ ...budget, ...response }).status).toBe('PENDING');
});

it('accepts only current tracing IDs and a finite signing time', () => {
  const input = {
    rawBody: JSON.stringify(fixture.first.request.body),
    requestId: randomUUID(),
    secret: randomUUID(),
    now,
  };
  expect(signDelivery(input).headers['X-Request-Id']).toBe(input.requestId);
  for (const requestId of ['req_legacy', '123e4567-e89b-12d3-a456-426614174000']) {
    expect(() => signDelivery({ ...input, requestId })).toThrow('Invalid request ID');
  }
  expect(() => signDelivery({ ...input, now: NaN })).toThrow('Invalid signing time');
});

it('fails closed on invalid retry timing or exhausted retry windows', () => {
  for (const patch of [
    { now: NaN },
    { attemptCount: 0 },
    { attemptCount: 1.5 },
    { retryAfter: '9'.repeat(400) },
  ]) {
    expect(planDelivery({ ...budget, status: 429, ...patch })).toEqual({ status: 'FAILED' });
  }
  expect(planDelivery({ ...budget, status: 429, retryAfter: '60' })).toEqual({ status: 'FAILED' });
  expect(planDelivery({ ...budget, status: 429, retryAfter: '59' }).nextRetryAt).toEqual(
    new Date(budget.deadlineMs - 1000),
  );
});

it.each([429, 503])('keeps M06.5 Retry-After within the worker window for %i', (status) => {
  const compute = (retryAfterInfo) => planDelivery({ ...budget, status, retryAfterInfo });
  expect(compute({ kind: 'valid', delayMs: 12000 }).nextRetryAt).toEqual(new Date(now + 12000));
  expect(compute({ kind: 'unrepresentable' })).toEqual({ status: 'FAILED' });
  expect(compute({ kind: 'valid', delayMs: 60000 })).toEqual({ status: 'FAILED' });
  expect(compute({ kind: 'invalid' }).nextRetryAt).toEqual(new Date(now + 5000));
});
