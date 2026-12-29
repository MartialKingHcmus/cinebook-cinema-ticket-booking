import { formatVietnamClock } from '../../lib/format.js';
import { z } from 'zod';
import { apiRequest } from '../../lib/api-client.js';

export const ATTENDEE_STATUS_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái vé' },
  { value: 'VALID', label: 'Chưa check-in' },
  { value: 'CHECKED_IN', label: 'Đã check-in' },
  { value: 'CANCELLED', label: 'Đã hủy' },
];

export const showtimeIdSchema = z.string().trim().uuid('ID suất chiếu phải là UUID hợp lệ.');

export const staffCheckInSchema = z.object({
  showtimeId: showtimeIdSchema,
  qrToken: z
    .string()
    .trim()
    .min(1, 'Vui lòng nhập hoặc quét mã QR trên vé.')
    .max(200, 'Mã QR không được vượt quá 200 ký tự.'),
});

let lastTokenFp = null;
let lastScopeFp = '';
let staffSessionCounter = 0;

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

export function resolveStaffSessionId(accessToken, user) {
  if (!accessToken || typeof accessToken !== 'string') {
    if (lastTokenFp !== null) {
      lastTokenFp = null;
      lastScopeFp = '';
      staffSessionCounter += 1;
    }
    return 0;
  }
  const tokenFp = fingerprintToken(accessToken);
  const scopeFp = fingerprintUserScope(user);
  if (tokenFp !== lastTokenFp || scopeFp !== lastScopeFp) {
    lastTokenFp = tokenFp;
    lastScopeFp = scopeFp;
    staffSessionCounter += 1;
  }
  return staffSessionCounter;
}

export const staffCheckInQueryKeys = {
  all: ['tv4-staff-check-in'],
  attendees: (showtimeId, params, sessionId = 0) => [
    'tv4-staff-check-in',
    'attendees',
    showtimeId,
    sessionId,
    params,
  ],
};

