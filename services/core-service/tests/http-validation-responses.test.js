import net from 'node:net';
import { Writable } from 'node:stream';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as rootContracts from '@cinebook/contracts';
import {
  createPaginatedResponseSchema,
  createSuccessResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { AppError } from '@cinebook/contracts/http-errors';
import {
  DEFAULT_LIST_VALUED_HEADERS,
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  calendarDateSchema,
  createPaginationQuerySchema,
  createSortQuerySchema,
  getDefaultListValuedHeaders,
  isoUtcTimestampSchema,
  parseBody,
  parseHeaders,
  parseParams,
  parseQuery,
  strictIntQuerySchema,
  uuidSchema,
  zodIssuesToValidationDetails,
} from '@cinebook/contracts/http-validation';
import {
  buildPaginationMeta,
  sendNoContent,
  sendPaginated,
  sendSuccess,
} from '@cinebook/contracts/http-responses';
import {
  REQUEST_ID_HEADER,
  createServiceLoggerOptions,
  createTrustedInternalRequestIdMiddleware,
  isValidRequestId,
  runWithRequestContext,
} from '@cinebook/contracts/request-context';
import { createApp as createCoreApp } from '../src/app.js';
import { createApp as createNotificationApp } from '../../notification-service/src/app.js';
import { createApp as createPaymentApp } from '../../payment-service/src/app.js';

const settings = { webOrigin: 'http://localhost:5173' };
const VALID_UUID_V4 = '550e8400-e29b-41d4-a716-446655440000';
const VALID_UUID_V7 = '01955e6a-1b2c-7d3e-8f4a-5b6c7d8e9f01';

function createLogCapture(serviceName) {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  const logger = pino(createServiceLoggerOptions({ service: serviceName, level: 'info' }), stream);
  return {
    logger,
    raw: () => chunks.join(''),
  };
}

describe('M06.4 @cinebook/contracts/http-validation & http-responses unit & hardening contracts', () => {
  it('keeps root @cinebook/contracts purely wire schemas and enforces immutable list-header snapshot (M064-L01)', () => {
    expect(rootContracts.parseBody).toBeUndefined();
    expect(rootContracts.sendSuccess).toBeUndefined();
    expect(DEFAULT_PAGE).toBe(1);
    expect(DEFAULT_PAGE_SIZE).toBe(20);
    expect(MAX_PAGE_SIZE).toBe(100);

    expect(Array.isArray(DEFAULT_LIST_VALUED_HEADERS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_LIST_VALUED_HEADERS)).toBe(true);
    expect(getDefaultListValuedHeaders()).toBe(DEFAULT_LIST_VALUED_HEADERS);
    expect(() => DEFAULT_LIST_VALUED_HEADERS.push('x-evil')).toThrow(TypeError);
    expect(DEFAULT_LIST_VALUED_HEADERS).not.toContain('x-evil');
  });

  it('rejects malformed root shapes, preserves null-prototype Express queries, and validates factory configs fail-fast (M064-F02)', () => {
    const querySchema = createPaginationQuerySchema().extend(
      createSortQuerySchema({
        allowedFields: ['title', 'releaseDate'],
        defaultSort: 'releaseDate',
      }).shape,
    );

    // Reject missing/malformed root shapes for query, params, body
    for (const badRoot of [undefined, null, [], ['1'], 'page=1', 123, new Date(), new Map()]) {
      expect(() => parseQuery(querySchema, badRoot)).toThrow(AppError);
      expect(() => parseParams(z.object({ id: uuidSchema }), badRoot)).toThrow(AppError);
      expect(() => parseBody(z.object({ a: z.string() }), badRoot)).toThrow(AppError);
    }

    // Distinguish missing (undefined) vs malformed non-object root issue
    try {
      parseQuery(querySchema, undefined);
    } catch (e) {
      expect(e.details[0].issue).toBe('Query parameters are required');
    }
    try {
      parseQuery(querySchema, []);
    } catch (e) {
      expect(e.details[0].issue).toBe('Query parameters must be a plain object');
    }

    // Express null-prototype query object + nested null-prototype object preservation without mutation
    const nullProtoQuery = Object.assign(Object.create(null), {
      page: '2',
      pageSize: '25',
      filter: Object.assign(Object.create(null), { status: 'ACTIVE' }),
    });
    const nullProtoSchema = createPaginationQuerySchema().extend({
      filter: z.object({ status: z.enum(['ACTIVE']) }),
    });
    expect(parseQuery(nullProtoSchema, nullProtoQuery)).toEqual({
      page: 2,
      pageSize: 25,
      filter: { status: 'ACTIVE' },
    });
    expect(Object.getPrototypeOf(nullProtoQuery)).toBeNull();

    // Explicit array body opt-in preserved
    expect(parseBody(z.array(z.string()), ['a', 'b'], { allowArrayBody: true })).toEqual([
      'a',
      'b',
    ]);

    // Factory configuration validation errors must fail synchronously (RangeError / TypeError), never AppError
    expect(() => strictIntQuerySchema({ min: 10, max: 5 })).toThrow(RangeError);
    expect(() => strictIntQuerySchema({ min: 1, max: 10, defaultValue: 11 })).toThrow(RangeError);
    expect(() =>
      strictIntQuerySchema({ min: 1, max: 10, defaultValue: 5, required: true }),
    ).toThrow(TypeError);
    expect(() => createPaginationQuerySchema({ maxPageSize: 101 })).toThrow(RangeError);
    expect(() => createPaginationQuerySchema({ maxPageSize: 0 })).toThrow(RangeError);
    expect(() => createPaginationQuerySchema({ defaultPage: 0 })).toThrow(RangeError);
    expect(() => createPaginationQuerySchema({ defaultPageSize: 30, maxPageSize: 20 })).toThrow(
      RangeError,
    );
    expect(() => createSortQuerySchema({ allowedFields: [] })).toThrow(TypeError);
    expect(() => createSortQuerySchema({ allowedFields: ['a', 'a'] })).toThrow(TypeError);
    expect(() =>
      createSortQuerySchema({ allowedFields: ['title'], defaultSort: 'missing' }),
    ).toThrow(RangeError);
    expect(() =>
      createSortQuerySchema({ allowedFields: ['title'], defaultOrder: 'random' }),
    ).toThrow(RangeError);

    // Date & timestamp contracts: calendar date + offset ISO-8601 (supports both Z and +07:00 per pricing contract)
    expect(calendarDateSchema.safeParse('2026-12-23').success).toBe(true);
    expect(calendarDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(isoUtcTimestampSchema.safeParse('2026-12-23T08:00:00Z').success).toBe(true);
    expect(isoUtcTimestampSchema.safeParse('2026-12-23T15:00:00+07:00').success).toBe(true);
    expect(isoUtcTimestampSchema.safeParse('2026-12-23').success).toBe(false);
  });

  it('validates strict integers, sorts, and multi-value array opt-in without loose coercion', () => {
    const querySchema = createPaginationQuerySchema().extend(
      createSortQuerySchema({
        allowedFields: ['title', 'releaseDate'],
        defaultSort: 'releaseDate',
      }).shape,
    );

    expect(parseQuery(querySchema, {})).toEqual({
      page: 1,
      pageSize: 20,
      sort: 'releaseDate',
      order: 'asc',
    });

    for (const bad of [
      { page: '1abc' },
      { page: '1.5' },
      { page: '0' },
      { page: '-1' },
      { page: '' },
      { page: '  ' },
      { page: '01' },
      { page: { nested: '1' } },
      { page: ['1', '2'] },
      { pageSize: '101' },
      { pageSize: '0' },
      { sort: 'secretColumn' },
      { order: 'sideways' },
    ]) {
      let caught;
      try {
        parseQuery(querySchema, bad);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect(caught.status).toBe(400);
      expect(caught.code).toBe('INVALID_REQUEST');
    }

    const multiQuerySchema = z.object({ tag: z.array(z.string().min(1)).optional() });
    expect(
      parseQuery(multiQuerySchema, { tag: ['action', 'sci-fi'] }, { allowArrayKeys: ['tag'] }),
    ).toEqual({
      tag: ['action', 'sci-fi'],
    });
  });

  it('detects mixed-case duplicates in both rawHeaders and plain header objects while preserving list values (M064-F01)', () => {
    const headerSchema = z.object({
      'idempotency-key': uuidSchema,
      accept: z.string().min(1).optional(),
    });

    // Mixed-case duplicate singleton on plain fallback object MUST fail closed
    let mixedSingletonErr;
    try {
      parseHeaders(headerSchema, {
        'Idempotency-Key': VALID_UUID_V4,
        'idempotency-key': VALID_UUID_V7,
      });
    } catch (e) {
      mixedSingletonErr = e;
    }
    expect(mixedSingletonErr).toBeInstanceOf(AppError);
    expect(mixedSingletonErr.status).toBe(400);
    expect(mixedSingletonErr.details).toEqual([
      { path: 'headers.idempotency-key', issue: 'Duplicate singleton header is not allowed' },
    ]);

    // Mixed-case list header on plain fallback object preserves both values without discarding earlier one
    const mergedList = parseHeaders(headerSchema, {
      'Idempotency-Key': VALID_UUID_V4,
      Accept: 'application/json',
      accept: 'text/plain',
    });
    expect(mergedList).toEqual({
      'idempotency-key': VALID_UUID_V4,
      accept: 'application/json, text/plain',
    });

    // rawHeaders takes priority even when stale Node merged req.headers object exists
    const reqSim = {
      rawHeaders: ['Idempotency-Key', VALID_UUID_V4, 'idempotency-key', VALID_UUID_V7],
      headers: { 'idempotency-key': VALID_UUID_V7 },
    };
    expect(() => parseHeaders(headerSchema, reqSim)).toThrow(AppError);

    // allowDuplicateKeys preserves values explicitly as array without first/last authorization ambiguity
    const multiHeaderParsed = parseHeaders(
      z.object({ 'x-tag': z.array(z.string()) }),
      { rawHeaders: ['X-Tag', 'alpha', 'x-tag', 'beta'] },
      { allowDuplicateKeys: ['x-tag'] },
    );
    expect(multiHeaderParsed).toEqual({ 'x-tag': ['alpha', 'beta'] });

    // Security-sensitive headers cannot opt into allowDuplicateKeys OR listValuedHeaders
    for (const sensitive of [
      'authorization',
      'Authorization',
      'proxy-authorization',
      'cookie',
      'set-cookie',
      'host',
      'origin',
      'idempotency-key',
      'x-api-key',
      'x-hold-token',
      'x-request-id',
      'x-webhook-signature',
      'X-Webhook-Event-Id',
      'x-webhook-timestamp',
    ]) {
      expect(() => parseHeaders(headerSchema, {}, { allowDuplicateKeys: [sensitive] })).toThrow(
        TypeError,
      );
      expect(() => parseHeaders(headerSchema, {}, { listValuedHeaders: [sensitive] })).toThrow(
        TypeError,
      );
    }

    // Mixed-case duplicate webhook headers must fail closed
    for (const [upper, lower] of [
      ['Authorization', 'authorization'],
      ['X-Webhook-Event-Id', 'x-webhook-event-id'],
      ['X-Webhook-Timestamp', 'x-webhook-timestamp'],
      ['X-Webhook-Signature', 'x-webhook-signature'],
    ]) {
      expect(() =>
        parseHeaders(z.object({}).passthrough(), {
          rawHeaders: [upper, 'val-1', lower, 'val-2'],
        }),
      ).toThrow(AppError);
    }
  });

  it('redacts alphanumeric user-controlled keys while preserving static schema provenance (M064-F03-R01)', () => {
    const provenanceSchema = z
      .object({
        title: z.string().min(5),
        records: z
          .record(
            z.string(),
            z.object({
              status: z.enum(['ACTIVE', 'INACTIVE']),
            }),
          )
          .optional(),
        items: z
          .array(
            z.object({
              code: z.string().min(3),
            }),
          )
          .optional(),
        customHost: z
          .string()
          .superRefine((_v, ctx) => {
            ctx.addIssue({
              code: 'custom',
              path: ['SYNTH_CUSTOM_ABC123'],
              message: 'raw custom leak',
            });
          })
          .optional(),
      })
      .strict();

    let bodyErr;
    try {
      parseBody(provenanceSchema, {
        title: 'ok',
        records: {
          SYNTH_TOKEN_ABC123: { status: 'INVALID' },
        },
        items: [{ code: 'x' }],
        customHost: 'val',
        SYNTH_KEY_ABC123: 'val',
      });
    } catch (e) {
      bodyErr = e;
    }

    expect(bodyErr).toBeInstanceOf(AppError);
    const serialized = JSON.stringify(bodyErr.details);
    expect(serialized).not.toContain('SYNTH_KEY_ABC123');
    expect(serialized).not.toContain('SYNTH_TOKEN_ABC123');
    expect(serialized).not.toContain('SYNTH_CUSTOM_ABC123');
    expect(bodyErr.details).toEqual([
      { path: 'title', issue: 'Value is below minimum allowed' },
      { path: 'records.<dynamic_key>.status', issue: 'Unsupported value' },
      { path: 'items.0.code', issue: 'Value is below minimum allowed' },
      { path: 'customHost.<invalid_field>', issue: 'Invalid value' },
      { path: '<unrecognized_field>', issue: 'Unrecognized field' },
    ]);

    // Map schema keys are redacted as <dynamic_key> while preserving value field provenance
    const mapSchema = z.map(z.string(), z.object({ count: z.number().int() }));
    const mapParsed = mapSchema.safeParse(new Map([['SYNTH_MAP_ABC123', { count: 'nan' }]]));
    expect(mapParsed.success).toBe(false);
    const mapDetails = zodIssuesToValidationDetails(mapParsed.error, {
      fallbackPath: 'body',
      schema: mapSchema,
    });
    expect(JSON.stringify(mapDetails)).not.toContain('SYNTH_MAP_ABC123');
    expect(mapDetails).toEqual([{ path: '<dynamic_key>.count', issue: 'Invalid field type' }]);

    // Explicit caller safePaths preserves a developer-chosen non-shape path segment
    let safePathErr;
    try {
      parseBody(
        z.object({
          payload: z.string().superRefine((_v, ctx) => {
            ctx.addIssue({ code: 'custom', path: ['explicitSafeField'], message: 'custom' });
          }),
        }),
        { payload: 'abc' },
        { safePaths: ['payload.explicitSafeField'] },
      );
    } catch (e) {
      safePathErr = e;
    }
    expect(safePathErr.details).toEqual([
      { path: 'payload.explicitSafeField', issue: 'Invalid value' },
    ]);

    // Repeated unknown query parameter redacts key; repeated known schema field preserves key
    const querySchema = z.object({ page: z.string().optional() });
    let unknownQueryErr;
    try {
      parseQuery(querySchema, { SYNTH_QUERY_ABC123: ['1', '2'] });
    } catch (e) {
      unknownQueryErr = e;
    }
    expect(JSON.stringify(unknownQueryErr.details)).not.toContain('SYNTH_QUERY_ABC123');
    expect(unknownQueryErr.details).toEqual([
      { path: '<unrecognized_field>', issue: 'Repeated query parameter is not allowed' },
    ]);

    let knownQueryErr;
    try {
      parseQuery(querySchema, { page: ['1', '2'] });
    } catch (e) {
      knownQueryErr = e;
    }
    expect(knownQueryErr.details).toEqual([
      { path: 'page', issue: 'Repeated query parameter is not allowed' },
    ]);

    // Duplicate unknown header redacts header name; duplicate known singleton header preserves canonical name
    const headerSchema = z.object({ accept: z.string().optional() });
    let unknownHeaderErr;
    try {
      parseHeaders(headerSchema, {
        rawHeaders: ['x-synth-abc123', 'one', 'X-Synth-ABC123', 'two'],
      });
    } catch (e) {
      unknownHeaderErr = e;
    }
    expect(JSON.stringify(unknownHeaderErr.details).toLowerCase()).not.toContain('x-synth-abc123');
    expect(unknownHeaderErr.details).toEqual([
      { path: 'headers.<unrecognized_header>', issue: 'Duplicate singleton header is not allowed' },
    ]);
  });

  it('redacts untrusted numeric custom paths & dynamic numeric keys while preserving in-bounds array/tuple indices (M064-F03-R02)', () => {
    // 1. Root numeric custom issue on object schema -> redacted as <invalid_field>
    const rootNumericSchema = z.object({ title: z.string() }).superRefine((_v, ctx) => {
      ctx.addIssue({
        code: 'custom',
        path: [987654321],
        message: 'leak_num:987654321',
      });
    });
    let rootNumErr;
    try {
      parseBody(rootNumericSchema, { title: 'ok' });
    } catch (e) {
      rootNumErr = e;
    }
    expect(rootNumErr.details).toEqual([{ path: '<invalid_field>', issue: 'Invalid value' }]);
    expect(JSON.stringify(rootNumErr.details)).not.toContain('987654321');

    // 2. Numeric custom path under z.record & numeric Map key -> <dynamic_key>
    const recNumericOnlySchema = z.object({
      records: z
        .record(z.string(), z.object({ status: z.enum(['ACTIVE']) }))
        .superRefine((_val, ctx) => {
          ctx.addIssue({
            code: 'custom',
            path: [876543210],
            message: 'leak_rec_num:876543210',
          });
        }),
    });
    let recNumErr;
    try {
      parseBody(recNumericOnlySchema, {
        records: { 543210987: { status: 'ACTIVE' } },
      });
    } catch (e) {
      recNumErr = e;
    }
    expect(recNumErr.details).toEqual([{ path: 'records.<dynamic_key>', issue: 'Invalid value' }]);
    expect(JSON.stringify(recNumErr.details)).not.toContain('876543210');
    expect(JSON.stringify(recNumErr.details)).not.toContain('543210987');

    const numericDynamicSchema = z.object({
      records: z.record(z.string(), z.object({ status: z.enum(['ACTIVE']) })).optional(),
      items: z
        .array(z.object({ code: z.string().min(3) }))
        .superRefine((_arr, ctx) => {
          ctx.addIssue({
            code: 'custom',
            path: [765432109],
            message: 'leak_oob_num:765432109',
          });
        })
        .optional(),
      either: z
        .union([z.string(), z.array(z.string())])
        .superRefine((_val, ctx) => {
          ctx.addIssue({
            code: 'custom',
            path: [654321098],
            message: 'leak_union_num:654321098',
          });
        })
        .optional(),
      pair: z.tuple([z.string(), z.number().int()]).rest(z.string().min(5)).optional(),
    });

    let dynErr;
    try {
      parseBody(numericDynamicSchema, {
        records: { SYNTH_TOKEN_ABC123: { status: 'BAD' } },
        items: [{ code: 'x' }],
        either: 'not-an-array',
        pair: ['ok', 'bad-int', 'ab'],
      });
    } catch (e) {
      dynErr = e;
    }
    const serialized = JSON.stringify(dynErr.details);
    for (const sentinel of ['SYNTH_TOKEN_ABC123', '765432109', '654321098']) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(dynErr.details).toEqual([
      { path: 'records.<dynamic_key>.status', issue: 'Unsupported value' },
      { path: 'items.0.code', issue: 'Value is below minimum allowed' },
      { path: 'items.<invalid_field>', issue: 'Invalid value' },
      { path: 'either.<invalid_field>', issue: 'Invalid value' },
      { path: 'pair.2', issue: 'Value is below minimum allowed' },
      { path: 'pair.1', issue: 'Invalid field type' },
    ]);

    // 3. Direct z.map with numeric key -> <dynamic_key>.count
    const numericMapSchema = z.map(z.number(), z.object({ count: z.number().int() }));
    const numericMapParsed = numericMapSchema.safeParse(new Map([[987654321, { count: 'nan' }]]));
    expect(numericMapParsed.success).toBe(false);
    const numericMapDetails = zodIssuesToValidationDetails(numericMapParsed.error, {
      fallbackPath: 'body',
      schema: numericMapSchema,
    });
    expect(JSON.stringify(numericMapDetails)).not.toContain('987654321');
    expect(numericMapDetails).toEqual([
      { path: '<dynamic_key>.count', issue: 'Invalid field type' },
    ]);

    // 4. Direct zodIssuesToValidationDetails provenance probes (conservative without input vs verified with input)
    const probeSchema = z.object({
      records: z.record(z.string(), z.unknown()),
      items: z.array(z.object({ code: z.string() })),
    });
    const fakeZodErr = {
      issues: [
        { code: 'custom', path: [987654321], message: 'leak' },
        { code: 'custom', path: ['records', 987654321], message: 'leak' },
        { code: 'custom', path: ['items', 0, 'code'], message: 'bad' },
        { code: 'custom', path: ['items', 987654321], message: 'leak' },
        { code: 'custom', path: ['records', 'SYNTH_TOKEN_ABC123'], message: 'leak' },
      ],
    };
    expect(
      zodIssuesToValidationDetails(fakeZodErr, { fallbackPath: 'body', schema: probeSchema }),
    ).toEqual([
      { path: '<invalid_field>', issue: 'Invalid value' },
      { path: 'records.<dynamic_key>', issue: 'Invalid value' },
      { path: 'items.<invalid_field>.<invalid_field>', issue: 'Invalid value' },
      { path: 'items.<invalid_field>', issue: 'Invalid value' },
      { path: 'records.<dynamic_key>', issue: 'Invalid value' },
    ]);
    expect(
      zodIssuesToValidationDetails(fakeZodErr, {
        fallbackPath: 'body',
        schema: probeSchema,
        input: { records: {}, items: [{ code: 'x' }] },
      }),
    ).toEqual([
      { path: '<invalid_field>', issue: 'Invalid value' },
      { path: 'records.<dynamic_key>', issue: 'Invalid value' },
      { path: 'items.0.code', issue: 'Invalid value' },
      { path: 'items.<invalid_field>', issue: 'Invalid value' },
      { path: 'records.<dynamic_key>', issue: 'Invalid value' },
    ]);
  });

  it('enforces fail-closed numeric bounds across default, prefault, pipe, absent field, standalone mapper, unsafe integer, and tuple missing element (M064-F03-R02-A)', () => {
    // 1. default / prefault wrappers around arrays cannot bypass bounds verification
    const defaultPrefaultSchema = z.object({
      defItems: z
        .array(z.string())
        .default([])
        .superRefine((_v, ctx) => {
          ctx.addIssue({ code: 'custom', path: [987654321], message: 'leak_def:987654321' });
        }),
      prefaultItems: z
        .array(z.string())
        .prefault([])
        .superRefine((_v, ctx) => {
          ctx.addIssue({ code: 'custom', path: [876543210], message: 'leak_prefault:876543210' });
        }),
    });
    let defErr;
    try {
      parseBody(defaultPrefaultSchema, {});
    } catch (e) {
      defErr = e;
    }
    expect(defErr.details).toEqual([
      { path: 'defItems.<invalid_field>', issue: 'Invalid value' },
      { path: 'prefaultItems.<invalid_field>', issue: 'Invalid value' },
    ]);
    expect(JSON.stringify(defErr.details)).not.toContain('987654321');
    expect(JSON.stringify(defErr.details)).not.toContain('876543210');

    // 2. pipe / transform boundary fails closed unless developer explicitly opts in via safePaths
    const pipeSchema = z.object({
      pipedItems: z
        .string()
        .transform((s) => s.split(','))
        .pipe(
          z.array(z.string()).superRefine((_v, ctx) => {
            ctx.addIssue({ code: 'custom', path: [765432109], message: 'leak_pipe:765432109' });
          }),
        ),
    });
    let pipeErr;
    try {
      parseBody(pipeSchema, { pipedItems: 'a,b' });
    } catch (e) {
      pipeErr = e;
    }
    expect(pipeErr.details).toEqual([
      { path: 'pipedItems.<invalid_field>', issue: 'Invalid value' },
    ]);
    expect(JSON.stringify(pipeErr.details)).not.toContain('765432109');

    const explicitPipeSchema = z.object({
      pipedItems: z
        .string()
        .transform((s) => s.split(','))
        .pipe(z.array(z.string().min(5))),
    });
    let explicitPipeErr;
    try {
      parseBody(explicitPipeSchema, { pipedItems: 'a,bc' }, { safePaths: ['pipedItems.0'] });
    } catch (e) {
      explicitPipeErr = e;
    }
    expect(explicitPipeErr.details).toEqual([
      { path: 'pipedItems.0', issue: 'Value is below minimum allowed' },
      { path: 'pipedItems.<invalid_field>', issue: 'Value is below minimum allowed' },
    ]);

    // 3. Declared array field absent from supplied input fails closed
    const absentFieldSchema = z
      .object({
        absentItems: z.array(z.string()).optional(),
      })
      .superRefine((_v, ctx) => {
        ctx.addIssue({
          code: 'custom',
          path: ['absentItems', 654321098],
          message: 'leak_absent:654321098',
        });
      });
    let absentErr;
    try {
      parseBody(absentFieldSchema, {});
    } catch (e) {
      absentErr = e;
    }
    expect(absentErr.details).toEqual([
      { path: 'absentItems.<invalid_field>', issue: 'Invalid value' },
    ]);
    expect(JSON.stringify(absentErr.details)).not.toContain('654321098');

    // 4. Standalone mapper without input fails closed even on valid numeric path; unsafe integer fails closed
    const unsafeInt = Number.MAX_SAFE_INTEGER + 10;
    const standaloneSchema = z.object({
      items: z.array(z.object({ code: z.string() })),
    });
    const standaloneIssues = {
      issues: [
        { code: 'custom', path: ['items', 987654321], message: 'leak' },
        { code: 'custom', path: ['items', unsafeInt], message: 'leak' },
        { code: 'custom', path: ['items', -1], message: 'leak' },
        { code: 'custom', path: ['items', 1.5], message: 'leak' },
      ],
    };
    const standaloneNoInput = zodIssuesToValidationDetails(standaloneIssues, {
      fallbackPath: 'body',
      schema: standaloneSchema,
    });
    expect(standaloneNoInput).toEqual([
      { path: 'items.<invalid_field>', issue: 'Invalid value' },
      { path: 'items.<invalid_field>', issue: 'Invalid value' },
      { path: 'items.<invalid_field>', issue: 'Invalid value' },
      { path: 'items.<invalid_field>', issue: 'Invalid value' },
    ]);
    expect(JSON.stringify(standaloneNoInput)).not.toContain(String(unsafeInt));

    // 5. Missing required tuple elements preserve declared slot when real array present, reject arbitrary numeric / absent tuple
    const tupleSchema = z.object({
      pair: z.tuple([z.string(), z.number().int()]),
    });
    let tupleTooShortErr;
    try {
      parseBody(tupleSchema, { pair: ['only-one'] });
    } catch (e) {
      tupleTooShortErr = e;
    }
    expect(tupleTooShortErr.details).toEqual([
      { path: 'pair', issue: 'Value is below minimum allowed' },
    ]);

    let tupleMissingElemErr;
    try {
      parseBody(tupleSchema, { pair: ['only-one', undefined] });
    } catch (e) {
      tupleMissingElemErr = e;
    }
    expect(tupleMissingElemErr.details).toEqual([{ path: 'pair.1', issue: 'Invalid field type' }]);

    const tupleCustomSlotSchema = z
      .object({
        pair: z.tuple([z.string(), z.number().int()]).optional(),
      })
      .superRefine((_v, ctx) => {
        ctx.addIssue({ code: 'custom', path: ['pair', 1], message: 'slot' });
        ctx.addIssue({ code: 'custom', path: ['pair', 987654321], message: 'leak:987654321' });
      });
    let tuplePresentCustomErr;
    try {
      parseBody(tupleCustomSlotSchema, { pair: ['only-one', 2] });
    } catch (e) {
      tuplePresentCustomErr = e;
    }
    expect(tuplePresentCustomErr.details).toEqual([
      { path: 'pair.1', issue: 'Invalid value' },
      { path: 'pair.<invalid_field>', issue: 'Invalid value' },
    ]);

    // Missing element fixed tuple position preserves declared slot when array is present, rejects arbitrary & absent
    expect(
      zodIssuesToValidationDetails(
        {
          issues: [
            { code: 'custom', path: ['pair', 1], message: 'missing slot' },
            { code: 'custom', path: ['pair', 987654321], message: 'leak' },
          ],
        },
        { fallbackPath: 'body', schema: tupleCustomSlotSchema, input: { pair: ['only-one'] } },
      ),
    ).toEqual([
      { path: 'pair.1', issue: 'Invalid value' },
      { path: 'pair.<invalid_field>', issue: 'Invalid value' },
    ]);

    let tupleAbsentErr;
    try {
      parseBody(tupleCustomSlotSchema, {});
    } catch (e) {
      tupleAbsentErr = e;
    }
    expect(tupleAbsentErr.details).toEqual([
      { path: 'pair.<invalid_field>', issue: 'Invalid value' },
      { path: 'pair.<invalid_field>', issue: 'Invalid value' },
    ]);
  });

  it('prevents synthetic secret leakage from custom issue messages, dynamic keys, and unknown fields (M064-F03)', () => {
    const sentinelSchema = z
      .object({
        secretVal: z.string().refine(
          (v) => v.length > 99,
          (v) => ({ message: `bad_secret_msg:${v}` }),
        ),
        nested: z
          .object({
            inner: z.string().superRefine((v, ctx) => {
              ctx.addIssue({ code: 'custom', message: `nested_secret_${v}` });
            }),
          })
          .strict(),
      })
      .strict();

    let err;
    try {
      parseBody(sentinelSchema, {
        secretVal: 'SYNTH_REFINE_SECRET_111',
        nested: {
          inner: 'SYNTH_NESTED_SECRET_222',
          'unknown=SYNTH_KEY_333': 'SYNTH_VAL_444',
        },
        'top=SYNTH_TOP_KEY_555': 'SYNTH_TOP_VAL_666',
      });
    } catch (e) {
      err = e;
    }

    expect(err).toBeInstanceOf(AppError);
    const serialized = JSON.stringify(err.details);
    expect(serialized).not.toContain('SYNTH_REFINE_SECRET_111');
    expect(serialized).not.toContain('SYNTH_NESTED_SECRET_222');
    expect(serialized).not.toContain('SYNTH_KEY_333');
    expect(serialized).not.toContain('SYNTH_VAL_444');
    expect(serialized).not.toContain('SYNTH_TOP_KEY_555');
    expect(serialized).not.toContain('SYNTH_TOP_VAL_666');

    expect(err.details).toEqual([
      { path: 'secretVal', issue: 'Invalid value' },
      { path: 'nested.inner', issue: 'Invalid value' },
      { path: 'nested.<unrecognized_field>', issue: 'Unrecognized field' },
      { path: '<unrecognized_field>', issue: 'Unrecognized field' },
    ]);

    // Developer-controlled safeMessages map IS preserved cleanly via safeMessageKey
    const explicitSchema = z.object({
      promoCode: z.string().refine((v) => v.startsWith('CBK'), {
        message: 'SYNTH_SHOULD_NOT_APPEAR',
        params: { safeMessageKey: 'PROMO_PREFIX' },
      }),
    });
    let safeErr;
    try {
      parseBody(
        explicitSchema,
        { promoCode: 'SYNTH_USER_PROMO_888' },
        { safeMessages: { PROMO_PREFIX: 'Promo code must start with CBK' } },
      );
    } catch (e) {
      safeErr = e;
    }
    expect(safeErr.details).toEqual([
      { path: 'promoCode', issue: 'Promo code must start with CBK' },
    ]);
    expect(JSON.stringify(safeErr.details)).not.toContain('SYNTH_USER_PROMO_888');
  });

  it('enforces F04 response boundaries: rejects undefined data, 204/205 statuses, unsafe pagination, while keeping valid null & headersSent guards', () => {
    const fakeRes = {
      status() {
        return this;
      },
      json(body) {
        return body;
      },
      setHeader() {},
    };

    expect(() => sendSuccess(fakeRes, { id: VALID_UUID_V4 }, undefined)).toThrow(TypeError);
    expect(sendSuccess(fakeRes, { id: VALID_UUID_V4 }, null)).toEqual({
      data: null,
      meta: { requestId: VALID_UUID_V4 },
    });

    expect(() => sendSuccess(fakeRes, {}, {}, { status: 204 })).toThrow(RangeError);
    expect(() => sendSuccess(fakeRes, {}, {}, { status: 205 })).toThrow(RangeError);
    expect(() =>
      sendPaginated(
        fakeRes,
        {},
        { items: [], page: 1, pageSize: 20, totalItems: 0 },
        { status: 205 },
      ),
    ).toThrow(RangeError);

    expect(() =>
      buildPaginationMeta({
        page: Number.MAX_SAFE_INTEGER + 1,
        pageSize: 20,
        totalItems: 0,
        requestId: VALID_UUID_V4,
      }),
    ).toThrow(RangeError);
    expect(() =>
      buildPaginationMeta({
        page: 1,
        pageSize: 20,
        totalItems: Number.NaN,
        requestId: VALID_UUID_V4,
      }),
    ).toThrow(RangeError);
    expect(() =>
      buildPaginationMeta({
        page: 1,
        pageSize: 20,
        totalItems: Number.POSITIVE_INFINITY,
        requestId: VALID_UUID_V4,
      }),
    ).toThrow(RangeError);

    const sentRes = {
      headersSent: true,
      status() {
        throw new Error('must not mutate status when headersSent');
      },
      json() {
        throw new Error('must not write body when headersSent');
      },
      end() {
        throw new Error('must not end when headersSent');
      },
      setHeader() {
        throw new Error('must not set headers when headersSent');
      },
    };
    expect(sendSuccess(sentRes, { id: VALID_UUID_V4 }, { ok: true })).toBeUndefined();
    expect(
      sendPaginated(
        sentRes,
        { id: VALID_UUID_V4 },
        { items: [], page: 1, pageSize: 20, totalItems: 0 },
      ),
    ).toBeUndefined();
    expect(sendNoContent(sentRes, { id: VALID_UUID_V4 })).toBeUndefined();
  });
});

describe.each([
  ['core', createCoreApp],
  ['payment', createPaymentApp],
  ['notification', createNotificationApp],
])(
  'M06.4 three-service HTTP parser & response integration (%s)',
  (serviceName, createServiceApp) => {
    function mountProbeRouter() {
      let observedRawQueryUnmutated = false;
      const router = express.Router();
      router.use((req, _res, next) => {
        req.internalAuth = { authenticated: true };
        next();
      });
      router.use(createTrustedInternalRequestIdMiddleware({ requireHeader: true }));

      const querySchema = createPaginationQuerySchema().extend(
        createSortQuerySchema({ allowedFields: ['name', 'createdAt'], defaultSort: 'name' }).shape,
      );
      const paramSchema = z.object({ itemId: uuidSchema });
      const strictBodySchema = z
        .object({
          title: z
            .string()
            .min(1)
            .max(60)
            .refine(
              (v) => v !== 'forbidden',
              (v) => ({ message: `raw_leak:${v}` }),
            ),
          records: z
            .record(
              z.string(),
              z.object({
                status: z.enum(['ACTIVE']),
              }),
            )
            .optional(),
        })
        .strict();

      router.get('/items', (req, res) => {
        const before = JSON.stringify(req.query);
        const query = parseQuery(querySchema, req.query);
        observedRawQueryUnmutated = JSON.stringify(req.query) === before;
        const headers = parseHeaders(
          z.object({ 'if-none-match': z.string().min(1).optional() }),
          req,
        );
        return sendPaginated(res, req, {
          items: [
            { page: query.page, sort: query.sort, ifNoneMatch: headers['if-none-match'] ?? null },
          ],
          page: query.page,
          pageSize: query.pageSize,
          totalItems: 0,
        });
      });

      router.post('/items/:itemId', (req, res) => {
        const params = parseParams(paramSchema, req.params);
        const headers = parseHeaders(z.object({ 'idempotency-key': uuidSchema }), req);
        const body = parseBody(strictBodySchema, req.body);
        return sendSuccess(
          res,
          req,
          {
            id: params.itemId,
            title: body.title,
            idempotencyKey: headers['idempotency-key'],
          },
          { status: 201 },
        );
      });

      router.post('/items-numeric', (req, res) => {
        const numericBodySchema = z
          .object({
            items: z.array(z.object({ code: z.string().min(3) })).superRefine((_arr, ctx) => {
              ctx.addIssue({
                code: 'custom',
                path: [765432109],
                message: 'http_oob:765432109',
              });
            }),
            records: z
              .record(z.string(), z.object({ status: z.enum(['ACTIVE']) }))
              .superRefine((_rec, ctx) => {
                ctx.addIssue({
                  code: 'custom',
                  path: [876543210],
                  message: 'http_rec_num:876543210',
                });
              }),
          })
          .superRefine((_root, ctx) => {
            ctx.addIssue({
              code: 'custom',
              path: [987654321],
              message: 'http_root_num:987654321',
            });
          });
        const body = parseBody(numericBodySchema, req.body);
        return sendSuccess(res, req, body);
      });

      router.post('/items-numeric-boundaries', (req, res) => {
        const boundarySchema = z.object({
          defArr: z
            .array(z.string())
            .default([])
            .superRefine((_v, ctx) => {
              ctx.addIssue({
                code: 'custom',
                path: [987654321],
                message: 'http_def:987654321',
              });
            }),
          pipedArr: z
            .string()
            .transform((s) => s.split(','))
            .pipe(
              z.array(z.string()).superRefine((_v, ctx) => {
                ctx.addIssue({
                  code: 'custom',
                  path: [876543210],
                  message: 'http_pipe:876543210',
                });
              }),
            ),
          pair: z.tuple([z.string(), z.number().int()]),
        });
        const body = parseBody(boundarySchema, req.body);
        return sendSuccess(res, req, body);
      });

      router.post('/items-numeric-absent', (req, res) => {
        const absentSchema = z
          .object({
            absentArr: z.array(z.string()).optional(),
          })
          .superRefine((_v, ctx) => {
            ctx.addIssue({
              code: 'custom',
              path: ['absentArr', 765432109],
              message: 'http_absent:765432109',
            });
          });
        const body = parseBody(absentSchema, req.body);
        return sendSuccess(res, req, body);
      });

      router.get('/nullable', (req, res) => sendSuccess(res, req, null));

      router.delete('/items/:itemId', (req, res) => {
        parseParams(paramSchema, req.params);
        return sendNoContent(res, req);
      });

      return { router, wasRawQueryUnmutated: () => observedRawQueryUnmutated };
    }

    it('enforces F01-F04 security boundaries over real HTTP and M06.3 middleware with zero log/body leaks', async () => {
      const capture = createLogCapture(serviceName);
      const probe = mountProbeRouter();
      const app = createServiceApp({
        database: { raw: async () => [{ '?column?': 1 }] },
        settings,
        logger: capture.logger,
        internalRouter: probe.router,
      });

      const resNull = await request(app)
        .get('/internal/nullable')
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .expect(200);
      expect(resNull.body).toEqual({ data: null, meta: { requestId: VALID_UUID_V7 } });

      const pageSchema = createPaginatedResponseSchema(
        z.object({ page: z.number(), sort: z.string(), ifNoneMatch: z.string().nullable() }),
      );
      const resPage = await request(app)
        .get('/internal/items')
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .set('If-None-Match', '"v1", "v2"')
        .expect(200);
      expect(probe.wasRawQueryUnmutated()).toBe(true);
      expect(pageSchema.safeParse(resPage.body).success).toBe(true);

      const badBody = await request(app)
        .post(`/internal/items/${VALID_UUID_V4}`)
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .set('Idempotency-Key', VALID_UUID_V4)
        .send({
          title: 'forbidden',
          'secretKey=SYNTH_HTTP_KEY_999': 'SYNTH_HTTP_VAL_999',
          SYNTH_KEY_ABC123: 'SYNTH_VAL_ABC123',
          records: { SYNTH_TOKEN_ABC123: { status: 'BAD' } },
        })
        .expect(422);
      expect(validationErrorResponseSchema.safeParse(badBody.body).success).toBe(true);
      expect(JSON.stringify(badBody.body)).not.toContain('SYNTH_HTTP_KEY_999');
      expect(JSON.stringify(badBody.body)).not.toContain('SYNTH_HTTP_VAL_999');
      expect(JSON.stringify(badBody.body)).not.toContain('SYNTH_KEY_ABC123');
      expect(JSON.stringify(badBody.body)).not.toContain('SYNTH_VAL_ABC123');
      expect(JSON.stringify(badBody.body)).not.toContain('SYNTH_TOKEN_ABC123');
      expect(JSON.stringify(badBody.body)).not.toContain('raw_leak');
      expect(badBody.body.error.details).toEqual([
        { path: 'title', issue: 'Invalid value' },
        { path: 'records.<dynamic_key>.status', issue: 'Unsupported value' },
        { path: '<unrecognized_field>', issue: 'Unrecognized field' },
        { path: '<unrecognized_field>', issue: 'Unrecognized field' },
      ]);
      expect(capture.raw()).not.toContain('SYNTH_HTTP_KEY_999');
      expect(capture.raw()).not.toContain('SYNTH_HTTP_VAL_999');
      expect(capture.raw()).not.toContain('SYNTH_KEY_ABC123');
      expect(capture.raw()).not.toContain('SYNTH_TOKEN_ABC123');

      const numericHttpRes = await request(app)
        .post('/internal/items-numeric')
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .send({
          items: [{ code: 'x' }],
          records: { 543210987: { status: 'ACTIVE' } },
        })
        .expect(422);
      expect(validationErrorResponseSchema.safeParse(numericHttpRes.body).success).toBe(true);
      expect(numericHttpRes.body.error.details).toEqual([
        { path: 'items.0.code', issue: 'Value is below minimum allowed' },
        { path: 'items.<invalid_field>', issue: 'Invalid value' },
        { path: 'records.<dynamic_key>', issue: 'Invalid value' },
        { path: '<invalid_field>', issue: 'Invalid value' },
      ]);
      const serializedNumericBody = JSON.stringify(numericHttpRes.body);
      for (const sentinel of ['987654321', '876543210', '765432109', '543210987']) {
        expect(serializedNumericBody).not.toContain(sentinel);
        expect(capture.raw()).not.toContain(sentinel);
      }

      const boundaryHttpRes = await request(app)
        .post('/internal/items-numeric-boundaries')
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .send({
          pipedArr: 'a,b',
          pair: ['only-one', undefined],
        })
        .expect(422);
      expect(validationErrorResponseSchema.safeParse(boundaryHttpRes.body).success).toBe(true);
      expect(boundaryHttpRes.body.error.details).toEqual([
        { path: 'defArr.<invalid_field>', issue: 'Invalid value' },
        { path: 'pipedArr.<invalid_field>', issue: 'Invalid value' },
        { path: 'pair.1', issue: 'Invalid field type' },
      ]);

      const absentHttpRes = await request(app)
        .post('/internal/items-numeric-absent')
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .send({})
        .expect(422);
      expect(validationErrorResponseSchema.safeParse(absentHttpRes.body).success).toBe(true);
      expect(absentHttpRes.body.error.details).toEqual([
        { path: 'absentArr.<invalid_field>', issue: 'Invalid value' },
      ]);

      const serializedBoundaryBody =
        JSON.stringify(boundaryHttpRes.body) + JSON.stringify(absentHttpRes.body);
      for (const sentinel of ['987654321', '876543210', '765432109']) {
        expect(serializedBoundaryBody).not.toContain(sentinel);
        expect(capture.raw()).not.toContain(sentinel);
      }

      const dupUnknownQuery = await request(app)
        .get('/internal/items?SYNTH_QUERY_ABC123=1&SYNTH_QUERY_ABC123=2')
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .expect(400);
      expect(dupUnknownQuery.body.error.details).toEqual([
        { path: '<unrecognized_field>', issue: 'Repeated query parameter is not allowed' },
      ]);
      expect(JSON.stringify(dupUnknownQuery.body)).not.toContain('SYNTH_QUERY_ABC123');

      const created = await request(app)
        .post(`/internal/items/${VALID_UUID_V4}`)
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .set('Idempotency-Key', VALID_UUID_V4)
        .send({ title: 'Avatar 3' })
        .expect(201);
      expect(
        createSuccessResponseSchema(
          z.object({ id: z.string(), title: z.string(), idempotencyKey: z.string() }),
        ).safeParse(created.body).success,
      ).toBe(true);

      // Duplicate mixed-case singleton headers over real raw HTTP/TCP socket
      const server = app.listen(0, '127.0.0.1');
      await new Promise((r) => server.once('listening', r));
      try {
        const port = server.address().port;
        const sendRawHttp = (extraHeaders) =>
          new Promise((resolve, reject) => {
            const bodyStr = JSON.stringify({ title: 'Test' });
            const rawHttpReq = [
              `POST /internal/items/${VALID_UUID_V4} HTTP/1.1`,
              `Host: 127.0.0.1:${port}`,
              'Content-Type: application/json',
              `Content-Length: ${Buffer.byteLength(bodyStr)}`,
              `${REQUEST_ID_HEADER}: ${VALID_UUID_V7}`,
              ...extraHeaders,
              'Connection: close',
              '',
              bodyStr,
            ].join('\r\n');
            const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
              socket.write(rawHttpReq);
            });
            let rawResp = '';
            socket.setEncoding('utf8');
            socket.on('data', (chunk) => {
              rawResp += chunk;
            });
            socket.on('end', () => {
              const [head, bodyPart = ''] = rawResp.split('\r\n\r\n');
              const status = Number(head.split(' ')[1]);
              resolve({ status, body: JSON.parse(bodyPart) });
            });
            socket.on('error', reject);
          });

        const dupHeaderRes = await sendRawHttp([
          `Idempotency-Key: ${VALID_UUID_V4}`,
          `idempotency-key: ${VALID_UUID_V7}`,
        ]);
        expect(dupHeaderRes.status).toBe(400);
        expect(dupHeaderRes.body.error.code).toBe('INVALID_REQUEST');
        expect(dupHeaderRes.body.error.details).toEqual([
          { path: 'headers.idempotency-key', issue: 'Duplicate singleton header is not allowed' },
        ]);

        const dupWebhookRes = await sendRawHttp([
          `Idempotency-Key: ${VALID_UUID_V4}`,
          'X-Webhook-Event-Id: evt_1',
          'x-webhook-event-id: evt_2',
        ]);
        expect(dupWebhookRes.status).toBe(400);
        expect(dupWebhookRes.body.error.details).toEqual([
          {
            path: 'headers.x-webhook-event-id',
            issue: 'Duplicate singleton header is not allowed',
          },
        ]);

        const dupUnknownHeaderRes = await sendRawHttp([
          `Idempotency-Key: ${VALID_UUID_V4}`,
          'X-Synth-Header-ABC123: secret1',
          'x-synth-header-abc123: secret2',
        ]);
        expect(dupUnknownHeaderRes.status).toBe(400);
        expect(dupUnknownHeaderRes.body.error.details).toEqual([
          {
            path: 'headers.<unrecognized_header>',
            issue: 'Duplicate singleton header is not allowed',
          },
        ]);
        expect(JSON.stringify(dupUnknownHeaderRes.body).toLowerCase()).not.toContain(
          'x-synth-header-abc123',
        );
        expect(capture.raw().toLowerCase()).not.toContain('x-synth-header-abc123');
      } finally {
        await new Promise((r) => server.close(r));
      }

      const res204 = await request(app)
        .delete(`/internal/items/${VALID_UUID_V4}`)
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .expect(204);
      expect(res204.text).toBe('');
      expect(res204.headers['x-request-id']).toBe(VALID_UUID_V7);

      const oa1 = await request(app).get('/openapi.json').expect(200);
      expect(oa1.headers.etag).toBeTruthy();
      await request(app).get('/openapi.json').set('If-None-Match', oa1.headers.etag).expect(304);
    });

    it('synchronizes X-Request-Id header with canonical resolved ID across sendSuccess, sendPaginated, and sendNoContent (R52-F01)', async () => {
      const alsId = '01955e6a-0000-7000-8000-000000000001';
      const reqObjId = '01955e6a-0000-7000-8000-000000000002';
      const staleHeaderId = '01955e6a-0000-7000-8000-000000000099';
      const existingValidHeaderId = '01955e6a-0000-7000-8000-000000000003';

      const makeMockRes = ({ initialHeader = undefined, headersSent = false } = {}) => {
        const headers = new Map();
        if (initialHeader !== undefined) {
          headers.set('x-request-id', initialHeader);
        }
        let sentStatus = null;
        let sentBody;
        let ended = false;
        const res = {
          headersSent,
          setHeader(name, value) {
            headers.set(String(name).toLowerCase(), value);
          },
          getHeader(name) {
            return headers.get(String(name).toLowerCase());
          },
          status(code) {
            sentStatus = code;
            return res;
          },
          json(payload) {
            sentBody = payload;
            return res;
          },
          end(chunk) {
            ended = true;
            if (chunk !== undefined) sentBody = chunk;
            return res;
          },
          _snapshot: () => ({
            status: sentStatus,
            body: sentBody,
            ended,
            headerId: headers.get('x-request-id'),
            cacheControl: headers.get('cache-control'),
          }),
        };
        return res;
      };

      // 1. AsyncLocalStorage ID with missing response header across all 3 helpers
      await runWithRequestContext(alsId, async () => {
        const r1 = makeMockRes();
        sendSuccess(r1, { id: reqObjId }, { ok: true }, { noStore: true });
        expect(r1._snapshot().headerId).toBe(alsId);
        expect(r1._snapshot().body.meta.requestId).toBe(alsId);
        expect(r1._snapshot().cacheControl).toBe('no-store');

        const r2 = makeMockRes();
        sendPaginated(r2, { id: reqObjId }, { items: [], page: 1, pageSize: 20, totalItems: 0 });
        expect(r2._snapshot().headerId).toBe(alsId);
        expect(r2._snapshot().body.meta.requestId).toBe(alsId);

        const r3 = makeMockRes();
        sendNoContent(r3, { id: reqObjId });
        expect(r3._snapshot().status).toBe(204);
        expect(r3._snapshot().ended).toBe(true);
        expect(r3._snapshot().body).toBeUndefined();
        expect(r3._snapshot().headerId).toBe(alsId);
      });

      // 2. req.id with missing response header (outside AsyncLocalStorage)
      for (const helper of ['success', 'paginated', 'noContent']) {
        const res = makeMockRes();
        if (helper === 'success') sendSuccess(res, { id: reqObjId }, { ok: 1 });
        else if (helper === 'paginated')
          sendPaginated(res, { id: reqObjId }, { items: [], page: 1, pageSize: 20, totalItems: 0 });
        else sendNoContent(res, { id: reqObjId });
        expect(res._snapshot().headerId).toBe(reqObjId);
      }

      // 3. Existing response header differs from canonical ID (both ALS and req.id overwrite stale header)
      await runWithRequestContext(alsId, async () => {
        const resA = makeMockRes({ initialHeader: staleHeaderId });
        sendSuccess(resA, { id: reqObjId }, { ok: true });
        expect(resA._snapshot().headerId).toBe(alsId);

        const resB = makeMockRes({ initialHeader: staleHeaderId });
        sendPaginated(resB, { id: reqObjId }, { items: [], page: 1, pageSize: 20, totalItems: 0 });
        expect(resB._snapshot().headerId).toBe(alsId);

        const resC = makeMockRes({ initialHeader: staleHeaderId });
        sendNoContent(resC, { id: reqObjId });
        expect(resC._snapshot().headerId).toBe(alsId);
      });

      const resReqOverwrites = makeMockRes({ initialHeader: staleHeaderId });
      sendSuccess(resReqOverwrites, { id: reqObjId }, { ok: true });
      expect(resReqOverwrites._snapshot().headerId).toBe(reqObjId);

      // 4. Existing valid header preserved when ALS and req.id absent; generated fallback otherwise
      const resKeepHeader = makeMockRes({ initialHeader: existingValidHeaderId });
      sendSuccess(resKeepHeader, {}, { ok: true });
      expect(resKeepHeader._snapshot().headerId).toBe(existingValidHeaderId);
      expect(resKeepHeader._snapshot().body.meta.requestId).toBe(existingValidHeaderId);

      const resGenerated = makeMockRes();
      sendNoContent(resGenerated, {});
      expect(isValidRequestId(resGenerated._snapshot().headerId)).toBe(true);
      expect(resGenerated._snapshot().status).toBe(204);
      expect(resGenerated._snapshot().body).toBeUndefined();

      // 5. headersSent guard prevents mutating headers or writing body/status
      for (const fn of [
        (r) => sendSuccess(r, { id: reqObjId }, { ok: true }),
        (r) =>
          sendPaginated(r, { id: reqObjId }, { items: [], page: 1, pageSize: 20, totalItems: 0 }),
        (r) => sendNoContent(r, { id: reqObjId }),
      ]) {
        const sentRes = makeMockRes({ initialHeader: staleHeaderId, headersSent: true });
        expect(fn(sentRes)).toBeUndefined();
        expect(sentRes._snapshot().headerId).toBe(staleHeaderId);
        expect(sentRes._snapshot().status).toBeNull();
        expect(sentRes._snapshot().ended).toBe(false);
      }

      // 6. Real Express integration: stale pre-auth header overwritten when ALS adopts canonical ID before 200/204
      const syncApp = express();
      syncApp.use((req, res, next) => {
        req.id = staleHeaderId;
        res.setHeader(REQUEST_ID_HEADER, staleHeaderId);
        next();
      });
      syncApp.use((req, _res, next) => runWithRequestContext(alsId, () => next()));
      syncApp.get('/sync-success', (req, res) => sendSuccess(res, req, { synced: true }));
      syncApp.get('/sync-page', (req, res) =>
        sendPaginated(res, req, { items: [], page: 1, pageSize: 20, totalItems: 0 }),
      );
      syncApp.delete('/sync-empty', (req, res) => sendNoContent(res, req, { noStore: true }));

      const s1 = await request(syncApp).get('/sync-success').expect(200);
      expect(s1.headers['x-request-id']).toBe(alsId);
      expect(s1.body.meta.requestId).toBe(alsId);

      const s2 = await request(syncApp).get('/sync-page').expect(200);
      expect(s2.headers['x-request-id']).toBe(alsId);
      expect(s2.body.meta.requestId).toBe(alsId);

      const s3 = await request(syncApp).delete('/sync-empty').expect(204);
      expect(s3.headers['x-request-id']).toBe(alsId);
      expect(s3.headers['cache-control']).toBe('no-store');
      expect(s3.text).toBe('');
    });
  },
);
