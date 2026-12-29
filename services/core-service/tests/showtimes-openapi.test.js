import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { expect, it } from 'vitest';
import {
  registerPublicShowtimeOpenApi,
  registerManagerShowtimeOpenApi,
} from '../src/modules/showtimes/showtimes.schema.js';
import { createOpenApi } from '../src/shared/openapi.js';

it('declares generic and validation failures for all nine Showtime operations', () => {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' });
  registerPublicShowtimeOpenApi(registry);
  registerManagerShowtimeOpenApi(registry);
  const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Showtime contract regression', version: '1.0.0' },
  });
  let count = 0;
  for (const [path, methods] of Object.entries(doc.paths))
    for (const [method, operation] of Object.entries(methods)) {
      count++;
      for (const status of [429, 500, 503])
        expect(operation.responses[status].content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorResponse',
        });
      expect(operation.responses[400].content['application/json'].schema).toEqual({
        $ref: '#/components/schemas/ShowtimeValidationErrorResponse',
      });
      if (path.includes('/manager/'))
        for (const status of [401, 403])
          expect(operation.responses[status].content['application/json'].schema).toEqual({
            $ref: '#/components/schemas/ErrorResponse',
          });
      if (['post', 'patch'].includes(method))
        expect(operation.responses[413].content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorResponse',
        });
    }
  expect(count).toBe(9);
  const sharedDoc = createOpenApi();
  for (const expectedPath of [
    '/api/v1/showtimes',
    '/api/v1/movies/{movieId}/showtimes',
    '/api/v1/cinemas/{cinemaId}/showtimes',
    '/api/v1/showtimes/{showtimeId}',
    '/api/v1/manager/showtimes',
    '/api/v1/manager/showtimes/{showtimeId}',
    '/api/v1/manager/showtimes/{showtimeId}/publish',
  ]) {
    expect(sharedDoc.paths[expectedPath]).toBeDefined();
  }
  expect(doc.components.schemas.ErrorResponse.properties.error.required).not.toContain('details');
  const validationError = doc.components.schemas.ShowtimeValidationErrorResponse.properties.error;
  expect(validationError.required).toContain('details');
  expect(validationError.properties.code.enum).toEqual(['INVALID_REQUEST', 'VALIDATION_ERROR']);
  expect(validationError.properties.details.items).toMatchObject({
    required: ['path', 'issue'],
    additionalProperties: false,
  });
});
