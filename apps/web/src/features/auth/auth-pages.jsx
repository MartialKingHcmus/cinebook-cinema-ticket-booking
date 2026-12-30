import { useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  CheckCircle2,
  KeyRound,
  Mail,
  Phone,
  ShieldCheck,
  Ticket,
  UserRound,
} from 'lucide-react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm, useWatch } from 'react-hook-form';
import { Link, Navigate, useFetcher, useLocation, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoginScene } from '../../routes/tet.jsx';
import { Button } from '../../components/ui/button.jsx';
import { LoadingState } from '../../components/async-state.jsx';
import { useAuthRuntime } from './auth-runtime-context.jsx';
import { authApi } from './auth.api.js';
import { authErrorMessage, applyValidationErrors } from './auth-errors.js';
import { authQueryKeys } from './auth-query-keys.js';
import { GoogleAccountLinkSection, GoogleSignInButton } from './google-oidc-pages.jsx';
import {
  changePasswordSchema,
  emailOnlySchema,
  loginSchema,
  profileSchema,
  registerFormSchema,
  resetPasswordSchema,
} from './auth.schemas.js';

function AuthCard({ title, intro, children }) {
  return (
    <div className="flex min-h-[calc(100dvh-14rem)] w-full items-center justify-center py-6">
      <section className="mx-auto w-full max-w-xl rounded-card border border-border bg-surface p-6 shadow-card sm:p-8">
        <h1 className="text-2xl font-bold text-foreground">{title}</h1>
        {intro ? <p className="mt-2 text-muted-foreground">{intro}</p> : null}
        <div className="mt-6">{children}</div>
      </section>
    </div>
  );
}

