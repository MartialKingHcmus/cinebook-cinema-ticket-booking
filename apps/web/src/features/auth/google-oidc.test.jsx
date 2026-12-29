// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { AuthRuntimeContext } from './auth-runtime-context.jsx';
import { authErrorMessage } from './auth-errors.js';
import { googleOidcApi, validateGoogleAuthorizationUrl } from './google-oidc.api.js';
import {
  GoogleAccountLinkSection,
  GoogleCompletePage,
  GoogleSignInButton,
} from './google-oidc-pages.jsx';

function renderWithProviders(ui, { authValue, initialEntries = ['/'] } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const defaultAuth = {
    status: 'anonymous',
    isAuthenticated: false,
    user: null,
    accessToken: null,
    busy: false,
    error: null,
    refreshSession: vi.fn(async () => null),
    completeGoogleLogin: vi.fn(async () => ({ id: 'u1', roles: ['customer'] })),
    completeGoogleLink: vi.fn(async () => ({ linked: true, reauthenticate: true })),
    reconcileLostGoogleComplete: vi.fn(async () => ({ reconciled: false })),
    ...authValue,
  };
  return {
    auth: defaultAuth,
    ...render(
      <QueryClientProvider client={queryClient}>
        <AuthRuntimeContext.Provider value={defaultAuth}>
          <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
        </AuthRuntimeContext.Provider>
      </QueryClientProvider>,
    ),
  };
}

