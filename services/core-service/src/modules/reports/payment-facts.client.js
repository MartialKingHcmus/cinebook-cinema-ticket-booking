import { withCancellation } from './with-cancellation.js';
import { z } from 'zod';
import { createTraceHeaders, isValidUuidV4OrV7 } from '@cinebook/contracts/request-context';
import { movement } from './kpi.js';

const reference = z.string().min(1).max(16).regex(/^\S+$/);
const batch = z.strictObject({
  bookingReferences: z
    .array(reference)
    .min(1)
    .max(100)
    .refine((refs) => new Set(refs).size === refs.length),
});
const factsDataSchema = z
  .array(
    z.strictObject({
      bookingReference: reference,
      facts: z.array(movement.strict()).nullable(),
    }),
  )
  .max(100);
const envelope = z.strictObject({
  meta: z.strictObject({ requestId: z.string() }),
  data: factsDataSchema,
});

function validateFactsRows(rawData, expectedReferences) {
  const data = factsDataSchema.parse(rawData);
  const remaining = new Set(expectedReferences);
  if (data.some((row) => !remaining.delete(row.bookingReference)) || remaining.size > 0) {
    throw new Error('Unexpected Payment facts references');
  }
  return data;
}

export class PaymentFactsUnavailable extends Error {
  constructor() {
    super('Payment facts unavailable');
  }
}

// Adapter for M06.5 createHttpPaymentFactsClient().getPaymentFactsBatch(...).
export function createM065PaymentFactsReader({ client, requestId, timeoutMs }) {
  if (typeof client?.getPaymentFactsBatch !== 'function') {
    throw new TypeError('Expected an M06.5 Payment facts client');
  }
  if (!isValidUuidV4OrV7(requestId)) throw new TypeError('Invalid report request ID');
  z.int().positive().max(5000).parse(timeoutMs);

  return async function readFacts(input, { signal }) {
    const body = batch.parse(input);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    try {
      return await withCancellation(deadline, async () => {
        const raw = await client.getPaymentFactsBatch(body, { signal: deadline, requestId });
        deadline.throwIfAborted();
        return validateFactsRows(raw, body.bookingReferences);
      });
    } catch (error) {
      signal.throwIfAborted();
      if (
        deadline.aborted ||
        [429, 502, 503, 504].includes(error?.status) ||
        error?.code === 'DEPENDENCY_UNAVAILABLE' ||
        error?.code === 'ECONNRESET'
      )
        throw new PaymentFactsUnavailable();
      throw error;
    }
  };
}

// Per-request adapter. The composition root owns the trusted origin and token issuer.
export function createPaymentFactsReader({
  origin,
  requestId,
  timeoutMs,
  issueToken,
  fetchImpl = fetch,
}) {
  const url = new URL(origin);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    (origin !== url.origin && origin !== url.origin + '/')
  ) {
    throw new TypeError('Expected a Payment origin');
  }
  url.pathname = '/internal/payments/facts/batch';
  if (!isValidUuidV4OrV7(requestId)) throw new TypeError('Invalid report request ID');
  z.int().positive().max(5000).parse(timeoutMs);

  return async function readFacts(input, { signal }) {
    const body = batch.parse(input);
    const remaining = new Set(body.bookingReferences);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    try {
      return await withCancellation(deadline, async () => {
        const token = await issueToken({
          audience: 'payment-service',
          scope: 'payments:facts:read',
          signal: deadline,
        });
        deadline.throwIfAborted();
        if (typeof token !== 'string' || !/^\S+$/.test(token)) throw new PaymentFactsUnavailable();
        const response = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          headers: createTraceHeaders(
            {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            { requestId },
          ),
          body: JSON.stringify(body),
          signal: deadline,
        });
        if (
          response.status !== 200 ||
          response.headers.get('x-request-id') !== requestId ||
          response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
            'application/json'
        ) {
          await response.body?.cancel();
          throw new PaymentFactsUnavailable();
        }
        const { data, meta } = envelope.parse(await response.json());
        deadline.throwIfAborted();
        if (
          meta.requestId !== requestId ||
          data.some((row) => !remaining.delete(row.bookingReference)) ||
          remaining.size
        ) {
          throw new PaymentFactsUnavailable();
        }
        return data;
      });
    } catch {
      // Do not forward issuer errors, upstream payloads, URLs or credentials.
      signal.throwIfAborted();
      throw new PaymentFactsUnavailable();
    }
  };
}
