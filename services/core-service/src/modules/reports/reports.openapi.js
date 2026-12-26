import {
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { filters } from './reports.service.js';
import { views } from './reports.views.js';

export function registerReportsDraft(registry) {
  const json = (schema) => ({ 'application/json': { schema } });
  const error = registry.register('ReportError', errorResponseSchema);
  const validationError = registry.register('ReportValidationError', validationErrorResponseSchema);
  const failure = (description) => ({ description, content: json(error) });
  for (const [name, view] of Object.entries(views)) {
    registry.registerPath({
      method: 'get',
      path: '/api/v1/reports/' + name,
      operationId: 'report_' + name.replaceAll('-', '_'),
      summary: 'Draft scoped report ' + name,
      security: [{ bearerAuth: [] }],
      request: { query: filters },
      responses: {
        200: {
          description: 'Scoped report',
          content: json(createSuccessResponseSchema(view.schema)),
        },
        400: { description: 'Invalid filters', content: json(validationError) },
        401: failure('Sign in required'),
        403: failure('Forbidden'),
        404: failure('Resource not found'),
        500: failure('Internal report error'),
        503: failure('Temporary dependency failure or timeout'),
      },
    });
  }
}
