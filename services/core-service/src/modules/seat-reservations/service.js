import { DomainError } from './errors.js';
import { allocateCoupleSeatPrices, validateSeatSelection } from './couple-seats.js';
import { validateNoOrphanSeats } from './orphan-seats.js';
import {
  GUEST_SESSION_TTL_MS,
  computeSeatMapEtag,
  deriveHoldToken,
  hashClientIp,
  hashCreateHoldRequest,
  hashGuestSessionId,
  issueGuestSessionCookie,
  verifyGuestSessionCookie,
  verifyHoldToken,
} from './tokens.js';

const MAX_LOCK_SET_RETRIES = 2;
const PUBLIC_MOVIE_STATUSES = new Set(['now_showing', 'coming_soon']);

function isShowtimePubliclyVisible(showtime) {
  if (!showtime) return false;
  if (showtime.status === 'draft') return false;
  return PUBLIC_MOVIE_STATUSES.has(showtime.movieStatus);
}

class RetryLockSetChangedError extends Error {
  constructor() {
    super('Lock set changed before acquisition');
  }
}

function sameIdSet(left, right) {
  if (left.length !== right.length) return false;
  const setLeft = new Set(left);
  return right.every((id) => setLeft.has(id));
}

function normalizeWeakEtag(tag) {
  return tag.startsWith('W/') ? tag.slice(2) : tag;
}

function matchesIfNoneMatch(ifNoneMatchHeader, currentEtag) {
  if (typeof ifNoneMatchHeader !== 'string' || ifNoneMatchHeader.trim().length === 0) {
    return false;
  }
  const normalizedTarget = normalizeWeakEtag(currentEtag.trim());
  for (const rawCandidate of ifNoneMatchHeader.split(',')) {
    const candidate = rawCandidate.trim();
    if (candidate === '*' || normalizeWeakEtag(candidate) === normalizedTarget) {
      return true;
    }
  }
  return false;
}

function getSeatQuoteOrThrow(seat, quoteMap) {
  const quote = quoteMap.get(seat.seatId) ?? quoteMap.get(seat.seatType);
  if (!quote || typeof quote !== 'object') {
    throw new DomainError(
      503,
      'PRICING_UNAVAILABLE',
      `Missing pricing quote for seat ${seat.seatCode}`,
      {
        seatId: seat.seatId,
        seatType: seat.seatType,
      },
    );
  }
  return quote;
}

