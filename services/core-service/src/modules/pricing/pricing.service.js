import { randomUUID } from 'node:crypto';
import { AppError } from './pricing-http.js';

const DEFAULT_SEAT_TYPES = ['NORMAL', 'VIP', 'COUPLE'];

const SCOPE_WEIGHT = {
  CINEMA: 3,
  CLUSTER: 2,
  GLOBAL: 1,
};

export function allocateCoupleSeatPrices(groupPriceVnd) {
  const base = Math.floor(groupPriceVnd / 2);
  const remainder = groupPriceVnd % 2;
  return [base + remainder, base];
}

export function isRuleValidAt(rule, atTimeMs) {
  if (rule.status !== 'ACTIVE') return false;
  if (rule.validFrom && new Date(rule.validFrom).getTime() > atTimeMs) return false;
  if (rule.validTo && atTimeMs >= new Date(rule.validTo).getTime()) return false;
  return true;
}

export function selectBestPricingRule(rules, { format, atTime }) {
  const atTimeMs = new Date(atTime).getTime();
  const candidates = rules.filter((r) => isRuleValidAt(r, atTimeMs));
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const scopeDiff = (SCOPE_WEIGHT[b.scopeType] ?? 0) - (SCOPE_WEIGHT[a.scopeType] ?? 0);
    if (scopeDiff !== 0) return scopeDiff;

    const formatWeightA = a.format === format ? 2 : 1;
    const formatWeightB = b.format === format ? 2 : 1;
    if (formatWeightB !== formatWeightA) return formatWeightB - formatWeightA;

    if (b.priority !== a.priority) return b.priority - a.priority;

    const createdDiff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    if (createdDiff !== 0) return createdDiff;

    return a.id.localeCompare(b.id);
  });

  return candidates[0];
}

export function quoteSeatPricesFromCandidateRules({
  cinemaId,
  format,
  seatTypeCodes,
  candidateRules,
  atTime,
}) {
  const requestedSeatTypes = seatTypeCodes ?? DEFAULT_SEAT_TYPES;
  const pricesBySeatType = {};
  for (const seatTypeCode of requestedSeatTypes) {
    const matching = candidateRules.filter((rule) => rule.seatTypeCode === seatTypeCode);
    const winner = selectBestPricingRule(matching, { format, atTime });
    if (!winner) {
      throw new AppError(
        422,
        'PRICING_RULE_NOT_FOUND',
        `No active valid pricing rule found for seat type ${seatTypeCode}`,
        [{ path: 'seatTypeCodes', issue: `Missing pricing rule for ${seatTypeCode}` }],
      );
    }

    if (seatTypeCode === 'COUPLE') {
      pricesBySeatType[seatTypeCode] = {
        ruleId: winner.id,
        priceVnd: Math.floor(winner.priceVnd / 2),
        groupPriceVnd: winner.priceVnd,
      };
    } else {
      pricesBySeatType[seatTypeCode] = {
        ruleId: winner.id,
        priceVnd: winner.priceVnd,
        groupPriceVnd: null,
      };
    }
  }

  return {
    cinemaId,
    format,
    atTime,
    pricesBySeatType,
  };
}

