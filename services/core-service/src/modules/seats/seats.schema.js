import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { errorResponseSchema } from '@cinebook/contracts';
import { entityStatusSchema, itemMetaSchema, uuidSchema } from '../cinemas/cinemas.schema.js';
import { roomIdParamsSchema } from '../rooms/rooms.schema.js';

extendZodWithOpenApi(z);

export const seatTypeCodeSchema = z.enum(['NORMAL', 'VIP', 'COUPLE']);

const trimmedLabel = (max = 20) =>
  z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, 'Must not be empty').max(max));

export const seatInputSchema = z
  .object({
    id: uuidSchema.optional(),
    seatCode: trimmedLabel(32),
    rowLabel: trimmedLabel(16),
    seatNumber: z.number().int().min(1),
    displayOrder: z.number().int().min(0),
    positionX: z.number().int().min(0),
    positionY: z.number().int().min(0),
    seatTypeCode: seatTypeCodeSchema,
    seatGroupId: uuidSchema.nullable().optional().default(null),
    status: entityStatusSchema.optional().default('ACTIVE'),
  })
  .strict();

export const replaceRoomSeatsBodySchema = z
  .object({
    totalRows: z.number().int().min(0).max(50),
    totalCols: z.number().int().min(0).max(50),
    seats: z.array(seatInputSchema).max(2500),
  })
  .strict();

export const seatDtoSchema = z.object({
  id: uuidSchema,
  seatCode: z.string(),
  rowLabel: z.string(),
  seatNumber: z.number().int().min(1),
  displayOrder: z.number().int().min(0),
  positionX: z.number().int().min(0),
  positionY: z.number().int().min(0),
  seatTypeCode: seatTypeCodeSchema,
  seatGroupId: uuidSchema.nullable(),
  status: entityStatusSchema,
});

export const roomSeatLayoutDtoSchema = z.object({
  roomId: uuidSchema,
  layoutVersion: z.number().int().min(1),
  totalRows: z.number().int().min(0).max(50),
  totalCols: z.number().int().min(0).max(50),
  seats: z.array(seatDtoSchema),
});

export function registerPublicSeatOpenApi(registry) {
  const layoutResponse = registry.register(
    'RoomSeatLayoutResponse',
    z.object({
      data: roomSeatLayoutDtoSchema,
      meta: itemMetaSchema,
    }),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/rooms/{roomId}/seats',
    operationId: 'getRoomSeats',
    tags: ['Seats'],
    security: [],
    summary: 'Get physical seat layout of a room',
    request: {
      params: roomIdParamsSchema,
    },
    responses: {
      200: {
        description: 'Physical seat layout',
        content: { 'application/json': { schema: layoutResponse } },
      },
      400: {
        description: 'Invalid roomId parameter',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Room not found or out of scope',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}

export function registerAdminSeatOpenApi(registry) {
  const layoutResponse = z.object({
    data: roomSeatLayoutDtoSchema,
    meta: itemMetaSchema,
  });

  registry.registerPath({
    method: 'put',
    path: '/api/v1/admin/rooms/{roomId}/seats',
    security: [{ bearerAuth: [] }],
    operationId: 'replaceRoomSeats',
    tags: ['Admin Seats'],
    summary: 'Atomically replace physical seat layout of a room (Admin)',
    request: {
      params: roomIdParamsSchema,
      body: { content: { 'application/json': { schema: replaceRoomSeatsBodySchema } } },
    },
    responses: {
      200: {
        description: 'Seat layout replaced',
        content: { 'application/json': { schema: layoutResponse } },
      },
      404: {
        description: 'Room not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Seat code/position conflict or seat in use',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation or invalid couple group',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}
