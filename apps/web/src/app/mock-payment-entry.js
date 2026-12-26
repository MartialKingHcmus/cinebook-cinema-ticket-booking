import { z } from 'zod';

// Current member continuation URL is /payment/mock?paymentId=<UUID>.
// No public proxy DTO/endpoint is inferred from internal Payment APIs.
const paymentId = z.uuid();
export function parseMockPaymentEntry(search) {
  const params = new URLSearchParams(search);
  if ([...params.keys()].some((key) => key !== 'paymentId')) return null;
  const ids = params.getAll('paymentId');
  if (ids.length !== 1) return null;
  const parsed = paymentId.safeParse(ids[0]);
  return parsed.success ? { paymentId: parsed.data } : null;
}
