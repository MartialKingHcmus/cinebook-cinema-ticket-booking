import { z } from 'zod';
import { apiRequest } from '../../lib/api-client.js';

export const OPS_BOOKING_STATUS_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'PENDING_PAYMENT', label: 'Chờ thanh toán' },
  { value: 'CONFIRMED', label: 'Đã xác nhận' },
  { value: 'PAYMENT_FAILED', label: 'Thanh toán thất bại' },
  { value: 'EXPIRED', label: 'Hết hạn' },
  { value: 'CANCELLED', label: 'Đã hủy' },
];

export const ADMIN_CANCEL_REASON_OPTIONS = [
  { value: 'OPERATIONAL_ISSUE', label: 'Sự cố vận hành rạp / suất chiếu' },
  { value: 'CUSTOMER_REQUEST', label: 'Yêu cầu hủy từ khách hàng' },
];

export const adminCancelSchema = z.object({
  reason: z.enum(['CUSTOMER_REQUEST', 'OPERATIONAL_ISSUE']),
});

let lastTokenFp = null;
let lastScopeFp = '';
let adminBookingsSessionCounter = 0;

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

export function resolveAdminBookingsSessionId(accessToken, user) {
  if (!accessToken || typeof accessToken !== 'string') {
    if (lastTokenFp !== null) {
      lastTokenFp = null;
      lastScopeFp = '';
      adminBookingsSessionCounter += 1;
    }
    return 0;
  }
  const tokenFp = fingerprintToken(accessToken);
  const scopeFp = fingerprintUserScope(user);
  if (tokenFp !== lastTokenFp || scopeFp !== lastScopeFp) {
    lastTokenFp = tokenFp;
    lastScopeFp = scopeFp;
    adminBookingsSessionCounter += 1;
  }
  return adminBookingsSessionCounter;
}

