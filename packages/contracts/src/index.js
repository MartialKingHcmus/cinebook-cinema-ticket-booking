import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';

extendZodWithOpenApi(z);

// Only agreed infrastructure envelopes live here. Feature DTOs require owner review.
export const healthResponseSchema = z.object({
  data: z.object({ status: z.literal('ok'), service: z.string() }),
  meta: z.object({ requestId: z.string() }),
});
export const readyResponseSchema = z.object({
  data: z.object({ status: z.literal('ready'), service: z.string() }),
  meta: z.object({ requestId: z.string() }),
});
export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string(),
  }),
});

const requestMetaSchema = z.object({ requestId: z.string() });

export const validationDetailSchema = z.strictObject({
  path: z.string(),
  issue: z.string(),
});

// Use for INVALID_REQUEST and VALIDATION_ERROR responses carrying field details.
export const validationErrorResponseSchema = errorResponseSchema.extend({
  error: errorResponseSchema.shape.error.extend({
    code: z.enum(['INVALID_REQUEST', 'VALIDATION_ERROR']),
    details: z.array(validationDetailSchema),
  }),
});

export function createSuccessResponseSchema(dataSchema) {
  return z.object({ data: dataSchema, meta: requestMetaSchema });
}

export const paginationMetaSchema = requestMetaSchema.extend({
  page: z.int().min(1),
  pageSize: z.int().min(1).max(100),
  totalItems: z.int().nonnegative(),
  totalPages: z.int().nonnegative(),
});

export function createPaginatedResponseSchema(itemSchema) {
  return z.object({ data: z.array(itemSchema), meta: paginationMetaSchema });
}

export * from './refund-review.js';
