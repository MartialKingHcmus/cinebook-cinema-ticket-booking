import express from 'express';
import pinoHttp from 'pino-http';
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
  const app = express();
  app.use(pinoHttp({ logger, genReqId: () => 'trace-id' }));
  app.get('/test', (req, res) => {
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
  await request(app)
    .get('/test?token=private-marker')
    .set({
      'X-Api-Key': 'private-marker',
      Authorization: 'Bearer private-marker',
      'X-Webhook-Signature': 'private-marker',
      Cookie: 'token=private-marker',
    })
    .expect(503);
  expect(output).toContain('trace-id');
  expect(output).toContain('"statusCode":503');
  expect(output).not.toContain('private-marker');
  expect(output).not.toContain('"stack"');
});
