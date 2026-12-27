// Release readiness is independent of authentication and backend authorization.
// Change a group only with Tech Lead acceptance tied to runtime/route evidence.
// Accepted groups remain subject to their existing Auth and backend authorization guards.
export const ROUTE_GROUP_READINESS = Object.freeze({
  'account-profile': 'accepted',
  'account-security': 'accepted',
  'customer-bookings': 'accepted',
  'customer-booking-session': 'accepted',
  'admin-users': 'accepted',
  'admin-catalog': 'accepted',
  'admin-cinemas': 'accepted',
  'admin-rooms': 'accepted',
  'admin-pricing': 'accepted',
  'admin-combos': 'accepted',
  'admin-showtimes': 'accepted',
  'admin-bookings': 'accepted',
  'admin-reports': 'accepted',
  'manager-showtimes': 'accepted',
  'manager-bookings': 'accepted',
  'manager-reports': 'accepted',
  'staff-checkin': 'accepted',
});

export function readinessStatusAllows(status, mode) {
  return status === 'accepted' || (status === 'qa-ready' && mode === 'qa');
}

export function isRouteGroupReady(group) {
  if (!Object.hasOwn(ROUTE_GROUP_READINESS, group)) return false;
  return readinessStatusAllows(ROUTE_GROUP_READINESS[group], import.meta.env.MODE);
}
