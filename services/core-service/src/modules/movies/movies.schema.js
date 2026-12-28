import {
  errorResponseSchema,
  catalogValidationErrorResponseSchema,
} from './catalog-error.schema.js';
import { z } from 'zod';
import { genreDtoSchema } from '../genres/genres.schema.js';
import {
  SLUG_REGEX,
  UUID_REGEX,
  isValidCalendarDate,
  isValidHttpUrl,
  isValidPosterUrl,
  pageMetaSchema,
  simpleMetaSchema,
  strictPositiveIntQuery,
  tv3ErrorResponseSchema,
} from './catalog-http.js';
import {
  ADMIN_MOVIE_SORT_FIELDS,
  ALL_MOVIE_STATUSES,
  DEFAULT_SUGGESTIONS_LIMIT,
  MAX_MOVIE_CAST,
  MAX_MOVIE_GENRES,
  MAX_SUGGESTIONS_LIMIT,
  PUBLIC_MOVIE_SORT_FIELDS,
  PUBLIC_MOVIE_STATUSES,
} from './movies.constants.js';

const uuidSchema = z.string().regex(UUID_REGEX, 'Phải là UUID hợp lệ.');

const trimmedText = (min, max) =>
  z
    .string({ error: 'Phải là chuỗi ký tự.' })
    .trim()
    .min(min, 'Không được để trống.')
    .max(max, `Tối đa ${max} ký tự.`);

const nullableTrimmedText = (max) => z.union([z.null(), trimmedText(1, max)]);

const backdropUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (url) =>
      isValidHttpUrl(url) ||
      /^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:avif|gif|jpe?g|png|webp)$/i.test(url),
    'Dùng URL HTTP(S) hoặc đường dẫn ảnh nội bộ hợp lệ.',
  )
  .nullable();

const nullableHttpUrl = z.union([
  z.null(),
  z
    .string()
    .min(1, 'Không được để trống.')
    .max(2048, 'URL tối đa 2048 ký tự.')
    .refine(isValidHttpUrl, 'URL phải hợp lệ và dùng giao thức http hoặc https.'),
]);

const nullablePosterUrl = z.union([
  z.null(),
  z
    .string()
    .min(1, 'Không được để trống.')
    .max(2048, 'URL tối đa 2048 ký tự.')
    .refine(
      isValidPosterUrl,
      'URL poster phải là http/https hợp lệ hoặc đường dẫn nội bộ /images/posters/*.',
    ),
]);

const posterUrlDtoSchema = z.string().refine(isValidPosterUrl).nullable();

const nullableCalendarDate = z.union([
  z.null(),
  z
    .string()
    .refine(isValidCalendarDate, 'Ngày phát hành phải theo định dạng lịch YYYY-MM-DD hợp lệ.'),
]);

const movieSlugSchema = z
  .string({ error: 'Slug phim là bắt buộc.' })
  .min(1, 'Không được để trống.')
  .max(200, 'Tối đa 200 ký tự.')
  .regex(SLUG_REGEX, 'Slug chỉ gồm chữ thường a-z, số 0-9 và dấu gạch nối.');

const durationMinutesSchema = z
  .number({ error: 'Thời lượng phải là số nguyên dương.' })
  .int('Phải là số nguyên dương.')
  .min(1, 'Phải là số nguyên dương.')
  .max(2147483647, 'Thời lượng vượt giới hạn cho phép.');

const castNamesSchema = z
  .array(trimmedText(1, 200))
  .max(MAX_MOVIE_CAST, `Tối đa ${MAX_MOVIE_CAST} diễn viên.`)
  .refine(
    (items) => new Set(items).size === items.length,
    'Danh sách diễn viên không được trùng lặp.',
  );

const genreIdsSchema = z
  .array(uuidSchema)
  .max(MAX_MOVIE_GENRES, `Tối đa ${MAX_MOVIE_GENRES} thể loại.`)
  .refine(
    (items) => new Set(items).size === items.length,
    'Danh sách thể loại không được trùng lặp.',
  );