function buildSeatPrices(seats, quoteMap) {
  const coupleGroups = new Map();
  for (const seat of seats) {
    if (seat.seatType === 'COUPLE' && seat.seatGroupId) {
      const group = coupleGroups.get(seat.seatGroupId) ?? [];
      group.push(seat);
      coupleGroups.set(seat.seatGroupId, group);
    }
  }

  const couplePriceLookup = new Map();
  for (const pair of coupleGroups.values()) {
    const firstQuote = getSeatQuoteOrThrow(pair[0], quoteMap);
    const groupPriceVnd = firstQuote.groupPriceVnd;
    if (!Number.isInteger(groupPriceVnd) || groupPriceVnd < 0) {
      throw new DomainError(
        503,
        'PRICING_UNAVAILABLE',
        `Missing COUPLE groupPriceVnd for seat group ${pair[0].seatGroupId}`,
        { seatGroupId: pair[0].seatGroupId },
      );
    }
    for (const member of pair) {
      const memberQuote = getSeatQuoteOrThrow(member, quoteMap);
      if (memberQuote.groupPriceVnd !== groupPriceVnd) {
        throw new DomainError(
          503,
          'PRICING_UNAVAILABLE',
          `Inconsistent COUPLE groupPriceVnd for seat group ${pair[0].seatGroupId}`,
          { seatGroupId: pair[0].seatGroupId },
        );
      }
    }

    if (pair.length === 2) {
      const allocated = allocateCoupleSeatPrices(pair, groupPriceVnd);
      for (const item of allocated) {
        couplePriceLookup.set(item.seatId, {
          priceVnd: item.allocatedPriceVnd,
          groupPriceVnd,
        });
      }
    } else {
      throw new DomainError(
        422,
        'INVALID_COUPLE_GROUP',
        `Couple seat group ${pair[0].seatGroupId} does not contain a complete pair`,
        { seatGroupId: pair[0].seatGroupId },
      );
    }
  }

  return seats.map((seat) => {
    const couplePricing = couplePriceLookup.get(seat.seatId);
    const quote = getSeatQuoteOrThrow(seat, quoteMap);

    let priceVnd;
    if (seat.seatType === 'COUPLE') {
      if (!couplePricing) {
        throw new DomainError(
          422,
          'INVALID_COUPLE_GROUP',
          `Couple seat ${seat.seatCode} is missing a seatGroupId pair`,
          { seatId: seat.seatId },
        );
      }
      priceVnd = couplePricing.priceVnd;
    } else {
      if (!Number.isInteger(quote.priceVnd) || quote.priceVnd < 0) {
        throw new DomainError(
          503,
          'PRICING_UNAVAILABLE',
          `Invalid priceVnd quote for seat ${seat.seatCode}`,
          { seatId: seat.seatId, seatType: seat.seatType },
        );
      }
      priceVnd = quote.priceVnd;
    }

    const mapped = {
      seatId: seat.seatId,
      seatCode: seat.seatCode,
      rowLabel: seat.rowLabel,
      seatNumber: seat.seatNumber,
      positionX: seat.positionX,
      positionY: seat.positionY,
      seatType: seat.seatType,
      seatGroupId: seat.seatGroupId ?? null,
      physicalStatus: seat.physicalStatus,
      priceVnd,
      ...(seat.seatType === 'COUPLE' ? { groupPriceVnd: couplePricing.groupPriceVnd } : {}),
      status: seat.status,
      holdExpiresAt: seat.holdExpiresAt ?? null,
    };
    return mapped;
  });
}

function assertActorOwnsHold(hold, actor, holdSecret) {
  if (!hold) {
    throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
  }
  if (hold.actorType === 'CUSTOMER') {
    if (!actor.userId || actor.userId !== hold.userId) {
      throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
    }
    return;
  }
  if (actor.userId) {
    throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
  }
  if (!verifyHoldToken(actor.holdToken, hold.id, hold.holdKeyVersion, holdSecret)) {
    throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
  }
}

