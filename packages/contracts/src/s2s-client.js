import { Buffer } from 'node:buffer';
import { AppError, isValidHttpErrorStatus, sendErrorResponse } from './http-errors.js';
import {
  REQUEST_ID_HEADER,
  REQUEST_ID_HEADER_LOWER,
  createTraceHeaders,
  createTrustedInternalRequestIdMiddleware,
  generateRequestId,
  getRequestId,
  isValidRequestId,
} from './request-context.js';

export const DEFAULT_S2S_TIMEOUT_MS = 5000;
export const MAX_S2S_TIMEOUT_MS = 5000;
export const MIN_S2S_TIMEOUT_MS = 500;
export const DEFAULT_S2S_MAX_RESPONSE_BYTES = 1048576;
export const MAX_S2S_MAX_RESPONSE_BYTES = 1048576;

const ERROR_CODE_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const HEADER_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MAX_JS_DATE_MS = 8640000000000000;
const RETRY_AFTER_KINDS = new Set(['missing', 'invalid', 'valid', 'unrepresentable']);
const RETRY_AFTER_DISPATCH_VALUES = new WeakMap();
const TIMEOUT_ABORT_REASON = Symbol('cinebookS2sDeadlineTimeout');

const PRIVATE_RESERVED_S2S_HEADERS = Object.freeze([
  'authorization',
  'x-api-key',
  'x-request-id',
  'x-webhook-timestamp',
  'x-webhook-event-id',
  'x-webhook-signature',
  'cookie',
  'host',
]);

const RESERVED_S2S_HEADER_SET = new Set(PRIVATE_RESERVED_S2S_HEADERS);

export const RESERVED_S2S_HEADERS = Object.freeze([...PRIVATE_RESERVED_S2S_HEADERS]);

const DEFAULT_ALLOWLIST_STATUS_CODES = Object.freeze({
  IDEMPOTENCY_CONFLICT: Object.freeze([409]),
  REFUND_REJECTED: Object.freeze([409]),
  PAYMENT_NOT_FOUND: Object.freeze([404]),
  NOTIFICATION_NOT_FOUND: Object.freeze([404]),
  VALIDATION_ERROR: Object.freeze([422]),
  INVALID_REQUEST: Object.freeze([400]),
  RATE_LIMITED: Object.freeze([429]),
});

const DEFAULT_ALLOWLIST_MESSAGES = Object.freeze({
  IDEMPOTENCY_CONFLICT: 'Idempotency key conflict returned by upstream service',
  REFUND_REJECTED: 'Refund was rejected by payment service',
  PAYMENT_NOT_FOUND: 'Payment record was not found',
  NOTIFICATION_NOT_FOUND: 'Notification record was not found',
  VALIDATION_ERROR: 'Upstream service rejected invalid request parameters',
  INVALID_REQUEST: 'Upstream service rejected malformed request',
  RATE_LIMITED: 'Upstream service rate limit exceeded',
});

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * @typedef {'missing' | 'invalid' | 'valid' | 'unrepresentable'} RetryAfterKind
 */

/**
 * Structured representation of an upstream HTTP `Retry-After` directive.
 * @typedef {Object} RetryAfterInfo
 * @property {RetryAfterKind} kind Classification of the upstream `Retry-After` header.
 * @property {number | null} delayMs Finite non-negative safe-integer delay in milliseconds when `kind === 'valid'`; otherwise `null`.
 */

function normalizeRetryAfterInfo(retryAfterInfo, retryAfterMs) {
  if (
    retryAfterInfo &&
    typeof retryAfterInfo === 'object' &&
    RETRY_AFTER_KINDS.has(retryAfterInfo.kind)
  ) {
    if (retryAfterInfo.kind === 'valid') {
      if (Number.isSafeInteger(retryAfterInfo.delayMs) && retryAfterInfo.delayMs >= 0) {
        return Object.freeze({ kind: 'valid', delayMs: retryAfterInfo.delayMs });
      }
      return Object.freeze({ kind: 'unrepresentable', delayMs: null });
    }
    return Object.freeze({ kind: retryAfterInfo.kind, delayMs: null });
  }
  if (Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0) {
    return Object.freeze({ kind: 'valid', delayMs: retryAfterMs });
  }
  return Object.freeze({ kind: 'missing', delayMs: null });
}