const optionalSearchQuery = z
  .string()
  .transform((val) => val.trim())
  .refine((val) => val.length <= 100, 'Từ khóa tìm kiếm tối đa 100 ký tự.')
  .transform((val) => (val.length === 0 ? undefined : val))
  .optional();

export const movieIdParamsSchema = z
  .object({
    movieId: uuidSchema,
  })
  .strict();

export const listPublicMoviesQuerySchema = z
  .object({
    q: optionalSearchQuery,
    status: z.enum(PUBLIC_MOVIE_STATUSES).optional(),
    genreId: uuidSchema.optional(),
    page: strictPositiveIntQuery(1, 2147483647, 1, 'Phải là số nguyên lớn hơn hoặc bằng 1.'),
    pageSize: strictPositiveIntQuery(1, 100, 20, 'Phải là số nguyên từ 1 đến 100.'),
    sort: z.enum(PUBLIC_MOVIE_SORT_FIELDS).default('releaseDate'),
    order: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export const suggestMoviesQuerySchema = z
  .object({
    q: z
      .string({ error: 'Từ khóa tìm kiếm là bắt buộc.' })
      .transform((val) => val.trim())
      .refine((val) => val.length >= 2, 'Cần ít nhất 2 ký tự sau trim.')
      .refine((val) => val.length <= 100, 'Từ khóa tìm kiếm tối đa 100 ký tự.'),
    limit: strictPositiveIntQuery(
      1,
      MAX_SUGGESTIONS_LIMIT,
      DEFAULT_SUGGESTIONS_LIMIT,
      `Phải là số nguyên từ 1 đến ${MAX_SUGGESTIONS_LIMIT}.`,
    ),
  })
  .strict();

export const listAdminMoviesQuerySchema = z
  .object({
    q: optionalSearchQuery,
    status: z.enum(ALL_MOVIE_STATUSES).optional(),
    genreId: uuidSchema.optional(),
    page: strictPositiveIntQuery(1, 2147483647, 1, 'Phải là số nguyên lớn hơn hoặc bằng 1.'),
    pageSize: strictPositiveIntQuery(1, 100, 20, 'Phải là số nguyên từ 1 đến 100.'),
    sort: z.enum(ADMIN_MOVIE_SORT_FIELDS).default('updatedAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export const createMovieBodySchema = z
  .object({
    title: trimmedText(1, 200),
    slug: movieSlugSchema,
    durationMinutes: durationMinutesSchema,
    status: z.enum(ALL_MOVIE_STATUSES),
    synopsis: nullableTrimmedText(10000).optional().default(null),
    director: nullableTrimmedText(200).optional().default(null),
    castNames: castNamesSchema.optional().default([]),
    posterUrl: nullablePosterUrl.optional().default(null),
    backdropUrl: backdropUrlSchema.optional().default(null),
    trailerUrl: nullableHttpUrl.optional().default(null),
    ageRating: nullableTrimmedText(20).optional().default(null),
    releaseDate: nullableCalendarDate.optional().default(null),
    genreIds: genreIdsSchema.optional().default([]),
  })
  .strict();

export const patchMovieBodySchema = z
  .object({
    title: trimmedText(1, 200).optional(),
    slug: movieSlugSchema.optional(),
    durationMinutes: durationMinutesSchema.optional(),
    status: z.enum(ALL_MOVIE_STATUSES).optional(),
    synopsis: nullableTrimmedText(10000).optional(),
    director: nullableTrimmedText(200).optional(),
    castNames: castNamesSchema.optional(),
    posterUrl: nullablePosterUrl.optional(),
    backdropUrl: backdropUrlSchema.optional(),
    trailerUrl: nullableHttpUrl.optional(),
    ageRating: nullableTrimmedText(20).optional(),
    releaseDate: nullableCalendarDate.optional(),
    genreIds: genreIdsSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length >= 1, {
    message: 'Cần cung cấp ít nhất một trường để cập nhật.',
    path: ['body'],
  });

export const movieSummaryDtoSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1).max(200),
  slug: z.string().min(1).max(200),
  durationMinutes: z.number().int().min(1),
  posterUrl: posterUrlDtoSchema,
  backdropUrl: backdropUrlSchema,
  ageRating: z.string().min(1).max(20).nullable(),
  releaseDate: z.string().nullable(),
  status: z.enum(PUBLIC_MOVIE_STATUSES),
  genres: z.array(genreDtoSchema),
});

export const movieDetailDtoSchema = movieSummaryDtoSchema.extend({
  synopsis: z.string().nullable(),
  director: z.string().nullable(),
  castNames: z.array(z.string()),
  trailerUrl: z.string().url().nullable(),
});

export const movieAdminDtoSchema = movieDetailDtoSchema.extend({
  status: z.enum(ALL_MOVIE_STATUSES),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const movieSuggestionDtoSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1).max(200),
  slug: z.string().min(1).max(200),
  posterUrl: posterUrlDtoSchema,
  backdropUrl: backdropUrlSchema,
});

export const moviePageSchema = z.object({
  data: z.array(movieSummaryDtoSchema),
  meta: pageMetaSchema,
});

export const movieDetailResponseSchema = z.object({
  data: movieDetailDtoSchema,
  meta: simpleMetaSchema,
});

export const movieAdminPageSchema = z.object({
  data: z.array(movieAdminDtoSchema),
  meta: pageMetaSchema,
});

export const movieAdminResponseSchema = z.object({
  data: movieAdminDtoSchema,
  meta: simpleMetaSchema,
});

export const suggestionsResponseSchema = z.object({
  data: z.array(movieSuggestionDtoSchema),
  meta: z.object({
    limit: z.number().int().min(1).max(MAX_SUGGESTIONS_LIMIT),
    requestId: z.string(),
  }),
});

export function registerPublicMovieOpenApi(registry) {
  const moviePage = registry.register('MoviePage', moviePageSchema);
  const movieDetailResponse = registry.register('MovieDetailResponse', movieDetailResponseSchema);
  const suggestionsResponse = registry.register('SuggestionsResponse', suggestionsResponseSchema);
  const tv3Error = registry.register('CatalogErrorResponse', tv3ErrorResponseSchema);
  const genericError = registry.register('ErrorResponse', errorResponseSchema);
  const validationError = registry.register(
    'CatalogValidationErrorResponse',
    catalogValidationErrorResponseSchema,
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/movies',
    operationId: 'listMovies',
    tags: ['Movies'],
    summary: 'List, search and filter public movies',
    security: [],
    request: {
      query: z.object({
        q: z.string().max(100).optional(),
        status: z.enum(PUBLIC_MOVIE_STATUSES).optional(),
        genreId: z.string().uuid().optional(),
        page: z.coerce.number().int().min(1).default(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).default(20).optional(),
        sort: z.enum(PUBLIC_MOVIE_SORT_FIELDS).default('releaseDate').optional(),
        order: z.enum(['asc', 'desc']).default('desc').optional(),
      }),
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Paginated public movies',
        content: { 'application/json': { schema: moviePage } },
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

  registry.registerPath({
    method: 'get',
    path: '/api/v1/movies/suggestions',
    operationId: 'suggestMovies',
    tags: ['Movies'],
    summary: 'Autocomplete movie titles',
    security: [],
    request: {
      query: z.object({
        q: z.string().min(2).max(100),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(MAX_SUGGESTIONS_LIMIT)
          .default(DEFAULT_SUGGESTIONS_LIMIT)
          .optional(),
      }),
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Matching movie suggestions',
        content: { 'application/json': { schema: suggestionsResponse } },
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

  registry.registerPath({
    method: 'get',
    path: '/api/v1/movies/{movieId}',
    operationId: 'getMovie',
    tags: ['Movies'],
    summary: 'Get public movie details',
    security: [],
    request: {
      params: movieIdParamsSchema,
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Movie details',
        content: { 'application/json': { schema: movieDetailResponse } },
      },
      400: {
        description: 'Invalid movieId',
        content: { 'application/json': { schema: validationError } },
      },
      404: {
        description: 'Movie not found or hidden',
        content: { 'application/json': { schema: tv3Error } },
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

export function registerAdminMovieOpenApi(registry) {
  const movieAdminPage = registry.register('MovieAdminPage', movieAdminPageSchema);
  const movieAdminResponse = registry.register('MovieAdminResponse', movieAdminResponseSchema);
  const movieCreate = registry.register('MovieCreate', createMovieBodySchema);
  const moviePatch = registry.register('MoviePatch', patchMovieBodySchema);
  const tv3Error = registry.register('CatalogErrorResponse', tv3ErrorResponseSchema);
  const genericError = registry.register('ErrorResponse', errorResponseSchema);
  const validationError = registry.register(
    'CatalogValidationErrorResponse',
    catalogValidationErrorResponseSchema,
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/movies',
    operationId: 'listAdminMovies',
    tags: ['Movies'],
    summary: 'List all movies including hidden (Admin)',
    security: [{ bearerAuth: [] }],
    request: {
      query: z.object({
        q: z.string().max(100).optional(),
        status: z.enum(ALL_MOVIE_STATUSES).optional(),
        genreId: z.string().uuid().optional(),
        page: z.coerce.number().int().min(1).default(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).default(20).optional(),
        sort: z.enum(ADMIN_MOVIE_SORT_FIELDS).default('updatedAt').optional(),
        order: z.enum(['asc', 'desc']).default('desc').optional(),
      }),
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
      200: {
        description: 'Paginated admin movies',
        content: { 'application/json': { schema: movieAdminPage } },
      },
      400: {
        description: 'Invalid query',
        content: { 'application/json': { schema: validationError } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: genericError } },
      },
      403: { description: 'Forbidden', content: { 'application/json': { schema: genericError } } },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/admin/movies',
    operationId: 'createMovie',
    tags: ['Movies'],
    summary: 'Create a movie (Admin)',
    security: [{ bearerAuth: [] }],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: movieCreate } },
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
        description: 'Movie created',
        content: { 'application/json': { schema: movieAdminResponse } },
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
      409: { description: 'Slug conflict', content: { 'application/json': { schema: tv3Error } } },
      422: {
        description: 'Validation or invalid genre reference',
        content: { 'application/json': { schema: tv3Error } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/movies/{movieId}',
    operationId: 'getAdminMovie',
    tags: ['Movies'],
    summary: 'Get movie details for admin',
    security: [{ bearerAuth: [] }],
    request: {
      params: movieIdParamsSchema,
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
      200: {
        description: 'Admin movie details',
        content: { 'application/json': { schema: movieAdminResponse } },
      },
      400: {
        description: 'Invalid movieId',
        content: { 'application/json': { schema: validationError } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: genericError } },
      },
      403: { description: 'Forbidden', content: { 'application/json': { schema: genericError } } },
      404: {
        description: 'Movie not found',
        content: { 'application/json': { schema: tv3Error } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/movies/{movieId}',
    operationId: 'patchMovie',
    tags: ['Movies'],
    summary: 'Partially update a movie (Admin)',
    security: [{ bearerAuth: [] }],
    request: {
      params: movieIdParamsSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: moviePatch } },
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
        description: 'Movie updated',
        content: { 'application/json': { schema: movieAdminResponse } },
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
        description: 'Movie not found',
        content: { 'application/json': { schema: tv3Error } },
      },
      409: {
        description: 'Slug conflict or movie in use',
        content: { 'application/json': { schema: tv3Error } },
      },
      422: {
        description: 'Validation or invalid genre reference',
        content: { 'application/json': { schema: tv3Error } },
      },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/admin/movies/{movieId}',
    operationId: 'deleteMovie',
    tags: ['Movies'],
    summary: 'Delete an unreferenced hidden movie (Admin)',
    security: [{ bearerAuth: [] }],
    request: {
      params: movieIdParamsSchema,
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
      204: { description: 'Movie deleted' },
      400: {
        description: 'Invalid movieId',
        content: { 'application/json': { schema: validationError } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: genericError } },
      },
      403: { description: 'Forbidden', content: { 'application/json': { schema: genericError } } },
      404: {
        description: 'Movie not found',
        content: { 'application/json': { schema: tv3Error } },
      },
      409: {
        description: 'Movie not hidden or still referenced',
        content: { 'application/json': { schema: tv3Error } },
      },
    },
  });
}
