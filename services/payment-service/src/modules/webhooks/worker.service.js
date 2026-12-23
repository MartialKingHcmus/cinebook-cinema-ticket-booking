import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { claimDelivery, finishDelivery } from './worker.repository.js';
import { signDelivery, planDelivery } from './delivery.js';

const policy = z
  .strictObject({
    backoffMs: z.array(z.int().min(1000).max(2147483647)),
    windowMs: z.int().positive().max(2147483647),
    timeoutMs: z.int().positive().max(2147483647),
    leaseMs: z.int().positive().max(2147483647),
  })
  .refine((p) => p.leaseMs > p.timeoutMs);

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

// One bounded tick. Only a trusted service origin may be supplied by the composition root.
export function createDeliveryWorker({ db, coreOrigin, secret, schedule, fetchImpl = fetch }) {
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
    const signed = signDelivery({
      rawBody: job.rawBody,
      secret,
      now: job.now,
      requestId: randomUUID(),
    });
    const result = await send(url, signed, options.timeoutMs, fetchImpl);
    const plan = planDelivery({
      ...result,
      attemptCount: job.attemptCount,
      backoffMs: options.backoffMs,
      deadlineMs: job.deadlineMs,
    });
    const updated = await finishDelivery(db, job, plan, result.code);
    return updated ? plan.status : 'SUPERSEDED';
  };
}