export class S2sTransportError extends Error {
  /**
   * @param {string} message
   * @param {Object} [options]
   * @param {string} [options.kind]
   * @param {string} [options.code]
   * @param {number} [options.status]
   * @param {string} [options.upstreamCode]
   * @param {string} [options.upstreamRequestId]
   * @param {number | null} [options.retryAfterMs]
   * @param {RetryAfterInfo} [options.retryAfterInfo]
   */
  constructor(
    message,
    {
      kind = 'NETWORK_ERROR',
      code = 'DEPENDENCY_UNAVAILABLE',
      status = 503,
      upstreamCode = undefined,
      upstreamRequestId = undefined,
      retryAfterMs = null,
      retryAfterInfo = undefined,
    } = {},
  ) {
    super(message);
    this.name = 'ExternalServiceError';
    this.kind = kind;
    this.code = code;
    this.status = status;
    this.upstreamCode = upstreamCode;
    this.upstreamRequestId = upstreamRequestId;
    const normalizedRetryAfter = normalizeRetryAfterInfo(retryAfterInfo, retryAfterMs);
    this.retryAfterInfo = normalizedRetryAfter;
    this.retryAfterMs = normalizedRetryAfter.delayMs;
    if (typeof Error.captureStackTrace === 'function') {
      Error.captureStackTrace(this, S2sTransportError);
    }
  }
}

export function validatePeerOrigin(baseUrl) {
  if (
    typeof baseUrl !== 'string' ||
    baseUrl.length === 0 ||
    hasControlChars(baseUrl) ||
    /\s/.test(baseUrl)
  ) {
    throw new TypeError('Peer service baseUrl must be a canonical HTTP(S) origin');
  }
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new TypeError('Peer service baseUrl must be a valid URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new TypeError('Peer service baseUrl must use http: or https:');
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== '/' && parsed.pathname !== '')
  ) {
    throw new TypeError('Peer service baseUrl must be a bare origin without credentials or path');
  }
  return parsed.origin;
}

