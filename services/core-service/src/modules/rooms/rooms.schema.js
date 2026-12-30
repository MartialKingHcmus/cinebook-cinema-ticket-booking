import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { errorResponseSchema } from '@cinebook/contracts';
import {
  cinemaIdParamsSchema,
  entityStatusSchema,
  itemMetaSchema,
  pageMetaSchema,
  paginationQueryBase,
  uuidSchema,
} from '../cinemas/cinemas.schema.js';

extendZodWithOpenApi(z);

export const screenFormatSchema = z.enum(['2D', '3D', 'IMAX']);

const supportedFormatsSchema = z
  .array(screenFormatSchema)
  .min(1, 'supportedFormats must contain at least 1 format')
  .refine((arr) => new Set(arr).size === arr.length, {
    message: 'supportedFormats must not contain duplicate values',
  })
  .openapi({
    description:
      'Distinct formats supported by this room. Must include screenType (defaults to [screenType] on create when omitted).',
  });

const trimmedRoomName = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, 'Must not be empty').max(150));

export const roomIdParamsSchema = z.object({
  roomId: uuidSchema,
});

export const listCinemaRoomsQuerySchema = z.object({
  ...paginationQueryBase,
  status: entityStatusSchema.optional(),
  sort: z.enum(['name', 'createdAt']).default('name'),
});

export const createRoomBodySchema = z
  .object({
    name: trimmedRoomName,
    screenType: screenFormatSchema,
    supportedFormats: supportedFormatsSchema.optional(),
    totalRows: z.number().int().min(0).max(50).optional().default(0),
    totalCols: z.number().int().min(0).max(50).optional().default(0),
    status: entityStatusSchema.optional().default('ACTIVE'),
  })
  .strict()
  .openapi({
    description:
      'Room creation payload. If supportedFormats is omitted, the service stores [screenType]; otherwise supportedFormats must contain screenType.',
  });

export const updateRoomBodySchema = z
  .object({
    name: trimmedRoomName.optional(),
    screenType: screenFormatSchema.optional(),
    supportedFormats: supportedFormatsSchema.optional(),
    status: entityStatusSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  })
  .openapi({
    description:
      'Partial room update payload. When screenType or supportedFormats is updated, the service merges with the locked persisted room and requires screenType to remain in supportedFormats.',
  });

export const roomDtoSchema = z.object({
  id: uuidSchema,
  cinemaId: uuidSchema,
  name: z.string(),
  screenType: screenFormatSchema,
  supportedFormats: z.array(screenFormatSchema),
  totalRows: z.number().int().min(0).max(50),
  totalCols: z.number().int().min(0).max(50),
  layoutVersion: z.number().int().min(1),
  status: entityStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export function registerPublicRoomOpenApi(registry) {
  const roomListResponse = registry.register(
    'RoomListResponse',
    z.object({
      data: z.array(roomDtoSchema),
      meta: pageMetaSchema,
    }),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/cinemas/{cinemaId}/rooms',
    operationId: 'listCinemaRooms',
    tags: ['Rooms'],
    security: [],
    summary: 'List rooms in a cinema (public ACTIVE only; manager scoped; admin all)',
    request: {
      params: cinemaIdParamsSchema,
      query: listCinemaRoomsQuerySchema,
    },
    responses: {
      200: {
        description: 'Paginated list of rooms',
        content: { 'application/json': { schema: roomListResponse } },
      },
      400: {
        description: 'Invalid path or query parameters',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Cinema not found or out of scope',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}

export function registerAdminRoomOpenApi(registry) {
  const roomItemResponse = registry.register(
    'RoomItemResponse',
    z.object({ data: roomDtoSchema, meta: itemMetaSchema }),
  );

  registry.registerPath({
    method: 'post',
    path: '/api/v1/admin/cinemas/{cinemaId}/rooms',
    security: [{ bearerAuth: [] }],
    operationId: 'createRoom',
    tags: ['Admin Rooms'],
    summary: 'Create a room in a cinema (Admin)',
    request: {
      params: cinemaIdParamsSchema,
      body: { content: { 'application/json': { schema: createRoomBodySchema } } },
    },
    responses: {
      201: {
        description: 'Room created',
        content: { 'application/json': { schema: roomItemResponse } },
      },
      404: {
        description: 'Cinema not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Room name conflict',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/rooms/{roomId}',
    security: [{ bearerAuth: [] }],
    operationId: 'updateRoom',
    tags: ['Admin Rooms'],
    summary: 'Update or deactivate a room (Admin)',
    request: {
      params: roomIdParamsSchema,
      body: { content: { 'application/json': { schema: updateRoomBodySchema } } },
    },
    responses: {
      200: {
        description: 'Room updated',
        content: { 'application/json': { schema: roomItemResponse } },
      },
      404: {
        description: 'Room not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Conflict or room in use',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}
