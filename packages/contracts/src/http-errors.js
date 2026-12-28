import {
  REQUEST_ID_HEADER,
  REQUEST_ID_HEADER_LOWER,
  createSafeHttpSerializers,
  generateRequestId,
  getRequestId,
  isValidRequestId,
  resolveSafeRouteTemplate,
} from './request-context.js';

const CANONICAL_APP_ERROR = Symbol('cinebookCanonicalAppError');
const ERROR_CODE_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX_MESSAGE_LENGTH = 500;
const MAX_DETAILS_DEPTH = 8;
const MAX_DETAILS_NODES = 500;
const MAX_DETAIL_STRING_LENGTH = 1000;
const UNSAFE_DETAIL_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SUPPORTED_LEGACY_TYPED_ERROR_NAMES = Object.freeze(
  new Set(['AppError', 'CatalogHttpError', 'ShowtimeHttpError']),
);

export const DEFAULT_SERVICE_5XX_CONTRACTS = Object.freeze({
  500: Object.freeze({
    INTERNAL_ERROR: 'Internal server error',
  }),
  503: Object.freeze({
    SERVICE_UNAVAILABLE: 'Service unavailable',
    DEPENDENCY_UNAVAILABLE: 'Dependent service temporarily unavailable',
  }),
});

export const CORE_SERVICE_5XX_CONTRACTS = Object.freeze({
  500: DEFAULT_SERVICE_5XX_CONTRACTS[500],
  503: Object.freeze({
    ...DEFAULT_SERVICE_5XX_CONTRACTS[503],
    PRICING_UNAVAILABLE: 'Seat pricing service is temporarily unavailable',
    OIDC_UNAVAILABLE: 'External sign-in service is temporarily unavailable',
  }),
});

const safeSerializers = createSafeHttpSerializers();

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isValidHttpErrorStatus(status) {
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599;
}

export function isValidErrorCode(code) {
  return typeof code === 'string' && ERROR_CODE_REGEX.test(code);
}

export function isValidPublicErrorMessage(message) {
  return (
    typeof message === 'string' &&
    message.length > 0 &&
    message.length <= MAX_MESSAGE_LENGTH &&
    message.trim().length > 0 &&
    !hasControlChars(message)
  );
}

function cloneAndValidateDetailsNode(value, depth, seen, state) {
  state.nodes += 1;
  if (depth > MAX_DETAILS_DEPTH || state.nodes > MAX_DETAILS_NODES) {
    return { valid: false };
  }

  if (value === null || typeof value === 'boolean') {
    return { valid: true, value };
  }
  if (typeof value === 'string') {
    if (value.length > MAX_DETAIL_STRING_LENGTH || hasControlChars(value)) {
      return { valid: false };
    }
    return { valid: true, value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return { valid: false };
    }
    return { valid: true, value };
  }
  if (typeof value !== 'object') {
    // Reject undefined, bigint, symbol, function, etc.
    return { valid: false };
  }
  if (value instanceof Error || seen.has(value)) {
    return { valid: false };
  }

  if (Array.isArray(value)) {
    seen.add(value);
    const out = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, i)) {
        seen.delete(value);
        return { valid: false };
      }
      let elem;
      try {
        elem = value[i];
      } catch {
        seen.delete(value);
        return { valid: false };
      }
      const cloned = cloneAndValidateDetailsNode(elem, depth + 1, seen, state);
      if (!cloned.valid) {
        seen.delete(value);
        return { valid: false };
      }
      out.push(cloned.value);
    }
    seen.delete(value);
    return { valid: true, value: out };
  }

  if (!isPlainObject(value)) {
    return { valid: false };
  }

  seen.add(value);
  const out = {};
  let keys;
  try {
    keys = Object.keys(value);
  } catch {
    seen.delete(value);
    return { valid: false };
  }

  for (const key of keys) {
    if (UNSAFE_DETAIL_KEYS.has(key) || hasControlChars(key)) {
      seen.delete(value);
      return { valid: false };
    }
    let prop;
    try {
      prop = value[key];
    } catch {
      seen.delete(value);
      return { valid: false };
    }
    if (prop === undefined) {
      seen.delete(value);
      return { valid: false };
    }
    const cloned = cloneAndValidateDetailsNode(prop, depth + 1, seen, state);
    if (!cloned.valid) {
      seen.delete(value);
      return { valid: false };
    }
    out[key] = cloned.value;
  }
  seen.delete(value);
  return { valid: true, value: out };
}

