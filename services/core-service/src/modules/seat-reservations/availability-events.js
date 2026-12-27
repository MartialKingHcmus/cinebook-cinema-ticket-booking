export const SEAT_AVAILABILITY_EVENT_REASONS = Object.freeze([
  'HOLD_CREATED',
  'HOLD_RELEASED',
  'HOLD_EXPIRED',
  'BOOKING_CONFIRMED',
  'PAYMENT_FAILED',
  'BOOKING_EXPIRED',
  'BOOKING_CANCELLED',
]);

const VALID_REASON_SET = new Set(SEAT_AVAILABILITY_EVENT_REASONS);

function normalizeSeatIds(seatIds) {
  if (!Array.isArray(seatIds)) return [];
  const unique = new Set();
  for (const id of seatIds) {
    if (typeof id === 'string' && id.trim().length > 0) {
      unique.add(id.trim());
    }
  }
  return [...unique].sort();
}

function toIsoTimestamp(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError('occurredAt must be a valid timestamp');
    }
    return value.toISOString();
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) throw new TypeError('occurredAt must be a valid timestamp');
    return new Date(parsed).toISOString();
  }
  if (value === undefined || value === null) return new Date().toISOString();
  throw new TypeError('occurredAt must be a valid timestamp');
}

/**
 * In-process pub/sub bus broadcasting sanitized public seat availability invalidation events.
 * Events must ONLY be published after the owning database transaction has committed.
 */
export function createSeatAvailabilityBus({ logger = null } = {}) {
  const subscribersByShowtime = new Map();
  let nextSeq = 0;

  function subscribe(showtimeId, listener) {
    if (typeof showtimeId !== 'string' || !showtimeId.trim()) {
      throw new TypeError('showtimeId must be a non-empty string');
    }
    if (typeof listener !== 'function') {
      throw new TypeError('listener must be a function');
    }

    const key = showtimeId.trim().toLowerCase();
    let listeners = subscribersByShowtime.get(key);
    if (!listeners) {
      listeners = new Set();
      subscribersByShowtime.set(key, listeners);
    }
    listeners.add(listener);

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = subscribersByShowtime.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        subscribersByShowtime.delete(key);
      }
    };
  }

  function publishSeatAvailabilityChanged({ showtimeId, reason, seatIds = [], occurredAt } = {}) {
    let event;
    let key;
    try {
      if (typeof showtimeId !== 'string' || !showtimeId.trim()) {
        throw new TypeError('showtimeId must be a non-empty string');
      }
      if (!VALID_REASON_SET.has(reason)) {
        throw new TypeError(`Unsupported seat availability event reason: ${String(reason)}`);
      }

      key = showtimeId.trim().toLowerCase();
      nextSeq += 1;
      // Strictly whitelist public non-PII fields; never attach holdId, holdToken, bookingCode, or actor info.
      event = Object.freeze({
        type: 'seat_availability.changed',
        version: 1,
        showtimeId: key,
        reason,
        seatIds: Object.freeze(normalizeSeatIds(seatIds)),
        occurredAt: toIsoTimestamp(occurredAt),
        seq: nextSeq,
      });
    } catch (err) {
      logger?.warn?.(
        {
          component: 'seat-availability-bus',
          showtimeId: typeof showtimeId === 'string' ? showtimeId.trim().toLowerCase() : null,
          reason: typeof reason === 'string' ? reason : null,
          errorMessage: err?.message,
        },
        'dropped invalid seat availability event without affecting committed state',
      );
      return { event: null, deliveredCount: 0 };
    }

    const listeners = subscribersByShowtime.get(key);
    if (!listeners || listeners.size === 0) {
      return { event, deliveredCount: 0 };
    }

    let deliveredCount = 0;
    for (const listener of [...listeners]) {
      try {
        listener(event);
        deliveredCount += 1;
      } catch (err) {
        logger?.warn?.(
          { showtimeId: key, reason, errorMessage: err?.message },
          'seat availability subscriber threw during notification',
        );
      }
    }
    return { event, deliveredCount };
  }

  function getStats() {
    let subscriberCount = 0;
    for (const listeners of subscribersByShowtime.values()) {
      subscriberCount += listeners.size;
    }
    return {
      showtimeCount: subscribersByShowtime.size,
      subscriberCount,
      lastSeq: nextSeq,
    };
  }

  return Object.freeze({
    subscribe,
    publishSeatAvailabilityChanged,
    getStats,
  });
}
