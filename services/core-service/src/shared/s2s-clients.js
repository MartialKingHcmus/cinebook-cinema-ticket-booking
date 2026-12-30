import { createEndpointErrorMapper, createS2sHttpClient } from '@cinebook/contracts/s2s-client';

const UUID_SEGMENT_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertSafePathSegment(value, label, { requireUuid = false } = {}) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value.includes('?') ||
    value.includes('#') ||
    /\s/.test(value) ||
    /%(?:00|2e|2f|5c|3f|23)/i.test(value)
  ) {
    throw new TypeError(`${label} must be a single safe path identifier`);
  }
  if (requireUuid && !UUID_SEGMENT_REGEX.test(value)) {
    throw new TypeError(`${label} must be a valid UUID`);
  }
  return encodeURIComponent(value);
}

function assertIdempotencyKey(idempotencyKey) {
  if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
    throw new TypeError('S2S mutation requires a non-empty idempotencyKey');
  }
  return idempotencyKey.trim();
}

export function createHttpPaymentClient({
  baseUrl,
  apiKey,
  timeoutMs = 5000,
  maxResponseBytes = 1048576,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof apiKey !== 'string' || apiKey.trim().length < 32) {
    throw new TypeError('createHttpPaymentClient requires a valid CORE_TO_PAYMENT_API_KEY');
  }

  const http = createS2sHttpClient({ baseUrl, timeoutMs, maxResponseBytes, fetchImpl });

  const mapCreateError = createEndpointErrorMapper({
    allowedStatusCodes: {
      IDEMPOTENCY_CONFLICT: [409],
      VALIDATION_ERROR: [422],
      INVALID_REQUEST: [400],
      RATE_LIMITED: [429],
    },
    localMessages: {
      IDEMPOTENCY_CONFLICT: 'Payment idempotency key conflict',
      VALIDATION_ERROR: 'Payment initiation payload failed validation',
      INVALID_REQUEST: 'Malformed payment initiation request',
      RATE_LIMITED: 'Payment service rate limit exceeded',
    },
    endpointLabel: 'Payment service',
  });

  const mapLookupError = createEndpointErrorMapper({
    allowedStatusCodes: {
      PAYMENT_NOT_FOUND: [404],
      VALIDATION_ERROR: [422],
      INVALID_REQUEST: [400],
      RATE_LIMITED: [429],
    },
    notFoundAsNull: true,
    localMessages: {
      VALIDATION_ERROR: 'Payment lookup parameters failed validation',
      INVALID_REQUEST: 'Malformed payment lookup request',
      RATE_LIMITED: 'Payment service rate limit exceeded',
    },
    endpointLabel: 'Payment service',
  });

  const mapRefundError = createEndpointErrorMapper({
    allowedStatusCodes: {
      REFUND_MANUAL_REVIEW: [409],
      REFUND_REJECTED: [409],
      IDEMPOTENCY_CONFLICT: [409],
      PAYMENT_NOT_FOUND: [404],
      VALIDATION_ERROR: [422],
      INVALID_REQUEST: [400],
      RATE_LIMITED: [429],
    },
    localMessages: {
      REFUND_MANUAL_REVIEW: 'Provider refund requires manual reconciliation',
      REFUND_REJECTED: 'Payment cannot be refunded in current state',
      IDEMPOTENCY_CONFLICT: 'Refund idempotency key conflict',
      PAYMENT_NOT_FOUND: 'Payment record was not found for refund',
      VALIDATION_ERROR: 'Refund request payload failed validation',
      INVALID_REQUEST: 'Malformed refund request',
      RATE_LIMITED: 'Payment service rate limit exceeded',
    },
    endpointLabel: 'Payment service',
  });

  const mapDemoError = createEndpointErrorMapper({
    allowedStatusCodes: {
      UNAUTHORIZED: [401],
      FORBIDDEN: [403],
      PAYMENT_NOT_FOUND: [404],
      PAYMENT_EXPIRED: [409],
      PAYMENT_CONFLICT: [409],
      VALIDATION_ERROR: [422],
      INVALID_REQUEST: [400],
      RATE_LIMITED: [429],
    },
    endpointLabel: 'Payment demo service',
  });

  return Object.freeze({
    async createPayment(payload, { idempotencyKey, signal, requestId } = {}) {
      const key = assertIdempotencyKey(idempotencyKey);
      try {
        const res = await http.post('/internal/payments', payload, {
          authHeaders: { 'X-Api-Key': apiKey, 'Idempotency-Key': key },
          signal,
          requestId,
        });
        return res.data?.data ?? null;
      } catch (err) {
        return mapCreateError(err);
      }
    },

    async getPaymentByBookingReference(bookingReference, { signal, requestId } = {}) {
      if (typeof bookingReference !== 'string' || !bookingReference.trim()) {
        throw new TypeError('bookingReference is required');
      }
      try {
        const res = await http.get(
          `/internal/payments?bookingReference=${encodeURIComponent(bookingReference.trim())}`,
          { authHeaders: { 'X-Api-Key': apiKey }, signal, requestId },
        );
        return res.data?.data ?? null;
      } catch (err) {
        return mapLookupError(err);
      }
    },

    async getPaymentById(paymentId, { signal, requestId } = {}) {
      const encodedId = assertSafePathSegment(paymentId, 'paymentId', { requireUuid: true });
      try {
        const res = await http.get(`/internal/payments/${encodedId}`, {
          authHeaders: { 'X-Api-Key': apiKey },
          signal,
          requestId,
        });
        return res.data?.data ?? null;
      } catch (err) {
        return mapLookupError(err);
      }
    },

    async reviewRefund(paymentId, key, input, requestId) {
      const path =
        '/internal/payments/' +
        assertSafePathSegment(paymentId, 'paymentId', { requireUuid: true }) +
        '/refund-review';
      const options = {
        authHeaders: { 'X-Api-Key': apiKey, 'Idempotency-Key': assertIdempotencyKey(key) },
        requestId,
      };
      try {
        const response = input
          ? await http.post(path, input, options)
          : await http.get(path, options);
        return response.data?.data;
      } catch (error) {
        return mapRefundError(error);
      }
    },
    async refundPayment(paymentId, payload, { idempotencyKey, signal, requestId } = {}) {
      const encodedId = assertSafePathSegment(paymentId, 'paymentId', { requireUuid: true });
      const key = assertIdempotencyKey(idempotencyKey);
      try {
        const res = await http.post(`/internal/payments/${encodedId}/refund`, payload, {
          authHeaders: { 'X-Api-Key': apiKey, 'Idempotency-Key': key },
          signal,
          requestId,
        });
        return res.data?.data ?? null;
      } catch (err) {
        return mapRefundError(err);
      }
    },

    async requestDemoGrant(paymentId, { signal, requestId } = {}) {
      const encodedId = assertSafePathSegment(paymentId, 'paymentId', { requireUuid: true });
      try {
        const res = await http.post(
          `/internal/payments/${encodedId}/demo-grant`,
          {},
          {
            authHeaders: { 'X-Api-Key': apiKey },
            signal,
            requestId,
          },
        );
        return res.data?.data ?? null;
      } catch (err) {
        return mapDemoError(err);
      }
    },

    async submitDemoPaymentResult(
      paymentId,
      { status, grantToken } = {},
      { signal, requestId } = {},
    ) {
      const encodedId = assertSafePathSegment(paymentId, 'paymentId', { requireUuid: true });
      if (!['SUCCEEDED', 'FAILED'].includes(status)) {
        throw new TypeError('submitDemoPaymentResult requires status SUCCEEDED or FAILED');
      }
      if (typeof grantToken !== 'string' || !grantToken.trim() || /\s/.test(grantToken)) {
        throw new TypeError('submitDemoPaymentResult requires a valid Bearer demo grant token');
      }
      try {
        const res = await http.post(
          `/internal/payments/${encodedId}/mock-result`,
          { status },
          {
            authHeaders: {
              'X-Api-Key': apiKey,
              Authorization: `Bearer ${grantToken}`,
            },
            signal,
            requestId,
          },
        );
        return res.data?.data ?? null;
      } catch (err) {
        return mapDemoError(err);
      }
    },
  });
}

