export const BREVO_TRANSACTIONAL_EMAIL_URL = 'https://api.brevo.com/v3/smtp/email';

const MAX_RESPONSE_BYTES = 16 * 1024;
const MIN_API_KEY_LENGTH = 16;
const MAX_MESSAGE_ID_LENGTH = 256;
const PERMANENT_HTTP_STATUSES = new Set([400, 401, 403, 404, 405, 422]);

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function createTransportError({ code, responseCode, httpStatus }) {
  const err = new Error(code);
  err.name = 'BrevoTransportError';
  err.code = code;
  if (Number.isInteger(responseCode)) {
    err.responseCode = responseCode;
  }
  if (Number.isInteger(httpStatus)) {
    err.httpStatus = httpStatus;
  }
  return err;
}

function buildCombinedSignal(timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const controller = new AbortController();
  const abortFrom = (src) => controller.abort(src.reason);
  if (timeoutSignal.aborted) abortFrom(timeoutSignal);
  else if (externalSignal.aborted) abortFrom(externalSignal);
  else {
    timeoutSignal.addEventListener('abort', () => abortFrom(timeoutSignal), { once: true });
    externalSignal.addEventListener('abort', () => abortFrom(externalSignal), { once: true });
  }
  return controller.signal;
}

async function readBoundedText(response) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    if (typeof response?.text === 'function') {
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
        return null;
      }
      return text;
    }
    return '';
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      total += buf.length;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    reader.releaseLock?.();
  }
}

function extractValidMessageId(rawText) {
  if (typeof rawText !== 'string' || rawText.trim() === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  const messageId = parsed?.messageId;
  if (typeof messageId !== 'string') return null;
  const trimmed = messageId.trim();
  if (trimmed === '' || trimmed.length > MAX_MESSAGE_ID_LENGTH || hasControlChars(trimmed)) {
    return null;
  }
  return trimmed;
}

function parseRetryAfterMs(response) {
  const raw = response?.headers?.get?.('retry-after');
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 86_400) {
      return seconds * 1000;
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? Math.min(delta, 86_400_000) : 0;
  }
  return undefined;
}

function mapAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return undefined;
  }
  return attachments.map((att) => {
    if (!att || typeof att.filename !== 'string' || att.filename.trim() === '') {
      throw createTransportError({ code: 'BREVO_INVALID_ATTACHMENT', responseCode: 550 });
    }
    if (!Buffer.isBuffer(att.content)) {
      // Never read arbitrary file paths or remote URLs.
      throw createTransportError({ code: 'BREVO_INVALID_ATTACHMENT', responseCode: 550 });
    }
    return {
      name: att.filename,
      content: att.content.toString('base64'),
    };
  });
}

function safeLog(logger, level, fields, msg) {
  if (logger && typeof logger[level] === 'function') {
    logger[level](fields, msg);
  }
}

/**
 * Brevo transactional HTTPS API adapter implementing the sendMail/close contract used by mail.js.
 *
 * Delivery semantics: AT-LEAST-ONCE (not exactly-once). Brevo /v3/smtp/email does not provide a
 * strict deduplication guarantee across retries if the provider accepts a POST and the HTTP
 * response is dropped or truncated before messageId is received.
 *
 * Security: never logs API keys, recipient addresses, subjects, bodies, QR tokens, action URLs,
 * or raw provider responses. Always enforces HTTPS, redirect: 'error', and bounded response reads.
 */
