// Release readiness is independent of authentication and backend authorization.
// Change a group only with Tech Lead acceptance tied to runtime/route evidence.
// qa-ready permits a real-Auth QA candidate (--mode qa), never a production build.
export const ROUTE_GROUP_READINESS = Object.freeze({
  'account-profile': 'locked',
  'account-security': 'locked',
  'customer-bookings': 'locked',
  'customer-booking-session': 'locked',
  'admin-users': 'locked',
  'admin-catalog': 'locked',
  'admin-cinemas': 'locked',
  'admin-rooms': 'locked',
  'admin-pricing': 'locked',
  'admin-combos': 'locked',
  'admin-showtimes': 'locked',
  'admin-bookings': 'locked',
  'admin-reports': 'locked',
  'manager-showtimes': 'locked',
  'manager-bookings': 'locked',
  'manager-reports': 'locked',
  'staff-checkin': 'locked',
});

export function readinessStatusAllows(status, mode) {
  return status === 'accepted' || (status === 'qa-ready' && mode === 'qa');
}

export function isRouteGroupReady(group) {
  if (!Object.hasOwn(ROUTE_GROUP_READINESS, group)) return false;
  return readinessStatusAllows(ROUTE_GROUP_READINESS[group], import.meta.env.MODE);
}