function validateValidationDetailsArray(items) {
  if (!Array.isArray(items) || items.length > MAX_DETAILS_NODES) {
    return { valid: false };
  }
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    let item;
    try {
      item = items[i];
    } catch {
      return { valid: false };
    }
    if (!isPlainObject(item)) {
      return { valid: false };
    }
    let keys;
    try {
      keys = Object.keys(item);
    } catch {
      return { valid: false };
    }
    if (keys.length !== 2 || !keys.includes('path') || !keys.includes('issue')) {
      return { valid: false };
    }
    let pathVal;
    let issueVal;
    try {
      pathVal = item.path;
      issueVal = item.issue;
    } catch {
      return { valid: false };
    }
    if (
      typeof pathVal !== 'string' ||
      pathVal.length === 0 ||
      pathVal.length > 256 ||
      hasControlChars(pathVal) ||
      typeof issueVal !== 'string' ||
      issueVal.length === 0 ||
      issueVal.length > MAX_DETAIL_STRING_LENGTH ||
      hasControlChars(issueVal)
    ) {
      return { valid: false };
    }
    out.push({ path: pathVal, issue: issueVal });
  }
  return { valid: true, value: out };
}

export function sanitizeErrorDetails(details, { requireValidationItems = false } = {}) {
  if (details === undefined) {
    return { valid: true, present: false, value: undefined };
  }
  if (requireValidationItems) {
    const checked = validateValidationDetailsArray(details);
    return checked.valid
      ? { valid: true, present: true, value: checked.value }
      : { valid: false, present: false, value: undefined };
  }
  if (!Array.isArray(details) && !isPlainObject(details)) {
    return { valid: false, present: false, value: undefined };
  }
  const cloned = cloneAndValidateDetailsNode(details, 0, new Set(), { nodes: 0 });
  if (!cloned.valid) {
    return { valid: false, present: false, value: undefined };
  }
  try {
    JSON.stringify(cloned.value);
  } catch {
    return { valid: false, present: false, value: undefined };
  }
  return { valid: true, present: true, value: cloned.value };
}

export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    if (!isValidHttpErrorStatus(status)) {
      throw new RangeError('AppError status must be an integer between 400 and 599');
    }
    if (!isValidErrorCode(code)) {
      throw new TypeError('AppError code must be a valid uppercase machine-readable error code');
    }
    if (!isValidPublicErrorMessage(message)) {
      throw new TypeError('AppError message must be a non-empty single-line public string');
    }
    const sanitized = sanitizeErrorDetails(details, {
      requireValidationItems: code === 'INVALID_REQUEST' || code === 'VALIDATION_ERROR',
    });
    if (!sanitized.valid) {
      throw new TypeError('AppError details must be safely JSON-serializable and match contract');
    }

    super(message);
    this.name = 'AppError';
    this.isAppError = true;
    this.status = status;
    this.statusCode = status;
    this.code = code;
    if (sanitized.present) {
      this.details = sanitized.value;
    }
    Object.defineProperty(this, CANONICAL_APP_ERROR, { value: true });
    if (typeof Error.captureStackTrace === 'function') {
      Error.captureStackTrace(this, AppError);
    }
  }
}

export function getService5xxContracts(service) {
  if (service === 'core') {
    return CORE_SERVICE_5XX_CONTRACTS;
  }
  return DEFAULT_SERVICE_5XX_CONTRACTS;
}

function readSafeProp(obj, prop) {
  return obj[prop];
}

function isTypedErrorCandidate(error) {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error[CANONICAL_APP_ERROR] === true) {
    return true;
  }
  return (
    error.isAppError === true &&
    typeof error.name === 'string' &&
    SUPPORTED_LEGACY_TYPED_ERROR_NAMES.has(error.name)
  );
}

