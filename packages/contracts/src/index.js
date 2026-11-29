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
