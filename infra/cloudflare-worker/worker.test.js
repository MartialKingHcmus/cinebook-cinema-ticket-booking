import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_CORE_SERVICE_ORIGIN,
  buildUpstreamRequest,
  handleRequest,
  isProxyPath,
  resolveUpstreamOrigin,
} from './worker.js';

describe('Cloudflare Worker reverse proxy', () => {
  it('routes API, WebSocket, health, readiness, and Swagger paths to upstream', () => {
    assert.equal(isProxyPath('/api/v1/movies'), true);
    assert.equal(isProxyPath('/ws/showtimes/abc'), true);
    assert.equal(isProxyPath('/health'), true);
    assert.equal(isProxyPath('/ready'), true);
    assert.equal(isProxyPath('/docs'), true);
    assert.equal(isProxyPath('/docs/swagger-ui.css'), true);
    assert.equal(isProxyPath('/openapi.json'), true);

    assert.equal(isProxyPath('/'), false);
    assert.equal(isProxyPath('/movies'), false);
    assert.equal(isProxyPath('/assets/index.js'), false);
    assert.equal(isProxyPath('/document-help'), false);
    assert.equal(isProxyPath('/api-guide'), false);
    assert.equal(isProxyPath(''), false);
  });

  it('validates CORE_SERVICE_ORIGIN strictly as an https exact origin', () => {
    assert.equal(resolveUpstreamOrigin({}), DEFAULT_CORE_SERVICE_ORIGIN);
    assert.equal(
      resolveUpstreamOrigin({ CORE_SERVICE_ORIGIN: '  https://api.example.com/  ' }),
      'https://api.example.com',
    );
    assert.throws(
      () => resolveUpstreamOrigin({ CORE_SERVICE_ORIGIN: 'http://cinebook-core.onrender.com' }),
      /https/,
    );
    assert.throws(
      () => resolveUpstreamOrigin({ CORE_SERVICE_ORIGIN: 'https://user:pass@example.com' }),
      /credentials/,
    );
    assert.throws(
      () => resolveUpstreamOrigin({ CORE_SERVICE_ORIGIN: 'https://example.com/api' }),
      /exact origin/,
    );
    assert.throws(
      () => resolveUpstreamOrigin({ CORE_SERVICE_ORIGIN: 'https://example.com?foo=bar' }),
      /exact origin/,
    );
    assert.throws(() => resolveUpstreamOrigin({ CORE_SERVICE_ORIGIN: 'not-a-url' }), /valid URL/);
  });

  it('forwards headers, query string, forwarded host/proto, and uses manual redirects', () => {
    const req = new Request('https://cinebook.example/api/v1/auth/refresh?tab=1', {
      method: 'POST',
      headers: {
        Host: 'cinebook.example',
        Cookie: 'cb_refresh=opaque-cookie',
        Origin: 'https://cinebook.example',
        Authorization: 'Bearer test-token',
        'Idempotency-Key': '11111111-1111-4111-8111-111111111111',
        'X-Hold-Token': 'hld_v1.sample',
      },
      body: JSON.stringify({ ok: true }),
    });

    const upstream = buildUpstreamRequest(req, 'https://cinebook-core.onrender.com');
    assert.equal(upstream.url, 'https://cinebook-core.onrender.com/api/v1/auth/refresh?tab=1');
    assert.equal(upstream.method, 'POST');
    assert.equal(upstream.redirect, 'manual');
    assert.equal(upstream.headers.get('host'), null);
    assert.equal(upstream.headers.get('x-forwarded-host'), 'cinebook.example');
    assert.equal(upstream.headers.get('x-forwarded-proto'), 'https');
    assert.equal(upstream.headers.get('cookie'), 'cb_refresh=opaque-cookie');
    assert.equal(upstream.headers.get('origin'), 'https://cinebook.example');
    assert.equal(upstream.headers.get('authorization'), 'Bearer test-token');
    assert.equal(upstream.headers.get('idempotency-key'), '11111111-1111-4111-8111-111111111111');
    assert.equal(upstream.headers.get('x-hold-token'), 'hld_v1.sample');
    assert.notEqual(upstream.body, null);
  });

  it('preserves WebSocket upgrade headers on GET requests', async () => {
    let capturedRequest = null;
    const fakeFetch = async (req) => {
      capturedRequest = req;
      return new Response(null, { status: 200 });
    };

    const req = new Request('https://cinebook.example/ws/showtimes/123', {
      method: 'GET',
      headers: {
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        Origin: 'https://cinebook.example',
      },
    });

    const res = await handleRequest(
      req,
      {
        CORE_SERVICE_ORIGIN: 'https://cinebook-core.onrender.com',
        ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
      },
      fakeFetch,
    );

    assert.equal(res.status, 200);
    assert.equal(capturedRequest?.url, 'https://cinebook-core.onrender.com/ws/showtimes/123');
    assert.equal(capturedRequest?.headers.get('upgrade'), 'websocket');
    assert.equal(capturedRequest?.headers.get('connection'), 'Upgrade');
    assert.equal(capturedRequest?.body, null);
  });

  it('delegates non-proxy routes directly to env.ASSETS without calling upstream', async () => {
    let assetCalled = false;
    let fetchCalled = false;

    const res = await handleRequest(
      new Request('https://cinebook.example/movies/chuyen-tau-cuoi-cung'),
      {
        CORE_SERVICE_ORIGIN: 'https://cinebook-core.onrender.com',
        ASSETS: {
          fetch: async () => {
            assetCalled = true;
            return new Response('<html>SPA</html>', {
              status: 200,
              headers: { 'content-type': 'text/html' },
            });
          },
        },
      },
      async () => {
        fetchCalled = true;
        return new Response('unexpected', { status: 500 });
      },
    );

    assert.equal(assetCalled, true);
    assert.equal(fetchCalled, false);
    assert.equal(res.status, 200);
  });

  it('fails closed with 502 JSON on invalid upstream origin', async () => {
    const errors = [];
    const originalError = console.error;
    console.error = (msg) => errors.push(msg);

    try {
      const res = await handleRequest(
        new Request('https://cinebook.example/api/v1/movies'),
        {
          CORE_SERVICE_ORIGIN: 'http://insecure.example.com',
          ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
        },
        async () => new Response('should-not-run', { status: 200 }),
      );

      assert.equal(res.status, 502);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = await res.json();
      assert.equal(body.error.code, 'UPSTREAM_MISCONFIGURED');
      assert.equal(errors.length, 1);
      const parsedLog = JSON.parse(errors[0]);
      assert.equal(parsedLog.event, 'upstream_origin_invalid');
    } finally {
      console.error = originalError;
    }
  });

  it('returns 502 JSON and logs structured error without leaking headers on fetch failure', async () => {
    const errors = [];
    const originalError = console.error;
    console.error = (msg) => errors.push(msg);

    try {
      const res = await handleRequest(
        new Request('https://cinebook.example/api/v1/bookings', {
          method: 'POST',
          headers: { Authorization: 'Bearer super-secret-token' },
          body: JSON.stringify({ holdId: '1' }),
        }),
        {
          CORE_SERVICE_ORIGIN: 'https://cinebook-core.onrender.com',
          ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
        },
        async () => {
          throw new Error('network reset');
        },
      );

      assert.equal(res.status, 502);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = await res.json();
      assert.equal(body.error.code, 'BAD_GATEWAY');
      assert.equal(errors.length, 1);
      assert.equal(errors[0].includes('super-secret-token'), false);
      const parsedLog = JSON.parse(errors[0]);
      assert.equal(parsedLog.event, 'upstream_proxy_error');
      assert.equal(parsedLog.method, 'POST');
      assert.equal(parsedLog.pathname, '/api/v1/bookings');
    } finally {
      console.error = originalError;
    }
  });
});
