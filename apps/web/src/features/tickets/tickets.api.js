import { z } from 'zod';
import { apiRequest } from '../../lib/api-client.js';

export const BOOKING_STATUS_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'PENDING_PAYMENT', label: 'Chờ thanh toán' },
  { value: 'CONFIRMED', label: 'Đã xác nhận' },
  { value: 'PAYMENT_FAILED', label: 'Thanh toán thất bại' },
  { value: 'EXPIRED', label: 'Hết hạn' },
  { value: 'CANCELLED', label: 'Đã hủy' },
];

export const BOOKING_SORT_OPTIONS = [
  { value: 'createdAt', label: 'Ngày đặt vé' },
  { value: 'showtimeStartAt', label: 'Giờ chiếu' },
];

export const bookingCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(
    z
      .string()
      .regex(
        /^CBK[A-Z0-9]{4,13}$/,
        'Mã đơn phải bắt đầu bằng CBK và gồm 7–16 ký tự chữ in hoa hoặc số.',
      ),
  );

export const ticketCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(
    z
      .string()
      .regex(
        /^TK[A-Z0-9]{4,14}$/,
        'Mã vé phải bắt đầu bằng TK và gồm 6–16 ký tự chữ in hoa hoặc số.',
      ),
  );

export const guestTicketAccessSchema = z.object({
  bookingCode: bookingCodeSchema,
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Vui lòng nhập email đã dùng khi đặt vé.')
    .max(255, 'Email không được vượt quá 255 ký tự.'),
});

let lastTokenFp = null;
let lastScopeFp = '';
let ticketsSessionCounter = 0;

function fingerprintToken(token) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

function fingerprintUserScope(user) {
  const id = typeof user?.id === 'string' || typeof user?.id === 'number' ? String(user.id) : '';
  const roles = Array.isArray(user?.roles)
    ? [...user.roles]
        .filter((role) => typeof role === 'string')
        .map((role) => role.trim().toLowerCase())
        .sort()
        .join(',')
    : '';
  const clusterIds = Array.isArray(user?.clusterIds)
    ? [...user.clusterIds]
        .filter((clusterId) => typeof clusterId === 'string' || typeof clusterId === 'number')
        .map((clusterId) => String(clusterId).trim())
        .sort()
        .join(',')
    : '';
  return `${id}|${roles}|${clusterIds}`;
}

export function resolveTicketsSessionId(accessToken, user) {
  if (!accessToken || typeof accessToken !== 'string') {
    if (lastTokenFp !== null) {
      lastTokenFp = null;
      lastScopeFp = '';
      ticketsSessionCounter += 1;
    }
    return 0;
  }
  const tokenFp = fingerprintToken(accessToken);
  const scopeFp = fingerprintUserScope(user);
  if (tokenFp !== lastTokenFp || scopeFp !== lastScopeFp) {
    lastTokenFp = tokenFp;
    lastScopeFp = scopeFp;
    ticketsSessionCounter += 1;
  }
  return ticketsSessionCounter;
}

