import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';

// Generic infrastructure/auth errors keep the shared optional details contract.
// Validation errors reuse TV1's M06.1 shared wire schema from @cinebook/contracts.
export {
  errorResponseSchema,
  validationErrorResponseSchema as catalogValidationErrorResponseSchema,
};
