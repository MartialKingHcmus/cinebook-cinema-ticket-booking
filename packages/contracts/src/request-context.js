import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'X-Request-Id';
export const REQUEST_ID_HEADER_LOWER = 'x-request-id';
export const UNMATCHED_ROUTE = '<unmatched>';

const UUID_V4_OR_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEGACY_REQUEST_ID_REGEX = /^req_[A-Za-z0-9._-]{4,60}$/;
const SERIALIZED_ERROR = Symbol('cinebookSafeSerializedError');
const SERIALIZED_REQ = Symbol('cinebookSafeSerializedReq');
const SERIALIZED_RES = Symbol('cinebookSafeSerializedRes');

function createImmutableStringSetView(privateSet) {
  const rejectMutation = () => {
    throw new TypeError('Diagnostic allowlist is immutable');
  };
  return Object.freeze({
    get size() {
      return privateSet.size;
    },
    has(value) {
      return privateSet.has(value);
    },
    values() {
      return privateSet.values();
    },
    keys() {
      return privateSet.keys();
    },
    entries() {
      return privateSet.entries();
    },
    forEach(callbackFn, thisArg) {
      for (const value of privateSet) {
        callbackFn.call(thisArg, value, value, this);
      }
    },
    [Symbol.iterator]() {
      return privateSet[Symbol.iterator]();
    },
    add: rejectMutation,
    delete: rejectMutation,
    clear: rejectMutation,
  });
}

// Exact diagnostic allowlists kept module-private across Pino serializers and toSafeDiagnosticError.
// Unknown values never pass through by regex alone, and exported views reject mutation (M063-L01).
const PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_NAMES = new Set([
  'Error',
  'SyntaxError',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'URIError',
  'EvalError',
  'AggregateError',
  'AppError',
  'CatalogHttpError',
  'ShowtimeHttpError',
  'DomainError',
  'GovernanceError',
  'ZodError',
  'DatabaseError',
  'ExternalServiceError',
]);

const PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_TYPES = new Set([
  'entity.parse.failed',
  'entity.too.large',
  'encoding.unsupported',
  'stream.not.readable',
  'request.aborted',
  'request.size.invalid',
  'charset.unsupported',
  'db.auth.failed',
]);

const PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_CODES = new Set([
  // Verified Node.js / HTTP / socket error codes
  'EPIPE',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNABORTED',
  'ESOCKETTIMEDOUT',
  'EADDRINUSE',
  'ERR_HTTP_HEADERS_SENT',
  'ERR_INVALID_ARG_TYPE',
  'ERR_ASSERTION',
  'ABORT_ERR',
  // Verified PostgreSQL SQLSTATE codes used in repo migrations, runtime, governance & tests
  '08001',
  '08003',
  '08006',
  '22012',
  '22P02',
  '23502',
  '23503',
  '23505',
  '23514',
  '23P01',
  '25P01',
  '25P02',
  '28000',
  '28P01',
  '40001',
  '40P01',
  '42501',
  '42P01',
  '53300',
  '55P03',
  '57014',
  '57P01',
  'XX000',
  // Canonical shared 5xx infrastructure codes
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
  'DEPENDENCY_UNAVAILABLE',
  'PRICING_UNAVAILABLE',
  'OIDC_UNAVAILABLE',
]);

export const ALLOWED_DIAGNOSTIC_ERROR_NAMES = createImmutableStringSetView(
  PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_NAMES,
);

export const ALLOWED_DIAGNOSTIC_ERROR_TYPES = createImmutableStringSetView(
  PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_TYPES,
);

export const ALLOWED_DIAGNOSTIC_ERROR_CODES = createImmutableStringSetView(
  PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_CODES,
);

