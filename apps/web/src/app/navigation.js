import { matchPath } from 'react-router';
import { isRouteGroupReady } from './route-readiness.js';

export const routeRoles = {
  admin: ['admin'],
  manager: ['manager', 'admin'],
  staff: ['staff', 'manager', 'admin'],
  history: ['customer'],
};

const lookup = ['/bookings', 'Tra cứu vé'];

export function navigationFor(user) {
  const roles = (user?.roles ?? []).map((role) => role.toLowerCase());
  const allowed = (area) => routeRoles[area].some((role) => roles.includes(role));
  const area = ['admin', 'manager', 'staff'].find(allowed);
  const workOnly = area === 'manager' || area === 'staff';
  const personal = !user || (!workOnly && allowed('history'));
  const history = !!user && personal && isRouteGroupReady('customer-bookings');
  const profile = !!user && !workOnly && isRouteGroupReady('account-profile');
  const tools = area ? [...backofficeNavigation[area]] : [];
  if (area && area !== 'staff' && allowed('staff')) tools.push(...backofficeNavigation.staff);
  const operations = tools
    .filter((item) => isRouteGroupReady(item.readinessGroup))
    .map(({ to, label }) => [to, label]);
  if (area === 'staff') operations.unshift(lookup);
  if (area === 'manager') operations.push(lookup);
  const checkIn = operations.some(([to]) => to === '/staff/check-ins');
  const links = workOnly
    ? []
    : [['/', 'Trang chủ'], ['/movies', 'Phim'], ['/showtimes', 'Lịch chiếu'], lookup];
  if (history) links.push(['/account/bookings', 'Vé của tôi']);
  const home =
    area === 'manager' && operations.some(([to]) => to === '/manager/reports')
      ? '/manager/reports'
      : workOnly
        ? '/bookings'
        : '/';
  return {
    home,
    workOnly,
    personal,
    history,
    profile,
    checkIn,
    links: [...links, ...operations],
    operations,
  };
}

export function canOpen(navigation, pathname) {
  if (navigation.workOnly) {
    return (
      navigation.operations.some(([path]) => matchPath(path, pathname)) ||
      !!matchPath('/bookings/:bookingCode', pathname) ||
      (navigation.checkIn && !!matchPath('/staff/showtimes/:showtimeId/attendees', pathname))
    );
  }
  if (matchPath('/account/bookings', pathname)) return navigation.history;
  if (matchPath('/tickets/:ticketCode', pathname)) return navigation.personal;
  if (matchPath('/staff/*', pathname)) return navigation.checkIn;
  return true;
}

export const customerNavigation = [
  { to: '/', label: 'Trang chủ' },
  { to: '/movies', label: 'Phim' },
  { to: '/showtimes', label: 'Lịch chiếu' },
  { to: '/bookings', label: 'Tra cứu đơn' },
];

export const backofficeNavigation = {
  admin: [
    { to: '/admin/movies', label: 'Quản lý phim', owner: 'TV3', readinessGroup: 'admin-catalog' },
    { to: '/admin/genres', label: 'Thể loại', owner: 'TV3', readinessGroup: 'admin-catalog' },
    {
      to: '/admin/showtimes',
      label: 'Quản lý suất chiếu',
      owner: 'TV3',
      readinessGroup: 'admin-showtimes',
    },
    { to: '/admin/cinemas', label: 'Rạp chiếu', owner: 'TV2', readinessGroup: 'admin-cinemas' },
    { to: '/admin/rooms', label: 'Phòng chiếu', owner: 'TV2', readinessGroup: 'admin-rooms' },
    { to: '/admin/pricing', label: 'Giá vé', owner: 'TV2', readinessGroup: 'admin-pricing' },
    { to: '/admin/combos', label: 'Combo', owner: 'TV2', readinessGroup: 'admin-combos' },
    { to: '/admin/bookings', label: 'Quản lý đơn', owner: 'TV4', readinessGroup: 'admin-bookings' },
    {
      to: '/admin/reports',
      label: 'Báo cáo',
      owner: 'TV5',
      readinessGroup: 'admin-reports',
    },
    { to: '/admin/users', label: 'Người dùng', owner: 'TV1', readinessGroup: 'admin-users' },
  ],
  manager: [
    {
      to: '/manager/showtimes',
      label: 'Quản lý suất chiếu',
      owner: 'TV3',
      readinessGroup: 'manager-showtimes',
    },
    {
      to: '/manager/bookings',
      label: 'Quản lý đơn',
      owner: 'TV4',
      readinessGroup: 'manager-bookings',
    },
    { to: '/manager/reports', label: 'Báo cáo', owner: 'TV5', readinessGroup: 'manager-reports' },
  ],
  staff: [
    { to: '/staff/check-ins', label: 'Soát vé', owner: 'TV4', readinessGroup: 'staff-checkin' },
  ],
};
