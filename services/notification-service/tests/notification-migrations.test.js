import { randomBytes, randomUUID } from 'node:crypto';
import { queueCases } from './queue-cases.js';
import { mailpitCases } from './mailpit-integration.js';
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
import { httpCases } from './notification-http.js';

const ENV_NAME = 'NOTIFICATION_TEST_DATABASE_URL';
const EXPECTED_DATABASE = 'cinebook_notification_test';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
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

function validateConnectionUrl(value) {
  if (!value) {
    throw new Error(`${ENV_NAME} is required to run PostgreSQL integration tests`);
  }

  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error(`${ENV_NAME} must be a valid PostgreSQL URL`);
  }

  if (
    !['postgres:', 'postgresql:'].includes(endpoint.protocol) ||
    !LOOPBACK_HOSTS.has(endpoint.hostname) ||
    !endpoint.port ||
    endpoint.pathname !== `/${EXPECTED_DATABASE}` ||
    !endpoint.username ||
    !endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error(
      `${ENV_NAME} must use explicit credentials and port on loopback, target /${EXPECTED_DATABASE}, and have no query or fragment`,
    );
  }

  return value;
}

function safeCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
    ? ` (${error.code})`
    : '';
}

function template(code = 'VERIFY_EMAIL') {
  return {
    id: randomUUID(),
    code,
    version: 1,
    subject_template: 'Test',
    body_template: 'Test body',
  };
}

function message(templateId) {
  return {
    id: randomUUID(),
    template_id: templateId,
    recipient_email: 'test@example.invalid',
    recipient_name: 'Test',
    payload_ciphertext: randomBytes(32),
    payload_key_version: 1,
    fingerprint_key_version: 1,
    fingerprint_format_version: 1,
    payload_fingerprint: randomBytes(32).toString('hex'),
    idempotency_key: randomUUID(),
    request_id: randomUUID(),
  };
}