const SENSITIVE_FIELD_NAMES = Object.freeze([
  'password',
  'passwordHash',
  'password_hash',
  'currentPassword',
  'newPassword',
  'secret',
  'webhookSecret',
  'token',
  'token_hash',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'serviceToken',
  'apiKey',
  'api_key',
  'signature',
  'webhookSignature',
  'webhook_signature',
  'holdToken',
  'hold_token',
  'replaceHoldToken',
  'qrToken',
  'qr_token',
  'qrPayload',
  'qr_payload',
  'idempotencyKey',
  'idempotency_key',
  'verificationToken',
  'resetToken',
  'authorizationCode',
  'authorization_code',
  'oauthCode',
  'oauth_code',
  'oidcCode',
  'oidc_code',
  'oauthState',
  'oauth_state',
  'oidcState',
  'oidc_state',
  'nonce',
  'codeVerifier',
  'code_verifier',
  'idToken',
  'id_token',
  'authorizationUrl',
  'authorization_url',
  'referer',
  'location',
  'error_description',
  'error_uri',
  'privateKey',
  'actionUrl',
  'action_url',
  'checkoutUrl',
  'paymentUrl',
  'returnUrl',
  'payloadCiphertext',
  'payload_ciphertext',
  'cookie',
  'cookies',
  'authorization',
  'email',
  'customerEmail',
  'guestEmail',
  'recipientEmail',
  'recipient_email',
  'contactEmail',
  'phone',
  'phoneNumber',
  'guestPhone',
  'contactPhone',
  'fullName',
  'guestName',
  'recipientName',
  'recipient_name',
  'contactName',
]);

// Pino/fast-redact v10 does not support '**' wildcards; cover known fields through depth 3.
export const LOG_REDACT_PATHS = Object.freeze([
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers.referer',
  "req.headers['x-api-key']",
  "req.headers['x-webhook-signature']",
  "req.headers['x-hold-token']",
  "req.headers['idempotency-key']",
  "req.headers['x-request-id']",
  'res.headers.location',
  "res.headers['set-cookie']",
  ...SENSITIVE_FIELD_NAMES,
  ...SENSITIVE_FIELD_NAMES.map((field) => `*.${field}`),
  ...SENSITIVE_FIELD_NAMES.map((field) => `*.*.${field}`),
  ...SENSITIVE_FIELD_NAMES.map((field) => `*.*.*.${field}`),
]);

// Keep AsyncLocalStorage private so callers cannot mutate or bypass trust boundaries directly.
const requestContextStorage = new AsyncLocalStorage();

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function readSafeDiagnosticProp(obj, prop) {
  try {
    return obj[prop];
  } catch {
    return undefined;
  }
}

function toAllowlistedString(value, allowlist) {
  if (typeof value !== 'string') {
    return undefined;
  }
  return allowlist.has(value) ? value : undefined;
}

function toValidHttpStatus(value) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return undefined;
  }
  return value >= 100 && value <= 599 ? value : undefined;
}

function normalizeRouteSegment(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '/') {
    return '';
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeadingSlash.replace(/\/+$/, '');
}

export function withRouteBase(baseTemplate, ...handlers) {
  const normalizedBase = normalizeRouteSegment(baseTemplate);
  const enter = (_req, _res, next) => {
    const store = requestContextStorage.getStore();
    if (store) {
      if (!Array.isArray(store.routeBaseStack)) {
        store.routeBaseStack = [];
      }
      store.routeBaseStack.push(store.routeBase ?? '');
      store.routeBase = `${store.routeBase ?? ''}${normalizedBase}`;
    }
    next();
  };
  // 3-arg middleware so Express skips cleanup on next(err), preserving routeBase for error logging.
  const leave = (_req, _res, next) => {
    const store = requestContextStorage.getStore();
    if (store && Array.isArray(store.routeBaseStack) && store.routeBaseStack.length > 0) {
      store.routeBase = store.routeBaseStack.pop();
    }
    next();
  };
  return [enter, ...handlers, leave];
}

export function resolveSafeRouteTemplate(req) {
  const rawRoutePath = req?.route?.path;
  let routePattern;
  if (typeof rawRoutePath === 'string') {
    routePattern = rawRoutePath;
  } else if (Array.isArray(rawRoutePath)) {
    routePattern = rawRoutePath.find((entry) => typeof entry === 'string');
  }
  if (typeof routePattern !== 'string') {
    return UNMATCHED_ROUTE;
  }

  const base = normalizeRouteSegment(requestContextStorage.getStore()?.routeBase);
  const segment = normalizeRouteSegment(routePattern);
  const combined = `${base}${segment}`;
  if (combined.length > 0) {
    return combined;
  }
  return routePattern.trim() === '/' ? '/' : UNMATCHED_ROUTE;
}

export function generateRequestId() {
  return randomUUID();
}

export function isValidUuidV4OrV7(value) {
  return typeof value === 'string' && !hasControlChars(value) && UUID_V4_OR_V7_REGEX.test(value);
}

