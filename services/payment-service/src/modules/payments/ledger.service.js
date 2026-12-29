import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as schema from './ledger.schema.js';
import {
  claimRefundQuery,
  insertPayment,
  findPayment,
  recordRefund,
  readFacts,
  settleProviderRefund,
} from './ledger.repository.js';

import { buildVnpayCheckoutUrl, VNPAY_MIN_VND } from './vnpay.js';
import { requestVnpayRefund } from './vnpay-refund.js';

const conflict = { status: 409, code: 'IDEMPOTENCY_CONFLICT' };
const missing = { status: 404, code: 'PAYMENT_NOT_FOUND' };
// Hash only the validated, flat request fields, independently of JSON property order.
function fingerprint(data) {
  return createHash('sha256')
    .update(JSON.stringify(data, Object.keys(data).sort()))
    .digest('hex');
}

function snapshot(row) {
  return {
    paymentId: row.id,
    bookingReference: row.booking_reference,
    amountVnd: row.amount_vnd,
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

export async function createPayment(db, input, key, webOrigin, vnpay) {
  const body = schema.creation.parse(input);
  const idempotencyKey = z.literal('payment:booking:' + body.bookingId).parse(key);
  if (body.provider === 'VNPAY') {
    if (!vnpay) return { status: 503, code: 'SERVICE_UNAVAILABLE' };
    if (body.amountVnd < VNPAY_MIN_VND)
      return {
        status: 422,
        code: 'VALIDATION_ERROR',
        details: [{ path: 'amountVnd', issue: 'Below VNPAY minimum amount' }],
      };
    if (Date.parse(body.expiresAt) <= Date.now()) return { status: 409, code: 'PAYMENT_EXPIRED' };
  }
  const origin = new URL(webOrigin);
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    ![origin.origin, origin.origin + '/'].includes(webOrigin)
  )
    throw new TypeError('Invalid web origin');
  const hash = fingerprint(body);
  const { created, payment } = await insertPayment(db, {
    id: randomUUID(),
    booking_id: body.bookingId,
    booking_reference: body.bookingReference,
    amount_vnd: body.amountVnd,
    currency: body.currency,
    description: body.description ?? null,
    expires_at: body.expiresAt,
    idempotency_key: idempotencyKey,
    request_hash: hash,
    ...(body.provider && { provider: body.provider }),
  });
  if (!payment || payment.request_hash !== hash) return conflict;
  if (payment.provider === 'VNPAY') {
    const data = snapshot(payment);
    return {
      status: created ? 201 : 200,
      data: {
        ...data,
        paymentUrl: buildVnpayCheckoutUrl(vnpay, payment, {
          webOrigin,
          customerIp: body.customerIp,
        }),
      },
    };
  }
  const url = new URL('/payment/mock', origin);
  url.searchParams.set('paymentId', payment.id);
  return { status: created ? 201 : 200, data: { ...snapshot(payment), paymentUrl: url.href } };
}

export async function lookupPayment(db, input) {
  const row = await findPayment(db, schema.lookup.parse(input));
  return row ? { status: 200, data: snapshot(row) } : missing;
}

export async function refundPayment(
  db,
  input,
  key,
  { simulateRejection = false, vnpay, fetchImpl } = {},
) {
  const body = schema.refund.parse(input);
  const [, , bookingId, attempt] = schema.attemptKey.parse(key);
  const hash = fingerprint(body);
  const result = await recordRefund(db, body.paymentId, key, ({ payment, previous, active }) => {
    if (previous) return previous.request_hash === hash ? { row: previous } : conflict;
    if (!payment) return missing;
    if (
      payment.booking_id !== bookingId ||
      payment.booking_reference !== body.bookingReference ||
      payment.amount_vnd !== body.amountVnd ||
      active ||
      payment.status !== 'SUCCEEDED'
    )
      return conflict;
    const isVnpay = payment.provider === 'VNPAY';
    if (isVnpay && (!vnpay?.refundIp || !/^[0-9]{1,15}$/.test(payment.provider_reference ?? ''))) {
      return { status: 409, code: 'REFUND_MANUAL_REVIEW' };
    }
    return {
      insert: {
        id: randomUUID(),
        payment_id: payment.id,
        attempt_no: attempt,
        amount_vnd: body.amountVnd,
        reason: body.reason,
        idempotency_key: key,
        request_hash: hash,
        ...(isVnpay
          ? { status: 'PENDING', provider_requested_at: true }
          : simulateRejection
            ? { status: 'FAILED', failure_code: 'REFUND_REJECTED', failure_http_status: 409 }
            : { status: 'REFUNDED' }),
      },
    };
  });
  let { row } = result;
  if (!row) return { status: result.status, code: result.code };
  const { payment, created } = result;
  if (row.status === 'PENDING' && row.provider_requested_at) {
    if (!vnpay?.refundIp) return { status: 409, code: 'REFUND_MANUAL_REVIEW' };
    const claimed = created ? row : await claimRefundQuery(db, row.id);
    if (claimed) {
      const command = created ? 'refund' : 'querydr';
      const outcome = await requestVnpayRefund(vnpay, payment, claimed, command, fetchImpl);
      if (outcome.reference) row = await settleProviderRefund(db, payment.id, row.id, outcome);
    }
  }
  if (row.status === 'PENDING') return { status: 503, code: 'REFUND_IN_PROGRESS' };
  if (row.status === 'FAILED') return { status: row.failure_http_status, code: row.failure_code };
  return {
    status: 200,
    data: {
      paymentId: row.payment_id,
      refundId: row.id,
      bookingReference: body.bookingReference,
      amountVnd: row.amount_vnd,
      status: 'REFUNDED',
      refundedAt: row.refunded_at.toISOString(),
    },
  };
}

export async function paymentFacts(db, input) {
  const { bookingReferences } = schema.batch.parse(input);
  const rows = await readFacts(db, bookingReferences);
  const movements = new Map();
  for (const row of rows) {
    const facts = [];
    if (row.captured_at)
      facts.push({
        kind: 'CAPTURE',
        factId: row.id,
        amountVnd: row.amount_vnd,
        occurredAt: row.captured_at.toISOString(),
      });
    if (row.refunded_at)
      facts.push({
        kind: 'REFUND',
        factId: row.refund_id,
        amountVnd: row.refunded_vnd,
        occurredAt: row.refunded_at.toISOString(),
      });
    movements.set(row.booking_reference, facts);
  }
  return bookingReferences.map((bookingReference) => ({
    bookingReference,
    facts: movements.get(bookingReference) ?? null,
  }));
}
