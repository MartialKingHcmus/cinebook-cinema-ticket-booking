const original = [
  'VERIFY_EMAIL',
  'PASSWORD_RESET',
  'BOOKING_TICKETS_QR',
  'BOOKING_CANCELLED',
  'LATE_PAYMENT_REFUNDED',
  'REFUND_REJECTED',
];
const added = ['CANCELLATION_RECEIVED'];

async function setCodes(knex, codes) {
  await knex.raw(
    'ALTER TABLE notification_templates DROP CONSTRAINT notification_templates_code_check',
  );
  await knex.schema.alterTable('notification_templates', (table) => {
    table.check("code IN ('" + codes.join("','") + "')", [], 'notification_templates_code_check');
  });
}

export async function up(knex) {
  await setCodes(knex, [...original, ...added]);
}

export async function down(knex) {
  // The FK protects historical messages. Never cascade through a rollback.
  await knex('notification_templates').whereIn('code', added).del();
  await setCodes(knex, original);
}
