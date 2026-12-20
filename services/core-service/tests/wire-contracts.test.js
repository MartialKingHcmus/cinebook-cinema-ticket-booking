import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import {
  createPaginatedResponseSchema,
  createSuccessResponseSchema,
  errorResponseSchema,
  healthResponseSchema,
  paginationMetaSchema,
  readyResponseSchema,
  validationDetailSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp as createNotificationApp } from '../../notification-service/src/app.js';
import { createApp as createPaymentApp } from '../../payment-service/src/app.js';
import { createApp as createCoreApp } from '../src/app.js';

const requestId = 'req_example';
const itemSchema = z.object({ id: z.string() });
const successResponse = createSuccessResponseSchema(itemSchema);
const paginatedResponse = createPaginatedResponseSchema(itemSchema);
const meta = { requestId, page: 1, pageSize: 20, totalItems: 0, totalPages: 0 };
const detail = { path: 'email', issue: 'Invalid email address' };
const validationError = {
  error: {
    code: 'VALIDATION_ERROR',
    message: 'Request validation failed',
    details: [detail],
    requestId,
  },
};

describe('validation detail', () => {
  it.each(['email', 'seats[3].seatGroupId', 'body'])('preserves path %s', (path) => {
    const value = { ...detail, path };
    expect(validationDetailSchema.parse(value)).toEqual(value);
  });

  it.each([
    { issue: 'Required' },
    { path: 'email' },
    { path: ['email'], issue: 'Required' },
    { path: 'email', issue: 123 },
    { path: 'email', code: 'invalid_type' },
    { path: 'email', message: 'Invalid value' },
    { ...detail, code: 'invalid_type' },
    { ...detail, message: 'Invalid value' },
    { ...detail, input: 'unused input' },
  ])('rejects noncanonical detail %#', (value) => {
    expect(validationDetailSchema.safeParse(value).success).toBe(false);
  });
});

