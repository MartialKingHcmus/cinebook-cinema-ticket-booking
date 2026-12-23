import { expect, it, vi } from 'vitest';
import { describeRaces, race } from '../../../scripts/tv5-isolated-races.mjs';
import { fixture } from './queue-cases.js';
import { enqueueEmail } from '../src/modules/notifications/queue.service.js';
import { claimEmail, finishEmail } from '../src/modules/notifications/worker.repository.js';
import { createEmailWorker } from '../src/modules/notifications/worker.service.js';
import { retainBatch } from '../src/modules/notifications/retention.repository.js';

const migrations = import.meta.glob('../src/db/migrations/*.js', { eager: true });
const schedule = { timeoutMs: 3000, leaseMs: 10000, maxAgeMs: 86400000, backoffMs: [1000] };
const webOrigin = 'https://web.example.test';
describeRaces(
  'notification',
  Object.keys(migrations)
    .sort()
    .map((k) => migrations[k]),
  (getDb) => {
    it('acknowledges a single committed notification for concurrent replays', async () => {
      const db = getDb();
      const { keys, input, rows } = await fixture(db);
      const [a, b] = await race(db, (tx) => enqueueEmail({ db: tx, keys, webOrigin }, input));
      expect(a.status).toBe(202);
      expect(a).toEqual(b);
      expect(await rows().pluck('id')).toEqual([a.data.notificationId]);
    });
    it('rejects concurrent changes under the same key without mutating the winner', async () => {
      const db = getDb();
      const { keys, input, rows } = await fixture(db);
      const send = (name) => (tx) =>
        enqueueEmail(
          { db: tx, keys, webOrigin },
          { ...input, message: { ...input.message, recipientName: name } },
        );
      const results = await race(db, send('A'), send('B'));
      expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
      expect(await rows().pluck('recipient_name')).toEqual([results[0].status === 202 ? 'A' : 'B']);
    });
    it('gives only one worker the lease', async () => {
      const db = getDb();
      const { enqueue } = await fixture(db);
      await enqueue();
      const jobs = await race(db, (tx) => claimEmail(tx, schedule));
      expect(jobs.filter(Boolean)).toHaveLength(1);
      expect(await db('notification_attempts').pluck('attempt_number')).toEqual([1]);
    });
    it('does not hold locks during SMTP and prevents a second send while waiting', async () => {
      const db = getDb();
      const { enqueue, keys, rows } = await fixture(db);
      await enqueue();
      const entered = Promise.withResolvers(),
        ack = Promise.withResolvers();
      const send = vi.fn(() => {
        entered.resolve();
        return ack.promise;
      });
      const first = createEmailWorker({ db, keys, schedule, send })();
      try {
        await entered.promise;
        await db.transaction((tx) => tx('notification_messages').forUpdate().noWait().first());
        expect(await createEmailWorker({ db, keys, schedule, send })()).toBe('IDLE');
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        ack.resolve({ outcome: 'SENT' });
        await first;
      }
      expect(await first).toBe('SENT');
      expect((await rows().first()).payload_ciphertext).toBeNull();
    });
    it('ignores an expired claim even before a successor takes the job', async () => {
      const db = getDb();
      const { enqueue, rows } = await fixture(db);
      await enqueue();
      const job = await claimEmail(db, schedule);
      await rows().update({ next_retry_at: new Date(0) });
      expect(await finishEmail(db, job, 'SENT', schedule)).toBe('SUPERSEDED');
      expect((await rows().first()).status).toBe('QUEUED');
    });
    it('accepts only one completion of a pending attempt even if a retry is scheduled', async () => {
      const db = getDb();
      const { enqueue, rows } = await fixture(db);
      await enqueue();
      const job = await claimEmail(db, schedule);
      const outcomes = await race(db, (tx) => finishEmail(tx, job, 'SMTP_ERROR', schedule));
      expect(outcomes.sort()).toEqual(['QUEUED', 'SUPERSEDED']);
      expect(await finishEmail(db, job, 'SENT', schedule)).toBe('SUPERSEDED');
      expect((await rows().first()).status).toBe('QUEUED');
      expect(await db('notification_attempts').pluck('status')).toEqual(['FAILED']);
    });
    it('reclaims a crash once and never exceeds the configured attempt limit', async () => {
      const db = getDb();
      const { enqueue, rows } = await fixture(db);
      await enqueue();
      const first = await claimEmail(db, schedule);
      await rows().update({ next_retry_at: new Date(0) });
      const claims = await race(db, (tx) => claimEmail(tx, schedule));
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(claims.find(Boolean).attempt).toBe(2);
      expect(await finishEmail(db, first, 'SENT', schedule)).toBe('SUPERSEDED');
      await rows().update({ next_retry_at: new Date(0) });
      expect(await claimEmail(db, schedule)).toEqual({ expired: true });
      expect(await db('notification_attempts').pluck('error_code')).toEqual([
        'LEASE_EXPIRED',
        'LEASE_EXPIRED',
      ]);
      expect(await rows().first()).toMatchObject({
        attempt_count: 2,
        status: 'FAILED',
        payload_ciphertext: null,
        payload_key_version: null,
      });
    });
    it('treats a lost ACK as uncertain and does not let a late ACK replace the retry', async () => {
      const db = getDb();
      const { enqueue, keys, rows } = await fixture(db);
      const accepted = await enqueue();
      const ack = Promise.withResolvers();
      const send = vi
        .fn()
        .mockImplementationOnce(() => ack.promise)
        .mockResolvedValueOnce({ outcome: 'SENT' });
      const worker = createEmailWorker({
        db,
        keys,
        send,
        schedule: { ...schedule, timeoutMs: 40 },
      });
      expect(await worker()).toBe('QUEUED');
      expect(await enqueue()).toEqual(accepted);
      expect(await db('notification_attempts').pluck('error_code')).toEqual(['SMTP_TIMEOUT']);
      await rows().update({ next_retry_at: new Date(0) });
      expect(await worker()).toBe('SENT');
      ack.resolve({ outcome: 'SENT' });
      expect(await worker()).toBe('IDLE');
      expect(send).toHaveBeenCalledTimes(2);
      expect(await db('notification_attempts').orderBy('attempt_number').pluck('status')).toEqual([
        'FAILED',
        'SENT',
      ]);
      expect(await rows().pluck('id')).toEqual([accepted.data.notificationId]);
    });
    it('purges old attempts and their parent only once across maintenance workers', async () => {
      const db = getDb();
      const { enqueue, rows } = await fixture(db);
      await enqueue();
      const job = await claimEmail(db, schedule);
      await db('notification_attempts')
        .where({ notification_id: job.row.id })
        .update({
          status: 'FAILED',
          error_code: 'SMTP_ERROR',
          finished_at: db.raw('clock_timestamp()'),
        });
      await rows().update({
        status: 'FAILED',
        next_retry_at: null,
        payload_ciphertext: null,
        payload_key_version: null,
        terminal_at: db.raw("clock_timestamp()-interval '31 days'"),
      });
      const results = await race(db, (tx) => retainBatch(tx, 1));
      expect(results.map((r) => r.messages).sort()).toEqual([0, 1]);
      expect(results.map((r) => r.attempts).sort()).toEqual([0, 1]);
      expect(await rows().pluck('id')).toEqual([]);
      expect(await db('notification_attempts').pluck('id')).toEqual([]);
    });
    it('prevents double redaction across two maintenance workers', async () => {
      const db = getDb();
      const { enqueue, rows } = await fixture(db);
      await enqueue();
      await rows().update({
        status: 'FAILED',
        next_retry_at: null,
        payload_ciphertext: null,
        payload_key_version: null,
        terminal_at: db.raw("clock_timestamp()-interval '8 days'"),
      });
      const results = await race(db, (tx) => retainBatch(tx, 1));
      expect(results.map((r) => r.anonymized).sort()).toEqual([0, 1]);
    });
  },
);
