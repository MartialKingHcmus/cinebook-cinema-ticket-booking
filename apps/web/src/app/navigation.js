export const customerNavigation = [
  { to: '/', label: 'Trang chủ' },
  { to: '/movies', label: 'Phim' },
  { to: '/showtimes', label: 'Lịch chiếu' },
  { to: '/bookings', label: 'Tra cứu đơn' },
];

// Display metadata only. Auth integration owns guards, grants and feature registration.
export const backofficeNavigation = {
  admin: [
    { to: '/admin/movies', label: 'Phim', owner: 'TV3' },
    { to: '/admin/genres', label: 'Thể loại', owner: 'TV3' },
    { to: '/admin/showtimes', label: 'Suất chiếu', owner: 'TV3' },
    { to: '/admin/cinemas', label: 'Rạp chiếu', owner: 'TV2' },
    { to: '/admin/rooms', label: 'Phòng chiếu', owner: 'TV2' },
    { to: '/admin/pricing', label: 'Giá vé', owner: 'TV2' },
    { to: '/admin/combos', label: 'Combo', owner: 'TV2' },
    { to: '/admin/bookings', label: 'Đặt chỗ', owner: 'TV4' },
    { to: '/admin/reports', label: '\u0042\u00e1o c\u00e1o', owner: 'TV5' },
    { to: '/admin/users', label: 'Người dùng', owner: 'TV1' },
  ],
  manager: [
    { to: '/manager/showtimes', label: 'Suất chiếu', owner: 'TV3' },
    { to: '/manager/bookings', label: 'Đặt chỗ', owner: 'TV4' },
    { to: '/manager/reports', label: 'Báo cáo', owner: 'TV5' },
  ],
  staff: [{ to: '/staff/check-ins', label: 'Soát vé', owner: 'TV4' }],
};