export function createSeatReservationsService({
  store,
  pricingProvider,
  holdSecret,
  guestSessionSecret = null,
  ipHashPepper,
  holdKeyVersion = 1,
  guestMaxActiveHolds = 3,
  guestSessionTtlMs = GUEST_SESSION_TTL_MS,
  availabilityBus = null,
}) {
  function publishAvailability(payload) {
    try {
      availabilityBus?.publishSeatAvailabilityChanged(payload);
    } catch {
      // Best-effort post-commit notification must never fail committed HTTP requests.
    }
  }

  async function checkShowtimeAccessForWs(showtimeId, { timeoutMs } = {}) {
    const normalizedShowtimeId = String(showtimeId).trim().toLowerCase();
    const metadata =
      typeof store.readShowtimeAccessMetadata === 'function'
        ? await store.readShowtimeAccessMetadata(normalizedShowtimeId, { timeoutMs })
        : await store.getSeatMapData(normalizedShowtimeId);
    if (!isShowtimePubliclyVisible(metadata?.showtime)) {
      throw new DomainError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found');
    }
    const serverNowMs = new Date(metadata.serverNow).getTime();
    const startAtMs = new Date(metadata.showtime.startAt).getTime();
    if (metadata.showtime.status !== 'on_sale' || startAtMs <= serverNowMs) {
      throw new DomainError(409, 'SHOWTIME_NOT_ON_SALE', 'Showtime is not available for booking', {
        showtimeId: normalizedShowtimeId,
        status: metadata.showtime.status,
      });
    }
    return {
      id: metadata.showtime.id,
      status: metadata.showtime.status,
      serverTime: metadata.serverNow,
    };
  }
  function verifyGuestSession(cookieValue, now = new Date()) {
    return verifyGuestSessionCookie(cookieValue, {
      holdSecret,
      guestSessionSecret,
      now,
    });
  }

  function issueGuestSession(now = new Date()) {
    return issueGuestSessionCookie({
      keyVersion: holdKeyVersion,
      ttlMs: guestSessionTtlMs,
      holdSecret,
      guestSessionSecret,
      now,
    });
  }
  async function getSeatMap({ showtimeId, ifNoneMatch }) {
    if (!pricingProvider || typeof pricingProvider.quoteShowtimeSeats !== 'function') {
      throw new DomainError(503, 'PRICING_UNAVAILABLE', 'Seat pricing provider is unavailable');
    }

    const useSnapshotFastPath =
      typeof store.getSeatMapSnapshot === 'function' &&
      typeof pricingProvider.quoteShowtimeSeatsFromSnapshot === 'function';
    const seatMap = useSnapshotFastPath
      ? await store.getSeatMapSnapshot(showtimeId)
      : await store.getSeatMapData(showtimeId);
    if (!isShowtimePubliclyVisible(seatMap?.showtime)) {
      throw new DomainError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found');
    }

    const serverNowMs = new Date(seatMap.serverNow).getTime();
    const startAtMs = new Date(seatMap.showtime.startAt).getTime();
    if (seatMap.showtime.status !== 'on_sale' || startAtMs <= serverNowMs) {
      throw new DomainError(409, 'SHOWTIME_NOT_ON_SALE', 'Showtime is not available for booking', {
        showtimeId,
        status: seatMap.showtime.status,
      });
    }

    const quotes = useSnapshotFastPath
      ? await pricingProvider.quoteShowtimeSeatsFromSnapshot(
          seatMap.showtime,
          seatMap.seats,
          seatMap.candidateRules ?? [],
          seatMap.serverNow,
        )
      : await pricingProvider.quoteShowtimeSeats(seatMap.showtime, seatMap.seats);
    if (!Array.isArray(quotes)) {
      throw new DomainError(503, 'PRICING_UNAVAILABLE', 'Invalid pricing quote response');
    }
    const quoteMap = new Map(
      quotes
        .filter((item) => item && typeof item === 'object' && (item.seatId || item.seatType))
        .map((item) => [item.seatId ?? item.seatType, item]),
    );
    const pricedSeats = buildSeatPrices(seatMap.seats, quoteMap);
    const etag = computeSeatMapEtag(showtimeId, pricedSeats, seatMap.showtime.status);

    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      return { notModified: true, etag };
    }

    return {
      notModified: false,
      etag,
      data: {
        showtime: {
          id: seatMap.showtime.id,
          movieTitle: seatMap.showtime.movieTitle ?? null,
          cinemaId: seatMap.showtime.cinemaId,
          cinemaName: seatMap.showtime.cinemaName ?? null,
          roomId: seatMap.showtime.roomId,
          roomName: seatMap.showtime.roomName ?? null,
          format: seatMap.showtime.format,
          startAt: seatMap.showtime.startAt,
          endAt: seatMap.showtime.endAt,
          status: seatMap.showtime.status,
        },
        seatMap: {
          serverTime: seatMap.serverNow,
          seats: pricedSeats,
        },
      },
    };
  }

  async function runCreateHoldAttempt({
    showtimeId,
    seatIds,
    replaceHoldId,
    replaceHoldToken,
    idempotencyKey,
    userId,
    clientIp,
    guestSessionCookie = null,
  }) {
    const actorType = userId ? 'CUSTOMER' : 'GUEST';
    let guestSessionHash = null;
    if (actorType === 'GUEST') {
      const verifiedSession = verifyGuestSession(guestSessionCookie);
      if (!verifiedSession.valid) {
        throw new DomainError(
          401,
          'GUEST_SESSION_REQUIRED',
          verifiedSession.reason === 'EXPIRED'
            ? 'Guest session has expired; reload seat map to continue'
            : 'Valid guest session is required to hold seats',
        );
      }
      guestSessionHash = hashGuestSessionId(verifiedSession.sessionId, ipHashPepper);
    }

    const clientIpHash = actorType === 'GUEST' ? hashClientIp(clientIp, ipHashPepper) : null;
    const actorKey =
      actorType === 'CUSTOMER' ? `customer:${userId}` : `guest_sid:${guestSessionHash}`;
    const requestHash = hashCreateHoldRequest({ showtimeId, seatIds, replaceHoldId });

    return store.withTransaction(async (tx) => {
      // Orphan-seat validation depends on the whole row, not only requested seat rows.
      // Serialize hold mutations per showtime so each request validates against the prior
      // transaction's committed seat state before creating another hold.
      if (typeof tx.acquireShowtimeHoldAdvisoryLock === 'function') {
        await tx.acquireShowtimeHoldAdvisoryLock(showtimeId);
      }

      if (actorType === 'GUEST') {
        if (typeof tx.acquireGuestSessionAdvisoryLock === 'function') {
          await tx.acquireGuestSessionAdvisoryLock(guestSessionHash);
        }
        await tx.acquireGuestIpAdvisoryLock(clientIpHash);
      } else if (typeof tx.acquireCustomerShowtimeAdvisoryLock === 'function') {
        await tx.acquireCustomerShowtimeAdvisoryLock(userId, showtimeId);
      }

      let candidateOldHold = null;
      if (actorType === 'GUEST' && replaceHoldId) {
        candidateOldHold = await tx.readHoldSummaryUnlocked(replaceHoldId);
        assertActorOwnsHold(
          candidateOldHold,
          { userId: null, holdToken: replaceHoldToken },
          holdSecret,
        );
      }

      const existingIdemp = await tx.findIdempotencyRecord(actorKey, 'CREATE_HOLD', idempotencyKey);
      if (existingIdemp) {
        if (existingIdemp.requestHash !== requestHash) {
          throw new DomainError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency-Key already used with a different payload',
          );
        }
        const replayedHold = await tx.readHoldSummaryUnlocked(existingIdemp.resourceId);
        if (!replayedHold) {
          throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
        }
        if (
          actorType === 'CUSTOMER' &&
          (replayedHold.actorType !== 'CUSTOMER' || replayedHold.userId !== userId)
        ) {
          throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
        }
        return {
          replayed: true,
          hold: formatHoldResponse(replayedHold, holdSecret),
        };
      }

      if (actorType === 'CUSTOMER') {
        candidateOldHold = await tx.findCustomerActiveHoldUnlocked(userId, showtimeId);
      }

      const showtime = await tx.lockShowtimeScopeForHold(showtimeId);
      if (showtime?.lockSetChanged) {
        throw new RetryLockSetChangedError();
      }
      if (!isShowtimePubliclyVisible(showtime)) {
        throw new DomainError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found');
      }

      const seatsToLock = Array.from(
        new Set([...(candidateOldHold?.seatIds ?? []), ...seatIds]),
      ).sort();
      const allShowtimeSeats = await tx.lockShowtimeSeats(showtimeId, seatsToLock);

      let lockedOldHold = null;
      if (candidateOldHold) {
        lockedOldHold = await tx.lockHoldForUpdate(candidateOldHold.id);
        if (!lockedOldHold) throw new RetryLockSetChangedError();
        if (actorType === 'GUEST' && replaceHoldId) {
          assertActorOwnsHold(
            lockedOldHold,
            { userId: null, holdToken: replaceHoldToken },
            holdSecret,
          );
          if (lockedOldHold.showtimeId !== showtimeId) {
            throw new DomainError(404, 'HOLD_NOT_FOUND', 'Seat hold not found');
          }
          if (lockedOldHold.status === 'CONVERTED') {
            throw new DomainError(
              409,
              'HOLD_ALREADY_CONVERTED',
              'Seat hold has already been converted to a booking',
            );
          }
        }
        if (
          lockedOldHold.status === 'ACTIVE' &&
          !sameIdSet(lockedOldHold.seatIds, candidateOldHold.seatIds)
        ) {
          throw new RetryLockSetChangedError();
        }
      } else if (actorType === 'CUSTOMER') {
        const lateAppeared = await tx.findCustomerActiveHoldUnlocked(userId, showtimeId);
        if (lateAppeared) throw new RetryLockSetChangedError();
      }

      const now = await tx.getClock();
      if (showtime.status !== 'on_sale' || new Date(showtime.startAt).getTime() <= now.getTime()) {
        throw new DomainError(409, 'SHOWTIME_NOT_SELLABLE', 'Showtime is not open for booking', {
          showtimeId,
          status: showtime.status,
        });
      }

      if (actorType === 'GUEST') {
        const excludeId = lockedOldHold?.status === 'ACTIVE' ? lockedOldHold.id : null;
        const activeCount = await tx.countActiveUnexpiredGuestHolds(clientIpHash, now, excludeId);
        if (activeCount >= guestMaxActiveHolds) {
          throw new DomainError(
            429,
            'GUEST_HOLD_LIMIT_REACHED',
            'Too many active seat holds from this IP address',
            { maxActiveHolds: guestMaxActiveHolds },
          );
        }
      }

      validateSeatSelection(seatIds, allShowtimeSeats);

      const seatStateById = new Map(allShowtimeSeats.map((s) => [s.seatId, s]));
      const replaceableHoldId = lockedOldHold?.status === 'ACTIVE' ? lockedOldHold.id : null;
      const conflictSeatIds = [];

      for (const seatId of seatIds) {
        const seatState = seatStateById.get(seatId);
        if (!seatState || seatState.status === 'BLOCKED' || seatState.status === 'BOOKED') {
          conflictSeatIds.push(seatId);
          continue;
        }
        if (seatState.status === 'HELD') {
          const isOwnedByReplacedHold =
            replaceableHoldId !== null && seatState.currentHoldId === replaceableHoldId;
          const isExpired =
            seatState.holdExpiresAt !== null &&
            new Date(seatState.holdExpiresAt).getTime() <= now.getTime();
          if (!isOwnedByReplacedHold && !isExpired) {
            conflictSeatIds.push(seatId);
          }
        }
      }

      if (conflictSeatIds.length > 0) {
        throw new DomainError(409, 'SEAT_CONFLICT', 'One or more seats are no longer available', {
          conflictSeatIds,
        });
      }

      validateNoOrphanSeats({
        requestedSeatIds: seatIds,
        showtimeSeats: allShowtimeSeats,
        replaceableHoldId,
        nowMs: now.getTime(),
      });

      let releasedSeatIds = [];
      if (lockedOldHold && lockedOldHold.status === 'ACTIVE') {
        const isExpiredOld = new Date(lockedOldHold.expiresAt).getTime() <= now.getTime();
        const nextOldStatus = isExpiredOld ? 'EXPIRED' : 'RELEASED';
        const requestedSet = new Set(seatIds);
        releasedSeatIds = lockedOldHold.seatIds.filter((id) => !requestedSet.has(id));
        await tx.releaseHoldAndSeatsCas({
          showtimeId,
          holdId: lockedOldHold.id,
          releaseSeatIds: releasedSeatIds,
          nextHoldStatus: nextOldStatus,
          now,
        });
      }

      const createdHold = await tx.insertHoldWithSeats({
        showtimeId,
        actorType,
        userId: actorType === 'CUSTOMER' ? userId : null,
        clientIpHash,
        holdKeyVersion,
        seatIds,
        now,
        actorKey,
        idempotencyKey,
        requestHash,
      });

      return {
        replayed: false,
        hold: formatHoldResponse(createdHold, holdSecret),
        changedSeatIds: [...new Set([...seatIds, ...releasedSeatIds])],
        occurredAt: now,
      };
    });
  }

  async function runWithLockSetRetry(operation) {
    for (let attempt = 0; attempt <= MAX_LOCK_SET_RETRIES; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof RetryLockSetChangedError && attempt < MAX_LOCK_SET_RETRIES) {
          continue;
        }
        if (error instanceof RetryLockSetChangedError) {
          throw new DomainError(
            409,
            'SEAT_CONFLICT',
            'Seat state changed concurrently, please retry',
          );
        }
        throw error;
      }
    }
  }

  async function createSeatHold(params) {
    const normalizedParams = {
      ...params,
      showtimeId: params.showtimeId.toLowerCase(),
    };
    const result = await runWithLockSetRetry(() => runCreateHoldAttempt(normalizedParams));
    if (!result.replayed) {
      publishAvailability({
        showtimeId: normalizedParams.showtimeId,
        reason: 'HOLD_CREATED',
        seatIds: result.changedSeatIds ?? result.hold?.seatIds ?? [],
        occurredAt: result.occurredAt,
      });
    }
    return {
      replayed: result.replayed,
      hold: result.hold,
    };
  }

  async function releaseSeatHold({ holdId, userId, holdToken }) {
    const result = await runWithLockSetRetry(() =>
      store.withTransaction(async (tx) => {
        const unlockedHold = await tx.readHoldSummaryUnlocked(holdId);
        assertActorOwnsHold(unlockedHold, { userId, holdToken }, holdSecret);

        if (unlockedHold.status === 'CONVERTED') {
          throw new DomainError(
            409,
            'HOLD_ALREADY_CONVERTED',
            'Seat hold has already been converted to a booking',
          );
        }
        if (unlockedHold.status === 'RELEASED' || unlockedHold.status === 'EXPIRED') {
          return { released: false, status: unlockedHold.status };
        }

        const lockedSeats = [...unlockedHold.seatIds].sort();
        await tx.lockShowtimeSeats(unlockedHold.showtimeId, lockedSeats);
        const lockedHold = await tx.lockHoldForUpdate(holdId);
        assertActorOwnsHold(lockedHold, { userId, holdToken }, holdSecret);

        if (!sameIdSet(lockedHold.seatIds, unlockedHold.seatIds)) {
          throw new RetryLockSetChangedError();
        }
        if (lockedHold.status === 'CONVERTED') {
          throw new DomainError(
            409,
            'HOLD_ALREADY_CONVERTED',
            'Seat hold has already been converted to a booking',
          );
        }
        if (lockedHold.status === 'RELEASED' || lockedHold.status === 'EXPIRED') {
          return { released: false, status: lockedHold.status };
        }

        const now = await tx.getClock();
        await tx.releaseHoldAndSeatsCas({
          showtimeId: lockedHold.showtimeId,
          holdId: lockedHold.id,
          releaseSeatIds: lockedHold.seatIds,
          nextHoldStatus: 'RELEASED',
          now,
        });
        await tx.recordHoldReleasedEvent({
          holdId: lockedHold.id,
          showtimeId: lockedHold.showtimeId,
          actorType: lockedHold.actorType,
          now,
        });

        return {
          released: true,
          status: 'RELEASED',
          showtimeId: lockedHold.showtimeId,
          releasedSeatIds: lockedHold.seatIds,
          occurredAt: now,
        };
      }),
    );

    if (result.released) {
      publishAvailability({
        showtimeId: result.showtimeId,
        reason: 'HOLD_RELEASED',
        seatIds: result.releasedSeatIds ?? [],
        occurredAt: result.occurredAt,
      });
    }

    return {
      released: result.released,
      status: result.status,
    };
  }

  async function initializeShowtimeSeats(trx, params) {
    return store.initializeShowtimeSeatsForPublish(trx, params);
  }

  return {
    guestSessionTtlMs,
    verifyGuestSession,
    issueGuestSession,
    getSeatMap,
    checkShowtimeAccessForWs,
    createSeatHold,
    releaseSeatHold,
    initializeShowtimeSeats,
  };
}

function formatHoldResponse(hold, holdSecret) {
  return {
    holdId: hold.id,
    showtimeId: hold.showtimeId,
    seatIds: hold.seatIds,
    actorType: hold.actorType,
    status: hold.status,
    expiresAt: hold.expiresAt,
    holdToken:
      hold.actorType === 'GUEST'
        ? deriveHoldToken(hold.id, hold.holdKeyVersion ?? 1, holdSecret)
        : null,
  };
}
