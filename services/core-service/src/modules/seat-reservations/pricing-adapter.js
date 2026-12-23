import { DomainError } from './errors.js';

function assertNonNegativeInteger(value, label) {
  if (!Number.isInteger(value) || value < 0) {
    throw new DomainError(503, 'PRICING_UNAVAILABLE', `Invalid pricing value for ${label}`);
  }
}

/**
 * Fail-closed adapter bridging TV2 pricing quoteService (`quoteSeatPrices`)
 * into TV4 `pricingProvider.quoteShowtimeSeats(showtime, seats)`.
 */
export function createTv2PricingProvider({ pricingService } = {}) {
  return {
    async quoteShowtimeSeats(showtime, seats) {
      if (!pricingService || typeof pricingService.quoteSeatPrices !== 'function') {
        throw new DomainError(503, 'PRICING_UNAVAILABLE', 'TV2 pricing service is unavailable');
      }
      if (!Array.isArray(seats)) {
        throw new DomainError(503, 'PRICING_UNAVAILABLE', 'Seat list is invalid for pricing');
      }
      if (seats.length === 0) {
        return [];
      }

      const seatTypeCodes = [...new Set(seats.map((seat) => seat.seatType))];
      let quoteResult;
      try {
        quoteResult = await pricingService.quoteSeatPrices({
          cinemaId: showtime.cinemaId,
          format: showtime.format,
          seatTypeCodes,
        });
      } catch (error) {
        if (error instanceof DomainError) throw error;
        if (error?.isAppError) {
          throw new DomainError(error.status, error.code, error.message, error.details);
        }
        throw new DomainError(503, 'PRICING_UNAVAILABLE', 'Failed to fetch seat prices from TV2');
      }

      const pricesBySeatType = quoteResult?.pricesBySeatType;
      if (!pricesBySeatType || typeof pricesBySeatType !== 'object') {
        throw new DomainError(503, 'PRICING_UNAVAILABLE', 'Incomplete pricing quote response');
      }

      return seatTypeCodes.map((seatTypeCode) => {
        const entry = pricesBySeatType[seatTypeCode];
        if (!entry || typeof entry !== 'object') {
          throw new DomainError(
            503,
            'PRICING_UNAVAILABLE',
            `Missing pricing quote entry for ${seatTypeCode}`,
            { seatType: seatTypeCode },
          );
        }
        if (typeof entry.ruleId !== 'string' || entry.ruleId.length === 0) {
          throw new DomainError(
            503,
            'PRICING_UNAVAILABLE',
            `Missing pricing ruleId for ${seatTypeCode}`,
            { seatType: seatTypeCode },
          );
        }
        assertNonNegativeInteger(entry.priceVnd, `${seatTypeCode}.priceVnd`);

        if (seatTypeCode === 'COUPLE') {
          assertNonNegativeInteger(entry.groupPriceVnd, 'COUPLE.groupPriceVnd');
          return {
            seatType: seatTypeCode,
            ruleId: entry.ruleId,
            priceVnd: entry.priceVnd,
            groupPriceVnd: entry.groupPriceVnd,
          };
        }

        return {
          seatType: seatTypeCode,
          ruleId: entry.ruleId,
          priceVnd: entry.priceVnd,
          groupPriceVnd: null,
        };
      });
    },
  };
}