export function createHttpPaymentFactsClient({
  baseUrl,
  signer,
  timeoutMs = 5000,
  maxResponseBytes = 1048576,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof signer?.mintToken !== 'function') {
    throw new TypeError('createHttpPaymentFactsClient requires a service token signer');
  }
  const http = createS2sHttpClient({ baseUrl, timeoutMs, maxResponseBytes, fetchImpl });

  const mapFactsError = createEndpointErrorMapper({
    allowedStatusCodes: {
      VALIDATION_ERROR: [422],
      INVALID_REQUEST: [400],
      RATE_LIMITED: [429],
    },
    endpointLabel: 'Payment facts service',
  });

  return Object.freeze({
    async getPaymentFactsBatch({ bookingReferences }, { signal, requestId } = {}) {
      try {
        const res = await http.post(
          '/internal/payments/facts/batch',
          { bookingReferences },
          {
            prepareAuthHeaders: async () => {
              const token = await signer.mintToken({
                audience: 'payment-service',
                scope: 'payments:facts:read',
              });
              return { Authorization: `Bearer ${token}` };
            },
            signal,
            requestId,
          },
        );
        return res.data?.data ?? null;
      } catch (err) {
        return mapFactsError(err);
      }
    },
  });
}

/**
 * Core -> Notification Service S2S HTTP adapter.
 *
 * Deferred integration finding `M065-D09-01` (Notification Retry-After overflow and deadline
 * compatibility):
 * - All adapter errors expose structured `err.retryAfterInfo` (`missing | invalid | valid | unrepresentable`)
 *   and compatible `err.retryAfterMs`.
 * - Existing member-owned `classifyNotificationDeliveryFailure` falls back to `expBackoffMs` when
 *   `retryAfterMs === null`, does not inspect `retryAfterInfo.kind === 'unrepresentable'`, does not
 *   guard `new Date(now.getTime() + delayMs)` against `Invalid Date`, and lacks an authoritative retry
 *   deadline (`deadlineMs`).
 * - Do not mount Core-to-Notification delivery integration until owner review closes `M065-D09-01`.
 */
