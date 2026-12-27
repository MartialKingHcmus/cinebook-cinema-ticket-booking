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
];

export function navigationFor(user) {
  const roles = (user?.roles ?? []).map((role) => role.toLowerCase());
  const role = ['admin', 'manager', 'staff', 'customer'].find((value) => roles.includes(value));
  if (role === 'staff' || role === 'manager') {
    const operations =
      role === 'staff'
        ? [lookup, checkIn]
        : [...management, ['/manager/bookings', 'Quản lý đơn'], lookup, checkIn];
    return {
      home: operations[0][0],
      workOnly: true,
      personal: false,
      links: operations,
      operations,
    };
  }
  const personal = !user || roles.includes('customer');
  const links = [['/', 'Trang chủ'], ['/movies', 'Phim'], ['/showtimes', 'Lịch chiếu'], lookup];
  if (personal) links.push(['/account/bookings', 'Vé của tôi']);
  const operations = role === 'admin' ? [...administration, ...management, checkIn] : [];
  return { home: '/', workOnly: false, personal, links: [...links, ...operations], operations };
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
