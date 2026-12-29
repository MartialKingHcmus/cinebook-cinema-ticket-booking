import { describe, expect, it } from 'vitest';
import { authErrorMessage } from './auth-errors.js';

describe('Auth error copy', () => {
  it('shows Retry-After seconds without retrying the request', () => {
    expect(authErrorMessage({ code: 'RATE_LIMITED', retryAfter: '45' }, 0)).toBe(
      'Bạn thao tác quá nhanh. Hãy thử lại sau 45 giây.',
    );
  });

  it('supports an HTTP-date Retry-After value', () => {
    expect(
      authErrorMessage({ code: 'RATE_LIMITED', retryAfter: 'Thu, 01 Jan 1970 00:01:00 GMT' }, 0),
    ).toBe('Bạn thao tác quá nhanh. Hãy thử lại sau 1 phút.');
  });

  it('falls back safely for an invalid Retry-After and explains the last active admin guard', () => {
    expect(authErrorMessage({ code: 'RATE_LIMITED', retryAfter: 'soon' })).toBe(
      'Bạn thao tác quá nhanh. Hãy thử lại sau ít phút.',
    );
    expect(authErrorMessage({ code: 'LAST_ADMIN_REQUIRED' })).toContain(
      'quản trị viên đang hoạt động cuối cùng',
    );
    expect(authErrorMessage({ code: 'OIDC_RESTART_REQUIRED' })).toContain('hết hạn');
    expect(authErrorMessage({ code: 'OIDC_DISABLED' })).toContain('đang tắt');
  });

  it('explains OIDC_NOT_ALLOWED neutrally with linking instructions', () => {
    expect(authErrorMessage({ code: 'OIDC_NOT_ALLOWED' })).toBe(
      'Không thể đăng nhập bằng Google với tài khoản này. Nếu chưa liên kết, vui lòng đăng nhập bằng email & mật khẩu rồi vào mục Hồ sơ để liên kết tài khoản Google.',
    );
  });

  it('explains OIDC_NOT_ALLOWED neutrally with linking instructions', () => {
    expect(authErrorMessage({ code: 'OIDC_NOT_ALLOWED' })).toBe(
      'Không thể đăng nhập bằng Google với tài khoản này. Nếu chưa liên kết, vui lòng đăng nhập bằng email & mật khẩu rồi vào mục Hồ sơ để liên kết tài khoản Google.',
    );
  });
});
