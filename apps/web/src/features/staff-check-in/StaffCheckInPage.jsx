import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  ArrowRight,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  DoorOpen,
  History,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  Ticket,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { Button } from '../../components/ui/button.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import { QrCameraScanner } from './QrCameraScanner.jsx';
import {
  CheckInWindowBadge,
  ShowtimePickerDialog,
  ShowtimePosterThumb,
} from './ShowtimePickerDialog.jsx';
import {
  getShowtimeCheckInWindow,
  getStaffCheckInErrorInfo,
  resolveStaffSessionId,
  showtimeIdSchema,
  staffCheckInQueryKeys,
  staffCheckInSchema,
  submitStaffCheckIn,
  verifyStaffTicket,
} from './staff-check-in.api.js';

function playGateTone(kind) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'error' ? 'sawtooth' : 'sine';
    osc.frequency.value = kind === 'error' ? 240 : kind === 'admitted' ? 880 : 660;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (kind === 'error' ? 0.18 : 0.1));
    osc.onended = () => ctx.close().catch(() => {});
  } catch {
    // Ignore audio playback issues on restricted devices
  }
}

function StaffCheckInForm({ initialShowtimeId, accessToken }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [verification, setVerifiedTicket] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [checkInError, setCheckInError] = useState(null);
  const [recentAdmitted, setRecentAdmitted] = useState([]);
  const [selectedShowtime, setSelectedShowtime] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const mountedRef = useRef(true);
  const attemptIdRef = useRef(0);
  const activeCheckInRef = useRef(null);
  const focusTimerRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeCheckInRef.current = null;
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
    getValues,
    watch,
    setValue,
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
  const currentQrToken = watch('qrToken');
  const parsedShowtimeId = showtimeIdSchema.safeParse(currentShowtimeId);
  const cachedPickerItems = queryClient.getQueryData([
    ...staffCheckInQueryKeys.all,
    'showtime-picker',
  ]);
  const activeSelectedMeta =
    selectedShowtime && selectedShowtime.id === currentShowtimeId.trim()
      ? selectedShowtime
      : Array.isArray(cachedPickerItems)
        ? (cachedPickerItems.find((item) => item.id === currentShowtimeId.trim()) ?? null)
        : null;
  const activeCheckInWindow = activeSelectedMeta
    ? getShowtimeCheckInWindow(activeSelectedMeta.startAt, activeSelectedMeta.endAt)
    : null;
  const hasInvalidManualShowtime =
    Boolean(currentShowtimeId && currentShowtimeId.trim().length > 0) && !parsedShowtimeId.success;

  const matchesCurrentInputs = useCallback(
    ({ showtimeId, qrToken }) =>
      getValues('showtimeId').trim() === showtimeId && getValues('qrToken').trim() === qrToken,
    [getValues],
  );
  const verifiedTicket =
    verification &&
    currentShowtimeId.trim() === verification.showtimeId &&
    currentQrToken.trim() === verification.qrToken
      ? verification
      : null;

  function isCurrentAttempt(variables) {
    return (
      mountedRef.current &&
      attemptIdRef.current === variables.attemptId &&
      matchesCurrentInputs(variables)
    );
  }

  const verifyMutation = useMutation({
    mutationFn: ({ showtimeId, qrToken }) =>
      verifyStaffTicket({ showtimeId, qrToken }, { accessToken }),
    onSuccess: (data, variables) => {
      if (!isCurrentAttempt(variables)) {
        return;
      }
      if (data && data.eligible === false && data.status === 'WRONG_SHOWTIME') {
        setVerifiedTicket(null);
        setLastResult(null);
        setCheckInError({
          code: 'TICKET_WRONG_SHOWTIME',
          status: 422,
          message: 'Ticket does not belong to this showtime',
          details: {
            targetShowtimeId: data.targetShowtimeId,
            showtimeStartAt: data.showtimeStartAt,
          },
        });
        if (soundEnabled) playGateTone('error');
        return;
      }
      if (
        data?.eligible !== true ||
        data.status !== 'PENDING_CONFIRMATION' ||
        data.showtimeId?.toLowerCase() !== variables.showtimeId.toLowerCase()
      ) {
        setCheckInError({ message: 'Kết quả kiểm tra vé không hợp lệ. Hãy kiểm tra lại.' });
        return;
      }
      setCheckInError(null);
      setLastResult(null);
      setVerifiedTicket({
        ...data,
        showtimeId: variables.showtimeId,
        qrToken: variables.qrToken,
        attemptId: variables.attemptId,
      });
      if (soundEnabled) playGateTone('verified');
    },
    onError: (error, variables) => {
      if (!isCurrentAttempt(variables)) {
        return;
      }
      setVerifiedTicket(null);
      setLastResult(null);
      setCheckInError(error);
      if (soundEnabled) playGateTone('error');
    },
  });

  const checkInMutation = useMutation({
    mutationFn: ({ showtimeId, qrToken }) =>
      submitStaffCheckIn({ showtimeId, qrToken }, { accessToken }),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({
        queryKey: [...staffCheckInQueryKeys.all, 'attendees', variables.showtimeId],
      });
      if (!isCurrentAttempt(variables)) {
        return;
      }
      setVerifiedTicket(null);
      setCheckInError(null);
      setLastResult(data);
      if (data) {
        setRecentAdmitted((prev) =>
          [
            {
              ticketCode: data.ticketCode,
              seatCode: data.seatCode,
              customerName: data.customerName,
              checkedInAt: data.checkedInAt,
            },
            ...prev.filter((entry) => entry.ticketCode !== data.ticketCode),
          ].slice(0, 5),
        );
      }
      if (soundEnabled) playGateTone('admitted');
      resetField('qrToken', { defaultValue: '' });
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        if (mountedRef.current && attemptIdRef.current === variables.attemptId) {
          setFocus('qrToken');
        }
      }, 0);
    },
    onError: (error, variables) => {
      if (!isCurrentAttempt(variables)) {
        return;
      }
      setVerifiedTicket(null);
      setLastResult(null);
      setCheckInError(error);
      if (soundEnabled) playGateTone('error');
    },
    onSettled: (_data, _error, variables) => {
      if (activeCheckInRef.current?.attemptId === variables.attemptId) {
        activeCheckInRef.current = null;
      }
    },
  });

  const { mutate: verifyTicket, reset: resetVerification } = verifyMutation;
  const invalidateAttempt = useCallback(() => {
    if (activeCheckInRef.current) return;
    attemptIdRef.current += 1;
    resetVerification();
    setVerifiedTicket(null);
    setCheckInError(null);
    setLastResult(null);
  }, [resetVerification]);

  const handleFieldChange = useCallback(
    (field) => () => {
      if (activeCheckInRef.current) {
        setValue(field, activeCheckInRef.current[field], { shouldValidate: false });
        return;
      }
      invalidateAttempt();
    },
    [invalidateAttempt, setValue],
  );

  const triggerVerify = useCallback(
    (input) => {
      const parsed = staffCheckInSchema.safeParse(input);
      if (
        !parsed.success ||
        !matchesCurrentInputs(parsed.data) ||
        checkInMutation.isPending ||
        activeCheckInRef.current
      )
        return false;
      invalidateAttempt();
      verifyTicket({ ...parsed.data, attemptId: attemptIdRef.current });
      return true;
    },
    [checkInMutation.isPending, invalidateAttempt, matchesCurrentInputs, verifyTicket],
  );

  const handleSelectShowtime = useCallback(
    (item) => {
      if (activeCheckInRef.current) return;
      if (getValues('showtimeId') !== item.id) invalidateAttempt();
      setSelectedShowtime(item);
      setValue('showtimeId', item.id, { shouldValidate: true, shouldDirty: true });
      setFocus('qrToken');
    },
    [getValues, invalidateAttempt, setFocus, setValue],
  );

  const handleRedirectToTargetShowtime = useCallback(
    (targetShowtimeId) => {
      if (activeCheckInRef.current) return;
      invalidateAttempt();
      navigate(`/staff/check-ins?showtimeId=${encodeURIComponent(targetShowtimeId)}`, {
        replace: true,
      });
    },
    [invalidateAttempt, navigate],
  );

  const handleQrDetected = useCallback(
    (rawToken) => {
      if (activeCheckInRef.current) return;
      setCameraOpen(false);
      setValue('qrToken', rawToken, { shouldValidate: true, shouldDirty: true });
      if (!triggerVerify(getValues())) invalidateAttempt();
    },
    [getValues, invalidateAttempt, setValue, triggerVerify],
  );

  function confirmCheckIn() {
    if (
      !verifiedTicket ||
      checkInMutation.isPending ||
      activeCheckInRef.current ||
      !isCurrentAttempt(verifiedTicket)
    )
      return;
    const nextAttemptId = attemptIdRef.current + 1;
    attemptIdRef.current = nextAttemptId;
    activeCheckInRef.current = {
      showtimeId: verifiedTicket.showtimeId,
      qrToken: verifiedTicket.qrToken,
      attemptId: nextAttemptId,
    };
    setCameraOpen(false);
    setPickerOpen(false);
    checkInMutation.mutate({
      showtimeId: verifiedTicket.showtimeId,
      qrToken: verifiedTicket.qrToken,
      attemptId: nextAttemptId,
    });
  }

  const errorInfo = checkInError ? getStaffCheckInErrorInfo(checkInError) : null;
  const isCheckInPending = checkInMutation.isPending;
  const isBusy = verifyMutation.isPending || isCheckInPending;

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-3 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold leading-[1.3] text-[var(--foreground)]">
            Soát vé vào rạp
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Chọn suất chiếu, kiểm tra tính hợp lệ của mã QR trước rồi nhấn xác nhận cho khách vào
            rạp.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {accessToken && (
            <>
              <Button
                type="button"
                variant="outline"
                aria-pressed={soundEnabled}
                onClick={() => setSoundEnabled((v) => !v)}
              >
                {soundEnabled ? (
                  <Volume2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                ) : (
                  <VolumeX className="mr-1.5 h-4 w-4" aria-hidden="true" />
                )}
                {soundEnabled ? 'Âm báo: Bật' : 'Âm báo: Tắt'}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={isCheckInPending}
                onClick={() => {
                  if (!activeCheckInRef.current) setPickerOpen(true);
                }}
              >
                <ArrowLeftRight className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {parsedShowtimeId.success ? 'Đổi suất chiếu' : 'Chọn suất chiếu'}
              </Button>
            </>
          )}
          {parsedShowtimeId.success && (
            <Button asChild variant="outline">
              <Link to={`/staff/showtimes/${parsedShowtimeId.data}/attendees`}>
                <Users className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Danh sách khách
              </Link>
            </Button>
          )}
        </div>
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
          {/* Active Showtime Stub */}
          <Card className="p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              {activeSelectedMeta ? (
                <div className="flex min-w-0 items-center gap-4">
                  <ShowtimePosterThumb
                    posterUrl={activeSelectedMeta.moviePosterUrl}
                    title={activeSelectedMeta.movieTitle}
                    className="h-24 w-16"
                  />
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate font-display text-xl font-bold text-[var(--foreground)]">
                        {activeSelectedMeta.movieTitle}
                      </h2>
                      <Badge>{activeSelectedMeta.format}</Badge>
                      {activeSelectedMeta.movieAgeRating && (
                        <Badge>{activeSelectedMeta.movieAgeRating}</Badge>
                      )}
                      <CheckInWindowBadge windowInfo={activeCheckInWindow} />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--muted-foreground)] tabular-nums">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
                        <Clock className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                        {formatVietnamTime(activeSelectedMeta.startAt)}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="h-4 w-4" aria-hidden="true" />
                        {activeSelectedMeta.cinemaName} · {activeSelectedMeta.roomName}
                      </span>
                    </div>
                    {activeCheckInWindow && (
                      <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--foreground)] tabular-nums">
                        <DoorOpen
                          className="h-3.5 w-3.5 text-[var(--primary)]"
                          aria-hidden="true"
                        />
                        Thời gian check-in: {activeCheckInWindow.rangeLabel}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  <div
                    aria-hidden="true"
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-dashed border-[var(--border)] bg-[var(--background)]/50 text-[var(--muted-foreground)]"
                  >
                    <Ticket className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-[var(--foreground)]">
                      {parsedShowtimeId.success
                        ? 'Đã gắn ID suất chiếu thủ công'
                        : 'Chưa chọn suất chiếu'}
                    </h2>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      {parsedShowtimeId.success
                        ? 'Nhấn "Đổi suất chiếu" để chọn theo phim, phòng, khung giờ soát vé hoặc tiếp tục kiểm tra mã QR.'
                        : 'Nhấn "Chọn suất chiếu" để lọc theo phim, phòng, ngày, định dạng hoặc dán UUID bên dưới.'}
                    </p>
                  </div>
                </div>
              )}

              <Button
                type="button"
                variant={activeSelectedMeta ? 'outline' : 'primary'}
                className="shrink-0"
                disabled={isCheckInPending}
                onClick={() => {
                  if (!activeCheckInRef.current) setPickerOpen(true);
                }}
              >
                <ArrowLeftRight className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {activeSelectedMeta || parsedShowtimeId.success
                  ? 'Đổi suất chiếu'
                  : 'Chọn suất chiếu'}
              </Button>
            </div>
          </Card>

          {/* Main 2-column Gate Console */}
          <div className="grid gap-6 lg:grid-cols-[1.05fr_0.95fr] lg:items-start">
            {/* Left Box: Showtime ID + QR Input + Camera + Verify Action */}
            <Card className="p-6">
              <form
                onSubmit={handleSubmit((values) => {
                  triggerVerify(values);
                })}
                noValidate
                className="flex flex-col gap-4"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-bold text-[var(--foreground)]">
                    Nhập & kiểm tra vé
                  </h2>
                </div>

                <Input
                  label="ID suất chiếu (UUID)"
                  type="text"
                  placeholder="Chọn ở trên hoặc dán UUID suất chiếu"
                  autoComplete="off"
                  className="font-mono text-sm"
                  disabled={isCheckInPending}
                  error={errors.showtimeId?.message}
                  {...register('showtimeId', { onChange: handleFieldChange('showtimeId') })}
                />

                {hasInvalidManualShowtime && !errors.showtimeId && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-lg border border-[var(--destructive)] bg-[var(--destructive)]/10 p-3 text-xs text-[var(--destructive)]"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      ID suất chiếu chưa đúng định dạng UUID hợp lệ. Hãy chọn suất chiếu từ danh
                      sách hoặc kiểm tra lại mã đã dán.
                    </span>
                  </div>
                )}

                <Input
                  label="Mã QR vé"
                  type="text"
                  placeholder="Quét bằng camera, máy quét USB hoặc dán mã QR"
                  autoComplete="off"
                  className="font-mono text-sm"
                  disabled={isCheckInPending}
                  error={errors.qrToken?.message}
                  {...register('qrToken', { onChange: handleFieldChange('qrToken') })}
                />

                <QrCameraScanner
                  active={cameraOpen && !isCheckInPending}
                  onDetect={handleQrDetected}
                  onClose={() => setCameraOpen(false)}
                />

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button type="submit" variant="primary" disabled={isBusy}>
                    <ScanLine className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    {verifyMutation.isPending ? 'Đang kiểm tra vé…' : 'Kiểm tra vé'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isCheckInPending}
                    onClick={() => {
                      if (!activeCheckInRef.current) setCameraOpen((prev) => !prev);
                    }}
                  >
                    <Camera className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    {cameraOpen ? 'Ẩn camera QR' : 'Quét QR bằng camera'}
                  </Button>
                </div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Bước kiểm tra không làm thay đổi trạng thái vé; mã QR không lưu vào bộ nhớ trình
                  duyệt.
                </p>
              </form>
            </Card>

            {/* Right Box: Verification Result & Admission Confirmation */}
            <div className="flex flex-col gap-4">
              <Card className="p-6">
                <h2 className="mb-4 font-display text-lg font-bold text-[var(--foreground)]">
                  Kết quả kiểm tra
                </h2>

                {verifiedTicket && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex flex-col gap-4 rounded-xl border p-4"
                    style={{ borderColor: 'var(--primary)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Badge
                        className="inline-flex items-center gap-1.5 border bg-transparent"
                        style={{
                          color: 'var(--primary)',
                          borderColor: 'var(--primary)',
                        }}
                      >
                        <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                        Hợp lệ, chờ xác nhận
                      </Badge>
                    </div>

                    <dl className="grid gap-3 text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-xs text-[var(--muted-foreground)]">Khách hàng</dt>
                        <dd className="mt-0.5 font-bold text-[var(--foreground)]">
                          {verifiedTicket.customerName}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[var(--muted-foreground)]">Ghế</dt>
                        <dd className="mt-0.5 text-3xl font-extrabold tabular-nums text-[var(--foreground)]">
                          {verifiedTicket.seatCode}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[var(--muted-foreground)]">Mã vé / Mã đơn</dt>
                        <dd className="mt-0.5 font-mono text-xs font-bold text-[var(--foreground)]">
                          {verifiedTicket.ticketCode} / {verifiedTicket.bookingCode}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[var(--muted-foreground)]">Suất chiếu</dt>
                        <dd className="mt-0.5 text-xs font-medium text-[var(--foreground)]">
                          {activeSelectedMeta
                            ? `${activeSelectedMeta.movieTitle} · ${activeSelectedMeta.roomName}`
                            : formatVietnamTime(verifiedTicket.showtimeStartAt)}
                        </dd>
                      </div>
                    </dl>

                    <div className="flex flex-wrap items-center gap-2.5 border-t border-[var(--border)] pt-3">
                      <Button
                        type="button"
                        variant="primary"
                        disabled={checkInMutation.isPending}
                        onClick={confirmCheckIn}
                      >
                        <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        {checkInMutation.isPending ? 'Đang xác nhận…' : 'Xác nhận vào rạp'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={checkInMutation.isPending}
                        onClick={() => {
                          invalidateAttempt();
                          resetField('qrToken', { defaultValue: '' });
                          setFocus('qrToken');
                        }}
                      >
                        <X className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        Hủy
                      </Button>
                    </div>
                  </div>
                )}

                {!verifiedTicket && lastResult && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex flex-col gap-4 rounded-xl border p-4"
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
                        <dt className="text-xs text-[var(--muted-foreground)]">Khách hàng</dt>
                        <dd className="mt-0.5 font-bold text-[var(--foreground)]">
                          {lastResult.customerName}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[var(--muted-foreground)]">Ghế</dt>
                        <dd className="mt-0.5 text-3xl font-extrabold tabular-nums text-[var(--foreground)]">
                          {lastResult.seatCode}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[var(--muted-foreground)]">Mã vé / Mã đơn</dt>
                        <dd className="mt-0.5 font-mono text-xs font-bold text-[var(--foreground)]">
                          {lastResult.ticketCode} / {lastResult.bookingCode}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[var(--muted-foreground)]">
                          Thời điểm check-in
                        </dt>
                        <dd className="mt-0.5 font-medium tabular-nums text-[var(--foreground)]">
                          {formatVietnamTime(lastResult.checkedInAt)}
                        </dd>
                      </div>
                    </dl>
                  </div>
                )}

                {!verifiedTicket && !lastResult && errorInfo && (
                  <div
                    role="alert"
                    className="flex items-start gap-3 rounded-xl border p-4"
                    style={{ borderColor: 'var(--destructive)' }}
                  >
                    <ShieldAlert
                      className="mt-0.5 h-5 w-5 shrink-0"
                      style={{ color: 'var(--destructive)' }}
                      aria-hidden="true"
                    />
                    <div className="flex flex-col gap-2 text-sm">
                      <p className="font-bold" style={{ color: 'var(--destructive)' }}>
                        {errorInfo.title}
                      </p>
                      <p className="text-[var(--foreground)]">{errorInfo.message}</p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {errorInfo.targetShowtimeId && (
                          <Button
                            type="button"
                            variant="primary"
                            onClick={() =>
                              handleRedirectToTargetShowtime(errorInfo.targetShowtimeId)
                            }
                          >
                            <ArrowRight className="mr-1.5 h-4 w-4" aria-hidden="true" />
                            Chuyển sang suất chiếu hợp lệ
                          </Button>
                        )}
                        {checkInError?.code === 'TICKET_WRONG_SHOWTIME' &&
                          !errorInfo.targetShowtimeId && (
                            <Button
                              type="button"
                              variant="outline"
                              disabled={isCheckInPending}
                              onClick={() => {
                                if (!activeCheckInRef.current) setPickerOpen(true);
                              }}
                            >
                              <ArrowLeftRight className="mr-1.5 h-4 w-4" aria-hidden="true" />
                              Chọn lại suất chiếu
                            </Button>
                          )}
                      </div>
                    </div>
                  </div>
                )}

                {!verifiedTicket && !lastResult && !errorInfo && (
                  <div className="space-y-2 text-sm text-[var(--muted-foreground)]">
                    <p className="font-medium text-[var(--foreground)]">Chờ kiểm tra vé</p>
                    <p className="text-xs leading-relaxed">
                      Quét hoặc nhập mã QR ở cột bên trái rồi nhấn <strong>Kiểm tra vé</strong>. Nếu
                      vé hợp lệ, thông tin ghế và nút <strong>Xác nhận vào rạp</strong> sẽ hiển thị
                      tại đây.
                    </p>
                  </div>
                )}
              </Card>

              {/* Session Recent Admissions History (zero QR tokens stored) */}
              {recentAdmitted.length > 0 && (
                <Card className="p-5">
                  <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
                    <History className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                    Vừa cho vào rạp ({recentAdmitted.length})
                  </div>
                  <ul className="divide-y divide-[var(--border)] text-xs">
                    {recentAdmitted.map((item) => (
                      <li
                        key={item.ticketCode}
                        className="flex items-center justify-between gap-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Badge className="font-bold tabular-nums">{item.seatCode}</Badge>
                          <span className="truncate font-medium text-[var(--foreground)]">
                            {item.customerName}
                          </span>
                        </div>
                        <span className="shrink-0 tabular-nums text-[var(--muted-foreground)]">
                          {formatVietnamTime(item.checkedInAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          </div>

          <ShowtimePickerDialog
            open={pickerOpen && !isCheckInPending}
            selectedShowtimeId={parsedShowtimeId.success ? parsedShowtimeId.data : ''}
            onSelect={handleSelectShowtime}
            onClose={() => setPickerOpen(false)}
          />
        </>
      )}
    </section>
  );
}

export function StaffCheckInPage() {
  const { accessToken, user } = useAuth();
  const [searchParams] = useSearchParams();
  const initialShowtimeId = searchParams.get('showtimeId') ?? '';
  const sessionId = resolveStaffSessionId(accessToken, user);

  return (
    <StaffCheckInForm
      key={`staff-check-in-${sessionId}-${initialShowtimeId}`}
      initialShowtimeId={initialShowtimeId}
      accessToken={accessToken}
    />
  );
}
