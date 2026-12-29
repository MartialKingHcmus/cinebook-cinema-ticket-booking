import * as openidClient from 'openid-client';
import { decodeProtectedHeader } from 'jose';
import { AppError } from '@cinebook/contracts/http-errors';
import { OIDC_SAFE_DIAGNOSTIC_CODES, validateGoogleSubject } from './oidc-security.js';

export const GOOGLE_ISSUER_URL = 'https://accounts.google.com';
export const GOOGLE_AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_ALLOWED_SCOPES = 'openid email';
export const DEFAULT_PROVIDER_TIMEOUT_MS = 5_000;
export const MAX_PROVIDER_TIMEOUT_MS = 10_000;
export const ALLOWED_ID_TOKEN_ALGS = Object.freeze(['RS256']);

const CONSUMER_GOOGLE_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackUrl(urlObj) {
  return urlObj instanceof URL && LOOPBACK_HOSTS.has(urlObj.hostname);
}

/**
 * Authoritative verified-email classification per EXT-02 identity data model.
 * Never derives application roles from `hd`.
 */
export function classifyVerifiedGoogleEmail(claims) {
  if (!claims || typeof claims !== 'object') {
    throw new AppError(403, OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED, 'Provider claims missing');
  }
  // Strict boolean check: reject string "true", false, or missing claim.
  if (claims.email_verified !== true) {
    throw new AppError(
      403,
      OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
      'Provider email is not verified',
    );
  }
  if (typeof claims.email !== 'string') {
    throw new AppError(403, OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED, 'Provider email missing');
  }
  const normalizedEmail = claims.email.trim().toLowerCase();
  const atIndex = normalizedEmail.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === normalizedEmail.length - 1) {
    throw new AppError(403, OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED, 'Provider email is invalid');
  }
  const domain = normalizedEmail.slice(atIndex + 1);
  const hostedDomain =
    typeof claims.hd === 'string' && claims.hd.trim().length > 0
      ? claims.hd.trim().toLowerCase()
      : null;

  const isAuthoritative = CONSUMER_GOOGLE_DOMAINS.has(domain) || hostedDomain !== null;
  return Object.freeze({
    email: normalizedEmail,
    emailVerified: true,
    emailAuthoritative: isAuthoritative,
    hostedDomain,
  });
}

export function createSafeOidcFetch({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('createSafeOidcFetch requires a fetch function');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > MAX_PROVIDER_TIMEOUT_MS) {
    throw new RangeError(`timeoutMs must be an integer between 200 and ${MAX_PROVIDER_TIMEOUT_MS}`);
  }

  return async function safeOidcFetch(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('oidc_timeout')), timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    try {
      return await fetchImpl(url, {
        ...options,
        redirect: 'error',
        signal,
      });
    } catch {
      // Never propagate raw fetch cause, URL, headers, or request body.
      throw new AppError(
        503,
        OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
        'Identity provider request failed',
      );
    } finally {
      clearTimeout(timer);
    }
  };
}

function mapProviderExchangeError(error) {
  if (error instanceof AppError) {
    return error;
  }
  const name = typeof error?.name === 'string' ? error.name : '';
  const code = typeof error?.code === 'string' ? error.code : '';

  if (
    name === 'AuthorizationResponseError' ||
    name === 'ResponseBodyError' ||
    code === 'OAUTH_INVALID_RESPONSE' ||
    code === 'OAUTH_RESPONSE_BODY_ERROR' ||
    code === 'OAUTH_JWT_CLAIM_COMPARISON_FAILED' ||
    code === 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED' ||
    code === 'OAUTH_SIGNATURE_VALIDATION_FAILED' ||
    code === 'OAUTH_INVALID_GRANT'
  ) {
    return new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
      'Provider authentication could not be verified',
    );
  }
  return new AppError(
    503,
    OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
    'Identity provider is unavailable',
  );
}

/**
 * EXT-02 CR-01 OIDC provider adapter pinned to openid-client@6.9.1.
 * - Does NOT register any HTTP route or mount inside app.js (gated until SEC-LOG-01 closes).
 * - Mandatory enableNonRepudiationChecks(config) before authorizationCodeGrant.
 * - Never permits skipStateCheck, never returns/persists Google access/refresh/id tokens.
 */
