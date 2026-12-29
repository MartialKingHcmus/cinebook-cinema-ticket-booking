import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createSafeHttpSerializers } from '@cinebook/contracts/request-context';
import { toSafeDiagnosticError } from '@cinebook/contracts/http-errors';
import { createOidcRouter } from '../src/modules/auth/oidc.router.js';
import { createSafeOidcFetch } from '../src/modules/auth/oidc-provider.js';

function makeCanary(label) {
  return `SYN_CANARY_${label}_${randomBytes(6).toString('hex')}`;
}

function containsAnyCanary(text, canaries) {
  const haystack = String(text ?? '');
  const hits = [];
  for (const c of canaries) {
    if (haystack.includes(c) || haystack.includes(encodeURIComponent(c))) {
      hits.push(c);
    }
  }
  return hits;
}

describe('EXT-02 Group 17: sensitive-data redaction with positive scanner control (lightweight)', () => {
  it('scanner positive control detects raw and URL-encoded synthetic canaries', () => {
    const c = makeCanary('CTRL');
    expect(containsAnyCanary(`leak=${c}`, [c]).length).toBe(1);
    expect(containsAnyCanary(`leak=${encodeURIComponent(c)}`, [c]).length).toBe(1);
    expect(containsAnyCanary('clean log line', [c]).length).toBe(0);
  });

  it('callback errors, safe serializers, and provider exceptions emit zero sensitive canaries', async () => {
    const canaries = {
      code: makeCanary('CODE'),
      state: makeCanary('STATE'),
      clientSecret: makeCanary('SECRET'),
      cookie: makeCanary('COOKIE'),
      bearer: makeCanary('BEARER'),
      referer: makeCanary('REFERER'),
      password: makeCanary('PASSWORD'),
    };
    const allCanaries = Object.values(canaries);
    const logs = [];
    const serializers = createSafeHttpSerializers();

    const mockService = {
      assertTrustedOrigin() {},
      async handleCallback() {
        const err = new Error(
          `oauth failed client_secret=${canaries.clientSecret} code=${canaries.code}`,
        );
        err.status = 400;
        err.code = 'OIDC_RESTART_REQUIRED';
        err.cause = {
          headers: { Authorization: `Bearer ${canaries.bearer}`, Cookie: canaries.cookie },
          body: { password: canaries.password, state: canaries.state },
        };
        logs.push(JSON.stringify(toSafeDiagnosticError(err)));
        throw err;
      },
    };

    const app = express();
    app.use(cookieParser());
    app.use((req, _res, next) => {
      logs.push(JSON.stringify(serializers.req(req)));
      next();
    });
    app.use(
      '/api/v1/auth/google',
      createOidcRouter({
        service: mockService,
        optionalAuthenticate: () => (_req, _res, next) => next(),
        rateLimitMiddleware: false,
      }),
    );

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const url =
        `http://127.0.0.1:${addr.port}/api/v1/auth/google/callback` +
        `?state=${'a'.repeat(43)}&code=${encodeURIComponent(canaries.code)}`;
      const res = await fetch(url, {
        headers: {
          Cookie: `cb_oidc_browser=${canaries.cookie}`,
          Authorization: `Bearer ${canaries.bearer}`,
          Referer: `https://evil.example/?ref=${canaries.referer}`,
        },
      });
      const body = await res.text();
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(containsAnyCanary(body, allCanaries)).toEqual([]);
      expect(containsAnyCanary(logs.join('\n'), allCanaries)).toEqual([]);
      expect(containsAnyCanary(JSON.stringify([...res.headers.entries()]), allCanaries)).toEqual(
        [],
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('safeOidcFetch strips raw cause, URL, headers, and client_secret on provider error', async () => {
    const secret = makeCanary('FETCH_SECRET');
    const code = makeCanary('FETCH_CODE');
    const safeFetch = createSafeOidcFetch({
      timeoutMs: 500,
      fetchImpl: async () => {
        throw new Error(`network down url=https://oauth2.example?code=${code}&secret=${secret}`);
      },
    });
    let caught = null;
    try {
      await safeFetch('https://oauth2.example/token', {
        method: 'POST',
        body: `code=${code}&client_secret=${secret}`,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught?.status).toBe(503);
    expect(caught?.code).toBe('OIDC_UNAVAILABLE');
    const serialized = JSON.stringify({
      message: caught?.message,
      code: caught?.code,
      safe: toSafeDiagnosticError(caught),
      cause: caught?.cause ?? null,
    });
    expect(containsAnyCanary(serialized, [secret, code])).toEqual([]);
  });
});
