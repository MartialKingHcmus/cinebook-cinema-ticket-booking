import { z } from 'zod';
import { AppError } from './http-errors.js';

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

// Private internal Sets prevent callers from mutating module allowlists via add/delete/clear (M064-L01).
const DEFAULT_LIST_VALUED_HEADERS_SET = new Set([
  'if-none-match',
  'if-match',
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
]);

// Security-sensitive singleton headers can never opt into ambiguous listValuedHeaders or allowDuplicateKeys semantics.
const SECURITY_SENSITIVE_SINGLETON_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'host',
  'origin',
  'x-api-key',
  'x-hold-token',
  'idempotency-key',
  'x-request-id',
  'x-webhook-signature',
  'x-webhook-event-id',
  'x-webhook-timestamp',
]);

export const DEFAULT_LIST_VALUED_HEADERS = Object.freeze([...DEFAULT_LIST_VALUED_HEADERS_SET]);

export function getDefaultListValuedHeaders() {
  return DEFAULT_LIST_VALUED_HEADERS;
}

const STRICT_INT_REGEX = /^(?:0|-?[1-9]\d*)$/;
const CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const SAFE_PATH_SEGMENT_REGEX = /^[A-Za-z0-9_$-]{1,64}$/;
const UNSAFE_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PATH_LENGTH = 256;
const MAX_ISSUE_LENGTH = 500;
const MAX_CLONE_DEPTH = 16;

const INTERNAL_SAFE_CUSTOM_MESSAGES = Object.freeze({
  POSITIVE_PAGE: 'Must be a positive integer >= 1',
  PAGE_SIZE_RANGE: 'Must be an integer between 1 and 100',
  INT_RANGE: 'Must be an integer within allowed bounds',
  CALENDAR_DATE: 'Must be a valid calendar date in YYYY-MM-DD format',
  ISO_TIMESTAMP: 'Must be a valid ISO-8601 timestamp with timezone offset',
  VALID_UUID: 'Must be a valid UUID',
});

const STATIC_FORMAT_MESSAGES = Object.freeze({
  uuid: 'Must be a valid UUID',
  datetime: 'Must be a valid ISO-8601 timestamp',
  email: 'Must be a valid email address',
  url: 'Must be a valid URL',
});

const STATIC_ISSUE_CODE_MESSAGES = Object.freeze({
  invalid_type: 'Invalid field type',
  too_small: 'Value is below minimum allowed',
  too_big: 'Value exceeds maximum allowed',
  not_multiple_of: 'Invalid numeric increment',
  unrecognized_keys: 'Unrecognized field',
  invalid_union: 'Invalid value format',
  invalid_value: 'Unsupported value',
  invalid_key: 'Invalid object key',
  invalid_element: 'Invalid list element',
});

function sanitizeControlText(value, maxLength, fallback) {
  if (typeof value !== 'string') {
    return fallback;
  }
  let cleaned = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      cleaned += ' ';
    } else {
      cleaned += value[i];
    }
  }
  const trimmed = cleaned.trim();
  if (trimmed.length === 0) {
    return fallback;
  }
  return trimmed.slice(0, maxLength);
}

function sanitizePathSegment(segment, fallbackPlaceholder = '<invalid_field>') {
  if (typeof segment === 'number' && Number.isInteger(segment) && segment >= 0) {
    return String(segment);
  }
  if (typeof segment !== 'string') {
    return fallbackPlaceholder;
  }
  if (UNSAFE_PATH_KEYS.has(segment) || !SAFE_PATH_SEGMENT_REGEX.test(segment)) {
    return fallbackPlaceholder;
  }
  return segment;
}

function getZodDef(schema) {
  if (!schema || typeof schema !== 'object') {
    return null;
  }
  return schema.def ?? schema._zod?.def ?? null;
}

function getObjectShape(def) {
  if (!def || !def.shape) {
    return null;
  }
  const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
  return shape && typeof shape === 'object' ? shape : null;
}

