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
