import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { M02 } from '../../../docs/api-contracts/examples/merge-readiness-examples.json';
import { loadNotificationWorkerConfig } from '../src/config/s2s-env.js';
import {
  BREVO_TRANSACTIONAL_EMAIL_URL,
  createBrevoHttpsTransport,
} from '../src/modules/notifications/brevo-https-transport.js';
import { sendTemplateEmail } from '../src/modules/templates/index.js';
import { createLogger } from '../src/shared/logger.js';
import { attachNotificationEmailWorker } from '../src/shared/runtime-assembly.js';
import { loadSeededTemplates } from './seeded-templates.js';

const TEST_API_KEY = 'xkeysib-test-only-synthetic-secret-value-0001';
const TEST_FROM = 'no-reply@cinebook.example.test';
const TEST_ORIGIN = 'https://web.example.test';

function createMemoryLogger() {
  const lines = [];
  const dest = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  const logger = createLogger(dest);
  logger.level = 'info';
  return { logger, lines };
}

function makeJsonResponse(status, bodyObj, headers = {}) {
  return new Response(JSON.stringify(bodyObj), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('Brevo HTTPS transactional email transport', () => {
  it('sends plain-text email with verified sender and returns accepted only on valid messageId', async () => {
    const { logger, lines } = createMemoryLogger();
    const message = structuredClone(M02.verify.request.body);
    const template = (await loadSeededTemplates())[message.templateCode];
    let capturedUrl;
    let capturedInit;
    let capturedBody;

    const fetchImpl = vi.fn(async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      capturedBody = JSON.parse(init.body);
      return makeJsonResponse(201, { messageId: '<20261228.abc123@smtp-relay.mailin.fr>' });
    });

    const transport = createBrevoHttpsTransport({
      apiKey: TEST_API_KEY,
      senderName: 'Cinebook Demo',
      timeoutMs: 5000,
      fetchImpl,
      logger,
    });

    const result = await sendTemplateEmail({
      transport,
      from: TEST_FROM,
      webOrigin: TEST_ORIGIN,
      template,
      message,
      clock: () => Date.parse(M02.fixtureClockUtc),
    });

    expect(result).toEqual({ outcome: 'SENT' });
    expect(capturedUrl).toBe(BREVO_TRANSACTIONAL_EMAIL_URL);
    expect(capturedInit.method).toBe('POST');
    expect(capturedInit.redirect).toBe('error');
    expect(capturedInit.headers['api-key']).toBe(TEST_API_KEY);
    expect(capturedBody.sender).toEqual({ email: TEST_FROM, name: 'Cinebook Demo' });
    expect(capturedBody.to).toEqual([{ email: message.recipientEmail }]);
    expect(capturedBody.attachment).toBeUndefined();

    // Secret / PII / link redaction in structured logs
    const joinedLogs = lines.join('');
    expect(joinedLogs).toContain('brevo_email_accepted');
    expect(joinedLogs).not.toContain(TEST_API_KEY);
    expect(joinedLogs).not.toContain(message.recipientEmail);
    expect(joinedLogs).not.toContain(message.payload.actionUrl);
    expect(joinedLogs).not.toContain('smtp-relay.mailin.fr');
  });

  it('encodes single Cinebook PDF attachment as exact base64 bytes without exposing QR tokens', async () => {
    const { logger, lines } = createMemoryLogger();
    const message = structuredClone(M02.ticket.request.body);
    const template = (await loadSeededTemplates())[message.templateCode];
    let capturedBody;

    const fetchImpl = vi.fn(async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return makeJsonResponse(201, { messageId: '<ticket-msg-1@mailin.fr>' });
    });

    const transport = createBrevoHttpsTransport({
      apiKey: TEST_API_KEY,
      timeoutMs: 5000,
      fetchImpl,
      logger,
    });

    const result = await sendTemplateEmail({
      transport,
      from: TEST_FROM,
      webOrigin: TEST_ORIGIN,
      template,
      message,
      clock: () => Date.parse(M02.fixtureClockUtc),
      artworkLoader: async () => ({ posterBuffer: null, backdropBuffer: null }),
    });

    expect(result).toEqual({ outcome: 'SENT' });
    expect(capturedBody.htmlContent).toContain('<!DOCTYPE html>');
    expect(capturedBody.attachment).toHaveLength(1);
    const att = capturedBody.attachment[0];
    expect(att.name).toBe(`Cinebook-${message.payload.bookingCode}.pdf`);
    const pdfBytes = Buffer.from(att.content, 'base64');
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const qrToken = message.payload.tickets[0].qrToken;
    expect(
      capturedBody.subject + capturedBody.textContent + capturedBody.htmlContent + att.name,
    ).not.toContain(qrToken);
    expect(lines.join('')).not.toContain(qrToken);
    expect(lines.join('')).not.toContain(message.recipientEmail);
  });

  it.each([
    ['missing messageId', 201, {}],
    ['empty messageId', 201, { messageId: '   ' }],
    ['numeric messageId', 201, { messageId: 12345 }],
    ['control char messageId', 201, { messageId: 'abc\ndef' }],
  ])(
    'rejects invalid 2xx acceptance payload (%s) as transient SMTP_ERROR',
    async (_label, status, body) => {
      const { logger, lines } = createMemoryLogger();
      const transport = createBrevoHttpsTransport({
        apiKey: TEST_API_KEY,
        timeoutMs: 5000,
        fetchImpl: async () => makeJsonResponse(status, body),
        logger,
      });
      const message = structuredClone(M02.verify.request.body);
      const template = (await loadSeededTemplates())[message.templateCode];
      const result = await sendTemplateEmail({
        transport,
        from: TEST_FROM,
        webOrigin: TEST_ORIGIN,
        template,
        message,
        clock: () => Date.parse(M02.fixtureClockUtc),
      });
      expect(result).toEqual({ outcome: 'SMTP_ERROR' });
      expect(lines.join('')).toContain('BREVO_INVALID_RESPONSE');
      expect(lines.join('')).not.toContain(message.recipientEmail);
    },
  );

  it('rejects non-JSON 2xx response without declaring accepted', async () => {
    const transport = createBrevoHttpsTransport({
      apiKey: TEST_API_KEY,
      timeoutMs: 5000,
      fetchImpl: async () => new Response('<html>gateway page</html>', { status: 200 }),
    });
    const message = structuredClone(M02.verify.request.body);
    const template = (await loadSeededTemplates())[message.templateCode];
    expect(
      await sendTemplateEmail({
        transport,
        from: TEST_FROM,
        webOrigin: TEST_ORIGIN,
        template,
        message,
        clock: () => Date.parse(M02.fixtureClockUtc),
      }),
    ).toEqual({ outcome: 'SMTP_ERROR' });
  });

  it.each([
    [
      'invalid API key 401',
      401,
      { message: 'Key not found: leaked-secret-echo' },
      'SMTP_PERMANENT',
    ],
    [
      'forbidden sender/ip 403',
      403,
      { message: 'IP blocked for user@example.test' },
      'SMTP_PERMANENT',
    ],
    ['invalid sender 400', 400, { message: 'Sender invalid: no-reply@bad.test' }, 'SMTP_PERMANENT'],
    [
      'unprocessable payload 422',
      422,
      { message: 'Invalid recipient@example.test' },
      'SMTP_PERMANENT',
    ],
    ['rate limited 429', 429, { message: 'Too many requests' }, 'SMTP_ERROR'],
    ['server error 500', 500, { message: 'Internal error with user@example.test' }, 'SMTP_ERROR'],
    ['bad gateway 502', 502, { message: 'Upstream failure' }, 'SMTP_ERROR'],
    ['service unavailable 503', 503, { message: 'Maintenance' }, 'SMTP_ERROR'],
  ])(
    'classifies HTTP %s safely without leaking provider body',
    async (_label, status, body, expected) => {
      const { logger, lines } = createMemoryLogger();
      const transport = createBrevoHttpsTransport({
        apiKey: TEST_API_KEY,
        timeoutMs: 5000,
        fetchImpl: async () =>
          makeJsonResponse(status, body, status === 429 ? { 'retry-after': '12' } : {}),
        logger,
      });
      const message = structuredClone(M02.reset.request.body);
      const template = (await loadSeededTemplates())[message.templateCode];

      const result = await sendTemplateEmail({
        transport,
        from: TEST_FROM,
        webOrigin: TEST_ORIGIN,
        template,
        message,
        clock: () => Date.parse(M02.fixtureClockUtc),
      });

      expect(result).toEqual({ outcome: expected });
      const logs = lines.join('');
      expect(logs).toContain(`"httpStatus":${status}`);
      if (status === 429) {
        expect(logs).toContain('"retryAfterMs":12000');
      }
      expect(logs).not.toContain('leaked-secret-echo');
      expect(logs).not.toContain('bad.test');
      expect(logs).not.toContain(message.recipientEmail);
      expect(logs).not.toContain(message.payload.actionUrl);
      expect(logs).not.toContain(TEST_API_KEY);
    },
  );

  it('aborts in-flight HTTP request when worker signal cancels or request times out', async () => {
    const controller = new AbortController();
    let abortedSeen = false;
    const fetchImpl = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            abortedSeen = true;
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    );

    const transport = createBrevoHttpsTransport({
      apiKey: TEST_API_KEY,
      timeoutMs: 5000,
      fetchImpl,
    });
    const message = structuredClone(M02.verify.request.body);
    const template = (await loadSeededTemplates())[message.templateCode];

    const pending = sendTemplateEmail({
      transport,
      from: TEST_FROM,
      webOrigin: TEST_ORIGIN,
      template,
      message,
      clock: () => Date.parse(M02.fixtureClockUtc),
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 15));
    controller.abort();

    expect(await pending).toEqual({ outcome: 'SMTP_TIMEOUT' });
    expect(abortedSeen).toBe(true);
  });

  it('maps network failure to sanitized SMTP_ERROR without leaking secrets', async () => {
    const { logger, lines } = createMemoryLogger();
    const transport = createBrevoHttpsTransport({
      apiKey: TEST_API_KEY,
      timeoutMs: 5000,
      fetchImpl: async () => {
        throw new TypeError(`fetch failed using ${TEST_API_KEY}`);
      },
      logger,
    });
    const message = structuredClone(M02.verify.request.body);
    const template = (await loadSeededTemplates())[message.templateCode];

    expect(
      await sendTemplateEmail({
        transport,
        from: TEST_FROM,
        webOrigin: TEST_ORIGIN,
        template,
        message,
        clock: () => Date.parse(M02.fixtureClockUtc),
      }),
    ).toEqual({ outcome: 'SMTP_ERROR' });
    expect(lines.join('')).toContain('BREVO_NETWORK_ERROR');
    expect(lines.join('')).not.toContain(TEST_API_KEY);
  });

  it('rejects non-Buffer attachments (never reads file paths or URLs)', async () => {
    const transport = createBrevoHttpsTransport({
      apiKey: TEST_API_KEY,
      timeoutMs: 5000,
      fetchImpl: async () => makeJsonResponse(201, { messageId: '<x@y>' }),
    });
    await expect(
      transport.sendMail({
        from: TEST_FROM,
        to: 'user@example.test',
        subject: 'Hello',
        text: 'World',
        attachments: [{ filename: 'secret.txt', path: '/etc/passwd' }],
      }),
    ).rejects.toMatchObject({ code: 'BREVO_INVALID_ATTACHMENT', responseCode: 550 });
  });

  it('supports EMAIL_TRANSPORT=brevo-https config and preserves SMTP default fallback', async () => {
    // Default (unset) stays SMTP; empty Compose SMTP_USER/SMTP_PASS pass as unauthenticated
    const smtpDefault = loadNotificationWorkerConfig({
      SMTP_HOST: 'mailpit',
      SMTP_PORT: '1025',
      SMTP_USER: '',
      SMTP_PASS: '   ',
      MAIL_FROM: TEST_FROM,
    });
    expect(smtpDefault.transport).toBe('smtp');
    expect(smtpDefault.smtp.host).toBe('mailpit');
    expect(smtpDefault.smtp.auth).toBeUndefined();

    // Authenticated SMTP requires both credentials
    const smtpAuth = loadNotificationWorkerConfig({
      SMTP_HOST: 'smtp.example.test',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
      SMTP_USER: 'mailer',
      SMTP_PASS: 'synth-pass',
      MAIL_FROM: TEST_FROM,
    });
    expect(smtpAuth.smtp.auth).toEqual({ user: 'mailer', pass: 'synth-pass' });

    for (const partial of [
      { SMTP_USER: 'mailer', SMTP_PASS: '' },
      { SMTP_USER: '', SMTP_PASS: 'synth-pass' },
      { SMTP_USER: 'mailer' },
      { SMTP_PASS: 'synth-pass' },
    ]) {
      expect(() =>
        loadNotificationWorkerConfig({
          SMTP_HOST: 'smtp.example.test',
          SMTP_PORT: '587',
          MAIL_FROM: TEST_FROM,
          ...partial,
        }),
      ).toThrow(/SMTP_USER and SMTP_PASS must both be set/);
    }

    // Invalid Brevo key fails closed
    expect(() =>
      loadNotificationWorkerConfig({
        EMAIL_TRANSPORT: 'brevo-https',
        BREVO_API_KEY: 'short',
        MAIL_FROM: TEST_FROM,
      }),
    ).toThrow(/BREVO_API_KEY/);

    expect(() =>
      loadNotificationWorkerConfig({
        EMAIL_TRANSPORT: 'brevo-https',
        BREVO_API_KEY: ` ${TEST_API_KEY}`,
        MAIL_FROM: TEST_FROM,
      }),
    ).toThrow(/BREVO_API_KEY/);

    // Valid Brevo config does not require SMTP_*
    const brevoCfg = loadNotificationWorkerConfig({
      EMAIL_TRANSPORT: 'brevo-https',
      BREVO_API_KEY: TEST_API_KEY,
      BREVO_SENDER_NAME: 'Cinebook',
      MAIL_FROM: TEST_FROM,
      NOTIFICATION_WORKER_TIMEOUT_MS: '10000',
      NOTIFICATION_WORKER_LEASE_MS: '45000',
    });
    expect(brevoCfg.transport).toBe('brevo-https');
    expect(brevoCfg.smtp).toBeUndefined();
    expect(brevoCfg.brevo).toEqual({ apiKey: TEST_API_KEY, senderName: 'Cinebook' });

    // Runtime assembly selects Brevo factory when transport === 'brevo-https'
    const smtpFactory = vi.fn();
    const brevoFactory = vi.fn(() => ({
      sendMail: async () => ({ accepted: [] }),
      close: vi.fn(),
    }));
    await attachNotificationEmailWorker({
      database: Object.assign(() => ({}), { raw: async () => ({ rows: [] }) }),
      settings: { webOrigin: TEST_ORIGIN },
      lifecycle: { isShuttingDown: () => false, registerCleanupHook: () => {} },
      workerConfig: {
        ...brevoCfg,
        keys: { payload: { keys: new Map([[1, randomBytes(32)]]) } },
      },
      createTransportFn: smtpFactory,
      createBrevoTransportFn: brevoFactory,
      createWorkerFn: async () => async () => 'IDLE',
    });
    expect(brevoFactory).toHaveBeenCalledTimes(1);
    expect(smtpFactory).not.toHaveBeenCalled();
  });
});
