import { z } from 'zod';
import { AppError } from '@cinebook/contracts/http-errors';

export const OIDC_MAX_POST_BODY_BYTES = 8192;
export const OIDC_MAX_CALLBACK_URL_BYTES = 8192;
export const OIDC_RETURN_KEYS = Object.freeze(['HOME', 'MOVIES', 'PROFILE']);
export const OIDC_RETURN_PATHS = Object.freeze({
  HOME: '/',
  MOVIES: '/movies',
  PROFILE: '/profile',
});

const STATE_BASE64URL_43_REGEX = /^[A-Za-z0-9_-]{43}$/;
const ALLOWED_CALLBACK_PARAMS = new Set([
  'state',
  'code',
  'error',
  'scope',
  'authuser',
  'prompt',
  'hd',
  'iss',
  'error_description',
  'error_uri',
]);

export const oidcBindBodySchema = z.strictObject({
  intent: z.literal('BIND'),
});

export const oidcLoginStartBodySchema = z.strictObject({
  intent: z.literal('LOGIN'),
  returnKey: z.enum(OIDC_RETURN_KEYS),
});

export const oidcLinkStartBodySchema = z.strictObject({
  intent: z.literal('LINK'),
  // Password must never be trimmed.
  currentPassword: z.string().min(1).max(72),
});

export const oidcStartBodySchema = z.discriminatedUnion('intent', [
  oidcBindBodySchema,
  oidcLoginStartBodySchema,
  oidcLinkStartBodySchema,
]);

export const oidcPreviewBodySchema = z.strictObject({});

export const oidcCompleteBodySchema = z.strictObject({
  confirmationId: z.string().uuid(),
  confirm: z.literal(true),
});

export const oidcCancelBodySchema = z.union([
  z.strictObject({ confirmationId: z.string().uuid() }),
  z.strictObject({}),
]);

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * RFC 8259 duplicate-key detector run on raw UTF-8 JSON text BEFORE JSON.parse.
 * Fails closed (returns true) on any duplicate key at any nesting level or syntax anomaly.
 */
export function hasDuplicateJsonKeys(rawText) {
  if (typeof rawText !== 'string') return true;
  let i = 0;
  const len = rawText.length;

  const skipWs = () => {
    while (i < len) {
      const c = rawText.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        i += 1;
      } else {
        break;
      }
    }
  };

  const parseString = () => {
    if (rawText[i] !== '"') throw new Error('expected_string');
    const start = i;
    i += 1;
    while (i < len) {
      const ch = rawText[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return JSON.parse(rawText.slice(start, i));
      }
      i += 1;
    }
    throw new Error('unterminated_string');
  };

  const parseValue = () => {
    skipWs();
    if (i >= len) throw new Error('unexpected_eof');
    const ch = rawText[i];
    if (ch === '{') {
      i += 1;
      skipWs();
      const seen = new Set();
      if (rawText[i] === '}') {
        i += 1;
        return;
      }
      while (i < len) {
        skipWs();
        const key = parseString();
        if (seen.has(key)) throw new Error('duplicate_key');
        seen.add(key);
        skipWs();
        if (rawText[i] !== ':') throw new Error('expected_colon');
        i += 1;
        parseValue();
        skipWs();
        if (rawText[i] === ',') {
          i += 1;
          continue;
        }
        if (rawText[i] === '}') {
          i += 1;
          return;
        }
        throw new Error('expected_obj_delim');
      }
      throw new Error('unterminated_object');
    }
    if (ch === '[') {
      i += 1;
      skipWs();
      if (rawText[i] === ']') {
        i += 1;
        return;
      }
      while (i < len) {
        parseValue();
        skipWs();
        if (rawText[i] === ',') {
          i += 1;
          continue;
        }
        if (rawText[i] === ']') {
          i += 1;
          return;
        }
        throw new Error('expected_arr_delim');
      }
      throw new Error('unterminated_array');
    }
    if (ch === '"') {
      parseString();
      return;
    }
    // Primitive token (number, true, false, null)
    while (i < len && !',]} \t\r\n'.includes(rawText[i])) {
      i += 1;
    }
  };

  try {
    parseValue();
    skipWs();
    return i !== len;
  } catch {
    return true;
  }
}

export function parseOidcBody(schema, body) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid Google authentication request');
  }
  return parsed.data;
}

export function parseOidcCallbackQuery(
  rawOriginalUrl,
  expectedIssuer = 'https://accounts.google.com',
) {
  if (
    typeof rawOriginalUrl !== 'string' ||
    Buffer.byteLength(rawOriginalUrl, 'utf8') > OIDC_MAX_CALLBACK_URL_BYTES
  ) {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawOriginalUrl, 'http://localhost');
  } catch {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
  }

  const keysSeen = new Set();
  for (const [key, value] of parsedUrl.searchParams.entries()) {
    if (!ALLOWED_CALLBACK_PARAMS.has(key) || keysSeen.has(key)) {
      throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
    }
    if (hasControlChars(value) || value.length === 0) {
      throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
    }
    keysSeen.add(key);
  }

  const state = parsedUrl.searchParams.get('state');
  const code = parsedUrl.searchParams.get('code');
  const error = parsedUrl.searchParams.get('error');
  const iss = parsedUrl.searchParams.get('iss');

  if (!state || !STATE_BASE64URL_43_REGEX.test(state)) {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
  }
  if ((code === null && error === null) || (code !== null && error !== null)) {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
  }
  if (code !== null && (code.length < 1 || code.length > 4096)) {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
  }
  if (error !== null && (error.length < 1 || error.length > 128)) {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
  }
  if (iss !== null && iss !== expectedIssuer) {
    throw new AppError(400, 'OIDC_INVALID_REQUEST', 'Invalid callback request');
  }

  return Object.freeze({
    state,
    code,
    error,
    iss,
    callbackUrl: parsedUrl,
  });
}

export function maskEmailForPreview(email) {
  if (typeof email !== 'string') return '***';
  const clean = email.trim().toLowerCase();
  const at = clean.lastIndexOf('@');
  if (at <= 0 || at === clean.length - 1) return '***';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const visibleLocal = local.length <= 2 ? local[0] : local.slice(0, 2);
  const dot = domain.lastIndexOf('.');
  if (dot <= 0) {
    return `${visibleLocal}***@${domain[0]}***`.slice(0, 254);
  }
  const host = domain.slice(0, dot);
  const tld = domain.slice(dot);
  return `${visibleLocal}***@${host[0]}***${tld}`.slice(0, 254);
}
