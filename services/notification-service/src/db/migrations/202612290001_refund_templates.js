const refunds = ['BOOKING_CANCELLED', 'LATE_PAYMENT_REFUNDED'];
const original = ['VERIFY_EMAIL', 'PASSWORD_RESET', 'BOOKING_TICKETS_QR'];

async function setCodes(knex, codes) {
  await knex.raw(
    'ALTER TABLE notification_templates DROP CONSTRAINT notification_templates_code_check',
  );
  await knex.schema.alterTable('notification_templates', (table) => {
    table.check("code IN ('" + codes.join("','") + "')", [], 'notification_templates_code_check');
  });
}

export async function up(knex) {
  await setCodes(knex, [...original, ...refunds]);
}

export async function down(knex) {
  // The FK protects historical messages. Never cascade through a rollback.
  await knex('notification_templates').whereIn('code', refunds).del();
  await setCodes(knex, original);
}
