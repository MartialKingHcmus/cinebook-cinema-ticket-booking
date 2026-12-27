import { describe, expect, it } from 'vitest';
import { buildQueryString } from './api-client.js';
import { normalizeQueryFilters, queryKeys } from './query-keys.js';

describe('query-key factories and JSON-safe filter normalization', () => {
  it('provides stable resource namespaces and detail/list boundaries', () => {
    expect(queryKeys.cinemas.all()).toEqual(['cinemas']);
    expect(queryKeys.rooms.lists()).toEqual(['rooms', 'list']);
    expect(queryKeys.movies.detail('m1')).toEqual(['movies', 'detail', 'm1']);
    expect(queryKeys.seatMap.all()).toEqual(['seat-map']);
  });

  it('sorts root and nested plain-object keys deterministically', () => {
    const first = queryKeys.movies.list({ z: 1, filter: { b: 2, a: 1 } });
    const second = queryKeys.movies.list({ filter: { a: 1, b: 2 }, z: 1 });

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('omits undefined object fields while preserving array order and JSON primitives', () => {
    expect(
      normalizeQueryFilters({
        z: undefined,
        nested: { later: undefined, value: null },
        tags: ['second', undefined, 'first'],
        active: false,
        page: 0,
      }),
    ).toEqual({ active: false, nested: { value: null }, page: 0, tags: ['second', 'first'] });
  });

  it('converts valid Dates to ISO strings at any nesting depth', () => {
    const date = new Date('2026-12-22T12:30:00.000Z');
    expect(normalizeQueryFilters({ date, nested: { dates: [date] } })).toEqual({
      date: '2026-12-22T12:30:00.000Z',
      nested: { dates: ['2026-12-22T12:30:00.000Z'] },
    });
  });

  it.each([
    ['null', null],
    ['array', []],
    ['Date', new Date('2026-01-01T00:00:00.000Z')],
    ['Map', new Map([['x', 1]])],
    ['Set', new Set(['x'])],
    ['string', 'not-an-object'],
  ])('requires a plain-object filter root instead of %s', (_label, value) => {
    expect(() => normalizeQueryFilters(value)).toThrow(TypeError);
  });

  it.each([
    ['Map', new Map([['x', 1]])],
    ['Set', new Set(['x'])],
    ['RegExp', /x/],
    ['boxed number', new Number(1)],
    [
      'class instance',
      new (class FilterValue {
        constructor() {
          this.x = 1;
        }
      })(),
    ],
  ])('rejects nested %s instead of collapsing it to an empty object', (_label, value) => {
    expect(() => normalizeQueryFilters({ nested: value })).toThrow(TypeError);
  });

  it('rejects NaN and positive/negative Infinity', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => normalizeQueryFilters({ value })).toThrow(/NaN or Infinity/);
    }
  });

  it.each([
    ['BigInt', 1n],
    ['symbol', Symbol('x')],
    ['function', () => 1],
  ])('rejects unsupported %s values', (_label, value) => {
    expect(() => normalizeQueryFilters({ value })).toThrow(/JSON-compatible/);
  });

  it('rejects invalid Dates with a controlled developer error', () => {
    expect(() => normalizeQueryFilters({ date: new Date('invalid') })).toThrow(/valid Date/);
  });

  it('rejects cyclic objects and arrays without overflowing the stack', () => {
    const object = {};
    object.self = object;
    const array = [];
    array.push(array);

    expect(() => normalizeQueryFilters({ object })).toThrow(/cyclic/);
    expect(() => normalizeQueryFilters({ array })).toThrow(/cyclic/);
  });

  it('allows repeated acyclic references and normalizes each occurrence', () => {
    const shared = { z: 2, a: 1 };
    expect(normalizeQueryFilters({ left: shared, right: shared })).toEqual({
      left: { a: 1, z: 2 },
      right: { a: 1, z: 2 },
    });
  });

  it('rejects symbol keys and accessor properties without invoking getters', () => {
    expect(() => normalizeQueryFilters({ [Symbol('private')]: 'value' })).toThrow(/symbol keys/);
    let reads = 0;
    const filters = {};
    Object.defineProperty(filters, 'computed', {
      enumerable: true,
      get() {
        reads += 1;
        return 'value';
      },
    });

    expect(() => normalizeQueryFilters(filters)).toThrow(/accessor properties/);
    expect(reads).toBe(0);
  });

  it('keeps array order and removes sparse/undefined array entries consistently', () => {
    const sparse = [];
    sparse[1] = 'second';
    sparse[3] = undefined;
    sparse[4] = 'fourth';
    expect(normalizeQueryFilters({ values: sparse })).toEqual({ values: ['second', 'fourth'] });
    expect(buildQueryString({ values: sparse })).toBe('?values=second&values=fourth');
    expect(normalizeQueryFilters({ values: ['b', 'a'] })).not.toEqual(
      normalizeQueryFilters({ values: ['a', 'b'] }),
    );
  });

  it('normalizes negative zero to the JSON-equivalent zero', () => {
    expect(normalizeQueryFilters({ zero: -0 })).toEqual({ zero: 0 });
  });

  it('requires a non-empty non-secret session scope for actor-specific cache keys', () => {
    expect(queryKeys.bookings.scopedList('guest-epoch-a', { page: 1 })).not.toEqual(
      queryKeys.bookings.scopedList('guest-epoch-b', { page: 1 }),
    );
    expect(() => queryKeys.bookings.scopedList('', { page: 1 })).toThrow(
      /non-secret session scope/,
    );
    expect(() => queryKeys.holds.scopedDetail(undefined, 'h1')).toThrow(/non-secret session scope/);
  });
});