function unwrapCandidateSchemas(entries) {
  const queue = Array.isArray(entries)
    ? entries.map((entry) =>
        entry && typeof entry === 'object' && 'schema' in entry
          ? entry
          : { schema: entry, crossedTransform: false },
      )
    : [];
  const seenDirect = new Set();
  const seenTransformed = new Set();
  const structural = [];

  while (queue.length > 0) {
    const item = queue.shift();
    const current = item?.schema;
    const crossedTransform = Boolean(item?.crossedTransform);
    if (!current || typeof current !== 'object') {
      continue;
    }
    const bucket = crossedTransform ? seenTransformed : seenDirect;
    if (bucket.has(current)) {
      continue;
    }
    bucket.add(current);
    const def = getZodDef(current);
    if (!def || typeof def.type !== 'string') {
      continue;
    }

    switch (def.type) {
      case 'optional':
      case 'nullable':
      case 'nonoptional':
      case 'readonly':
        if (def.innerType) {
          queue.push({ schema: def.innerType, crossedTransform });
        }
        break;
      case 'default':
      case 'prefault':
      case 'catch':
        if (def.innerType) {
          queue.push({ schema: def.innerType, crossedTransform: true });
        }
        break;
      case 'pipe':
        if (def.in) {
          queue.push({ schema: def.in, crossedTransform: true });
        }
        if (def.out) {
          queue.push({ schema: def.out, crossedTransform: true });
        }
        break;
      case 'lazy':
        if (typeof def.getter === 'function') {
          queue.push({ schema: def.getter(), crossedTransform });
        }
        break;
      case 'union':
      case 'discriminatedUnion':
        if (Array.isArray(def.options)) {
          for (const opt of def.options) {
            queue.push({ schema: opt, crossedTransform });
          }
        }
        break;
      case 'intersection':
        if (def.left) {
          queue.push({ schema: def.left, crossedTransform });
        }
        if (def.right) {
          queue.push({ schema: def.right, crossedTransform });
        }
        break;
      default:
        structural.push({ schema: current, crossedTransform });
        break;
    }
  }

  return structural;
}

function isTrustedTopLevelField(schema, key, { caseInsensitive = false } = {}) {
  if (!schema || typeof key !== 'string' || UNSAFE_PATH_KEYS.has(key)) {
    return false;
  }
  const normalizedTarget = caseInsensitive ? key.toLowerCase() : key;
  const candidates = unwrapCandidateSchemas([schema]);
  for (const { schema: candidate } of candidates) {
    const def = getZodDef(candidate);
    if (def?.type !== 'object') {
      continue;
    }
    const shape = getObjectShape(def);
    if (!shape) {
      continue;
    }
    if (!caseInsensitive) {
      if (Object.prototype.hasOwnProperty.call(shape, normalizedTarget)) {
        return true;
      }
      continue;
    }
    for (const fieldName of Object.keys(shape)) {
      if (!UNSAFE_PATH_KEYS.has(fieldName) && fieldName.toLowerCase() === normalizedTarget) {
        return true;
      }
    }
  }
  return false;
}

function normalizeSafePathAllowlist(safePaths) {
  if (!safePaths) {
    return null;
  }
  const out = new Set();
  for (const entry of safePaths) {
    if (typeof entry === 'string' && entry.length > 0 && !UNSAFE_PATH_KEYS.has(entry)) {
      out.add(entry);
    }
  }
  return out.size > 0 ? out : null;
}