export function isValidLegacyRequestId(value) {
  return (
    typeof value === 'string' &&
    value.length >= 8 &&
    value.length <= 64 &&
    !hasControlChars(value) &&
    LEGACY_REQUEST_ID_REGEX.test(value)
  );
}

export function isValidRequestId(value, { allowLegacyFormat = true } = {}) {
  if (typeof value !== 'string' || value.length === 0 || hasControlChars(value)) {
    return false;
  }
  if (UUID_V4_OR_V7_REGEX.test(value)) {
    return true;
  }
  if (allowLegacyFormat && isValidLegacyRequestId(value)) {
    return true;
  }
  return false;
}

export function extractIncomingRequestId(req, { allowLegacyFormat = false } = {}) {
  const values = [];

  if (Array.isArray(req?.rawHeaders)) {
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      if (typeof name === 'string' && name.toLowerCase() === REQUEST_ID_HEADER_LOWER) {
        values.push(req.rawHeaders[i + 1]);
      }
    }
  } else {
    const headerValue = req?.headers?.[REQUEST_ID_HEADER_LOWER];
    if (Array.isArray(headerValue)) {
      values.push(...headerValue);
    } else if (headerValue !== undefined) {
      values.push(headerValue);
    }
  }

  if (values.length === 0) {
    return { status: 'missing', value: null };
  }
  if (values.length > 1) {
    return { status: 'duplicate', value: null };
  }

  const candidate = values[0];
  if (
    typeof candidate !== 'string' ||
    candidate.includes(',') ||
    !isValidRequestId(candidate, { allowLegacyFormat })
  ) {
    return { status: 'invalid', value: null };
  }

  return { status: 'valid', value: candidate };
}

export function getRequestId() {
  return requestContextStorage.getStore()?.requestId;
}

export function getRequestContext() {
  const store = requestContextStorage.getStore();
  if (!store) {
    return undefined;
  }
  return Object.freeze({
    requestId: store.requestId,
    localRequestId: store.localRequestId,
    trustedInternal: store.trustedInternal,
    adoptedIncomingId: store.adoptedIncomingId,
  });
}

export function runWithRequestContext(requestId, fn, meta = {}) {
  const activeId = requestId ?? generateRequestId();
  if (!isValidRequestId(activeId)) {
    throw new TypeError('Invalid requestId for request context');
  }
  const store = {
    requestId: activeId,
    localRequestId: meta.localRequestId ?? activeId,
    trustedInternal: Boolean(meta.trustedInternal),
    adoptedIncomingId: Boolean(meta.adoptedIncomingId),
    routeBase: '',
    routeBaseStack: [],
  };
  return requestContextStorage.run(store, fn);
}

export function createTraceHeaders(
  extraHeaders = {},
  { requestId, fallbackGenerate = false } = {},
) {
  const headers = {};
  for (const [key, value] of Object.entries(extraHeaders ?? {})) {
    if (key.toLowerCase() === REQUEST_ID_HEADER_LOWER) {
      continue;
    }
    headers[key] = value;
  }

  let activeId;
  if (requestId !== undefined) {
    if (!isValidRequestId(requestId)) {
      throw new TypeError('Invalid requestId for trace header propagation');
    }
    activeId = requestId;
  } else {
    activeId = getRequestId() ?? (fallbackGenerate ? generateRequestId() : undefined);
  }

  if (activeId !== undefined) {
    headers[REQUEST_ID_HEADER] = activeId;
  }
  return headers;
}

export function createRequestIdMiddleware() {
  return (req, res, next) => {
    const localId = generateRequestId();
    req.id = localId;
    res.setHeader(REQUEST_ID_HEADER, localId);
    const store = {
      requestId: localId,
      localRequestId: localId,
      trustedInternal: false,
      adoptedIncomingId: false,
      routeBase: '',
      routeBaseStack: [],
    };
    requestContextStorage.run(store, () => next());
  };
}

