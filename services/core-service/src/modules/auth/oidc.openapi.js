import { z } from 'zod';
import { createSuccessResponseSchema, errorResponseSchema } from '@cinebook/contracts';
import {
  oidcCancelBodySchema,
  oidcCompleteBodySchema,
  oidcStartBodySchema,
} from './oidc.schemas.js';

const googleCapabilitiesDtoSchema = z.strictObject({
  enabled: z.boolean(),
  signupEnabled: z.boolean(),
  linkingEnabled: z.boolean(),
});

const googleStartResponseDtoSchema = z.union([
  z.strictObject({ bound: z.literal(true) }),
  z.strictObject({ authorizationUrl: z.string().url() }),
]);

const googlePreviewResponseDtoSchema = z.union([
  z.strictObject({ step: z.literal('CANCELLED') }),
  z.strictObject({
    step: z.enum(['SIGN_IN', 'CREATE', 'CONFIRM_LINK']),
    confirmationId: z.string().uuid(),
    maskedAccount: z.string().min(1).max(254),
    returnKey: z.enum(['HOME', 'MOVIES', 'PROFILE']),
    expiresIn: z.number().int().min(1).max(90),
  }),
]);

const googleCompleteLoginDtoSchema = z.strictObject({
  accessToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().min(1).max(900),
  user: z.strictObject({
    id: z.string().uuid(),
    email: z.string().email(),
    fullName: z.string().min(2).max(120),
    status: z.literal('ACTIVE'),
    roles: z.array(z.literal('customer')).length(1),
  }),
});

const googleCompleteLinkDtoSchema = z.strictObject({
  linked: z.literal(true),
  reauthenticate: z.literal(true),
});

const googleCompleteResponseDtoSchema = z.union([
  googleCompleteLoginDtoSchema,
  googleCompleteLinkDtoSchema,
]);

/**
 * Registers the 6 EXT-02 Google OIDC candidate endpoints in OpenAPI 3.1.
 * Note: routes remain unmounted by default in app.js until SEC-LOG-01 acceptance and feature activation approval.
 */
export function registerGoogleOidcOpenApi(registry) {
  const errContent = { 'application/json': { schema: errorResponseSchema } };
  const errResp = {
    description: 'Safe error envelope (no-store, no-referrer)',
    content: errContent,
  };

  registry.registerPath({
    method: 'get',
    path: '/api/v1/auth/google/capabilities',
    operationId: 'getGoogleOidcCapabilities',
    summary: 'Read effective Google OIDC feature capabilities (all default false)',
    tags: ['Auth (Google OIDC Candidate)'],
    security: [],
    responses: {
      200: {
        description:
          'Effective Google OIDC flags (Cache-Control: no-store, Referrer-Policy: no-referrer)',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(googleCapabilitiesDtoSchema),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/google/start',
    operationId: 'startGoogleOidcFlow',
    summary: 'BIND browser marker, or start Google LOGIN/LINK (8 KiB strict JSON, exact Origin)',
    tags: ['Auth (Google OIDC Candidate)'],
    security: [],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: oidcStartBodySchema } },
      },
    },
    responses: {
      200: {
        description:
          'Sets cb_oidc_browser (BIND) or cb_oidc_tx (LOGIN/LINK). Cookies: HttpOnly, SameSite=Lax, Path=/api/v1/auth, Secure on HTTPS.',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(googleStartResponseDtoSchema),
          },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
      409: errResp,
      413: errResp,
      415: errResp,
      429: errResp,
      503: errResp,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/auth/google/callback',
    operationId: 'handleGoogleOidcCallback',
    summary:
      'Top-level OAuth callback (no JSON body parsing; 303 redirect to fixed WEB_ORIGIN/auth/google/complete)',
    tags: ['Auth (Google OIDC Candidate)'],
    security: [],
    responses: {
      303: {
        description:
          'Sets cb_oidc_finish (HttpOnly, SameSite=Strict, Path=/api/v1/auth/google, max 90s). Fixed Location: WEB_ORIGIN/auth/google/complete. No query echo.',
      },
      400: {
        description: 'Minimal HTML error (no-store, no-referrer, no echoed query)',
        content: { 'text/html': { schema: z.string() } },
      },
      404: {
        description: 'Google sign-in disabled (minimal HTML)',
        content: { 'text/html': { schema: z.string() } },
      },
      429: {
        description: 'Rate limited (minimal HTML)',
        content: { 'text/html': { schema: z.string() } },
      },
      503: {
        description: 'Provider/service unavailable (minimal HTML)',
        content: { 'text/html': { schema: z.string() } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/google/preview',
    operationId: 'previewGoogleOidcOutcome',
    summary: 'Read-only preview of bound OIDC outcome (does not consume finish ticket)',
    tags: ['Auth (Google OIDC Candidate)'],
    security: [],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: z.strictObject({}) } },
      },
    },
    responses: {
      200: {
        description: 'Preview outcome (Cache-Control: no-store, Referrer-Policy: no-referrer)',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(googlePreviewResponseDtoSchema),
          },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
      409: errResp,
      413: errResp,
      415: errResp,
      429: errResp,
      503: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/google/complete',
    operationId: 'completeGoogleOidcFlow',
    summary: 'Single-use explicit completion of LOGIN (issues session) or LINK (revokes sessions)',
    tags: ['Auth (Google OIDC Candidate)'],
    security: [],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: oidcCompleteBodySchema } },
      },
    },
    responses: {
      200: {
        description:
          'LOGIN sets cb_refresh (Strict, HttpOnly, Path=/api/v1/auth) and clears tx/finish cookies. LINK revokes all sessions and clears cb_refresh/tx/finish.',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(googleCompleteResponseDtoSchema),
          },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
      409: errResp,
      413: errResp,
      415: errResp,
      429: errResp,
      503: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/google/cancel',
    operationId: 'cancelGoogleOidcFlow',
    summary: 'Cancel bound OIDC transaction and clear temporary tx/finish cookies',
    tags: ['Auth (Google OIDC Candidate)'],
    security: [],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: oidcCancelBodySchema } },
      },
    },
    responses: {
      204: { description: 'Cancelled or no active matching transaction (no-store, no-referrer)' },
      400: errResp,
      401: errResp,
      403: errResp,
      409: errResp,
      413: errResp,
      415: errResp,
      429: errResp,
    },
  });
}
