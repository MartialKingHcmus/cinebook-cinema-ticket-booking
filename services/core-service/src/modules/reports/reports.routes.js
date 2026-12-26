import { z } from 'zod';
import {
  ReportResourceNotFound,
  ReportLimitExceeded,
  ReportDeadlineExceeded,
} from './reports.errors.js';
import { PaymentFactsUnavailable } from './payment-facts.client.js';
import { Router } from 'express';
import { parseQuery } from '@cinebook/contracts/http-validation';
import {
  AppError,
  sendErrorResponse,
  toSafeDiagnosticError,
} from '@cinebook/contracts/http-errors';
import { sendSuccess } from '@cinebook/contracts/http-responses';
import { buildReport, filters, principal, budget, reportScope } from './reports.service.js';
import { views } from './reports.views.js';

export const httpLimits = budget
  .extend({
    maxDays: z.int().min(1).max(31),
    maxBookings: z.int().min(1).max(5000),
    maxBatches: z.int().min(1).max(50),
    timeoutMs: z.int().min(500).max(5000),
  })
  .refine(
    (p) => p.maxBookings <= p.maxBatches * 100,
    'Batch capacity must cover the booking limit',
  );

export function createReportsRouter({
  authenticate,
  authorize,
  resolveManagerScope,
  repository,
  limits,
  createReader,
}) {
  if (
    typeof authenticate !== 'function' ||
    typeof authorize !== 'function' ||
    typeof resolveManagerScope !== 'function' ||
    typeof createReader !== 'function' ||
    typeof repository?.snapshot !== 'function'
  )
    throw new TypeError('Reports dependencies missing');
  const policy = httpLimits.parse(limits);
  const guards = [authenticate(), authorize('manager', 'admin')];
  const router = Router();
  for (const [path, view] of Object.entries(views)) {
    router.get('/' + path, ...guards, async (req, res) => {
      const parsed = principal.safeParse(req.user);
      if (!parsed.success) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in required');
      const user = parsed.data;
      const resolved = reportScope.safeParse(resolveManagerScope(user));
      if (
        !resolved.success ||
        !resolved.data.effectiveRoles.every((role) => user.roles.includes(role))
      )
        throw new AppError(403, 'FORBIDDEN', 'Reports access denied');
      const scope = resolved.data;
      const query = parseQuery(filters, req.query);
      if (!scope.isAdmin && query.clusterId && !scope.clusterIds.includes(query.clusterId))
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      const days = (Date.parse(query.to) - Date.parse(query.from)) / 86400000 + 1;
      if (days < 1 || days > policy.maxDays)
        throw new AppError(400, 'INVALID_REQUEST', 'Invalid report interval', [
          { path: 'query.to', issue: 'Invalid date range' },
        ]);
      let report;
      const readFacts = createReader({ requestId: req.id });
      try {
        report = await buildReport({ repository, limits: policy, readFacts }, scope, query);
      } catch (error) {
        if (error instanceof ReportResourceNotFound)
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
        if (error instanceof ReportLimitExceeded)
          throw new AppError(400, 'INVALID_REQUEST', 'Narrow the report filters', [
            { path: 'query', issue: 'Report booking limit exceeded' },
          ]);
        if (!(
          error instanceof PaymentFactsUnavailable ||
          error instanceof ReportDeadlineExceeded ||
          (error instanceof DOMException && error.name === 'TimeoutError') ||
          error?.code === '57014'
        ))
          throw error;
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
      const data = view.schema.parse(view.select(report));
      return sendSuccess(res, req, data, { noStore: true });
    });
  }
  return router;
}
