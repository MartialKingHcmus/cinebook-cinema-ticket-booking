function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeValue(value, ancestors) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Query filters cannot contain NaN or Infinity.');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new TypeError('Query filters must contain JSON-compatible values.');
  }

  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) {
      throw new TypeError('Query filters must contain valid Date values.');
    }
    return value.toISOString();
  }

  if (ancestors.has(value)) {
    throw new TypeError('Query filters must not contain cyclic values.');
  }
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      const normalized = [];
      const ownKeys = Reflect.ownKeys(value).filter((key) => key !== 'length');
      for (const key of ownKeys) {
        if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
          throw new TypeError('Query filter arrays cannot have custom properties.');
        }
      }

      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
          throw new TypeError('Query filters cannot contain accessor properties.');
        }
        if (descriptor.value === undefined) continue;
        normalized.push(normalizeValue(descriptor.value, ancestors));
      }
      return normalized;
    }

    if (!isPlainObject(value)) {
      throw new TypeError('Nested query filters must be plain objects, arrays, or valid Dates.');
    }

    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some((key) => typeof key !== 'string')) {
      throw new TypeError('Query filters cannot contain symbol keys.');
    }

    const enumerableKeys = Object.keys(value);
    if (ownKeys.length !== enumerableKeys.length) {
      throw new TypeError('Query filters cannot contain non-enumerable properties.');
    }

    const normalized = {};
    const keys = enumerableKeys.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
        throw new TypeError('Query filters cannot contain accessor properties.');
      }
      if (descriptor.value === undefined) continue;
      Object.defineProperty(normalized, key, {
        value: normalizeValue(descriptor.value, ancestors),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return normalized;
  } finally {
    ancestors.delete(value);
  }
}

export function normalizeQueryFilters(filters = {}) {
  if (!isPlainObject(filters)) {
    throw new TypeError('Query filters must be a plain object.');
  }
  return normalizeValue(filters, new WeakSet());
}

function requireSessionScope(sessionScope) {
  if (typeof sessionScope !== 'string' || sessionScope.trim() === '') {
    throw new TypeError('A non-secret session scope is required for actor-specific query keys.');
  }
  return sessionScope;
}

function resource(namespace) {
  return {
    all: () => [namespace],
    lists: () => [namespace, 'list'],
    list: (filters = {}) => [namespace, 'list', normalizeQueryFilters(filters)],
    detail: (id) => [namespace, 'detail', id],
    scoped: (sessionScope) => [namespace, 'session', requireSessionScope(sessionScope)],
    scopedList: (sessionScope, filters = {}) => [
      namespace,
      'session',
      requireSessionScope(sessionScope),
      'list',
      normalizeQueryFilters(filters),
    ],
    scopedDetail: (sessionScope, id) => [
      namespace,
      'session',
      requireSessionScope(sessionScope),
      'detail',
      id,
    ],
  };
}

export const queryKeys = {
  auth: resource('auth'),
  users: resource('users'),
  cinemas: resource('cinemas'),
  rooms: resource('rooms'),
  seatLayouts: resource('seat-layouts'),
  pricing: resource('pricing'),
  combos: resource('combos'),
  movies: resource('movies'),
  showtimes: resource('showtimes'),
  seatMap: resource('seat-map'),
  holds: resource('holds'),
  bookings: resource('bookings'),
  tickets: resource('tickets'),
  paymentResults: resource('payment-results'),
  reports: resource('reports'),
};
