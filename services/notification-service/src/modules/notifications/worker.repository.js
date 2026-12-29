import { randomUUID } from 'node:crypto';
import { databaseTime } from './queue.repository.js';

function terminal(tx, id, status, now) {
  return tx('notification_messages')
    .where({ id, status: 'QUEUED' })
    .update({
      status,
      terminal_at: now,
      sent_at: status === 'SENT' ? now : null,
      payload_ciphertext: null,
      payload_key_version: null,
      next_retry_at: null,
      updated_at: now,
    });
}
function deadline(row, policy) {
  return Math.min(
    row.created_at.getTime() + policy.maxAgeMs,
    row.expires_at?.getTime() ?? Infinity,
  );
}
export function claimEmail(db, policy, payloadKeys) {
  return db.transaction(async (tx) => {
    const row = await tx('notification_messages')
      .where({ status: 'QUEUED' })
      .where('next_retry_at', '<=', tx.raw('clock_timestamp()'))
      .orderBy('next_retry_at')
      .forUpdate()
      .skipLocked()
      .first();
    if (!row) return null;
    if (payloadKeys && !payloadKeys.has(row.payload_key_version)) {
      throw new Error('Unavailable notification payload key version');
    }
    const now = await databaseTime(tx);
    await tx('notification_attempts')
      .where({ notification_id: row.id, status: 'PENDING' })
      .update({ status: 'FAILED', error_code: 'LEASE_EXPIRED', finished_at: now });
    if (
      deadline(row, policy) <= now.getTime() ||
      row.attempt_count >= policy.backoffMs.length + 1
    ) {
      await terminal(tx, row.id, 'FAILED', now);
      return { expired: true };
    }
    const attempt = row.attempt_count + 1;
    await tx('notification_attempts').insert({
      id: randomUUID(),
      notification_id: row.id,
      attempt_number: attempt,
      attempted_at: now,
    });
    await tx('notification_messages')
      .where({ id: row.id })
      .update({
        attempt_count: attempt,
        next_retry_at: new Date(now.getTime() + policy.leaseMs),
        updated_at: now,
      });
    const template = await tx('notification_templates').where({ id: row.template_id }).first();
    return {
      row,
      attempt,
      template,
      deadlineMs: deadline(row, policy),
      leaseUntil: now.getTime() + policy.leaseMs,
    };
  });
}
export function finishEmail(db, job, outcome, policy) {
  return db.transaction(async (tx) => {
    const row = await tx('notification_messages')
      .where({ id: job.row.id, status: 'QUEUED', attempt_count: job.attempt })
      .forUpdate()
      .first();
    if (!row) return 'SUPERSEDED';
    const now = await databaseTime(tx);
    // A worker can lose its lease while it is waiting for SMTP or for this row lock.
    if (row.next_retry_at <= now) return 'SUPERSEDED';
    const sent = outcome === 'SENT';
    const status = sent ? 'SENT' : 'FAILED';
    const finished = await tx('notification_attempts')
      .where({ notification_id: row.id, attempt_number: job.attempt, status: 'PENDING' })
      .update({ status, error_code: sent ? null : outcome, finished_at: now });
    // QUEUED also covers backoff. Only the first completion may schedule a retry.
    if (finished !== 1) return 'SUPERSEDED';
    const delay = policy.backoffMs[job.attempt - 1];
    if (
      !sent &&
      outcome !== 'EXPIRED' &&
      outcome !== 'SMTP_PERMANENT' &&
      delay !== undefined &&
      now.getTime() + delay < deadline(row, policy)
    ) {
      await tx('notification_messages')
        .where({ id: row.id })
        .update({ next_retry_at: new Date(now.getTime() + delay), updated_at: now });
      return 'QUEUED';
    }
    await terminal(tx, row.id, status, now);
    return status;
  });
}