function resolveTrustedPathSegments(
  schema,
  rawSegments,
  { safePaths = undefined, input = undefined } = {},
) {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
    return [];
  }

  const safePathSet = normalizeSafePathAllowlist(safePaths);
  let candidates = schema ? [{ schema, crossedTransform: false }] : [];
  let hasCurrentValue = input !== undefined;
  let currentValue = input;
  const resolved = [];
  const rawJoined = [];

  for (const segment of rawSegments) {
    if (typeof segment === 'number') {
      const isValidSafeNonNegInt = Number.isSafeInteger(segment) && segment >= 0;
      const verifiedArray = hasCurrentValue && Array.isArray(currentValue);
      const unwrapped = isValidSafeNonNegInt ? unwrapCandidateSchemas(candidates) : [];
      const arrayNext = [];
      const structuralArrayNext = [];
      const dynamicNext = [];

      if (isValidSafeNonNegInt) {
        for (const { schema: candidate, crossedTransform } of unwrapped) {
          const def = getZodDef(candidate);
          if (!def) {
            continue;
          }
          if (def.type === 'array' && def.element) {
            structuralArrayNext.push({ schema: def.element, crossedTransform });
            if (verifiedArray && !crossedTransform && segment < currentValue.length) {
              arrayNext.push({ schema: def.element, crossedTransform });
            }
          } else if (def.type === 'tuple') {
            if (Array.isArray(def.items) && segment < def.items.length) {
              const targetItem = def.items[segment];
              if (targetItem) {
                structuralArrayNext.push({ schema: targetItem, crossedTransform });
                // Preserve statically declared fixed tuple positions for actual un-transformed arrays
                // (including missing required elements) while failing closed when absent or scalar.
                if (verifiedArray && !crossedTransform) {
                  arrayNext.push({ schema: targetItem, crossedTransform });
                }
              }
            } else if (def.rest) {
              structuralArrayNext.push({ schema: def.rest, crossedTransform });
              if (verifiedArray && !crossedTransform && segment < currentValue.length) {
                arrayNext.push({ schema: def.rest, crossedTransform });
              }
            }
          } else if (def.type === 'record' || def.type === 'map') {
            if (def.valueType) {
              dynamicNext.push({ schema: def.valueType, crossedTransform });
            }
          } else if (def.type === 'object' && def.catchall) {
            dynamicNext.push({ schema: def.catchall, crossedTransform });
          }
        }
      }

      const candidateDotPath = isValidSafeNonNegInt
        ? [...rawJoined, String(segment)].join('.')
        : null;
      const explicitlySafeNumeric =
        candidateDotPath !== null &&
        safePathSet !== null &&
        structuralArrayNext.length > 0 &&
        safePathSet.has(candidateDotPath);

      if (arrayNext.length > 0) {
        resolved.push(String(segment));
        rawJoined.push(String(segment));
        candidates = arrayNext;
        if (verifiedArray && segment < currentValue.length) {
          currentValue = currentValue[segment];
        } else {
          hasCurrentValue = false;
        }
      } else if (explicitlySafeNumeric) {
        resolved.push(String(segment));
        rawJoined.push(String(segment));
        candidates = structuralArrayNext;
        hasCurrentValue = false;
      } else if (dynamicNext.length > 0) {
        resolved.push('<dynamic_key>');
        rawJoined.push('<dynamic_key>');
        candidates = dynamicNext;
        if (hasCurrentValue && currentValue instanceof Map && currentValue.has(segment)) {
          currentValue = currentValue.get(segment);
        } else if (
          hasCurrentValue &&
          currentValue &&
          typeof currentValue === 'object' &&
          !Array.isArray(currentValue) &&
          Object.prototype.hasOwnProperty.call(currentValue, String(segment))
        ) {
          currentValue = currentValue[String(segment)];
        } else {
          hasCurrentValue = false;
        }
      } else {
        resolved.push('<invalid_field>');
        rawJoined.push('<invalid_field>');
        candidates = [];
        hasCurrentValue = false;
      }
      continue;
    }

    if (typeof segment !== 'string') {
      resolved.push('<invalid_field>');
      rawJoined.push('<invalid_field>');
      candidates = [];
      hasCurrentValue = false;
      continue;
    }

    rawJoined.push(segment);
    const currentDotPath = rawJoined.join('.');
    const explicitlySafe =
      safePathSet !== null &&
      !UNSAFE_PATH_KEYS.has(segment) &&
      SAFE_PATH_SEGMENT_REGEX.test(segment) &&
      (safePathSet.has(currentDotPath) || safePathSet.has(segment));

    const unwrapped = unwrapCandidateSchemas(candidates);
    const staticNext = [];
    const dynamicNext = [];
    let matchedStatic = false;
    let matchedDynamic = false;

    for (const { schema: candidate, crossedTransform } of unwrapped) {
      const def = getZodDef(candidate);
      if (!def) {
        continue;
      }
      if (def.type === 'object') {
        const shape = getObjectShape(def);
        if (
          shape &&
          !UNSAFE_PATH_KEYS.has(segment) &&
          Object.prototype.hasOwnProperty.call(shape, segment)
        ) {
          matchedStatic = true;
          staticNext.push({ schema: shape[segment], crossedTransform });
        } else if (def.catchall) {
          matchedDynamic = true;
          dynamicNext.push({ schema: def.catchall, crossedTransform });
        }
      } else if (def.type === 'record' || def.type === 'map') {
        matchedDynamic = true;
        if (def.valueType) {
          dynamicNext.push({ schema: def.valueType, crossedTransform });
        }
      }
    }

    if (matchedStatic) {
      resolved.push(sanitizePathSegment(segment, '<invalid_field>'));
      candidates = staticNext;
      if (
        hasCurrentValue &&
        currentValue &&
        typeof currentValue === 'object' &&
        !(currentValue instanceof Map) &&
        !UNSAFE_PATH_KEYS.has(segment) &&
        Object.prototype.hasOwnProperty.call(currentValue, segment)
      ) {
        currentValue = currentValue[segment];
      } else {
        hasCurrentValue = false;
      }
    } else if (explicitlySafe) {
      resolved.push(sanitizePathSegment(segment, '<invalid_field>'));
      candidates = dynamicNext;
      hasCurrentValue = false;
    } else if (matchedDynamic) {
      resolved.push('<dynamic_key>');
      candidates = dynamicNext;
      if (hasCurrentValue && currentValue instanceof Map && currentValue.has(segment)) {
        currentValue = currentValue.get(segment);
      } else if (
        hasCurrentValue &&
        currentValue &&
        typeof currentValue === 'object' &&
        !UNSAFE_PATH_KEYS.has(segment) &&
        Object.prototype.hasOwnProperty.call(currentValue, segment)
      ) {
        currentValue = currentValue[segment];
      } else {
        hasCurrentValue = false;
      }
    } else {
      resolved.push('<invalid_field>');
      candidates = [];
      hasCurrentValue = false;
    }
  }

  return resolved;
}

