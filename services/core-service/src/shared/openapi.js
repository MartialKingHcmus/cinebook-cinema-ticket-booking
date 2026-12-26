import {
  healthResponseSchema,
  readyResponseSchema,
  errorResponseSchema,
} from '@cinebook/contracts';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { registerAuthAndUsersOpenApi } from '../modules/auth/auth.schemas.js';
import { registerMockPaymentOpenApi } from '../modules/bookings/schemas.js';
import { registerPublicCinemaOpenApi } from '../modules/cinemas/cinemas.schema.js';
import { registerPublicComboOpenApi } from '../modules/combos/combos.schema.js';
import { registerPublicGenreOpenApi } from '../modules/genres/genres.schema.js';
import { registerPublicMovieOpenApi } from '../modules/movies/movies.schema.js';
import { registerPublicPricingOpenApi } from '../modules/pricing/pricing.schema.js';
import { registerPublicRoomOpenApi } from '../modules/rooms/rooms.schema.js';
import { registerReportsDraft } from '../modules/reports/reports.openapi.js';
import { registerPublicSeatOpenApi } from '../modules/seats/seats.schema.js';
import { registerPublicShowtimeOpenApi } from '../modules/showtimes/showtimes.schema.js';

export function createOpenApi() {
  const registry = new OpenAPIRegistry();
  const health = registry.register('HealthResponse', healthResponseSchema);
  const ready = registry.register('ReadyResponse', readyResponseSchema);
  const error = registry.register('ErrorResponse', errorResponseSchema);
  registry.registerPath({
    method: 'get',
    path: '/health',
    operationId: 'getHealth',
    security: [],
    summary: 'Process health',
    responses: {
      200: { description: 'Process is alive', content: { 'application/json': { schema: health } } },
      429: { description: 'Rate limit', content: { 'application/json': { schema: error } } },
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/ready',
    operationId: 'getReady',
    security: [],
    summary: 'Database readiness',
    responses: {
      200: {
        description: 'Database is reachable',
        content: { 'application/json': { schema: ready } },
      },
      503: {
        description: 'Database unavailable',
        content: { 'application/json': { schema: error } },
      },
      429: { description: 'Rate limit', content: { 'application/json': { schema: error } } },
    },
  });
  registerAuthAndUsersOpenApi(registry);
  registerMockPaymentOpenApi(registry);
  registerPublicCinemaOpenApi(registry);
  registerPublicRoomOpenApi(registry);
  registerPublicSeatOpenApi(registry);
  registerPublicPricingOpenApi(registry);
  registerPublicComboOpenApi(registry);
  registerPublicGenreOpenApi(registry);
  registerPublicMovieOpenApi(registry);
  registerPublicShowtimeOpenApi(registry);
  registerReportsDraft(registry);
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Cinebook Core Service',
      version: '0.1.0',
    },
    servers: [{ url: '/' }],
  });
}