describe('EXT-02 Frontend Google OIDC functional integration (mocked, lightweight)', () => {
  const originalLocks = navigator.locks;
  const originalBc = globalThis.BroadcastChannel;

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'locks', { value: originalLocks, configurable: true });
    globalThis.BroadcastChannel = originalBc;
  });

  it('validates Google authorization URL strictly and rejects untrusted origins/ports/userinfo', () => {
    expect(
      validateGoogleAuthorizationUrl(
        'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=abc',
      ),
    ).toContain('https://accounts.google.com/o/oauth2/v2/auth');

    for (const bad of [
      'http://accounts.google.com/o/oauth2/v2/auth',
      'https://evil.example/o/oauth2/v2/auth',
      'https://accounts.google.com/other',
      'https://user:pass@accounts.google.com/o/oauth2/v2/auth',
      'https://accounts.google.com:8443/o/oauth2/v2/auth',
    ]) {
      expect(() => validateGoogleAuthorizationUrl(bad)).toThrow();
    }
  });

  it('hides GoogleSignInButton when capabilities disabled or fetch fails (fail closed)', async () => {
    vi.spyOn(googleOidcApi, 'getCapabilities').mockResolvedValue({
      enabled: false,
      signupEnabled: false,
      linkingEnabled: false,
    });
    const { container } = renderWithProviders(<GoogleSignInButton />);
    await waitFor(() => expect(googleOidcApi.getCapabilities).toHaveBeenCalledTimes(1));
    expect(container.textContent).toBe('');
  });

  it('initiates BIND then startLogin and fails closed if browser coordination is unavailable', async () => {
    vi.spyOn(googleOidcApi, 'getCapabilities').mockResolvedValue({
      enabled: true,
      signupEnabled: false,
      linkingEnabled: false,
    });
    const bindSpy = vi.spyOn(googleOidcApi, 'bind').mockResolvedValue({ bound: true });
    const startSpy = vi.spyOn(googleOidcApi, 'startLogin').mockResolvedValue({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
    });
    const redirectSpy = vi.fn();

    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    globalThis.BroadcastChannel = class {};
    const r1 = renderWithProviders(<GoogleSignInButton onRedirect={redirectSpy} />);
    const btn1 = await screen.findByRole('button', { name: /Tiếp tục với Google/i });
    fireEvent.click(btn1);
    expect((await screen.findByRole('alert')).textContent).toMatch(/đồng bộ phiên an toàn/i);
    expect(bindSpy).not.toHaveBeenCalled();
    r1.unmount();

    Object.defineProperty(navigator, 'locks', {
      value: { request: vi.fn((_n, _o, fn) => fn()) },
      configurable: true,
    });
    renderWithProviders(<GoogleSignInButton returnKey="MOVIES" onRedirect={redirectSpy} />);
    const btn2 = await screen.findByRole('button', { name: /Tiếp tục với Google/i });
    fireEvent.click(btn2);
    await waitFor(() => expect(redirectSpy).toHaveBeenCalledTimes(1));
    expect(bindSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledWith('MOVIES');
  });

  it('shows LINK section only for pure customer when linkingEnabled and initiates password-reauth LINK', async () => {
    vi.spyOn(googleOidcApi, 'getCapabilities').mockResolvedValue({
      enabled: true,
      signupEnabled: false,
      linkingEnabled: true,
    });
    const bindSpy = vi.spyOn(googleOidcApi, 'bind').mockResolvedValue({ bound: true });
    const linkSpy = vi.spyOn(googleOidcApi, 'startLink').mockResolvedValue({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s2',
    });
    const redirectSpy = vi.fn();

    const rAdmin = renderWithProviders(<GoogleAccountLinkSection onRedirect={redirectSpy} />, {
      authValue: {
        status: 'authenticated',
        isAuthenticated: true,
        user: { id: 'a1', roles: ['admin'] },
        accessToken: 'tok-admin',
      },
    });
    expect(rAdmin.container.textContent).toBe('');
    rAdmin.unmount();

    Object.defineProperty(navigator, 'locks', {
      value: { request: vi.fn((_n, _o, fn) => fn()) },
      configurable: true,
    });
    globalThis.BroadcastChannel = class {};
    renderWithProviders(<GoogleAccountLinkSection onRedirect={redirectSpy} />, {
      authValue: {
        status: 'authenticated',
        isAuthenticated: true,
        user: { id: 'c1', roles: ['customer'] },
        accessToken: 'tok-cust',
      },
    });
    const pwInput = await screen.findByLabelText(/Xác nhận mật khẩu hiện tại/i);
    fireEvent.change(pwInput, { target: { value: 'SecretPass#123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Liên kết Google' }));
    await waitFor(() => expect(redirectSpy).toHaveBeenCalledTimes(1));
    expect(bindSpy).toHaveBeenCalledWith({ accessToken: 'tok-cust' });
    expect(linkSpy).toHaveBeenCalledWith('SecretPass#123', 'tok-cust');
  });

  it('previews read-only, restores LINK once on 401 AUTH_REQUIRED, handles lost ACK without replay', async () => {
    Object.defineProperty(navigator, 'locks', {
      value: { request: vi.fn((_n, _o, fn) => fn()) },
      configurable: true,
    });
    globalThis.BroadcastChannel = class {};

    const err401 = Object.assign(new Error('auth required'), {
      status: 401,
      code: 'AUTH_REQUIRED',
    });
    const previewSpy = vi
      .spyOn(googleOidcApi, 'preview')
      .mockRejectedValueOnce(err401)
      .mockResolvedValueOnce({
        step: 'SIGN_IN',
        confirmationId: '11111111-1111-4111-8111-111111111111',
        maskedAccount: 'us***@g***.com',
        returnKey: 'HOME',
        expiresIn: 60,
      });
    const completeLogin = vi.fn().mockRejectedValue(Object.assign(new Error('net'), { status: 0 }));
    const refreshSession = vi.fn().mockResolvedValue('restored-token');
    const reconcile = vi.fn().mockResolvedValue({ reconciled: true });

    renderWithProviders(
      <Routes>
        <Route path="/auth/google/complete" element={<GoogleCompletePage />} />
        <Route path="/" element={<div>HOME_OK</div>} />
      </Routes>,
      {
        initialEntries: ['/auth/google/complete'],
        authValue: {
          refreshSession,
          completeGoogleLogin: completeLogin,
          reconcileLostGoogleComplete: reconcile,
        },
      },
    );

    expect((await screen.findByText('us***@g***.com')).textContent).toBe('us***@g***.com');
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(previewSpy).toHaveBeenCalledTimes(2);
    expect(completeLogin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đăng nhập' }));
    expect((await screen.findByText(/thay vì gửi lại/i)).textContent).toMatch(/thay vì gửi lại/i);
    expect(completeLogin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra phiên hiện tại' }));
    await waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    expect(completeLogin).toHaveBeenCalledTimes(1);
    expect((await screen.findByText('HOME_OK')).textContent).toBe('HOME_OK');
  });

  it('maps OIDC_UNAVAILABLE (503) to a safe Vietnamese message without exposing raw details', () => {
    const msg = authErrorMessage({
      code: 'OIDC_UNAVAILABLE',
      status: 503,
      message: 'google client_secret=secret_should_not_leak',
    });
    expect(msg).toBe('Đăng nhập Google hiện tạm thời không khả dụng. Vui lòng thử lại sau.');
    expect(msg).not.toMatch(/client_secret|secret_should_not_leak/);
  });

  it('supports CREATE first-time customer signup confirmation on GoogleCompletePage', async () => {
    Object.defineProperty(navigator, 'locks', {
      value: { request: vi.fn((_n, _o, fn) => fn()) },
      configurable: true,
    });
    globalThis.BroadcastChannel = class {};

    vi.spyOn(googleOidcApi, 'preview').mockResolvedValueOnce({
      step: 'CREATE',
      confirmationId: '22222222-2222-4222-8222-222222222222',
      maskedAccount: 'ne***@g***.com',
      returnKey: 'MOVIES',
      expiresIn: 60,
    });
    const completeGoogleLogin = vi.fn().mockResolvedValue({ id: 'u-new', roles: ['customer'] });

    renderWithProviders(
      <Routes>
        <Route path="/auth/google/complete" element={<GoogleCompletePage />} />
        <Route path="/movies" element={<div>MOVIES_OK</div>} />
      </Routes>,
      {
        initialEntries: ['/auth/google/complete'],
        authValue: { completeGoogleLogin },
      },
    );

    expect((await screen.findByText('ne***@g***.com')).textContent).toBe('ne***@g***.com');
    expect(screen.getByText(/Tài khoản Google này chưa được đăng ký trên Cinebook/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận tạo tài khoản và đăng nhập' }));
    await waitFor(() =>
      expect(completeGoogleLogin).toHaveBeenCalledWith({
        confirmationId: '22222222-2222-4222-8222-222222222222',
      }),
    );
    expect((await screen.findByText('MOVIES_OK')).textContent).toBe('MOVIES_OK');
  });

  it('shows linking helper note under Google button and renders OIDC_NOT_ALLOWED with high-contrast text-destructive alert', async () => {
    vi.spyOn(googleOidcApi, 'getCapabilities').mockResolvedValueOnce({
      enabled: true,
      signupEnabled: false,
      linkingEnabled: true,
    });
    const rBtn = renderWithProviders(<GoogleSignInButton />);
    expect(
      await screen.findByText('Áp dụng cho tài khoản khách hàng đã liên kết Google trong Hồ sơ.'),
    ).toBeTruthy();
    rBtn.unmount();

    vi.spyOn(googleOidcApi, 'getCapabilities').mockResolvedValueOnce({
      enabled: true,
      signupEnabled: true,
      linkingEnabled: true,
    });
    const rBtnSignup = renderWithProviders(<GoogleSignInButton />);
    expect(
      await screen.findByText(
        'Hỗ trợ tạo tài khoản khách hàng mới hoặc đăng nhập bằng tài khoản Google đã liên kết.',
      ),
    ).toBeTruthy();
    rBtnSignup.unmount();

    vi.spyOn(googleOidcApi, 'preview').mockRejectedValueOnce(
      Object.assign(new Error('not allowed'), { status: 403, code: 'OIDC_NOT_ALLOWED' }),
    );
    renderWithProviders(
      <Routes>
        <Route path="/auth/google/complete" element={<GoogleCompletePage />} />
      </Routes>,
      { initialEntries: ['/auth/google/complete'] },
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Không thể đăng nhập bằng Google với tài khoản này. Nếu chưa liên kết, vui lòng đăng nhập bằng email & mật khẩu rồi vào mục Hồ sơ để liên kết tài khoản Google.',
    );
    expect(alert.className).toContain('text-destructive');
    expect(alert.className).not.toContain('text-destructive-foreground');
  });
});