export function hasUnsafeInternalPath(pathname) {
  if (
    typeof pathname !== 'string' ||
    !pathname.startsWith('/') ||
    pathname.startsWith('//') ||
    pathname.includes('\\') ||
    hasControlChars(pathname) ||
    /\s/.test(pathname)
  ) {
    return true;
  }
  const pathPart = pathname.split(/[?#]/, 1)[0];
  if (/%(?:00|2f|5c|3f|23)/i.test(pathPart)) {
    return true;
  }
  for (const segment of pathPart.split('/')) {
    if (segment === '.' || segment === '..') {
      return true;
    }
    if (/%2e/i.test(segment)) {
      return true;
    }
    if (segment.includes('%')) {
      try {
        const decoded = decodeURIComponent(segment);
        if (
          decoded === '.' ||
          decoded === '..' ||
          decoded.includes('/') ||
          decoded.includes('\\') ||
          decoded.includes('?') ||
          decoded.includes('#') ||
          hasControlChars(decoded)
        ) {
          return true;
        }
      } catch {
        return true;
      }
    }
  }
  return false;
}

export function resolvePeerRequestUrl(origin, relativePath) {
  const canonicalOrigin = validatePeerOrigin(origin);
  if (hasUnsafeInternalPath(relativePath)) {
    throw new TypeError('S2S request path must be a safe relative path starting with /');
  }
  let resolved;
  try {
    resolved = new URL(relativePath, canonicalOrigin);
  } catch {
    throw new TypeError('Invalid S2S relative request path');
  }
  if (resolved.origin !== canonicalOrigin || hasUnsafeInternalPath(resolved.pathname)) {
    throw new TypeError('S2S request path cannot escape configured peer origin');
  }
  return resolved.toString();
}

function classifyRetryAfter(headerValue, nowMs = Date.now()) {
  if (headerValue == null) {
    return {
      info: Object.freeze({ kind: 'missing', delayMs: null }),
      dispatchHeaderValue: null,
    };
  }
  const trimmed = String(headerValue).trim();
  if (!trimmed || hasControlChars(trimmed)) {
    return {
      info: Object.freeze({ kind: 'invalid', delayMs: null }),
      dispatchHeaderValue: null,
    };
  }
  if (/^\d+$/.test(trimmed)) {
    // Strip leading zeros cleanly so e.g. '0'.repeat(4100) + '5' resolves to 5s, while preserving canonical huge digits.
    const canonicalDigits = trimmed.replace(/^0+(?=\d)/, '');
    if (canonicalDigits.length > 16) {
      return {
        info: Object.freeze({ kind: 'unrepresentable', delayMs: null }),
        dispatchHeaderValue: canonicalDigits,
      };
    }
    const seconds = Number(canonicalDigits);
    const maxSafeSeconds = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
    if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > maxSafeSeconds) {
      return {
        info: Object.freeze({ kind: 'unrepresentable', delayMs: null }),
        dispatchHeaderValue: canonicalDigits,
      };
    }
    const ms = seconds * 1000;
    if (
      !Number.isSafeInteger(ms) ||
      !Number.isSafeInteger(nowMs) ||
      !Number.isFinite(nowMs + ms) ||
      Math.abs(nowMs + ms) > MAX_JS_DATE_MS
    ) {
      return {
        info: Object.freeze({ kind: 'unrepresentable', delayMs: null }),
        dispatchHeaderValue: canonicalDigits,
      };
    }
    return {
      info: Object.freeze({ kind: 'valid', delayMs: ms }),
      dispatchHeaderValue: canonicalDigits,
    };
  }
  const parsed = new Date(trimmed);
  const ts = parsed.getTime();
  if (Number.isFinite(ts) && Math.abs(ts) <= MAX_JS_DATE_MS && parsed.toUTCString() === trimmed) {
    const utcDate = parsed.toUTCString();
    if (!Number.isSafeInteger(nowMs)) {
      return {
        info: Object.freeze({ kind: 'unrepresentable', delayMs: null }),
        dispatchHeaderValue: utcDate,
      };
    }
    const delta = ts - nowMs;
    if (!Number.isFinite(delta) || !Number.isSafeInteger(delta) || delta > MAX_JS_DATE_MS) {
      return {
        info: Object.freeze({ kind: 'unrepresentable', delayMs: null }),
        dispatchHeaderValue: utcDate,
      };
    }
    return {
      info: Object.freeze({ kind: 'valid', delayMs: Math.max(0, delta) }),
      dispatchHeaderValue: utcDate,
    };
  }
  return {
    info: Object.freeze({ kind: 'invalid', delayMs: null }),
    dispatchHeaderValue: null,
  };
}

/**
 * Classifies an HTTP `Retry-After` header into `missing`, `invalid`, `valid` (with finite safe
 * `delayMs`), or `unrepresentable` without clamping valid delays or silently turning overflow
 * into `null`-equivalent short defaults.
 *
 * @param {string | number | null | undefined} headerValue
 * @param {number} [nowMs]
 * @returns {RetryAfterInfo}
 */
export function parseRetryAfter(headerValue, nowMs = Date.now()) {
  return classifyRetryAfter(headerValue, nowMs).info;
}

/**
 * Returns the finite millisecond delay for valid `Retry-After` headers, or `null` otherwise.
 * Callers distinguishing malformed headers from numeric/date overflow should prefer
 * {@link parseRetryAfter}.
 *
 * @param {string | number | null | undefined} headerValue
 * @param {number} [nowMs]
 * @returns {number | null}
 */
export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  const info = parseRetryAfter(headerValue, nowMs);
  return info.kind === 'valid' ? info.delayMs : null;
}

/**
 * Resolves a validated ASCII decimal-seconds or canonical UTC HTTP-date string from an
 * {@link S2sTransportError} for downstream schedulers such as `planDelivery`, without exposing
 * arbitrary raw upstream headers.
 *
 * @param {unknown} error
 * @returns {string | null}
 */
