const baseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api/v1';

const DEFAULT_ERROR_MESSAGE = 'Yêu cầu thất bại. Vui lòng thử lại.';
const NETWORK_ERROR_MESSAGE = 'Không thể kết nối đến dịch vụ.';
const TIMEOUT_ERROR_MESSAGE = 'Yêu cầu quá thời gian chờ. Vui lòng thử lại.';
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const VALIDATION_ERROR_CODES = new Set(['INVALID_REQUEST', 'VALIDATION_ERROR']);
const REQUEST_ID_UUID_V4_OR_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEGACY_REQUEST_ID_REGEX = /^req_[A-Za-z0-9._-]{4,60}$/;
const SAFE_AUTH_REPLAY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const authRecoveryRegistrations = new Set();

function authSessionChangedError() {
  return new ApiError({
    status: 0,
    code: 'AUTH_SESSION_CHANGED',
    message: 'Phiên đăng nhập đã thay đổi. Vui lòng thử lại thao tác.',
  });
}

function captureAuthSession(accessToken) {
  if (!accessToken) return null;
  const registrations = [...authRecoveryRegistrations];
  const scoped = registrations.filter(
    (registration) =>
      typeof registration.getSessionSnapshot === 'function' &&
      typeof registration.isSessionCurrent === 'function',
  );

  for (const registration of scoped) {
    const snapshot = registration.getSessionSnapshot();
    if (registration.isSessionCurrent(snapshot, accessToken)) {
      return { registration, snapshot, accessToken, scoped: true };
    }
  }
  if (scoped.length > 0) return { stale: true };
  const registration = registrations.at(-1);
  return registration ? { registration, accessToken, scoped: false } : null;
}

function assertAuthSessionCurrent(binding, signal, accessToken = binding?.accessToken) {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  }
  if (!binding) return;
  if (binding.stale) throw authSessionChangedError();
  if (
    binding.scoped &&
    (!authRecoveryRegistrations.has(binding.registration) ||
      !binding.registration.isSessionCurrent(binding.snapshot, accessToken))
  ) {
    throw authSessionChangedError();
  }
}

export function registerAuthRecoveryHandler(handler, session = {}) {
  if (typeof handler !== 'function') {
    throw new TypeError('Auth recovery handler must be a function.');
  }
  const registration = {
    handler,
    getSessionSnapshot: session.getSessionSnapshot,
    isSessionCurrent: session.isSessionCurrent,
  };
  authRecoveryRegistrations.add(registration);
  return () => {
    authRecoveryRegistrations.delete(registration);
  };
}

export class ApiError extends Error {
  constructor({ status, code, message, details, requestId, retryAfter, cause }) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
  }
}

export function buildQueryString(params = {}) {
  const search = new URLSearchParams();
  const entries = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

  for (const [key, value] of entries) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null && item !== '') search.append(key, String(item));
      }
    } else {
      search.set(key, String(value));
    }
  }

  const query = search.toString();
  return query ? '?' + query : '';
}

