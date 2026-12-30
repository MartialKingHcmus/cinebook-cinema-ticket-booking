import {
  healthResponseSchema,
  readyResponseSchema,
  errorResponseSchema,
} from '@cinebook/contracts';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { registerAuthAndUsersOpenApi } from '../modules/auth/auth.schemas.js';
import { registerGoogleOidcOpenApi } from '../modules/auth/oidc.openapi.js';
import { registerAdminBookingsOpenApi } from '../modules/admin-bookings/schemas.js';
import {
  registerCustomerBookingTicketsOpenApi,
  registerPublicBookingTicketsOpenApi,
  registerStaffBookingTicketsOpenApi,
} from '../modules/booking-tickets/schemas.js';
import {
  registerBookingsOpenApi,
  registerMockPaymentOpenApi,
} from '../modules/bookings/schemas.js';
import { registerSeatReservationsOpenApi } from '../modules/seat-reservations/schemas.js';
import {
  cinemaDtoSchema,
  cinemaIdParamsSchema,
  listCinemasQuerySchema,
  pageMetaSchema,
  registerAdminCinemaOpenApi,
  registerPublicCinemaOpenApi,
} from '../modules/cinemas/cinemas.schema.js';
import {
  comboDtoSchema,
  listCombosQuerySchema,
  registerAdminComboOpenApi,
  registerPublicComboOpenApi,
} from '../modules/combos/combos.schema.js';
import {
  registerAdminGenreOpenApi,
  registerPublicGenreOpenApi,
} from '../modules/genres/genres.schema.js';
import {
  registerAdminMovieOpenApi,
  registerPublicMovieOpenApi,
} from '../modules/movies/movies.schema.js';
import {
  registerAdminPricingOpenApi,
  registerPublicPricingOpenApi,
} from '../modules/pricing/pricing.schema.js';
import {
  listCinemaRoomsQuerySchema,
  registerAdminRoomOpenApi,
  registerPublicRoomOpenApi,
  roomDtoSchema,
} from '../modules/rooms/rooms.schema.js';
import { registerReportsDraft } from '../modules/reports/reports.openapi.js';
import {
  registerAdminSeatOpenApi,
  registerPublicSeatOpenApi,
} from '../modules/seats/seats.schema.js';
import {
  registerManagerShowtimeOpenApi,
  registerPublicShowtimeOpenApi,
} from '../modules/showtimes/showtimes.schema.js';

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
  registerGoogleOidcOpenApi(registry);
  registerSeatReservationsOpenApi(registry);
  registerBookingsOpenApi(registry);
  registerMockPaymentOpenApi(registry);
  registerPublicBookingTicketsOpenApi(registry);
  registerCustomerBookingTicketsOpenApi(registry);
  registerStaffBookingTicketsOpenApi(registry);
  registerAdminBookingsOpenApi(registry);
  registerPublicCinemaOpenApi(registry);
  registerAdminCinemaOpenApi(registry);
  registerPublicRoomOpenApi(registry);
  registerAdminRoomOpenApi(registry);
  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/cinemas',
    operationId: 'listAdminCinemas',
    tags: ['Admin Operations'],
    security: [{ bearerAuth: [] }],
    summary: 'List all cinemas (ACTIVE and INACTIVE) with pagination (Admin only)',
    request: { query: listCinemasQuerySchema },
    responses: {
      200: {
        description: 'Paginated list of cinemas (Cache-Control: no-store)',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(cinemaDtoSchema), meta: pageMetaSchema }),
          },
        },
      },
      400: {
        description: 'Invalid query parameters',
        content: { 'application/json': { schema: error } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: error } },
      },
      403: {
        description: 'Admin role required',
        content: { 'application/json': { schema: error } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: error } },
      },
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/combos',
    operationId: 'listAdminCombos',
    tags: ['Admin Operations'],
    security: [{ bearerAuth: [] }],
    summary: 'List all combos (ACTIVE and INACTIVE) with pagination (Admin only)',
    request: { query: listCombosQuerySchema },
    responses: {
      200: {
        description: 'Paginated list of combos (Cache-Control: no-store)',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(comboDtoSchema), meta: pageMetaSchema }),
          },
        },
      },
      400: {
        description: 'Invalid query parameters',
        content: { 'application/json': { schema: error } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: error } },
      },
      403: {
        description: 'Admin role required',
        content: { 'application/json': { schema: error } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: error } },
      },
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/v1/manager/cinemas',
    operationId: 'listManagerCinemas',
    tags: ['Manager Operations'],
    security: [{ bearerAuth: [] }],
    summary:
      'List cinemas in the authenticated manager cluster scope (including cinemas without showtimes); admin sees all',
    request: { query: listCinemasQuerySchema },
    responses: {
      200: {
        description: 'Paginated scoped list of cinemas (Cache-Control: no-store)',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(cinemaDtoSchema), meta: pageMetaSchema }),
          },
        },
      },
      400: {
        description: 'Invalid query parameters or disallowed clusterIds parameter',
        content: { 'application/json': { schema: error } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: error } },
      },
      403: {
        description: 'Manager or Admin role required',
        content: { 'application/json': { schema: error } },
      },
      404: {
        description: 'Requested clusterId is outside manager scope',
        content: { 'application/json': { schema: error } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: error } },
      },
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/v1/manager/cinemas/{cinemaId}/rooms',
    operationId: 'listManagerCinemaRooms',
    tags: ['Manager Operations'],
    security: [{ bearerAuth: [] }],
    summary:
      'List rooms in a cinema within the authenticated manager cluster scope; admin sees all',
    request: { params: cinemaIdParamsSchema, query: listCinemaRoomsQuerySchema },
    responses: {
      200: {
        description: 'Paginated scoped list of rooms (Cache-Control: no-store)',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(roomDtoSchema), meta: pageMetaSchema }),
          },
        },
      },
      400: {
        description: 'Invalid path or query parameters',
        content: { 'application/json': { schema: error } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: error } },
      },
      403: {
        description: 'Manager or Admin role required',
        content: { 'application/json': { schema: error } },
      },
      404: {
        description: 'Cinema not found or outside manager scope',
        content: { 'application/json': { schema: error } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: error } },
      },
    },
  });
  registerPublicSeatOpenApi(registry);
  registerAdminSeatOpenApi(registry);
  registerPublicPricingOpenApi(registry);
  registerAdminPricingOpenApi(registry);
  registerPublicComboOpenApi(registry);
  registerAdminComboOpenApi(registry);
  registerPublicGenreOpenApi(registry);
  registerAdminGenreOpenApi(registry);
  registerPublicMovieOpenApi(registry);
  registerAdminMovieOpenApi(registry);
  registerPublicShowtimeOpenApi(registry);
  registerManagerShowtimeOpenApi(registry);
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
