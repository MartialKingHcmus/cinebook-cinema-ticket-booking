import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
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
async function fetchMailpit(path) {
  const response = await fetch(api + path, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  assert.ok(response.ok, 'Mailpit API unavailable');
  return response;
}

// Mirror TV4's ticket derivation and check-in format without importing Core internals.
function ticketFixtures() {
  const secret = randomBytes(32);
  return [
    { ticketCode: 'TK7M9P2Q8X', seatCode: 'F05' },
    { ticketCode: 'TK2R8J5V3Z', seatCode: 'F06' },
  ].map((ticket) => {
    const digest = createHmac('sha256', secret)
      .update(`ticket:${randomUUID()}:v1`)
      .digest('base64url');
    return { ...ticket, qrToken: `CBK.${digest}` };
  });
}

async function verifyQr(messageId, partId, ticket) {
  const response = await fetchMailpit(
    `/message/${encodeURIComponent(messageId)}/part/${encodeURIComponent(partId)}`,
  );
  const decoder = spawnSync(
    'python',
    [
      '-I',
      '-c',
      `
import cv2, numpy as np, sys
image = cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(), np.uint8), cv2.IMREAD_GRAYSCALE)
text, _, _ = cv2.QRCodeDetector().detectAndDecode(image)
sys.stdout.write(text)
`,
    ],
    { input: Buffer.from(await response.arrayBuffer()), timeout: 10000 },
  );
  assert.ok(decoder.status === 0, 'QR decoder failed. Check Python, OpenCV and NumPy.');
  const decoded = decoder.stdout.toString('utf8');
  assert.ok(/^CBK\.[A-Za-z0-9_-]{32,128}$/.test(decoded), 'Invalid TV4 QR format');
  assert.ok(decoded === ticket.qrToken, 'QR does not match this ticket');
  console.log(ticket.ticketCode, ticket.seatCode, 'MATCH');
}

const decodeQr = process.argv.includes('--decode-qr');
for (const kind of ['verify', 'reset', 'ticket']) {
  const message = structuredClone(M02[kind].request.body);
  if (kind === 'ticket') {
    message.payload.tickets = ticketFixtures();
    message.payload.seats = message.payload.tickets.map((ticket) => ticket.seatCode);
  }
  message.recipientEmail = kind + '-' + randomUUID() + '@example.test';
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
  const { messages } = await (await fetchMailpit('/messages')).json();
  const received = messages.find((m) => m.To.some((to) => to.Address === message.recipientEmail));
  assert.ok(received, 'Preview not found in Mailpit');
  const mail = await (await fetchMailpit('/message/' + received.ID)).json();
  const expected = renderPlainTextEmail({ template, ...message });
  assert.equal(mail.Subject, expected.subject);
  assert.ok(mail.Text.replace(/\r\n/g, '\n').trim() === expected.text, 'Unexpected email body');
  const tickets = message.payload.tickets ?? [];
  if (kind === 'ticket') assert.equal(tickets.length, 2);
  assert.equal(mail.Attachments.length, tickets.length);
  for (const [index, ticket] of tickets.entries()) {
    const file = mail.Attachments[index];
    assert.equal(file.ContentType, 'image/png');
    assert.ok(
      file.Size > 0 &&
        file.FileName === `ticket-${index + 1}-${ticket.ticketCode}-seat-${ticket.seatCode}.png`,
    );
    assert.ok(!(mail.Subject + mail.Text + file.FileName).includes(ticket.qrToken));
    if (decodeQr) await verifyQr(received.ID, file.PartID, ticket);
  }
  if (kind === 'ticket' && decodeQr) console.log(`${tickets.length}/2 MATCH`);
  console.log(message.templateCode, 'OK');
}
