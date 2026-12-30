import { randomBytes, randomUUID } from 'node:crypto';
import knex from 'knex';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as templates from '../src/db/migrations/202612140001_create_notification_templates_table.js';
import * as messages from '../src/db/migrations/202612140002_create_notification_messages_table.js';
import * as attempts from '../src/db/migrations/202612140003_create_notification_attempts_table.js';
import * as retention from '../src/db/migrations/202612230001_add_notification_retention_metadata.js';
import * as refundTemplates from '../src/db/migrations/202612290001_refund_templates.js';
import * as refundRejectedTemplate from '../src/db/migrations/202612300001_refund_rejected_template.js';
import * as cancellationReceivedTemplate from '../src/db/migrations/202612300002_cancellation_received_template.js';
import * as dueIndex from '../src/db/migrations/202612260002_index_notification_messages_due.js';
import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
import { createSmtpWorker } from '../src/modules/notifications/smtp-runtime.js';

const options = {
  transport: { sendMail: async () => {} },
  webOrigin: 'https://web.example.test',
  from: 'cinebook@example.test',
  schedule: { timeoutMs: 5000, leaseMs: 10000, maxAgeMs: 86400000, backoffMs: [1000] },
};
const setup = (db, entries) =>
  createSmtpWorker({ ...options, db, keys: { payload: { keys: new Map(entries) } } });
it('rejects missing or unusable decryption keys before claiming jobs', async () => {
  for (const entries of [[], [[0, randomBytes(32)]], [[1, randomBytes(31)]]])
    await expect(setup(null, entries)).rejects.toThrow(/payload key/);
});
const ENV_NAME = 'NOTIFICATION_TEST_DATABASE_URL';
const connection = process.env[ENV_NAME];
const migrations = [
  templates,
  messages,
  attempts,
  retention,
  dueIndex,
  refundTemplates,
  refundRejectedTemplate,
  cancellationReceivedTemplate,
];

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
      await expect(setup(trx, [[1, randomBytes(32)]])).rejects.toThrow(
        'Missing queued payload key version',
      );
      const run = await setup(trx, [
        [1, randomBytes(32)],
        [9, randomBytes(32)],
      ]);
      expect(typeof run).toBe('function');
    });
  },
);
