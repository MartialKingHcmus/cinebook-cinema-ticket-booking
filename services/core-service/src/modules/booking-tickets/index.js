import { resolveQrSecret } from './crypto.js';
import { createPostgresBookingTicketsRepository } from './repository.js';
import {
  createCustomerBookingTicketsRouter,
  createPublicBookingTicketsRouter,
  createStaffBookingTicketsRouter,
} from './router.js';
import { createBookingTicketsService } from './service.js';

export { AppError, formatZodValidationDetails } from './errors.js';
export {
  deriveEmailQrSignature,
  deriveQrToken,
  EMAIL_QR_SIGNATURE_REGEX,
  escapeLikeLiteral,
  hashQrToken,
  isValidQrTokenFormat,
  maskEmail,
  maskName,
  maskPhone,
  resolveQrSecret,
  verifyEmailQrSignature,
} from './crypto.js';
export { createPostgresBookingTicketsRepository } from './repository.js';
export {
  createCustomerBookingTicketsRouter,
  createPublicBookingTicketsRouter,
  createStaffBookingTicketsRouter,
} from './router.js';
export {
  registerCustomerBookingTicketsOpenApi,
  registerPublicBookingTicketsOpenApi,
  registerStaffBookingTicketsOpenApi,
} from './schemas.js';
export { createBookingTicketsService } from './service.js';

export function createBookingTicketsModule({
  database,
  qrSecrets,
  authenticate,
  authorize,
  rateLimitMiddleware,
  checkInLeadMinutes = 60,
}) {
  if (!database) {
    throw new TypeError('createBookingTicketsModule requires a database instance');
  }
  resolveQrSecret(qrSecrets, 1);

  const repository = createPostgresBookingTicketsRepository(database);
  const service = createBookingTicketsService({
    repository,
    qrSecrets,
    checkInLeadMinutes,
  });

  return {
    repository,
    service,
    publicRouter: createPublicBookingTicketsRouter({ service, rateLimitMiddleware }),
    customerRouter: createCustomerBookingTicketsRouter({ service, authenticate, authorize }),
    staffRouter: createStaffBookingTicketsRouter({ service, authenticate, authorize }),
  };
}