describe('error envelopes', () => {
  it.each(['VALIDATION_ERROR', 'INVALID_REQUEST'])('preserves field details for %s', (code) => {
    const value = {
      error: {
        ...validationError.error,
        code,
        details: [detail, { path: 'name', issue: 'Required' }],
      },
    };
    expect(validationErrorResponseSchema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  it.each([
    { details: [{ path: 'email', code: 'invalid_type' }] },
    { details: [{ path: 'email' }] },
    { details: {} },
    { details: undefined },
    { requestId: undefined },
    { requestId: 1 },
    { message: 1 },
    { code: 1 },
    { code: 'BAD_REQUEST' },
  ])('rejects invalid field-validation envelopes %#', (changes) => {
    expect(
      validationErrorResponseSchema.safeParse({ error: { ...validationError.error, ...changes } })
        .success,
    ).toBe(false);
  });

  it('preserves business details and permits errors without details', () => {
    const error = { code: 'SEAT_UNAVAILABLE', message: 'Seat unavailable', requestId };
    const business = { error: { ...error, details: { seatIds: ['seat-1'] } } };
    expect(errorResponseSchema.parse(business)).toEqual(business);
    expect(errorResponseSchema.parse({ error })).toEqual({ error });
    expect(
      errorResponseSchema.safeParse({ error: { ...error, requestId: undefined } }).success,
    ).toBe(false);
  });
});

describe('success and pagination', () => {
  it('validates and preserves the owner DTO', () => {
    const value = { data: { id: 'demo' }, meta: { requestId } };
    expect(successResponse.parse(value)).toEqual(value);
  });

  it.each([
    { meta: { requestId } },
    { data: { id: 1 }, meta: { requestId } },
    { data: { id: 'demo' } },
    { data: { id: 'demo' }, meta: {} },
  ])('rejects an invalid success response %#', (value) => {
    expect(successResponse.safeParse(value).success).toBe(false);
  });

  it.each([1, 100])('accepts page size %i and an out-of-range empty page', (pageSize) => {
    const value = { data: [], meta: { ...meta, page: 3, pageSize } };
    expect(paginatedResponse.parse(value)).toEqual(value);
  });

  it('validates list items and requires pagination metadata', () => {
    const value = {
      data: [{ id: 'demo' }],
      meta: { ...meta, totalItems: 1, totalPages: 1 },
    };
    expect(paginatedResponse.parse(value)).toEqual(value);
    expect(paginatedResponse.safeParse({ ...value, data: [{ id: 1 }] }).success).toBe(false);
    expect(paginatedResponse.safeParse({ data: value.data }).success).toBe(false);
  });

  it.each([
    { pageSize: 0 },
    { pageSize: 101 },
    { page: 0 },
    { page: 1.5 },
    { pageSize: 1.5 },
    { totalItems: 1.5 },
    { totalPages: 1.5 },
    { totalItems: -1 },
    { totalPages: -1 },
    { requestId: undefined },
  ])('rejects invalid pagination metadata %#', (changes) => {
    expect(paginationMetaSchema.safeParse({ ...meta, ...changes }).success).toBe(false);
  });
});

describe('existing service responses', () => {
  it.each([
    ['core', createCoreApp],
    ['payment', createPaymentApp],
    ['notification', createNotificationApp],
  ])('preserves health, ready, and error envelopes for %s', async (service, createApp) => {
    const settings = { webOrigin: 'http://localhost:5173' };
    const app = request(createApp({ database: { raw: async () => {} }, settings }));
    for (const [path, status, schema] of [
      ['/health', 'ok', healthResponseSchema],
      ['/ready', 'ready', readyResponseSchema],
    ]) {
      const response = await app.get(path).expect(200);
      const expected = {
        data: { status, service },
        meta: { requestId: response.headers['x-request-id'] },
      };
      expect(schema.parse(response.body)).toEqual(expected);
      expect(
        createSuccessResponseSchema(
          z.object({ status: z.literal(status), service: z.string() }),
        ).parse(response.body),
      ).toEqual(expected);
    }

    const missing = await app.get('/contract-test-missing').expect(404);
    const internalDatabaseError = 'internal_db_probe_failure_do_not_leak';
    const unavailable = await request(
      createApp({
        database: {
          raw: async () => {
            throw new Error(internalDatabaseError);
          },
        },
        settings,
      }),
    )
      .get('/ready')
      .expect(503);
    for (const [response, code] of [
      [missing, 'NOT_FOUND'],
      [unavailable, 'SERVICE_UNAVAILABLE'],
    ]) {
      expect(response.headers['x-request-id']).toEqual(expect.any(String));
      expect(response.headers['x-request-id'].length).toBeGreaterThan(0);
      expect(response.body.error).toMatchObject({
        code,
        requestId: response.headers['x-request-id'],
      });
      expect(errorResponseSchema.parse(response.body)).toEqual(response.body);
    }
    expect(JSON.stringify(unavailable.body)).not.toContain(internalDatabaseError);
  });

  it('accepts the rate-limit envelope without details', () => {
    const value = { error: { code: 'RATE_LIMITED', message: 'Too many requests', requestId } };
    expect(errorResponseSchema.parse(value)).toEqual(value);
  });
});

it('generates OpenAPI 3.1 for shared contracts and typed business details', () => {
  const registry = new OpenAPIRegistry();
  registry.register('ValidationFailure', validationErrorResponseSchema);
  registry.register('ExampleSuccess', successResponse);
  registry.register('ExamplePage', paginatedResponse);
  registry.register(
    'BusinessFailure',
    errorResponseSchema.extend({
      error: errorResponseSchema.shape.error.extend({
        details: z.object({ seatIds: z.array(z.string()) }),
      }),
    }),
  );

  const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Shared contracts test', version: '1.0.0' },
  });
  const schemas = doc.components.schemas;
  expect(doc.openapi).toBe('3.1.0');
  expect(Object.keys(schemas).sort()).toEqual([
    'BusinessFailure',
    'ExamplePage',
    'ExampleSuccess',
    'ValidationFailure',
  ]);
  expect(schemas.ValidationFailure.properties.error.properties.details.items).toMatchObject({
    type: 'object',
    required: ['path', 'issue'],
    properties: { path: { type: 'string' }, issue: { type: 'string' } },
    additionalProperties: false,
  });
  expect(schemas.ExampleSuccess.properties.data.properties.id).toEqual({ type: 'string' });
  expect(schemas.ExamplePage.properties.data.items.properties.id).toEqual({ type: 'string' });
  expect(schemas.ExamplePage.properties.meta).toMatchObject({
    required: ['requestId', 'page', 'pageSize', 'totalItems', 'totalPages'],
    properties: {
      requestId: { type: 'string' },
      page: { type: 'integer', minimum: 1 },
      pageSize: { type: 'integer', minimum: 1, maximum: 100 },
      totalItems: { type: 'integer', minimum: 0 },
      totalPages: { type: 'integer', minimum: 0 },
    },
  });
  expect(schemas.BusinessFailure.properties.error.properties.details).toMatchObject({
    type: 'object',
    properties: { seatIds: { type: 'array', items: { type: 'string' } } },
  });
});

it('emits additionalProperties: false in OpenAPI 3.1 for strict validation details', () => {
  const registry = new OpenAPIRegistry();
  registry.register('ValidationDetail', validationDetailSchema);
  registry.register('ValidationFailure', validationErrorResponseSchema);

  const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Strict validation detail test', version: '1.0.0' },
  });
  const expectedDetailSchema = {
    type: 'object',
    properties: {
      path: { type: 'string' },
      issue: { type: 'string' },
    },
    required: ['path', 'issue'],
    additionalProperties: false,
  };

  expect(doc.components.schemas.ValidationDetail).toEqual(expectedDetailSchema);
  expect(
    doc.components.schemas.ValidationFailure.properties.error.properties.details.items,
  ).toEqual(expectedDetailSchema);
  expect(doc.components.schemas.ValidationFailure.properties.error.properties.code).toEqual({
    type: 'string',
    enum: ['INVALID_REQUEST', 'VALIDATION_ERROR'],
  });
});
