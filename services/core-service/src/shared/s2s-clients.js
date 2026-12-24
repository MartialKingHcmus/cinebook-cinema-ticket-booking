import { createEndpointErrorMapper, createS2sHttpClient } from '@cinebook/contracts/s2s-client';

function assertSafePathSegment(value, label) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value.includes('?') ||
    value.includes('#')
  ) {
    throw new TypeError(`${label} must be a single safe path identifier`);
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
    allowlist: ['IDEMPOTENCY_CONFLICT', 'VALIDATION_ERROR', 'INVALID_REQUEST', 'RATE_LIMITED'],
    localMessages: {
      IDEMPOTENCY_CONFLICT: 'Payment idempotency key conflict',
      VALIDATION_ERROR: 'Payment initiation payload failed validation',
      INVALID_REQUEST: 'Malformed payment initiation request',
      RATE_LIMITED: 'Payment service rate limit exceeded',
    },
    endpointLabel: 'Payment service',
  });

  const mapLookupError = createEndpointErrorMapper({
    allowlist: ['PAYMENT_NOT_FOUND', 'VALIDATION_ERROR', 'INVALID_REQUEST', 'RATE_LIMITED'],
    notFoundAsNull: true,
    localMessages: {
      VALIDATION_ERROR: 'Payment lookup parameters failed validation',
      INVALID_REQUEST: 'Malformed payment lookup request',
      RATE_LIMITED: 'Payment service rate limit exceeded',
    },
    endpointLabel: 'Payment service',
  });

  const mapRefundError = createEndpointErrorMapper({
    allowlist: [
      'REFUND_REJECTED',
      'IDEMPOTENCY_CONFLICT',
      'PAYMENT_NOT_FOUND',
      'VALIDATION_ERROR',
      'INVALID_REQUEST',
      'RATE_LIMITED',
    ],
    localMessages: {
      REFUND_REJECTED: 'Payment cannot be refunded in current state',
      IDEMPOTENCY_CONFLICT: 'Refund idempotency key conflict',
      PAYMENT_NOT_FOUND: 'Payment record was not found for refund',
      VALIDATION_ERROR: 'Refund request payload failed validation',
      INVALID_REQUEST: 'Malformed refund request',
      RATE_LIMITED: 'Payment service rate limit exceeded',
    },
    endpointLabel: 'Payment service',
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
      const encodedId = assertSafePathSegment(paymentId, 'paymentId');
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

    async refundPayment(paymentId, payload, { idempotencyKey, signal, requestId } = {}) {
      const encodedId = assertSafePathSegment(paymentId, 'paymentId');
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
    allowlist: ['VALIDATION_ERROR', 'INVALID_REQUEST', 'RATE_LIMITED'],
    endpointLabel: 'Payment facts service',
  });

  return Object.freeze({
    async getPaymentFactsBatch({ bookingReferences }, { signal, requestId } = {}) {
      const token = await signer.mintToken({
        audience: 'payment-service',
        scope: 'payments:facts:read',
      });
      try {
        const res = await http.post(
          '/internal/payments/facts/batch',
          { bookingReferences },
          {
            authHeaders: { Authorization: `Bearer ${token}` },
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
    allowlist: ['IDEMPOTENCY_CONFLICT', 'VALIDATION_ERROR', 'INVALID_REQUEST', 'RATE_LIMITED'],
    endpointLabel: 'Notification service',
  });

  const mapGetError = createEndpointErrorMapper({
    allowlist: ['NOTIFICATION_NOT_FOUND', 'VALIDATION_ERROR', 'INVALID_REQUEST', 'RATE_LIMITED'],
    notFoundAsNull: true,
    endpointLabel: 'Notification service',
  });

  async function sendEmail(emailRequest, { idempotencyKey, signal, requestId } = {}) {
    const key = assertIdempotencyKey(idempotencyKey);
    const token = await signer.mintToken({
      audience: 'notification-service',
      scope: 'notifications:send',
    });
    try {
      const res = await http.post('/internal/notifications/email', emailRequest, {
        authHeaders: { Authorization: `Bearer ${token}`, 'Idempotency-Key': key },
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
      const encodedId = assertSafePathSegment(notificationId, 'notificationId');
      const token = await signer.mintToken({
        audience: 'notification-service',
        scope: 'notifications:read',
      });
      try {
        const res = await http.get(`/internal/notifications/${encodedId}`, {
          authHeaders: { Authorization: `Bearer ${token}` },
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
