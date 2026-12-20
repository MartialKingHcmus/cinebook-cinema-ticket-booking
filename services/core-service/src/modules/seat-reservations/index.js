import { createPostgresSeatReservationStore } from './repository.js';
import { createSeatReservationsRouter } from './router.js';
import { createSeatReservationsService } from './service.js';

export { DomainError, formatZodValidationDetails } from './errors.js';
export { allocateCoupleSeatPrices, validateSeatSelection } from './couple-seats.js';
export { createTv2PricingProvider } from './pricing-adapter.js';
export { createPostgresSeatReservationStore } from './repository.js';
export { createSeatReservationsRouter } from './router.js';
export { createSeatReservationsService } from './service.js';
export { computeSeatMapEtag, deriveHoldToken, hashClientIp, verifyHoldToken } from './tokens.js';

export function createSeatReservationsModule({
  database,
  pricingProvider,
  optionalAuthenticate,
  holdSecret,
  ipHashPepper,
  holdKeyVersion = 1,
  guestMaxActiveHolds = 3,
}) {
  if (typeof optionalAuthenticate !== 'function') {
    throw new TypeError('createSeatReservationsModule requires an optionalAuthenticate middleware');
  }
  if (!pricingProvider || typeof pricingProvider.quoteShowtimeSeats !== 'function') {
    throw new TypeError(
      'createSeatReservationsModule requires a pricingProvider with quoteShowtimeSeats()',
    );
  }
  const store = createPostgresSeatReservationStore(database);
  const service = createSeatReservationsService({
    store,
    pricingProvider,
    holdSecret,
    ipHashPepper,
    holdKeyVersion,
    guestMaxActiveHolds,
  });
  const router = createSeatReservationsRouter({ service, optionalAuthenticate });
  return { store, service, router };
}
