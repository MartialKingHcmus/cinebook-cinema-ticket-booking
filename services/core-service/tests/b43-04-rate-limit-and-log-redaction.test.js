import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createServiceLoggerOptions } from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';
import {
  DEFAULT_GLOBAL_RATE_LIMIT_MAX,
  DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_MS,
  MAX_ISOLATED_E2E_GLOBAL_RATE_LIMIT_MAX,
  resolveGlobalRateLimitConfig,
} from '../src/config/env.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');

describe('B43-04A global rate-limit configuration and probe exemption', () => {
  it('defaults to 120 requests per 60s when opt-in flags are unset or false', () => {
    expect(resolveGlobalRateLimitConfig({})).toEqual({
      windowMs: DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_MS,
      max: DEFAULT_GLOBAL_RATE_LIMIT_MAX,
      isOverride: false,
    });
    expect(
      resolveGlobalRateLimitConfig({
        NODE_ENV: 'production',
        CORE_ALLOW_E2E_RATE_LIMIT_BUDGET: 'false',
      }),
    ).toEqual({
      windowMs: 60_000,
      max: 120,
      isOverride: false,
    });
  });

  it('fails closed when override max is set without opt-in flag or in production', () => {
    expect(() =>
      resolveGlobalRateLimitConfig({
        NODE_ENV: 'development',
        CORE_GLOBAL_RATE_LIMIT_MAX: '400',
      }),
    ).toThrow(/CORE_ALLOW_E2E_RATE_LIMIT_BUDGET=true/);

    expect(() =>
      resolveGlobalRateLimitConfig({
        NODE_ENV: 'production',
        CORE_ALLOW_E2E_RATE_LIMIT_BUDGET: 'true',
        CORE_GLOBAL_RATE_LIMIT_MAX: '400',
      }),
    ).toThrow(/forbidden when NODE_ENV=production/);

    expect(() =>
      resolveGlobalRateLimitConfig({
        NODE_ENV: 'development',
        CORE_ALLOW_E2E_RATE_LIMIT_BUDGET: 'invalid',
      }),
    ).toThrow(/Invalid CORE_ALLOW_E2E_RATE_LIMIT_BUDGET/);
  });

  it('enforces strict finite bounds [120, 600] when opt-in E2E budget is enabled', () => {
    expect(
      resolveGlobalRateLimitConfig({
        NODE_ENV: 'development',
        CORE_ALLOW_E2E_RATE_LIMIT_BUDGET: 'true',
        CORE_GLOBAL_RATE_LIMIT_MAX: '400',
      }),
    ).toEqual({ windowMs: 60_000, max: 400, isOverride: true });

    expect(() =>
      resolveGlobalRateLimitConfig({
        NODE_ENV: 'development',
        CORE_ALLOW_E2E_RATE_LIMIT_BUDGET: 'true',
        CORE_GLOBAL_RATE_LIMIT_MAX: '119',
      }),
    ).toThrow(/between 120 and 600/);

    expect(() =>
      resolveGlobalRateLimitConfig({
        NODE_ENV: 'development',
        CORE_ALLOW_E2E_RATE_LIMIT_BUDGET: 'true',
        CORE_GLOBAL_RATE_LIMIT_MAX: String(MAX_ISOLATED_E2E_GLOBAL_RATE_LIMIT_MAX + 1),
      }),
    ).toThrow(/between 120 and 600/);
  });

  it('keeps /health and /ready exempt even after global limit returns 429 with Retry-After', async () => {
    const app = createApp({
      database: { raw: async () => ({ rows: [{ ok: 1 }] }) },
      settings: {
        webOrigin: 'http://localhost:5173',
        globalRateLimit: { windowMs: 60_000, max: 3 },
      },
    });

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app).get('/openapi.json');
      expect(res.status).toBe(200);
    }

    const throttled = await request(app).get('/openapi.json');
    expect(throttled.status).toBe(429);
    expect(throttled.headers['retry-after']).toBeTruthy();
    expect(throttled.body?.error?.code).toBe('RATE_LIMITED');

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body?.data?.status).toBe('ok');

    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body?.data?.status).toBe('ready');
  });

  it('preserves default 120 limit when globalRateLimit is omitted in settings', async () => {
    const app = createApp({
      database: { raw: async () => ({ rows: [{ ok: 1 }] }) },
      settings: { webOrigin: 'http://localhost:5173' },
    });
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers.ratelimit).toMatch(/r=119/);
  });
});

describe('SEC-LOG-01 redaction and Nginx safe logging configuration', () => {
  it('redacts OIDC/redirect canary keys while preserving err.code and requestId', () => {
    const lines = [];
    const dest = {
      write(chunk) {
        lines.push(chunk);
      },
    };
    const log = pino(createServiceLoggerOptions({ service: 'core', level: 'info' }), dest);

    log.info(
      {
        requestId: '11111111-1111-4111-8111-111111111111',
        authorizationCode: 'CANARY_AUTH_CODE',
        authorization_code: 'CANARY_AUTH_CODE_SNAKE',
        oauthState: 'CANARY_STATE',
        oidc_state: 'CANARY_OIDC_STATE',
        nonce: 'CANARY_NONCE',
        codeVerifier: 'CANARY_VERIFIER',
        idToken: 'CANARY_ID_TOKEN',
        authorizationUrl: 'https://accounts.google.com/?state=CANARY_URL_STATE',
        req: {
          headers: {
            referer: 'http://localhost:5173/verify-email?token=CANARY_REFERER_TOKEN',
          },
        },
        res: {
          headers: {
            location: 'http://localhost:5173/auth/callback?code=CANARY_LOC_CODE',
          },
        },
        err: {
          name: 'Error',
          code: 'SERVICE_UNAVAILABLE',
          error_description: 'CANARY_ERR_DESC',
        },
      },
      'sec-log-01 canary check',
    );

    expect(lines.length).toBe(1);
    const raw = lines[0];
    expect(raw).not.toContain('CANARY_');
    const parsed = JSON.parse(raw);
    expect(parsed.requestId).toBe('11111111-1111-4111-8111-111111111111');
    expect(parsed.err?.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('uses cinebook_safe access log without $request/$request_uri/$args/$http_referer', () => {
    const nginxConf = readFileSync(resolve(repoRoot, 'infra/docker/nginx.conf'), 'utf8');
    expect(nginxConf).toContain('log_format cinebook_safe');
    expect(nginxConf).toContain('access_log /var/log/nginx/access.log cinebook_safe;');
    expect(nginxConf).toContain('error_log /var/log/nginx/error.log warn;');
    expect(nginxConf).not.toContain('$request_uri');
    expect(nginxConf).not.toContain('$query_string');
    expect(nginxConf).not.toContain('$args');
    expect(nginxConf).not.toContain('$http_referer');
    expect(nginxConf).not.toMatch(/\$request(?![_a-z])/);
    expect(nginxConf).toContain('add_header Referrer-Policy "no-referrer" always;');
    // Core sets strict-origin-when-cross-origin on /share/movies/; Nginx must not duplicate Referrer-Policy there.
    const shareBlock = nginxConf.match(/location \^~ \/share\/movies\/ \{[\s\S]*?\}/)?.[0] ?? '';
    expect(shareBlock).not.toContain('Referrer-Policy');
  });
});