export function resolveRetryAfterDispatchValue(error) {
  if (error && typeof error === 'object') {
    const mapped = RETRY_AFTER_DISPATCH_VALUES.get(error);
    if (typeof mapped === 'string') {
      return mapped;
    }
    if (
      error.retryAfterInfo?.kind === 'valid' &&
      Number.isSafeInteger(error.retryAfterInfo.delayMs) &&
      error.retryAfterInfo.delayMs >= 0
    ) {
      return String(Math.ceil(error.retryAfterInfo.delayMs / 1000));
    }
  }
  return null;
}

function assertCleanCallerHeaders(headers, { allowAuthHeaders = false } = {}) {
  const clean = {};
  if (headers == null) {
    return clean;
  }
  if (typeof headers !== 'object' || Array.isArray(headers)) {
    throw new TypeError('S2S headers must be a plain key-value object');
  }
  for (const [rawKey, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    if (!HEADER_NAME_REGEX.test(rawKey)) {
      throw new TypeError(`Invalid S2S header name: ${rawKey}`);
    }
    const lower = rawKey.toLowerCase();
    if (lower === '__proto__' || lower === 'constructor' || lower === 'prototype') {
      throw new TypeError(`Disallowed S2S header key: ${rawKey}`);
    }
    if (lower === 'cookie' || lower === 'host' || lower === REQUEST_ID_HEADER_LOWER) {
      throw new TypeError(`Caller cannot override reserved S2S header: ${rawKey}`);
    }
    if (!allowAuthHeaders && RESERVED_S2S_HEADER_SET.has(lower)) {
      throw new TypeError(`Caller cannot override protected S2S auth header: ${rawKey}`);
    }
    if (typeof value !== 'string' || hasControlChars(value)) {
      throw new TypeError(`Invalid S2S header value for ${rawKey}`);
    }
    clean[rawKey] = value;
  }
  return clean;
}

function extractSafeUpstreamError(bodyText, status, responseHeaders) {
  let upstreamCode;
  let upstreamRequestId;
  try {
    const parsed = JSON.parse(bodyText);
    const candidateCode = parsed?.error?.code;
    if (typeof candidateCode === 'string' && ERROR_CODE_REGEX.test(candidateCode)) {
      upstreamCode = candidateCode;
    }
    const candidateReqId = parsed?.error?.requestId;
    if (isValidRequestId(candidateReqId, { allowLegacyFormat: false })) {
      upstreamRequestId = candidateReqId;
    }
  } catch {
    // Non-JSON error bodies are intentionally dropped to avoid leaking upstream text.
  }

  const headerReqId =
    typeof responseHeaders?.get === 'function'
      ? responseHeaders.get(REQUEST_ID_HEADER_LOWER)
      : undefined;
  if (!upstreamRequestId && isValidRequestId(headerReqId, { allowLegacyFormat: false })) {
    upstreamRequestId = headerReqId;
  }

  const retryAfterHeader =
    status === 429 || status === 503 ? responseHeaders?.get?.('retry-after') : null;
  const { info: retryAfterInfo, dispatchHeaderValue } = classifyRetryAfter(retryAfterHeader);

  return {
    upstreamCode,
    upstreamRequestId,
    retryAfterMs: retryAfterInfo.delayMs,
    retryAfterInfo,
    dispatchHeaderValue,
  };
}

async function readBoundedResponseText(response, maxResponseBytes, abortState) {
  if (!response.body) {
    return { text: '', rawBytes: 0 };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  let cancelNeeded = false;

  try {
    while (true) {
      if (abortState.aborted()) {
        cancelNeeded = true;
        throw abortState.toError();
      }
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxResponseBytes) {
        cancelNeeded = true;
        throw new S2sTransportError('Upstream response body exceeded configured byte limit', {
          kind: 'RESPONSE_TOO_LARGE',
          code: 'DEPENDENCY_UNAVAILABLE',
          status: 503,
        });
      }
      chunks.push(value);
    }
  } catch (err) {
    if (abortState.aborted() && !(err instanceof S2sTransportError)) {
      cancelNeeded = true;
      throw abortState.toError();
    }
    cancelNeeded = true;
    throw err;
  } finally {
    if (cancelNeeded) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock already released cleanly.
    }
  }

  const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
  return { text, rawBytes: totalBytes };
}

