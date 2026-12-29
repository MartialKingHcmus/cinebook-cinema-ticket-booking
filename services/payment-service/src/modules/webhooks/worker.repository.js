export function claimDelivery(db, { backoffMs, windowMs, leaseMs }) {
  return db.transaction(async (trx) => {
    const row = await trx('webhook_deliveries')
      .where({ status: 'PENDING' })
      .where('next_retry_at', '<=', trx.raw('clock_timestamp()'))
      .orderBy('next_retry_at')
      .forUpdate()
      .skipLocked()
      .first();
    if (!row) return null;
    // Start before sampling PostgreSQL so the query and commit also spend budget.
    const sampledAt = performance.now();
    const {
      rows: [{ now }],
    } = await trx.raw('select clock_timestamp() as now');
    const deadlineMs = row.created_at.getTime() + windowMs;
    const query = trx('webhook_deliveries').where({ id: row.id });
    if (now.getTime() >= deadlineMs || row.attempt_count >= backoffMs.length + 1) {
      await query.update({
        status: 'FAILED',
        last_error_code: 'RETRY_EXHAUSTED',
        next_retry_at: null,
        updated_at: now,
      });
      return { exhausted: true };
    }
    const event = await trx('payment_events').where({ event_id: row.event_id }).first('payload');
    const attemptCount = row.attempt_count + 1;
    const leaseUntil = new Date(now.getTime() + leaseMs);
    await query.update({
      attempt_count: attemptCount,
      next_retry_at: leaseUntil,
      // A live attempt has no outcome yet. A retry has a failure code even when
      // its scheduled time happens to equal the previous lease deadline.
      last_error_code: null,
      updated_at: now,
    });
    return {
      id: row.id,
      eventId: row.event_id,
      rawBody: JSON.stringify(event.payload),
      attemptCount,
      leaseUntil,
      deadlineMs,
      sampledAt,
      now: now.getTime(),
    };
  });
}

export function finishDelivery(db, job, plan, error) {
  return db.transaction(async (tx) => {
    const claim = await tx('webhook_deliveries')
      .where({
        id: job.id,
        status: 'PENDING',
        attempt_count: job.attemptCount,
        next_retry_at: job.leaseUntil,
      })
      .whereNull('last_error_code')
      .forUpdate()
      .first('id');
    if (!claim) return 0;
    // Check the database clock after acquiring the lock, not before waiting.
    const now = tx.raw('clock_timestamp()');
    return tx('webhook_deliveries')
      .where({ id: claim.id })
      .where('next_retry_at', '>', now)
      .update({
        status: plan.status,
        next_retry_at: plan.nextRetryAt ?? null,
        delivered_at: plan.status === 'DELIVERED' ? now : null,
        last_error_code: plan.status === 'DELIVERED' ? null : (error ?? 'DELIVERY_FAILED'),
        updated_at: now,
      });
  });
}
