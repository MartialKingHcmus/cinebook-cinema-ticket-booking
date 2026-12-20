import { errorResponseSchema } from '@cinebook/contracts';
import { z } from 'zod';
import {
  ALL_SHOWTIME_STATUSES,
  MANAGER_SHOWTIME_SORT_FIELDS,
  MVP_BUFFER_MINUTES,
  PUBLIC_SHOWTIME_SORT_FIELDS,
  PUBLIC_SHOWTIME_STATUSES,
  SHOWTIME_FORMATS,
  UNAVAILABLE_REASONS,
} from './showtimes.constants.js';
import {
  TIME_HHMM_REGEX,
  UUID_REGEX,
  isValidCalendarDate,
  isValidRfc3339WithTimezone,
  showtimeErrorResponseSchema,
  showtimeErrorDetailSchema,
  showtimePageMetaSchema,
  showtimeSimpleMetaSchema,
  strictPositiveIntQuery,
} from './showtimes.http.js';

const showtimeValidationErrorSchema = errorResponseSchema.extend({
  error: errorResponseSchema.shape.error.extend({
    code: z.enum(['INVALID_REQUEST', 'VALIDATION_ERROR']),
    details: z.array(showtimeErrorDetailSchema.strict()),
  }),
});

const uuidSchema = z.string().regex(UUID_REGEX, 'Phải là UUID hợp lệ.');

const calendarDateSchema = z
  .string()
  .refine(isValidCalendarDate, 'Ngày chiếu phải theo định dạng lịch YYYY-MM-DD hợp lệ.');

const timeHhmmSchema = z
  .string()
  .regex(TIME_HHMM_REGEX, 'Giờ lọc phải theo định dạng HH:mm từ 00:00 đến 23:59.');

const rfc3339StartAtSchema = z
  .string({ error: 'Thời điểm bắt đầu là bắt buộc.' })
  .refine(
    isValidRfc3339WithTimezone,
    'Thời điểm bắt đầu phải là ISO 8601 / RFC 3339 hợp lệ có timezone.',
  );

function refineVietnamTimeWindow(data, ctx) {
  if ((data.timeFrom !== undefined || data.timeTo !== undefined) && data.date === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['date'],
      message: 'Khi lọc theo timeFrom hoặc timeTo bắt buộc phải truyền date.',
    });
  }
  if (data.timeFrom !== undefined && data.timeTo !== undefined && data.timeFrom >= data.timeTo) {
    ctx.addIssue({
      code: 'custom',
      path: ['timeTo'],
      message: 'timeTo phải lớn hơn timeFrom trong cùng ngày Việt Nam.',
    });
  }
}

export const showtimeIdParamsSchema = z
  .object({
    showtimeId: uuidSchema,
  })
  .strict();

export const movieIdParamsSchema = z
  .object({
    movieId: uuidSchema,
  })
  .strict();

export const cinemaIdParamsSchema = z
  .object({
    cinemaId: uuidSchema,
  })
  .strict();

const basePublicShowtimesQueryFields = {
  date: calendarDateSchema.optional(),
  format: z.enum(SHOWTIME_FORMATS).optional(),
  timeFrom: timeHhmmSchema.optional(),
  timeTo: timeHhmmSchema.optional(),
  status: z.enum(PUBLIC_SHOWTIME_STATUSES).default('on_sale'),
  page: strictPositiveIntQuery(1, 2147483647, 1, 'Phải là số nguyên lớn hơn hoặc bằng 1.'),
  pageSize: strictPositiveIntQuery(1, 100, 20, 'Phải là số nguyên từ 1 đến 100.'),
  sort: z.enum(PUBLIC_SHOWTIME_SORT_FIELDS).default('startAt'),
  order: z.enum(['asc', 'desc']).default('asc'),
};

export const listPublicShowtimesQuerySchema = z
  .object({
    movieId: uuidSchema.optional(),
    cinemaId: uuidSchema.optional(),
    ...basePublicShowtimesQueryFields,
  })
  .strict()
  .superRefine(refineVietnamTimeWindow);

