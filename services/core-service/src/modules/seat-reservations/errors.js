export class DomainError extends Error {
  constructor(status, code, message, details = {}) {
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

export function sendErrorResponse(res, req, status, code, message, details = {}) {
  return res.status(status).json({
    error: {
      code,
      message,
      details,
      requestId: req.id ?? null,
    },
  });
}