function buildSafePath(
  segments,
  fallbackPath,
  { headerPrefix = false, schema = undefined, safePaths = undefined, input = undefined } = {},
) {
  let basePath;
  if (!Array.isArray(segments) || segments.length === 0) {
    basePath = fallbackPath;
  } else {
    basePath = resolveTrustedPathSegments(schema, segments, { safePaths, input }).join('.');
  }
  if (headerPrefix && !basePath.startsWith('headers.') && basePath !== 'headers') {
    basePath = `headers.${basePath}`;
  }
  return sanitizeControlText(basePath, MAX_PATH_LENGTH, fallbackPath);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function setSafeOwnProp(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneSafeInput(value, depth = 0) {
  if (depth > MAX_CLONE_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneSafeInput(item, depth + 1));
  }
  if (isPlainObject(value)) {
    // Preserve null-prototype object ergonomics safely without prototype pollution.
    const out = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
    for (const key of Object.keys(value)) {
      setSafeOwnProp(out, key, cloneSafeInput(value[key], depth + 1));
    }
    return out;
  }
  return value;
}

export function isValidCalendarDate(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const match = CALENDAR_DATE_REGEX.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  );
}

export const uuidSchema = z.uuid('Must be a valid UUID');

export const calendarDateSchema = z.string().refine(isValidCalendarDate, {
  message: INTERNAL_SAFE_CUSTOM_MESSAGES.CALENDAR_DATE,
  params: { safeMessageKey: 'CALENDAR_DATE' },
});

export const isoUtcTimestampSchema = z.iso.datetime({
  offset: true,
  message: INTERNAL_SAFE_CUSTOM_MESSAGES.ISO_TIMESTAMP,
});

