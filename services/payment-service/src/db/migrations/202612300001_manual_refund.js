export async function up(db) {
  await db.schema.alterTable('payment_refunds', (t) => {
    t.text('resolution_method');
    t.uuid('resolved_by');
    t.timestamp('resolved_at', { useTz: true });
    t.text('resolution_note');
    t.text('manual_reference').unique();
  });
  await db.schema.createTable('refund_review_audit', (t) => {
    t.uuid('refund_id').primary().references('id').inTable('payment_refunds');
    t.uuid('actor_id').notNullable();
    t.text('decision').notNullable();
    t.text('method').notNullable();
    t.text('note').notNullable();
    t.text('evidence');
    t.text('request_hash').notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(db.fn.now());
  });
}
export async function down(db) {
  if (
    (await db('refund_review_audit').first()) ||
    (await db('payment_refunds')
      .whereIn('resolution_method', ['MANUAL', 'MANUAL_SIMULATED'])
      .first())
  )
    throw new Error('Retain manual refund history');
  await db.schema.dropTable('refund_review_audit');
  await db.schema.alterTable('payment_refunds', (t) =>
    t.dropColumns(
      'resolution_method',
      'resolved_by',
      'resolved_at',
      'resolution_note',
      'manual_reference',
    ),
  );
}
