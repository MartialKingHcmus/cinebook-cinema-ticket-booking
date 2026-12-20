import { randomUUID } from 'node:crypto';
import knex from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as transactions from '../src/db/migrations/202612130001_create_payment_transactions_table.js';
import * as eventsAndRefunds from '../src/db/migrations/202612130002_create_payment_events_and_refunds_tables.js';
import * as deliveries from '../src/db/migrations/202612130003_create_webhook_deliveries_table.js';

const ENV_NAME = 'PAYMENT_TEST_DATABASE_URL';
const EXPECTED_DATABASE = 'cinebook_payment_test';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const connection = process.env[ENV_NAME];
const migrations = [transactions, eventsAndRefunds, deliveries];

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

function payment() {
  return {
    id: randomUUID(),
    booking_id: randomUUID(),
    booking_reference: randomUUID().slice(0, 16),
    amount_vnd: 90000,
    idempotency_key: randomUUID(),
    request_hash: 'a'.repeat(64),
    expires_at: new Date(Date.now() + 420000),
  };
}

describe.skipIf(!connection && !process.env.CI)('Payment migrations on PostgreSQL', () => {
  let db;
  let trx;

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

    trx = await db.transaction();
    const schema = 'payment_test_' + randomUUID().replaceAll('-', '');
    await trx.schema.createSchema(schema);
    await trx.raw('SET LOCAL search_path TO ??', [schema]);
    for (const migration of migrations) await migration.up(trx);
    for (const migration of [...migrations].reverse()) await migration.down(trx);
    expect(await trx('information_schema.tables').where({ table_schema: schema })).toHaveLength(0);
    for (const migration of migrations) await migration.up(trx);
  });

  afterAll(async () => {
    try {
      await trx?.rollback();
    } finally {
      await db?.destroy();
    }
  });

  // Each expected PostgreSQL violation needs its own savepoint.
  async function rejects(table, row, code = '23514') {
    await expect(trx.transaction((tx) => tx(table).insert(row))).rejects.toMatchObject({ code });
  }

  it('keeps one payment per booking and records capture even after refund', async () => {
    const row = payment();
    const [saved] = await trx('payment_transactions').insert(row).returning('*');
    expect(saved).toMatchObject({ currency: 'VND', status: 'PENDING', captured_at: null });
    for (const key of ['booking_id', 'booking_reference', 'idempotency_key']) {
      await rejects('payment_transactions', { ...payment(), [key]: row[key] }, '23505');
    }
    for (const invalid of [
      { amount_vnd: 0 },
      { currency: 'USD' },
      { expires_at: 'infinity' },
      { status: 'SUCCEEDED' },
      { status: 'REFUNDED' },
      { captured_at: new Date() },
    ]) {
      await rejects('payment_transactions', { ...payment(), ...invalid });
    }
    const captured_at = new Date();
    await trx('payment_transactions')
      .where({ id: row.id })
      .update({ status: 'SUCCEEDED', captured_at });
    const [refunded] = await trx('payment_transactions')
      .where({ id: row.id })
      .update({ status: 'REFUNDED' })
      .returning('*');
    expect(refunded.captured_at).toEqual(captured_at);
  });

  it('allows a new attempt after rejection and blocks duplicate pending or completed refunds', async () => {
    const row = payment();
    await trx('payment_transactions').insert({
      ...row,
      status: 'SUCCEEDED',
      captured_at: new Date(),
    });
    const attempt = (attempt_no) => ({
      id: randomUUID(),
      payment_id: row.id,
      attempt_no,
      amount_vnd: row.amount_vnd,
      reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      idempotency_key: randomUUID(),
      request_hash: 'b'.repeat(64),
    });
    const failed = {
      ...attempt(1),
      status: 'FAILED',
      failure_code: 'REFUND_REJECTED',
      failure_http_status: 409,
    };
    for (const invalid of [
      { failure_code: null },
      { failure_http_status: null },
      { failure_http_status: 500 },
      { status: 'PENDING' },
      { refunded_at: new Date() },
    ]) {
      await rejects('payment_refunds', { ...failed, ...invalid });
    }
    await trx('payment_refunds').insert(failed);
    await rejects('payment_refunds', attempt(1), '23505');
    await rejects(
      'payment_refunds',
      { ...attempt(2), idempotency_key: failed.idempotency_key },
      '23505',
    );
    await rejects('payment_refunds', { ...attempt(2), status: 'REFUNDED' });
    const pending = attempt(2);
    await trx('payment_refunds').insert(pending);
    await rejects('payment_refunds', attempt(3), '23505');
    await trx('payment_refunds')
      .where({ id: pending.id })
      .update({ status: 'REFUNDED', refunded_at: new Date() });
    await rejects('payment_refunds', attempt(3), '23505');
    await expect(
      trx.transaction((tx) => tx('payment_transactions').where({ id: row.id }).del()),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('links events to payments and keeps one consistent delivery per event and target', async () => {
    const row = payment();
    const event = {
      event_id: randomUUID(),
      transaction_id: row.id,
      event_type: 'PAYMENT_FAILED',
      payload: {},
    };
    const delivery = { id: randomUUID(), event_id: event.event_id };
    await rejects('payment_events', event, '23503');
    await rejects('webhook_deliveries', delivery, '23503');
    await trx('payment_transactions').insert({ ...row, status: 'FAILED' });
    await rejects('payment_events', { ...event, payload: '[]' });
    await rejects('payment_events', { ...event, event_type: 'PAYMENT_REFUNDED' });
    await trx('payment_events').insert(event);
    await rejects('payment_events', { ...event, event_id: randomUUID() }, '23505');
    for (const invalid of [
      { attempt_count: -1 },
      { next_retry_at: null },
      { delivered_at: new Date() },
      { status: 'FAILED' },
      { status: 'DELIVERED', next_retry_at: null },
    ]) {
      await rejects('webhook_deliveries', { ...delivery, ...invalid });
    }
    const [saved] = await trx('webhook_deliveries').insert(delivery).returning('*');
    expect(saved).toMatchObject({
      status: 'PENDING',
      attempt_count: 0,
      target: 'CORE_PAYMENT_EVENTS',
      next_retry_at: expect.any(Date),
    });
    await rejects('webhook_deliveries', { ...delivery, id: randomUUID() }, '23505');
    await trx('webhook_deliveries').where(delivery).update({
      status: 'DELIVERED',
      next_retry_at: null,
      delivered_at: new Date(),
      attempt_count: 1,
    });
    await expect(
      trx.transaction((tx) => tx('payment_events').where({ event_id: event.event_id }).del()),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      trx.transaction((tx) => tx('payment_transactions').where({ id: row.id }).del()),
    ).rejects.toMatchObject({ code: '23503' });
  });
});
