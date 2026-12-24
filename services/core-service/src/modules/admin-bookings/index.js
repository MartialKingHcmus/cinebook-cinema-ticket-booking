import { createPostgresAdminBookingsRepository } from './repository.js';
import { createAdminBookingsRouter, createManagerBookingsRouter } from './router.js';
import { createAdminBookingsService } from './service.js';

export { DomainError, formatZodValidationDetails } from './errors.js';
export {
  adminCancelBodySchema,
  adminCancelPendingDtoSchema,
  adminCancelResultDtoSchema,
  adminCancelSucceededDtoSchema,
  bookingIdParamSchema,
  bookingOpsDetailDtoSchema,
  bookingOpsSummaryDtoSchema,
  managerBookingsQuerySchema,
  registerAdminBookingsOpenApi,
} from './schemas.js';
export { createPostgresAdminBookingsRepository } from './repository.js';
export { createAdminBookingsService } from './service.js';
export { createAdminBookingsRouter, createManagerBookingsRouter } from './router.js';

export function createAdminBookingsModule({
  database,
  refundService,
  authenticate,
  authorize,
} = {}) {
  if (!database) {
    throw new TypeError('createAdminBookingsModule requires a database');
  }
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new TypeError(
      'createAdminBookingsModule requires authenticate and authorize middlewares',
    );
  }
  if (!refundService || typeof refundService.requestCancellation !== 'function') {
    throw new TypeError(
      'createAdminBookingsModule requires refundService with requestCancellation',
    );
  }

  const repository = createPostgresAdminBookingsRepository(database);
  const service = createAdminBookingsService({
    repository,
    refundService,
  });

  return {
    repository,
    service,
    managerRouter: createManagerBookingsRouter({ service, authenticate, authorize }),
    adminRouter: createAdminBookingsRouter({ service, authenticate, authorize }),
  };
}
