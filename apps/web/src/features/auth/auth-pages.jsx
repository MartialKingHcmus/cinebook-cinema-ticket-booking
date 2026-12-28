import { useEffect, useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useLocation, useNavigate, useFetcher } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
  registerSchema,
  resetPasswordSchema,
} from './auth.schemas.js';

function AuthCard({ title, intro, children }) {
  return (
    <section className="mx-auto w-full max-w-xl rounded-card border border-border bg-surface p-6 shadow-card sm:p-8">
      <h1 className="text-2xl font-bold text-foreground">{title}</h1>
      {intro ? <p className="mt-2 text-muted-foreground">{intro}</p> : null}
      <div className="mt-6">{children}</div>
    </section>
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
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        className="min-h-11 min-w-0 w-full max-w-full rounded-control border border-border bg-background px-3 text-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        {...inputProps}
      />
      {error ? (
        <p id={errorId} className="text-sm text-destructive-foreground" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FormError({ error }) {
  return error ? (
    <p className="text-sm text-destructive-foreground" role="alert">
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

export function RegisterPage() {
  const [formMessage, setFormMessage] = useState(null);
  const [verificationEmailQueued, setVerificationEmailQueued] = useState(null);
  const form = useForm({
    resolver: zodResolver(registerSchema),
    defaultValues: { email: '', password: '', fullName: '', phone: '' },
  });
  const onSubmit = form.handleSubmit(async ({ phone, ...values }) => {
    setFormMessage(null);
    try {
      const result = await authApi.register({ ...values, ...(phone ? { phone } : {}) });
      setVerificationEmailQueued(result.verificationEmailQueued);
    } catch (error) {
      setServerErrors(error, form.setError, setFormMessage);
    }
  });
  if (verificationEmailQueued !== null) {
    return (
      <AuthCard
        title="Kiểm tra email"
        intro="Nếu đăng ký được tiếp nhận, tài khoản đang chờ xác thực email."
      >
        <FormStatus>
          {verificationEmailQueued
            ? 'Hãy mở email để hoàn tất xác thực. Nếu chưa thấy thư, bạn có thể yêu cầu gửi lại.'
            : 'Tài khoản đã được tạo nhưng email xác thực chưa được xếp hàng. Hãy dùng chức năng gửi lại email để tiếp tục.'}
        </FormStatus>
        <Link className="mt-4 inline-block underline" to="/resend-verification">
          Gửi lại email xác thực
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title="Tạo tài khoản"
      intro="Tài khoản mới chỉ có quyền khách hàng sau khi email được xác thực."
    >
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
          {...form.register('password')}
          error={form.formState.errors.password?.message}
        />
        <FormError error={formMessage} />
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? 'Đang gửi…' : 'Đăng ký'}
        </Button>
      </form>
    </AuthCard>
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
            className={status === 'error' ? 'text-destructive-foreground' : 'text-foreground'}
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

export function ProfilePage() {
  const auth = useAuthRuntime();
  const queryClient = useQueryClient();
  const [formMessage, setFormMessage] = useState(null);
  const profileQuery = useQuery({
    queryKey: authQueryKeys.profile(auth.sessionScope),
    enabled: Boolean(auth.accessToken && auth.sessionScope),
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
      setFormMessage('Đã lưu hồ sơ.');
    },
    onError: (error) => setFormMessage(authErrorMessage(error)),
  });
  const onSubmit = form.handleSubmit(({ phone, ...values }) => {
    setFormMessage(null);
    mutation.mutate({ ...values, phone: phone || null });
  });
  if (!auth.isAuthenticated) return <Navigate to="/login" replace />;
  return (
    <AuthCard title="Hồ sơ cá nhân">
      {profileQuery.isLoading ? <LoadingState label="Đang tải hồ sơ…" /> : null}
      {profileQuery.isError ? <FormError error={authErrorMessage(profileQuery.error)} /> : null}
      {profileQuery.data ? (
        <>
          <dl className="mb-5 grid gap-2 text-sm">
            <div>
              <dt className="font-semibold">Email</dt>
              <dd>{profileQuery.data.email}</dd>
            </div>
            <div>
              <dt className="font-semibold">Vai trò</dt>
              <dd>{auth.user?.roles?.join(', ')}</dd>
            </div>
            <div>
              <dt className="font-semibold">Trạng thái</dt>
              <dd>{profileQuery.data.status}</dd>
            </div>
          </dl>
          <form className="grid gap-4" onSubmit={onSubmit} noValidate>
            <Field
              id="profile-name"
              label="Họ và tên"
              autoComplete="name"
              {...form.register('fullName')}
              error={form.formState.errors.fullName?.message}
            />
            <Field
              id="profile-phone"
              label="Số điện thoại"
              type="tel"
              autoComplete="tel"
              {...form.register('phone')}
              error={form.formState.errors.phone?.message}
            />
            <FormError error={formMessage} />
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? 'Đang lưu…' : 'Lưu hồ sơ'}
            </Button>
          </form>
          <Link className="mt-5 inline-block underline" to="/change-password">
            Đổi mật khẩu
          </Link>
          <GoogleAccountLinkSection />
        </>
      ) : null}
    </AuthCard>
  );
}
