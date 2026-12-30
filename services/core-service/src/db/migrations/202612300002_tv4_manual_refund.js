export async function up(db) {
  await db.schema.alterTable('bookings', (t) => {
    t.text('refund_method');
    t.timestamp('refund_sync_at', { useTz: true });
    t.index(['refund_sync_at'], 'bookings_review_sync_due', {
      predicate: db.whereNotNull('refund_sync_at'),
    });
  });
}
export async function down(db) {
  if (await db('bookings').whereNotNull('refund_method').orWhereNotNull('refund_sync_at').first())
    throw new Error('Preserve refund decisions');
  await db.schema.alterTable('bookings', (t) => t.dropColumns('refund_method', 'refund_sync_at'));
}
