import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const VNPAY_MIN_VND = 5_000;
const SANDBOX_URL = 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const signatureKey = 'vnp_SecureHash';
const dateDigits = /^\d{14}$/;
const paymentIdSchema = z.uuid();

function encode(value) {
  return encodeURIComponent(value).replace(/%20/g, '+');
}

export function canonicalVnpayQuery(params) {
  return Object.keys(params)
    .filter((key) => key.startsWith('vnp_') && ![signatureKey, 'vnp_SecureHashType'].includes(key))
    .sort()
    .map((key) => encode(key) + '=' + encode(params[key]))
    .join('&');
}

function signature(query, secret) {
  return createHmac('sha512', secret).update(query, 'utf8').digest('hex');
}

export function vnpayDate(date) {
  return new Date(date.getTime() + VIETNAM_OFFSET_MS).toISOString().slice(0, 19).replace(/\D/g, '');
}

export function payDate(raw) {
  if (!dateDigits.test(raw)) return null;
  const utc = Date.parse(
    raw.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3T$4:$5:$6+07:00'),
  );
  const date = new Date(utc);
  return Number.isFinite(utc) && vnpayDate(date) === raw ? date : null;
}

function normalizeVnpayIp(rawIp) {
  const trimmed = typeof rawIp === 'string' ? rawIp.trim() : '';
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

export function buildVnpayCheckoutUrl(config, payment, { webOrigin, customerIp }) {
  const returnUrl = new URL('/payment/result', webOrigin);
  returnUrl.searchParams.set('bookingCode', payment.booking_reference);
  const query = canonicalVnpayQuery({
    vnp_Amount: payment.amount_vnd * 100,
    vnp_Command: 'pay',
    vnp_CreateDate: vnpayDate(payment.created_at),
    vnp_CurrCode: 'VND',
    vnp_ExpireDate: vnpayDate(payment.expires_at),
    vnp_IpAddr: normalizeVnpayIp(customerIp),
    vnp_Locale: 'vn',
    vnp_OrderInfo: 'Thanh toan don ' + payment.id.replaceAll('-', ''),
    vnp_OrderType: 'other',
    vnp_ReturnUrl: returnUrl.href,
    vnp_TmnCode: config.tmnCode,
    vnp_TxnRef: payment.id.replaceAll('-', ''),
    vnp_Version: '2.1.0',
  });
  const sandboxUrl = config.sandboxUrl ?? SANDBOX_URL;
  return sandboxUrl + '?' + query + '&' + signatureKey + '=' + signature(query, config.hashSecret);
}

export const vnpayIpnQuery = z.object({
  vnp_TmnCode: z.string().regex(/^[a-zA-Z0-9]{8}$/),
  vnp_TxnRef: z.string().regex(/^[a-fA-F0-9]{32}$/),
  vnp_Amount: z.string().regex(/^\d{1,12}$/),
  vnp_ResponseCode: z.string().regex(/^\d{2}$/),
  vnp_TransactionStatus: z.string().regex(/^\d{2}$/),
  vnp_TransactionNo: z.string().regex(/^\d{1,32}$/),
  vnp_PayDate: z.string().regex(dateDigits).optional(),
  vnp_SecureHash: z.string().regex(/^[a-fA-F0-9]{128}$/),
});

export function verifyVnpayIpn(config, query) {
  if (Object.values(query).some((value) => typeof value !== 'string')) return null;
  const parsed = vnpayIpnQuery.safeParse(query);
  if (!parsed.success) return null;
  const fields = parsed.data;
  const expected = signature(canonicalVnpayQuery(query), config.hashSecret);
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(fields.vnp_SecureHash, 'hex'))) {
    return null;
  }
  if (fields.vnp_TmnCode !== config.tmnCode) return null;

  const ref = fields.vnp_TxnRef.toLowerCase();
  const id = paymentIdSchema.safeParse(
    ref.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
  );
  if (!id.success) return null;
  const capturedAt = payDate(fields.vnp_PayDate ?? '');
  const success = fields.vnp_ResponseCode === '00' && fields.vnp_TransactionStatus === '00';
  const failed =
    !['00', '07'].includes(fields.vnp_ResponseCode) && fields.vnp_TransactionStatus === '02';
  return {
    paymentId: id.data,
    reconciliationCode:
      ['01', '04', '05', '06', '07', '09'].includes(fields.vnp_TransactionStatus) ||
      fields.vnp_ResponseCode === '07'
        ? fields.vnp_ResponseCode + '/' + fields.vnp_TransactionStatus
        : null,
    amount: Number(fields.vnp_Amount),
    providerReference: fields.vnp_TransactionNo,
    status: success && capturedAt ? 'SUCCEEDED' : failed ? 'FAILED' : null,
    capturedAt,
  };
}
