import { createPostgresSeatReservationStore } from './repository.js';
import { createSeatReservationsRouter } from './router.js';
import { createSeatReservationsService } from './service.js';

export { DomainError, formatZodValidationDetails } from './errors.js';
export { allocateCoupleSeatPrices, validateSeatSelection } from './couple-seats.js';
export { findOrphanSeats, validateNoOrphanSeats } from './orphan-seats.js';
export { registerSeatReservationsOpenApi } from './schemas.js';
export {
  SEAT_AVAILABILITY_EVENT_REASONS,
  createSeatAvailabilityBus,
} from './availability-events.js';
export { createSeatAvailabilityWsServer } from './availability-ws.js';
export { createTv2PricingProvider } from './pricing-adapter.js';
export { createPostgresSeatReservationStore } from './repository.js';
export { createSeatReservationsRouter } from './router.js';
export { createSeatReservationsService } from './service.js';
export {
  GUEST_SESSION_COOKIE_NAME,
  GUEST_SESSION_TTL_MS,
  computeSeatMapEtag,
  deriveHoldToken,
  hashClientIp,
  hashGuestSessionId,
  issueGuestSessionCookie,
  verifyGuestSessionCookie,
  verifyHoldToken,
} from './tokens.js';

export function createSeatReservationsModule({
  database,
  pricingProvider,
  optionalAuthenticate,
  holdSecret,
  guestSessionSecret = null,
  ipHashPepper,
  holdKeyVersion = 1,
  guestMaxActiveHolds = 3,
  guestSessionTtlMs = undefined,
  cookieSecure = process.env.NODE_ENV === 'production',
  availabilityBus = null,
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
    guestSessionSecret,
    ipHashPepper,
    holdKeyVersion,
    guestMaxActiveHolds,
    guestSessionTtlMs,
    availabilityBus,
  });
  const router = createSeatReservationsRouter({
    service,
    optionalAuthenticate,
    cookieSecure,
  });
  return { store, service, router, availabilityBus };
}
