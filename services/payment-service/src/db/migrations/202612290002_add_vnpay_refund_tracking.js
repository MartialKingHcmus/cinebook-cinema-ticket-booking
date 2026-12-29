export async function up(knex) {
  await knex.schema.alterTable('payment_refunds', (table) => {
    table.timestamp('provider_requested_at', { useTz: true });
    table.timestamp('provider_next_query_at', { useTz: true });
    table.string('provider_refund_reference', 15).unique();
  });
}

export async function down(knex) {
  const tracked = await knex('payment_refunds').whereNotNull('provider_requested_at').first('id');
  if (tracked) throw new Error('Cannot remove VNPAY refund tracking while tracked refunds exist');
  await knex.schema.alterTable('payment_refunds', (table) => {
    table.dropColumns(
      'provider_requested_at',
      'provider_next_query_at',
      'provider_refund_reference',
    );
  });
}
