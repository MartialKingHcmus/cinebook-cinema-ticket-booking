import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';

extendZodWithOpenApi(z);

export const PG_INT32_MIN = -2_147_483_648;
export const PG_INT32_MAX = 2_147_483_647;

export const uuidSchema = z.string().uuid();
export const entityStatusSchema = z.enum(['ACTIVE', 'INACTIVE']);
export const scopeTypeSchema = z.enum(['GLOBAL', 'CLUSTER', 'CINEMA']);
export const seatTypeCodeSchema = z.enum(['NORMAL', 'VIP', 'COUPLE']);
export const formatSchema = z.enum(['2D', '3D', 'IMAX']);
export const sortOrderSchema = z.enum(['asc', 'desc']);

const trimmedName = (max = 200) =>
  z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, 'Must not be empty').max(max));

const isoDateTimeNullable = z.string().datetime({ offset: true }).nullable().optional();

export const ruleIdParamsSchema = z.object({
  ruleId: uuidSchema,
});

export const listPricingRulesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  order: sortOrderSchema.default('desc'),
  sort: z.enum(['priority', 'priceVnd', 'createdAt']).default('priority'),
  status: entityStatusSchema.optional(),
  scopeType: scopeTypeSchema.optional(),
  scopeId: uuidSchema.optional(),
  seatTypeCode: seatTypeCodeSchema.optional(),
  format: formatSchema.optional(),
  q: z
    .string()
    .transform((s) => s.trim())
    .optional(),
});

export const createPricingRuleBodySchema = z
  .object({
    name: trimmedName(200),
    scopeType: scopeTypeSchema,
    scopeId: uuidSchema.nullable().optional().default(null),
    seatTypeCode: seatTypeCodeSchema,
    format: formatSchema.nullable().optional().default(null),
    priceVnd: z
      .number()
      .int()
      .min(0, 'Number must be greater than or equal to 0')
      .max(PG_INT32_MAX, `Number must be less than or equal to ${PG_INT32_MAX}`),
    validFrom: isoDateTimeNullable.default(null),
    validTo: isoDateTimeNullable.default(null),
    priority: z.number().int().min(PG_INT32_MIN).max(PG_INT32_MAX).optional().default(0),
    status: entityStatusSchema.optional().default('ACTIVE'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.scopeType === 'GLOBAL' && data.scopeId !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopeId'],
        message: 'scopeId must be null when scopeType is GLOBAL',
      });
    }
    if (data.scopeType !== 'GLOBAL' && data.scopeId === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopeId'],
        message: 'scopeId is required when scopeType is CLUSTER or CINEMA',
      });
    }
    if (data.validFrom && data.validTo) {
      if (new Date(data.validTo).getTime() <= new Date(data.validFrom).getTime()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['validTo'],
          message: 'validTo must be strictly greater than validFrom',
        });
      }
    }
  });

export const updatePricingRuleBodySchema = z
  .object({
    name: trimmedName(200).optional(),
    priceVnd: z
      .number()
      .int()
      .min(0, 'Number must be greater than or equal to 0')
      .max(PG_INT32_MAX, `Number must be less than or equal to ${PG_INT32_MAX}`)
      .optional(),
    validFrom: isoDateTimeNullable,
    validTo: isoDateTimeNullable,
    priority: z.number().int().min(PG_INT32_MIN).max(PG_INT32_MAX).optional(),
    status: entityStatusSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const quoteSeatPricesBodySchema = z
  .object({
    cinemaId: uuidSchema,
    format: formatSchema,
    seatTypeCodes: z
      .array(seatTypeCodeSchema)
      .min(1, 'seatTypeCodes must contain at least 1 seat type')
      .refine((arr) => new Set(arr).size === arr.length, {
        message: 'seatTypeCodes must not contain duplicates',
      })
      .optional(),
  })
  .strict();

export const pricingRuleDtoSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  scopeType: scopeTypeSchema,
  scopeId: uuidSchema.nullable(),
  seatTypeCode: seatTypeCodeSchema,
  format: formatSchema.nullable(),
  priceVnd: z.number().int().min(0),
  validFrom: z.string().nullable(),
  validTo: z.string().nullable(),
  priority: z.number().int(),
  status: entityStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const seatPriceQuoteEntrySchema = z.object({
  ruleId: uuidSchema,
  priceVnd: z.number().int().min(0),
  groupPriceVnd: z.number().int().min(0).nullable(),
});

export const pricesBySeatTypeSchema = z
  .object({
    NORMAL: seatPriceQuoteEntrySchema.optional(),
    VIP: seatPriceQuoteEntrySchema.optional(),
    COUPLE: seatPriceQuoteEntrySchema.optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'pricesBySeatType must contain at least one seat type entry',
  })
  .openapi({
    description:
      'Map of requested seatTypeCodes to their winning server pricing rule entry. Only requested seat types are included.',
  });

export const quoteSeatPricesDataSchema = z.object({
  cinemaId: uuidSchema,
  format: formatSchema,
  atTime: z.string(),
  pricesBySeatType: pricesBySeatTypeSchema,
});

export const itemMetaSchema = z.object({
  requestId: z.string(),
});

export const pageMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  totalItems: z.number().int().min(0),
  totalPages: z.number().int().min(0),
  requestId: z.string(),
});