export function strictIntQuerySchema({
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
  defaultValue = undefined,
  required = false,
  safeMessageKey = undefined,
} = {}) {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) {
    throw new RangeError('strictIntQuerySchema requires safe integer bounds with min <= max');
  }
  if (required && defaultValue !== undefined) {
    throw new TypeError('strictIntQuerySchema cannot specify defaultValue when required is true');
  }
  if (
    defaultValue !== undefined &&
    (!Number.isSafeInteger(defaultValue) || defaultValue < min || defaultValue > max)
  ) {
    throw new RangeError(
      'strictIntQuerySchema defaultValue must be a safe integer within [min, max]',
    );
  }
  if (safeMessageKey !== undefined && typeof safeMessageKey !== 'string') {
    throw new TypeError('strictIntQuerySchema safeMessageKey must be a string');
  }

  const key = safeMessageKey ?? 'INT_RANGE';
  return z
    .unknown()
    .optional()
    .transform((raw, ctx) => {
      if (raw === undefined) {
        if (!required && defaultValue !== undefined) {
          return defaultValue;
        }
        if (!required) {
          return undefined;
        }
        ctx.addIssue({
          code: 'custom',
          params: { safeMessageKey: key },
          message: INTERNAL_SAFE_CUSTOM_MESSAGES[key] ?? INTERNAL_SAFE_CUSTOM_MESSAGES.INT_RANGE,
        });
        return z.NEVER;
      }

      let num;
      if (typeof raw === 'number') {
        num = raw;
      } else if (typeof raw === 'string') {
        if (!STRICT_INT_REGEX.test(raw)) {
          ctx.addIssue({
            code: 'custom',
            params: { safeMessageKey: key },
            message: INTERNAL_SAFE_CUSTOM_MESSAGES[key] ?? INTERNAL_SAFE_CUSTOM_MESSAGES.INT_RANGE,
          });
          return z.NEVER;
        }
        num = Number(raw);
      } else {
        ctx.addIssue({
          code: 'custom',
          params: { safeMessageKey: key },
          message: INTERNAL_SAFE_CUSTOM_MESSAGES[key] ?? INTERNAL_SAFE_CUSTOM_MESSAGES.INT_RANGE,
        });
        return z.NEVER;
      }

      if (!Number.isSafeInteger(num) || num < min || num > max) {
        ctx.addIssue({
          code: 'custom',
          params: { safeMessageKey: key },
          message: INTERNAL_SAFE_CUSTOM_MESSAGES[key] ?? INTERNAL_SAFE_CUSTOM_MESSAGES.INT_RANGE,
        });
        return z.NEVER;
      }

      return num;
    });
}

export function createPaginationQuerySchema({
  defaultPage = DEFAULT_PAGE,
  defaultPageSize = DEFAULT_PAGE_SIZE,
  maxPageSize = MAX_PAGE_SIZE,
} = {}) {
  if (!Number.isSafeInteger(maxPageSize) || maxPageSize < 1 || maxPageSize > MAX_PAGE_SIZE) {
    throw new RangeError(
      `createPaginationQuerySchema maxPageSize must be an integer in [1, ${MAX_PAGE_SIZE}]`,
    );
  }
  if (!Number.isSafeInteger(defaultPage) || defaultPage < 1) {
    throw new RangeError('createPaginationQuerySchema defaultPage must be a safe integer >= 1');
  }
  if (
    !Number.isSafeInteger(defaultPageSize) ||
    defaultPageSize < 1 ||
    defaultPageSize > maxPageSize
  ) {
    throw new RangeError(
      `createPaginationQuerySchema defaultPageSize must be a safe integer in [1, ${maxPageSize}]`,
    );
  }

  return z.object({
    page: strictIntQuerySchema({
      min: 1,
      max: Number.MAX_SAFE_INTEGER,
      defaultValue: defaultPage,
      safeMessageKey: 'POSITIVE_PAGE',
    }),
    pageSize: strictIntQuerySchema({
      min: 1,
      max: maxPageSize,
      defaultValue: defaultPageSize,
      safeMessageKey: 'PAGE_SIZE_RANGE',
    }),
  });
}

export function createSortQuerySchema({
  allowedFields,
  defaultSort = undefined,
  defaultOrder = 'asc',
} = {}) {
  if (!Array.isArray(allowedFields) || allowedFields.length === 0) {
    throw new TypeError('createSortQuerySchema requires a non-empty allowedFields array');
  }
  const seen = new Set();
  for (const field of allowedFields) {
    if (typeof field !== 'string' || !SAFE_PATH_SEGMENT_REGEX.test(field)) {
      throw new TypeError(
        'createSortQuerySchema allowedFields entries must be safe non-empty field names',
      );
    }
    if (seen.has(field)) {
      throw new TypeError('createSortQuerySchema allowedFields must not contain duplicates');
    }
    seen.add(field);
  }
  if (defaultSort !== undefined && !seen.has(defaultSort)) {
    throw new RangeError('createSortQuerySchema defaultSort must belong to allowedFields');
  }
  if (defaultOrder !== 'asc' && defaultOrder !== 'desc') {
    throw new RangeError('createSortQuerySchema defaultOrder must be "asc" or "desc"');
  }

  const sortEnum = z.enum(allowedFields);
  return z.object({
    sort:
      defaultSort !== undefined ? sortEnum.optional().default(defaultSort) : sortEnum.optional(),
    order: z.enum(['asc', 'desc']).optional().default(defaultOrder),
  });
}

