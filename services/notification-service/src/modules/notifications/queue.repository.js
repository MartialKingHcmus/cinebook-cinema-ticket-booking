export async function databaseTime(tx) {
  const {
    rows: [{ now }],
  } = await tx.raw('select clock_timestamp() as now');
  return now;
}
export function enqueueOnce(db, key, code, replay, prepare) {
  return db.transaction(async (tx) => {
    const existing = () =>
      tx('notification_messages')
        .where({ idempotency_key: key })
        .forShare()
        .first(
          'id',
          'payload_fingerprint',
          'fingerprint_format_version',
          'fingerprint_key_version',
        );
    const previous = await existing();
    if (previous) return replay(previous);
    const template = await tx('notification_templates').where({ code, active: true }).first();
    if (!template) return { status: 503, code: 'TEMPLATE_UNAVAILABLE' };
    const result = prepare(template, await databaseTime(tx));
    if (!result.row) return result;
    const [created] = await tx('notification_messages')
      .insert(result.row)
      .onConflict('idempotency_key')
      .ignore()
      .returning('id');
    if (created) return result.ack;
    const winner = await existing();
    return winner ? replay(winner) : { status: 503, code: 'QUEUE_UNAVAILABLE' };
  });
}
export function readStatus(db, id) {
  return db('notification_messages')
    .where({ id })
    .first('id', 'status', 'attempt_count', 'sent_at');
}
