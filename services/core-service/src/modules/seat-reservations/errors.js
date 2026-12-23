export class DomainError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'DomainError';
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
