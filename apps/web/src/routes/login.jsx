import { useState } from 'react';
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail, Ticket } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { navigationFor } from '../app/navigation.js';
import { authErrorMessage } from '../features/auth/auth-errors.js';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';
import { GoogleSignInButton } from '../features/auth/google-oidc-pages.jsx';
import { Button } from '../components/ui/button.jsx';
import { LoginScene } from './tet.jsx';

export function LoginPage() {
  const { login } = useAuthRuntime();
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const user = await login({ email: email.trim(), password });
      if (!user) return;
      const from = location.state?.from;
      const target =
        typeof from === 'string' && from.startsWith('/') && !from.startsWith('//')
          ? from
          : navigationFor(user).home;
      navigate(target, { replace: true });
    } catch (reason) {
      if (reason?.status === 409 && reason?.code === 'OIDC_RESTART_REQUIRED') {
        setError(
          'Trình duyệt này đang gắn với phiên đăng nhập của tài khoản khác. Vui lòng đăng xuất tài khoản hiện tại trước khi đăng nhập tài khoản mới.',
        );
      } else {
        setError(authErrorMessage(reason));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <LoginScene>
      <div className="cine-login-form">
        <div>
          <h1
            className="font-sans text-3xl font-bold leading-tight tracking-tight text-foreground"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            Đăng nhập
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Chào mừng bạn trở lại với Cinebook.</p>
        </div>

        <div className="grid gap-3">
          <form onSubmit={submit} className="grid gap-4">
            <label
              htmlFor="login-email"
              className="grid gap-1.5 text-sm font-semibold text-foreground"
            >
              Email
              <div className="relative">
                <Mail
                  size={17}
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  id="login-email"
                  required
                  type="email"
                  autoComplete="username"
                  placeholder="ban@example.com"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className="cine-form-input w-full"
                  style={{ paddingLeft: '2.75rem' }}
                />
              </div>
            </label>

            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="login-password" className="text-sm font-semibold text-foreground">
                  Mật khẩu
                </label>
                <Link
                  to="/forgot-password"
                  className="text-xs font-medium text-primary/90 hover:text-primary hover:underline"
                >
                  Quên mật khẩu?
                </Link>
              </div>
              <div className={`relative transition-all ${showPassword ? 'tet-pass-lit' : ''}`}>
                <LockKeyhole
                  size={17}
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  id="login-password"
                  required
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="cine-form-input w-full"
                  style={{ paddingLeft: '2.75rem', paddingRight: '2.9rem' }}
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/15 hover:text-primary"
                >
                  {showPassword ? (
                    <EyeOff size={17} aria-hidden="true" />
                  ) : (
                    <Eye size={17} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/60 bg-destructive/10 px-3.5 py-2.5 text-sm font-medium text-destructive"
              >
                {error}
              </div>
            )}

            <Button className="sweep mt-1 w-full justify-center" disabled={busy} type="submit">
              <span>{busy ? 'Đang đăng nhập...' : 'Đăng nhập'}</span>
              {!busy && <ArrowRight size={17} className="ml-1.5" aria-hidden="true" />}
            </Button>
          </form>

          <GoogleSignInButton returnKey="HOME" />
        </div>

        <div className="space-y-3 border-t border-border/70 pt-4 text-sm">
          <p className="text-muted-foreground">
            Chưa có tài khoản?{' '}
            <Link to="/register" className="font-semibold text-primary hover:underline">
              Tạo tài khoản mới
            </Link>
          </p>
          <Link
            to="/bookings"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <Ticket size={15} className="text-primary" aria-hidden="true" />
            Tra cứu đặt vé không cần tài khoản
          </Link>
        </div>
      </div>
    </LoginScene>
  );
}
