import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { claimDelivery, finishDelivery } from './worker.repository.js';
import { signDelivery, planDelivery } from './delivery.js';

const policy = z
  .strictObject({
    backoffMs: z.array(z.int().min(1000).max(2147483647)),
    windowMs: z.int().positive().max(2147483647),
    timeoutMs: z.int().positive().max(5000),
    leaseMs: z.int().positive().max(2147483647),
  })
  .refine((p) => p.leaseMs > p.timeoutMs)
  // One initial send plus one retry per delay. Even with instant responses
  // the last retry must have positive time left inside the configured window.
  .refine((p) => p.backoffMs.reduce((sum, delay) => sum + delay, 0) < p.windowMs);

async function send(url, signed, timeoutMs, fetchImpl) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      ...signed,
      redirect: 'manual',
      signal,
    });
    const status = response.status;
    if (status === 401) {
      const body = await response.json().catch(() => null);
      return {
        status,
        code: body?.error?.code === 'STALE_TIMESTAMP' ? 'STALE_TIMESTAMP' : 'HTTP_401',
      };
    }
    await response.body?.cancel().catch(() => {});
    return {
      status,
      retryAfter: response.headers.get('Retry-After'),
      code: status === 200 ? null : 'HTTP_' + status,
    };
  } catch {
    return { code: 'TIMEOUT' };
  }
}

// Keep the lease and window on the PostgreSQL clock even if the host clock drifts.
function deliveryTime(job) {
  return job.now + Math.ceil(performance.now() - job.sampledAt);
}

// One bounded tick. Only a trusted service origin may be supplied by the composition root.
export function createDeliveryWorker({
  db,
  coreOrigin,
  secret,
  schedule,
  fetchImpl = fetch,
  dispatcherFactory,
  clock = deliveryTime,
}) {
  const origin = new URL(coreOrigin);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== coreOrigin)
    throw new Error('Invalid Core origin');
  if (typeof secret !== 'string' || !secret.trim()) throw new Error('Missing webhook secret');
  const options = policy.parse(schedule);
  const url = new URL('/internal/payment-events', origin);
  return async function deliverNext() {
    const job = await claimDelivery(db, options);
    if (!job) return 'IDLE';
    if (job.exhausted) return 'FAILED';
    const now = () => Math.max(job.now, clock(job));
    const event = {
      rawBody: job.rawBody,
      now: now(),
      requestId: randomUUID(),
    };
    const signed = dispatcherFactory ? null : signDelivery({ ...event, secret });
    // Claim/commit and signing consume part of both budgets. A zero-length
    // timeout would still let fetch start before the abort event fires.
    const start = now();
    const remaining = Math.min(job.deadlineMs, job.leaseUntil.getTime()) - start;
    if (remaining <= 0) {
      if (start >= job.leaseUntil.getTime()) return 'SUPERSEDED';
      const failed = await finishDelivery(db, job, { status: 'FAILED' }, 'RETRY_EXHAUSTED');
      return failed ? 'FAILED' : 'SUPERSEDED';
    }
    const timeoutMs = Math.min(options.timeoutMs, remaining);
    // M06.5 accepts budgets >= 500 ms. Never round up a short remaining lease.
    let result;
    if (!dispatcherFactory) result = await send(url, signed, timeoutMs, fetchImpl);
    else if (timeoutMs < 500) result = { code: 'TIMEOUT' };
    else {
      try {
        const dispatcher = dispatcherFactory({
          coreBaseUrl: coreOrigin,
          webhookSecret: secret,
          timeoutMs,
          fetchImpl,
        });
        const reply = await dispatcher.dispatchPaymentEvent(event);
        const { status, code } = reply;
        // Never persist arbitrary upstream messages or codes.
        result = {
          status,
          code:
            status === 200
              ? null
              : status === 401 && code === 'STALE_TIMESTAMP'
                ? 'STALE_TIMESTAMP'
                : status == null
                  ? 'TIMEOUT'
                  : 'HTTP_' + status,
          retryAfter: reply.retryAfter,
          retryAfterInfo: reply.retryAfterInfo,
        };
      } catch {
        result = { status: null, code: 'TIMEOUT' };
      }
    }
    const plan = planDelivery({
      ...result,
      now: now(),
      attemptCount: job.attemptCount,
      backoffMs: options.backoffMs,
      deadlineMs: job.deadlineMs,
    });
    const updated = await finishDelivery(db, job, plan, result.code);
    return updated ? plan.status : 'SUPERSEDED';
  };
}
