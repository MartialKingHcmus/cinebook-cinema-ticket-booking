import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createLifecycleController } from '@cinebook/contracts/lifecycle';
import { createApp } from '../src/app.js';
import { createDbClient } from '../src/db/client.js';
import { startServer } from '../src/server.js';

const settings = { webOrigin: 'http://localhost:5173' };

describe('M06.6 Notification service lifecycle foundation', () => {
  it('exposes lazy db/server imports and validates config before DB/listen', async () => {
    const createDbFn = vi.fn();
    expect(typeof createDbClient).toBe('function');
    await expect(
      startServer({
        loadConfigFn: () => {
          throw new Error('Notification environment invalid at NOTIFICATION_DATABASE_URL');
        },
        createDbClientFn: createDbFn,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow('Notification environment invalid');
    expect(createDbFn).not.toHaveBeenCalled();
  });

  it('rejects readiness pre-init and while draining while keeping /health 200', async () => {
    const lifecycle = createLifecycleController({ service: 'notification' });
    const app = createApp({ database: { raw: async () => {} }, settings, lifecycle });
    expect((await request(app).get('/ready')).status).toBe(503);

    lifecycle.markReady();
    expect((await request(app).get('/ready')).status).toBe(200);

    const stop = lifecycle.shutdown('SIGINT');
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/ready')).status).toBe(503);
    await stop;
  });

  it('times out hung /ready DB probes cleanly with 503 no-store', async () => {
    const app = createApp({
      database: { raw: () => new Promise(() => {}) },
      settings,
      readinessTimeoutMs: 100,
    });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('runs cleanup hooks in reverse order, destroys DB once, and sets HTTP server timeouts', async () => {
    const events = [];
    const destroy = vi.fn(async () => events.push('db.destroy'));
    const handle = await startServer({
      loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
      createDbClientFn: () => ({ raw: async () => {}, destroy }),
      createAppFn: createApp,
      afterInit: ({ lifecycle }) => {
        lifecycle.registerCleanupHook('h1', () => events.push('h1'));
        lifecycle.registerCleanupHook('h2', () => events.push('h2'));
      },
      attachSignalHandlers: false,
    });
    expect(handle.server.keepAliveTimeout).toBe(5000);
    expect(handle.server.headersTimeout).toBe(15000);
    expect(handle.server.requestTimeout).toBe(30000);
    await Promise.all([handle.stop('SIGINT'), handle.stop('SIGTERM')]);
    expect(events).toEqual(['h2', 'h1', 'db.destroy']);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('fails closed before DB creation when deferred notification dispatch flag is enabled (M065-D09-01)', async () => {
    const createDbFn = vi.fn();
    await expect(
      startServer({
        env: { ENABLE_DEFERRED_NOTIFICATION_DISPATCH: '1' },
        loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
        createDbClientFn: createDbFn,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow(/M065-D09-01/);
    expect(createDbFn).not.toHaveBeenCalled();
  });
});
