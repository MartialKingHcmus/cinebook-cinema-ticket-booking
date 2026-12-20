import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { createRequire } from 'node:module';
import { loadSeededTemplates } from '../tests/seeded-templates.js';
import { sendTemplateEmail } from '../src/modules/templates/mail.js';

const { M02 } = createRequire(import.meta.url)(
  '../../../docs/api-contracts/examples/merge-readiness-examples.json',
);
const templates = await loadSeededTemplates();
const port = Number(process.env.MAILPIT_SMTP_PORT ?? 1025);
const api = 'http://127.0.0.1:' + Number(process.env.MAILPIT_HTTP_PORT ?? 8025) + '/api/v1';
const transport = nodemailer.createTransport({
  host: '127.0.0.1',
  port,
  secure: false,
  ignoreTLS: true,
  connectionTimeout: 5000,
  socketTimeout: 5000,
});
for (const kind of ['verify', 'reset', 'ticket']) {
  const message = structuredClone(M02[kind].request.body);
  message.recipientEmail = kind + '-' + crypto.randomUUID() + '@example.test';
  const template = templates[message.templateCode];
  const result = await sendTemplateEmail({
    transport,
    from: 'cinebook@example.test',
    webOrigin: 'https://web.example.test',
    template,
    message,
    clock: () => Date.parse(M02.fixtureClockUtc),
  });
  assert.equal(result.outcome, 'SENT');
  const { messages } = await (
    await fetch(api + '/messages', { signal: AbortSignal.timeout(5000) })
  ).json();
  const received = messages.find((m) => m.To.some((to) => to.Address === message.recipientEmail));
  assert.ok(received);
  assert.equal(received.Subject, template.subject_template);
  assert.equal(received.Attachments, message.payload.tickets?.length ?? 0);
  console.log(message.templateCode, 'OK');
}
