export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.isAppError = true;
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function formatZodValidationDetails(zodError) {
  return zodError.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : 'root',
    issue: issue.message,
  }));
}

export function resolveRequestId(req) {
  return typeof req?.id === 'string' && req.id.length > 0 ? req.id : 'req_unknown';
}

export function sendErrorResponse(res, req, status, code, message, details = undefined) {
  res.setHeader('Cache-Control', 'no-store');
  const errorPayload = {
    code,
    message,
    requestId: resolveRequestId(req),
  };
  if (details !== undefined) {
    errorPayload.details = details;
  }
  return res.status(status).json({ error: errorPayload });
}

export function sendSuccessResponse(res, req, data, { status = 200, noStore = true } = {}) {
  if (noStore) {
    res.setHeader('Cache-Control', 'no-store');
  }
  return res.status(status).json({
    data,
    meta: { requestId: resolveRequestId(req) },
  });
}

export function sendPaginatedResponse(
  res,
  req,
  { items, page, pageSize, totalItems },
  { noStore = true } = {},
) {
  if (noStore) {
    res.setHeader('Cache-Control', 'no-store');
  }
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize);
  return res.status(200).json({
    data: items,
    meta: {
      page,
      pageSize,
      totalItems,
      totalPages,
      requestId: resolveRequestId(req),
    },
  });
}
