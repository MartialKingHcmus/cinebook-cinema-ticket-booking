import { it, expect, vi } from 'vitest';
import { M02 } from '../../../docs/api-contracts/examples/merge-readiness-examples.json';
import { sendTemplateEmail } from '../src/modules/templates/index.js';
import { loadSeededTemplates } from './seeded-templates.js';

async function setup(kind) {
  const message = structuredClone(M02[kind].request.body);
  const template = (await loadSeededTemplates())[message.templateCode];
  const transport = { sendMail: vi.fn().mockResolvedValue({ accepted: [message.recipientEmail] }) };
  return {
    transport,
    template,
    message,
    from: 'cinebook@example.test',
    webOrigin: 'https://web.example.test',
    clock: () => Date.parse(M02.fixtureClockUtc),
  };
}

it.each(['verify', 'reset'])('checks %s expiry immediately before sending', async (kind) => {
  const input = await setup(kind);
  expect(await sendTemplateEmail(input)).toEqual({ outcome: 'SENT' });
  expect(input.transport.sendMail).toHaveBeenCalledWith(
    expect.objectContaining({
      to: input.message.recipientEmail,
      from: input.from,
      attachments: [],
      disableFileAccess: true,
      disableUrlAccess: true,
    }),
  );
  input.clock = () => Date.parse(input.message.payload.expiresAt);
  expect(await sendTemplateEmail(input)).toEqual({ outcome: 'EXPIRED' });
  expect(input.transport.sendMail).toHaveBeenCalledTimes(1);
});

it.each([
  'https://web.example.test.invalid',
  'https://name@web.example.test',
  'http://web.example.test',
  'https://web.example.test\\bad',
])('blocks unsafe action link %s', async (origin) => {
  const input = await setup('reset');
  input.message.payload.actionUrl = origin + '/reset-password';
  await expect(sendTemplateEmail(input)).rejects.toThrow('Invalid action URL');
  expect(input.transport.sendMail).not.toHaveBeenCalled();
});

it('attaches a single Cinebook PDF for multiple tickets without printing QR tokens', async () => {
  const input = await setup('ticket');
  const { tickets } = input.message.payload;
  tickets.push({ ticketCode: 'TK2', seatCode: 'F06', qrToken: 'CBK.c2Vjb25k' });
  await sendTemplateEmail({
    ...input,
    artworkLoader: async () => ({ posterBuffer: null, backdropBuffer: null }),
  });
  const [mail] = input.transport.sendMail.mock.calls[0];
  expect(mail.attachments).toHaveLength(1);
  expect(mail.attachments[0].filename).toBe(`Cinebook-${input.message.payload.bookingCode}.pdf`);
  expect(mail.attachments[0].contentType).toBe('application/pdf');
  expect(mail.attachments[0].content.subarray(0, 5).toString()).toBe('%PDF-');
  expect(typeof mail.html).toBe('string');
  expect(mail.html).toContain('TK7M9P2Q8X');
  expect(mail.html).toContain('TK2');
  for (const ticket of tickets) {
    expect(mail.subject + mail.text + mail.html + mail.attachments[0].filename).not.toContain(
      ticket.qrToken,
    );
  }
});

it('does not expose SMTP errors or report rejected mail as sent', async () => {
  const input = await setup('reset');
  input.transport.sendMail
    .mockRejectedValueOnce(new Error(input.message.recipientEmail))
    .mockResolvedValueOnce({ accepted: [] });
  for (let attempt = 0; attempt < 2; attempt++)
    expect(await sendTemplateEmail(input)).toEqual({ outcome: 'SMTP_ERROR' });
});

it.each([
  [{ responseCode: 550 }, 'SMTP_PERMANENT'],
  [{ responseCode: 421 }, 'SMTP_ERROR'],
  [{ code: 'ETIMEDOUT' }, 'SMTP_TIMEOUT'],
])('returns only a safe category for SMTP failure %#', async (failure, outcome) => {
  const input = await setup('verify');
  input.transport.sendMail.mockRejectedValue({ ...failure, response: 'private' });
  expect(await sendTemplateEmail(input)).toEqual({ outcome });
});

it('does not start SMTP after the worker times out during ticket preparation', async () => {
  const input = await setup('ticket');
  expect(await sendTemplateEmail({ ...input, signal: AbortSignal.abort() })).toEqual({
    outcome: 'SMTP_TIMEOUT',
  });
  expect(input.transport.sendMail).not.toHaveBeenCalled();
});

it('rejects the entire email before sending if a later QR token is malformed', async () => {
  const input = await setup('ticket');
  input.message.payload.tickets.push({
    ticketCode: 'TK2',
    seatCode: 'F06',
    qrToken: 'not-a-ticket',
  });
  await expect(sendTemplateEmail(input)).rejects.toThrow();
  expect(input.transport.sendMail).not.toHaveBeenCalled();
});

it('rejects template mismatch and invalid envelope addresses before SMTP', async () => {
  const input = await setup('verify');
  const invalid = 'demo@example.test\r\nBcc: other@example.test';
  await expect(sendTemplateEmail({ ...input, from: invalid })).rejects.toThrow();
  await expect(
    sendTemplateEmail({ ...input, message: { ...input.message, recipientEmail: invalid } }),
  ).rejects.toThrow();
  input.message.templateCode = 'PASSWORD_RESET';
  await expect(sendTemplateEmail(input)).rejects.toThrow('Template mismatch');
  expect(input.transport.sendMail).not.toHaveBeenCalled();
});

it.each([
  'https://name:pass@web.example.test',
  'https://@web.example.test',
  'https://web.example.test/account',
  'https://web.example.test/path/..',
  'https://web.example.test/?q=1',
  'https://web.example.test/#',
  'https://web.example.test?',
  'https://web.example.test\\',
  'https://web.example.test\n',
  'ftp://web.example.test',
  'https://web.example.test:99999',
  'invalid',
  undefined,
])('rejects invalid WEB_ORIGIN case %# before SMTP', async (webOrigin) => {
  const input = await setup('verify');
  await expect(sendTemplateEmail({ ...input, webOrigin })).rejects.toThrow('Invalid WEB_ORIGIN');
  expect(input.transport.sendMail).not.toHaveBeenCalled();
});

it('accepts an origin with a port and root slash', async () => {
  const input = await setup('reset');
  input.webOrigin = 'http://localhost:5173/';
  input.message.payload.actionUrl = 'http://localhost:5173/reset-password?token=fixture';
  expect(await sendTemplateEmail(input)).toEqual({ outcome: 'SENT' });
});

it.each([NaN, Infinity, -Infinity, undefined, '0'])(
  'rejects invalid clock case %# before SMTP',
  async (now) => {
    const input = await setup('reset');
    await expect(sendTemplateEmail({ ...input, clock: () => now })).rejects.toThrow(
      'Invalid clock',
    );
    expect(input.transport.sendMail).not.toHaveBeenCalled();
  },
);
