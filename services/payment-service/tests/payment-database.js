import * as manualRefund from '../src/db/migrations/202612300001_manual_refund.js';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import * as transactions from '../src/db/migrations/202612130001_create_payment_transactions_table.js';
import * as eventsAndRefunds from '../src/db/migrations/202612130002_create_payment_events_and_refunds_tables.js';
import * as deliveries from '../src/db/migrations/202612130003_create_webhook_deliveries_table.js';
import * as dueIndex from '../src/db/migrations/202612260001_index_webhook_deliveries_due.js';

import * as provider from '../src/db/migrations/202612270001_add_payment_provider.js';
import * as refundTracking from '../src/db/migrations/202612290002_add_vnpay_refund_tracking.js';

const ENV_NAME = 'PAYMENT_TEST_DATABASE_URL';
const EXPECTED_DATABASE = 'cinebook_payment_test';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const connection = process.env[ENV_NAME];
const migrations = [
  transactions,
  eventsAndRefunds,
  deliveries,
  dueIndex,
  provider,
  refundTracking,
  manualRefund,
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

export function describePaymentDatabase(title, tests, { concurrentConnections = false } = {}) {
  describe.skipIf(!connection && !process.env.CI)(title, () => {
    let db;
    let trx;
    const schema = 'payment_test_' + randomUUID().replaceAll('-', '');
    let ownsCommittedSchema = false;

    beforeAll(async () => {
      const connectionString = validateConnectionUrl(connection);
      db = knex({
        client: 'pg',
        connection: { connectionString, connectionTimeoutMillis: 5000 },
        // Independent requests need a shared committed schema on separate connections.
        ...(concurrentConnections ? { searchPath: [schema] } : {}),
        pool: { min: 0, max: concurrentConnections ? 6 : 2 },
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
      await trx.schema.createSchema(schema);
      await trx.raw('SET LOCAL search_path TO ??', [schema]);
      for (const migration of migrations) await migration.up(trx);
      for (const migration of [...migrations].reverse()) await migration.down(trx);
      expect(await trx('information_schema.tables').where({ table_schema: schema })).toHaveLength(
        0,
      );
      for (const migration of migrations) await migration.up(trx);
      if (concurrentConnections) {
        await trx.commit();
        ownsCommittedSchema = true;
      }
    });

    afterAll(async () => {
      try {
        if (ownsCommittedSchema) {
          // Only the unique schema created and committed by this suite belongs to us.
          await db.schema.dropSchema(schema, true);
        } else {
          await trx?.rollback();
        }
      } finally {
        await db?.destroy();
      }
    });

    tests(() => (concurrentConnections ? db : trx));
  });
}