export function createEndpointErrorMapper({
  allowlist = [],
  allowedStatusCodes = undefined,
  localMessages = {},
  notFoundAsNull = false,
  endpointLabel = 'Peer service',
} = {}) {
  const statusMap = new Map();
  if (allowedStatusCodes !== undefined) {
    if (
      !allowedStatusCodes ||
      typeof allowedStatusCodes !== 'object' ||
      Array.isArray(allowedStatusCodes)
    ) {
      throw new TypeError('allowedStatusCodes must be a plain code -> HTTP status map');
    }
    for (const [code, statuses] of Object.entries(allowedStatusCodes)) {
      if (!ERROR_CODE_REGEX.test(code)) {
        throw new TypeError(`Invalid S2S allowlist error code: ${code}`);
      }
      const list = Array.isArray(statuses) ? statuses : [statuses];
      const valid = list.filter(
        (status) => isValidHttpErrorStatus(status) && status >= 400 && status < 500,
      );
      if (valid.length === 0 || valid.length !== list.length) {
        throw new TypeError(`Invalid allowed HTTP status list for S2S code: ${code}`);
      }
      statusMap.set(code, new Set(valid));
    }
  } else {
    for (const code of allowlist) {
      const defaults = DEFAULT_ALLOWLIST_STATUS_CODES[code];
      if (!defaults) {
        throw new TypeError(
          `Explicit allowedStatusCodes mapping is required for S2S code: ${code}`,
        );
      }
      statusMap.set(code, new Set(defaults));
    }
  }

  return (error) => {
    if (error instanceof S2sTransportError && error.kind === 'CALLER_ABORT') {
      throw error;
    }

    const allowedStatuses =
      error instanceof S2sTransportError && error.kind === 'HTTP_ERROR' && error.upstreamCode
        ? statusMap.get(error.upstreamCode)
        : undefined;

    const retryAfterInfo =
      error instanceof S2sTransportError
        ? error.retryAfterInfo
        : Object.freeze({ kind: 'missing', delayMs: null });

    if (allowedStatuses && Number.isInteger(error.status) && allowedStatuses.has(error.status)) {
      if (notFoundAsNull && error.status === 404) {
        return null;
      }
      const localMessage =
        localMessages[error.upstreamCode] ??
        DEFAULT_ALLOWLIST_MESSAGES[error.upstreamCode] ??
        `${endpointLabel} rejected the request`;
      const mapped = new AppError(error.status, error.upstreamCode, localMessage);
      mapped.retryAfterMs = error.retryAfterMs ?? null;
      mapped.retryAfterInfo = retryAfterInfo;
      mapped.upstreamRequestId = error.upstreamRequestId;
      throw mapped;
    }

    const fallback = new AppError(
      503,
      'DEPENDENCY_UNAVAILABLE',
      'Dependent service temporarily unavailable',
    );
    fallback.retryAfterMs = error?.retryAfterMs ?? null;
    fallback.retryAfterInfo = retryAfterInfo;
    fallback.upstreamRequestId = error?.upstreamRequestId;
    throw fallback;
  };
}

