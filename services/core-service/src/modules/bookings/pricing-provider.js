import { DomainError } from './errors.js';

/**
 * Live database pricing provider integrating TV2 PR #25 pricingService & combos table.
 */
export function createDatabasePricingProvider({ database, pricingService }) {
  if (!database || !pricingService) {
    throw new TypeError('createDatabasePricingProvider requires database and pricingService');
  }

  return {
    async resolveCheckoutPricing({ showtime, seatIds, comboItems = [], atTime, trx }) {
      const db = trx ?? database;

      const seatRows = await db('seats as s')
        .join('seat_types as st', 'st.id', 's.seat_type_id')
        .select(
          's.id as seatId',
          's.seat_code as seatCode',
          's.seat_type_id as seatTypeId',
          'st.code as seatType',
          's.seat_group_id as seatGroupId',
          's.display_order as displayOrder',
          's.seat_number as seatNumber',
          's.room_id as roomId',
          's.status as seatStatus',
        )
        .whereIn('s.id', seatIds)
        .orderBy('s.id', 'asc');

      const seatById = new Map(seatRows.map((row) => [row.seatId, row]));
      const invalidSeatIds = seatIds.filter((seatId) => {
        const seat = seatById.get(seatId);
        return !seat || seat.roomId !== showtime.roomId || seat.seatStatus !== 'ACTIVE';
      });
      if (invalidSeatIds.length > 0) {
        throw new DomainError(
          409,
          'SEAT_CONFLICT',
          'One or more seats are unavailable for booking in this showtime',
          { conflictSeatIds: invalidSeatIds },
        );
      }

      const uniqueSeatTypes = [...new Set(seatRows.map((row) => row.seatType))];
      let quoteResult;
      try {
        quoteResult = await pricingService.quoteSeatPrices(
          {
            cinemaId: showtime.cinemaId,
            format: showtime.format,
            seatTypeCodes: uniqueSeatTypes,
          },
          { trx: db, atTime },
        );
      } catch (error) {
        if (error?.status) {
          throw new DomainError(
            error.status,
            error.code ?? 'PRICING_RULE_NOT_FOUND',
            error.message,
            error.details,
          );
        }
        throw error;
      }

      const seatQuotes = seatIds.map((seatId) => {
        const seat = seatById.get(seatId);
        const quote = quoteResult.pricesBySeatType?.[seat.seatType];
        if (!quote) {
          throw new DomainError(
            422,
            'PRICING_RULE_NOT_FOUND',
            `No active pricing rule found for seat type ${seat.seatType}`,
          );
        }
        return {
          seatId: seat.seatId,
          seatCode: seat.seatCode,
          seatType: seat.seatType,
          seatGroupId: seat.seatGroupId ?? null,
          displayOrder: Number(seat.displayOrder ?? 0),
          seatNumber: Number(seat.seatNumber ?? 0),
          ruleId: quote.ruleId,
          priceVnd: quote.priceVnd,
          groupPriceVnd: quote.groupPriceVnd ?? null,
        };
      });

      const comboIds = comboItems.map((item) => item.comboId);
      let comboQuotes = [];
      if (comboIds.length > 0) {
        const comboRows = await db('combos')
          .select('id', 'name', 'price_vnd as priceVnd', 'status')
          .whereIn('id', comboIds);
        const comboById = new Map(comboRows.map((row) => [row.id, row]));

        comboQuotes = comboItems.map((item) => {
          const combo = comboById.get(item.comboId);
          if (!combo || combo.status !== 'ACTIVE') {
            throw new DomainError(
              422,
              'COMBO_UNAVAILABLE',
              'One or more selected combos do not exist or are inactive',
              { comboId: item.comboId },
            );
          }
          return {
            comboId: combo.id,
            name: combo.name,
            quantity: item.quantity,
            unitPriceVnd: Number(combo.priceVnd),
          };
        });
      }

      return { seatQuotes, comboQuotes };
    },
  };
}