export function createBrevoHttpsTransport({
  apiKey,
  senderName,
  timeoutMs = 5000,
  fetchImpl = globalThis.fetch,
  logger,
} = {}) {
  if (
    typeof apiKey !== 'string' ||
    apiKey.trim().length < MIN_API_KEY_LENGTH ||
    apiKey.trim() !== apiKey ||
    hasControlChars(apiKey)
  ) {
    throw new Error(
      `Brevo HTTPS transport config invalid: BREVO_API_KEY must be at least ${MIN_API_KEY_LENGTH} characters without outer whitespace or control characters`,
    );
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 60_000) {
    throw new Error('Brevo HTTPS transport config invalid: timeoutMs must be 500..60000');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('Brevo HTTPS transport requires a fetch implementation');
  }
  const cleanSenderName =
    typeof senderName === 'string' && senderName.trim() !== '' && !hasControlChars(senderName)
      ? senderName.trim().slice(0, 100)
      : undefined;

  return Object.freeze({
    async sendMail(mailOptions) {
      const from = typeof mailOptions?.from === 'string' ? mailOptions.from.trim() : '';
      const to = typeof mailOptions?.to === 'string' ? mailOptions.to.trim() : '';
      const subject = typeof mailOptions?.subject === 'string' ? mailOptions.subject : '';
      const textContent = typeof mailOptions?.text === 'string' ? mailOptions.text : '';
      const htmlContent =
        typeof mailOptions?.html === 'string' && mailOptions.html.trim().length > 0
          ? mailOptions.html
          : null;
      if (!from || !to || !subject || !textContent) {
        throw createTransportError({ code: 'BREVO_INVALID_MESSAGE', responseCode: 550 });
      }
      if (mailOptions?.signal?.aborted) {
        throw createTransportError({ code: 'ETIMEDOUT' });
      }

      const mappedAttachments = mapAttachments(mailOptions.attachments);
      const body = {
        sender: cleanSenderName ? { email: from, name: cleanSenderName } : { email: from },
        to: [{ email: to }],
        subject,
        textContent,
        ...(htmlContent ? { htmlContent } : {}),
        ...(mappedAttachments ? { attachment: mappedAttachments } : {}),
      };

      const signal = buildCombinedSignal(timeoutMs, mailOptions.signal);
      let response;
      try {
        response = await fetchImpl(BREVO_TRANSACTIONAL_EMAIL_URL, {
          method: 'POST',
          redirect: 'error',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        const isTimeout =
          error?.name === 'AbortError' ||
          error?.name === 'TimeoutError' ||
          error?.code === 'ETIMEDOUT' ||
          signal.aborted;
        const failureCode = isTimeout ? 'ETIMEDOUT' : 'BREVO_NETWORK_ERROR';
        safeLog(
          logger,
          'warn',
          {
            event: 'brevo_email_failed',
            transport: 'brevo-https',
            failureCategory: isTimeout ? 'SMTP_TIMEOUT' : 'SMTP_ERROR',
            code: failureCode,
          },
          'Brevo email transport request failed',
        );
        throw createTransportError({ code: failureCode });
      }

      const httpStatus = response?.status;
      if (!response?.ok) {
        // Discard provider error body without logging sensitive text or recipient data.
        await response?.body?.cancel?.().catch(() => {});
        const isPermanent = PERMANENT_HTTP_STATUSES.has(httpStatus);
        const isRateLimited = httpStatus === 429;
        const retryAfterMs = isRateLimited ? parseRetryAfterMs(response) : undefined;
        const code = isPermanent
          ? 'BREVO_PERMANENT'
          : isRateLimited
            ? 'BREVO_RATE_LIMITED'
            : 'BREVO_TRANSIENT';
        const responseCode = isPermanent ? 550 : 451;
        safeLog(
          logger,
          'warn',
          {
            event: 'brevo_email_failed',
            transport: 'brevo-https',
            httpStatus,
            failureCategory: isPermanent ? 'SMTP_PERMANENT' : 'SMTP_ERROR',
            code,
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          },
          'Brevo email provider rejected request',
        );
        throw createTransportError({ code, responseCode, httpStatus });
      }

      const rawText = await readBoundedText(response).catch(() => null);
      const messageId = extractValidMessageId(rawText);
      if (!messageId) {
        safeLog(
          logger,
          'warn',
          {
            event: 'brevo_email_failed',
            transport: 'brevo-https',
            httpStatus,
            failureCategory: 'SMTP_ERROR',
            code: 'BREVO_INVALID_RESPONSE',
          },
          'Brevo email provider returned invalid acceptance payload',
        );
        throw createTransportError({
          code: 'BREVO_INVALID_RESPONSE',
          responseCode: 451,
          httpStatus,
        });
      }

      // Provider accepted does not guarantee inbox delivery; never log recipient or messageId.
      safeLog(
        logger,
        'info',
        {
          event: 'brevo_email_accepted',
          transport: 'brevo-https',
          httpStatus,
          attachmentCount: mappedAttachments?.length ?? 0,
        },
        'Brevo accepted transactional email request',
      );
      return { accepted: [to], messageId };
    },
    close() {},
  });
}