export function createHttpNotificationClient({
  baseUrl,
  signer,
  timeoutMs = 5000,
  maxResponseBytes = 1048576,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof signer?.mintToken !== 'function') {
    throw new TypeError('createHttpNotificationClient requires a service token signer');
  }
  const http = createS2sHttpClient({ baseUrl, timeoutMs, maxResponseBytes, fetchImpl });

  const mapSendError = createEndpointErrorMapper({
    allowedStatusCodes: {
      IDEMPOTENCY_CONFLICT: [409],
      VALIDATION_ERROR: [422],
      INVALID_REQUEST: [400],
      RATE_LIMITED: [429],
    },
    endpointLabel: 'Notification service',
  });

  const mapGetError = createEndpointErrorMapper({
    allowedStatusCodes: {
      NOTIFICATION_NOT_FOUND: [404],
      INVALID_REQUEST: [400],
      RATE_LIMITED: [429],
    },
    notFoundAsNull: true,
    endpointLabel: 'Notification service',
  });

  async function sendEmail(emailRequest, { idempotencyKey, signal, requestId } = {}) {
    const key = assertIdempotencyKey(idempotencyKey);
    try {
      const res = await http.post('/internal/notifications/email', emailRequest, {
        authHeaders: { 'Idempotency-Key': key },
        prepareAuthHeaders: async () => {
          const token = await signer.mintToken({
            audience: 'notification-service',
            scope: 'notifications:send',
          });
          return { Authorization: `Bearer ${token}` };
        },
        signal,
        requestId,
      });
      return res.data?.data ?? null;
    } catch (err) {
      return mapSendError(err);
    }
  }

  return Object.freeze({
    sendEmail,
    sendBookingTicketsEmail: sendEmail,

    async getNotificationStatus(notificationId, { signal, requestId } = {}) {
      const encodedId = assertSafePathSegment(notificationId, 'notificationId', {
        requireUuid: true,
      });
      try {
        const res = await http.get(`/internal/notifications/${encodedId}`, {
          prepareAuthHeaders: async () => {
            const token = await signer.mintToken({
              audience: 'notification-service',
              scope: 'notifications:read',
            });
            return { Authorization: `Bearer ${token}` };
          },
          signal,
          requestId,
        });
        return res.data?.data ?? null;
      } catch (err) {
        return mapGetError(err);
      }
    },
  });
}
