import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { errorResponseSchema } from '@cinebook/contracts';

extendZodWithOpenApi(z);

export const entityStatusSchema = z.enum(['ACTIVE', 'INACTIVE']);
export const sortOrderSchema = z.enum(['asc', 'desc']);
export const uuidSchema = z.string().uuid();

const trimmedNonEmpty = (max = 255) =>
  z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, 'Must not be empty').max(max));

const optionalNullableTrimmed = (max = 500) =>
  z
    .union([
      z
        .string()
        .transform((s) => s.trim())
        .pipe(z.string().max(max)),
      z.null(),
    ])
    .optional();

export const paginationQueryBase = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  order: sortOrderSchema.default('asc'),
  q: z
    .string()
    .transform((s) => s.trim())
    .optional(),
};

export const clusterIdParamsSchema = z.object({
  clusterId: uuidSchema,
});

export const cinemaIdParamsSchema = z.object({
  cinemaId: uuidSchema,
});

export const listAdminClustersQuerySchema = z.object({
  ...paginationQueryBase,
  status: entityStatusSchema.optional(),
  sort: z.enum(['code', 'name', 'createdAt']).default('createdAt'),
});

export const createClusterBodySchema = z
  .object({
    code: trimmedNonEmpty(64),
    name: trimmedNonEmpty(200),
    address: optionalNullableTrimmed(500),
    status: entityStatusSchema.optional().default('ACTIVE'),
  })
  .strict();

export const updateClusterBodySchema = z
  .object({
    code: trimmedNonEmpty(64).optional(),
    name: trimmedNonEmpty(200).optional(),
    address: optionalNullableTrimmed(500),
    status: entityStatusSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const listCinemasQuerySchema = z.object({
  ...paginationQueryBase,
  clusterId: uuidSchema.optional(),
  status: entityStatusSchema.optional(),
  sort: z.enum(['name', 'createdAt']).default('name'),
});

export const createCinemaBodySchema = z
  .object({
    clusterId: uuidSchema,
    name: trimmedNonEmpty(200),
    address: trimmedNonEmpty(500),
    phone: optionalNullableTrimmed(50),
    status: entityStatusSchema.optional().default('ACTIVE'),
  })
  .strict();

export const updateCinemaBodySchema = z
  .object({
    clusterId: uuidSchema.optional(),
    name: trimmedNonEmpty(200).optional(),
    address: trimmedNonEmpty(500).optional(),
    phone: optionalNullableTrimmed(50),
    status: entityStatusSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const cinemaClusterDtoSchema = z.object({
  id: uuidSchema,
  code: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  status: entityStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const cinemaDtoSchema = z.object({
  id: uuidSchema,
  clusterId: uuidSchema,
  name: z.string(),
  address: z.string(),
  phone: z.string().nullable(),
  status: entityStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const pageMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  totalItems: z.number().int().min(0),
  totalPages: z.number().int().min(0),
  requestId: z.string(),
});

export const itemMetaSchema = z.object({
  requestId: z.string(),
});

export function registerPublicCinemaOpenApi(registry) {
  const cinemaListResponse = registry.register(
    'CinemaListResponse',
    z.object({
      data: z.array(cinemaDtoSchema),
      meta: pageMetaSchema,
    }),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/cinemas',
    operationId: 'listCinemas',
    tags: ['Cinemas'],
    security: [],
    summary: 'List cinemas (public ACTIVE only; manager scoped; admin all)',
    request: {
      query: listCinemasQuerySchema,
    },
    responses: {
      200: {
        description: 'Paginated list of cinemas',
        content: { 'application/json': { schema: cinemaListResponse } },
      },
      400: {
        description: 'Invalid query parameters',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}

export function registerAdminCinemaOpenApi(registry) {
  const clusterItemResponse = registry.register(
    'CinemaClusterItemResponse',
    z.object({ data: cinemaClusterDtoSchema, meta: itemMetaSchema }),
  );
  const clusterListResponse = registry.register(
    'CinemaClusterListResponse',
    z.object({ data: z.array(cinemaClusterDtoSchema), meta: pageMetaSchema }),
  );
  const cinemaItemResponse = registry.register(
    'CinemaItemResponse',
    z.object({ data: cinemaDtoSchema, meta: itemMetaSchema }),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/cinema-clusters',
    security: [{ bearerAuth: [] }],
    operationId: 'listAdminCinemaClusters',
    tags: ['Admin Cinema Clusters'],
    summary: 'List cinema clusters (Admin)',
    request: { query: listAdminClustersQuerySchema },
    responses: {
      200: {
        description: 'Paginated cluster list',
        content: { 'application/json': { schema: clusterListResponse } },
      },
      400: {
        description: 'Invalid query',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Forbidden',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/admin/cinema-clusters',
    security: [{ bearerAuth: [] }],
    operationId: 'createCinemaCluster',
    tags: ['Admin Cinema Clusters'],
    summary: 'Create cinema cluster (Admin)',
    request: { body: { content: { 'application/json': { schema: createClusterBodySchema } } } },
    responses: {
      201: {
        description: 'Cluster created',
        content: { 'application/json': { schema: clusterItemResponse } },
      },
      409: {
        description: 'Cluster code conflict',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/cinema-clusters/{clusterId}',
    security: [{ bearerAuth: [] }],
    operationId: 'getAdminCinemaCluster',
    tags: ['Admin Cinema Clusters'],
    summary: 'Get cinema cluster details (Admin)',
    request: { params: clusterIdParamsSchema },
    responses: {
      200: {
        description: 'Cluster details',
        content: { 'application/json': { schema: clusterItemResponse } },
      },
      404: {
        description: 'Cluster not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/cinema-clusters/{clusterId}',
    security: [{ bearerAuth: [] }],
    operationId: 'updateCinemaCluster',
    tags: ['Admin Cinema Clusters'],
    summary: 'Update or deactivate cinema cluster (Admin)',
    request: {
      params: clusterIdParamsSchema,
      body: { content: { 'application/json': { schema: updateClusterBodySchema } } },
    },
    responses: {
      200: {
        description: 'Cluster updated',
        content: { 'application/json': { schema: clusterItemResponse } },
      },
      404: {
        description: 'Cluster not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Conflict or cluster in use',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/admin/cinemas',
    security: [{ bearerAuth: [] }],
    operationId: 'createCinema',
    tags: ['Admin Cinemas'],
    summary: 'Create cinema (Admin)',
    request: { body: { content: { 'application/json': { schema: createCinemaBodySchema } } } },
    responses: {
      201: {
        description: 'Cinema created',
        content: { 'application/json': { schema: cinemaItemResponse } },
      },
      409: {
        description: 'Cinema name conflict',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation or reference error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/cinemas/{cinemaId}',
    security: [{ bearerAuth: [] }],
    operationId: 'updateCinema',
    tags: ['Admin Cinemas'],
    summary: 'Update or deactivate cinema (Admin)',
    request: {
      params: cinemaIdParamsSchema,
      body: { content: { 'application/json': { schema: updateCinemaBodySchema } } },
    },
    responses: {
      200: {
        description: 'Cinema updated',
        content: { 'application/json': { schema: cinemaItemResponse } },
      },
      404: {
        description: 'Cinema not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Conflict or cinema in use',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation or reference error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}
