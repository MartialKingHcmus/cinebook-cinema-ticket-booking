import { Writable } from 'node:stream';
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import * as rootContracts from '@cinebook/contracts';
import {
  DEFAULT_HEADERS_TIMEOUT_MS,
  DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
  DEFAULT_READINESS_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  applyHttpServerTimeouts,
  createLifecycleController,
  createReadinessProbe,
} from '@cinebook/contracts/lifecycle';
import { createServiceLoggerOptions } from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';
import { createDbClient } from '../src/db/client.js';
import { startServer } from '../src/server.js';

const settings = { webOrigin: 'http://localhost:5173' };

function createLogCapture(service = 'core') {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  return {
    logger: pino(createServiceLoggerOptions({ service, level: 'info' }), stream),
    raw: () => chunks.join(''),
  };
}

describe('M06.6 Core service lifecycle foundation', () => {
  it('keeps root contracts purely wire schemas and exposes lazy db/server imports', () => {
    expect(rootContracts.createReadinessProbe).toBeUndefined();
    expect(rootContracts.startServiceServer).toBeUndefined();
    expect(typeof createDbClient).toBe('function');
    expect(typeof startServer).toBe('function');
    expect(DEFAULT_READINESS_TIMEOUT_MS).toBe(2000);
    expect(DEFAULT_KEEP_ALIVE_TIMEOUT_MS).toBe(5000);
    expect(DEFAULT_HEADERS_TIMEOUT_MS).toBe(15000);
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(30000);
    expect(DEFAULT_SHUTDOWN_TIMEOUT_MS).toBe(10000);
  });

  it('fails config validation before creating DB pool or opening an HTTP socket', async () => {
    const createDbFn = vi.fn();
    const createAppFn = vi.fn();
    await expect(
      startServer({
        loadConfigFn: () => {
          throw new Error('Core environment invalid at CORE_DATABASE_URL');
        },
        createDbClientFn: createDbFn,
        createAppFn,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow('Core environment invalid');
    expect(createDbFn).not.toHaveBeenCalled();
    expect(createAppFn).not.toHaveBeenCalled();
  });

  it('returns 503 pre-init or when database client is missing and 200 /health + 503 /ready when draining', async () => {
    const nullDbRes = await request(createApp({ database: null, settings })).get('/ready');
    expect(nullDbRes.status).toBe(503);
    expect(nullDbRes.headers['cache-control']).toBe('no-store');

    const lifecycle = createLifecycleController({ service: 'core' });
    const app = createApp({ database: { raw: async () => {} }, settings, lifecycle });

    const preInitReady = await request(app).get('/ready');
    expect(preInitReady.status).toBe(503);

    lifecycle.markReady();
    const readyRes = await request(app).get('/ready');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.data).toEqual({ status: 'ready', service: 'core' });

    const shutdownDone = lifecycle.shutdown('SIGTERM');
    const drainingHealth = await request(app).get('/health');
    const drainingReady = await request(app).get('/ready');
    await shutdownDone;

    expect(drainingHealth.status).toBe(200);
    expect(drainingReady.status).toBe(503);
    expect(drainingReady.headers['cache-control']).toBe('no-store');
  });

  it('deduplicates concurrent readiness probes via single-flight and invokes Knex cancellation timeout', async () => {
    let resolveQuery;
    const timeoutCalls = [];
    const raw = vi.fn(() => ({
      timeout(ms, opts) {
        timeoutCalls.push({ ms, opts });
        return new Promise((resolve) => {
          resolveQuery = resolve;
        });
      },
    }));
    const probe = createReadinessProbe({ database: { raw }, timeoutMs: 2000 });
    const pending = Promise.all(Array.from({ length: 8 }, () => probe.check()));
    await Promise.resolve();
    expect(raw).toHaveBeenCalledTimes(1);
    expect(timeoutCalls).toEqual([{ ms: 2000, opts: { cancel: true } }]);
    resolveQuery([{ '?column?': 1 }]);
    await expect(pending).resolves.toHaveLength(8);
  });

  it('times out hung readiness probes quickly without leaking unhandled rejections', async () => {
    const raw = vi.fn(() => new Promise(() => {}));
    const app = createApp({
      database: { raw },
      settings,
      readinessTimeoutMs: 100,
    });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('validates and applies HTTP server keepAlive, headers, and request timeouts', () => {
    const mockServer = {};
    expect(() =>
      applyHttpServerTimeouts(mockServer, { keepAliveTimeoutMs: 5000, headersTimeoutMs: 5000 }),
    ).toThrow(RangeError);
    applyHttpServerTimeouts(mockServer);
    expect(mockServer.keepAliveTimeout).toBe(5000);
    expect(mockServer.headersTimeout).toBe(15000);
    expect(mockServer.requestTimeout).toBe(30000);
  });

  it('cleans up registered hooks in reverse order and destroys DB once on partial startup failure', async () => {
    const order = [];
    const destroy = vi.fn(async () => {
      order.push('db.destroy');
    });
    const capture = createLogCapture('core');

    await expect(
      startServer({
        loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
        createDbClientFn: () => ({ raw: async () => {}, destroy }),
        afterInit: ({ lifecycle }) => {
          lifecycle.registerCleanupHook('hook-1', () => order.push('hook-1'));
          lifecycle.registerCleanupHook('hook-2', () => order.push('hook-2'));
        },
        createAppFn: () => {
          throw new Error('postgresql://secret-user:supersecret@db.internal:5432/core_db');
        },
        logger: capture.logger,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow();

    expect(order).toEqual(['hook-2', 'hook-1', 'db.destroy']);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(capture.raw()).not.toContain('supersecret');
    expect(capture.raw()).not.toContain('db.internal');
  });

  it('coalesces concurrent shutdown signals cleanly within bounded shutdown deadline', async () => {
    const destroy = vi.fn(async () => {});
    const hookOrder = [];
    const capture = createLogCapture('core');

    const handle = await startServer({
      loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
      createDbClientFn: () => ({ raw: async () => {}, destroy }),
      createAppFn: createApp,
      afterInit: ({ lifecycle }) => {
        lifecycle.registerCleanupHook('first', () => hookOrder.push('first'));
        lifecycle.registerCleanupHook('second', () => hookOrder.push('second'));
      },
      logger: capture.logger,
      attachSignalHandlers: false,
    });

    expect(handle.server.keepAliveTimeout).toBe(5000);
    expect(handle.server.headersTimeout).toBe(15000);
    expect(handle.server.requestTimeout).toBe(30000);

    const [res1, res2] = await Promise.all([handle.stop('SIGINT'), handle.stop('SIGTERM')]);
    expect(res1.timedOut).toBe(false);
    expect(res2.timedOut).toBe(false);
    expect(hookOrder).toEqual(['second', 'first']);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(handle.lifecycle.getState()).toBe('stopped');
  });

  it('enforces shutdownTimeoutMs deadline when a cleanup hook stalls', async () => {
    const controller = createLifecycleController({
      service: 'core',
      database: { destroy: vi.fn(async () => {}) },
      shutdownTimeoutMs: 80,
    });
    controller.registerCleanupHook('stalled', () => new Promise(() => {}));
    controller.markReady();

    const result = await controller.shutdown('SIGTERM');
    expect(result.timedOut).toBe(true);
    expect(controller.getState()).toBe('stopped');
  });

  it('accepts callable Knex-style database functions in setDatabase and destroys once cleanly', async () => {
    const destroy = vi.fn(async () => {});
    const callableDb = Object.assign(() => {}, {
      raw: vi.fn(async () => ({ rows: [{ '?column?': 1 }] })),
      destroy,
    });
    const handle = await startServer({
      loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
      createDbClientFn: () => callableDb,
      createAppFn: createApp,
      attachSignalHandlers: false,
    });
    const readyRes = await request(handle.server).get('/ready');
    expect(readyRes.status).toBe(200);
    await handle.stop('test');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('fails closed before DB init when deferred blockers or missing/partial auth keys are set in env', async () => {
    const createDbFn = vi.fn();

    await expect(
      startServer({
        env: { ENABLE_DEFERRED_NOTIFICATION_DISPATCH: 'true' },
        loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
        createDbClientFn: createDbFn,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow(/M065-D09-01/);
    expect(createDbFn).not.toHaveBeenCalled();

    await expect(
      startServer({
        env: { ENABLE_DEFERRED_PAYMENT_WEBHOOKS: 'true' },
        loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
        createDbClientFn: createDbFn,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow(/M065-PAY-01/);
    expect(createDbFn).not.toHaveBeenCalled();

    await expect(
      startServer({
        env: { ENABLE_CORE_AUTH: 'true' },
        loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
        createDbClientFn: createDbFn,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow();
    expect(createDbFn).not.toHaveBeenCalled();

    const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
      crv: 'Ed25519',
      extractable: true,
    });
    const privPem = await exportPKCS8(privateKey);
    const pubPem = await exportSPKI(publicKey);

    await expect(
      startServer({
        env: {
          NODE_ENV: 'test',
          ENABLE_CORE_AUTH: 'true',
          JWT_ACCESS_PRIVATE_KEY: privPem,
          JWT_ACCESS_PUBLIC_KEY: pubPem,
          ENABLE_TV4_BOOKING_TICKETS: 'true',
          TICKET_QR_SECRET_V1: 'qr-secret-v1-at-least-32-characters-long',
          TICKET_QR_SECRET_V2: 'invalid-short-v2',
        },
        loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
        createDbClientFn: createDbFn,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow();
    expect(createDbFn).not.toHaveBeenCalled();
  });
});
