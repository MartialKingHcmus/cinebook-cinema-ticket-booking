const AUTH_MESSAGES = {
  INVALID_CREDENTIALS: 'Email hoặc mật khẩu không chính xác.',
  EMAIL_NOT_VERIFIED: 'Email chưa được xác thực. Hãy kiểm tra hộp thư hoặc gửi lại email xác thực.',
  ACCOUNT_LOCKED: 'Tài khoản đang bị khóa. Liên hệ quản trị viên để được hỗ trợ.',
  EMAIL_ALREADY_REGISTERED: 'Email này đã được đăng ký.',
  NOTIFICATION_UNAVAILABLE: 'Email chưa thể được gửi lúc này. Tài khoản chưa được xác thực.',
  OIDC_UNAVAILABLE: 'Đăng nhập Google hiện tạm thời không khả dụng. Vui lòng thử lại sau.',
  OIDC_NOT_ALLOWED:
    'Tài khoản Google này chưa đủ điều kiện hoặc chưa được liên kết. Nếu email đã có tài khoản Cinebook, hãy đăng nhập bằng email và mật khẩu để liên kết trong Hồ sơ.',
  OIDC_RESTART_REQUIRED:
    'Phiên xác thực Google đã hết hạn hoặc bị gián đoạn. Vui lòng thử đăng nhập lại.',
  OIDC_CONFIG_CHANGED: 'Cấu hình đăng nhập Google vừa được cập nhật. Vui lòng thử lại.',
  OIDC_EXPIRED: 'Phiên xác thực Google đã hết hạn. Vui lòng thử lại.',
  OIDC_DISABLED: 'Đăng nhập Google hiện đang tắt.',
  UNAUTHENTICATED: 'Phiên đăng nhập không còn hợp lệ. Hãy đăng nhập lại.',
  INVALID_TOKEN: 'Liên kết không hợp lệ hoặc đã được sử dụng.',
  TOKEN_EXPIRED: 'Liên kết đã hết hạn. Hãy yêu cầu gửi liên kết mới.',
  TOKEN_ALREADY_USED: 'Liên kết này đã được sử dụng.',
  INVALID_REFRESH_TOKEN: 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.',
  REFRESH_REUSE_DETECTED: 'Phiên đăng nhập không còn an toàn. Hãy đăng nhập lại.',
  INVALID_ORIGIN: 'Yêu cầu không được chấp nhận từ nguồn hiện tại.',
  LAST_ADMIN_REQUIRED:
    'Không thể thực hiện thay đổi này vì sẽ loại bỏ quản trị viên đang hoạt động cuối cùng.',
  ROLE_ASSIGNMENT_MISMATCH: 'Vai trò không khớp với phân công cụm rạp.',
  REFERENCE_INVALID: 'Một hoặc nhiều cụm rạp không tồn tại.',
  RESOURCE_NOT_FOUND: 'Không tìm thấy người dùng.',
};

function retryAfterText(value, now) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const raw = value.trim();
  const seconds = /^\d+$/.test(raw)
    ? Number(raw)
    : Math.max(0, Math.ceil((Date.parse(raw) - now) / 1000));
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds <= 1) return 'vài giây';
  if (seconds < 60) return `${seconds} giây`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} phút`;
}

export function authErrorMessage(error, now = Date.now()) {
  if (error?.code === 'RATE_LIMITED') {
    const wait = retryAfterText(error.retryAfter, now);
    return wait
      ? `Bạn thao tác quá nhanh. Hãy thử lại sau ${wait}.`
      : AUTH_MESSAGES.RATE_LIMITED || 'Bạn thao tác quá nhanh. Hãy thử lại sau ít phút.';
  }
  if (error?.code && AUTH_MESSAGES[error.code]) return AUTH_MESSAGES[error.code];
  if (error?.status >= 500 || error?.status === 0) {
    return 'Dịch vụ đang tạm thời không khả dụng. Vui lòng thử lại sau.';
  }
  return error?.message || 'Yêu cầu chưa hoàn tất. Vui lòng kiểm tra thông tin và thử lại.';
}

export function applyValidationErrors(error, setError) {
  if (error?.code !== 'VALIDATION_ERROR' || !Array.isArray(error.details)) return false;
  for (const detail of error.details) {
    if (typeof detail.path === 'string' && typeof detail.issue === 'string') {
      const field = detail.path.split('.').at(-1);
      if (field) setError(field, { type: 'server', message: detail.issue });
    }
  }
  return true;
}
