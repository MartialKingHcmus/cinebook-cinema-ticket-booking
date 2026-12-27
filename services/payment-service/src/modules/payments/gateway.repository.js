// Take the lock before sampling the clock. A contender may have waited past expiry.
export function withLockedPayment(db, id, decide) {
  return db.transaction(async (trx) => {
    const payment = await trx('payment_transactions').where({ id }).forUpdate().first();
    if (!payment) return { outcome: 'NOT_FOUND' };
    const {
      rows: [{ now }],
    } = await trx.raw('select clock_timestamp() as now');
    const result = decide(payment, now);
    if (result.reconciliationCode) {
      await trx('payment_transactions').where({ id }).update({
        reconciliation_code: result.reconciliationCode,
        provider_reference: result.providerReference,
        updated_at: now,
      });
    }
    if (!result.event) return result;

    const { event } = result;
    const occurredAt = new Date(event.occurredAt);
    await trx('payment_transactions')
      .where({ id })
      .update({
        status: event.status,
        reconciliation_code: null,
        provider_reference: event.providerReference,
        captured_at: event.status === 'SUCCEEDED' ? occurredAt : null,
        updated_at: now,
      });
    await trx('payment_events').insert({
      event_id: event.eventId,
      transaction_id: id,
      event_type: event.eventType,
      occurred_at: occurredAt,
      payload: event,
    });
    await trx('webhook_deliveries').insert({
      id: trx.raw('gen_random_uuid()'),
      event_id: event.eventId,
      next_retry_at: now,
    });
    return result;
  });
}
