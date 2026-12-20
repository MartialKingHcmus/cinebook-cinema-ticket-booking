import { z } from 'zod';
import { errorResponseSchema } from '@cinebook/contracts';
import { tv3ErrorDetailSchema } from './catalog-http.js';

// Domain validation schema until TV1's M06 validation export reaches develop.
// Generic infrastructure/auth errors keep the shared optional details contract.
export { errorResponseSchema };
export const catalogValidationErrorResponseSchema = errorResponseSchema.extend({
  error: errorResponseSchema.shape.error.extend({
    code: z.enum(['INVALID_REQUEST', 'VALIDATION_ERROR']),
    details: z.array(tv3ErrorDetailSchema.strict()),
  }),
});
