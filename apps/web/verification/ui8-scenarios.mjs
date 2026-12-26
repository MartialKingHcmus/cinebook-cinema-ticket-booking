// Actual-runtime scenarios. No credentials, authorization overrides or mock data.
export const scenarios = [
  {
    group: 'account-profile',
    role: 'customer',
    paths: ['/profile'],
    checks: ['profile read/update', 'refresh and logout'],
  },
  {
    group: 'account-security',
    role: 'customer',
    paths: ['/change-password'],
    checks: [
      'current password validation',
      'password change on disposable user',
      'session revocation policy',
    ],
  },
  {
    group: 'customer-bookings',
    role: 'customer',
    wrongRole: 'staff',
    paths: ['/account/bookings'],
    checks: ['own history only', 'ticket QR memory only', 'late results after logout'],
  },
  {
    group: 'customer-booking-session',
    role: 'customer',
    access: 'public-session-branch',
    paths: ['/showtimes/{showtimeId}/seats', '/checkout'],
    checks: [
      'authenticated bearer versus guest cookie proof',
      'shared BookingProvider',
      'hold expiry/conflict/couple/max8',
      'checkout mutation not automatically replayed',
    ],
  },
  {
    group: 'admin-users',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/users'],
    checks: ['role-specific cluster assignment', 'late mutation isolation'],
  },
  {
    group: 'admin-catalog',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/movies', '/admin/genres'],
    checks: ['public catalog handoff', 'validation/loading/error/empty'],
  },
  {
    group: 'admin-cinemas',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/cinemas'],
    requires: 'tv2-candidate',
    checks: ['cluster/cinema CRUD', 'HTTP500 safe message/requestId', 'new session resets draft'],
  },
  {
    group: 'admin-rooms',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/rooms'],
    requires: 'tv2-candidate',
    checks: ['room CRUD', 'inline seat editor', 'couple atomicity', 'HTTP500 contract'],
  },
  {
    group: 'admin-pricing',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/pricing'],
    requires: 'tv2-candidate',
    checks: ['server quote', 'pricing scopes', 'HTTP500 contract'],
  },
  {
    group: 'admin-combos',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/combos'],
    requires: 'tv2-candidate',
    checks: ['combo/item validation', 'safe async feedback'],
  },
  {
    group: 'admin-showtimes',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/showtimes'],
    checks: ['publish validates layout/pricing', 'showtime seat snapshot', 'overlap rejection'],
  },
  {
    group: 'admin-bookings',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/bookings'],
    checks: ['detail', 'operational cancellation ConfirmDialog', 'duplicate prevention'],
  },
  {
    group: 'admin-reports',
    role: 'admin',
    wrongRole: 'customer',
    paths: ['/admin/reports'],
    checks: ['inclusive 31/32 day boundaries', 'revenue/tickets/occupancy', 'eventual consistency'],
  },
  {
    group: 'manager-showtimes',
    role: 'manager',
    wrongRole: 'customer',
    paths: ['/manager/showtimes'],
    checks: [
      'server-scoped cinema/room options',
      'manager A + staff B isolation',
      'no public fallback',
    ],
  },
  {
    group: 'manager-bookings',
    role: 'manager',
    wrongRole: 'customer',
    paths: ['/manager/bookings'],
    checks: ['scoped list/detail', 'cross-cluster denied', 'session query isolation'],
  },
  {
    group: 'manager-reports',
    role: 'manager',
    wrongRole: 'customer',
    paths: ['/manager/reports'],
    checks: [
      'server-scoped options',
      'empty period keeps cinema filter',
      '404 without fallback',
      'manager A + staff B isolation',
    ],
  },
  {
    group: 'staff-checkin',
    role: 'staff',
    wrongRole: 'manager',
    paths: ['/staff/check-ins', '/staff/showtimes/{showtimeId}/attendees'],
    checks: [
      'staff cluster only',
      'one-time check-in',
      'wrong showtime/used/cancelled ticket rejected',
      'attendee filters',
    ],
  },
];

export function resolveScenarioPaths(scenario, resources) {
  return scenario.paths.map((value) =>
    value.replace(/\{(\w+)\}/g, (_, key) => {
      if (!resources?.[key]) throw new Error('Missing resource: ' + key);
      return encodeURIComponent(resources[key]);
    }),
  );
}

// Prefixes taken from the reviewed member/TV1 source, never generic error headings.
export const headingPrefixes = {
  'account-profile': ['Hồ sơ cá nhân'],
  'account-security': ['Đổi mật khẩu'],
  'customer-bookings': ['Lịch sử đặt vé'],
  'customer-booking-session': ['{movieTitle}', 'Thanh toán vé'],
  'admin-users': ['Quản lý người dùng'],
  'admin-catalog': ['Quản lý phim (Admin)', 'Quản lý thể loại phim'],
  'admin-cinemas': ['Quản lý Cụm rạp & Rạp chiếu'],
  'admin-rooms': ['Quản lý Phòng chiếu ('],
  'admin-pricing': ['Quản lý Bảng giá vé'],
  'admin-combos': ['Quản lý Combo bắp nước'],
  'admin-showtimes': ['Quản lý suất chiếu (Manager / Admin)'],
  'admin-bookings': ['Quản lý đơn đặt vé'],
  'admin-reports': ['Báo cáo kinh doanh'],
  'manager-showtimes': ['Quản lý suất chiếu (Manager / Admin)'],
  'manager-bookings': ['Quản lý đơn đặt vé'],
  'manager-reports': ['Báo cáo kinh doanh'],
  'staff-checkin': ['Check-in vé QR', 'Khách tham dự suất chiếu'],
};
