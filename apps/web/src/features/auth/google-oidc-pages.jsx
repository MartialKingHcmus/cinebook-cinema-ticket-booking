import { useEffect, useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../../components/ui/button.jsx';
import { LoadingState } from '../../components/async-state.jsx';
import { useAuthRuntime } from './auth-runtime-context.jsx';
import { authErrorMessage } from './auth-errors.js';
import { RETURN_PATH_BY_KEY, googleOidcApi } from './google-oidc.api.js';

function OidcErrorAlert({ id, message }) {
  if (!message) return null;
  return (
    <div
      id={id}
      role="alert"
      className="flex items-start gap-2 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

function isBrowserCoordinationSupported() {
  return (
    typeof globalThis.navigator?.locks?.request === 'function' &&
    typeof globalThis.BroadcastChannel === 'function'
  );
}

function defaultRedirect(url) {
  window.location.assign(url);
}

export function GoogleSignInButton({ returnKey = 'HOME', onRedirect = defaultRedirect }) {
  const auth = useAuthRuntime();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const startedRef = useRef(false);

  const capabilitiesQuery = useQuery({
    queryKey: ['auth', 'google-capabilities'],
    queryFn: ({ signal }) => googleOidcApi.getCapabilities({ signal }),
    staleTime: 60_000,
    retry: false,
  });

  if (!capabilitiesQuery.data?.enabled || auth.status === 'coordination-unavailable') {
    return null;
  }

  const handleClick = async () => {
    if (busy || startedRef.current) return;
    if (!isBrowserCoordinationSupported()) {
      setMessage('Trình duyệt không hỗ trợ đồng bộ phiên an toàn cho đăng nhập Google.');
      return;
    }
    startedRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await googleOidcApi.bind();
      const { authorizationUrl } = await googleOidcApi.startLogin(returnKey);
      onRedirect(authorizationUrl);
    } catch (error) {
      startedRef.current = false;
      setBusy(false);
      setMessage(authErrorMessage(error));
    }
  };

  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="secondary"
        disabled={busy || auth.busy}
        aria-busy={busy}
        onClick={handleClick}
      >
        {busy ? 'Đang chuyển tới Google…' : 'Tiếp tục với Google'}
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        {capabilitiesQuery.data?.signupEnabled
          ? 'Hỗ trợ tạo tài khoản khách hàng mới hoặc đăng nhập bằng tài khoản Google đã liên kết.'
          : 'Áp dụng cho tài khoản khách hàng đã liên kết Google trong Hồ sơ.'}
      </p>
      <OidcErrorAlert message={message} />
    </div>
  );
}

export function GoogleAccountLinkSection({ onRedirect = defaultRedirect }) {
  const auth = useAuthRuntime();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const startedRef = useRef(false);

  const isPureCustomer =
    Array.isArray(auth.user?.roles) &&
    auth.user.roles.length === 1 &&
    auth.user.roles[0] === 'customer';

  const capabilitiesQuery = useQuery({
    queryKey: ['auth', 'google-capabilities'],
    queryFn: ({ signal }) => googleOidcApi.getCapabilities({ signal }),
    staleTime: 60_000,
    retry: false,
    enabled: isPureCustomer,
  });

  if (
    !isPureCustomer ||
    !capabilitiesQuery.data?.enabled ||
    !capabilitiesQuery.data?.linkingEnabled ||
    auth.status === 'coordination-unavailable'
  ) {
    return null;
  }

  const handleLink = async (event) => {
    event.preventDefault();
    if (busy || startedRef.current) return;
    if (!password) {
      setMessage('Vui lòng nhập mật khẩu hiện tại để xác thực lại.');
      return;
    }
    if (!isBrowserCoordinationSupported()) {
      setMessage('Trình duyệt không hỗ trợ đồng bộ phiên an toàn để liên kết Google.');
      return;
    }
    startedRef.current = true;
    setBusy(true);
    setMessage(null);
    const submittedPassword = password;
    setPassword('');
    try {
      await googleOidcApi.bind({ accessToken: auth.accessToken });
      const { authorizationUrl } = await googleOidcApi.startLink(
        submittedPassword,
        auth.accessToken,
      );
      onRedirect(authorizationUrl);
    } catch (error) {
      startedRef.current = false;
      setBusy(false);
      setMessage(authErrorMessage(error));
    }
  };

  return (
    <section className="mt-6 border-t border-border pt-5">
      <h2 className="text-base font-semibold text-foreground">Liên kết tài khoản Google</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Sau khi liên kết thành công, mọi phiên hiện tại sẽ bị thu hồi và bạn cần đăng nhập lại.
      </p>
      <form className="mt-3 grid gap-3" onSubmit={handleLink} noValidate aria-busy={busy}>
        <label htmlFor="google-link-password" className="text-sm font-semibold text-foreground">
          Xác nhận mật khẩu hiện tại
        </label>
        <input
          id="google-link-password"
          type="password"
          autoComplete="current-password"
          aria-invalid={message ? 'true' : 'false'}
          aria-describedby={message ? 'google-link-error' : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="min-h-11 rounded-control border border-border bg-background px-3 text-foreground"
        />
        <OidcErrorAlert id="google-link-error" message={message} />
        <Button type="submit" variant="secondary" disabled={busy}>
          {busy ? 'Đang mở xác thực Google…' : 'Liên kết Google'}
        </Button>
      </form>
    </section>
  );
}

export function GoogleCompletePage() {
  const auth = useAuthRuntime();
  const navigate = useNavigate();
  const loadedRef = useRef(false);
  const restoredOnceRef = useRef(false);
  const actionRef = useRef(false);
  const [phase, setPhase] = useState('loading');
  const [previewData, setPreviewData] = useState(null);
  const [message, setMessage] = useState(null);
  const [lostAck, setLostAck] = useState(false);

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;

    const loadPreview = async (tokenOverride) => {
      try {
        const result = await googleOidcApi.preview(tokenOverride ?? auth.accessToken);
        if (result.step === 'CANCELLED') {
          setPhase('cancelled');
          setMessage('Bạn đã hủy xác thực Google.');
          return;
        }
        setPreviewData(result);
        setPhase('ready');
      } catch (error) {
        if (error?.status === 401 && error?.code === 'AUTH_REQUIRED' && !restoredOnceRef.current) {
          restoredOnceRef.current = true;
          try {
            const refreshedToken = await auth.refreshSession({ force: true });
            if (refreshedToken) {
              await loadPreview(refreshedToken);
              return;
            }
          } catch {
            // Fall through to safe error state.
          }
        }
        setPhase('error');
        setMessage(authErrorMessage(error));
      }
    };

    void loadPreview();
  }, [auth]);

  const handleConfirm = async () => {
    if (!previewData || actionRef.current) return;
    if (!isBrowserCoordinationSupported()) {
      setMessage('Trình duyệt không hỗ trợ đồng bộ phiên an toàn.');
      return;
    }
    actionRef.current = true;
    setPhase('submitting');
    setMessage(null);
    try {
      if (previewData.step === 'CONFIRM_LINK') {
        const result = await auth.completeGoogleLink({
          confirmationId: previewData.confirmationId,
        });
        if (!result) return;
        setPhase('linked');
        setMessage('Đã liên kết tài khoản Google. Vui lòng đăng nhập lại.');
        return;
      }
      const user = await auth.completeGoogleLogin({
        confirmationId: previewData.confirmationId,
      });
      if (!user) return;
      navigate(RETURN_PATH_BY_KEY[previewData.returnKey] ?? '/', { replace: true });
    } catch (error) {
      if (error?.status === 0 || error?.name === 'TypeError') {
        setLostAck(true);
        setPhase('lost-ack');
        setMessage('Không nhận được phản hồi xác nhận. Kiểm tra trạng thái phiên thay vì gửi lại.');
        return;
      }
      actionRef.current = false;
      setPhase('error');
      setMessage(authErrorMessage(error));
    }
  };

  const handleCancel = async () => {
    if (actionRef.current) return;
    actionRef.current = true;
    setPhase('cancelling');
    try {
      await googleOidcApi.cancel(previewData?.confirmationId ?? null, auth.accessToken);
    } catch {
      // Best-effort cancellation; server TTL handles expiry.
    }
    navigate('/login', { replace: true });
  };

  const handleReconcile = async () => {
    setPhase('loading');
    const result = await auth.reconcileLostGoogleComplete();
    if (result.reconciled) {
      navigate(RETURN_PATH_BY_KEY[previewData?.returnKey] ?? '/profile', { replace: true });
      return;
    }
    setPhase('error');
    setMessage('Chưa xác định được phiên đăng nhập mới. Vui lòng đăng nhập lại.');
  };

  return (
    <div className="flex min-h-[calc(100dvh-14rem)] w-full items-center justify-center py-6">
      <section className="mx-auto w-full max-w-xl rounded-card border border-border bg-surface p-6 shadow-card sm:p-8">
        <h1 className="text-2xl font-bold text-foreground">Hoàn tất xác thực Google</h1>
        <div className="mt-5">
          {phase === 'loading' ? <LoadingState label="Đang kiểm tra kết quả xác thực…" /> : null}
          {phase === 'ready' && previewData ? (
            <div className="grid gap-4">
              <p className="text-sm text-foreground" role="status">
                Tài khoản Google: <strong>{previewData.maskedAccount}</strong>
              </p>
              {previewData.step === 'CONFIRM_LINK' ? (
                <p className="text-sm text-muted-foreground">
                  Xác nhận liên kết tài khoản này. Mọi phiên đang mở sẽ bị thu hồi và bạn cần đăng
                  nhập lại.
                </p>
              ) : previewData.step === 'CREATE' ? (
                <p className="text-sm text-muted-foreground">
                  Tài khoản Google này chưa được đăng ký trên Cinebook. Xác nhận tạo tài khoản khách
                  hàng mới bằng email Google này và đăng nhập ngay.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">Xác nhận đăng nhập vào Cinebook.</p>
              )}
              <div className="flex flex-wrap gap-3">
                <Button type="button" onClick={handleConfirm}>
                  {previewData.step === 'CONFIRM_LINK'
                    ? 'Xác nhận liên kết'
                    : previewData.step === 'CREATE'
                      ? 'Xác nhận tạo tài khoản và đăng nhập'
                      : 'Xác nhận đăng nhập'}
                </Button>
                <Button type="button" variant="secondary" onClick={handleCancel}>
                  Hủy
                </Button>
              </div>
            </div>
          ) : null}
          {phase === 'submitting' ? <LoadingState label="Đang hoàn tất…" /> : null}
          {phase === 'cancelling' ? <LoadingState label="Đang hủy…" /> : null}
          {phase === 'linked' ? (
            <div className="grid gap-3">
              <p className="text-sm text-foreground" role="status">
                {message}
              </p>
              <Button type="button" onClick={() => navigate('/login', { replace: true })}>
                Đăng nhập lại
              </Button>
            </div>
          ) : null}
          {phase === 'lost-ack' && lostAck ? (
            <div className="grid gap-3">
              <OidcErrorAlert message={message} />
              <Button type="button" variant="secondary" onClick={handleReconcile}>
                Kiểm tra phiên hiện tại
              </Button>
            </div>
          ) : null}
          {phase === 'cancelled' || phase === 'error' ? (
            <div className="grid gap-3">
              {phase === 'error' ? (
                <OidcErrorAlert message={message} />
              ) : (
                <p className="text-sm text-foreground" role="status">
                  {message}
                </p>
              )}
              <Button
                type="button"
                variant="secondary"
                onClick={() => navigate('/login', { replace: true })}
              >
                Quay lại đăng nhập
              </Button>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
