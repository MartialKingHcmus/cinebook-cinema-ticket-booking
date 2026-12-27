export async function up(knex) {
  await knex.schema.alterTable('bookings', (table) => {
    table.specificType('vnpay_checkout_ip', 'inet').nullable();
  });
}

export async function down(knex) {
  await knex.raw('lock table bookings in access exclusive mode');
  const pending = await knex('bookings').whereNotNull('vnpay_checkout_ip').first('id');
  if (pending) throw new Error('Cannot remove VNPAY checkout identity while retries are pending');
  await knex.schema.alterTable('bookings', (table) => {
    table.dropColumn('vnpay_checkout_ip');
  });
}