export function createTrustedInternalRequestIdMiddleware({
  isAuthenticatedInternalCaller = (req) => req?.internalAuth?.authenticated === true,
  requireHeader = false,
  allowLegacyFormat = false,
} = {}) {
  return (req, res, next) => {
    if (isAuthenticatedInternalCaller(req) !== true) {
      next();
      return;
    }

    const extracted = extractIncomingRequestId(req, { allowLegacyFormat });
    const store = requestContextStorage.getStore();

    if (extracted.status === 'valid') {
      req.id = extracted.value;
      if (store) {
        store.requestId = extracted.value;
        store.trustedInternal = true;
        store.adoptedIncomingId = true;
      }
      if (!res.headersSent) {
        res.setHeader(REQUEST_ID_HEADER, extracted.value);
      }
      next();
      return;
    }

    if (requireHeader) {
      const issue =
        extracted.status === 'missing'
          ? 'Missing required X-Request-Id header'
          : 'Invalid or duplicate X-Request-Id header';
      res.setHeader('Cache-Control', 'no-store');
      res.status(400).json({
        error: {
          code: 'INVALID_REQUEST',
          message: 'Invalid request',
          details: [{ path: 'headers.x-request-id', issue }],
          requestId: req.id,
        },
      });
      return;
    }

    if (store) {
      store.trustedInternal = true;
    }
    next();
  };
}

export function createSafeHttpSerializers() {
  return {
    req(req) {
      if (req == null) {
        return undefined;
      }
      if (typeof req === 'object' && req[SERIALIZED_REQ] === true) {
        return req;
      }
      const serialized = {
        id: req?.id,
        method: req?.method,
        route: resolveSafeRouteTemplate(req),
      };
      Object.defineProperty(serialized, SERIALIZED_REQ, { value: true });
      return serialized;
    },
    res(res) {
      if (res == null) {
        return undefined;
      }
      if (typeof res === 'object' && res[SERIALIZED_RES] === true) {
        return res;
      }
      const serialized = {
        statusCode: res?.statusCode,
        requestId:
          typeof res?.getHeader === 'function' ? res.getHeader(REQUEST_ID_HEADER_LOWER) : undefined,
      };
      Object.defineProperty(serialized, SERIALIZED_RES, { value: true });
      return serialized;
    },
    err(err) {
      if (err == null) {
        return undefined;
      }
      if (typeof err !== 'object' && typeof err !== 'function') {
        const serializedPrimitive = { type: 'Error' };
        Object.defineProperty(serializedPrimitive, SERIALIZED_ERROR, { value: true });
        return serializedPrimitive;
      }
      try {
        if (err[SERIALIZED_ERROR] === true) {
          return err;
        }
      } catch {
        return { type: 'Error' };
      }

      const serialized = {
        type:
          toAllowlistedString(
            readSafeDiagnosticProp(err, 'name'),
            PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_NAMES,
          ) ?? 'Error',
      };
      const code = toAllowlistedString(
        readSafeDiagnosticProp(err, 'code'),
        PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_CODES,
      );
      if (code !== undefined) {
        serialized.code = code;
      }
      const errorType = toAllowlistedString(
        readSafeDiagnosticProp(err, 'type'),
        PRIVATE_ALLOWED_DIAGNOSTIC_ERROR_TYPES,
      );
      if (errorType !== undefined) {
        serialized.errorType = errorType;
      }
      const status =
        toValidHttpStatus(readSafeDiagnosticProp(err, 'status')) ??
        toValidHttpStatus(readSafeDiagnosticProp(err, 'statusCode'));
      if (status !== undefined) {
        serialized.status = status;
      }
      if (readSafeDiagnosticProp(err, 'isAppError') === true) {
        serialized.isAppError = true;
      }
      Object.defineProperty(serialized, SERIALIZED_ERROR, { value: true });
      return serialized;
    },
  };
}

export function createServiceLoggerOptions({ service, level } = {}) {
  const safeSerializers = createSafeHttpSerializers();
  return {
    base: service ? { service } : {},
    level: level ?? process.env.LOG_LEVEL ?? (process.env.VITEST ? 'silent' : 'info'),
    mixin(mergeObject) {
      const requestId =
        getRequestId() ??
        mergeObject?.req?.id ??
        (typeof mergeObject?.res?.getHeader === 'function'
          ? mergeObject.res.getHeader(REQUEST_ID_HEADER_LOWER)
          : undefined);
      return requestId ? { requestId } : {};
    },
    redact: {
      paths: LOG_REDACT_PATHS,
      remove: true,
    },
    serializers: {
      req: safeSerializers.req,
      res: safeSerializers.res,
      err: safeSerializers.err,
      error: safeSerializers.err,
    },
  };
}
