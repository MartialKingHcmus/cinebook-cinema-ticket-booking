import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createOpenApi } from '../src/shared/openapi.js';
import {
  registerPublicMovieOpenApi,
  registerAdminMovieOpenApi,
} from '../src/modules/movies/movies.schema.js';
import {
  registerPublicGenreOpenApi,
  registerAdminGenreOpenApi,
} from '../src/modules/genres/genres.schema.js';
import { catalogValidationErrorResponseSchema } from '../src/modules/movies/catalog-error.schema.js';

function catalogDocument() {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' });
  registerPublicMovieOpenApi(registry);
  registerAdminMovieOpenApi(registry);
  registerPublicGenreOpenApi(registry);
  registerAdminGenreOpenApi(registry);
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Catalog contract regression', version: '1.0.0' },
  });
}

describe('Catalog OpenAPI error boundaries', () => {
  const doc = catalogDocument();
  const operations = Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
  );

  it('covers all twelve catalog operations including mounted admin registrars in shared createOpenApi', () => {
    expect(operations).toHaveLength(12);
    const sharedDoc = createOpenApi();
    for (const expectedPath of [
      '/api/v1/genres',
      '/api/v1/admin/genres',
      '/api/v1/admin/genres/{genreId}',
      '/api/v1/movies',
      '/api/v1/movies/suggestions',
      '/api/v1/movies/{movieId}',
      '/api/v1/admin/movies',
      '/api/v1/admin/movies/{movieId}',
    ]) {
      expect(sharedDoc.paths[expectedPath]).toBeDefined();
    }
  });

  it.each(operations)(
    '$method $path declares infrastructure and validation failures',
    ({ method, path, operation }) => {
      for (const status of [429, 500, 503]) {
        expect(operation.responses[status]?.content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorResponse',
        });
      }
      expect(operation.responses[400].content['application/json'].schema).toEqual({
        $ref: '#/components/schemas/CatalogValidationErrorResponse',
      });
      if (path.includes('/admin/')) {
        for (const status of [401, 403]) {
          expect(operation.responses[status].content['application/json'].schema).toEqual({
            $ref: '#/components/schemas/ErrorResponse',
          });
        }
      }
      if (['post', 'patch'].includes(method)) {
        expect(operation.responses[413].content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorResponse',
        });
        expect(operation.responses[422]).toBeDefined();
      }
    },
  );

  it('keeps generic details optional and validation details required and typed', () => {
    expect(catalogValidationErrorResponseSchema).toBe(validationErrorResponseSchema);
    expect(doc.components.schemas.ErrorResponse.properties.error.required).not.toContain('details');
    const validation = doc.components.schemas.CatalogValidationErrorResponse.properties.error;
    expect(validation.required).toContain('details');
    expect(validation.properties.code.enum).toEqual(['INVALID_REQUEST', 'VALIDATION_ERROR']);
    expect(validation.properties.details.items).toMatchObject({
      required: ['path', 'issue'],
      additionalProperties: false,
    });
    const error = { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: 'test' };
    expect(errorResponseSchema.parse({ error })).toEqual({ error });
    expect(catalogValidationErrorResponseSchema.safeParse({ error }).success).toBe(false);
    expect(
      catalogValidationErrorResponseSchema.safeParse({
        error: {
          ...error,
          code: 'VALIDATION_ERROR',
          details: [{ path: 'title', message: 'wrong shape' }],
        },
      }).success,
    ).toBe(false);
  });

  it('preserves suggestions limit and bodyless DELETE success', () => {
    expect(doc.components.schemas.SuggestionsResponse.properties.meta.required).toContain('limit');
    for (const { method, operation } of operations) {
      if (method === 'delete') expect(operation.responses[204].content).toBeUndefined();
    }
  });

  it('accepts actual malformed JSON, payload-limit and internal-error runtime envelopes', async () => {
    const settings = { webOrigin: 'http://localhost:5173' };
    const app = createApp({
      database: () => {
        throw new Error('private_database_failure');
      },
      settings,
    });
    const malformed = await request(app)
      .post('/api/v1/admin/movies')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(malformed.status).toBe(400);
    expect(catalogValidationErrorResponseSchema.parse(malformed.body)).toEqual(malformed.body);
    const oversized = await request(app)
      .post('/api/v1/admin/movies')
      .send({ title: 'x'.repeat(1024 * 1024 + 1) });
    expect(oversized.status).toBe(413);
    expect(errorResponseSchema.parse(oversized.body)).toEqual(oversized.body);
    const failure = await request(app).get('/api/v1/movies');
    expect(failure.status).toBe(500);
    expect(errorResponseSchema.parse(failure.body)).toEqual(failure.body);
    expect(JSON.stringify(failure.body)).not.toContain('private_database_failure');
  });
});

it('documents mounted TV2 admin catalog methods with Bearer authentication', () => {
  const { paths } = createOpenApi();
  const expected = {
    'cinema-clusters': ['get', 'post'],
    'cinema-clusters/{clusterId}': ['get', 'patch'],
    cinemas: ['get', 'post'],
    'cinemas/{cinemaId}': ['patch'],
    'cinemas/{cinemaId}/rooms': ['post'],
    'rooms/{roomId}': ['patch'],
    'rooms/{roomId}/seats': ['put'],
    'pricing-rules': ['get', 'post'],
    'pricing-rules/{ruleId}': ['patch'],
    combos: ['get', 'post'],
    'combos/{comboId}': ['patch'],
  };
  for (const [suffix, methods] of Object.entries(expected)) {
    const path = '/api/v1/admin/' + suffix;
    for (const method of methods) {
      expect(paths[path]?.[method]?.security, method + ' ' + path).toEqual([{ bearerAuth: [] }]);
    }
  }
});