function resolveSafeIssueMessage(issue, safeMessages) {
  if (!issue || typeof issue !== 'object') {
    return 'Invalid value';
  }
  if (issue.code === 'custom') {
    const msgKey = issue.params?.safeMessageKey;
    if (typeof msgKey === 'string') {
      if (
        safeMessages &&
        isPlainObject(safeMessages) &&
        Object.prototype.hasOwnProperty.call(safeMessages, msgKey) &&
        typeof safeMessages[msgKey] === 'string'
      ) {
        return sanitizeControlText(safeMessages[msgKey], MAX_ISSUE_LENGTH, 'Invalid value');
      }
      if (Object.prototype.hasOwnProperty.call(INTERNAL_SAFE_CUSTOM_MESSAGES, msgKey)) {
        return INTERNAL_SAFE_CUSTOM_MESSAGES[msgKey];
      }
    }
    // Never forward untrusted/interpolated custom issue messages without explicit developer safe mapping (M064-F03).
    return 'Invalid value';
  }
  if (issue.code === 'invalid_format') {
    const formatMsg = STATIC_FORMAT_MESSAGES[issue.format];
    return formatMsg ?? 'Invalid format';
  }
  return STATIC_ISSUE_CODE_MESSAGES[issue.code] ?? 'Invalid value';
}

/**
 * Maps Zod validation issues to safe `{ path, issue }` details.
 * Conservative fail-closed behavior for standalone callers: when `input` is omitted
 * (or when traversal crosses `default`/`prefault`/`catch`/`pipe`), numeric array/tuple
 * indices cannot verify runtime bounds and redact to `<invalid_field>` unless explicitly
 * permitted via `safePaths` (e.g., `items.0`). Request parsers (`parseParams`, `parseQuery`,
 * `parseBody`, `parseHeaders`) supply `input` automatically so direct in-bounds indices stay intact.
 */
export function zodIssuesToValidationDetails(
  zodError,
  {
    fallbackPath = '$',
    headerPrefix = false,
    safeMessages = undefined,
    schema = undefined,
    safePaths = undefined,
    input = undefined,
  } = {},
) {
  const details = [];
  const issues = Array.isArray(zodError?.issues) ? zodError.issues : [];

  for (const issue of issues) {
    if (issue?.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
      const prefixSegments = resolveTrustedPathSegments(schema, issue.path, {
        safePaths,
        input,
      });
      for (let i = 0; i < issue.keys.length; i += 1) {
        const joined = [...prefixSegments, '<unrecognized_field>'].join('.');
        const prefixed =
          headerPrefix && !joined.startsWith('headers.') ? `headers.${joined}` : joined;
        details.push({
          path: sanitizeControlText(prefixed, MAX_PATH_LENGTH, fallbackPath),
          issue: STATIC_ISSUE_CODE_MESSAGES.unrecognized_keys,
        });
      }
      continue;
    }

    const safePath = buildSafePath(issue?.path, fallbackPath, {
      headerPrefix,
      schema,
      safePaths,
      input,
    });
    details.push({
      path: safePath,
      issue: resolveSafeIssueMessage(issue, safeMessages),
    });
  }

  if (details.length === 0) {
    details.push({
      path: sanitizeControlText(fallbackPath, MAX_PATH_LENGTH, '$'),
      issue: 'Invalid input',
    });
  }

  return details;
}

function assertZodSchema(schema, fnName) {
  if (!schema || typeof schema.safeParse !== 'function') {
    throw new TypeError(`${fnName} requires a Zod schema with safeParse()`);
  }
}

export function parseParams(
  schema,
  rawParams,
  {
    status = 400,
    code = 'INVALID_REQUEST',
    message = 'Invalid path parameters',
    safeMessages = undefined,
    safePaths = undefined,
  } = {},
) {
  assertZodSchema(schema, 'parseParams');
  if (rawParams === undefined) {
    throw new AppError(status, code, message, [
      { path: 'params', issue: 'Path parameters are required' },
    ]);
  }
  if (!isPlainObject(rawParams)) {
    throw new AppError(status, code, message, [
      { path: 'params', issue: 'Path parameters must be a plain object' },
    ]);
  }
  const input = cloneSafeInput(rawParams);
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      status,
      code,
      message,
      zodIssuesToValidationDetails(result.error, {
        fallbackPath: 'params',
        safeMessages,
        schema,
        safePaths,
        input,
      }),
    );
  }
  return result.data;
}

