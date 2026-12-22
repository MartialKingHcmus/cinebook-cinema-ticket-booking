import {
  errorResponseSchema,
  catalogValidationErrorResponseSchema,
} from '../movies/catalog-error.schema.js';
import { z } from 'zod';
import {
  SLUG_REGEX,
  UUID_REGEX,
  pageMetaSchema,
  simpleMetaSchema,
  strictPositiveIntQuery,
  tv3ErrorResponseSchema,
} from '../movies/catalog-http.js';

export const GENRE_SORT_FIELDS = ['name'];

const genreNameSchema = z
  .string({ error: 'Tên thể loại là bắt buộc.' })
  .trim()
  .min(1, 'Không được để trống.')
  .max(100, 'Tối đa 100 ký tự.');

const genreSlugSchema = z
  .string({ error: 'Slug thể loại là bắt buộc.' })
  .min(1, 'Không được để trống.')
  .max(100, 'Tối đa 100 ký tự.')
  .regex(SLUG_REGEX, 'Slug chỉ gồm chữ thường a-z, số 0-9 và dấu gạch nối.');

export const genreIdParamsSchema = z
  .object({
    genreId: z.string().regex(UUID_REGEX, 'Phải là UUID hợp lệ.'),
  })
  .strict();

export const listGenresQuerySchema = z
  .object({
    page: strictPositiveIntQuery(1, 2147483647, 1, 'Phải là số nguyên lớn hơn hoặc bằng 1.'),
    pageSize: strictPositiveIntQuery(1, 100, 20, 'Phải là số nguyên từ 1 đến 100.'),
    sort: z.enum(GENRE_SORT_FIELDS).default('name'),
    order: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict();

export const createGenreBodySchema = z
  .object({
    name: genreNameSchema,
    slug: genreSlugSchema,
  })
  .strict();

export const patchGenreBodySchema = z
  .object({
    name: genreNameSchema.optional(),
    slug: genreSlugSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length >= 1, {
    message: 'Cần cung cấp ít nhất một trường để cập nhật.',
    path: ['body'],
  });

export const genreDtoSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  slug: z.string().min(1).max(100),
});

export const genreResponseSchema = z.object({
  data: genreDtoSchema,
  meta: simpleMetaSchema,
});

export const genrePageSchema = z.object({
  data: z.array(genreDtoSchema),
  meta: pageMetaSchema,
});

export function registerPublicGenreOpenApi(registry) {
  const genrePage = registry.register('GenrePage', genrePageSchema);
  const genericError = registry.register('ErrorResponse', errorResponseSchema);
  const validationError = registry.register(
    'CatalogValidationErrorResponse',
    catalogValidationErrorResponseSchema,
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/genres',
    operationId: 'listGenres',
    tags: ['Genres'],
    summary: 'List genres with pagination',
    security: [],
    request: {
      query: z.object({
        page: z.coerce.number().int().min(1).default(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).default(20).optional(),
        sort: z.enum(GENRE_SORT_FIELDS).default('name').optional(),
        order: z.enum(['asc', 'desc']).default('asc').optional(),
      }),
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Paginated list of genres',
        content: { 'application/json': { schema: genrePage } },
      },
      400: {
        description: 'Invalid query parameters',
        content: { 'application/json': { schema: validationError } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: genericError } },
      },
      500: {
        description: 'Internal server error',
        content: { 'application/json': { schema: genericError } },
      },
    },
  });
}

export function registerAdminGenreOpenApi(registry) {
  const genreResponse = registry.register('GenreResponse', genreResponseSchema);
  const genreCreate = registry.register('GenreCreate', createGenreBodySchema);
  const genrePatch = registry.register('GenrePatch', patchGenreBodySchema);
  const tv3Error = registry.register('CatalogErrorResponse', tv3ErrorResponseSchema);
  const genericError = registry.register('ErrorResponse', errorResponseSchema);
  const validationError = registry.register(
    'CatalogValidationErrorResponse',
    catalogValidationErrorResponseSchema,
  );

  registry.registerPath({
    method: 'post',
    path: '/api/v1/admin/genres',
    operationId: 'createGenre',
    tags: ['Genres'],
    summary: 'Create a genre (Admin)',
    security: [{ BearerAuth: [] }],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: genreCreate } },
      },
    },
    responses: {
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: genericError } },
      },
      500: {
        description: 'Internal server error',
        content: { 'application/json': { schema: genericError } },
      },
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      413: {
        description: 'Payload too large',
        content: { 'application/json': { schema: genericError } },
      },
      201: {
        description: 'Genre created',
        content: { 'application/json': { schema: genreResponse } },
      },
      400: {
        description: 'Invalid JSON',
        content: { 'application/json': { schema: validationError } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: genericError } },
      },
      403: { description: 'Forbidden', content: { 'application/json': { schema: genericError } } },
      409: {
        description: 'Slug or name conflict',
        content: { 'application/json': { schema: tv3Error } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: tv3Error } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/genres/{genreId}',
    operationId: 'patchGenre',
    tags: ['Genres'],
    summary: 'Update a genre (Admin)',
    security: [{ BearerAuth: [] }],
    request: {
      params: genreIdParamsSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: genrePatch } },
      },
    },
    responses: {
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: genericError } },
      },
      500: {
        description: 'Internal server error',
        content: { 'application/json': { schema: genericError } },
      },
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      413: {
        description: 'Payload too large',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Genre updated',
        content: { 'application/json': { schema: genreResponse } },
      },
      400: {
        description: 'Invalid request',
        content: { 'application/json': { schema: validationError } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: genericError } },
      },
      403: { description: 'Forbidden', content: { 'application/json': { schema: genericError } } },
      404: {
        description: 'Genre not found',
        content: { 'application/json': { schema: tv3Error } },
      },
      409: {
        description: 'Slug or name conflict',
        content: { 'application/json': { schema: tv3Error } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: tv3Error } },
      },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/admin/genres/{genreId}',
    operationId: 'deleteGenre',
    tags: ['Genres'],
    summary: 'Delete an unused genre (Admin)',
    security: [{ BearerAuth: [] }],
    request: {
      params: genreIdParamsSchema,
    },
    responses: {
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: genericError } },
      },
      500: {
        description: 'Internal server error',
        content: { 'application/json': { schema: genericError } },
      },
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      204: { description: 'Genre deleted' },
      400: {
        description: 'Invalid genreId',
        content: { 'application/json': { schema: validationError } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: genericError } },
      },
      403: { description: 'Forbidden', content: { 'application/json': { schema: genericError } } },
      404: {
        description: 'Genre not found',
        content: { 'application/json': { schema: tv3Error } },
      },
      409: {
        description: 'Genre is in use',
        content: { 'application/json': { schema: tv3Error } },
      },
    },
  });
}
