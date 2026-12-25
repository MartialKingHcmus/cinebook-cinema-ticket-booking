import { Router } from 'express';
import { parseQuery } from '@cinebook/contracts/http-validation';
import {
  AppError,
  sendErrorResponse,
  toSafeDiagnosticError,
} from '@cinebook/contracts/http-errors';
import { sendSuccess } from '@cinebook/contracts/http-responses';
import { buildReport, filters, principal, budget } from './reports.service.js';
import { views } from './reports.views.js';

export function createReportsRouter({ authenticate, repository, limits, createReader }) {
  if (
    typeof authenticate !== 'function' ||
    typeof createReader !== 'function' ||
    typeof repository?.snapshot !== 'function'
  )
    throw new TypeError('Reports dependencies missing');
  const policy = budget.parse(limits);
  const router = Router();
  for (const [path, view] of Object.entries(views)) {
    router.get('/' + path, authenticate, async (req, res) => {
      const parsed = principal.safeParse(req.user);
      if (!parsed.success) throw new AppError(401, 'UNAUTHORIZED', 'Sign in required');
      const user = parsed.data;
      const admin = user.roles.includes('admin');
      if (!admin && !user.roles.includes('manager'))
        throw new AppError(403, 'FORBIDDEN', 'Reports access denied');
      const query = parseQuery(filters, req.query);
      if (!admin && query.clusterId && !user.clusterIds.includes(query.clusterId))
        throw new AppError(404, 'NOT_FOUND', 'Cluster not found');
      const days = (Date.parse(query.to) - Date.parse(query.from)) / 86400000 + 1;
      if (days < 1 || days > policy.maxDays)
        throw new AppError(400, 'INVALID_REQUEST', 'Invalid report interval', [
          { path: 'query.to', issue: 'Invalid date range' },
        ]);
      let data;
      try {
        const readFacts = createReader({ requestId: req.id });
        const report = await buildReport({ repository, limits: policy, readFacts }, user, query);
        data = view.schema.parse(view.select(report));
      } catch (error) {
        req.log?.warn?.(
          {
            err: toSafeDiagnosticError(error),
            httpStatus: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
          },
          'reports request failed',
        );
        return sendErrorResponse(
          res,
          req,
          503,
          'SERVICE_UNAVAILABLE',
          'Report temporarily unavailable',
        );
      }
      return sendSuccess(res, req, data, { noStore: true });
    });
  }
  return router;
}