export function createGoogleOidcProvider({
  issuerUrl = GOOGLE_ISSUER_URL,
  expectedAuthorizationEndpoint = GOOGLE_AUTHORIZATION_ENDPOINT,
  expectedIssuer = issuerUrl,
  clientId,
  clientSecret,
  expectedAudience = clientId,
  redirectUri,
  timeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  allowedAlgs = ALLOWED_ID_TOKEN_ALGS,
  allowInsecureRequestsForTestOnly = false,
  allowLocalhostHttpCallbackForDevOnly = false,
  clock = () => new Date(),
  maxIatAgeSeconds = 600,
  maxFutureNbfSeconds = 60,
} = {}) {
  if (typeof clientId !== 'string' || clientId.trim().length === 0) {
    throw new TypeError('createGoogleOidcProvider requires clientId');
  }
  if (typeof clientSecret !== 'string' || clientSecret.trim().length === 0) {
    throw new TypeError('createGoogleOidcProvider requires clientSecret');
  }
  if (typeof redirectUri !== 'string' || redirectUri.trim().length === 0) {
    throw new TypeError('createGoogleOidcProvider requires redirectUri');
  }

  let parsedIssuer;
  let parsedRedirect;
  try {
    parsedIssuer = new URL(issuerUrl);
    parsedRedirect = new URL(redirectUri);
  } catch {
    throw new TypeError('issuerUrl and redirectUri must be valid URLs');
  }

  if (allowInsecureRequestsForTestOnly && allowLocalhostHttpCallbackForDevOnly) {
    throw new TypeError(
      'allowInsecureRequestsForTestOnly and allowLocalhostHttpCallbackForDevOnly are mutually exclusive',
    );
  }
  if (allowInsecureRequestsForTestOnly) {
    if (process.env.NODE_ENV !== 'test' || !isLoopbackUrl(parsedIssuer)) {
      throw new AppError(
        503,
        OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
        'Insecure OIDC requests are strictly forbidden outside isolated loopback tests',
      );
    }
  } else if (allowLocalhostHttpCallbackForDevOnly) {
    // Approved local development callback ONLY: Google issuer/JWKS/token exchange ALWAYS stay strict HTTPS TLS.
    if (
      process.env.NODE_ENV !== 'development' ||
      parsedIssuer.protocol !== 'https:' ||
      parsedRedirect.protocol !== 'http:' ||
      parsedRedirect.hostname !== 'localhost' ||
      parsedRedirect.pathname !== '/api/v1/auth/google/callback' ||
      parsedRedirect.username !== '' ||
      parsedRedirect.password !== '' ||
      parsedRedirect.search !== '' ||
      parsedRedirect.hash !== ''
    ) {
      throw new AppError(
        503,
        OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
        'Localhost HTTP OIDC callback is strictly restricted to NODE_ENV=development with https:// issuer and exact /api/v1/auth/google/callback path',
      );
    }
  } else if (parsedIssuer.protocol !== 'https:' || parsedRedirect.protocol !== 'https:') {
    throw new TypeError('issuerUrl and redirectUri must use https:// outside isolated tests');
  }

  const algAllowlist = new Set(allowedAlgs);
  const safeFetch = createSafeOidcFetch({ fetchImpl, timeoutMs });
  let cachedConfig = null;

  async function ensureConfig() {
    if (cachedConfig) return cachedConfig;
    try {
      const execute = allowInsecureRequestsForTestOnly
        ? [openidClient.allowInsecureRequests]
        : undefined;
      const config = await openidClient.discovery(
        parsedIssuer,
        clientId,
        clientSecret,
        openidClient.ClientSecretPost(clientSecret),
        {
          [openidClient.customFetch]: safeFetch,
          ...(execute ? { execute } : {}),
        },
      );

      const meta = config.serverMetadata();
      if (meta.authorization_endpoint !== expectedAuthorizationEndpoint) {
        throw new AppError(
          503,
          OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
          'Unexpected identity provider authorization endpoint',
        );
      }
      const supportedPkce = Array.isArray(meta.code_challenge_methods_supported)
        ? meta.code_challenge_methods_supported
        : [];
      if (!supportedPkce.includes('S256')) {
        throw new AppError(
          503,
          OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
          'Identity provider does not advertise S256 PKCE support',
        );
      }

      // CR-01 mandatory: verify application-level JWS signatures against trusted JWKS.
      openidClient.enableNonRepudiationChecks(config);
      cachedConfig = config;
      return config;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        503,
        OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
        'Identity provider discovery failed',
      );
    }
  }

  return Object.freeze({
    async initialize() {
      await ensureConfig();
      return Object.freeze({ initialized: true });
    },

    async buildAuthorizationUrl({ state, nonce, codeChallenge }) {
      if (
        typeof state !== 'string' ||
        state.length === 0 ||
        typeof nonce !== 'string' ||
        nonce.length === 0 ||
        typeof codeChallenge !== 'string' ||
        codeChallenge.length === 0
      ) {
        throw new TypeError('buildAuthorizationUrl requires state, nonce, and codeChallenge');
      }
      const config = await ensureConfig();
      return openidClient.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: GOOGLE_ALLOWED_SCOPES,
        response_type: 'code',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });
    },

    async exchangeAuthorizationCode({
      currentUrl,
      expectedState,
      expectedNonce,
      pkceCodeVerifier,
    }) {
      if (!(currentUrl instanceof URL)) {
        throw new TypeError('exchangeAuthorizationCode requires a URL instance for currentUrl');
      }
      if (
        typeof expectedState !== 'string' ||
        expectedState.length === 0 ||
        typeof expectedNonce !== 'string' ||
        expectedNonce.length === 0 ||
        typeof pkceCodeVerifier !== 'string' ||
        pkceCodeVerifier.length < 43 ||
        pkceCodeVerifier.length > 128
      ) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Missing required OIDC verification parameters',
        );
      }

      const config = await ensureConfig();
      // Always rebuild callback URL from the configured redirectUri so openid-client sends
      // the registered redirect_uri (not the placeholder http://localhost base from parseOidcCallbackQuery).
      const canonicalCallbackUrl = new URL(redirectUri);
      canonicalCallbackUrl.search = currentUrl.search;
      let tokens;
      try {
        tokens = await openidClient.authorizationCodeGrant(config, canonicalCallbackUrl, {
          expectedState,
          expectedNonce,
          pkceCodeVerifier,
          idTokenExpected: true,
        });
      } catch (error) {
        throw mapProviderExchangeError(error);
      }

      if (typeof tokens?.id_token !== 'string' || tokens.id_token.length === 0) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider did not return an ID token',
        );
      }

      let protectedHeader;
      try {
        protectedHeader = decodeProtectedHeader(tokens.id_token);
      } catch {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider ID token header is invalid',
        );
      }
      if (!protectedHeader || !algAllowlist.has(protectedHeader.alg)) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider ID token algorithm is not permitted',
        );
      }

      const claims = tokens.claims?.();
      if (!claims || typeof claims !== 'object') {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider ID token claims missing',
        );
      }

      if (claims.iss !== expectedIssuer) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider issuer mismatch',
        );
      }

      const audList = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!audList.includes(expectedAudience)) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider audience mismatch',
        );
      }
      if (audList.length > 1 && claims.azp !== clientId) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider authorized party mismatch',
        );
      }
      if (claims.azp !== undefined && claims.azp !== clientId) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider authorized party mismatch',
        );
      }

      const nowSec = Math.floor(clock().getTime() / 1000);
      if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
        throw new AppError(409, OIDC_SAFE_DIAGNOSTIC_CODES.EXPIRED, 'Provider ID token expired');
      }
      if (
        claims.nbf !== undefined &&
        (typeof claims.nbf !== 'number' || claims.nbf > nowSec + maxFutureNbfSeconds)
      ) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider ID token is not yet valid',
        );
      }
      if (typeof claims.iat !== 'number' || nowSec - claims.iat > maxIatAgeSeconds) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Provider ID token is too old',
        );
      }

      const subject = validateGoogleSubject(claims.sub);
      const emailInfo = classifyVerifiedGoogleEmail(claims);

      // Strictly discard access_token, refresh_token, and raw id_token.
      return Object.freeze({
        subject,
        email: emailInfo.email,
        emailVerified: emailInfo.emailVerified,
        emailAuthoritative: emailInfo.emailAuthoritative,
        hostedDomain: emailInfo.hostedDomain,
      });
    },
  });
}
