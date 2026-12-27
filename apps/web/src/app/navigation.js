import { matchPath } from 'react-router';

const lookup = ['/bookings', 'Tra cứu vé'];
const checkIn = ['/staff/check-ins', 'Soát vé'];
const management = [
  ['/manager/reports', 'Báo cáo'],
  ['/manager/showtimes', 'Quản lý suất chiếu'],
];
const administration = [
  ['/admin/movies', 'Quản lý phim'],
  ['/admin/genres', 'Thể loại'],
  ['/admin/cinemas', 'Rạp'],
  ['/admin/rooms', 'Phòng chiếu'],
  ['/admin/combos', 'Combo'],
  ['/admin/pricing', 'Giá vé'],
  ['/admin/bookings', 'Quản lý đơn'],
  ['/admin/users', 'Người dùng'],
];

export function navigationFor(user) {
  const roles = (user?.roles ?? []).map((role) => role.toLowerCase());
  const role = ['admin', 'manager', 'staff', 'customer'].find((value) => roles.includes(value));
  if (role === 'staff' || role === 'manager') {
    const operations =
      role === 'staff'
        ? [lookup, checkIn]
        : [...management, ['/manager/bookings', 'Quản lý đơn'], lookup];
    return {
      home: operations[0][0],
      workOnly: true,
      personal: false,
      links: operations,
      operations,
      sections: [
        {
          id: 'ops',
          title: role === 'staff' ? 'Soát vé & Tra cứu' : 'Vận hành rạp',
          items: operations,
        },
      ],
    };
  }
  const personal = !user || roles.includes('customer');
  const links = [['/', 'Trang chủ'], ['/movies', 'Phim'], ['/showtimes', 'Lịch chiếu'], lookup];
  if (personal) links.push(['/account/bookings', 'Vé của tôi']);
  const operations = role === 'admin' ? [...administration, ...management] : [];
  const sections = [{ id: 'discover', title: 'Khám phá', items: links }];
  if (operations.length > 0) {
    sections.push({ id: 'admin', title: 'Quản trị hệ thống', items: operations });
  }
  return {
    home: '/',
    workOnly: false,
    personal,
    links: [...links, ...operations],
    operations,
    sections,
  };
}

const ROUTE_ICON_KEYS = {
  '/': 'home',
  '/movies': 'movies',
  '/showtimes': 'showtimes',
  '/bookings': 'lookup',
  '/account/bookings': 'my-bookings',
  '/staff/check-ins': 'check-in',
  '/manager/reports': 'reports',
  '/manager/showtimes': 'manager-showtimes',
  '/manager/bookings': 'bookings',
  '/admin/movies': 'movies',
  '/admin/genres': 'genres',
  '/admin/cinemas': 'cinemas',
  '/admin/rooms': 'rooms',
  '/admin/combos': 'combos',
  '/admin/pricing': 'pricing',
  '/admin/bookings': 'bookings',
  '/admin/users': 'users',
};

export function iconKeyForPath(pathname) {
  return ROUTE_ICON_KEYS[pathname] ?? 'movies';
}

export function canOpen(navigation, pathname) {
  if (navigation.workOnly) {
    return (
      navigation.operations.some(([path]) => matchPath(path, pathname)) ||
      !!matchPath('/bookings/:bookingCode', pathname) ||
      !!matchPath('/staff/showtimes/:showtimeId/attendees', pathname)
    );
  }
  return (
    navigation.personal ||
    !(matchPath('/account/bookings', pathname) || matchPath('/tickets/:ticketCode', pathname))
  );
}

export const customerNavigation = [
  { to: '/', label: 'Trang chủ' },
  { to: '/movies', label: 'Phim' },
  { to: '/showtimes', label: 'Lịch chiếu' },
  { to: '/bookings', label: 'Tra cứu đơn' },
];

export const backofficeNavigation = {
  admin: [
    { to: '/admin/movies', label: 'Phim', owner: 'TV3', readinessGroup: 'admin-catalog' },
    { to: '/admin/genres', label: 'Thể loại', owner: 'TV3', readinessGroup: 'admin-catalog' },
    {
      to: '/admin/showtimes',
      label: 'Suất chiếu',
      owner: 'TV3',
      readinessGroup: 'admin-showtimes',
    },
    { to: '/admin/cinemas', label: 'Rạp chiếu', owner: 'TV2', readinessGroup: 'admin-cinemas' },
    { to: '/admin/rooms', label: 'Phòng chiếu', owner: 'TV2', readinessGroup: 'admin-rooms' },
    { to: '/admin/pricing', label: 'Giá vé', owner: 'TV2', readinessGroup: 'admin-pricing' },
    { to: '/admin/combos', label: 'Combo', owner: 'TV2', readinessGroup: 'admin-combos' },
    { to: '/admin/bookings', label: 'Đặt chỗ', owner: 'TV4', readinessGroup: 'admin-bookings' },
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
      label: 'Suất chiếu',
      owner: 'TV3',
      readinessGroup: 'manager-showtimes',
    },
    { to: '/manager/bookings', label: 'Đặt chỗ', owner: 'TV4', readinessGroup: 'manager-bookings' },
    { to: '/manager/reports', label: 'Báo cáo', owner: 'TV5', readinessGroup: 'manager-reports' },
  ],
  staff: [
    { to: '/staff/check-ins', label: 'Soát vé', owner: 'TV4', readinessGroup: 'staff-checkin' },
  ],
};
