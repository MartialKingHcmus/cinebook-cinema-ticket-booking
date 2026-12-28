import { z } from 'zod';
import { apiRequest } from '../../lib/api-client.js';
import { authResponseSchema } from './auth.schemas.js';

export const GOOGLE_AUTHORIZATION_ORIGIN = 'https://accounts.google.com';
export const GOOGLE_AUTHORIZATION_PATHNAME = '/o/oauth2/v2/auth';

export const RETURN_PATH_BY_KEY = Object.freeze({
  HOME: '/',
  MOVIES: '/movies',
  PROFILE: '/profile',
});

export const googleCapabilitiesSchema = z.strictObject({
  enabled: z.boolean(),
  signupEnabled: z.boolean(),
  linkingEnabled: z.boolean(),
});

export const googleBindResponseSchema = z.strictObject({
  bound: z.literal(true),
});

export const googleStartResponseSchema = z.strictObject({
  authorizationUrl: z.string().min(1),
});

export const googlePreviewResponseSchema = z.union([
  z.strictObject({
    step: z.literal('CANCELLED'),
  }),
  z.strictObject({
    step: z.enum(['SIGN_IN', 'CREATE', 'CONFIRM_LINK']),
    confirmationId: z.uuid(),
    maskedAccount: z.string().min(1).max(254),
    returnKey: z.enum(['HOME', 'MOVIES', 'PROFILE']),
    expiresIn: z.number().int().min(1).max(90),
  }),
]);

export const googleLinkCompleteResponseSchema = z.strictObject({
  linked: z.literal(true),
  reauthenticate: z.literal(true),
});

export function validateGoogleAuthorizationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    throw new TypeError('Invalid Google authorization URL.');
  }
  const parsed = new URL(rawUrl);
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== GOOGLE_AUTHORIZATION_ORIGIN ||
    parsed.pathname !== GOOGLE_AUTHORIZATION_PATHNAME ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    throw new TypeError('Untrusted Google authorization endpoint.');
  }
  return parsed.toString();
}

function dataOf(response) {
  if (!response || typeof response !== 'object' || !('data' in response)) {
    throw new TypeError('Google auth API returned an invalid envelope.');
  }
  return response.data;
}

function parseDto(schema, value, endpoint) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError(`Google auth endpoint ${endpoint} returned an invalid DTO.`);
  }
  return parsed.data;
}

function oidcRequest(path, method = 'GET', { body, accessToken, signal } = {}) {
  return apiRequest(path, {
    method,
    ...(body === undefined ? {} : { body }),
    ...(accessToken ? { accessToken } : {}),
    ...(signal ? { signal } : {}),
    credentials: 'include',
    cache: 'no-store',
  });
}

export const googleOidcApi = {
  async getCapabilities({ signal } = {}) {
    try {
      return parseDto(
        googleCapabilitiesSchema,
        dataOf(await oidcRequest('/auth/google/capabilities', 'GET', { signal })),
        '/auth/google/capabilities',
      );
    } catch {
      // Fail closed: hide Google auth entry if capabilities cannot be verified.
      return { enabled: false, signupEnabled: false, linkingEnabled: false };
    }
  },

  async bind({ accessToken, signal } = {}) {
    return parseDto(
      googleBindResponseSchema,
      dataOf(
        await oidcRequest('/auth/google/start', 'POST', {
          body: { intent: 'BIND' },
          accessToken,
          signal,
        }),
      ),
      '/auth/google/start (BIND)',
    );
  },

  async startLogin(returnKey = 'HOME', { signal } = {}) {
    const safeKey = Object.hasOwn(RETURN_PATH_BY_KEY, returnKey) ? returnKey : 'HOME';
    const data = parseDto(
      googleStartResponseSchema,
      dataOf(
        await oidcRequest('/auth/google/start', 'POST', {
          body: { intent: 'LOGIN', returnKey: safeKey },
          signal,
        }),
      ),
      '/auth/google/start (LOGIN)',
    );
    return { authorizationUrl: validateGoogleAuthorizationUrl(data.authorizationUrl) };
  },

  async startLink(currentPassword, accessToken, { signal } = {}) {
    const data = parseDto(
      googleStartResponseSchema,
      dataOf(
        await oidcRequest('/auth/google/start', 'POST', {
          body: { intent: 'LINK', currentPassword },
          accessToken,
          signal,
        }),
      ),
      '/auth/google/start (LINK)',
    );
    return { authorizationUrl: validateGoogleAuthorizationUrl(data.authorizationUrl) };
  },

  async preview(accessToken, { signal } = {}) {
    return parseDto(
      googlePreviewResponseSchema,
      dataOf(
        await oidcRequest('/auth/google/preview', 'POST', {
          body: {},
          accessToken,
          signal,
        }),
      ),
      '/auth/google/preview',
    );
  },

  async completeLogin(confirmationId, { signal } = {}) {
    return parseDto(
      authResponseSchema,
      dataOf(
        await oidcRequest('/auth/google/complete', 'POST', {
          body: { confirmationId, confirm: true },
          signal,
        }),
      ),
      '/auth/google/complete (LOGIN)',
    );
  },

  async completeLink(confirmationId, accessToken, { signal } = {}) {
    return parseDto(
      googleLinkCompleteResponseSchema,
      dataOf(
        await oidcRequest('/auth/google/complete', 'POST', {
          body: { confirmationId, confirm: true },
          accessToken,
          signal,
        }),
      ),
      '/auth/google/complete (LINK)',
    );
  },

  async cancel(confirmationId = null, accessToken, { signal } = {}) {
    await oidcRequest('/auth/google/cancel', 'POST', {
      body: confirmationId ? { confirmationId } : {},
      accessToken,
      signal,
    });
  },
};
