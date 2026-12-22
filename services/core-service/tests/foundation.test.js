import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { createOpenApi } from '../src/shared/openapi.js';

const settings = { webOrigin: 'http://localhost:5173' };
const database = { raw: async () => [{ '?column?': 1 }] };

describe('Core foundation contracts', () => {
  it('validates and normalizes environment', () => {
    const config = loadConfig({
      CORE_DATABASE_URL: 'postgresql://core:local@localhost:5433/core_db',
      CORE_PORT: '3011',
    });
    expect(config.port).toBe(3011);
    expect(config.nodeEnv).toBe('development');
  });
  it('fails fast for a missing or non-PostgreSQL URL', () => {
    expect(() => loadConfig({})).toThrow('Core environment invalid');
    expect(() => loadConfig({ CORE_DATABASE_URL: 'https://example.com' })).toThrow(
      'PostgreSQL URL',
    );
  });
  it('serves OpenAPI 3.1 generated from Zod', async () => {
    const response = await request(createApp({ database, settings })).get('/openapi.json');
    expect(response.status).toBe(200);
    expect(response.body.openapi).toBe('3.1.0');
    expect(response.body.paths['/ready'].get.responses['503']).toBeDefined();
    expect(createOpenApi().paths['/health'].get.security).toEqual([]);
  });
  it('reports readiness after a database probe', async () => {
    const response = await request(createApp({ database, settings })).get('/ready');
    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('ready');
  });
  it('uses the standard error envelope for unknown routes', async () => {
    const response = await request(createApp({ database, settings })).get('/api/v1/missing');
    expect(response.status).toBe(404);
    expect(response.body.error).toMatchObject({ code: 'NOT_FOUND', requestId: expect.any(String) });
  });
  it('does not expose a stack trace on invalid JSON', async () => {
    const response = await request(createApp({ database, settings }))
      .post('/api/v1/missing')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(response.status).toBe(400);
    expect(response.body.error.message).toBe('Invalid request');
    expect(response.body.error.code).toBe('INVALID_REQUEST');
    expect(response.body.error.details).toEqual([]);
    expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(response.body)).not.toContain('SyntaxError');
  });
});
