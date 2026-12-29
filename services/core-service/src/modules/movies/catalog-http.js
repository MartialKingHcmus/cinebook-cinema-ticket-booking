import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';

extendZodWithOpenApi(z);

export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class CatalogHttpError extends Error {
  constructor({ status, code, message, details = [] }) {
    super(message);
    this.name = 'CatalogHttpError';
    this.isAppError = true;
    this.status = status;
    this.code = code;
    this.details = Array.isArray(details) ? details : [];
  }
}

export function isValidCalendarDate(value) {
  if (typeof value !== 'string' || !CALENDAR_DATE_REGEX.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  );
}

export const SAFE_LOCAL_POSTER_PATH_REGEX =
  /^\/images\/posters\/[a-z0-9][a-z0-9_-]*\.(?:svg|png|jpe?g|webp)$/i;

export function isValidHttpUrl(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 2048) return false;
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidPosterUrl(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 2048) return false;
  if (SAFE_LOCAL_POSTER_PATH_REGEX.test(value)) return true;
  return isValidHttpUrl(value);
}

export function escapeLikeLiteral(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

export function zodIssuesToDetails(zodError) {
  const details = [];
  for (const issue of zodError.issues) {
    if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
      for (const key of issue.keys) {
        const prefix = issue.path.length > 0 ? `${issue.path.join('.')}.` : '';
        details.push({
          path: `${prefix}${key}`,
          issue: 'Trường không được phép.',
        });
      }
      continue;
    }
    details.push({
      path: issue.path.length > 0 ? issue.path.join('.') : 'body',
      issue: issue.message,
    });
  }
  return details;
}

export function strictPositiveIntQuery(min, max, defaultValue, fieldLabel) {
  return z
    .union([z.string(), z.number()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined) return defaultValue;
      const str = typeof val === 'number' ? String(val) : val;
      if (!/^\d+$/.test(str)) {
        ctx.addIssue({
          code: 'custom',
          message: `Phải là số nguyên từ ${min} đến ${max}.`,
        });
        return z.NEVER;
      }
      const num = Number(str);
      if (!Number.isSafeInteger(num) || num < min || num > max) {
        ctx.addIssue({
          code: 'custom',
          message: fieldLabel ?? `Phải là số nguyên từ ${min} đến ${max}.`,
        });
        return z.NEVER;
      }
      return num;
    });
}

export function validateParams(schema, rawParams) {
  const result = schema.safeParse(rawParams ?? {});
  if (!result.success) {
    throw new CatalogHttpError({
      status: 400,
      code: 'INVALID_REQUEST',
      message: 'Yêu cầu không hợp lệ.',
      details: zodIssuesToDetails(result.error),
    });
  }
  return result.data;
}

export function validateQuery(schema, rawQuery) {
  const query = rawQuery ?? {};
  const duplicateDetails = [];
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      duplicateDetails.push({
        path: key,
        issue: 'Tham số truy vấn không được lặp lại.',
      });
    }
  }
  if (duplicateDetails.length > 0) {
    throw new CatalogHttpError({
      status: 400,
      code: 'INVALID_REQUEST',
      message: 'Yêu cầu không hợp lệ.',
      details: duplicateDetails,
    });
  }

  const result = schema.safeParse(query);
  if (!result.success) {
    throw new CatalogHttpError({
      status: 400,
      code: 'INVALID_REQUEST',
      message: 'Yêu cầu không hợp lệ.',
      details: zodIssuesToDetails(result.error),
    });
  }
  return result.data;
}

export function validateBody(schema, rawBody) {
  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new CatalogHttpError({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Dữ liệu nhập không hợp lệ.',
      details: [{ path: 'body', issue: 'Body phải là JSON object hợp lệ.' }],
    });
  }
  const result = schema.safeParse(rawBody);
  if (!result.success) {
    throw new CatalogHttpError({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Dữ liệu nhập không hợp lệ.',
      details: zodIssuesToDetails(result.error),
    });
  }
  return result.data;
}

export function sendSuccess(res, req, data, { status = 200, noStore = false } = {}) {
  if (noStore) res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({
    data,
    meta: { requestId: req.id },
  });
}

export function sendPage(
  res,
  req,
  { items, page, pageSize, totalItems },
  { noStore = false } = {},
) {
  if (noStore) res.setHeader('Cache-Control', 'no-store');
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize);
  return res.status(200).json({
    data: items,
    meta: {
      page,
      pageSize,
      totalItems,
      totalPages,
      requestId: req.id,
    },
  });
}

export function sendNoContent(res, { noStore = false } = {}) {
  if (noStore) res.setHeader('Cache-Control', 'no-store');
  return res.status(204).end();
}

export const tv3ErrorDetailSchema = z.object({
  path: z.string().min(1).max(200),
  issue: z.string().min(1).max(500),
});

export const tv3ErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.array(tv3ErrorDetailSchema),
    requestId: z.string(),
  }),
});

export const pageMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  totalItems: z.number().int().min(0),
  totalPages: z.number().int().min(0),
  requestId: z.string(),
});

export const simpleMetaSchema = z.object({
  requestId: z.string(),
});
