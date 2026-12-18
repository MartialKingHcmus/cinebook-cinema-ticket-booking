import { randomBytes, randomUUID } from 'node:crypto';
import knex from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as templates from '../src/db/migrations/202612140001_create_notification_templates_table.js';
import * as messages from '../src/db/migrations/202612140002_create_notification_messages_table.js';
import * as attempts from '../src/db/migrations/202612140003_create_notification_attempts_table.js';

const connection = process.env.NOTIFICATION_TEST_DATABASE_URL;
const migrations = [templates, messages, attempts];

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
    payload_fingerprint: randomBytes(32).toString('hex'),
    idempotency_key: randomUUID(),
    request_id: randomUUID(),
  };
}

describe.skipIf(!connection)('Notification migrations on PostgreSQL', () => {
  let db;
  let trx;
  const ticketTemplate = template('BOOKING_TICKETS_QR');

  beforeAll(async () => {
    const url = new URL(connection);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.search) {
      throw new Error('Use a dedicated local PostgreSQL test URL without query parameters');
    }
    db = knex({ client: 'pg', connection });
    trx = await db.transaction();
    const schema = 'notification_test_' + randomUUID().replaceAll('-', '');
    await trx.schema.createSchema(schema);
    await trx.raw('SET LOCAL search_path TO ??', [schema]);
    for (const migration of migrations) await migration.up(trx);
    for (const migration of [...migrations].reverse()) await migration.down(trx);
    expect(await trx('information_schema.tables').where({ table_schema: schema })).toHaveLength(0);
    for (const migration of migrations) await migration.up(trx);
    await trx('notification_templates').insert(ticketTemplate);
  });

  afterAll(async () => {
    await trx?.rollback();
    await db?.destroy();
  });

  // Roll back each expected violation to a savepoint so the outer transaction stays usable.
  async function rejects(table, row, code = '23514') {
    await expect(trx.transaction((tx) => tx(table).insert(row))).rejects.toMatchObject({ code });
  }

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
      const row = message(ticketTemplate.id);
      const outcome = {
        status,
        next_retry_at: null,
        payload_ciphertext: null,
        payload_key_version: null,
        sent_at: status === 'SENT' ? new Date() : null,
      };
      for (const invalid of [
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

  it('records a failed attempt and a successful retry for the same message', async () => {
    const table = 'notification_attempts';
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