export function createS2sHttpClient({
  baseUrl,
  timeoutMs = DEFAULT_S2S_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_S2S_MAX_RESPONSE_BYTES,
  fetchImpl = globalThis.fetch,
  defaultHeaders = undefined,
} = {}) {
  const origin = validatePeerOrigin(baseUrl);
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < MIN_S2S_TIMEOUT_MS ||
    timeoutMs > MAX_S2S_TIMEOUT_MS
  ) {
    throw new RangeError(
      `S2S timeoutMs must be an integer between ${MIN_S2S_TIMEOUT_MS} and ${MAX_S2S_TIMEOUT_MS}`,
    );
  }
  if (
    !Number.isInteger(maxResponseBytes) ||
    maxResponseBytes < 1 ||
    maxResponseBytes > MAX_S2S_MAX_RESPONSE_BYTES
  ) {
    throw new RangeError(
      `S2S maxResponseBytes must be an integer between 1 and ${MAX_S2S_MAX_RESPONSE_BYTES}`,
    );
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('S2S client requires a fetch implementation');
  }
  const cleanDefaults = assertCleanCallerHeaders(defaultHeaders, { allowAuthHeaders: false });

  async function request(
    relativePath,
    {
      method = 'GET',
      headers = undefined,
      authHeaders = undefined,
      prepareAuthHeaders = undefined,
      body = undefined,
      requestId = undefined,
      fallbackGenerateRequestId = true,
      signal = undefined,
      expectJson = true,
    } = {},
  ) {
    const targetUrl = resolvePeerRequestUrl(origin, relativePath);
    const cleanCallerHeaders = assertCleanCallerHeaders(headers, { allowAuthHeaders: false });
    const cleanAuthHeaders = assertCleanCallerHeaders(authHeaders, { allowAuthHeaders: true });

    let activeRequestId = requestId ?? getRequestId();
    if (activeRequestId === undefined && fallbackGenerateRequestId) {
      activeRequestId = generateRequestId();
    }
    if (
      activeRequestId !== undefined &&
      !isValidRequestId(activeRequestId, { allowLegacyFormat: false })
    ) {
      throw new TypeError('Outbound S2S X-Request-Id must be a valid UUIDv4/v7');
    }

    const traceHeaders = activeRequestId
      ? createTraceHeaders({}, { requestId: activeRequestId })
      : {};

    if (signal?.aborted) {
      throw new S2sTransportError('S2S request was cancelled by caller', {
        kind: 'CALLER_ABORT',
        code: 'ABORT_ERR',
        status: 499,
      });
    }

    const deadlineController = new AbortController();
    const timer = setTimeout(() => {
      deadlineController.abort(TIMEOUT_ABORT_REASON);
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    const combinedSignal = signal
      ? AbortSignal.any([signal, deadlineController.signal])
      : deadlineController.signal;

    const abortState = {
      aborted: () => Boolean(signal?.aborted || deadlineController.signal.aborted),
      toError: () => {
        if (signal?.aborted) {
          return new S2sTransportError('S2S request was cancelled by caller', {
            kind: 'CALLER_ABORT',
            code: 'ABORT_ERR',
            status: 499,
          });
        }
        return new S2sTransportError('S2S request exceeded configured deadline', {
          kind: 'TIMEOUT',
          code: 'ETIMEDOUT',
          status: 503,
        });
      },
    };

    try {
      const preparedRaw =
        typeof prepareAuthHeaders === 'function'
          ? await prepareAuthHeaders({ signal: combinedSignal })
          : undefined;
      let preparedHeaders = {};
      if (preparedRaw !== undefined) {
        try {
          preparedHeaders = assertCleanCallerHeaders(preparedRaw, { allowAuthHeaders: true });
        } catch (headerErr) {
          headerErr.isHeaderValidationError = true;
          throw headerErr;
        }
      }

      if (abortState.aborted()) {
        throw abortState.toError();
      }

      let serializedBody = body;
      const mergedHeaders = {
        ...cleanDefaults,
        ...cleanCallerHeaders,
        ...cleanAuthHeaders,
        ...preparedHeaders,
        ...traceHeaders,
      };

      if (body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body)) {
        serializedBody = JSON.stringify(body);
        if (
          !Object.keys(mergedHeaders).some(
            (headerName) => headerName.toLowerCase() === 'content-type',
          )
        ) {
          mergedHeaders['Content-Type'] = 'application/json';
        }
      }

      const response = await fetchImpl(targetUrl, {
        method,
        headers: mergedHeaders,
        body: serializedBody,
        redirect: 'error',
        signal: combinedSignal,
      });

      const { text, rawBytes } = await readBoundedResponseText(
        response,
        maxResponseBytes,
        abortState,
      );

      if (response.status >= 400) {
        const meta = extractSafeUpstreamError(text, response.status, response.headers);
        const transportError = new S2sTransportError(
          'Peer service returned an HTTP error response',
          {
            kind: 'HTTP_ERROR',
            code: 'DEPENDENCY_UNAVAILABLE',
            status: response.status,
            upstreamCode: meta.upstreamCode,
            upstreamRequestId: meta.upstreamRequestId,
            retryAfterMs: meta.retryAfterMs,
            retryAfterInfo: meta.retryAfterInfo,
          },
        );
        if (typeof meta.dispatchHeaderValue === 'string') {
          RETRY_AFTER_DISPATCH_VALUES.set(transportError, meta.dispatchHeaderValue);
        }
        throw transportError;
      }

      if (response.status === 204 || !expectJson || text.length === 0) {
        return {
          status: response.status,
          headers: response.headers,
          data: null,
          text,
          rawBytes,
          requestId: extractSafeUpstreamError('', response.status, response.headers)
            .upstreamRequestId,
        };
      }

      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new S2sTransportError('Peer service returned malformed JSON response', {
          kind: 'INVALID_RESPONSE',
          code: 'DEPENDENCY_UNAVAILABLE',
          status: 503,
        });
      }

      const respReqId = response.headers?.get?.(REQUEST_ID_HEADER_LOWER);
      return {
        status: response.status,
        headers: response.headers,
        data: parsed,
        text,
        rawBytes,
        requestId: isValidRequestId(respReqId, { allowLegacyFormat: false })
          ? respReqId
          : undefined,
      };
    } catch (error) {
      if (error instanceof S2sTransportError) {
        throw error;
      }
      if (abortState.aborted()) {
        throw abortState.toError();
      }
      if (error?.isHeaderValidationError) {
        throw error;
      }
      throw new S2sTransportError('Failed to reach peer service', {
        kind: 'NETWORK_ERROR',
        code: 'DEPENDENCY_UNAVAILABLE',
        status: 503,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({
    origin,
    timeoutMs,
    maxResponseBytes,
    request,
    get: (path, opts) => request(path, { ...opts, method: 'GET' }),
    post: (path, body, opts) => request(path, { ...opts, method: 'POST', body }),
    requestIdHeader: REQUEST_ID_HEADER,
  });
}

const S2S_KEY_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

export function extractSingleRawHeader(req, headerLower) {
  const values = [];
  if (Array.isArray(req?.rawHeaders)) {
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i]?.toLowerCase() === headerLower) {
        values.push(req.rawHeaders[i + 1]);
      }
    }
  } else if (req?.headers && typeof req.headers === 'object') {
    for (const [key, v] of Object.entries(req.headers)) {
      if (key.toLowerCase() !== headerLower) {
        continue;
      }
      if (Array.isArray(v)) {
        values.push(...v);
      } else if (v !== undefined) {
        values.push(v);
      }
    }
  }
  if (values.length === 0) {
    return { status: 'missing', value: undefined };
  }
  if (values.length > 1) {
    return { status: 'duplicate', value: undefined };
  }
  return { status: 'present', value: values[0] };
}

