export class DomainError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'DomainError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isAppError = true;
  }
}

export function resolveRequestId(req) {
  return typeof req?.id === 'string' && req.id.length > 0 ? req.id : 'req_unknown';
}

export function formatZodValidationDetails(zodError) {
  return zodError.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : 'root',
    issue: issue.message,
  }));
}

export function sendErrorResponse(res, req, status, code, message, details) {
  res.set('Cache-Control', 'no-store');
  const errorBody = {
    code,
    message,
    requestId: resolveRequestId(req),
  };

  if (Array.isArray(details) ? details.length > 0 : details && Object.keys(details).length > 0) {
    errorBody.details = details;
  }

  return res.status(status).json({ error: errorBody });
}

export function sendSuccessResponse(res, req, data, { status = 200, noStore = true } = {}) {
  if (noStore) {
    res.set('Cache-Control', 'no-store');
  }
  return res.status(status).json({
    data,
    meta: {
      requestId: resolveRequestId(req),
    },
  });
}

export function sendPaginatedResponse(
  res,
  req,
  { items, page, pageSize, totalItems },
  { noStore = true } = {},
) {
  if (noStore) {
    res.set('Cache-Control', 'no-store');
  }
  return res.status(200).json({
    data: items,
    meta: {
      page,
      pageSize,
      totalItems,
      totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize),
      requestId: resolveRequestId(req),
    },
  });
}
