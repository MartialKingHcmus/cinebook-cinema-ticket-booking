import express from 'express';
import { createApp } from '../src/app.js';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createLogger } from '../src/shared/logger.js';

it('keeps request correlation without credentials, URLs, SMTP errors or payloads', async () => {
  let output = '';
  const logger = createLogger({
    write(chunk) {
      output += chunk;
    },
  });
  logger.level = 'info';
  const internalRouter = express.Router();
  internalRouter.get('/test', (req, res) => {
    req.log.warn(
      {
        err: new Error('private-marker'),
        body: { event: 'private-marker' },
        headers: { 'x-test': 'private-marker' },
        payload: { tickets: [{ qrToken: 'private-marker' }] },
        recipientEmail: 'private-marker',
        data: { actionUrl: 'private-marker' },
      },
      'test failure',
    );
    res.status(503).end();
  });
  const app = createApp({
    logger,
    internalRouter,
    settings: { webOrigin: 'http://localhost:5173' },
  });
  const response = await request(app)
    .get('/internal/test?token=private-marker')
    .set({
      'X-Api-Key': 'private-marker',
      Authorization: 'Bearer private-marker',
      'X-Webhook-Signature': 'private-marker',
      Cookie: 'token=private-marker',
    })
    .expect(503);
  expect(output).toContain(response.headers['x-request-id']);
  expect(output).toContain('test failure');
  expect(output).toContain('"statusCode":503');
  expect(output).not.toContain('private-marker');
  expect(output).not.toContain('"stack"');
});
