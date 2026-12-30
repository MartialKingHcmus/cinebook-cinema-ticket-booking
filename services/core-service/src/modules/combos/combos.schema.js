import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import {
  PG_INT32_MAX,
  entityStatusSchema,
  itemMetaSchema,
  pageMetaSchema,
  sortOrderSchema,
  uuidSchema,
} from '../pricing/pricing.schema.js';

extendZodWithOpenApi(z);

const trimmedNonEmpty = (max = 200) =>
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

export const comboIdParamsSchema = z.object({
  comboId: uuidSchema,
});

export const comboItemInputSchema = z
  .object({
    itemName: trimmedNonEmpty(150),
    quantity: z
      .number()
      .int()
      .min(1, 'quantity must be greater than 0')
      .max(PG_INT32_MAX, `quantity must be less than or equal to ${PG_INT32_MAX}`),
  })
  .strict();

function assertUniqueComboItems(items, ctx) {
  const seen = new Set();
  for (let i = 0; i < items.length; i += 1) {
    const key = items[i].itemName.trim().toLowerCase();
    if (seen.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items', i, 'itemName'],
        message: `Duplicate combo item name: ${items[i].itemName}`,
      });
    }
    seen.add(key);
  }
}

export const listCombosQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  order: sortOrderSchema.default('asc'),
  sort: z.enum(['name', 'priceVnd', 'createdAt']).default('name'),
  status: entityStatusSchema.optional(),
  q: z
    .string()
    .transform((s) => s.trim())
    .optional(),
});

export const createComboBodySchema = z
  .object({
    name: trimmedNonEmpty(200),
    description: optionalNullableTrimmed(500),
    priceVnd: z
      .number()
      .int()
      .min(0, 'Number must be greater than or equal to 0')
      .max(PG_INT32_MAX, `Number must be less than or equal to ${PG_INT32_MAX}`),
    imageUrl: optionalNullableTrimmed(500),
    status: entityStatusSchema.optional().default('ACTIVE'),
    items: z.array(comboItemInputSchema).min(1, 'items must contain at least 1 item'),
  })
  .strict()
  .superRefine((data, ctx) => {
    assertUniqueComboItems(data.items, ctx);
  });

export const updateComboBodySchema = z
  .object({
    name: trimmedNonEmpty(200).optional(),
    description: optionalNullableTrimmed(500),
    priceVnd: z
      .number()
      .int()
      .min(0, 'Number must be greater than or equal to 0')
      .max(PG_INT32_MAX, `Number must be less than or equal to ${PG_INT32_MAX}`)
      .optional(),
    imageUrl: optionalNullableTrimmed(500),
    status: entityStatusSchema.optional(),
    items: z.array(comboItemInputSchema).min(1, 'items must contain at least 1 item').optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (Object.keys(data).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: 'At least one field must be provided',
      });
    }
    if (data.items) {
      assertUniqueComboItems(data.items, ctx);
    }
  });

export const comboItemDtoSchema = z.object({
  id: uuidSchema,
  itemName: z.string(),
  quantity: z.number().int().min(1),
});

export const comboDtoSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  description: z.string().nullable(),
  priceVnd: z.number().int().min(0),
  imageUrl: z.string().nullable(),
  status: entityStatusSchema,
  items: z.array(comboItemDtoSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export function registerPublicComboOpenApi(registry) {
  const comboListResponse = registry.register(
    'ComboListResponse',
    z.object({
      data: z.array(comboDtoSchema),
      meta: pageMetaSchema,
    }),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/combos',
    operationId: 'listCombos',
    tags: ['Combos'],
    security: [],
    summary: 'List concession combos (public ACTIVE only; admin all)',
    request: { query: listCombosQuerySchema },
    responses: {
      200: {
        description: 'Paginated list of combos with items',
        content: { 'application/json': { schema: comboListResponse } },
      },
      400: {
        description: 'Invalid query parameters',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      500: {
        description: 'Internal server error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}

export function registerAdminComboOpenApi(registry) {
  const comboItemResponse = registry.register(
    'ComboItemResponse',
    z.object({ data: comboDtoSchema, meta: itemMetaSchema }),
  );

  registry.registerPath({
    method: 'post',
    path: '/api/v1/admin/combos',
    security: [{ bearerAuth: [] }],
    operationId: 'createCombo',
    tags: ['Admin Combos'],
    summary: 'Create concession combo with items (Admin)',
    request: { body: { content: { 'application/json': { schema: createComboBodySchema } } } },
    responses: {
      201: {
        description: 'Combo created',
        content: { 'application/json': { schema: comboItemResponse } },
      },
      400: {
        description: 'Malformed JSON or invalid request',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Forbidden',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Combo name conflict',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      413: {
        description: 'Payload too large',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      500: {
        description: 'Internal server error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/combos/{comboId}',
    security: [{ bearerAuth: [] }],
    operationId: 'updateCombo',
    tags: ['Admin Combos'],
    summary: 'Update concession combo and items (Admin)',
    request: {
      params: comboIdParamsSchema,
      body: { content: { 'application/json': { schema: updateComboBodySchema } } },
    },
    responses: {
      200: {
        description: 'Combo updated',
        content: { 'application/json': { schema: comboItemResponse } },
      },
      400: {
        description: 'Invalid path parameter or malformed JSON',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Unauthenticated',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Forbidden',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Combo not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Combo name conflict',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      413: {
        description: 'Payload too large',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      500: {
        description: 'Internal server error',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}
