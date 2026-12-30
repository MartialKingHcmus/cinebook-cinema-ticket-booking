import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as schema from './ledger.schema.js';
import {
  withRefundReview,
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
    const manual =
      isVnpay &&
      body.reason === 'CUSTOMER_CANCELLED_BEFORE_CUTOFF' &&
      vnpay?.refundMode?.startsWith('MANUAL');
    if (
      isVnpay &&
      !manual &&
      (!vnpay?.refundIp || !/^[0-9]{1,15}$/.test(payment.provider_reference ?? ''))
    ) {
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
          ? manual
            ? { status: 'PENDING', resolution_method: vnpay.refundMode }
            : { status: 'PENDING', provider_requested_at: true, resolution_method: 'AUTO' }
          : simulateRejection
            ? { status: 'FAILED', failure_code: 'REFUND_REJECTED', failure_http_status: 409 }
            : { status: 'REFUNDED' }),
      },
    };
  });
  let { row } = result;
  if (!row) return { status: result.status, code: result.code };
  const { payment, created } = result;
  if (row.status === 'PENDING' && row.resolution_method?.startsWith('MANUAL'))
    return { status: 409, code: 'REFUND_MANUAL_REVIEW' };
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
      ...(row.resolution_method?.startsWith('MANUAL') && { method: row.resolution_method }),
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
        ...(row.resolution_method === 'MANUAL_SIMULATED' && { simulated: true }),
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

// The original refund key identifies the attempt. A separate fingerprint binds the
// final decision to its evidence and authenticated operator.
export async function reviewRefund(db, paymentId, key, input, vnpay) {
  const [, , bookingId, attempt] = schema.attemptKey.parse(key);
  const requestedMode = vnpay?.refundMode?.startsWith('MANUAL') ? vnpay.refundMode : null;
  const method = requestedMode === 'MANUAL_SIMULATED' ? requestedMode : 'MANUAL';
  const hash = input && fingerprint(input);
  return withRefundReview(db, paymentId, key, async ({ payment, row, other, audit, save }) => {
    if (!payment) return missing;
    if (
      payment.provider !== 'VNPAY' ||
      payment.booking_id !== bookingId ||
      other ||
      !['SUCCEEDED', 'REFUNDED'].includes(payment.status) ||
      (row &&
        (row.payment_id !== paymentId ||
          row.attempt_no !== attempt ||
          row.amount_vnd !== payment.amount_vnd ||
          row.reason !== 'CUSTOMER_CANCELLED_BEFORE_CUTOFF')) ||
      (payment.status === 'REFUNDED') !== (row?.status === 'REFUNDED')
    )
      return conflict;
    if (
      input &&
      (input.amountVnd !== payment.amount_vnd ||
        input.bookingReference !== payment.booking_reference ||
        input.attempt !== attempt)
    )
      return conflict;
    if (input && audit?.request_hash !== hash) {
      if (!requestedMode || audit || (row && row.status !== 'PENDING')) return conflict;
      // Fail closed: never allow manual terminal decisions (APPROVE/REJECT, MANUAL or
      // MANUAL_SIMULATED) on an attempt already sent to the provider while outcome is pending.
      if (row?.provider_requested_at) return conflict;
      const approve = input.decision === 'APPROVE';
      const simulated = method === 'MANUAL_SIMULATED';
      const ref = input.evidence;
      if (approve && simulated && (input.acknowledgeSimulation !== true || ref || input.refundedAt))
        return invalidReview;
      if (
        approve &&
        !simulated &&
        (!/^[0-9]{1,15}$/.test(ref ?? '') ||
          ref === payment.provider_reference ||
          (row?.provider_refund_reference && row.provider_refund_reference !== ref) ||
          !input.refundedAt ||
          Date.parse(input.refundedAt) < payment.captured_at.getTime() - 999 ||
          Date.parse(input.refundedAt) > Date.now())
      )
        return invalidReview;
      if (
        !approve &&
        (input.refundedAt || input.acknowledgeSimulation || (row?.provider_requested_at && !ref))
      )
        return invalidReview;
      const base = {
        bookingReference: payment.booking_reference,
        amountVnd: payment.amount_vnd,
        paymentId,
        reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      };
      const record = {
        id: row?.id ?? randomUUID(),
        payment_id: paymentId,
        attempt_no: attempt,
        amount_vnd: payment.amount_vnd,
        reason: base.reason,
        idempotency_key: key,
        request_hash: fingerprint(base),
      };
      if (row && row.request_hash !== record.request_hash) return conflict;
      const now = new Date();
      row = await save(
        record,
        {
          status: approve ? 'REFUNDED' : 'FAILED',
          resolution_method: method,
          resolved_at: now,
          resolved_by: input.actorId,
          resolution_note: input.note,
          updated_at: now,
          provider_next_query_at: null,
          ...(approve
            ? {
                refunded_at: simulated ? now : new Date(input.refundedAt),
                manual_reference: simulated ? 'SIM-' + record.id : ref,
                ...(!simulated && { provider_refund_reference: ref }),
              }
            : { failure_code: 'REFUND_REJECTED', failure_http_status: 409 }),
        },
        {
          actor_id: input.actorId,
          decision: input.decision,
          note: input.note,
          evidence: ref ?? null,
          method,
          request_hash: hash,
        },
      );
    }
    return {
      status: 200,
      data: {
        paymentId,
        bookingReference: payment.booking_reference,
        amountVnd: payment.amount_vnd,
        attempt,
        originalReference: payment.provider_reference,
        sentToProvider: Boolean(row?.provider_requested_at),
        method:
          row?.status && row.status !== 'PENDING'
            ? (row.resolution_method ?? 'AUTO')
            : row?.provider_requested_at
              ? 'AUTO'
              : method,
        status: row?.status ?? 'PENDING',
        refundId: row?.id ?? null,
        refundedAt: row?.refunded_at?.toISOString() ?? null,
        manualReference: row?.manual_reference ?? null,
        resolvedBy: row?.resolved_by ?? null,
        enabled: Boolean(requestedMode) && !row?.provider_requested_at,
      },
    };
  });
}
const invalidReview = {
  status: 422,
  code: 'VALIDATION_ERROR',
  details: [{ path: 'body', issue: 'Invalid review evidence' }],
};