export function createPricingService({ repository, now } = {}) {
  const hasCustomNow = now !== undefined;
  const resolveNow = hasCustomNow ? now : () => new Date();
  return {
    supportsSnapshotQuote: !hasCustomNow && Boolean(repository?.isPostgresPricingRepository),
    async listPricingRules(query) {
      const result = await repository.listPricingRules(query);
      return { ...result, page: query.page, pageSize: query.pageSize };
    },

    async createPricingRule(body) {
      const seatTypeId = await repository.findSeatTypeIdByCode(body.seatTypeCode);
      if (!seatTypeId) {
        throw new AppError(422, 'REFERENCE_INVALID', 'Referenced seat type does not exist', [
          { path: 'seatTypeCode', issue: `Unknown seatTypeCode ${body.seatTypeCode}` },
        ]);
      }

      if (body.scopeType === 'CLUSTER') {
        const exists = await repository.clusterExists(body.scopeId);
        if (!exists) {
          throw new AppError(422, 'REFERENCE_INVALID', 'Referenced cluster does not exist', [
            { path: 'scopeId', issue: 'Cluster does not exist' },
          ]);
        }
      } else if (body.scopeType === 'CINEMA') {
        const cinema = await repository.findCinemaScope(body.scopeId);
        if (!cinema) {
          throw new AppError(422, 'REFERENCE_INVALID', 'Referenced cinema does not exist', [
            { path: 'scopeId', issue: 'Cinema does not exist' },
          ]);
        }
      }

      const record = {
        id: randomUUID(),
        name: body.name,
        scope_type: body.scopeType,
        scope_id: body.scopeType === 'GLOBAL' ? null : body.scopeId,
        seat_type_id: seatTypeId,
        format: body.format ?? null,
        price_vnd: body.priceVnd,
        valid_from: body.validFrom ?? null,
        valid_to: body.validTo ?? null,
        priority: body.priority ?? 0,
        status: body.status ?? 'ACTIVE',
      };

      return repository.insertPricingRule(record, body.seatTypeCode);
    },

    async updatePricingRule(ruleId, body) {
      const runUpdate = async (trx) => {
        const existing = trx
          ? await repository.findPricingRuleByIdForUpdate(ruleId, trx)
          : await repository.findPricingRuleById(ruleId);
        if (!existing) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pricing rule not found');
        }

        const finalValidFrom = body.validFrom !== undefined ? body.validFrom : existing.validFrom;
        const finalValidTo = body.validTo !== undefined ? body.validTo : existing.validTo;
        if (finalValidFrom && finalValidTo) {
          if (new Date(finalValidTo).getTime() <= new Date(finalValidFrom).getTime()) {
            throw new AppError(422, 'VALIDATION_ERROR', 'validTo must be greater than validFrom', [
              { path: 'validTo', issue: 'validTo must be strictly greater than validFrom' },
            ]);
          }
        }

        const patch = {};
        if (body.name !== undefined) patch.name = body.name;
        if (body.priceVnd !== undefined) patch.price_vnd = body.priceVnd;
        if (body.validFrom !== undefined) patch.valid_from = body.validFrom;
        if (body.validTo !== undefined) patch.valid_to = body.validTo;
        if (body.priority !== undefined) patch.priority = body.priority;
        if (body.status !== undefined) patch.status = body.status;

        return repository.updatePricingRule(ruleId, patch, existing.seatTypeCode, trx);
      };

      if (typeof repository.transaction === 'function') {
        return repository.transaction(runUpdate);
      }
      return runUpdate();
    },

    async quoteSeatPrices(body, { trx: externalTrx, atTime: externalAtTime } = {}) {
      const runQuote = async (trx) => {
        const cinema = await repository.findCinemaScope(body.cinemaId, trx);
        if (!cinema) {
          throw new AppError(422, 'REFERENCE_INVALID', 'Referenced cinema does not exist', [
            { path: 'cinemaId', issue: 'Cinema does not exist' },
          ]);
        }

        const atTime = externalAtTime
          ? externalAtTime instanceof Date
            ? externalAtTime.toISOString()
            : new Date(externalAtTime).toISOString()
          : resolveNow().toISOString();
        const requestedSeatTypes = body.seatTypeCodes ?? DEFAULT_SEAT_TYPES;
        const candidates = await repository.findCandidateQuoteRules(
          {
            cinemaId: cinema.id,
            clusterId: cinema.clusterId,
            format: body.format,
            seatTypeCodes: requestedSeatTypes,
            atTime,
          },
          trx,
        );

        return quoteSeatPricesFromCandidateRules({
          cinemaId: cinema.id,
          format: body.format,
          seatTypeCodes: requestedSeatTypes,
          candidateRules: candidates,
          atTime,
        });
      };

      if (externalTrx) {
        return runQuote(externalTrx);
      }
      if (typeof repository.readSnapshot === 'function') {
        return repository.readSnapshot(runQuote);
      }
      return runQuote();
    },
  };
}
