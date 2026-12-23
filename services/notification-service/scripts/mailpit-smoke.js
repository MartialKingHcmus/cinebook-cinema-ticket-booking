import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { createRequire } from 'node:module';
import { loadSeededTemplates } from '../tests/seeded-templates.js';
import { sendTemplateEmail, renderPlainTextEmail } from '../src/modules/templates/index.js';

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
async function getMailpit(path) {
  const response = await fetch(api + path, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  assert.ok(response.ok, 'Mailpit API unavailable');
  return response.json();
}

for (const kind of ['verify', 'reset', 'ticket']) {
  const message = structuredClone(M02[kind].request.body);
  if (kind === 'ticket') {
    message.payload.tickets.push({ ticketCode: 'TK2', seatCode: 'F06', qrToken: 'CBK.c2Vjb25k' });
    message.payload.seats.push('F06');
  }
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
  const { messages } = await getMailpit('/messages');
  const received = messages.find((m) => m.To.some((to) => to.Address === message.recipientEmail));
  assert.ok(received, 'Preview not found in Mailpit');
  const mail = await getMailpit('/message/' + received.ID);
  const expected = renderPlainTextEmail({ template, ...message });
  assert.equal(mail.Subject, expected.subject);
  assert.ok(mail.Text.replace(/\r\n/g, '\n').trim() === expected.text, 'Unexpected email body');
  const tickets = message.payload.tickets ?? [];
  assert.equal(mail.Attachments.length, tickets.length);
  for (const [index, ticket] of tickets.entries()) {
    const file = mail.Attachments[index];
    assert.equal(file.ContentType, 'image/png');
    assert.ok(
      file.Size > 0 &&
        file.FileName.includes(ticket.ticketCode) &&
        file.FileName.includes(ticket.seatCode),
    );
    assert.ok(!(mail.Subject + mail.Text + file.FileName).includes(ticket.qrToken));
  }
  console.log(message.templateCode, 'OK');
}
