import { z } from 'zod';
import { open } from './payload.js';
import { claimEmail, finishEmail } from './worker.repository.js';

const duration = z.int().positive().max(2147483647);
const policy = z
  .strictObject({
    timeoutMs: duration,
    leaseMs: duration,
    maxAgeMs: duration,
    backoffMs: z.array(duration),
  })
  .refine((p) => p.timeoutMs < p.leaseMs);
export function createEmailWorker({ db, keys, send, schedule }) {
  const limits = policy.parse(schedule);
  if (typeof send !== 'function') throw new TypeError('Missing email transport');
  return async function processNext() {
    const job = await claimEmail(db, limits);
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
      outcome = 'SMTP_ERROR';
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ outcome: 'SMTP_TIMEOUT' }), limits.timeoutMs);
      });
      const result = await Promise.race([send({ template, message }), timeout]);
      if (['SENT', 'EXPIRED', 'SMTP_TIMEOUT'].includes(result?.outcome)) outcome = result.outcome;
    } catch {
      // Transport errors can include addresses, provider replies or tokens.
    } finally {
      clearTimeout(timer);
    }
    return finishEmail(db, job, outcome, limits);
  };
}
