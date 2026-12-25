import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { it, expect, vi } from 'vitest';
import { sendTemplateEmail } from '../src/modules/templates/mail.js';
import { loadConfig } from '../src/config/env.js';
import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
import { enqueueEmail, notificationStatus } from '../src/modules/notifications/queue.service.js';
import { createEmailWorker } from '../src/modules/notifications/worker.service.js';
import { retainBatch } from './retention-reference.js';
import { claimEmail, finishEmail } from '../src/modules/notifications/worker.repository.js';
const { M02 } = createRequire(import.meta.url)(
  '../../../docs/api-contracts/examples/merge-readiness-examples.json',
);
const schedule = { leaseMs: 2000, timeoutMs: 1000, maxAgeMs: 86400000, backoffMs: [1000] };
const ring = () => ({ current: 1, keys: new Map([[1, randomBytes(32)]]) });
export async function fixture(db, kind = 'verify') {
  await seed(db);
  const keys = { payload: ring(), fingerprint: ring() };
  const { body, headers } = structuredClone(M02[kind].request);
  if (kind !== 'ticket') body.payload.expiresAt = new Date(Date.now() + 600000).toISOString();
  const input = { message: body, key: headers['Idempotency-Key'], requestId: randomUUID() };
  const enqueue = () => enqueueEmail({ db, keys, webOrigin: 'https://web.example.test' }, input);
  const run = (send) => createEmailWorker({ db, keys, send, schedule })();
  const rows = () => db('notification_messages');
  return { keys, enqueue, input, run, rows };
}