export function getTicketStatusMeta(status) {
  switch (status) {
    case 'VALID':
      return {
        label: 'Chưa check-in',
        style: { color: 'var(--success-foreground)', borderColor: 'var(--success-foreground)' },
      };
    case 'CHECKED_IN':
      return {
        label: 'Đã check-in',
        style: { color: 'var(--info-foreground)', borderColor: 'var(--info-foreground)' },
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

export function getStaffCheckInErrorInfo(error) {
  if (!error) {
    return {
      title: 'Không thể xử lý yêu cầu',
      message: 'Vui lòng thử lại sau.',
    };
  }

  if (error.code === 'QR_SIGNING_UNAVAILABLE' || error.status === 503) {
    return {
      title: 'Hệ thống xác thực QR tạm ngưng',
      message: 'Không thể xác minh chữ ký mã QR lúc này. Vui lòng thử lại sau ít phút.',
    };
  }

  switch (error.code) {
    case 'TICKET_ALREADY_USED':
      return {
        title: 'Vé đã được sử dụng',
        message: 'Vé này đã check-in trước đó. Không thể check-in lần thứ hai.',
      };
    case 'TICKET_CANCELLED':
      return {
        title: 'Vé đã bị hủy',
        message: 'Đơn đặt vé hoặc vé này đã bị hủy nên không hợp lệ để vào phòng chiếu.',
      };
    case 'REFUND_IN_PROGRESS':
      return {
        title: 'Đơn đang trong quá trình hoàn tiền',
        message: 'Không thể check-in khi giao dịch hoàn tiền đang được xử lý.',
      };
    case 'CHECKIN_WINDOW_CLOSED':
      return {
        title: 'Ngoài khung giờ check-in',
        message: 'Suất chiếu chưa mở check-in hoặc đã quá thời hạn check-in cho phép.',
      };
    case 'TICKET_WRONG_SHOWTIME':
      return {
        title: 'Vé không thuộc suất chiếu này',
        message: error.details?.targetShowtimeId
          ? 'Mã QR thuộc về một suất chiếu khác trong cụm rạp của bạn. Nhấn nút bên dưới để chuyển nhanh sang suất chiếu hợp lệ.'
          : 'Mã QR thuộc về một suất chiếu khác. Vui lòng kiểm tra lại suất chiếu đang soát vé.',
        targetShowtimeId:
          typeof error.details?.targetShowtimeId === 'string'
            ? error.details.targetShowtimeId
            : null,
      };
    case 'SHOWTIME_NOT_FOUND':
      return {
        title: 'Không tìm thấy suất chiếu',
        message: 'Suất chiếu không tồn tại hoặc không nằm trong phạm vi cụm rạp được phân công.',
      };
    case 'BOOKING_NOT_CONFIRMED':
      return {
        title: 'Đơn đặt vé chưa được xác nhận',
        message: 'Đơn đặt vé chưa hoàn tất xác nhận thanh toán nên không thể check-in.',
      };
    default:
      break;
  }

  switch (error.status) {
    case 400:
      return {
        title: 'Dữ liệu không đúng định dạng',
        message: 'Vui lòng kiểm tra lại ID suất chiếu và bộ lọc tìm kiếm.',
      };
    case 401:
      return {
        title: 'Chưa đăng nhập',
        message: 'Vui lòng đăng nhập bằng tài khoản nhân viên rạp để thực hiện thao tác này.',
      };
    case 403:
      return {
        title: 'Không có quyền thực hiện thao tác',
        message: 'Tài khoản hiện tại không có vai trò phù hợp để thực hiện thao tác soát vé.',
      };
    case 404:
      return {
        title: 'Không tìm thấy dữ liệu',
        message: 'Không tìm thấy suất chiếu hoặc vé tương ứng.',
      };
    case 409:
      return {
        title: 'Trạng thái vé xung đột',
        message: error.message || 'Vé không thể check-in ở trạng thái hiện tại.',
      };
    case 422:
      return {
        title: 'Không hợp lệ để check-in',
        message:
          error.message || 'Mã QR không khớp suất chiếu hoặc suất chiếu ngoài khung giờ check-in.',
      };
    default:
      return {
        title: 'Đã xảy ra lỗi',
        message: error.message || 'Không thể hoàn tất yêu cầu check-in.',
      };
  }
}

export async function fetchShowtimeAttendees(showtimeId, params, { accessToken, signal } = {}) {
  const query = new URLSearchParams();
  query.set('page', String(params.page ?? 1));
  query.set('pageSize', String(params.pageSize ?? 20));
  if (params.q) query.set('q', params.q);
  if (params.status) query.set('status', params.status);

  const payload = await apiRequest(
    `/staff/showtimes/${encodeURIComponent(showtimeId)}/attendees?${query.toString()}`,
    { accessToken, signal },
  );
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

export const CHECKIN_LEAD_MINUTES = 60;

export function getShowtimeCheckInWindow(startAt, endAt, nowMs = Date.now()) {
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return null;
  }
  const windowStartMs = startMs - CHECKIN_LEAD_MINUTES * 60_000;

  let state = 'UPCOMING';
  let statusLabel = 'Chưa mở soát vé';
  if (nowMs >= windowStartMs && nowMs <= endMs) {
    state = 'OPEN';
    statusLabel = 'Đang mở soát vé';
  } else if (nowMs > endMs) {
    state = 'CLOSED';
    statusLabel = 'Đã đóng soát vé';
  }

  return {
    windowStartAt: new Date(windowStartMs).toISOString(),
    windowEndAt: new Date(endMs).toISOString(),
    rangeLabel: `${formatVietnamClock(windowStartMs)} – ${formatVietnamClock(endMs)}`,
    state,
    statusLabel,
  };
}
export async function verifyStaffTicket({ showtimeId, qrToken }, { accessToken, signal } = {}) {
  const payload = await apiRequest('/staff/check-ins/verify', {
    method: 'POST',
    accessToken,
    body: { showtimeId, qrToken },
    signal,
  });
  return payload?.data ?? null;
}

export async function submitStaffCheckIn({ showtimeId, qrToken }, { accessToken, signal } = {}) {
  const payload = await apiRequest('/staff/check-ins', {
    method: 'POST',
    accessToken,
    body: { showtimeId, qrToken },
    signal,
  });
  return payload?.data ?? null;
}

export async function fetchStaffShowtimePickerData({ signal } = {}) {
  const [onSaleRes, startedRes, moviesRes, cinemasRes] = await Promise.all([
    apiRequest('/showtimes?status=on_sale&page=1&pageSize=50', { signal }),
    apiRequest('/showtimes?status=started&page=1&pageSize=50', { signal }).catch(() => ({
      data: [],
    })),
    apiRequest('/movies?page=1&pageSize=50', { signal }),
    apiRequest('/cinemas?page=1&pageSize=50', { signal }),
  ]);

  const cinemas = Array.isArray(cinemasRes?.data) ? cinemasRes.data : [];
  const roomEntries = await Promise.all(
    cinemas.map(async (cinema) => {
      try {
        const res = await apiRequest(`/cinemas/${encodeURIComponent(cinema.id)}/rooms`, {
          signal,
        });
        return Array.isArray(res?.data) ? res.data : [];
      } catch {
        return [];
      }
    }),
  );

  const movieMap = new Map(
    (Array.isArray(moviesRes?.data) ? moviesRes.data : []).map((m) => [m.id, m]),
  );
  const cinemaMap = new Map(cinemas.map((c) => [c.id, c]));
  const roomMap = new Map(roomEntries.flat().map((r) => [r.id, r]));

  const combined = [
    ...(Array.isArray(startedRes?.data) ? startedRes.data : []),
    ...(Array.isArray(onSaleRes?.data) ? onSaleRes.data : []),
  ];
  const seen = new Set();
  const items = [];
  for (const st of combined) {
    if (!st?.id || seen.has(st.id)) continue;
    seen.add(st.id);
    const movie = movieMap.get(st.movieId);
    const cinema = cinemaMap.get(st.cinemaId);
    const room = roomMap.get(st.roomId);
    items.push({
      id: st.id,
      movieId: st.movieId,
      movieTitle: movie?.title || `Phim ${String(st.movieId).slice(0, 8)}`,
      moviePosterUrl: movie?.posterUrl || null,
      movieAgeRating: movie?.ageRating || null,
      cinemaId: st.cinemaId,
      cinemaName: cinema?.name || `Rạp ${String(st.cinemaId).slice(0, 8)}`,
      roomId: st.roomId,
      roomName: room?.name || `Phòng ${String(st.roomId).slice(0, 8)}`,
      format: st.format || '2D',
      startAt: st.startAt,
      endAt: st.endAt,
      status: st.status,
    });
  }

  items.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  return items;
}