function isKnownMalformedJsonError(error) {
  return (
    error instanceof SyntaxError &&
    error.type === 'entity.parse.failed' &&
    (error.status === 400 || error.statusCode === 400)
  );
}

function isKnownPayloadTooLargeError(error) {
  return (
    error instanceof Error &&
    error.type === 'entity.too.large' &&
    (error.status === 413 || error.statusCode === 413)
  );
}

function resolveGenericUntyped4xxStatus(error) {
  if (
    !(error instanceof Error) ||
    error instanceof SyntaxError ||
    error instanceof TypeError ||
    error instanceof ReferenceError ||
    error instanceof RangeError ||
    error instanceof EvalError ||
    error instanceof URIError
  ) {
    return null;
  }
  const rawStatus = readSafeProp(error, 'status');
  const rawStatusCode = readSafeProp(error, 'statusCode');

  const hasStatus = rawStatus !== undefined;
  const hasStatusCode = rawStatusCode !== undefined;

  if (hasStatus && !isValidHttpErrorStatus(rawStatus)) {
    return null;
  }
  if (hasStatusCode && !isValidHttpErrorStatus(rawStatusCode)) {
    return null;
  }
  if (hasStatus && hasStatusCode && rawStatus !== rawStatusCode) {
    return null;
  }

  const resolved = hasStatus ? rawStatus : rawStatusCode;
  if (typeof resolved === 'number' && resolved >= 400 && resolved <= 499) {
    return resolved;
  }
  return null;
}

function internalFallback(kind) {
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'Internal server error',
    hasDetails: false,
    details: undefined,
    logLevel: 'error',
    isInternalFallback: true,
    kind,
  };
}

export function normalizeHttpError(
  error,
  { allowed5xxContracts = DEFAULT_SERVICE_5XX_CONTRACTS } = {},
) {
  if (error === null || typeof error !== 'object') {
    return internalFallback('unknown_internal');
  }

  try {
    if (isTypedErrorCandidate(error)) {
      const status = readSafeProp(error, 'status');
      const statusCode = readSafeProp(error, 'statusCode');
      const code = readSafeProp(error, 'code');
      const message = readSafeProp(error, 'message');
      const details = readSafeProp(error, 'details');

      if (!isValidHttpErrorStatus(status)) {
        return internalFallback('malformed_typed');
      }
      if (statusCode !== undefined && statusCode !== status) {
        return internalFallback('malformed_typed');
      }
      if (!isValidErrorCode(code) || !isValidPublicErrorMessage(message)) {
        return internalFallback('malformed_typed');
      }

      if (status >= 500) {
        const safe5xxMessage = allowed5xxContracts?.[status]?.[code];
        if (!safe5xxMessage) {
          return internalFallback('unapproved_5xx');
        }
        return {
          status,
          code,
          message: safe5xxMessage,
          hasDetails: false,
          details: undefined,
          logLevel: 'error',
          isInternalFallback: false,
          kind: 'typed_5xx',
        };
      }

      const requireValidationItems = code === 'INVALID_REQUEST' || code === 'VALIDATION_ERROR';
      const sanitized = sanitizeErrorDetails(details, { requireValidationItems });
      if (!sanitized.valid) {
        return internalFallback('malformed_typed');
      }

      return {
        status,
        code,
        message,
        hasDetails: sanitized.present,
        details: sanitized.value,
        logLevel: null,
        isInternalFallback: false,
        kind: 'typed_4xx',
      };
    }

    if (error instanceof Error && readSafeProp(error, 'isAppError') === true) {
      return internalFallback('unrecognized_typed');
    }

    if (isKnownMalformedJsonError(error)) {
      return {
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'Invalid request',
        hasDetails: true,
        details: [],
        logLevel: 'error',
        isInternalFallback: false,
        kind: 'parser_json',
      };
    }

    if (isKnownPayloadTooLargeError(error)) {
      return {
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Payload too large',
        hasDetails: true,
        details: [],
        logLevel: 'error',
        isInternalFallback: false,
        kind: 'parser_too_large',
      };
    }

    const generic4xxStatus = resolveGenericUntyped4xxStatus(error);
    if (generic4xxStatus !== null) {
      return {
        status: generic4xxStatus,
        code: 'BAD_REQUEST',
        message: 'Invalid request',
        hasDetails: false,
        details: undefined,
        logLevel: null,
        isInternalFallback: false,
        kind: 'generic_4xx',
      };
    }
  } catch {
    return internalFallback('malformed_error_getter');
  }

  return internalFallback('unknown_internal');
}

