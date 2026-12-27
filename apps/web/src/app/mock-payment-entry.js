import { z } from 'zod';

// The paymentId is issued by the payment contract; bookingCode is a public reference,
// not guest proof. Core still verifies the booking/payment binding and guest email.
const paymentId = z.uuid();
const bookingCodeSchema = z.string().regex(/^CBK[A-Z0-9]{4,13}$/);
export function parseMockPaymentEntry(search) {
  const params = new URLSearchParams(search);
  if ([...params.keys()].some((key) => !['paymentId', 'bookingCode'].includes(key))) return null;
  const ids = params.getAll('paymentId');
  if (ids.length !== 1) return null;
  const parsed = paymentId.safeParse(ids[0]);
  if (!parsed.success) return null;
  const codes = params.getAll('bookingCode');
  if (codes.length > 1) return null;
  if (codes.length === 0) return { paymentId: parsed.data };
  const code = bookingCodeSchema.safeParse(codes[0]);
  return code.success ? { paymentId: parsed.data, bookingCode: code.data } : null;
}

export { bookingCodeSchema };
const receipt = z.object({
  bookingCode: bookingCodeSchema,
  bookingStatus: z.string().min(1),
  paymentId,
  outcome: z.enum(['SUCCEEDED', 'FAILED']),
  alreadyRecorded: z.boolean(),
});
export function paymentTransport({
  deadline = { current: 0 },
  bookingCode,
  paymentId: id,
  accessToken,
  email,
  request,
}) {
  bookingCodeSchema.parse(bookingCode);
  paymentId.parse(id);
  const path = '/bookings/' + bookingCode;
  const invalid = () => {
    throw new Error('Giao dịch không khớp đơn đặt chỗ.');
  };

  return {
    async loadPayment(expected, { signal }) {
      deadline.current = 0;
      const { data } = await request(path, { signal, cache: 'no-store' });
      if (
        expected !== id ||
        data.bookingCode !== bookingCode ||
        data.status !== 'PENDING_PAYMENT' ||
        data.paymentUrl !== window.location.origin + '/payment/mock?paymentId=' + id
      )
        invalid();
      deadline.current = Date.parse(data.expiresAt);
      return {
        paymentId: id,
        bookingReference: bookingCode,
        amountVnd: data.totalVnd,
        currency: 'VND',
        status: 'PENDING',
        expiresAt: data.expiresAt,
      };
    },
    async submitOutcome({ paymentId: expected, status }) {
      if (id !== expected || !['SUCCEEDED', 'FAILED'].includes(status) || !deadline.current)
        invalid();
      if (Date.now() >= deadline.current) return { outcome: 'EXPIRED' };
      const proof = accessToken
        ? { accessToken, body: { status } }
        : { body: { status, email: z.email().parse(email) } };
      try {
        const { data } = await request(path + '/mock-payment', {
          method: 'POST',
          cache: 'no-store',
          ...proof,
        });
        const result = receipt.parse(data);
        if (result.bookingCode !== bookingCode || result.paymentId !== id) invalid();
        return {
          outcome:
            result.outcome !== status ? 'CONFLICT' : result.alreadyRecorded ? 'REPLAY' : 'RECORDED',
        };
      } catch (error) {
        if (error.status === 409) {
          if (['PAYMENT_EXPIRED', 'BOOKING_EXPIRED'].includes(error.code))
            return { outcome: 'EXPIRED' };
          if (error.code === 'PAYMENT_CONFLICT') return { outcome: 'CONFLICT' };
        }
        throw error;
      }
    },
  };
}