function Field({ id, label, error, ...inputProps }) {
  const errorId = `${id}-error`;
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-foreground">
        {label}
      </label>
      <input
        {...inputProps}
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={
          [inputProps['aria-describedby'], error && errorId].filter(Boolean).join(' ') || undefined
        }
        className="cine-form-input min-w-0 w-full max-w-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      />
      {error ? (
        <p id={errorId} className="text-sm font-bold text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FormError({ error }) {
  return error ? (
    <p className="text-sm font-bold text-destructive" role="alert">
      {error}
    </p>
  ) : null;
}

function FormStatus({ children }) {
  return (
    <p className="text-sm text-foreground" role="status" aria-live="polite">
      {children}
    </p>
  );
}

function setServerErrors(error, setError, setFormMessage) {
  if (!applyValidationErrors(error, setError)) setFormMessage(authErrorMessage(error));
}

function safeReturnTo(candidate) {
  if (typeof candidate !== 'string' || !candidate.startsWith('/') || candidate.startsWith('//'))
    return '/';
  if (candidate.includes('\\') || hasControlChars(candidate)) return '/';
  try {
    const resolved = new URL(candidate, window.location.origin);
    if (resolved.origin !== window.location.origin) return '/';
    return resolved.pathname + resolved.search + resolved.hash;
  } catch {
    return '/';
  }
}

function hasControlChars(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function takeOneTimeToken() {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const token = url.searchParams.get('token');
  if (token !== null) {
    url.searchParams.delete('token');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
  return token;
}

export function LoginPage() {
  const auth = useAuthRuntime();
  const location = useLocation();
  const navigate = useNavigate();
  const [formMessage, setFormMessage] = useState(null);
  const form = useForm({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });
  const onSubmit = form.handleSubmit(async (values) => {
    setFormMessage(null);
    try {
      const user = await auth.login(values);
      if (!user) return;
      navigate(safeReturnTo(location.state?.from), { replace: true });
    } catch (error) {
      // P6B-F02: bound cross-owner login without logout fails closed with 409 OIDC_RESTART_REQUIRED.
      if (error?.status === 409 && error?.code === 'OIDC_RESTART_REQUIRED') {
        setFormMessage(
          'Trình duyệt này đang gắn với phiên đăng nhập của tài khoản khác. Vui lòng đăng xuất tài khoản hiện tại trước khi đăng nhập tài khoản mới.',
        );
        return;
      }
      setServerErrors(error, form.setError, setFormMessage);
    }
  });

  return (
    <AuthCard
      title="Đăng nhập"
      intro="Đăng nhập để xem hồ sơ và các chức năng theo quyền được cấp."
    >
      <form className="grid gap-4" onSubmit={onSubmit} noValidate>
        <Field
          id="login-email"
          label="Email"
          type="email"
          autoComplete="username"
          {...form.register('email')}
          error={form.formState.errors.email?.message}
        />
        <Field
          id="login-password"
          label="Mật khẩu"
          type="password"
          autoComplete="current-password"
          {...form.register('password')}
          error={form.formState.errors.password?.message}
        />
        <FormError
          error={
            formMessage ||
            (auth.status === 'coordination-unavailable' ? authErrorMessage(auth.error) : null)
          }
        />
        <Button type="submit" disabled={form.formState.isSubmitting || auth.busy}>
          {form.formState.isSubmitting || auth.busy ? 'Đang đăng nhập…' : 'Đăng nhập'}
        </Button>
      </form>
      <GoogleSignInButton returnKey="HOME" />
      <div className="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <Link className="underline" to="/register">
          Tạo tài khoản
        </Link>
        <Link className="underline" to="/resend-verification">
          Gửi lại email xác thực
        </Link>
        <Link className="underline" to="/forgot-password">
          Quên mật khẩu?
        </Link>
      </div>
    </AuthCard>
  );
}

function PasswordStrength({ password = '', showHint }) {
  const meetsLength = password.length >= 12 && new TextEncoder().encode(password).length <= 72;
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^\p{L}\d\s]/u].filter((pattern) =>
    pattern.test(password),
  ).length;
  const hasVariety = new Set(password.toLowerCase()).size >= 8;
  const value = password
    ? meetsLength
      ? hasVariety && (password.length >= 16 || variety >= 3)
        ? 3
        : 2
      : 1
    : 0;
  const labels = ['Chưa nhập', 'Yếu', 'Trung bình', 'Mạnh'];
  const filledCounts = [0, 1, 3, 5];
  const toneClasses = [
    'text-muted-foreground',
    'text-destructive',
    'text-[var(--warning-foreground)]',
    'text-[var(--success-foreground)]',
  ];
  const filledSegments = filledCounts[value];
  return (
    <div id="register-password-strength" className="grid gap-1.5 text-xs text-muted-foreground">
      <div
        role="meter"
        className="cine-password-strength"
        aria-valuemin={0}
        aria-valuemax={3}
        aria-valuenow={value}
        aria-label="Độ mạnh mật khẩu"
        aria-valuetext={labels[value]}
        data-level={value}
      >
        {[0, 1, 2, 3, 4].map((index) => (
          <span
            key={index}
            aria-hidden="true"
            className="cine-password-strength-segment"
            data-active={index < filledSegments ? 'true' : 'false'}
          />
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span>
          Độ mạnh: <strong className={toneClasses[value]}>{labels[value]}</strong>
        </span>
        {showHint && (
          <span
            className={
              meetsLength ? 'font-medium text-[var(--success-foreground)]' : 'text-muted-foreground'
            }
          >
            Tối thiểu 12 ký tự
          </span>
        )}
      </div>
    </div>
  );
}

export function RegisterPage() {
  const [formMessage, setFormMessage] = useState(null);
  const [verificationEmailQueued, setVerificationEmailQueued] = useState(null);
  const form = useForm({
    resolver: zodResolver(registerFormSchema),
    defaultValues: { email: '', password: '', confirmPassword: '', fullName: '', phone: '' },
  });
  const password = useWatch({ control: form.control, name: 'password' });
  const onSubmit = form.handleSubmit(async ({ phone, email, password, fullName }) => {
    setFormMessage(null);
    try {
      const result = await authApi.register({
        email,
        password,
        fullName,
        ...(phone ? { phone } : {}),
      });
      setVerificationEmailQueued(result.verificationEmailQueued);
    } catch (error) {
      setServerErrors(error, form.setError, setFormMessage);
    }
  });
  if (verificationEmailQueued !== null) {
    return (
      <AuthCard title="Kiểm tra email" intro="Đăng ký thành công!">
        <FormStatus>
          {verificationEmailQueued
            ? 'Mở email và nhấn vào liên kết xác thực để kích hoạt tài khoản. Nếu chưa thấy thư, hãy kiểm tra mục thư rác hoặc yêu cầu gửi lại.'
            : 'Tài khoản đã được tạo nhưng email xác thực chưa được xếp hàng. Hãy dùng chức năng gửi lại email để tiếp tục.'}
        </FormStatus>
        <Link className="mt-4 inline-block underline" to="/resend-verification">
          Gửi lại email xác thực
        </Link>
      </AuthCard>
    );
  }
  return (
    <LoginScene>
      <div className="cine-login-form">
        <h1
          className="font-sans text-3xl font-bold leading-tight tracking-tight text-foreground"
          style={{ fontFamily: 'var(--font-sans)' }}
        >
          Tạo tài khoản
        </h1>
        <p className="mb-5 mt-2 text-sm text-muted-foreground">
          Xác thực email để hoàn tất đăng ký.
        </p>
        <form className="grid gap-4" onSubmit={onSubmit} noValidate>
          <Field
            id="register-name"
            label="Họ và tên"
            autoComplete="name"
            {...form.register('fullName')}
            error={form.formState.errors.fullName?.message}
          />
          <Field
            id="register-email"
            label="Email"
            type="email"
            autoComplete="email"
            {...form.register('email')}
            error={form.formState.errors.email?.message}
          />
          <Field
            id="register-phone"
            label="Số điện thoại (không bắt buộc)"
            type="tel"
            autoComplete="tel"
            {...form.register('phone')}
            error={form.formState.errors.phone?.message}
          />
          <Field
            id="register-password"
            label="Mật khẩu"
            type="password"
            autoComplete="new-password"
            aria-describedby="register-password-strength"
            {...form.register('password')}
            error={form.formState.errors.password?.message}
          />
          <PasswordStrength password={password} showHint={!form.formState.errors.password} />
          <Field
            id="register-confirm-password"
            label="Nhập lại mật khẩu"
            type="password"
            autoComplete="new-password"
            {...form.register('confirmPassword')}
            error={form.formState.errors.confirmPassword?.message}
          />
          <FormError error={formMessage} />
          <Button type="submit" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? 'Đang gửi…' : 'Đăng ký'}
          </Button>
        </form>
        <p className="mt-4 text-sm text-muted-foreground">
          Đã có tài khoản?{' '}
          <Link to="/login" className="font-semibold text-primary hover:underline">
            Đăng nhập
          </Link>
        </p>
      </div>
    </LoginScene>
  );
}

function EmailRequestPage({ title, description, submitLabel, action }) {
  const [formMessage, setFormMessage] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const form = useForm({ resolver: zodResolver(emailOnlySchema), defaultValues: { email: '' } });
  const onSubmit = form.handleSubmit(async (values) => {
    setFormMessage(null);
    try {
      await action(values);
      setSubmitted(true);
    } catch (error) {
      setFormMessage(authErrorMessage(error));
    }
  });
  return (
    <AuthCard title={title} intro={description}>
      {submitted ? (
        <FormStatus>Nếu yêu cầu hợp lệ, bạn sẽ nhận được email hướng dẫn.</FormStatus>
      ) : (
        <form className="grid gap-4" onSubmit={onSubmit} noValidate>
          <Field
            id="auth-email"
            label="Email"
            type="email"
            autoComplete="email"
            {...form.register('email')}
            error={form.formState.errors.email?.message}
          />
          <FormError error={formMessage} />
          <Button type="submit" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? 'Đang gửi…' : submitLabel}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

export function ResendVerificationPage() {
  return (
    <EmailRequestPage
      title="Gửi lại email xác thực"
      description="Nhập email đã đăng ký. Kết quả hiển thị không xác nhận email có tồn tại hay không."
      submitLabel="Gửi yêu cầu"
      action={authApi.resendVerification}
    />
  );
}

export function ForgotPasswordPage() {
  const fetcher = useFetcher();
  const submitting = useRef(false);
  const pending = fetcher.state !== 'idle';
  const form = useForm({ resolver: zodResolver(emailOnlySchema), defaultValues: { email: '' } });
  const onSubmit = form.handleSubmit(async (values) => {
    if (pending || submitting.current) return;
    submitting.current = true;
    try {
      await fetcher.submit(values, { method: 'post' });
    } finally {
      submitting.current = false;
    }
  });
  return (
    <AuthCard
      title="Quên mật khẩu"
      intro="Nếu email có tài khoản hợp lệ, hướng dẫn đặt lại mật khẩu sẽ được gửi đến email đó."
    >
      {fetcher.data?.submitted ? (
        <FormStatus>Nếu yêu cầu hợp lệ, bạn sẽ nhận được email hướng dẫn.</FormStatus>
      ) : (
        <form className="grid gap-4" onSubmit={onSubmit} noValidate aria-busy={pending}>
          <Field
            id="auth-email"
            label="Email"
            type="email"
            autoComplete="email"
            {...form.register('email')}
            error={form.formState.errors.email?.message}
          />
          <FormError error={fetcher.data?.error} />
          <Button type="submit" disabled={pending}>
            {pending ? 'Đang gửi…' : 'Gửi hướng dẫn'}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

export function VerifyEmailPage() {
  const navigate = useNavigate();
  const tokenRef = useRef(undefined);
  const startedRef = useRef(false);
  const [status, setStatus] = useState('loading');
  const [message, setMessage] = useState(null);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    tokenRef.current = takeOneTimeToken();
    if (!tokenRef.current) {
      setStatus('error');
      setMessage('Liên kết xác thực không có mã hợp lệ.');
      return;
    }
    void authApi
      .verifyEmail({ token: tokenRef.current })
      .then(() => {
        setStatus('done');
        setMessage('Email đã được xác thực. Bạn có thể đăng nhập.');
      })
      .catch((error) => {
        setStatus('error');
        setMessage(authErrorMessage(error));
      })
      .finally(() => {
        tokenRef.current = null;
      });
  }, []);

  return (
    <AuthCard title="Xác thực email">
      {status === 'loading' ? (
        <LoadingState label="Đang xác thực email…" />
      ) : (
        <>
          <p
            className={status === 'error' ? 'font-bold text-destructive' : 'text-foreground'}
            role={status === 'error' ? 'alert' : 'status'}
          >
            {message}
          </p>
          <Button
            className="mt-4"
            type="button"
            onClick={() => navigate('/login', { replace: true })}
          >
            Tới đăng nhập
          </Button>
        </>
      )}
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const tokenRef = useRef(undefined);
  const [formMessage, setFormMessage] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const [tokenReady, setTokenReady] = useState(false);
  useEffect(() => {
    if (tokenRef.current !== undefined) return;
    tokenRef.current = takeOneTimeToken();
    setTokenReady(true);
  }, []);
  const form = useForm({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });
  const onSubmit = form.handleSubmit(async ({ newPassword }) => {
    setFormMessage(null);
    if (!tokenRef.current) {
      setFormMessage('Liên kết đặt lại mật khẩu không có mã hợp lệ.');
      return;
    }
    try {
      await authApi.resetPassword({ token: tokenRef.current, newPassword });
      tokenRef.current = null;
      setSubmitted(true);
    } catch (error) {
      setServerErrors(error, form.setError, setFormMessage);
    }
  });
  return (
    <AuthCard title="Đặt lại mật khẩu">
      {!tokenReady ? (
        <LoadingState label="Đang kiểm tra liên kết…" />
      ) : submitted ? (
        <>
          <FormStatus>Mật khẩu đã được đổi. Các phiên cũ đã bị thu hồi.</FormStatus>
          <Link className="mt-4 inline-block underline" to="/login">
            Đăng nhập lại
          </Link>
        </>
      ) : (
        <form className="grid gap-4" onSubmit={onSubmit} noValidate>
          <Field
            id="reset-password"
            label="Mật khẩu mới"
            type="password"
            autoComplete="new-password"
            {...form.register('newPassword')}
            error={form.formState.errors.newPassword?.message}
          />
          <Field
            id="reset-confirm"
            label="Nhập lại mật khẩu mới"
            type="password"
            autoComplete="new-password"
            {...form.register('confirmPassword')}
            error={form.formState.errors.confirmPassword?.message}
          />
          <FormError error={formMessage} />
          <Button type="submit" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? 'Đang đổi mật khẩu…' : 'Đổi mật khẩu'}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

export function ChangePasswordPage() {
  const auth = useAuthRuntime();
  const navigate = useNavigate();
  const [formMessage, setFormMessage] = useState(null);
  const form = useForm({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });
  const onSubmit = form.handleSubmit(async ({ currentPassword, newPassword }) => {
    setFormMessage(null);
    try {
      await authApi.changePassword({ currentPassword, newPassword }, auth.accessToken);
      auth.expireSession(new Error('Mật khẩu đã đổi; hãy đăng nhập lại.'));
      navigate('/login', { replace: true });
    } catch (error) {
      setServerErrors(error, form.setError, setFormMessage);
    }
  });
  return (
    <AuthCard title="Đổi mật khẩu">
      <form className="grid gap-4" onSubmit={onSubmit} noValidate>
        <Field
          id="change-current"
          label="Mật khẩu hiện tại"
          type="password"
          autoComplete="current-password"
          {...form.register('currentPassword')}
          error={form.formState.errors.currentPassword?.message}
        />
        <Field
          id="change-new"
          label="Mật khẩu mới"
          type="password"
          autoComplete="new-password"
          {...form.register('newPassword')}
          error={form.formState.errors.newPassword?.message}
        />
        <Field
          id="change-confirm"
          label="Nhập lại mật khẩu mới"
          type="password"
          autoComplete="new-password"
          {...form.register('confirmPassword')}
          error={form.formState.errors.confirmPassword?.message}
        />
        <FormError error={formMessage} />
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? 'Đang đổi…' : 'Đổi mật khẩu'}
        </Button>
      </form>
    </AuthCard>
  );
}

const PROFILE_ROLE_LABELS = {
  admin: 'Quản trị viên',
  manager: 'Quản lý rạp',
  staff: 'Nhân viên soát vé',
  customer: 'Thành viên',
};

const PROFILE_STATUS_META = {
  ACTIVE: {
    label: 'Đang hoạt động',
    dot: 'bg-success-foreground',
    tone: 'text-success-foreground border-success-foreground/40 bg-success-foreground/10',
  },
  PENDING_VERIFICATION: {
    label: 'Chờ xác thực email',
    dot: 'bg-warning-foreground',
    tone: 'text-warning-foreground border-warning-foreground/40 bg-warning-foreground/10',
  },
  LOCKED: {
    label: 'Tài khoản đã khóa',
    dot: 'bg-destructive',
    tone: 'text-destructive border-destructive/40 bg-destructive/10',
  },
};

function getInitials(name, email) {
  const cleaned = String(name || '').trim();
  if (cleaned) {
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }
  return String(email || 'CB')
    .slice(0, 2)
    .toUpperCase();
}

export function ProfilePage() {
  const auth = useAuthRuntime();
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState(null);
  const profileQuery = useQuery({
    queryKey: authQueryKeys.profile(auth.sessionScope),
    enabled: Boolean(auth.accessToken && auth.sessionScope),
    staleTime: 60_000,
    queryFn: ({ signal }) => authApi.getMe(auth.accessToken, { signal }),
  });
  const form = useForm({
    resolver: zodResolver(profileSchema),
    values: profileQuery.data
      ? { fullName: profileQuery.data.fullName, phone: profileQuery.data.phone ?? '' }
      : undefined,
  });
  const mutation = useMutation({
    mutationFn: (body) => authApi.updateMe(body, auth.accessToken),
    onSuccess: (profile) => {
      auth.replaceUser({ ...auth.user, fullName: profile.fullName });
      queryClient.setQueryData(authQueryKeys.profile(auth.sessionScope), profile);
      form.reset({ fullName: profile.fullName, phone: profile.phone ?? '' });
      setFeedback({ type: 'success', text: 'Đã lưu hồ sơ thành công.' });
    },
    onError: (error) => setFeedback({ type: 'error', text: authErrorMessage(error) }),
  });
  const onSubmit = form.handleSubmit(({ phone, ...values }) => {
    setFeedback(null);
    mutation.mutate({ ...values, phone: phone || null });
  });
  if (!auth.isAuthenticated) return <Navigate to="/login" replace />;

  const profile = profileQuery.data;
  const userRoles = (auth.user?.roles ?? []).map((r) => String(r).toLowerCase());
  const roleLabels =
    userRoles.length > 0
      ? userRoles.map((r) => PROFILE_ROLE_LABELS[r] ?? r)
      : [PROFILE_ROLE_LABELS.customer];
  const statusMeta = PROFILE_STATUS_META[profile?.status] ?? {
    label: profile?.status || 'Đang cập nhật',
    dot: 'bg-muted-foreground',
    tone: 'text-muted-foreground border-border bg-background/60',
  };
  const isCustomer = userRoles.includes('customer');

  return (
    <section aria-labelledby="profile-page-heading" className="mx-auto w-full max-w-5xl space-y-6">
      <header className="space-y-1.5 border-b border-border pb-5">
        <h1
          id="profile-page-heading"
          className="font-display text-3xl font-bold leading-tight text-foreground"
        >
          Hồ sơ cá nhân
        </h1>
        <p className="text-sm text-muted-foreground">
          Quản lý thông tin liên hệ hiển thị trên vé và bảo mật tài khoản Cinebook của bạn.
        </p>
      </header>

      {profileQuery.isLoading ? <LoadingState label="Đang tải hồ sơ…" /> : null}
      {profileQuery.isError ? <FormError error={authErrorMessage(profileQuery.error)} /> : null}

      {profile ? (
        <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
          {/* Left Column: Cinebook Member Identity Pass */}
          <aside
            aria-label="Thẻ danh tính tài khoản"
            className="overflow-hidden rounded-2xl border border-border bg-surface shadow-card"
          >
            <div className="h-2 w-full bg-gradient-to-r from-signature via-primary to-primary/60" />
            <div className="space-y-5 p-6">
              <div className="flex items-center gap-4">
                <div
                  aria-hidden="true"
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-primary/40 bg-primary/15 font-display text-xl font-bold text-primary"
                >
                  {getInitials(profile.fullName, profile.email)}
                </div>
                <div className="min-w-0">
                  <h2 className="truncate font-display text-xl font-bold text-foreground">
                    {profile.fullName || 'Thành viên Cinebook'}
                  </h2>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{profile.email}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${statusMeta.tone}`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${statusMeta.dot}`}
                    aria-hidden="true"
                  />
                  {statusMeta.label}
                </span>
                {roleLabels.map((roleLabel) => (
                  <span
                    key={roleLabel}
                    className="inline-flex items-center rounded-full border border-border bg-background/60 px-2.5 py-1 text-xs font-semibold text-foreground"
                  >
                    {roleLabel}
                  </span>
                ))}
              </div>

              <dl className="space-y-3 border-t border-dashed border-border pt-4 text-sm">
                <div className="flex items-start gap-3">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">Email đăng nhập</dt>
                    <dd className="break-all font-medium text-foreground">{profile.email}</dd>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <Phone className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">Số điện thoại</dt>
                    <dd className="font-medium tabular-nums text-foreground">
                      {profile.phone || 'Chưa cập nhật'}
                    </dd>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">Quyền truy cập</dt>
                    <dd className="font-medium text-foreground">{roleLabels.join(', ')}</dd>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">Trạng thái tài khoản</dt>
                    <dd className="font-medium text-foreground">{statusMeta.label}</dd>
                  </div>
                </div>
              </dl>

              {isCustomer && (
                <div className="border-t border-border pt-4">
                  <Button asChild variant="outline" className="w-full justify-center">
                    <Link to="/account/bookings">
                      <Ticket className="mr-2 h-4 w-4" aria-hidden="true" />
                      Xem lịch sử đặt vé
                    </Link>
                  </Button>
                </div>
              )}
            </div>
          </aside>

          {/* Right Column: Personal Info Form + Security Panel */}
          <div className="space-y-6">
            <div className="rounded-2xl border border-border bg-surface p-6 shadow-card">
              <div className="mb-5 flex items-start gap-3 border-b border-border pb-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                  <UserRound className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-lg font-bold text-foreground">Thông tin cá nhân</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    Họ tên và số điện thoại dùng khi xác nhận đặt vé hoặc hỗ trợ tại quầy.
                  </p>
                </div>
              </div>

              <form className="space-y-5" onSubmit={onSubmit} noValidate>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    id="profile-name"
                    label="Họ và tên"
                    autoComplete="name"
                    placeholder="Nguyễn Minh Anh"
                    {...form.register('fullName')}
                    error={form.formState.errors.fullName?.message}
                  />
                  <Field
                    id="profile-phone"
                    label="Số điện thoại"
                    type="tel"
                    autoComplete="tel"
                    placeholder="09xx xxx xxx"
                    {...form.register('phone')}
                    error={form.formState.errors.phone?.message}
                  />
                </div>

                {feedback?.type === 'success' && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex items-center gap-2 rounded-control border border-success-foreground/50 bg-success-foreground/10 px-3.5 py-2.5 text-sm font-medium text-success-foreground"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{feedback.text}</span>
                  </div>
                )}
                {feedback?.type === 'error' && <FormError error={feedback.text} />}

                <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-border pt-4">
                  {form.formState.isDirty && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={mutation.isPending}
                      onClick={() => {
                        form.reset({
                          fullName: profile.fullName,
                          phone: profile.phone ?? '',
                        });
                        setFeedback(null);
                      }}
                    >
                      Hủy thay đổi
                    </Button>
                  )}
                  <Button type="submit" disabled={mutation.isPending}>
                    {mutation.isPending ? 'Đang lưu…' : 'Lưu hồ sơ'}
                  </Button>
                </div>
              </form>
            </div>

            {profile.hasPassword && (
              <div className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-6 shadow-card sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-base font-bold text-foreground">Mật khẩu & Bảo mật</h2>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      Đổi mật khẩu mới để bảo vệ tài khoản. Các phiên đăng nhập cũ sẽ tự động đăng
                      xuất sau khi đổi.
                    </p>
                  </div>
                </div>
                <Button asChild variant="outline" className="shrink-0">
                  <Link to="/change-password">Đổi mật khẩu</Link>
                </Button>
              </div>
            )}
            {profile.googleLinked ? (
              <section className="rounded-2xl border border-border bg-surface p-6 shadow-card">
                <h2 className="text-base font-bold text-foreground">
                  Đã liên kết tài khoản Google
                </h2>
                {profile.hasPassword === false && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    Bạn có thể đăng nhập bằng Google. Tài khoản này chưa có mật khẩu riêng.
                  </p>
                )}
              </section>
            ) : profile.hasPassword && profile.googleLinked === false ? (
              <GoogleAccountLinkSection />
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
