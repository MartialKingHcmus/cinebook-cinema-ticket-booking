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

export class S2sTransportError extends Error {
  constructor(
    message,
    {
      kind = 'NETWORK_ERROR',
      code = 'DEPENDENCY_UNAVAILABLE',
      status = 503,
      upstreamCode = undefined,
      upstreamRequestId = undefined,
      retryAfterMs = null,
    } = {},
  ) {
    super(message);
    this.name = 'ExternalServiceError';
    this.kind = kind;
    this.code = code;
    this.status = status;
    this.upstreamCode = upstreamCode;
    this.upstreamRequestId = upstreamRequestId;
    this.retryAfterMs = retryAfterMs;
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

export function resolvePeerRequestUrl(origin, relativePath) {
  const canonicalOrigin = validatePeerOrigin(origin);
  if (
    typeof relativePath !== 'string' ||
    !relativePath.startsWith('/') ||
    relativePath.startsWith('//') ||
    relativePath.includes('\\') ||
    hasControlChars(relativePath) ||
    /\s/.test(relativePath)
  ) {
    throw new TypeError('S2S request path must be a safe relative path starting with /');
  }
  let resolved;
  try {
    resolved = new URL(relativePath, canonicalOrigin);
  } catch {
    throw new TypeError('Invalid S2S relative request path');
  }
  if (resolved.origin !== canonicalOrigin) {
    throw new TypeError('S2S request path cannot escape configured peer origin');
  }
  return resolved.toString();
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (headerValue == null) {
    return null;
  }
  const trimmed = String(headerValue).trim();
  if (!trimmed || hasControlChars(trimmed)) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    const ms = seconds * 1000;
    return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
  }
  const parsed = new Date(trimmed);
  const ts = parsed.getTime();
  if (Number.isFinite(ts) && parsed.toUTCString() === trimmed && Number.isSafeInteger(nowMs)) {
    return Math.max(0, ts - nowMs);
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
    const lower = rawKey.toLowerCase();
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
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);

  return { upstreamCode, upstreamRequestId, retryAfterMs };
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
  localMessages = {},
  notFoundAsNull = false,
  endpointLabel = 'Peer service',
} = {}) {
  const allowedCodes = new Set(allowlist);

  return (error) => {
    if (error instanceof S2sTransportError && error.kind === 'CALLER_ABORT') {
      throw error;
    }

    if (
      error instanceof S2sTransportError &&
      error.kind === 'HTTP_ERROR' &&
      error.upstreamCode &&
      allowedCodes.has(error.upstreamCode)
    ) {
      if (notFoundAsNull && error.status === 404) {
        return null;
      }
      const status = isValidHttpErrorStatus(error.status) ? error.status : 502;
      const localMessage =
        localMessages[error.upstreamCode] ??
        DEFAULT_ALLOWLIST_MESSAGES[error.upstreamCode] ??
        `${endpointLabel} rejected the request`;
      const mapped = new AppError(status, error.upstreamCode, localMessage);
      mapped.retryAfterMs = error.retryAfterMs ?? null;
      mapped.upstreamRequestId = error.upstreamRequestId;
      throw mapped;
    }

    const fallback = new AppError(
      503,
      'DEPENDENCY_UNAVAILABLE',
      'Dependent service temporarily unavailable',
    );
    fallback.retryAfterMs = error?.retryAfterMs ?? null;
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

    let serializedBody = body;
    const mergedHeaders = {
      ...cleanDefaults,
      ...cleanCallerHeaders,
      ...cleanAuthHeaders,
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
        throw new S2sTransportError('Peer service returned an HTTP error response', {
          kind: 'HTTP_ERROR',
          code: 'DEPENDENCY_UNAVAILABLE',
          status: response.status,
          upstreamCode: meta.upstreamCode,
          upstreamRequestId: meta.upstreamRequestId,
          retryAfterMs: meta.retryAfterMs,
        });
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
  } else {
    const v = req?.headers?.[headerLower];
    if (Array.isArray(v)) {
      values.push(...v);
    } else if (v !== undefined) {
      values.push(v);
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
    const matchedRule = allowedEndpoints.find(
      (rule) => rule.method === req.method && rule.pattern.test(pathOnly),
    );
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