export function getRequestPathname(req) {
  const raw = typeof req?.originalUrl === 'string' ? req.originalUrl : (req?.path ?? '');
  const qIdx = raw.indexOf('?');
  return qIdx >= 0 ? raw.slice(0, qIdx) : raw;
}

export async function parseEd25519PublicKeyMap(jsonString, importSpkiFn, label = 'Service S2S') {
  if (typeof importSpkiFn !== 'function') {
    throw new TypeError('parseEd25519PublicKeyMap requires an SPKI importer function');
  }
  if (typeof jsonString !== 'string' || !jsonString.trim()) {
    throw new Error(
      `${label} config invalid at S2S_ED25519_PUBLIC_KEYS_JSON: must be non-empty JSON`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    throw new Error(`${label} config invalid at S2S_ED25519_PUBLIC_KEYS_JSON: invalid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `${label} config invalid at S2S_ED25519_PUBLIC_KEYS_JSON: must be an object map`,
    );
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    throw new Error(
      `${label} config invalid at S2S_ED25519_PUBLIC_KEYS_JSON: at least one key required`,
    );
  }
  const keyMap = {};
  for (const [kid, pem] of entries) {
    if (!S2S_KEY_ID_REGEX.test(kid) || typeof pem !== 'string' || !pem.trim()) {
      throw new Error(
        `${label} config invalid at S2S_ED25519_PUBLIC_KEYS_JSON: invalid kid or PEM`,
      );
    }
    let key;
    try {
      key = await importSpkiFn(pem);
    } catch {
      throw new Error(`${label} config invalid at S2S_ED25519_PUBLIC_KEYS_JSON: invalid SPKI PEM`);
    }
    if (key?.type !== 'public' || key?.algorithm?.name !== 'Ed25519') {
      throw new Error(
        `${label} config invalid at S2S_ED25519_PUBLIC_KEYS_JSON: key must be Ed25519`,
      );
    }
    keyMap[kid] = key;
  }
  return Object.freeze(keyMap);
}

export function createServiceTokenAuthMiddleware({
  audience,
  verifyToken,
  publicKeys,
  allowedScopes = [],
  allowedEndpoints = [],
  adoptRequestId = true,
} = {}) {
  if (typeof verifyToken !== 'function') {
    throw new TypeError('createServiceTokenAuthMiddleware requires verifyToken callback');
  }
  if (!publicKeys || typeof publicKeys !== 'object' || Object.keys(publicKeys).length === 0) {
    throw new TypeError('createServiceTokenAuthMiddleware requires non-empty publicKeys map');
  }
  if (!Array.isArray(allowedEndpoints) || allowedEndpoints.length === 0) {
    throw new TypeError('createServiceTokenAuthMiddleware requires a non-empty endpoint allowlist');
  }

  const trustedRequestId = adoptRequestId
    ? createTrustedInternalRequestIdMiddleware({ requireHeader: true, allowLegacyFormat: false })
    : (_req, _res, next) => next();

  return async (req, res, next) => {
    const authHeader = extractSingleRawHeader(req, 'authorization');
    if (authHeader.status !== 'present') {
      return sendErrorResponse(
        res,
        req,
        401,
        'INVALID_SERVICE_TOKEN',
        'Service token is missing, expired or has invalid scope',
      );
    }
    const match = /^Bearer\s+(\S+)$/.exec(authHeader.value.trim());
    if (!match) {
      return sendErrorResponse(
        res,
        req,
        401,
        'INVALID_SERVICE_TOKEN',
        'Service token is missing, expired or has invalid scope',
      );
    }
    const token = match[1];

    const pathOnly = getRequestPathname(req);
    const safePath = !hasUnsafeInternalPath(pathOnly);
    const matchedRule = safePath
      ? allowedEndpoints.find((rule) => rule.method === req.method && rule.pattern.test(pathOnly))
      : undefined;
    const candidateScopes = matchedRule ? [matchedRule.scope] : allowedScopes;

    let verifiedScope = null;
    for (const candidateScope of candidateScopes) {
      if (await verifyToken({ token, publicKeys, scope: candidateScope, requireKid: true })) {
        verifiedScope = candidateScope;
        break;
      }
    }

    if (!verifiedScope) {
      return sendErrorResponse(
        res,
        req,
        401,
        'INVALID_SERVICE_TOKEN',
        'Service token is missing, expired or has invalid scope',
      );
    }

    if (!matchedRule) {
      return sendErrorResponse(
        res,
        req,
        403,
        'FORBIDDEN',
        'Endpoint is not authorized for this service token',
      );
    }

    req.serviceAuth = Object.freeze({
      authenticated: true,
      issuer: 'core-service',
      audience,
      scope: verifiedScope,
    });
    req.internalAuth = Object.freeze({
      authenticated: true,
      service: 'core-service',
      mechanism: 'ed25519-jwt',
    });

    return trustedRequestId(req, res, next);
  };
}
