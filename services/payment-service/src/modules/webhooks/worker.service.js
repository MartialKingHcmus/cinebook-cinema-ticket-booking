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
  dispatcher,
  fetchImpl = fetch,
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
    const currentNow = now();
    // Claim/commit consumes part of both budgets. A zero-length
    // timeout would still let fetch start before the abort event fires.
    const remaining = Math.min(job.deadlineMs, job.leaseUntil.getTime()) - currentNow;
    if (remaining <= 0) {
      if (currentNow >= job.leaseUntil.getTime()) return 'SUPERSEDED';
      const failed = await finishDelivery(db, job, { status: 'FAILED' }, 'RETRY_EXHAUSTED');
      return failed ? 'FAILED' : 'SUPERSEDED';
    }
    const requestId = randomUUID();
    let result;
    if (dispatcher && typeof dispatcher.dispatchPaymentEvent === 'function') {
      result = await dispatcher.dispatchPaymentEvent({
        rawBody: job.rawBody,
        requestId,
        now: currentNow,
      });
    } else {
      const signed = signDelivery({
        rawBody: job.rawBody,
        secret,
        now: currentNow,
        requestId,
      });
      result = await send(url, signed, Math.min(options.timeoutMs, remaining), fetchImpl);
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