export function registerPublicPricingOpenApi(registry) {
  const quoteResponse = registry.register(
    'PricingQuoteResponse',
    z.object({
      data: quoteSeatPricesDataSchema,
      meta: itemMetaSchema,
    }),
  );

  registry.registerPath({
    method: 'post',
    path: '/api/v1/pricing/quote',
    operationId: 'quoteSeatPrices',
    tags: ['Pricing'],
    security: [],
    summary: 'Resolve authoritative server seat prices by cinema, format and seat types',
    request: {
      body: { content: { 'application/json': { schema: quoteSeatPricesBodySchema } } },
    },
    responses: {
      200: {
        description: 'Resolved seat prices with winning ruleId',
        content: { 'application/json': { schema: quoteResponse } },
      },
      400: {
        description: 'Malformed JSON or invalid request',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      413: {
        description: 'Payload too large',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error, invalid reference, or pricing rule not found',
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

export function registerAdminPricingOpenApi(registry) {
  const ruleItemResponse = registry.register(
    'PricingRuleItemResponse',
    z.object({ data: pricingRuleDtoSchema, meta: itemMetaSchema }),
  );
  const ruleListResponse = registry.register(
    'PricingRuleListResponse',
    z.object({ data: z.array(pricingRuleDtoSchema), meta: pageMetaSchema }),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/pricing-rules',
    security: [{ bearerAuth: [] }],
    operationId: 'listPricingRules',
    tags: ['Admin Pricing Rules'],
    summary: 'List pricing rules (Admin)',
    request: { query: listPricingRulesQuerySchema },
    responses: {
      200: {
        description: 'Paginated list of pricing rules',
        content: { 'application/json': { schema: ruleListResponse } },
      },
      400: {
        description: 'Invalid query',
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
    method: 'post',
    path: '/api/v1/admin/pricing-rules',
    security: [{ bearerAuth: [] }],
    operationId: 'createPricingRule',
    tags: ['Admin Pricing Rules'],
    summary: 'Create pricing rule (Admin)',
    request: { body: { content: { 'application/json': { schema: createPricingRuleBodySchema } } } },
    responses: {
      201: {
        description: 'Pricing rule created',
        content: { 'application/json': { schema: ruleItemResponse } },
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
      413: {
        description: 'Payload too large',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation or reference error',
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
    path: '/api/v1/admin/pricing-rules/{ruleId}',
    security: [{ bearerAuth: [] }],
    operationId: 'updatePricingRule',
    tags: ['Admin Pricing Rules'],
    summary: 'Update pricing rule mutable fields (Admin)',
    request: {
      params: ruleIdParamsSchema,
      body: { content: { 'application/json': { schema: updatePricingRuleBodySchema } } },
    },
    responses: {
      200: {
        description: 'Pricing rule updated',
        content: { 'application/json': { schema: ruleItemResponse } },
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
        description: 'Pricing rule not found',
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
