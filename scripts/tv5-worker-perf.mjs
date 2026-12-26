import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { openIsolatedTestDatabase } from '../services/core-service/tests/support/postgres-test-database.js';
import { claimDelivery } from '../services/payment-service/src/modules/webhooks/worker.repository.js';
import { claimEmail } from '../services/notification-service/src/modules/notifications/worker.repository.js';

// Reserve 100 extra parent rows for repeated delivery INSERTs, outside the 50k queue.
async function seed(db, pay) {
  if (pay) {
    await db.raw(`
      INSERT INTO payment_transactions (
        id, booking_id, booking_reference, amount_vnd, status,
        idempotency_key, request_hash, expires_at, captured_at
      )
      SELECT md5(i::text)::uuid, gen_random_uuid(), 'CBK'||i, 95000,
             CASE WHEN i % 10 = 0 THEN 'REFUNDED' ELSE 'SUCCEEDED' END,
             'p'||i, repeat('a',64), now() + interval '7 minutes', now()
      FROM generate_series(1,50100) i;

      INSERT INTO payment_events (event_id, transaction_id, event_type, payload)
      SELECT id, id, 'PAYMENT_SUCCEEDED', '{}'::jsonb FROM payment_transactions;

      INSERT INTO payment_refunds (
        id, payment_id, attempt_no, amount_vnd, reason, status,
        idempotency_key, request_hash, refunded_at
      )
      SELECT gen_random_uuid(), id, 1, 95000, 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
             'REFUNDED', 'r'||id, repeat('b',64), now()
      FROM payment_transactions WHERE status = 'REFUNDED';

      INSERT INTO webhook_deliveries (id, event_id, status, delivered_at, next_retry_at)
      SELECT md5('delivery'||i)::uuid, md5(i::text)::uuid,
             CASE WHEN i % 50 = 0 THEN 'PENDING' ELSE 'DELIVERED' END,
             CASE WHEN i % 50 <> 0 THEN now() END,
             CASE WHEN i % 50 = 0 THEN now() + (i-25025)*interval '1 minute' END
      FROM generate_series(1,50000) i
    `);
    return;
  }
  await db.raw(`
    INSERT INTO notification_templates (id, code, version, subject_template, body_template)
    VALUES (md5('t')::uuid, 'BOOKING_TICKETS_QR', 1, 'Demo', 'Demo');

    INSERT INTO notification_messages (
      id, template_id, recipient_email, recipient_name, payload_ciphertext, payload_key_version,
      payload_fingerprint, idempotency_key, request_id, status, next_retry_at, sent_at,
      terminal_at, fingerprint_key_version, fingerprint_format_version
    )
    SELECT md5('message'||i)::uuid, md5('t')::uuid, 'demo@example.test', 'Test',
           CASE WHEN i % 50 = 0 THEN repeat('a',700)::bytea END,
           CASE WHEN i % 50 = 0 THEN 1 END, repeat('a',64), 'n'||i, gen_random_uuid()::text,
           CASE WHEN i % 50 = 0 THEN 'QUEUED' ELSE 'SENT' END,
           CASE WHEN i % 50 = 0 THEN now() + (i-25025)*interval '1 minute' END,
           CASE WHEN i % 50 <> 0 THEN now() END,
           CASE WHEN i % 50 <> 0 THEN now() END, 1, 1
    FROM generate_series(1,50000) i
  `);
}

async function measure(db, query) {
  const { sql, bindings } = query.toSQL();
  const samples = [];
  for (let i = 0; i < 9; i++) {
    const tx = await db.transaction();
    try {
      const result = await tx.raw('EXPLAIN (ANALYZE, BUFFERS, WAL, FORMAT JSON) ' + sql, bindings);
      if (i >= 2) samples.push(result.rows[0]['QUERY PLAN'][0]);
    } finally {
      await tx.rollback();
    }
  }
  samples.sort((a, b) => a['Execution Time'] - b['Execution Time']);
  const plan = samples[3];
  return {
    sql,
    ms: plan['Execution Time'],
    buffers: plan.Plan['Shared Hit Blocks'] + plan.Plan['Shared Read Blocks'],
    wal: plan.Plan['WAL Bytes'],
    samples: samples.map((p) => p['Execution Time']),
    plan,
  };
}

async function workers(db, pay) {
  const policy = { leaseMs: 300000, windowMs: 3600000, maxAgeMs: 3600000, backoffMs: [1000] };
  const ids = new Set(),
    samples = [];
  const sessions = await Promise.all(
    Array.from({ length: 4 }, () => db.raw('select pg_backend_pid() pid, pg_sleep(0.1)')),
  );
  assert.equal(new Set(sessions.map((r) => r.rows[0].pid)).size, 4);
  const claim = () => (pay ? claimDelivery(db, policy) : claimEmail(db, policy));
  // Each group starts with four concurrent claims and commits a lease per job.
  for (let round = 0; round < 5; round++) {
    const start = performance.now();
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let i = 0; i < 20; i++) {
          const job = await claim();
          const id = pay ? job?.id : job?.row?.id;
          assert.ok(id && !ids.has(id), 'Missing or duplicate lease');
          ids.add(id);
        }
      }),
    );
    samples.push(performance.now() - start);
  }
  return { unique: ids.size, msPer80: samples, medianMs: [...samples].sort((a, b) => a - b)[2] };
}

