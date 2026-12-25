import { randomBytes, randomUUID } from 'node:crypto';
import knex from 'knex';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as templates from '../src/db/migrations/202612140001_create_notification_templates_table.js';
import * as messages from '../src/db/migrations/202612140002_create_notification_messages_table.js';
import * as attempts from '../src/db/migrations/202612140003_create_notification_attempts_table.js';
import * as retention from '../src/db/migrations/202612230001_add_notification_retention_metadata.js';
import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
import { createSmtpWorker, loadPayloadKeys } from '../src/modules/notifications/smtp-runtime.js';

const key1 = randomBytes(32).toString('base64');
const key2 = randomBytes(32).toString('base64');
const baseEnv = {
  NODE_ENV: 'test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '11025',
  SMTP_FROM: 'cinebook@example.test',
  WEB_ORIGIN: 'https://web.example.test',
  NOTIFICATION_PAYLOAD_KEYS: JSON.stringify({ 1: key1, 2: key2 }),
};

describe('loadPayloadKeys', () => {
  it('loads a valid multi-version 32-byte key ring', () => {
    const { keys } = loadPayloadKeys(JSON.stringify({ 1: key1, 2: key2 }));
    expect(keys.size).toBe(2);
    expect(keys.get(1).equals(Buffer.from(key1, 'base64'))).toBe(true);
    expect(keys.get(2).equals(Buffer.from(key2, 'base64'))).toBe(true);
  });

  it.each([
    ['empty string', ''],
    ['invalid JSON', '{not-json'],
    ['empty object', '{}'],
    ['version zero', JSON.stringify({ 0: key1 })],
    ['negative version', JSON.stringify({ '-1': key1 })],
    ['non-numeric version', JSON.stringify({ v1: key1 })],
    ['wrong decoded length', JSON.stringify({ 1: randomBytes(16).toString('base64') })],
    ['bad length string', JSON.stringify({ 1: 'not-base64' })],
  ])('rejects %s without leaking key material', (_label, raw) => {
    expect(() => loadPayloadKeys(raw)).toThrow('Invalid notification payload keys');
  });
});

describe('createSmtpWorker config validation', () => {
  const emptyDb = () => () => ({
    where: () => ({
      whereNotIn: () => ({
        first: async () => undefined,
      }),
    }),
  });

  it.each([
    ['missing SMTP_HOST', { SMTP_HOST: '' }],
    ['invalid SMTP_PORT', { SMTP_PORT: '70000' }],
    ['invalid SMTP_FROM', { SMTP_FROM: 'not-an-email' }],
    ['missing NOTIFICATION_PAYLOAD_KEYS', { NOTIFICATION_PAYLOAD_KEYS: '' }],
    ['SMTP_USER without SMTP_PASSWORD', { SMTP_USER: 'mailer', SMTP_PASSWORD: '' }],
    ['SMTP_PASSWORD without SMTP_USER', { SMTP_USER: '', SMTP_PASSWORD: 'secret_smtp_password' }],
  ])('rejects %s', async (_label, patch) => {
    await expect(createSmtpWorker(emptyDb(), { ...baseEnv, ...patch })).rejects.toThrow(
      'Invalid SMTP worker settings',
    );
  });

  it('accepts valid local Mailpit settings and authenticated SMTP settings', async () => {
    const local = await createSmtpWorker(emptyDb(), baseEnv);
    expect(local.idleMs).toBe(1000);
    expect(() => local.close()).not.toThrow();

    const authed = await createSmtpWorker(emptyDb(), {
      ...baseEnv,
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.example.test',
      SMTP_PORT: '587',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'synthetic_password_value',
      NOTIFICATION_POLL_MS: '2500',
    });
    expect(authed.idleMs).toBe(2500);
    expect(() => authed.close()).not.toThrow();
  });
});

const ENV_NAME = 'NOTIFICATION_TEST_DATABASE_URL';
const connection = process.env[ENV_NAME];
const migrations = [templates, messages, attempts, retention];

describe.skipIf(!connection && !process.env.CI)(
  'createSmtpWorker key version check on PG17',
  () => {
    let db;
    let schemaTrx;
    let trx;

    beforeAll(async () => {
      db = knex({
        client: 'pg',
        connection: { connectionString: connection, connectionTimeoutMillis: 5000 },
        pool: { min: 0, max: 2 },
      });
      schemaTrx = await db.transaction();
      const schema = 'smtp_runtime_test_' + randomUUID().replaceAll('-', '');
      await schemaTrx.schema.createSchema(schema);
      await schemaTrx.raw('SET LOCAL search_path TO ??', [schema]);
      for (const migration of migrations) await migration.up(schemaTrx);
    });

    beforeEach(async () => {
      trx = await schemaTrx.transaction();
      await seed(trx);
    });

    afterEach(async () => {
      await trx?.rollback();
    });

    afterAll(async () => {
      try {
        await schemaTrx?.rollback();
      } finally {
        await db?.destroy();
      }
    });

    it('fails fast when a QUEUED message requires a missing historical payload key version', async () => {
      const template = await trx('notification_templates')
        .where({ code: 'BOOKING_TICKETS_QR' })
        .first();
      await trx('notification_messages').insert({
        id: randomUUID(),
        template_id: template.id,
        recipient_email: 'guest@example.invalid',
        recipient_name: 'Guest',
        payload_ciphertext: randomBytes(32),
        payload_key_version: 9,
        fingerprint_key_version: 1,
        fingerprint_format_version: 1,
        payload_fingerprint: randomBytes(32).toString('hex'),
        idempotency_key: randomUUID(),
        request_id: randomUUID(),
      });
      await expect(createSmtpWorker(trx, baseEnv)).rejects.toThrow(
        'Missing queued payload key version',
      );
      const worker = await createSmtpWorker(trx, {
        ...baseEnv,
        NOTIFICATION_PAYLOAD_KEYS: JSON.stringify({ 1: key1, 9: key2 }),
      });
      expect(() => worker.close()).not.toThrow();
    });
  },
);
