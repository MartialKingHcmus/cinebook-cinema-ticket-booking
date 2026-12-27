import { useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { navigationFor } from '../app/navigation.js';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';
import { Button } from '../components/ui/button.jsx';
import { LoginScene } from './tet.jsx';

export function LoginPage() {
  const { login } = useAuthRuntime();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const user = await login({ email: email.trim(), password });
      navigate(navigationFor(user).home, { replace: true });
    } catch (reason) {
      setError(reason?.message || 'Không thể đăng nhập.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <LoginScene>
      <div className="cine-login-form">
        <LockKeyhole size={30} className="text-primary" aria-hidden="true" />
        <h1 className="display-wide text-3xl font-extrabold">Đăng nhập</h1>
        <p className="text-muted-foreground">Chào mừng bạn trở lại với Cinebook.</p>
        <form onSubmit={submit} className="grid gap-4">
          <label className="grid gap-2 font-semibold">
            Email
            <input
              required
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="cine-form-input"
            />
          </label>
          <label className="grid gap-2 font-semibold">
            Mật khẩu
            <input
              required
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="cine-form-input"
            />
          </label>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <Button className="sweep" disabled={busy} type="submit">
            {busy ? 'Đang đăng nhập...' : 'Đăng nhập'}
          </Button>
        </form>
        <Link to="/bookings" className="cine-inline-link">
          Tra cứu đặt vé không cần tài khoản
        </Link>
      </div>
    </LoginScene>
  );
}