function makeUrl(path, query) {
  if (typeof path !== 'string' || path.length === 0) {
    throw new TypeError('apiRequest path must be a non-empty string.');
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(path)) {
    throw new TypeError('apiRequest accepts an API path, not an absolute URL.');
  }

  const normalizedPath = path.startsWith('/') ? path : '/' + path;
  const queryString = buildQueryString(query).replace(/^\?/, '');
  const separator = queryString && normalizedPath.includes('?') ? '&' : queryString ? '?' : '';
  return baseUrl.replace(/\/+$/, '') + normalizedPath + separator + queryString;
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAbortError(error, signal) {
  return signal?.aborted || error?.name === 'AbortError';
}

function hasControlChars(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isValidRequestId(value) {
  return (
    typeof value === 'string' &&
    !hasControlChars(value) &&
    (REQUEST_ID_UUID_V4_OR_V7_REGEX.test(value) || LEGACY_REQUEST_ID_REGEX.test(value))
  );
}

function requestIdFrom(response, payload) {
  const headerRequestId = response.headers.get('x-request-id');
  if (isValidRequestId(headerRequestId)) return headerRequestId;
  if (isCanonicalSuccessEnvelope(payload) && isValidRequestId(payload.meta.requestId)) {
    return payload.meta.requestId;
  }
  if (readCanonicalError(payload) && isValidRequestId(payload.error.requestId)) {
    return payload.error.requestId;
  }
  return null;
}

function isJsonContentType(response) {
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  return mediaType === 'application/json' || Boolean(mediaType && mediaType.endsWith('+json'));
}

function invalidResponse(response, requestId, cause) {
  return new ApiError({
    status: response.status,
    code: 'INVALID_RESPONSE',
    message: 'Phản hồi từ máy chủ không hợp lệ.',
    requestId,
    retryAfter: response.headers.get('retry-after') || null,
    cause,
  });
}

function isCanonicalSuccessEnvelope(payload) {
  return (
    isRecord(payload) &&
    hasOwn(payload, 'data') &&
    isRecord(payload.meta) &&
    typeof payload.meta.requestId === 'string' &&
    !hasOwn(payload, 'error')
  );
}

function readValidationDetails(error) {
  if (!VALIDATION_ERROR_CODES.has(error.code)) {
    return { valid: true, details: undefined };
  }

  if (!Array.isArray(error.details)) return { valid: false, details: undefined };
  const valid = error.details.every(
    (item) =>
      isRecord(item) &&
      Object.keys(item).length === 2 &&
      hasOwn(item, 'path') &&
      hasOwn(item, 'issue') &&
      typeof item.path === 'string' &&
      typeof item.issue === 'string',
  );
  return { valid, details: valid ? error.details : undefined };
}

function readCanonicalError(payload) {
  if (
    !isRecord(payload) ||
    !hasOwn(payload, 'error') ||
    !isRecord(payload.error) ||
    hasOwn(payload, 'data') ||
    hasOwn(payload, 'meta')
  ) {
    return null;
  }

  const error = payload.error;
  if (
    typeof error.code !== 'string' ||
    typeof error.message !== 'string' ||
    typeof error.requestId !== 'string'
  ) {
    return null;
  }

  const validation = readValidationDetails(error);
  if (!validation.valid) return null;
  return { code: error.code, message: error.message, details: validation.details };
}

function httpError(response, payload) {
  const error = readCanonicalError(payload);
  const serverFailure = response.status >= 500;
  return new ApiError({
    status: response.status,
    code: error ? error.code : 'HTTP_ERROR',
    message: error && !serverFailure ? error.message : DEFAULT_ERROR_MESSAGE,
    details: error && !serverFailure ? error.details : undefined,
    requestId: requestIdFrom(response, payload),
    retryAfter: response.headers.get('retry-after') || null,
  });
}

function entityTagValue(value) {
  if (typeof value !== 'string') return null;
  const match = /^(?:W\/)?"([\x21\x23-\x7e\x80-\xff]*)"$/.exec(value.trim());
  return match ? match[1] : null;
}

function validateConditionalCache({ method, ifNoneMatch, cachedResponse, cacheKey }) {
  if (ifNoneMatch === undefined || ifNoneMatch === null) {
    if (cachedResponse !== undefined || cacheKey !== undefined) {
      throw new TypeError('A cache record and cache key require an If-None-Match validator.');
    }
    return null;
  }
  if (method !== 'GET') {
    throw new TypeError('Conditional cache validation is supported for GET requests only.');
  }

  const requestTag = entityTagValue(ifNoneMatch);
  if (requestTag === null) {
    throw new TypeError(
      'If-None-Match must be one entity-tag; lists and wildcard are unsupported.',
    );
  }
  if (
    !isRecord(cachedResponse) ||
    !hasOwn(cachedResponse, 'data') ||
    !isCanonicalSuccessEnvelope(cachedResponse.data) ||
    typeof cacheKey !== 'string' ||
    cacheKey.trim() === '' ||
    cachedResponse.cacheKey !== cacheKey
  ) {
    throw new TypeError('A matching cached representation and non-secret cache key are required.');
  }

  const cachedTag = entityTagValue(cachedResponse.etag);
  if (cachedTag === null || cachedTag !== requestTag) {
    throw new TypeError('The cached ETag must weakly match If-None-Match.');
  }

  return { requestTag, requestHeader: ifNoneMatch.trim() };
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return { empty: true, value: undefined };
  try {
    return { empty: false, value: JSON.parse(text) };
  } catch (cause) {
    return { empty: false, value: undefined, cause };
  }
}

/**
 * Executes one HTTP request. It does not retry, refresh, or replay any request.
 * A conditional GET requires a cache record paired with its key and one matching ETag.
 */
export async function apiRequestResult(
  path,
  {
    accessToken,
    body,
    idempotencyKey,
    holdToken,
    ifNoneMatch,
    cachedResponse,
    cacheKey,
    query,
    credentials = 'include',
    headers,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    ...fetchOptions
  } = {},
) {
  const method = (fetchOptions.method || 'GET').toUpperCase();
  const requestHeaders = new Headers(headers);
  const customIfNoneMatch = requestHeaders.get('If-None-Match');
  let effectiveIfNoneMatch = ifNoneMatch;
  if (customIfNoneMatch !== null) {
    if (ifNoneMatch !== undefined && ifNoneMatch !== null) {
      const explicitTag = entityTagValue(ifNoneMatch);
      const customTag = entityTagValue(customIfNoneMatch);
      if (explicitTag === null || customTag === null || explicitTag !== customTag) {
        throw new TypeError('Explicit and header If-None-Match validators must match.');
      }
    } else {
      effectiveIfNoneMatch = customIfNoneMatch;
    }
  }
  const conditionalCache = validateConditionalCache({
    method,
    ifNoneMatch: effectiveIfNoneMatch,
    cachedResponse,
    cacheKey,
  });
  if (!requestHeaders.has('Accept')) requestHeaders.set('Accept', 'application/json');
  if (body !== undefined && !requestHeaders.has('Content-Type')) {
    requestHeaders.set('Content-Type', 'application/json');
  }
  if (accessToken) requestHeaders.set('Authorization', 'Bearer ' + accessToken);
  if (idempotencyKey) requestHeaders.set('Idempotency-Key', idempotencyKey);
  if (holdToken) requestHeaders.set('X-Hold-Token', holdToken);
  if (conditionalCache) requestHeaders.set('If-None-Match', conditionalCache.requestHeader);

  const signal = fetchOptions.signal;
  signal?.throwIfAborted();
  const effectiveTimeoutMs = timeoutMs === false || timeoutMs === 0 ? null : timeoutMs;
  if (
    effectiveTimeoutMs !== null &&
    (typeof effectiveTimeoutMs !== 'number' ||
      !Number.isFinite(effectiveTimeoutMs) ||
      effectiveTimeoutMs < 0)
  ) {
    throw new TypeError('timeoutMs must be a positive finite number, 0, or false.');
  }
  const timeoutController = effectiveTimeoutMs !== null ? new AbortController() : null;
  let timedOut = false;
  let timeoutId = null;
  let removeCallerAbortListener = null;
  let requestSignal = signal;
  if (timeoutController) {
    if (signal) {
      const onCallerAbort = () => timeoutController.abort(signal.reason);
      signal.addEventListener('abort', onCallerAbort, { once: true });
      removeCallerAbortListener = () => signal.removeEventListener('abort', onCallerAbort);
    }
    requestSignal = timeoutController.signal;
    timeoutId = setTimeout(() => {
      if (timeoutController.signal.aborted) return;
      timedOut = true;
      timeoutController.abort(new DOMException('Request timed out.', 'TimeoutError'));
    }, effectiveTimeoutMs);
  }
  const clearRequestTimeout = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (removeCallerAbortListener) {
      removeCallerAbortListener();
      removeCallerAbortListener = null;
    }
  };
  let response;
  try {
    response = await fetch(makeUrl(path, query), {
      ...fetchOptions,
      ...(requestSignal !== undefined ? { signal: requestSignal } : {}),
      method,
      credentials,
      headers: requestHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (cause) {
    clearRequestTimeout();
    if (timedOut) {
      throw new ApiError({
        status: 0,
        code: 'REQUEST_TIMEOUT',
        message: TIMEOUT_ERROR_MESSAGE,
        requestId: null,
        cause,
      });
    }
    if (isAbortError(cause, signal)) throw cause;
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: NETWORK_ERROR_MESSAGE,
      requestId: null,
      cause,
    });
  }

  const responseEtag = response.headers.get('etag') || null;
  const responseRequestId = requestIdFrom(response, undefined);
  const retryAfter = response.headers.get('retry-after') || null;

  if (response.status === 304) {
    clearRequestTimeout();
    if (!conditionalCache) {
      throw new ApiError({
        status: 304,
        code: 'NOT_MODIFIED_WITHOUT_CACHE',
        message: DEFAULT_ERROR_MESSAGE,
        requestId: responseRequestId,
        retryAfter,
      });
    }

    if (responseEtag !== null && entityTagValue(responseEtag) !== conditionalCache.requestTag) {
      throw new ApiError({
        status: 304,
        code: 'INCONSISTENT_NOT_MODIFIED',
        message: DEFAULT_ERROR_MESSAGE,
        requestId: responseRequestId,
        retryAfter,
      });
    }

    return {
      data: cachedResponse.data,
      status: 304,
      etag: responseEtag || cachedResponse.etag,
      requestId: responseRequestId,
      retryAfter,
      notModified: true,
    };
  }

  if (response.status === 204) {
    clearRequestTimeout();
    if (!response.ok) throw httpError(response, undefined);
    return {
      data: null,
      status: 204,
      etag: responseEtag,
      requestId: responseRequestId,
      retryAfter,
      notModified: false,
    };
  }

  if (!isJsonContentType(response)) {
    clearRequestTimeout();
    if (!response.ok) throw httpError(response, undefined);
    throw invalidResponse(response, responseRequestId);
  }

  let parsed;
  try {
    parsed = await readJson(response);
  } catch (cause) {
    if (timedOut) {
      throw new ApiError({
        status: 0,
        code: 'REQUEST_TIMEOUT',
        message: TIMEOUT_ERROR_MESSAGE,
        requestId: responseRequestId,
        retryAfter,
        cause,
      });
    }
    if (isAbortError(cause, signal)) throw cause;
    if (!response.ok) {
      throw new ApiError({
        status: response.status,
        code: 'HTTP_ERROR',
        message: DEFAULT_ERROR_MESSAGE,
        requestId: responseRequestId,
        retryAfter,
        cause,
      });
    }
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: NETWORK_ERROR_MESSAGE,
      requestId: responseRequestId,
      retryAfter,
      cause,
    });
  } finally {
    clearRequestTimeout();
  }

  if (!response.ok) throw httpError(response, parsed.value);
  if (parsed.empty || parsed.cause || !isCanonicalSuccessEnvelope(parsed.value)) {
    throw invalidResponse(response, requestIdFrom(response, parsed.value), parsed.cause);
  }

  return {
    data: parsed.value,
    status: response.status,
    etag: responseEtag,
    requestId: requestIdFrom(response, parsed.value),
    retryAfter,
    notModified: false,
  };
}

