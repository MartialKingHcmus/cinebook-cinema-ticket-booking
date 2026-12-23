import { ZodError } from 'zod';
import { createTrustedInternalRequestIdMiddleware } from '@cinebook/contracts/request-context';

function reply(req, res, { status, data, code }) {
  const requestId = req.id;
  res.set('Cache-Control', 'no-store');
  if (data !== undefined) return res.status(status).json({ data, meta: { requestId } });
  const validation = code === 'INVALID_REQUEST' || code === 'VALIDATION_ERROR';
  const error = {
    requestId,
    code,
    message: validation ? 'Dữ liệu không hợp lệ.' : 'Không thể thực hiện yêu cầu.',
  };
  if (validation)
    error.details = [{ path: status === 400 ? 'request' : 'body', issue: 'Invalid input' }];
  return res.status(status).json({ error });
}

export function handle(authorize, operation) {
  return [
    async function authenticate(req, res, next) {
      const denied = await authorize(req);
      if (denied) return reply(req, res, { status: 401, code: denied });
      req.internalAuth = { authenticated: true };
      next();
    },
    createTrustedInternalRequestIdMiddleware({ requireHeader: true }),
    async function controller(req, res) {
      res.set('Cache-Control', 'no-store');
      try {
        return reply(req, res, await operation(req));
      } catch (error) {
        return reply(
          req,
          res,
          error instanceof ZodError
            ? { status: 422, code: 'VALIDATION_ERROR' }
            : { status: 503, code: 'SERVICE_UNAVAILABLE' },
        );
      }
    },
  ];
}
