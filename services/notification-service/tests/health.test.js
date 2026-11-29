import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

const settings = { webOrigin: 'http://localhost:5173' };
describe('Notification health and readiness', () => {
  it('reports process health with a request ID', async () => {
    const response = await request(createApp({ database: { raw: async () => {} }, settings })).get(
      '/health',
    );
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ status: 'ok', service: 'notification' });
    expect(response.body.meta.requestId).toBeTruthy();
  });
  it('rejects readiness when database is unavailable', async () => {
    const response = await request(
      createApp({
        database: {
          raw: async () => {
            throw new Error('offline');
          },
        },
        settings,
      }),
    ).get('/ready');
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });
});