export const adminBookingsQueryKeys = {
  all: ['tv4-admin-bookings'],
  list: (params, sessionId = 0) => ['tv4-admin-bookings', 'list', sessionId, params],
  detail: (bookingId, sessionId = 0) => ['tv4-admin-bookings', 'detail', sessionId, bookingId],
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function normalizeUtcIso(value) {
  if (!value || typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return undefined;
  return new Date(timestamp).toISOString();
}

export function getBookingStatusMeta(status) {
  switch (status) {
    case 'CONFIRMED':
      return {
        label: 'Đã xác nhận',
        style: { color: 'var(--success-foreground)', borderColor: 'var(--success-foreground)' },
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

export function getRefundStatusMeta(refundStatus, method) {
  if (method === 'MANUAL_SIMULATED')
    return { ...getRefundStatusMeta(refundStatus), label: 'Đã hoàn tiền mô phỏng' };
  switch (refundStatus) {
    case 'PENDING':
      return {
        label: 'Đang hoàn tiền',
        style: { color: 'var(--warning-foreground)', borderColor: 'var(--warning-foreground)' },
      };
    case 'SUCCEEDED':
      return {
        label: 'Đã hoàn tiền',
        style: { color: 'var(--success-foreground)', borderColor: 'var(--success-foreground)' },
      };
    case 'FAILED':
      return {
        label: 'Hoàn tiền thất bại',
        style: { color: 'var(--destructive)', borderColor: 'var(--destructive)' },
      };
    case 'MANUAL_REVIEW':
      return {
        label: 'Cần đối soát thủ công',
        style: { color: 'var(--info-foreground)', borderColor: 'var(--info-foreground)' },
      };
    case 'NONE':
    default:
      return {
        label: 'Không có',
        style: { color: 'var(--muted-foreground)', borderColor: 'var(--border)' },
      };
  }
}

export function shouldRefreshOnCancelError(error) {
  return error?.status === 409;
}

export function hasAdminRole(user) {
  return (
    Array.isArray(user?.roles) &&
    user.roles.some((role) => typeof role === 'string' && role.trim().toLowerCase() === 'admin')
  );
}

export function getAdminBookingsErrorMessage(error) {
  if (!error) return 'Không thể tải dữ liệu vận hành đơn đặt vé.';

  switch (error.code) {
    case 'CANCELLATION_CUTOFF_PASSED':
      return 'Đã quá thời hạn cho phép hủy đơn trước giờ chiếu.';
    case 'TICKET_ALREADY_CHECKED_IN':
      return 'Không thể hủy vì đã có vé trong đơn được check-in.';
    case 'BOOKING_NOT_CANCELLABLE':
      return 'Đơn đặt vé hiện không ở trạng thái có thể hủy.';
    case 'REFUND_IN_PROGRESS':
      return 'Giao dịch hoàn tiền đang được xử lý. Hệ thống đã tải lại trạng thái mới nhất — vui lòng không gửi lặp lại.';
    case 'REFUND_REJECTED':
      return 'Yêu cầu hoàn tiền bị từ chối. Vui lòng kiểm tra đối soát trước khi thao tác tiếp.';
    case 'REFUND_STATE_CONFLICT':
      return 'Trạng thái hoàn tiền vừa thay đổi đồng thời. Hệ thống đã làm mới dữ liệu gốc; không tự gửi lại yêu cầu hủy.';
    default:
      break;
  }

  switch (error.status) {
    case 400:
      return 'Bộ lọc hoặc mã bookingId không hợp lệ.';
    case 401:
      return 'Vui lòng đăng nhập bằng tài khoản Quản lý cụm rạp hoặc Quản trị viên.';
    case 403:
      return 'Bạn không có quyền thực hiện thao tác này. Chỉ Quản trị viên mới được phép hủy đơn vận hành.';
    case 404:
      return 'Không tìm thấy đơn đặt vé hoặc bộ lọc rạp/suất chiếu nằm ngoài phạm vi cụm rạp phụ trách.';
    case 409:
      return 'Xung đột trạng thái đơn đặt vé. Đã làm mới dữ liệu mới nhất.';
    case 422:
      return 'Lý do hủy đơn không hợp lệ.';
    default:
      return 'Đã xảy ra lỗi khi kết nối máy chủ. Vui lòng thử lại sau.';
  }
}

export async function fetchManagerBookings(params, { accessToken, signal } = {}) {
  const query = new URLSearchParams();
  query.set('page', String(params.page ?? 1));
  query.set('pageSize', String(params.pageSize ?? 20));
  if (params.cinemaId) query.set('cinemaId', params.cinemaId);
  if (params.showtimeId) query.set('showtimeId', params.showtimeId);
  if (params.refundStatus) query.set('refundStatus', params.refundStatus);
  if (params.status) query.set('status', params.status);
  if (params.bookingCode) query.set('bookingCode', params.bookingCode.toUpperCase());
  const createdFrom = normalizeUtcIso(params.createdFrom);
  const createdTo = normalizeUtcIso(params.createdTo);
  if (createdFrom) query.set('createdFrom', createdFrom);
  if (createdTo) query.set('createdTo', createdTo);

  const payload = await apiRequest(`/manager/bookings?${query.toString()}`, {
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

export async function fetchManagerBookingDetail(bookingId, { accessToken, signal } = {}) {
  const payload = await apiRequest(`/manager/bookings/${encodeURIComponent(bookingId)}`, {
    accessToken,
    signal,
  });
  return payload?.data ?? null;
}

export async function adminCancelBooking(bookingId, { reason }, { accessToken, signal } = {}) {
  const payload = await apiRequest(`/admin/bookings/${encodeURIComponent(bookingId)}/cancel`, {
    method: 'POST',
    accessToken,
    body: { reason },
    signal,
  });
  return payload?.data ?? null;
}

export async function reviewRefund(bookingId, accessToken, body, signal) {
  const response = await apiRequest(
    '/admin/bookings/' + encodeURIComponent(bookingId) + '/refund-review',
    { accessToken, signal, ...(body && { method: 'POST', body }) },
  );
  return response.data;
}