describe.skipIf(!connection && !process.env.CI)('Notification migrations on PostgreSQL', () => {
  let db;
  let schemaTrx;
  let trx;
  const ticketTemplate = template('BOOKING_TICKETS_QR');
  queueCases(() => trx);
  if (process.env.TV5_ISOLATED_MAILPIT === '1') mailpitCases(() => trx);

  beforeAll(async () => {
    const connectionString = validateConnectionUrl(connection);
    db = knex({
      client: 'pg',
      connection: { connectionString, connectionTimeoutMillis: 5000 },
      pool: { min: 0, max: 2 },
    });

    try {
      const {
        rows: [server],
      } = await db.raw(
        "select current_database() as db, current_setting('server_version_num')::integer as version",
      );
      if (server.db !== EXPECTED_DATABASE) {
        throw new Error(`${ENV_NAME} resolved to a different database than expected`);
      }
      if (Math.floor(server.version / 10000) !== 17) {
        throw new Error(`${ENV_NAME} must connect to PostgreSQL 17`);
      }
      const {
        rows: [publicTables],
      } = await db.raw(
        "select count(*)::integer as total from pg_tables where schemaname = 'public'",
      );
      if (publicTables.total !== 0) {
        throw new Error(`${ENV_NAME} public schema must not contain tables`);
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message.startsWith(ENV_NAME)
          ? error.message
          : `${ENV_NAME} connection or safety validation failed${safeCode(error)}`;
      throw new Error(message);
    }

    schemaTrx = await db.transaction();
    const schema = 'notification_test_' + randomUUID().replaceAll('-', '');
    await schemaTrx.schema.createSchema(schema);
    await schemaTrx.raw('SET LOCAL search_path TO ??', [schema]);
    for (const migration of migrations) await migration.up(schemaTrx);
    for (const migration of [...migrations].reverse()) await migration.down(schemaTrx);
    expect(
      await schemaTrx('information_schema.tables').where({ table_schema: schema }),
    ).toHaveLength(0);
    for (const migration of migrations) await migration.up(schemaTrx);
  });

  beforeEach(async () => {
    trx = await schemaTrx.transaction();
  });

  afterEach(async () => {
    await trx?.rollback();
  });

  it('indexes only QUEUED work by retry time in the current schema', async () => {
    const index = await trx('pg_indexes')
      .where({
        schemaname: trx.raw('current_schema()'),
        tablename: 'notification_messages',
        indexname: 'notification_messages_due_idx',
      })
      .first('indexdef');
    expect(index?.indexdef).toContain('USING btree (next_retry_at)');
    expect(index?.indexdef).toContain("WHERE (status = 'QUEUED'::text)");
  });

  httpCases(() => trx);

  afterAll(async () => {
    try {
      await schemaTrx?.rollback();
    } finally {
      await db?.destroy();
    }
  });

  // Roll back each expected violation to a savepoint so the outer transaction stays usable.
  async function rejects(table, row, code = '23514') {
    await expect(trx.transaction((tx) => tx(table).insert(row))).rejects.toMatchObject({ code });
  }

  it('seeds exactly seven active templates and preserves every row on replay', async () => {
    const read = () => trx('notification_templates').orderBy('code');
    await seed(trx);
    const rows = await read();
    expect(rows.map((row) => row.code)).toEqual([
      'BOOKING_CANCELLED',
      'BOOKING_TICKETS_QR',
      'CANCELLATION_RECEIVED',
      'LATE_PAYMENT_REFUNDED',
      'PASSWORD_RESET',
      'REFUND_REJECTED',
      'VERIFY_EMAIL',
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ active: true, version: 1 });
      expect(row.subject_template.trim()).not.toBe('');
      expect(row.body_template).toContain('{{recipientName}}');
      const fields =
        row.code === 'BOOKING_TICKETS_QR'
          ? [
              'bookingCode',
              'movieTitle',
              'cinemaName',
              'roomName',
              'showtimeStartIso',
              'seats',
              'combos',
              'totalVnd',
              'tickets',
            ]
          : ['BOOKING_CANCELLED', 'LATE_PAYMENT_REFUNDED'].includes(row.code)
            ? [
                'bookingCode',
                'movieTitle',
                'cinemaName',
                'roomName',
                'showtimeStartIso',
                'refundedAt',
                'refundedAmountVnd',
              ]
            : row.code === 'REFUND_REJECTED'
              ? [
                  'bookingCode',
                  'movieTitle',
                  'cinemaName',
                  'roomName',
                  'showtimeStartIso',
                  'rejectedAt',
                  'amountVnd',
                ]
              : row.code === 'CANCELLATION_RECEIVED'
                ? [
                    'bookingCode',
                    'movieTitle',
                    'cinemaName',
                    'roomName',
                    'showtimeStartIso',
                    'requestedAt',
                    'amountVnd',
                  ]
                : ['actionUrl', 'expiresAt'];
      for (const field of fields) expect(row.body_template).toContain(`{{${field}}}`);
      expect(row.body_template).not.toContain('qrToken');
    }
    await seed(trx);
    expect(await read()).toEqual(rows);
  });

  it('keeps a referenced version and a newer active version when seeding missing codes', async () => {
    const historical = { ...template(), active: false };
    const current = { ...template(), version: 2, active: true };
    await trx('notification_templates').insert([historical, current]);
    await trx('notification_messages').insert(message(historical.id));
    await seed(trx);
    const versions = await trx('notification_templates')
      .where({ code: historical.code })
      .orderBy('version');
    expect(versions).toMatchObject([historical, current]);
    expect(await trx('notification_templates').where({ active: true })).toHaveLength(7);
  });

  it('rolls back the seed if a disabled version cannot be inserted as active', async () => {
    const disabled = { ...template(), active: false };
    await trx('notification_templates').insert(disabled);
    await expect(seed(trx)).rejects.toThrow('No active template for VERIFY_EMAIL');
    expect(await trx('notification_templates')).toMatchObject([disabled]);
  });

  it('preserves refund history on rollback and allows rollback before delivery', async () => {
    await seed(trx);
    await cancellationReceivedTemplate.down(trx);
    await refundRejectedTemplate.down(trx);
    await refundTemplates.down(trx);
    expect(await trx('notification_templates')).toHaveLength(3);
    await refundTemplates.up(trx);
    await refundRejectedTemplate.up(trx);
    await cancellationReceivedTemplate.up(trx);
    await seed(trx);
    const { id } = await trx('notification_templates').where({ code: 'BOOKING_CANCELLED' }).first();
    await trx('notification_messages').insert(message(id));
    await expect(trx.transaction((tx) => refundTemplates.down(tx))).rejects.toMatchObject({
      code: '23503',
    });
    expect(await trx('notification_templates')).toHaveLength(7);
  });

  it('restricts deletion of a seeded template referenced by a message', async () => {
    await seed(trx);
    const { id } = await trx('notification_templates')
      .where({ code: 'BOOKING_TICKETS_QR' })
      .first();
    await trx('notification_messages').insert(message(id));
    await expect(
      trx.transaction((tx) => tx('notification_templates').where({ id }).del()),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('allows historical versions but only one active template per code', async () => {
    const table = 'notification_templates';
    await rejects(table, template('UNKNOWN'));
    await rejects(table, { ...template(), version: 0 });
    const [first] = await trx(table).insert(template()).returning('*');
    expect(first.active).toBe(true);
    await rejects(table, { ...template(), active: false }, '23505');
    const next = { ...template(), version: 2 };
    await rejects(table, next, '23505');
    await trx(table).where({ id: first.id }).update({ active: false });
    await trx(table).insert(next);
    await trx(table).insert(template('PASSWORD_RESET'));
  });

  it('requires a template, a unique idempotency key and a complete queued payload', async () => {
    const table = 'notification_messages';
    await trx('notification_templates').insert(ticketTemplate);
    const row = message(ticketTemplate.id);
    await rejects(table, message(randomUUID()), '23503');
    for (const invalid of [
      { payload_ciphertext: null },
      { payload_key_version: null },
      { payload_key_version: 0 },
      { attempt_count: -1 },
      { next_retry_at: null },
      { sent_at: new Date() },
      { status: 'PENDING' },
    ]) {
      await rejects(table, { ...row, ...invalid });
    }
    const [saved] = await trx(table).insert(row).returning('*');
    expect(saved).toMatchObject({
      status: 'QUEUED',
      attempt_count: 0,
      next_retry_at: expect.any(Date),
      sent_at: null,
      payload_ciphertext: row.payload_ciphertext,
    });
    await rejects(
      table,
      { ...message(ticketTemplate.id), idempotency_key: row.idempotency_key },
      '23505',
    );
  });

  it.each(['SENT', 'FAILED'])(
    'requires payload cleanup on %s and retains the replay key',
    async (status) => {
      const table = 'notification_messages';
      await trx('notification_templates').insert(ticketTemplate);
      const row = message(ticketTemplate.id);
      const outcome = {
        terminal_at: new Date(),
        status,
        next_retry_at: null,
        payload_ciphertext: null,
        payload_key_version: null,
        sent_at: status === 'SENT' ? new Date() : null,
      };
      for (const invalid of [
        { terminal_at: null },
        { payload_ciphertext: row.payload_ciphertext },
        { payload_key_version: 1 },
        { next_retry_at: new Date() },
        { sent_at: status === 'SENT' ? null : new Date() },
      ]) {
        await rejects(table, { ...row, ...outcome, ...invalid });
      }
      await trx(table).insert(row);
      const [saved] = await trx(table).where({ id: row.id }).update(outcome).returning('*');
      expect(saved).toMatchObject({ ...outcome, payload_fingerprint: row.payload_fingerprint });
      await rejects(table, { ...row, id: randomUUID() }, '23505');
    },
  );

  it.each(['QUEUED', 'SENT', 'FAILED'])(
    'stops before DDL on unverified legacy %s rows',
    async (status) => {
      await retention.down(trx);
      await trx('notification_templates').insert(ticketTemplate);
      const row = message(ticketTemplate.id);
      delete row.fingerprint_key_version;
      delete row.fingerprint_format_version;
      if (status !== 'QUEUED')
        Object.assign(row, {
          status,
          sent_at: status === 'SENT' ? new Date() : null,
          payload_ciphertext: null,
          payload_key_version: null,
          next_retry_at: null,
        });
      await trx('notification_messages').insert(row);
      await expect(retention.up(trx)).rejects.toThrow('N04 requires verified');
      const saved = await trx('notification_messages').first();
      expect(saved).toMatchObject(row);
      for (const key of [
        'terminal_at',
        'pii_anonymized_at',
        'fingerprint_key_version',
        'fingerprint_format_version',
      ]) {
        expect(saved).not.toHaveProperty(key);
      }
    },
  );

  it('requires explicit positive fingerprint versions and preserves metadata on unsafe rollback', async () => {
    const table = 'notification_messages';
    await trx('notification_templates').insert(ticketTemplate);
    const row = message(ticketTemplate.id);
    for (const key of ['fingerprint_key_version', 'fingerprint_format_version']) {
      await rejects(table, { ...row, [key]: null }, '23502');
      await rejects(table, { ...row, [key]: 0 });
    }
    await rejects(table, { ...row, terminal_at: new Date() });
    await rejects(table, { ...row, pii_anonymized_at: new Date() });
    await trx(table).insert(row);
    await expect(retention.down(trx)).rejects.toThrow('N04 rollback');
    expect(await trx(table).first()).toMatchObject(row);
  });

  it.each(['SENT', 'FAILED'])(
    'protects %s metadata and accepts redaction at seven days',
    async (status) => {
      const table = 'notification_messages';
      await trx('notification_templates').insert(ticketTemplate);
      const terminal = new Date('2026-10-01T00:00:00Z');
      const row = {
        ...message(ticketTemplate.id),
        status,
        terminal_at: terminal,
        payload_ciphertext: null,
        payload_key_version: null,
        next_retry_at: null,
        sent_at: status === 'SENT' ? terminal : null,
      };
      await trx(table).insert(row);
      const update = (tx, patch) => tx(table).where({ id: row.id }).update(patch);
      for (const patch of [
        { terminal_at: new Date('2026-10-02T00:00:00Z') },
        {
          status: 'QUEUED',
          terminal_at: null,
          sent_at: null,
          next_retry_at: terminal,
          payload_ciphertext: randomBytes(32),
          payload_key_version: 1,
        },
        { fingerprint_key_version: 2 },
        { fingerprint_format_version: 2 },
        { payload_fingerprint: '0'.repeat(64) },
        { pii_anonymized_at: new Date('2026-10-07T23:59:59.999Z') },
      ]) {
        await expect(trx.transaction((tx) => update(tx, patch))).rejects.toMatchObject({
          code: '23514',
        });
      }
      const redaction = {
        recipient_email: 'redacted+' + row.id + '@invalid.local',
        recipient_name: 'Redacted',
        pii_anonymized_at: new Date('2026-10-08T00:00:00Z'),
      };
      await update(trx, redaction);
      await expect(
        trx.transaction((tx) => update(tx, { pii_anonymized_at: null })),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await trx(table).first()).toMatchObject({ ...row, ...redaction });
    },
  );

  it('records a failed attempt and a successful retry for the same message', async () => {
    const table = 'notification_attempts';
    await trx('notification_templates').insert(ticketTemplate);
    const row = message(ticketTemplate.id);
    const attempt = { id: randomUUID(), notification_id: row.id, attempt_number: 1 };
    await rejects(table, attempt, '23503');
    await trx('notification_messages').insert(row);
    for (const invalid of [
      { attempt_number: 0 },
      { status: 'QUEUED' },
      { finished_at: new Date() },
      { status: 'FAILED', finished_at: new Date() },
      { status: 'SENT' },
      { status: 'SENT', finished_at: new Date(), error_code: 'SMTP_TIMEOUT' },
    ]) {
      await rejects(table, { ...attempt, ...invalid });
    }
    const [saved] = await trx(table).insert(attempt).returning('*');
    expect(saved).toMatchObject({ status: 'PENDING', finished_at: null, error_code: null });
    await trx(table).where({ id: attempt.id }).update({
      status: 'FAILED',
      finished_at: new Date(),
      error_code: 'SMTP_TIMEOUT',
    });
    await rejects(table, { ...attempt, id: randomUUID() }, '23505');
    await trx(table).insert({
      ...attempt,
      id: randomUUID(),
      attempt_number: 2,
      status: 'SENT',
      finished_at: new Date(),
    });
    await expect(
      trx.transaction((tx) => tx('notification_messages').where({ id: row.id }).del()),
    ).rejects.toMatchObject({ code: '23503' });
  });
});