export function parseQuery(
  schema,
  rawQuery,
  {
    status = 400,
    code = 'INVALID_REQUEST',
    message = 'Invalid query parameters',
    allowArrayKeys = new Set(),
    safeMessages = undefined,
    safePaths = undefined,
  } = {},
) {
  assertZodSchema(schema, 'parseQuery');
  if (rawQuery === undefined) {
    throw new AppError(status, code, message, [
      { path: 'query', issue: 'Query parameters are required' },
    ]);
  }
  if (!isPlainObject(rawQuery)) {
    throw new AppError(status, code, message, [
      { path: 'query', issue: 'Query parameters must be a plain object' },
    ]);
  }

  const allowedArrays = allowArrayKeys instanceof Set ? allowArrayKeys : new Set(allowArrayKeys);
  const queryCopy = Object.create(null);
  const duplicateDetails = [];

  for (const key of Object.keys(rawQuery)) {
    const value = rawQuery[key];
    if (Array.isArray(value) && !allowedArrays.has(key)) {
      duplicateDetails.push({
        path: isTrustedTopLevelField(schema, key)
          ? sanitizePathSegment(key, '<unrecognized_field>')
          : '<unrecognized_field>',
        issue: 'Repeated query parameter is not allowed',
      });
    }
    setSafeOwnProp(queryCopy, key, cloneSafeInput(value));
  }

  if (duplicateDetails.length > 0) {
    throw new AppError(status, code, message, duplicateDetails);
  }

  const result = schema.safeParse(queryCopy);
  if (!result.success) {
    throw new AppError(
      status,
      code,
      message,
      zodIssuesToValidationDetails(result.error, {
        fallbackPath: 'query',
        safeMessages,
        schema,
        safePaths,
        input: queryCopy,
      }),
    );
  }
  return result.data;
}

export function parseBody(
  schema,
  rawBody,
  {
    status = 422,
    code = 'VALIDATION_ERROR',
    message = 'Request validation failed',
    allowArrayBody = false,
    safeMessages = undefined,
    safePaths = undefined,
  } = {},
) {
  assertZodSchema(schema, 'parseBody');
  if (rawBody === undefined) {
    throw new AppError(status, code, message, [
      { path: 'body', issue: 'Request body is required' },
    ]);
  }
  const isValidRoot = allowArrayBody
    ? isPlainObject(rawBody) || Array.isArray(rawBody)
    : isPlainObject(rawBody);
  if (!isValidRoot) {
    throw new AppError(status, code, message, [
      {
        path: 'body',
        issue: allowArrayBody
          ? 'Request body must be a JSON object or array'
          : 'Request body must be a plain JSON object',
      },
    ]);
  }

  const input = cloneSafeInput(rawBody);
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      status,
      code,
      message,
      zodIssuesToValidationDetails(result.error, {
        fallbackPath: 'body',
        safeMessages,
        schema,
        safePaths,
        input,
      }),
    );
  }
  return result.data;
}

function normalizeAllowedHeaderSet(input, fallbackSet = null) {
  if (input === undefined || input === null) {
    return fallbackSet ?? new Set();
  }
  const out = new Set();
  for (const item of input) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.add(item.trim().toLowerCase());
    }
  }
  return out;
}

/**
 * Schema-driven header validation preserving case-insensitive HTTP semantics.
 * Note: For actual Node/Express requests, `req.rawHeaders` is always preferred because
 * `req.headers` already merges/overwrites repeated singletons; fallback plain objects
 * accumulate mixed-case/array collisions deterministically but cannot recover headers
 * pre-coalesced by an upstream reverse proxy before reaching Node.
 */