export const ticketsQueryKeys = {
  all: ['tv4-tickets'],
  myBookings: (params, sessionId = 0) => ['tv4-tickets', 'my-bookings', sessionId, params],
  ticket: (ticketCode, sessionId = 0) => ['tv4-tickets', 'detail', sessionId, ticketCode],
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getSafePaymentContinuation(paymentUrl) {
  if (!paymentUrl || typeof paymentUrl !== 'string' || !URL.canParse(paymentUrl)) {
    return null;
  }
  const parsed = new URL(paymentUrl);
  const paymentId = parsed.searchParams.get('paymentId');
  if (
    (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
    !parsed.username &&
    !parsed.password &&
    parsed.origin === window.location.origin &&
    parsed.pathname === '/payment/mock' &&
    parsed.searchParams.getAll('paymentId').length === 1 &&
    typeof paymentId === 'string' &&
    UUID_REGEX.test(paymentId)
  ) {
    return `/payment/mock?paymentId=${encodeURIComponent(paymentId)}`;
  }
  return null;
}

export function getBookingStatusMeta(status) {
  switch (status) {
    case 'CONFIRMED':
      return {
        label: 'Đã xác nhận',
        style: {
          color: 'var(--primary)',
          borderColor: 'color-mix(in srgb, var(--primary) 55%, transparent)',
          backgroundColor: 'color-mix(in srgb, var(--primary) 14%, transparent)',
        },
      };
    case 'PENDING_PAYMENT':
      return {
        label: 'Chờ thanh toán',
        style: { color: 'var(--warning-foreground)', borderColor: 'var(--warning-foreground)' },
      };
    case 'PAYMENT_FAILED':
    case 'CANCELLED':
      return {
        label: status === 'CANCELLED' ? 'Đã hủy' : 'Thanh toán thất bại',
        style: { color: 'var(--destructive)', borderColor: 'var(--destructive)' },
      };
    case 'EXPIRED':
      return {
        label: 'Hết hạn',
        style: { color: 'var(--muted-foreground)', borderColor: 'var(--border)' },
      };
    default:
      return {
        label: status || 'Không rõ',
        style: { color: 'var(--muted-foreground)', borderColor: 'var(--border)' },
      };
  }
}

export function getRefundStatusLabel(refundStatus, method) {
  if (method === 'MANUAL_SIMULATED') return 'Đã hủy vé và hoàn tiền mô phỏng';
  if (method === 'MANUAL') return 'Đã hủy vé và ghi nhận hoàn tiền';
  switch (refundStatus) {
    case 'PENDING':
      return 'Đang hoàn tiền';
    case 'SUCCEEDED':
      return 'Đã hoàn tiền';
    case 'FAILED':
      return 'Hoàn tiền thất bại';
    case 'MANUAL_REVIEW':
      return 'Đang chờ quản trị viên xác nhận hoàn tiền';
    case 'NONE':
    default:
      return null;
  }
}

export function getTicketStatusMeta(status) {
  switch (status) {
    case 'VALID':
      return {
        label: 'Chưa sử dụng',
        style: {
          color: 'var(--foreground)',
          borderColor: 'var(--border)',
          backgroundColor: 'var(--surface-elevated)',
        },
      };
    case 'CHECKED_IN':
      return {
        label: 'Đã sử dụng',
        style: { color: 'var(--muted-foreground)', borderColor: 'var(--border)' },
      };
    case 'CANCELLED':
      return {
        label: 'Đã hủy',
        style: { color: 'var(--destructive)', borderColor: 'var(--destructive)' },
      };
    default:
      return {
        label: status || 'Không rõ',
        style: { color: 'var(--muted-foreground)', borderColor: 'var(--border)' },
      };
  }
}

export function getTicketErrorMessage(error) {
  if (!error) return 'Không thể tải thông tin vé.';
  if (error.code === 'QR_SIGNING_UNAVAILABLE' || error.status === 503) {
    return 'Hệ thống cấp mã QR tạm thời gián đoạn. Vui lòng thử lại sau ít phút.';
  }
  switch (error.status) {
    case 400:
      return 'Mã vé hoặc tham số truy vấn không đúng định dạng.';
    case 401:
      return 'Vui lòng đăng nhập để xem lịch sử đơn hoặc xác minh với vai trò khách.';
    case 403:
      return 'Tài khoản hiện tại không có quyền truy cập nội dung này.';
    case 404:
      return 'Không tìm thấy vé hoặc thông tin xác minh không khớp.';
    case 422:
      return 'Dữ liệu xác minh chưa hợp lệ. Vui lòng kiểm tra mã đơn và email.';
    case 429:
      return 'Bạn thao tác quá nhanh. Vui lòng đợi một lát rồi thử lại.';
    default:
      return 'Đã xảy ra lỗi khi tải thông tin. Vui lòng thử lại sau.';
  }
}

export async function fetchCustomerBookings(params, { accessToken, signal } = {}) {
  const query = new URLSearchParams();
  query.set('page', String(params.page ?? 1));
  query.set('pageSize', String(params.pageSize ?? 20));
  if (params.status) query.set('status', params.status);
  if (params.sort) query.set('sort', params.sort);
  if (params.order) query.set('order', params.order);

  const payload = await apiRequest(`/users/me/bookings?${query.toString()}`, {
    accessToken,
    signal,
  });
  return {
    data: Array.isArray(payload?.data) ? payload.data : [],
    meta: payload?.meta ?? {
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
      totalItems: 0,
      totalPages: 1,
    },
  };
}

export async function fetchCustomerTicket(ticketCode, { accessToken, signal } = {}) {
  const payload = await apiRequest(`/tickets/${encodeURIComponent(ticketCode)}`, {
    accessToken,
    signal,
  });
  return payload?.data ?? null;
}

export async function accessGuestTicket(ticketCode, body, { signal } = {}) {
  const payload = await apiRequest(`/tickets/${encodeURIComponent(ticketCode)}/access`, {
    method: 'POST',
    body: {
      bookingCode: body.bookingCode,
      email: body.email,
    },
    signal,
  });
  return payload?.data ?? null;
}