/**
 * Backward-compatible payload API used by current TV2 feature wrappers.
 * On a 401, one registered session handler may refresh the token. Only GET, HEAD and OPTIONS
 * are replayed, and only once. Mutations may refresh the session but are never replayed here.
 */
export async function apiRequest(path, options = {}) {
  const { _authRetryAttempted = false, ...requestOptions } = options;
  const binding = captureAuthSession(requestOptions.accessToken);
  assertAuthSessionCurrent(binding, requestOptions.signal);
  try {
    const result = await apiRequestResult(path, requestOptions);
    assertAuthSessionCurrent(binding, requestOptions.signal);
    return result.data;
  } catch (error) {
    assertAuthSessionCurrent(binding, requestOptions.signal);
    const method = String(requestOptions.method || 'GET').toUpperCase();
    if (
      error?.status !== 401 ||
      !requestOptions.accessToken ||
      _authRetryAttempted ||
      !binding?.registration
    ) {
      throw error;
    }

    const registration = binding.registration;
    const nextAccessToken = await registration.handler({
      accessToken: requestOptions.accessToken,
      method,
      path,
      sessionScope: binding.snapshot?.sessionScope,
      generation: binding.snapshot?.generation,
    });
    assertAuthSessionCurrent(binding, requestOptions.signal);
    if (!nextAccessToken) throw error;

    if (!SAFE_AUTH_REPLAY_METHODS.has(method)) throw error;
    assertAuthSessionCurrent(binding, requestOptions.signal, nextAccessToken);
    const replay = await apiRequestResult(path, {
      ...requestOptions,
      accessToken: nextAccessToken,
    });
    assertAuthSessionCurrent(binding, requestOptions.signal, nextAccessToken);
    return replay.data;
  }
}
