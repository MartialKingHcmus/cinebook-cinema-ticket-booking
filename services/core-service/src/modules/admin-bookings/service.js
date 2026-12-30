import { DomainError } from './errors.js';

function extractNormalizedRoles(actor) {
  const rawRoles = Array.isArray(actor?.roles) ? actor.roles : actor?.role ? [actor.role] : [];
  return new Set(rawRoles.map((role) => String(role).toUpperCase()));
}

export function createAdminBookingsService({ repository, refundService }) {
  if (!repository) {
    throw new TypeError('createAdminBookingsService requires a repository');
  }
  if (!refundService || typeof refundService.requestCancellation !== 'function') {
    throw new TypeError(
      'createAdminBookingsService requires refundService with requestCancellation',
    );
  }

  async function resolveOperationsScope(actor) {
    const roles = extractNormalizedRoles(actor);
    if (roles.has('ADMIN')) {
      return { isAdmin: true, scopedClusterIds: null };
    }
    if (!roles.has('MANAGER')) {
      throw new DomainError(403, 'FORBIDDEN', 'Manager or Admin role required');
    }

    if (!actor?.id || typeof repository.listManagerActiveClusterIds !== 'function') {
      throw new DomainError(403, 'FORBIDDEN', 'Manager cluster authorization is unavailable');
    }
    const clusterIds = await repository.listManagerActiveClusterIds(actor.id);

    return {
      isAdmin: false,
      scopedClusterIds: Array.isArray(clusterIds) ? clusterIds : [],
    };
  }

  async function validateScopedResourceFilters({
    isAdmin,
    scopedClusterIds,
    cinemaId,
    showtimeId,
  }) {
    if (cinemaId) {
      const cinema = await repository.findCinemaScope(cinemaId);
      if (!cinema || (!isAdmin && !scopedClusterIds.includes(cinema.clusterId))) {
        throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
      }
    }
    if (showtimeId) {
      const showtime = await repository.findShowtimeScope(showtimeId);
      if (!showtime || (!isAdmin && !scopedClusterIds.includes(showtime.clusterId))) {
        throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Showtime not found');
      }
    }
  }

  return {
    async listOperationsBookings(actor, query) {
      const { isAdmin, scopedClusterIds } = await resolveOperationsScope(actor);
      await validateScopedResourceFilters({
        isAdmin,
        scopedClusterIds,
        cinemaId: query.cinemaId,
        showtimeId: query.showtimeId,
      });

      const result = await repository.listOperationsBookings({
        scopedClusterIds,
        page: query.page,
        pageSize: query.pageSize,
        cinemaId: query.cinemaId,
        showtimeId: query.showtimeId,
        refundStatus: query.refundStatus,
        status: query.status,
        bookingCode: query.bookingCode,
        createdFrom: query.createdFrom,
        createdTo: query.createdTo,
      });

      return {
        ...result,
        page: query.page,
        pageSize: query.pageSize,
      };
    },

    async getOperationsBookingDetail(actor, bookingId) {
      const { isAdmin, scopedClusterIds } = await resolveOperationsScope(actor);
      const record = await repository.findOperationsBookingDetail(bookingId);
      if (!record || (!isAdmin && !scopedClusterIds.includes(record.clusterId))) {
        throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Booking not found');
      }
      return record.detail;
    },

    async reviewRefund(actor, bookingId, body, requestId) {
      if (!extractNormalizedRoles(actor).has('ADMIN'))
        throw new DomainError(403, 'FORBIDDEN', 'Admin required');
      return refundService.reviewCancellation(bookingId, body, actor.id, requestId);
    },
    async cancelBookingAsAdmin(actor, bookingId, { reason }) {
      const roles = extractNormalizedRoles(actor);
      if (!roles.has('ADMIN')) {
        throw new DomainError(403, 'FORBIDDEN', 'Admin role required for operational cancellation');
      }

      try {
        return await refundService.requestCancellation({
          bookingId,
          adminActor: actor,
          adminReason: reason,
        });
      } catch (error) {
        if (error?.code === 'BOOKING_NOT_FOUND') {
          throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Booking not found');
        }
        throw error;
      }
    },
  };
}
