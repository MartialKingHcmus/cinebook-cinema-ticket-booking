const sandboxes = [
  'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
  'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html',
];

function hasUnsafeUrlChars(value) {
  return [...value].some((char) => {
    const code = char.charCodeAt(0);
    return code <= 32 || code === 127 || code === 92;
  });
}
const invalidPercent = /%(?![0-9a-f]{2})/i;
const encodedControl = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;
const validQueryKey = /^[a-zA-Z0-9_]+$/;

// Navigation only. Only the server verifies the IPN signature and confirms payment.
export function sandboxPaymentUrl(value, bookingCode) {
  if (!bookingCode || typeof value !== 'string' || hasUnsafeUrlChars(value)) return null;
  const gateway = sandboxes.find((candidate) => value.startsWith(candidate + '?'));
  if (!gateway || value.includes('#') || !URL.canParse(value)) return null;

  const rawQuery = value.slice(gateway.length + 1);
  if (!rawQuery || invalidPercent.test(rawQuery) || encodedControl.test(rawQuery)) return null;
  const seenKeys = new Set();
  for (const pair of rawQuery.split('&')) {
    const separator = pair.indexOf('=');
    if (separator <= 0) return null;
    const key = pair.slice(0, separator);
    const normalized = key.toLowerCase();
    if (!validQueryKey.test(key) || seenKeys.has(normalized)) return null;
    seenKeys.add(normalized);
  }

  const parsed = new URL(value);
  if (
    parsed.origin + parsed.pathname !== gateway ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  )
    return null;
  const params = parsed.searchParams;
  const expected = new URL('/payment/result', window.location.origin);
  expected.searchParams.set('bookingCode', bookingCode);
  if (
    params.get('vnp_ReturnUrl') !== expected.href ||
    !/^[a-f0-9]{32}$/i.test(params.get('vnp_TxnRef') ?? '') ||
    !/^[a-f0-9]{128}$/i.test(params.get('vnp_SecureHash') ?? '')
  )
    return null;
  return value;
}
