import { z } from 'zod';
import { smtpFailure } from '../templates/mail.js';
import { open } from './payload.js';
import { claimEmail, finishEmail } from './worker.repository.js';

const duration = z.int().positive().max(2147483647);
const policy = z
  .strictObject({
    timeoutMs: duration,
    leaseMs: duration,
    maxAgeMs: duration.max(24 * 60 * 60 * 1000),
    backoffMs: z.array(duration).max(4),
  })
  .refine((p) => p.timeoutMs < p.leaseMs);
export function createEmailWorker({ db, keys, send, schedule, clock = Date.now }) {
  const limits = policy.parse(schedule);
  if (typeof send !== 'function') throw new TypeError('Missing email transport');
  return async function processNext() {
    const job = await claimEmail(db, limits, keys.payload.keys);
    if (!job) return 'IDLE';
    if (job.expired) return 'FAILED';
    let outcome = 'PAYLOAD_UNAVAILABLE';
    let timer;
    try {
      const { template, row } = job;
      const message = {
        templateCode: template.code,
        recipientName: row.recipient_name,
        recipientEmail: row.recipient_email,
        payload: open(row, keys.payload),
      };
      const deadlineMs = Math.min(job.deadlineMs, job.leaseUntil);
      const now = clock();
      if (!Number.isFinite(now) || now >= deadlineMs) {
        outcome = 'EXPIRED';
      } else {
        outcome = 'SMTP_ERROR';
        const controller = new AbortController();
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve({ outcome: 'SMTP_TIMEOUT' });
          }, limits.timeoutMs);
        });
        const result = await Promise.race([
          send({ template, message, deadlineMs, clock, signal: controller.signal }),
          timeout,
        ]);
        if (['SENT', 'EXPIRED', 'SMTP_TIMEOUT', 'SMTP_PERMANENT'].includes(result?.outcome))
          outcome = result.outcome;
      }
    } catch (error) {
      if (outcome === 'SMTP_ERROR') outcome = smtpFailure(error);
    } finally {
      clearTimeout(timer);
    }
    return finishEmail(db, job, outcome, limits);
  };
}
