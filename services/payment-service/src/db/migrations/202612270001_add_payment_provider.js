export async function up(knex) {
  await knex.schema.alterTable('payment_transactions', (table) => {
    table.string('reconciliation_code', 5).nullable();
    table.text('provider').notNullable().defaultTo('MOCK');
    table.check("provider in ('MOCK', 'VNPAY')", [], 'ck_payment_transactions_provider');
  });
}

export async function down(knex) {
  const vnpayPayment = await knex('payment_transactions').where({ provider: 'VNPAY' }).first('id');
  if (vnpayPayment) throw new Error('Cannot drop payment provider while VNPAY transactions exist');
  await knex.schema.alterTable('payment_transactions', (table) => {
    table.dropColumn('reconciliation_code');
    table.dropColumn('provider');
  });
}
