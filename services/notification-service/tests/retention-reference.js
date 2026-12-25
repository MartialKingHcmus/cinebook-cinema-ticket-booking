import { z } from 'zod';

// PG17 test fixture only. Production requires TV1-approved routines under GOV.4.
// Never grant the application or maintenance login direct DML to run this fixture.
export function retainBatch(maintenanceDb, batchSize) {
  const limit = z.int().positive().max(1000).parse(batchSize);
  return maintenanceDb.transaction(async (tx) => {
    const terminal = () =>
      tx('notification_messages')
        .whereIn('status', ['SENT', 'FAILED'])
        .orderBy('terminal_at')
        .limit(limit)
        .forUpdate()
        .skipLocked();
    const purge = await terminal()
      .where('terminal_at', '<=', tx.raw("statement_timestamp() - interval '720 hours'"))
      .pluck('id');
    const attempts = await tx('notification_attempts').whereIn('notification_id', purge).delete();
    const messages = await tx('notification_messages').whereIn('id', purge).delete();
    const redact = await terminal()
      .whereNull('pii_anonymized_at')
      .where('terminal_at', '<=', tx.raw("statement_timestamp() - interval '168 hours'"))
      .pluck('id');
    const now = tx.raw('statement_timestamp()');
    const anonymized = await tx('notification_messages')
      .whereIn('id', redact)
      .update({
        recipient_name: 'Redacted',
        recipient_email: tx.raw("'redacted+' || id::text || '@invalid.local'"),
        pii_anonymized_at: now,
        updated_at: now,
      });
    return { attempts, messages, anonymized };
  });
}
