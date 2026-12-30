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
    if (!result.insert) return { ...result, payment };
    const [row] = await trx('payment_refunds')
      .insert({
        ...result.insert,
        refunded_at: result.insert.status === 'REFUNDED' ? trx.raw('clock_timestamp()') : null,
        ...(result.insert.provider_requested_at && {
          provider_requested_at: trx.raw('clock_timestamp()'),
          provider_next_query_at: trx.raw("clock_timestamp() + interval '10 seconds'"),
        }),
      })
      .returning('*');
    if (row.status === 'REFUNDED') {
      await trx('payment_transactions')
        .where({ id: paymentId })
        .update({ status: 'REFUNDED', updated_at: row.refunded_at });
    }
    return { row, payment, created: true };
  });
}

export async function claimRefundQuery(db, refundId) {
  const [row] = await db('payment_refunds')
    .where({ id: refundId, status: 'PENDING' })
    .where('provider_next_query_at', '<=', db.raw('clock_timestamp()'))
    .update({ provider_next_query_at: db.raw("clock_timestamp() + interval '10 seconds'") })
    .returning('*');
  return row;
}

export function settleProviderRefund(db, paymentId, refundId, result) {
  return db.transaction(async (trx) => {
    await trx('payment_transactions').where({ id: paymentId }).forUpdate().first('id');
    const current = await trx('payment_refunds').where({ id: refundId }).first();
    if (
      current.status !== 'PENDING' ||
      !result.reference ||
      (current.provider_refund_reference && current.provider_refund_reference !== result.reference)
    )
      return current;

    const [row] = await trx('payment_refunds')
      .where({ id: refundId })
      .update({
        status: result.status,
        provider_refund_reference: result.reference,
        updated_at: trx.raw('clock_timestamp()'),
        ...(result.status === 'REFUNDED' && { refunded_at: result.refundedAt }),
        ...(result.status === 'FAILED' && {
          failure_code: 'REFUND_REJECTED',
          failure_http_status: 409,
        }),
      })
      .returning('*');
    if (row.status === 'REFUNDED') {
      await trx('payment_transactions')
        .where({ id: paymentId })
        .update({ status: 'REFUNDED', updated_at: trx.raw('clock_timestamp()') });
    }
    return row;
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
      'r.resolution_method',
      'r.refunded_at',
      'r.amount_vnd as refunded_vnd',
    );
}

export async function withRefundReview(db, paymentId, key, decide) {
  try {
    return await db.transaction(async (trx) => {
      const payment = await trx('payment_transactions')
        .where({ id: paymentId })
        .forUpdate()
        .first();
      const row = await trx('payment_refunds').where({ idempotency_key: key }).forUpdate().first();
      const other = await trx('payment_refunds')
        .where({ payment_id: paymentId })
        .whereNot({ idempotency_key: key })
        .whereIn('status', ['PENDING', 'REFUNDED'])
        .first();
      const audit = row && (await trx('refund_review_audit').where({ refund_id: row.id }).first());
      return decide({
        payment,
        row,
        other,
        audit,
        async save(base, fields, event) {
          const [saved] = await (
            row
              ? trx('payment_refunds').where({ id: row.id }).update(fields)
              : trx('payment_refunds').insert({ ...base, ...fields })
          ).returning('*');
          await trx('refund_review_audit').insert({ ...event, refund_id: saved.id });
          if (saved.status === 'REFUNDED')
            await trx('payment_transactions')
              .where({ id: paymentId })
              .update({ status: 'REFUNDED', updated_at: fields.updated_at });
          return saved;
        },
      });
    });
  } catch (err) {
    if (err.code === '23505') return { status: 409, code: 'IDEMPOTENCY_CONFLICT' };
    throw err;
  }
}
