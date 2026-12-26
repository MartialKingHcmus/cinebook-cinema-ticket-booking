import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ScanLine, ShieldAlert, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import {
  getStaffCheckInErrorInfo,
  resolveStaffSessionId,
  showtimeIdSchema,
  staffCheckInQueryKeys,
  staffCheckInSchema,
  submitStaffCheckIn,
} from './staff-check-in.api.js';

function StaffCheckInForm({ initialShowtimeId, accessToken }) {
  const queryClient = useQueryClient();
  const [lastResult, setLastResult] = useState(null);
  const [checkInError, setCheckInError] = useState(null);
  const [pendingCheckIn, setPendingCheckIn] = useState(null);
  const mountedRef = useRef(true);
  const attemptIdRef = useRef(0);
  const focusTimerRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      attemptIdRef.current += 1;
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, []);

  const {
    register,
    handleSubmit,
    watch,
    resetField,
    setFocus,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(staffCheckInSchema),
    defaultValues: {
      showtimeId: initialShowtimeId,
      qrToken: '',
    },
  });

  const currentShowtimeId = watch('showtimeId');
  const parsedShowtimeId = showtimeIdSchema.safeParse(currentShowtimeId);

  const checkInMutation = useMutation({
    mutationFn: ({ showtimeId, qrToken }) =>
      submitStaffCheckIn({ showtimeId, qrToken }, { accessToken }),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({
        queryKey: [...staffCheckInQueryKeys.all, 'attendees', variables.showtimeId],
      });
      if (!mountedRef.current || attemptIdRef.current !== variables.attemptId) {
        return;
      }
      setPendingCheckIn(null);
      setCheckInError(null);
      setLastResult(data);
      resetField('qrToken', { defaultValue: '' });
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        if (mountedRef.current) {
          setFocus('qrToken');
        }
      }, 0);
    },
    onError: (error, variables) => {
      if (!mountedRef.current || attemptIdRef.current !== variables.attemptId) {
        return;
      }
      setPendingCheckIn(null);
      setLastResult(null);
      setCheckInError(error);
    },
  });

  const errorInfo = checkInError ? getStaffCheckInErrorInfo(checkInError) : null;

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-2 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
            Vận hành rạp · Nhân viên soát vé
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold leading-[1.35] text-[var(--foreground)]">
            Check-in vé QR
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Nhập mã suất chiếu và quét/dán mã QR để xác nhận khách vào phòng chiếu theo thời gian
            thực.
          </p>
        </div>
        {parsedShowtimeId.success && (
          <Button asChild variant="outline">
            <Link to={`/staff/showtimes/${parsedShowtimeId.data}/attendees`}>
              <Users className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Danh sách khách
            </Link>
          </Button>
        )}
      </header>

      {!accessToken ? (
        <Card
          role="region"
          aria-label="Yêu cầu đăng nhập nhân viên"
          className="flex flex-col gap-4 p-6"
        >
          <p className="text-sm text-[var(--foreground)]">
            Vui lòng đăng nhập bằng tài khoản Nhân viên / Quản lý cụm rạp / Quản trị viên để sử dụng
            chức năng check-in vé.
          </p>
          <div>
            <Button asChild variant="primary">
              <Link to="/login">Đăng nhập</Link>
            </Button>
          </div>
        </Card>
      ) : (
        <>
          <Card className="p-6">
            <form
              onSubmit={handleSubmit((values) => {
                setCheckInError(null);
                setPendingCheckIn(values);
              })}
              noValidate
              className="flex flex-col gap-4"
            >
              <Input
                label="ID suất chiếu (UUID)"
                type="text"
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                autoComplete="off"
                className="font-mono"
                error={errors.showtimeId?.message}
                {...register('showtimeId')}
              />

              <Input
                label="Mã QR vé"
                type="text"
                placeholder="Quét hoặc nhập mã QR từ vé khách hàng"
                autoComplete="off"
                className="font-mono"
                error={errors.qrToken?.message}
                {...register('qrToken')}
              />

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button type="submit" variant="primary" disabled={checkInMutation.isPending}>
                  <ScanLine className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  {checkInMutation.isPending ? 'Đang xác thực vé…' : 'Xác nhận check-in'}
                </Button>
                <span className="text-xs text-[var(--muted-foreground)]">
                  Mã QR không được lưu vào bộ nhớ trình duyệt sau khi gửi.
                </span>
              </div>
            </form>
          </Card>

          <ConfirmDialog
            open={Boolean(pendingCheckIn)}
            loading={checkInMutation.isPending}
            variant="primary"
            title="Xác nhận check-in vé"
            description="Vé hợp lệ sẽ được đánh dấu đã sử dụng nguyên tử và không thể quét lại lần thứ hai."
            confirmLabel="Xác nhận vào phòng"
            cancelLabel="Hủy"
            onClose={() => {
              if (!checkInMutation.isPending) {
                setPendingCheckIn(null);
              }
            }}
            onConfirm={() => {
              if (!pendingCheckIn) return;
              attemptIdRef.current += 1;
              setCheckInError(null);
              checkInMutation.mutate({
                ...pendingCheckIn,
                attemptId: attemptIdRef.current,
              });
            }}
          />

          {lastResult && (
            <Card
              role="status"
              aria-live="polite"
              className="flex flex-col gap-3 p-6"
              style={{ borderColor: 'var(--success-foreground)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  className="inline-flex items-center gap-1.5 border bg-transparent"
                  style={{
                    color: 'var(--success-foreground)',
                    borderColor: 'var(--success-foreground)',
                  }}
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Check-in thành công
                </Badge>
              </div>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                    Khách hàng
                  </dt>
                  <dd className="font-bold text-[var(--foreground)]">{lastResult.customerName}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                    Ghế
                  </dt>
                  <dd className="text-lg font-bold text-[var(--foreground)]">
                    {lastResult.seatCode}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                    Mã vé / Mã đơn
                  </dt>
                  <dd className="font-mono text-xs font-bold text-[var(--foreground)]">
                    {lastResult.ticketCode} / {lastResult.bookingCode}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                    Thời điểm check-in
                  </dt>
                  <dd className="font-bold text-[var(--foreground)]">
                    {formatVietnamTime(lastResult.checkedInAt)}
                  </dd>
                </div>
              </dl>
            </Card>
          )}

          {errorInfo && (
            <Card role="alert" className="flex flex-col gap-2 border-[var(--destructive)] p-6">
              <div className="flex items-center gap-2 font-bold text-[var(--destructive)]">
                <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>{errorInfo.title}</span>
              </div>
              <p className="text-sm text-[var(--foreground)]">{errorInfo.message}</p>
            </Card>
          )}
        </>
      )}
    </section>
  );
}

export function StaffCheckInPage() {
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const initialShowtimeId = searchParams.get('showtimeId') || '';
  const sessionId = resolveStaffSessionId(accessToken, user);

  useEffect(() => {
    if (sessionId === 0) {
      queryClient.cancelQueries({ queryKey: staffCheckInQueryKeys.all });
      queryClient.removeQueries({ queryKey: staffCheckInQueryKeys.all });
      return;
    }
    const predicate = (query) =>
      query.queryKey[0] === staffCheckInQueryKeys.all[0] && query.queryKey[3] !== sessionId;
    queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
  }, [queryClient, sessionId]);

  return (
    <StaffCheckInForm
      key={`${initialShowtimeId}:${sessionId}`}
      initialShowtimeId={initialShowtimeId}
      accessToken={accessToken}
    />
  );
}