export const listMovieShowtimesQuerySchema = z
  .object({
    cinemaId: uuidSchema.optional(),
    ...basePublicShowtimesQueryFields,
  })
  .strict()
  .superRefine(refineVietnamTimeWindow);

export const listCinemaShowtimesQuerySchema = z
  .object({
    movieId: uuidSchema.optional(),
    ...basePublicShowtimesQueryFields,
  })
  .strict()
  .superRefine(refineVietnamTimeWindow);

export const listManagerShowtimesQuerySchema = z
  .object({
    movieId: uuidSchema.optional(),
    cinemaId: uuidSchema.optional(),
    roomId: uuidSchema.optional(),
    date: calendarDateSchema.optional(),
    format: z.enum(SHOWTIME_FORMATS).optional(),
    timeFrom: timeHhmmSchema.optional(),
    timeTo: timeHhmmSchema.optional(),
    status: z.enum(ALL_SHOWTIME_STATUSES).optional(),
    page: strictPositiveIntQuery(1, 2147483647, 1, 'Phải là số nguyên lớn hơn hoặc bằng 1.'),
    pageSize: strictPositiveIntQuery(1, 100, 20, 'Phải là số nguyên từ 1 đến 100.'),
    sort: z.enum(MANAGER_SHOWTIME_SORT_FIELDS).default('startAt'),
    order: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict()
  .superRefine(refineVietnamTimeWindow);

export const createShowtimeBodySchema = z
  .object({
    movieId: uuidSchema,
    cinemaId: uuidSchema,
    roomId: uuidSchema,
    format: z.enum(SHOWTIME_FORMATS),
    startAt: rfc3339StartAtSchema,
  })
  .strict();

export const patchShowtimeBodySchema = z
  .object({
    movieId: uuidSchema.optional(),
    cinemaId: uuidSchema.optional(),
    roomId: uuidSchema.optional(),
    format: z.enum(SHOWTIME_FORMATS).optional(),
    startAt: rfc3339StartAtSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length >= 1, {
    message: 'Cần cung cấp ít nhất một trường để cập nhật.',
    path: ['body'],
  });

export const publishShowtimeBodySchema = z.object({}).strict();

export const showtimePublicDtoSchema = z.object({
  id: z.string().uuid(),
  movieId: z.string().uuid(),
  cinemaId: z.string().uuid(),
  roomId: z.string().uuid(),
  format: z.enum(SHOWTIME_FORMATS),
  startAt: z.string(),
  endAt: z.string(),
  status: z.enum(PUBLIC_SHOWTIME_STATUSES),
  isBookable: z.boolean(),
  unavailableReason: z.enum(UNAVAILABLE_REASONS).nullable(),
});

export const showtimeAdminDtoSchema = showtimePublicDtoSchema.extend({
  status: z.enum(ALL_SHOWTIME_STATUSES),
  bufferMinutes: z.literal(MVP_BUFFER_MINUTES),
  occupiedUntilAt: z.string(),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const showtimePageSchema = z.object({
  data: z.array(showtimePublicDtoSchema),
  meta: showtimePageMetaSchema,
});

export const showtimePublicResponseSchema = z.object({
  data: showtimePublicDtoSchema,
  meta: showtimeSimpleMetaSchema,
});

export const showtimeAdminPageSchema = z.object({
  data: z.array(showtimeAdminDtoSchema),
  meta: showtimePageMetaSchema,
});

export const showtimeAdminResponseSchema = z.object({
  data: showtimeAdminDtoSchema,
  meta: showtimeSimpleMetaSchema,
});

const openApiPublicQueryFields = {
  date: z.string().optional(),
  format: z.enum(SHOWTIME_FORMATS).optional(),
  timeFrom: z.string().optional(),
  timeTo: z.string().optional(),
  status: z.enum(PUBLIC_SHOWTIME_STATUSES).default('on_sale').optional(),
  page: z.coerce.number().int().min(1).default(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(20).optional(),
  sort: z.enum(PUBLIC_SHOWTIME_SORT_FIELDS).default('startAt').optional(),
  order: z.enum(['asc', 'desc']).default('asc').optional(),
};

export function registerPublicShowtimeOpenApi(registry) {
  const showtimePage = registry.register('ShowtimePage', showtimePageSchema);
  const showtimePublicResponse = registry.register(
    'ShowtimePublicResponse',
    showtimePublicResponseSchema,
  );
  const showtimeError = registry.register('ShowtimeErrorResponse', showtimeErrorResponseSchema);
  const genericError = registry.register('ErrorResponse', errorResponseSchema);
  const validationError = registry.register(
    'ShowtimeValidationErrorResponse',
    showtimeValidationErrorSchema,
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/showtimes',
    operationId: 'listShowtimes',
    tags: ['Showtimes'],
    summary: 'List and filter public showtimes',
    security: [],
    request: {
      query: z.object({
        movieId: z.string().uuid().optional(),
        cinemaId: z.string().uuid().optional(),
        ...openApiPublicQueryFields,
      }),
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Paginated public showtimes',
        content: { 'application/json': { schema: showtimePage } },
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
    path: '/api/v1/movies/{movieId}/showtimes',
    operationId: 'listMovieShowtimes',
    tags: ['Showtimes'],
    summary: 'List public showtimes for a movie',
    security: [],
    request: {
      params: movieIdParamsSchema,
      query: z.object({
        cinemaId: z.string().uuid().optional(),
        ...openApiPublicQueryFields,
      }),
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Paginated movie showtimes',
        content: { 'application/json': { schema: showtimePage } },
      },
      400: {
        description: 'Invalid parameters or query',
        content: { 'application/json': { schema: validationError } },
      },
      404: {
        description: 'Movie not found or hidden',
        content: { 'application/json': { schema: showtimeError } },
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
    path: '/api/v1/cinemas/{cinemaId}/showtimes',
    operationId: 'listCinemaShowtimes',
    tags: ['Showtimes'],
    summary: 'List public showtimes for a cinema',
    security: [],
    request: {
      params: cinemaIdParamsSchema,
      query: z.object({
        movieId: z.string().uuid().optional(),
        ...openApiPublicQueryFields,
      }),
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Paginated cinema showtimes',
        content: { 'application/json': { schema: showtimePage } },
      },
      400: {
        description: 'Invalid parameters or query',
        content: { 'application/json': { schema: validationError } },
      },
      404: {
        description: 'Cinema not found or inactive',
        content: { 'application/json': { schema: showtimeError } },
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
    path: '/api/v1/showtimes/{showtimeId}',
    operationId: 'getShowtime',
    tags: ['Showtimes'],
    summary: 'Get public showtime details',
    security: [],
    request: {
      params: showtimeIdParamsSchema,
    },
    responses: {
      503: {
        description: 'Dependency unavailable',
        content: { 'application/json': { schema: genericError } },
      },
      200: {
        description: 'Showtime details',
        content: { 'application/json': { schema: showtimePublicResponse } },
      },
      400: {
        description: 'Invalid showtimeId',
        content: { 'application/json': { schema: validationError } },
      },
      404: {
        description: 'Showtime not found, draft, or movie hidden',
        content: { 'application/json': { schema: showtimeError } },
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

export function registerManagerShowtimeOpenApi(registry) {
  const showtimeAdminPage = registry.register('ShowtimeAdminPage', showtimeAdminPageSchema);
  const showtimeAdminResponse = registry.register(
    'ShowtimeAdminResponse',
    showtimeAdminResponseSchema,
  );
  const showtimeCreate = registry.register('ShowtimeCreate', createShowtimeBodySchema);
  const showtimePatch = registry.register('ShowtimePatch', patchShowtimeBodySchema);
  const publishRequest = registry.register('PublishRequest', publishShowtimeBodySchema);
  const showtimeError = registry.register('ShowtimeErrorResponse', showtimeErrorResponseSchema);
  const genericError = registry.register('ErrorResponse', errorResponseSchema);
  const validationError = registry.register(
    'ShowtimeValidationErrorResponse',
    showtimeValidationErrorSchema,
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/manager/showtimes',
    operationId: 'listManagerShowtimes',
    tags: ['Showtimes'],
    summary: 'List showtimes within manager cluster scope (or all for admin)',
    security: [{ BearerAuth: [] }],
    request: {
      query: z.object({
        movieId: z.string().uuid().optional(),
        cinemaId: z.string().uuid().optional(),
        roomId: z.string().uuid().optional(),
        date: z.string().optional(),
        format: z.enum(SHOWTIME_FORMATS).optional(),
        timeFrom: z.string().optional(),
        timeTo: z.string().optional(),
        status: z.enum(ALL_SHOWTIME_STATUSES).optional(),
        page: z.coerce.number().int().min(1).default(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).default(20).optional(),
        sort: z.enum(MANAGER_SHOWTIME_SORT_FIELDS).default('startAt').optional(),
        order: z.enum(['asc', 'desc']).default('asc').optional(),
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
        description: 'Paginated manager showtimes',
        content: { 'application/json': { schema: showtimeAdminPage } },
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
      404: {
        description: 'Cinema or room outside scope',
        content: { 'application/json': { schema: showtimeError } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/manager/showtimes',
    operationId: 'createShowtime',
    tags: ['Showtimes'],
    summary: 'Create a draft showtime with room lock and overlap protection',
    security: [{ BearerAuth: [] }],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: showtimeCreate } },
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
        description: 'Showtime created in draft status',
        content: { 'application/json': { schema: showtimeAdminResponse } },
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
        description: 'Cinema/room not found or outside scope',
        content: { 'application/json': { schema: showtimeError } },
      },
      409: {
        description: 'Showtime overlap',
        content: { 'application/json': { schema: showtimeError } },
      },
      422: {
        description: 'Validation, reference, room-cinema mismatch, or unsupported format',
        content: { 'application/json': { schema: showtimeError } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/manager/showtimes/{showtimeId}',
    operationId: 'getManagerShowtime',
    tags: ['Showtimes'],
    summary: 'Get showtime details within manager scope',
    security: [{ BearerAuth: [] }],
    request: {
      params: showtimeIdParamsSchema,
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
        description: 'Manager showtime details',
        content: { 'application/json': { schema: showtimeAdminResponse } },
      },
      400: {
        description: 'Invalid showtimeId',
        content: { 'application/json': { schema: validationError } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: genericError } },
      },
      403: { description: 'Forbidden', content: { 'application/json': { schema: genericError } } },
      404: {
        description: 'Not found or outside scope',
        content: { 'application/json': { schema: showtimeError } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/manager/showtimes/{showtimeId}',
    operationId: 'patchShowtime',
    tags: ['Showtimes'],
    summary: 'Update a draft showtime with lock ordering and overlap protection',
    security: [{ BearerAuth: [] }],
    request: {
      params: showtimeIdParamsSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: showtimePatch } },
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
        description: 'Showtime updated',
        content: { 'application/json': { schema: showtimeAdminResponse } },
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
        description: 'Not found or outside scope',
        content: { 'application/json': { schema: showtimeError } },
      },
      409: {
        description: 'Showtime locked or overlap',
        content: { 'application/json': { schema: showtimeError } },
      },
      422: {
        description: 'Validation, reference, mismatch, or unsupported format',
        content: { 'application/json': { schema: showtimeError } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/manager/showtimes/{showtimeId}/publish',
    operationId: 'publishShowtime',
    tags: ['Showtimes'],
    summary: 'Publish a draft showtime to on_sale with capacity snapshot',
    security: [{ BearerAuth: [] }],
    request: {
      params: showtimeIdParamsSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: publishRequest } },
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
        description: 'Showtime is on_sale',
        content: { 'application/json': { schema: showtimeAdminResponse } },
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
        description: 'Not found or outside scope',
        content: { 'application/json': { schema: showtimeError } },
      },
      409: {
        description: 'Movie not public, not sellable, or overlap',
        content: { 'application/json': { schema: showtimeError } },
      },
      422: {
        description: 'Validation, room-cinema mismatch, or unsupported format',
        content: { 'application/json': { schema: showtimeError } },
      },
    },
  });
}