export function queueCases(getDb) {
  it('preserves queued mail for a worker with the rotated key', async () => {
    const { keys, enqueue, run, rows } = await fixture(getDb());
    await enqueue();
    keys.payload.keys.clear();
    await expect(run(async () => ({ outcome: 'SENT' }))).rejects.toThrow('payload key version');
    expect(await rows().first()).toMatchObject({ status: 'QUEUED', attempt_count: 0 });
  });
  it.each([
    ['verify', 'https://web.example.test'],
    ['reset', 'https://web.example.test/'],
  ])(
    'accepts %s links with WEB_ORIGIN %s throughout enqueue and delivery',
    async (kind, configured) => {
      const db = getDb();
      const { keys, input, run } = await fixture(db, kind);
      const { webOrigin } = loadConfig({
        WEB_ORIGIN: configured,
        NOTIFICATION_DATABASE_URL: 'postgresql://localhost/cinebook_notification_test',
      });
      const ack = await enqueueEmail({ db, keys, webOrigin }, input);
      expect(ack.status).toBe(202);
      expect(webOrigin).toBe('https://web.example.test');
      expect(await enqueueEmail({ db, keys, webOrigin: configured }, input)).toEqual(ack);
      const transport = {
        sendMail: vi.fn().mockResolvedValue({ accepted: [input.message.recipientEmail] }),
      };
      expect(
        await run((options) =>
          sendTemplateEmail({
            ...options,
            webOrigin: configured,
            transport,
            from: 'sender@example.test',
          }),
        ),
      ).toBe('SENT');
      expect(transport.sendMail).toHaveBeenCalledTimes(1);
    },
  );
  it('checks raw origin configuration and rejects cross-origin links before storage', async () => {
    const db = getDb();
    const { keys, input, rows } = await fixture(db);
    for (const webOrigin of [
      'https://web.example.test/path/..',
      'https://web.example.test/path',
      'https://web.example.test//',
      'https://web.example.test/?q=1',
      'https://user@web.example.test',
    ]) {
      expect(() =>
        loadConfig({
          WEB_ORIGIN: webOrigin,
          NOTIFICATION_DATABASE_URL: 'postgresql://localhost/cinebook_notification_test',
        }),
      ).toThrow();
      expect((await enqueueEmail({ db, keys, webOrigin }, input)).status).toBe(422);
    }
    for (const webOrigin of [
      'https://web.example.test:8443/',
      'http://web.example.test/',
      'https://web.example.test.invalid/',
    ]) {
      expect((await enqueueEmail({ db, keys, webOrigin }, input)).status).toBe(422);
    }
    expect(await rows()).toHaveLength(0);
    expect(
      (await enqueueEmail({ db, keys, webOrigin: 'https://web.example.test/' }, input)).status,
    ).toBe(202);
  });

  it('keeps confirmation and explicit resend keys separate and replays each ACK', async () => {
    const { enqueue, input, rows } = await fixture(getDb(), 'ticket');
    const initial = input.key;
    const bookingId = initial.split(':')[2];
    expect(initial).toBe('notify:booking-confirmed:' + bookingId);
    const ack = await enqueue();
    expect(ack.status).toBe(202);
    expect(await enqueue()).toEqual(ack);
    input.key = 'notify:booking-resend:' + bookingId + ':1';
    const resend = await enqueue();
    expect(resend.status).toBe(202);
    expect(resend.data.notificationId).not.toBe(ack.data.notificationId);
    expect(await enqueue()).toEqual(resend);
    input.key = 'notify:booking-resend:' + bookingId + ':0';
    expect((await enqueue()).status).toBe(400);
    expect(await rows()).toHaveLength(2);
  });
  it.each(['verify', 'reset', 'ticket'])(
    'seals %s and erases its payload upon success',
    async (kind) => {
      const db = getDb();
      const { enqueue, input, rows, run } = await fixture(db, kind);
      const ack = await enqueue();
      expect(ack.status).toBe(202);
      const row = await rows().first();
      expect(
        row.payload_ciphertext.includes(Buffer.from(JSON.stringify(input.message.payload))),
      ).toBe(false);
      const sender = vi.fn(async () => ({ outcome: 'SENT' }));
      expect(await run(sender)).toBe('SENT');
      expect(
        JSON.stringify(sender.mock.calls[0][0].message.payload) ===
          JSON.stringify(input.message.payload),
      ).toBe(true);
      expect(await rows().first()).toMatchObject({
        payload_ciphertext: null,
        payload_key_version: null,
        status: 'SENT',
        next_retry_at: null,
      });
      expect((await notificationStatus(db, row.id)).data).toEqual({
        notificationId: row.id,
        status: 'SENT',
        attemptCount: 1,
        sentAt: expect.any(String),
      });
      expect(await enqueue()).toEqual(ack);
    },
  );
  it.each(['verify', 'reset', 'ticket'])(
    'validates %s payload before accessing replay storage',
    async (kind) => {
      const { enqueue, input, keys } = await fixture(getDb(), kind);
      expect((await enqueue()).status).toBe(202);
      if (kind === 'ticket') input.message.payload.tickets[0].qrToken = 'invalid';
      else input.message.payload.expiresAt = 'invalid';
      const db = { transaction: vi.fn() };
      const invalid = { status: 422, code: 'VALIDATION_ERROR' };
      expect(
        await enqueueEmail({ db, keys, webOrigin: 'https://web.example.test' }, input),
      ).toEqual(invalid);
      expect(db.transaction).not.toHaveBeenCalled();
      expect(await enqueue()).toEqual(invalid);
      input.message.payload = {};
      expect(await enqueue()).toEqual(invalid);
    },
  );
  it('replays the historical ACK after expiry and template deactivation', async () => {
    const db = getDb();
    const { enqueue, input } = await fixture(db);
    input.message.payload.expiresAt = new Date(Date.now() + 1000).toISOString();
    const ack = await enqueue();
    expect(ack.status).toBe(202);
    await db.raw(
      'select pg_sleep(greatest(0, extract(epoch from ?::timestamptz - clock_timestamp())))',
      [input.message.payload.expiresAt],
    );
    expect(await enqueue()).toEqual(ack);
    await db('notification_templates')
      .where({ code: input.message.templateCode })
      .update({ active: false });
    expect(await enqueue()).toEqual(ack);
    input.key = 'notify:verify-email:' + randomUUID();
    expect((await enqueue()).code).toBe('TEMPLATE_UNAVAILABLE');
  });
  it('keeps the historical fingerprint on key rotation and fails closed without it', async () => {
    const { enqueue, input, keys } = await fixture(getDb());
    const first = await enqueue();
    keys.fingerprint.current = 2;
    keys.fingerprint.keys.set(2, randomBytes(32));
    expect(await enqueue()).toEqual(first);
    input.message.recipientName = 'Changed';
    expect((await enqueue()).status).toBe(409);
    keys.fingerprint.keys.delete(1);
    expect((await enqueue()).status).toBe(503);
  });
  it('rejects expired requests, invalid keys and unsafe links before storage', async () => {
    const { enqueue, input, rows } = await fixture(getDb());
    input.message.payload.expiresAt = new Date(0).toISOString();
    expect((await enqueue()).status).toBe(422);
    input.message.payload.expiresAt = new Date(Date.now() + 60000).toISOString();
    input.message.payload.actionUrl = 'https://other.example.test/reset';
    expect((await enqueue()).status).toBe(422);
    input.key = 'bad';
    expect((await enqueue()).status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });
  it('does not send expired jobs and records no SMTP attempt', async () => {
    const { enqueue, run, rows } = await fixture(getDb());
    await enqueue();
    await rows().update({ expires_at: new Date(0) });
    const send = vi.fn();
    expect(await run(send)).toBe('FAILED');
    expect(send).not.toHaveBeenCalled();
    expect(await rows().first()).toMatchObject({ attempt_count: 0, payload_ciphertext: null });
  });
  it.each([
    [550, 'FAILED', 'SMTP_PERMANENT'],
    [451, 'QUEUED', 'SMTP_ERROR'],
  ])(
    'classifies SMTP %i and clears only terminal payloads',
    async (responseCode, status, errorCode) => {
      const db = getDb();
      const { enqueue, run, rows } = await fixture(db);
      await enqueue();
      const transport = {
        sendMail: vi.fn().mockRejectedValue(Object.assign(new Error('private'), { responseCode })),
      };
      expect(
        await run((options) =>
          sendTemplateEmail({
            ...options,
            transport,
            from: 'sender@example.test',
            webOrigin: 'https://web.example.test',
          }),
        ),
      ).toBe(status);
      expect(transport.sendMail).toHaveBeenCalledTimes(1);
      const row = await rows().first();
      expect(row.status).toBe(status);
      expect(row.payload_ciphertext === null).toBe(status === 'FAILED');
      expect(row.payload_key_version === null).toBe(status === 'FAILED');
      expect(row.next_retry_at === null).toBe(status === 'FAILED');
      expect(await db('notification_attempts').pluck('error_code')).toEqual([errorCode]);
    },
  );
  it.each(['verify', 'ticket'])(
    'checks the %s deadline again immediately before transport',
    async (kind) => {
      const db = getDb();
      const { keys, enqueue, rows, input } = await fixture(db, kind);
      if (kind === 'verify')
        input.message.payload.expiresAt = new Date(Date.now() + 5000).toISOString();
      await enqueue();
      const transport = { sendMail: vi.fn() };
      const clock = vi
        .fn()
        .mockReturnValueOnce(Date.now())
        .mockReturnValue(Date.now() + 6000);
      const worker = createEmailWorker({
        db,
        keys,
        clock,
        schedule: { ...schedule, leaseMs: 20000, maxAgeMs: kind === 'ticket' ? 5000 : 86400000 },
        send: (options) =>
          sendTemplateEmail({
            ...options,
            transport,
            from: 'sender@example.test',
            webOrigin: 'https://web.example.test',
          }),
      });
      expect(await worker()).toBe('FAILED');
      expect(clock).toHaveBeenCalledTimes(2);
      expect(transport.sendMail).not.toHaveBeenCalled();
      expect(await rows().first()).toMatchObject({
        status: 'FAILED',
        next_retry_at: null,
        payload_ciphertext: null,
        payload_key_version: null,
      });
      expect(await db('notification_attempts').pluck('error_code')).toEqual(['EXPIRED']);
    },
  );
  it('does not hand an expired claim to a sender', async () => {
    const db = getDb();
    const { keys, enqueue } = await fixture(db);
    await enqueue();
    const send = vi.fn();
    expect(
      await createEmailWorker({ db, keys, schedule, send, clock: () => Date.now() + 86400001 })(),
    ).toBe('FAILED');
    expect(send).not.toHaveBeenCalled();
  });
  it('retries within budget without retaining raw errors', async () => {
    const db = getDb();
    const { enqueue, run, rows } = await fixture(db);
    await enqueue();
    const send = async () => {
      throw new Error('private details');
    };
    expect(await run(send)).toBe('QUEUED');
    await rows().update({ next_retry_at: new Date(0) });
    expect(await run(send)).toBe('FAILED');
    expect(await db('notification_attempts').pluck('error_code')).toEqual([
      'SMTP_ERROR',
      'SMTP_ERROR',
    ]);
    expect((await rows().first()).payload_ciphertext).toBeNull();
  });
  it('rejects corrupted ciphertext before handing it to SMTP', async () => {
    const { enqueue, run, rows } = await fixture(getDb());
    await enqueue();
    await rows().update({ payload_ciphertext: randomBytes(50) });
    const send = vi.fn();
    expect(await run(send)).toBe('QUEUED');
    expect(send).not.toHaveBeenCalled();
  });
  it('prevents an old attempt overwriting a newer success', async () => {
    const db = getDb();
    const { enqueue, run, rows } = await fixture(db);
    await enqueue();
    const old = await claimEmail(db, schedule);
    await rows().update({ next_retry_at: new Date(0) });
    expect(await run(async () => ({ outcome: 'SENT' }))).toBe('SENT');
    expect(await finishEmail(db, old, 'SMTP_ERROR', schedule)).toBe('SUPERSEDED');
  });
  it('redacts at seven days, replays without PII and clears children before parents at thirty', async () => {
    const db = getDb();
    const { enqueue, rows } = await fixture(db);
    const ack = await enqueue();
    const queued = await rows().first();
    const terminal = {
      ...queued,
      payload_ciphertext: null,
      payload_key_version: null,
      status: 'FAILED',
      next_retry_at: null,
    };
    await rows().update({
      payload_ciphertext: null,
      payload_key_version: null,
      status: 'FAILED',
      next_retry_at: null,
      terminal_at: db.raw("clock_timestamp()-interval '168 hours'"),
    });
    const id = randomUUID();
    await rows().insert({
      ...terminal,
      id,
      idempotency_key: randomUUID(),
      terminal_at: db.raw("clock_timestamp()-interval '720 hours'"),
    });
    await db('notification_attempts').insert({
      id: randomUUID(),
      notification_id: id,
      attempt_number: 1,
      status: 'FAILED',
      error_code: 'SMTP_ERROR',
      finished_at: new Date(),
    });
    expect(await retainBatch(db, 10)).toEqual({ anonymized: 1, attempts: 1, messages: 1 });
    expect((await rows().first()).recipient_name).toBe('Redacted');
    expect(await enqueue()).toEqual(ack);
    expect((await notificationStatus(db, id)).status).toBe(404);
    expect(await retainBatch(db, 10)).toEqual({ anonymized: 0, attempts: 0, messages: 0 });
  });
}
