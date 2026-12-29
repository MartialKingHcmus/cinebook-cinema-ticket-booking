import refundSamples from '../../../docs/api-contracts/examples/refund-emails.json';
import { createTransport } from 'nodemailer';
import { z } from 'zod';
import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
import { enqueueEmail, notificationStatus } from '../src/modules/notifications/queue.service.js';
import { createSmtpWorker } from '../src/modules/notifications/smtp-runtime.js';

const { M02 } = createRequire(import.meta.url)(
  '../../../docs/api-contracts/examples/merge-readiness-examples.json',
);
const ring = () => ({ current: 1, keys: new Map([[1, randomBytes(32)]]) });
const port = z.coerce.number().int().positive().max(65535);
export function mailpitCases(getDb) {
  it('sends five queued templates through isolated Mailpit and replays each ACK', async () => {
    const db = getDb();
    await seed(db);
    const keys = { payload: ring(), fingerprint: ring() };
    const webOrigin = 'https://web.example.test';
    const transport = createTransport({
      host: '127.0.0.1',
      port: port.parse(process.env.MAILPIT_SMTP_PORT),
      secure: false,
      ignoreTLS: true,
      connectionTimeout: 3000,
      socketTimeout: 3000,
    });
    try {
      const run = await createSmtpWorker({
        db,
        keys,
        transport,
        webOrigin,
        from: 'cinebook@example.test',
        schedule: { timeoutMs: 5000, leaseMs: 10000, maxAgeMs: 86400000, backoffMs: [1000] },
      });
      for (const kind of ['verify', 'reset', 'ticket', 'cancel', 'late']) {
        const { body, headers } = structuredClone((M02[kind] ?? refundSamples[kind]).request);
        body.recipientEmail = randomUUID() + '@example.test';
        if (kind === 'verify' || kind === 'reset')
          body.payload.expiresAt = new Date(Date.now() + 600000).toISOString();
        else if (kind === 'ticket')
          body.payload.tickets[0].qrToken =
            'CBK.' +
            createHmac('sha256', randomBytes(32))
              .update('ticket:' + randomUUID() + ':v1')
              .digest('base64url');
        const input = { message: body, key: headers['Idempotency-Key'], requestId: randomUUID() };
        const enqueue = () => enqueueEmail({ db, keys, webOrigin }, input);
        const result = await enqueue();
        expect(result.status).toBe(202);
        expect(await run()).toBe('SENT');
        expect(await enqueue()).toEqual(result);
        expect(await run()).toBe('IDLE');
        expect((await notificationStatus(db, result.data.notificationId)).data.status).toBe('SENT');
        const response = await fetch(
          'http://127.0.0.1:' + port.parse(process.env.MAILPIT_HTTP_PORT) + '/api/v1/messages',
          { redirect: 'error', signal: AbortSignal.timeout(3000) },
        );
        const { messages } = await response.json();
        const count = messages.filter((m) =>
          m.To.some((t) => t.Address === body.recipientEmail),
        ).length;
        expect(count).toBe(1);
        if (refundSamples[kind]) {
          const entry = messages.find((m) => m.To.some((t) => t.Address === body.recipientEmail));
          const mail = await (
            await fetch(
              'http://127.0.0.1:' +
                port.parse(process.env.MAILPIT_HTTP_PORT) +
                '/api/v1/message/' +
                entry.ID,
              { redirect: 'error', signal: AbortSignal.timeout(3000) },
            )
          ).json();
          expect(mail.Text).toContain('115.000 VND');
          expect(mail.Text).toContain('16:30 29/12/2026 (GMT+7)');
          expect(mail.Text).toContain(kind === 'cancel' ? 'đã hết hiệu lực' : 'chưa phát hành vé');
          expect(mail.Attachments ?? []).toHaveLength(0);
        }
      }
    } finally {
      transport.close();
    }
  }, 25000);
}
