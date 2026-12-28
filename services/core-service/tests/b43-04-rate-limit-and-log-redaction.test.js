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

  it('uses cinebook_safe JSON access log and suppresses unsafe native Nginx error_log', () => {
    const nginxConf = readFileSync(resolve(repoRoot, 'infra/docker/nginx.conf'), 'utf8');
    const webDockerfile = readFileSync(resolve(repoRoot, 'infra/docker/web.Dockerfile'), 'utf8');
    const activeLines = nginxConf
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, '').trim())
      .filter(Boolean);

    expect(nginxConf).toContain('log_format cinebook_safe escape=json');
    expect(activeLines.filter((line) => /^access_log\b/.test(line))).toEqual([
      'access_log /var/log/nginx/access.log cinebook_safe;',
    ]);
    expect(activeLines.filter((line) => /^error_log\b/.test(line))).toEqual([
      'error_log /dev/null crit;',
    ]);
    expect(nginxConf).not.toContain('/var/log/nginx/error.log');
    expect(nginxConf).not.toContain('$request_uri');
    expect(nginxConf).not.toContain('$query_string');
    expect(nginxConf).not.toContain('$args');
    expect(nginxConf).not.toContain('$http_referer');
    expect(nginxConf).not.toContain('$http_authorization');
    expect(nginxConf).not.toContain('$http_cookie');
    expect(nginxConf).not.toContain('$http_user_agent');
    expect(nginxConf).not.toMatch(/\$request(?![_a-z])/);
    expect(nginxConf).toContain('"$upstream_status"');
    expect(nginxConf).toContain('"$cinebook_log_request_id"');
    expect(nginxConf).toContain('map $upstream_http_x_request_id $cinebook_log_request_id');
    expect(nginxConf).toContain('default OTHER;');
    expect(nginxConf).toContain('default "";');
    expect(nginxConf).toContain('"route":"$cinebook_log_route"');
    expect(nginxConf).toContain('"method":"$cinebook_log_method"');
    expect(nginxConf).not.toContain('default $uri;');
    expect(nginxConf).toContain('location ^~ /ws/v1/');
    expect(nginxConf).toContain('location ^~ /share/movies/');
    expect(nginxConf).toContain('add_header Referrer-Policy "no-referrer" always;');
    // Core sets strict-origin-when-cross-origin on /share/movies/; Nginx must not duplicate Referrer-Policy there.
    const shareBlock = nginxConf.match(/location \^~ \/share\/movies\/ \{[\s\S]*?\}/)?.[0] ?? '';
    expect(shareBlock).not.toContain('Referrer-Policy');

    // Main-context /etc/nginx/nginx.conf override in web.Dockerfile must prevent pre-server leaks.
    expect(webDockerfile).toContain('error_log  /dev/null crit;');
    expect(webDockerfile).toContain('access_log  off;');
    expect(webDockerfile).toContain(
      'test "$(grep -Ec \'^[[:space:]]*error_log[[:space:]]+\' /etc/nginx/nginx.conf)" = 1',
    );
    expect(webDockerfile).toContain(
      'test "$(grep -Ec \'^[[:space:]]*access_log[[:space:]]+\' /etc/nginx/nginx.conf)" = 1',
    );
  });

  it('does not allow an additional access_log or error_log directive in any location', () => {
    const assertOnlyExpectedDirectives = (configuration) => {
      const directives = configuration
        .split(/\r?\n/)
        .map((line) => line.replace(/#.*$/, '').trim())
        .filter((line) => /^(?:access_log|error_log)\b/.test(line));
      expect(directives.filter((line) => line.startsWith('access_log '))).toEqual([
        'access_log /var/log/nginx/access.log cinebook_safe;',
      ]);
      expect(directives.filter((line) => line.startsWith('error_log '))).toEqual([
        'error_log /dev/null crit;',
      ]);
    };
    const nginxConf = readFileSync(resolve(repoRoot, 'infra/docker/nginx.conf'), 'utf8');
    expect(() => assertOnlyExpectedDirectives(nginxConf)).not.toThrow();
    for (const unsafe of [
      `${nginxConf}\naccess_log /var/log/nginx/access.log combined;`,
      `${nginxConf}\naccess_log /var/log/nginx/access.log main;`,
      `${nginxConf}\nerror_log /dev/stderr warn;`,
      nginxConf.replace(
        'location / {',
        'location / {\n    access_log /var/log/nginx/access.log combined;',
      ),
    ]) {
      expect(() => assertOnlyExpectedDirectives(unsafe)).toThrow();
    }
  });

  it('keeps route categories and telemetry fields allowlisted', () => {
    const assertSafeTelemetry = (configuration) => {
      const routeMap = configuration.match(
        /map\s+\$uri\s+\$cinebook_log_route\s*\{([\s\S]*?)\n\}/,
      )?.[1];
      expect(routeMap).toBeTruthy();
      expect(
        routeMap
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)[0],
      ).toBe('default OTHER;');
      expect(routeMap).not.toContain('default $uri;');
      expect(routeMap).not.toContain('$1');

      const logFormat = configuration.match(
        /log_format\s+cinebook_safe\s+escape=json([\s\S]*?);/,
      )?.[0];
      expect(logFormat).toBeTruthy();
      const fields = [...logFormat.matchAll(/"([A-Za-z][A-Za-z0-9]*)":/g)].map(
        ([, field]) => field,
      );
      expect(fields).toEqual([
        'ts',
        'source',
        'client',
        'method',
        'route',
        'protocol',
        'status',
        'bytes',
        'durationSec',
        'upstreamStatus',
        'upstreamResponseSec',
        'requestId',
      ]);
    };

    const nginxConf = readFileSync(resolve(repoRoot, 'infra/docker/nginx.conf'), 'utf8');
    expect(() => assertSafeTelemetry(nginxConf)).not.toThrow();
    expect(() =>
      assertSafeTelemetry(
        nginxConf.replace(
          /(map\s+\$uri\s+\$cinebook_log_route\s*\{[\s\S]*?default )OTHER;/,
          '$1$uri;',
        ),
      ),
    ).toThrow();
    expect(() =>
      assertSafeTelemetry(
        nginxConf.replace(
          '\'"source":"nginx",\'',
          '\'"source":"nginx",\'\n  \'"referer":"$http_referer",\'',
        ),
      ),
    ).toThrow();
  });
});
