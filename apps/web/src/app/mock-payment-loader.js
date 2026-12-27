import { parseMockPaymentEntry } from './mock-payment-entry.js';

// Parse continuation before rendering. This grants no ownership or payment authorization.
export function mockPaymentLoader({ request }) {
  return { entry: parseMockPaymentEntry(new URL(request.url).searchParams) };
}
