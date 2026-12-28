const sandboxes = [
  'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
  'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html',
];

// Navigation only. Only the server verifies the IPN signature and confirms payment.
export function sandboxPaymentUrl(value, bookingCode) {
  if (
    !bookingCode ||
    typeof value !== 'string' ||
    !sandboxes.some((sandbox) => value.startsWith(sandbox + '?')) ||
    value.includes('#')
  )
    return null;
  const params = new URL(value).searchParams;
  const expected = new URL('/payment/result', window.location.origin);
  expected.searchParams.set('bookingCode', bookingCode);
  if (
    new Set(params.keys()).size !== params.size ||
    params.get('vnp_ReturnUrl') !== expected.href ||
    !/^[a-f0-9]{32}$/i.test(params.get('vnp_TxnRef') ?? '') ||
    !/^[a-f0-9]{128}$/i.test(params.get('vnp_SecureHash') ?? '')
  )
    return null;
  return value;
}
