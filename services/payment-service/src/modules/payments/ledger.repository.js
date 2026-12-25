export function insertPayment(db, row) {
  return db.transaction(async (trx) => {
    const [created] = await trx('payment_transactions')
      .insert(row)
      .onConflict()
      .ignore()
      .returning('*');
    if (created) return { created: true, payment: created };
    const payment = await trx('payment_transactions')
      .where({ idempotency_key: row.idempotency_key })
      .first();
    return { created: false, payment };
  });
}

export function findPayment(db, { paymentId, bookingReference }) {
  return db('payment_transactions')
    .where(paymentId ? { id: paymentId } : { booking_reference: bookingReference })
    .first();
}

// All refund writers lock the parent first. The simulator decision is synchronous and local.
export function recordRefund(db, paymentId, key, decide) {
  return db.transaction(async (trx) => {
    const payment = await trx('payment_transactions').where({ id: paymentId }).forUpdate().first();
    const previous = await trx('payment_refunds').where({ idempotency_key: key }).first();
    const active =
      payment &&
      (await trx('payment_refunds')
        .where({ payment_id: paymentId })
        .whereIn('status', ['PENDING', 'REFUNDED'])
        .first());
    const result = decide({ payment, previous, active });
    if (!result.insert) return result;
    const [row] = await trx('payment_refunds')
      .insert({
        ...result.insert,
        refunded_at: result.insert.status === 'REFUNDED' ? trx.raw('clock_timestamp()') : null,
      })
      .returning('*');
    if (row.status === 'REFUNDED') {
      await trx('payment_transactions')
        .where({ id: paymentId })
        .update({ status: 'REFUNDED', updated_at: row.refunded_at });
    }
    return { row };
  });
}

// A single statement sees both sides of a committed refund at the same snapshot.
export function readFacts(db, refs) {
  return db('payment_transactions as p')
    .leftJoin('payment_refunds as r', function () {
      this.on('r.payment_id', '=', 'p.id').andOnVal('r.status', '=', 'REFUNDED');
    })
    .whereIn('p.booking_reference', refs)
    .select(
      'p.booking_reference',
      'p.id',
      'p.amount_vnd',
      'p.captured_at',
      'r.id as refund_id',
      'r.refunded_at',
      'r.amount_vnd as refunded_vnd',
    );
}
