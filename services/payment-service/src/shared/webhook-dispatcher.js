import {
  createS2sHttpClient,
  resolveRetryAfterDispatchValue,
  S2sTransportError,
} from '@cinebook/contracts/s2s-client';
import { signDelivery } from '../modules/webhooks/delivery.js';

const MISSING_RETRY_AFTER_INFO = Object.freeze({ kind: 'missing', delayMs: null });

export function createHttpWebhookDispatcher({
  coreBaseUrl,
  webhookSecret,
  timeoutMs = 5000,
  maxResponseBytes = 1048576,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof webhookSecret !== 'string' || webhookSecret.length < 16) {
    throw new TypeError('createHttpWebhookDispatcher requires a valid PAYMENT_WEBHOOK_SECRET');
  }
  const http = createS2sHttpClient({
    baseUrl: coreBaseUrl,
    timeoutMs,
    maxResponseBytes,
    fetchImpl,
  });

  return Object.freeze({
    async dispatchPaymentEvent({ rawBody, requestId, now = Date.now() }) {
      const signed = signDelivery({ rawBody, requestId, secret: webhookSecret, now });
      try {
        const res = await http.request('/internal/payment-events', {
          method: 'POST',
          authHeaders: {
            'Content-Type': signed.headers['Content-Type'],
            'X-Webhook-Event-Id': signed.headers['X-Webhook-Event-Id'],
            'X-Webhook-Timestamp': signed.headers['X-Webhook-Timestamp'],
            'X-Webhook-Signature': signed.headers['X-Webhook-Signature'],
          },
          body: signed.body,
          requestId: signed.headers['X-Request-Id'],
        });
        return {
          status: res.status,
          code: null,
          retryAfter: null,
          retryAfterMs: null,
          retryAfterInfo: MISSING_RETRY_AFTER_INFO,
          data: res.data?.data ?? null,
        };
      } catch (err) {
        if (err instanceof S2sTransportError) {
          if (err.kind === 'CALLER_ABORT') {
            throw err;
          }
          if (err.kind === 'TIMEOUT') {
            return {
              status: null,
              code: 'TIMEOUT',
              retryAfter: null,
              retryAfterMs: null,
              retryAfterInfo: MISSING_RETRY_AFTER_INFO,
              data: null,
            };
          }
          if (err.kind === 'HTTP_ERROR') {
            return {
              status: err.status,
              code: err.upstreamCode ?? null,
              retryAfter: resolveRetryAfterDispatchValue(err),
              retryAfterMs: err.retryAfterMs ?? null,
              retryAfterInfo: err.retryAfterInfo ?? MISSING_RETRY_AFTER_INFO,
              data: null,
            };
          }
        }
        return {
          status: 503,
          code: 'DEPENDENCY_UNAVAILABLE',
          retryAfter: null,
          retryAfterMs: null,
          retryAfterInfo: MISSING_RETRY_AFTER_INFO,
          data: null,
        };
      }
    },
  });
}