async function trial(service, indexed) {
  const pay = service === 'payment';
  const table = pay ? 'webhook_deliveries' : 'notification_messages';
  const status = pay ? 'PENDING' : 'QUEUED';
  const ctx = await openIsolatedTestDatabase({
    envName: service.toUpperCase() + '_TEST_DATABASE_URL',
    expectedDatabase: 'cinebook_' + service + '_test',
    schemaPrefix: 'tv5_perf_',
  });
  try {
    const { db } = await ctx.createSchema();
    const dir = new URL('../services/' + service + '-service/src/db/migrations/', import.meta.url);
    const list = (await fs.readdir(dir)).filter((f) => f.endsWith('.js')).sort();
    const candidate = list.find((file) => file.endsWith('_index_' + table + '_due.js'));
    assert.ok(candidate);
    const migrationIndex = await import(new URL(candidate, dir));
    for (const file of list) {
      if (file === candidate) break;
      const migration = await import(new URL(file, dir));
      await db.transaction((tx) => migration.up(tx));
    }
    await seed(db, pay);
    assert.equal(Number((await db(table).count('* as total').first()).total), 50000);
    const name = table + '_due_idx';
    if (indexed) {
      const present = async () =>
        Boolean((await db.raw('select to_regclass(?) as idx', [name])).rows[0].idx);
      await db.transaction((tx) => migrationIndex.up(tx));
      assert.ok(await present());
      await db.transaction((tx) => migrationIndex.down(tx));
      assert.ok(!(await present()));
      await db.transaction((tx) => migrationIndex.up(tx));
      assert.ok(await present());
    }
    await db.raw('vacuum analyze ' + table);
    const query = () =>
      db(table)
        .where({ status })
        .where('next_retry_at', '<=', db.raw('clock_timestamp()'))
        .orderBy('next_retry_at')
        .forUpdate()
        .skipLocked()
        .first();
    const size = indexed
      ? Number((await db.raw("select pg_relation_size('" + name + "') bytes")).rows[0].bytes)
      : 0;
    const due = await measure(db, query());
    const insertion = pay
      ? db.raw(
          'insert into webhook_deliveries(id,event_id) select gen_random_uuid(),md5(i::text)::uuid from generate_series(50001,50100) i',
        )
      : db.raw(
          `INSERT INTO notification_messages (
            id, template_id, recipient_email, recipient_name, payload_ciphertext, payload_key_version,
            payload_fingerprint, idempotency_key, request_id, fingerprint_key_version, fingerprint_format_version
          )
          SELECT gen_random_uuid(), md5('t')::uuid, 'demo@example.test', 'Test',
                 repeat('b',700)::bytea, 1, repeat('b',64), 'insert'||i, gen_random_uuid()::text, 1, 1
          FROM generate_series(1,100) i`,
        );
    const ids = await db(table).where({ status }).orderBy('next_retry_at').limit(100).pluck('id');
    const done = pay ? 'DELIVERED' : 'SENT';
    const terminalIds = await db(table).where({ status: done }).limit(100).pluck('id');
    const insert = await measure(db, insertion);
    const lease = await measure(
      db,
      db(table)
        .whereIn('id', ids)
        .update({ next_retry_at: db.raw("now()+interval '1 minute'"), attempt_count: 1 }),
    );
    const complete = await measure(
      db,
      db(table)
        .whereIn('id', ids)
        .update({
          status: done,
          next_retry_at: null,
          ...(pay
            ? { delivered_at: db.fn.now() }
            : {
                sent_at: db.fn.now(),
                terminal_at: db.fn.now(),
                payload_ciphertext: null,
                payload_key_version: null,
              }),
        }),
    );
    const purge = await measure(db, db(table).whereIn('id', terminalIds).delete());
    const concurrent = await workers(db, pay);
    await db(table)
      .where({ status })
      .update({ next_retry_at: db.raw("now()+interval '1 hour'") });
    await db.raw('vacuum analyze ' + table);
    const idle = await measure(db, query());
    return { size, due, insert, lease, complete, purge, concurrent, idle };
  } finally {
    await ctx.close();
  }
}
const output = {};
for (const service of ['payment', 'notification']) {
  output[service] = {};
  for (const name of ['baseline', 'indexed']) {
    const r = await trial(service, name === 'indexed');
    output[service][name] = r;
    console.log(
      service,
      name,
      r.size,
      ...['due', 'insert', 'lease', 'complete', 'purge', 'idle'].map((k) => r[k].ms),
      r.concurrent,
    );
  }
}
await fs.mkdir('.generated', { recursive: true });
await fs.writeFile('.generated/tv5-perf.json', JSON.stringify(output, null, 2) + '\n');