export function parseHeaders(
  schema,
  reqOrHeaders,
  {
    status = 400,
    code = 'INVALID_REQUEST',
    message = 'Invalid request headers',
    listValuedHeaders = undefined,
    allowDuplicateKeys = undefined,
    safeMessages = undefined,
    safePaths = undefined,
  } = {},
) {
  assertZodSchema(schema, 'parseHeaders');
  if (
    reqOrHeaders === undefined ||
    reqOrHeaders === null ||
    typeof reqOrHeaders !== 'object' ||
    Array.isArray(reqOrHeaders)
  ) {
    throw new AppError(status, code, message, [
      { path: 'headers', issue: 'Request headers must be an object' },
    ]);
  }

  const listHeaders = normalizeAllowedHeaderSet(listValuedHeaders, DEFAULT_LIST_VALUED_HEADERS_SET);
  const dupAllowed = normalizeAllowedHeaderSet(allowDuplicateKeys, new Set());
  for (const key of listHeaders) {
    if (SECURITY_SENSITIVE_SINGLETON_HEADERS.has(key)) {
      throw new TypeError(`listValuedHeaders cannot include security-sensitive header "${key}"`);
    }
  }
  for (const key of dupAllowed) {
    if (SECURITY_SENSITIVE_SINGLETON_HEADERS.has(key)) {
      throw new TypeError(`allowDuplicateKeys cannot include security-sensitive header "${key}"`);
    }
  }

  const rawValuesMap = new Map();
  const counts = new Map();

  function recordHeader(rawName, rawValue) {
    const name = typeof rawName === 'string' ? rawName.trim().toLowerCase() : '';
    if (!name) return;
    if (Array.isArray(rawValue)) {
      counts.set(name, (counts.get(name) ?? 0) + rawValue.length);
      const list = rawValuesMap.get(name) ?? [];
      list.push(...rawValue);
      rawValuesMap.set(name, list);
    } else if (rawValue !== undefined) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
      const list = rawValuesMap.get(name) ?? [];
      list.push(rawValue);
      rawValuesMap.set(name, list);
    }
  }

  if (Array.isArray(reqOrHeaders?.rawHeaders)) {
    const raw = reqOrHeaders.rawHeaders;
    for (let i = 0; i + 1 < raw.length; i += 2) {
      recordHeader(raw[i], raw[i + 1]);
    }
  } else {
    const sourceHeaders =
      'headers' in reqOrHeaders && reqOrHeaders.headers !== undefined
        ? reqOrHeaders.headers
        : reqOrHeaders;
    if (!isPlainObject(sourceHeaders)) {
      throw new AppError(status, code, message, [
        { path: 'headers', issue: 'Request headers must be a plain object' },
      ]);
    }
    for (const key of Object.keys(sourceHeaders)) {
      recordHeader(key, sourceHeaders[key]);
    }
  }

  const duplicateDetails = [];
  for (const [key, count] of counts.entries()) {
    if (count > 1 && !listHeaders.has(key) && !dupAllowed.has(key)) {
      const trustedHeader =
        isTrustedTopLevelField(schema, key, { caseInsensitive: true }) ||
        SECURITY_SENSITIVE_SINGLETON_HEADERS.has(key) ||
        DEFAULT_LIST_VALUED_HEADERS_SET.has(key);
      const safeHeaderPath = trustedHeader
        ? sanitizeControlText(
            `headers.${sanitizePathSegment(key, '<unrecognized_header>')}`,
            MAX_PATH_LENGTH,
            'headers',
          )
        : 'headers.<unrecognized_header>';
      duplicateDetails.push({
        path: safeHeaderPath,
        issue: 'Duplicate singleton header is not allowed',
      });
    }
  }
  if (duplicateDetails.length > 0) {
    throw new AppError(status, code, message, duplicateDetails);
  }

  const normalized = Object.create(null);
  for (const [key, vals] of rawValuesMap.entries()) {
    if (listHeaders.has(key)) {
      setSafeOwnProp(normalized, key, vals.map(String).join(', '));
    } else if (dupAllowed.has(key)) {
      // Explicitly preserve all values as an array to eliminate first/last selection ambiguity.
      setSafeOwnProp(normalized, key, [...vals]);
    } else {
      setSafeOwnProp(normalized, key, vals[0]);
    }
  }

  const result = schema.safeParse(normalized);
  if (!result.success) {
    throw new AppError(
      status,
      code,
      message,
      zodIssuesToValidationDetails(result.error, {
        fallbackPath: 'headers',
        headerPrefix: true,
        safeMessages,
        schema,
        safePaths,
        input: normalized,
      }),
    );
  }
  return result.data;
}