export function resolveCanonicalRequestId(req, res) {
  const contextId = getRequestId();
  if (typeof contextId === 'string' && isValidRequestId(contextId, { allowLegacyFormat: true })) {
    return contextId;
  }
  const reqId = req?.id;
  if (typeof reqId === 'string' && isValidRequestId(reqId, { allowLegacyFormat: true })) {
    return reqId;
  }
  const headerId =
    typeof res?.getHeader === 'function' ? res.getHeader(REQUEST_ID_HEADER_LOWER) : undefined;
  if (typeof headerId === 'string' && isValidRequestId(headerId, { allowLegacyFormat: true })) {
    return headerId;
  }
  const fallbackId = generateRequestId();
  if (res && typeof res.setHeader === 'function' && !res.headersSent) {
    res.setHeader(REQUEST_ID_HEADER, fallbackId);
  }
  return fallbackId;
}

export function toSafeDiagnosticError(error) {
  try {
    return safeSerializers.err(error) ?? { type: 'Error' };
  } catch {
    return { type: 'Error' };
  }
}

export function buildErrorEnvelope({ code, message, hasDetails, details, requestId }) {
  const payload = {
    code,
    message,
    requestId,
  };
  if (hasDetails) {
    payload.details = details;
  }
  return { error: payload };
}

export function sendErrorResponse(res, req, status, code, message, details = undefined) {
  if (res?.headersSent) {
    return undefined;
  }
  const requestId = resolveCanonicalRequestId(req, res);
  if (typeof res?.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store');
  }
  const hasDetails = details !== undefined;
  return res
    .status(status)
    .json(buildErrorEnvelope({ code, message, hasDetails, details, requestId }));
}

export function createNotFoundHandler() {
  return (req, res) => sendErrorResponse(res, req, 404, 'NOT_FOUND', 'Resource not found');
}

export function createRateLimitExceededHandler() {
  return (req, res) => sendErrorResponse(res, req, 429, 'RATE_LIMITED', 'Too many requests');
}

function toSafeMethod(req) {
  return typeof req?.method === 'string' && /^[A-Z]{2,16}$/.test(req.method)
    ? req.method
    : undefined;
}

function createSanitizedHeadersSentForwardError() {
  const sanitized = new Error('Request failed after headers sent');
  sanitized.stack = 'Error: Request failed after headers sent';
  return sanitized;
}

export function createErrorMiddleware({
  service,
  allowed5xxContracts = getService5xxContracts(service),
  logger: fallbackLogger,
} = {}) {
  return (error, req, res, next) => {
    const normalized = normalizeHttpError(error, { allowed5xxContracts });
    const diagnosticLogger = req?.log ?? fallbackLogger;

    if (res?.headersSent) {
      diagnosticLogger?.error?.(
        {
          err: toSafeDiagnosticError(error),
          route: resolveSafeRouteTemplate(req),
          method: toSafeMethod(req),
          httpStatus: normalized.status,
          errorCode: normalized.code,
          headersSent: true,
        },
        'request failed after headers sent',
      );
      return next(createSanitizedHeadersSentForwardError());
    }

    if (normalized.logLevel === 'error') {
      diagnosticLogger?.error?.(
        {
          err: toSafeDiagnosticError(error),
          route: resolveSafeRouteTemplate(req),
          method: toSafeMethod(req),
          httpStatus: normalized.status,
          errorCode: normalized.code,
        },
        'request failed',
      );
    }

    const requestId = resolveCanonicalRequestId(req, res);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(normalized.status).json(buildErrorEnvelope({ ...normalized, requestId }));
  };
}
