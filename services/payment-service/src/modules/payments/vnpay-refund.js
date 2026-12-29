import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { payDate, vnpayDate } from './vnpay.js';

const RESPONSE_FIELDS = [
  'vnp_ResponseId',
  'vnp_Command',
  'vnp_ResponseCode',
  'vnp_Message',
  'vnp_TmnCode',
  'vnp_TxnRef',
  'vnp_Amount',
  'vnp_BankCode',
  'vnp_PayDate',
  'vnp_TransactionNo',
  'vnp_TransactionType',
  'vnp_TransactionStatus',
  'vnp_OrderInfo',
];
const QUERY_FIELDS = [...RESPONSE_FIELDS, 'vnp_PromotionCode', 'vnp_PromotionAmount'];
const REFERENCE = /^[0-9]{1,15}$/;
const PENDING = Object.freeze({ status: 'PENDING' });

function digest(values, secret) {
  return createHmac('sha512', secret).update(values.join('|')).digest();
}

function buildRequest(config, payment, refund, command) {
  const body = {
    vnp_RequestId: (command === 'refund' ? refund.id : randomUUID()).replaceAll('-', ''),
    vnp_Version: '2.1.0',
    vnp_Command: command,
    vnp_TmnCode: config.tmnCode,
  };
  if (command === 'refund') body.vnp_TransactionType = '02';
  body.vnp_TxnRef = payment.id.replaceAll('-', '');
  if (command === 'refund') {
    body.vnp_Amount = refund.amount_vnd * 100;
    body.vnp_TransactionNo = payment.provider_reference;
  }
  body.vnp_TransactionDate = vnpayDate(payment.created_at);
  if (command === 'refund') body.vnp_CreateBy = 'Cinebook';
  body.vnp_CreateDate = vnpayDate(command === 'refund' ? refund.provider_requested_at : new Date());
  body.vnp_IpAddr = config.refundIp;
  body.vnp_OrderInfo = command === 'refund' ? 'Cinebook full refund' : 'Cinebook refund query';
  return {
    ...body,
    vnp_SecureHash: digest(Object.values(body), config.hashSecret).toString('hex'),
  };
}

function classifyResponse(config, payment, refund, command, response) {
  if (!response || !/^[a-f0-9]{128}$/i.test(response.vnp_SecureHash ?? '')) return PENDING;
  const fields = command === 'refund' ? RESPONSE_FIELDS : QUERY_FIELDS;
  const values = fields.map((field) => response[field] ?? '');
  if (
    values.some(
      (value) => !['string', 'number'].includes(typeof value) || String(value).includes('|'),
    )
  ) {
    return PENDING;
  }
  const expected = digest(values, config.hashSecret);
  if (!timingSafeEqual(expected, Buffer.from(response.vnp_SecureHash, 'hex'))) return PENDING;
  const { vnp_ResponseCode: code, vnp_TransactionStatus: status } = response;
  if (
    response.vnp_Command !== command ||
    response.vnp_TmnCode !== config.tmnCode ||
    response.vnp_TxnRef !== payment.id.replaceAll('-', '') ||
    String(response.vnp_Amount) !== String(refund.amount_vnd * 100) ||
    response.vnp_TransactionType !== '02'
  )
    return PENDING;

  const reference = String(response.vnp_TransactionNo ?? '');
  if (
    !REFERENCE.test(reference) ||
    reference === payment.provider_reference ||
    (refund.provider_refund_reference && reference !== refund.provider_refund_reference)
  )
    return PENDING;

  const refundedAt = payDate(String(response.vnp_PayDate ?? ''));
  if (
    code === '00' &&
    status === '00' &&
    refundedAt &&
    refundedAt.getTime() >= refund.provider_requested_at.getTime() - 999 &&
    refundedAt.getTime() <= Date.now() + 60_000
  ) {
    return { status: 'REFUNDED', reference, refundedAt };
  }
  // A duplicate or an ambiguous response cannot authorize a new refund attempt.
  if (
    (command === 'refund' && code === '95') ||
    (code === '00' &&
      status === '09' &&
      (command === 'refund' || refund.provider_refund_reference === reference))
  )
    return { status: 'FAILED', reference };
  if (code === '00' && ['05', '06'].includes(status)) return { ...PENDING, reference };
  return PENDING;
}

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      size += value.byteLength;
      if (size > 16_384) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function requestVnpayRefund(config, payment, refund, command, fetchImpl = fetch) {
  try {
    const body = buildRequest(config, payment, refund, command);
    const origin = new URL(config.sandboxUrl ?? 'https://sandbox.vnpayment.vn').origin;
    const response = await fetchImpl(new URL('/merchant_webapi/api/transaction', origin), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return PENDING;
    }
    return classifyResponse(config, payment, refund, command, await boundedJson(response));
  } catch {
    return PENDING;
  }
}
