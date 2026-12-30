import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  ArrowRight,
  Ban,
  Camera,
  CheckCircle2,
  ChevronDown,
  Clock,
  History,
  ImageUp,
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
import { formatVietnamCompactTime } from '../../lib/format.js';
import { QrCameraScanner } from './QrCameraScanner.jsx';
import { decodeQrFromImageFile } from './qr-image-decode.js';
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

function getErrorVisualMeta(errorCode) {
  switch (errorCode) {
    case 'TICKET_ALREADY_USED':
      return {
        Icon: History,
        accent: 'var(--warning-foreground)',
        badgeLabel: 'Đã sử dụng',
      };
    case 'TICKET_CANCELLED':
      return {
        Icon: Ban,
        accent: 'var(--destructive)',
        badgeLabel: 'Bị hủy',
      };
    case 'TICKET_WRONG_SHOWTIME':
      return {
        Icon: ArrowLeftRight,
        accent: 'var(--warning-foreground)',
        badgeLabel: 'Sai suất',
      };
    case 'CHECKIN_WINDOW_CLOSED':
      return {
        Icon: Clock,
        accent: 'var(--info-foreground)',
        badgeLabel: 'Ngoài giờ',
      };
    default:
      return {
        Icon: ShieldAlert,
        accent: 'var(--destructive)',
        badgeLabel: 'Không hợp lệ',
      };
  }
}

function StaffCheckInForm({ initialShowtimeId, accessToken }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [verification, setVerification] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [checkInError, setCheckInError] = useState(null);
  const [imageError, setImageError] = useState(null);
  const [decodingImage, setDecodingImage] = useState(false);
  const [recentAdmitted, setRecentAdmitted] = useState([]);
  const [selectedShowtime, setSelectedShowtime] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const mountedRef = useRef(true);
  const attemptIdRef = useRef(0);
  const imageDecodeIdRef = useRef(0);
  const activeCheckInRef = useRef(null);
  const focusTimerRef = useRef(null);
  const quickFileInputRef = useRef(null);
  const resultCardRef = useRef(null);
  const lastUrlShowtimeIdRef = useRef(initialShowtimeId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeCheckInRef.current = null;
      attemptIdRef.current += 1;
      imageDecodeIdRef.current += 1;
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
    getValues,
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

  // Sync external URL navigation (e.g. Back/Forward or route change from showtime A -> B)
  // WITHOUT unmounting during our own wrong-showtime redirect.
  useEffect(() => {
    if (initialShowtimeId === lastUrlShowtimeIdRef.current) return;
    lastUrlShowtimeIdRef.current = initialShowtimeId;
    attemptIdRef.current += 1;
    imageDecodeIdRef.current += 1;
    activeCheckInRef.current = null;
    setDecodingImage(false);
    setSelectedShowtime(null);
    setVerification(null);
    setCheckInError(null);
    setLastResult(null);
    setImageError(null);
    setValue('showtimeId', initialShowtimeId, { shouldValidate: false, shouldDirty: false });
    resetField('qrToken', { defaultValue: '' });
  }, [initialShowtimeId, resetField, setValue]);

  const currentShowtimeId = watch('showtimeId') ?? '';
  const currentQrToken = watch('qrToken') ?? '';
  const normalizedShowtimeId = currentShowtimeId.trim();
  const normalizedQrToken = currentQrToken.trim();
  const parsedShowtimeId = showtimeIdSchema.safeParse(currentShowtimeId);

  const cachedPickerItems = queryClient.getQueryData([
    ...staffCheckInQueryKeys.all,
    'showtime-picker',
  ]);
  const activeSelectedMeta =
    selectedShowtime && selectedShowtime.id === normalizedShowtimeId
      ? selectedShowtime
      : Array.isArray(cachedPickerItems)
        ? (cachedPickerItems.find((item) => item.id === normalizedShowtimeId) ?? null)
        : null;
  const activeCheckInWindow = activeSelectedMeta
    ? getShowtimeCheckInWindow(activeSelectedMeta.startAt, activeSelectedMeta.endAt)
    : null;
  const hasInvalidManualShowtime =
    Boolean(normalizedShowtimeId.length > 0) && !parsedShowtimeId.success;

  const matchesCurrentInputs = useCallback(
    ({ showtimeId, qrToken }) =>
      (getValues('showtimeId') ?? '').trim() === showtimeId &&
      (getValues('qrToken') ?? '').trim() === qrToken,
    [getValues],
  );

  // Derived strict match check: never show or allow admitting a ticket that no longer matches
  // the current showtimeId and qrToken in the form.
  const effectiveVerifiedTicket =
    verification &&
    verification.showtimeId === normalizedShowtimeId &&
    verification.qrToken === normalizedQrToken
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
        setVerification(null);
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
        setVerification(null);
        setLastResult(null);
        setCheckInError({ message: 'Kết quả kiểm tra vé không hợp lệ. Hãy kiểm tra lại.' });
        return;
      }
      setCheckInError(null);
      setLastResult(null);
      setVerification({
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
      setVerification(null);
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
      setVerification(null);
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
      setVerification(null);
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
    imageDecodeIdRef.current += 1;
    setDecodingImage(false);
    resetVerification();
    setVerification(null);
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
      if (field === 'showtimeId') {
        setSelectedShowtime(null);
      } else {
        setImageError(null);
      }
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
      ) {
        return false;
      }
      invalidateAttempt();
      setImageError(null);
      verifyTicket({ ...parsed.data, attemptId: attemptIdRef.current });
      return true;
    },
    [checkInMutation.isPending, invalidateAttempt, matchesCurrentInputs, verifyTicket],
  );

  const handleSelectShowtime = useCallback(
    (item) => {
      if (activeCheckInRef.current || checkInMutation.isPending) return;
      if ((getValues('showtimeId') ?? '') !== item.id) {
        invalidateAttempt();
      }
      setSelectedShowtime(item);
      setValue('showtimeId', item.id, { shouldValidate: true, shouldDirty: true });
      setImageError(null);
      setFocus('qrToken');
    },
    [checkInMutation.isPending, getValues, invalidateAttempt, setFocus, setValue],
  );

  const handleRedirectToTargetShowtime = useCallback(
    (targetShowtimeId) => {
      if (activeCheckInRef.current || checkInMutation.isPending) return;
      const latestQrToken = (getValues('qrToken') ?? '').trim();
      const matched = Array.isArray(cachedPickerItems)
        ? (cachedPickerItems.find((item) => item.id === targetShowtimeId) ?? null)
        : null;
      lastUrlShowtimeIdRef.current = targetShowtimeId;
      setSelectedShowtime(matched);
      setValue('showtimeId', targetShowtimeId, { shouldValidate: true, shouldDirty: true });
      invalidateAttempt();
      navigate(`/staff/check-ins?showtimeId=${encodeURIComponent(targetShowtimeId)}`, {
        replace: true,
      });
      if (latestQrToken) {
        triggerVerify({ showtimeId: targetShowtimeId, qrToken: latestQrToken });
      }
    },
    [
      cachedPickerItems,
      checkInMutation.isPending,
      getValues,
      invalidateAttempt,
      navigate,
      setValue,
      triggerVerify,
    ],
  );

  const getInputRevision = useCallback(() => attemptIdRef.current, []);
  const handleQrDetected = useCallback(
    (rawToken) => {
      if (!mountedRef.current || activeCheckInRef.current || checkInMutation.isPending) return;
      const cleaned = rawToken.trim();
      setCameraOpen(false);
      setImageError(null);
      invalidateAttempt();
      setValue('qrToken', cleaned, { shouldValidate: true, shouldDirty: true });
      if (!triggerVerify(getValues())) {
        invalidateAttempt();
      }
    },
    [checkInMutation.isPending, getValues, invalidateAttempt, setValue, triggerVerify],
  );

  const handleQuickImageSelected = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || activeCheckInRef.current || checkInMutation.isPending) return;

    const decodeId = imageDecodeIdRef.current + 1;
    imageDecodeIdRef.current = decodeId;
    const expectedAttempt = attemptIdRef.current;
    const expectedShowtime = (getValues('showtimeId') ?? '').trim();
    const expectedQr = (getValues('qrToken') ?? '').trim();

    const isStale = () =>
      !mountedRef.current ||
      imageDecodeIdRef.current !== decodeId ||
      attemptIdRef.current !== expectedAttempt ||
      Boolean(activeCheckInRef.current) ||
      (getValues('showtimeId') ?? '').trim() !== expectedShowtime ||
      (getValues('qrToken') ?? '').trim() !== expectedQr;

    setImageError(null);
    setDecodingImage(true);
    try {
      const decoded = await decodeQrFromImageFile(file);
      if (isStale()) return;
      if (decoded) {
        handleQrDetected(decoded);
      } else {
        setImageError(
          'Không nhận diện được mã QR từ ảnh này. Hãy chọn ảnh rõ nét hoặc chụp thẳng màn hình vé.',
        );
      }
    } catch {
      if (isStale()) return;
      setImageError('Không thể đọc file ảnh đã chọn.');
    } finally {
      if (mountedRef.current && imageDecodeIdRef.current === decodeId) {
        setDecodingImage(false);
      }
    }
  };

  function handleConfirmCheckIn() {
    if (
      !effectiveVerifiedTicket ||
      checkInMutation.isPending ||
      activeCheckInRef.current ||
      !isCurrentAttempt(effectiveVerifiedTicket)
    ) {
      return;
    }
    const nextAttemptId = attemptIdRef.current + 1;
    attemptIdRef.current = nextAttemptId;
    imageDecodeIdRef.current += 1;
    setDecodingImage(false);
    activeCheckInRef.current = {
      showtimeId: effectiveVerifiedTicket.showtimeId,
      qrToken: effectiveVerifiedTicket.qrToken,
      attemptId: nextAttemptId,
    };
    setCameraOpen(false);
    setPickerOpen(false);
    checkInMutation.mutate({
      showtimeId: effectiveVerifiedTicket.showtimeId,
      qrToken: effectiveVerifiedTicket.qrToken,
      attemptId: nextAttemptId,
    });
  }

  const errorInfo = checkInError ? getStaffCheckInErrorInfo(checkInError) : null;
  const errorVisual = errorInfo ? getErrorVisualMeta(checkInError?.code) : null;
  const isVerifying = verifyMutation.isPending;
  const isCheckInPending = checkInMutation.isPending;
  const isBusy = isVerifying || isCheckInPending;
  const hasActiveResult = Boolean(effectiveVerifiedTicket || lastResult || errorInfo);

  useEffect(() => {
    if (!hasActiveResult) return;
    const el = resultCardRef.current;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [
    hasActiveResult,
    effectiveVerifiedTicket?.ticketCode,
    lastResult?.ticketCode,
    checkInError?.code,
  ]);

  const manualDetailsOpen = manualOpen || hasInvalidManualShowtime || Boolean(errors.showtimeId);

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-3 py-4 sm:gap-5 sm:px-4 sm:py-7">
      <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] pb-3 sm:pb-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold leading-[1.25] text-[var(--foreground)] sm:text-3xl">
            Soát vé
          </h1>
          <p className="mt-0.5 hidden text-sm text-[var(--muted-foreground)] sm:block">
            Quét hoặc nhập mã QR để kiểm tra hợp lệ trước khi xác nhận vào rạp.
          </p>
        </div>

        {accessToken && (
          <Button
            type="button"
            variant="outline"
            aria-pressed={soundEnabled}
            aria-label={soundEnabled ? 'Âm báo: Bật' : 'Âm báo: Tắt'}
            onClick={() => setSoundEnabled((v) => !v)}
            className="min-h-10 shrink-0 px-2.5 sm:px-3.5"
          >
            {soundEnabled ? (
              <Volume2 className="h-4 w-4 sm:mr-1.5" aria-hidden="true" />
            ) : (
              <VolumeX className="h-4 w-4 sm:mr-1.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{soundEnabled ? 'Âm báo: Bật' : 'Âm báo: Tắt'}</span>
          </Button>
        )}
      </header>

      {!accessToken ? (
        <Card
          role="region"
          aria-label="Yêu cầu đăng nhập nhân viên"
          className="flex flex-col gap-4 p-5 sm:p-6"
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
          {/* Active Showtime Summary (single picker button, compact on mobile) */}
          <Card className="p-3.5 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              {activeSelectedMeta ? (
                <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                  <ShowtimePosterThumb
                    posterUrl={activeSelectedMeta.moviePosterUrl}
                    title={activeSelectedMeta.movieTitle}
                    className="h-18 w-12 sm:h-22 sm:w-15"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="truncate font-display text-lg font-bold leading-snug text-[var(--foreground)] sm:text-xl">
                        {activeSelectedMeta.movieTitle}
                      </h2>
                      {activeSelectedMeta.movieAgeRating && (
                        <Badge className="shrink-0 text-[11px]">
                          {activeSelectedMeta.movieAgeRating}
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-[var(--foreground)] tabular-nums">
                      {formatVietnamCompactTime(activeSelectedMeta.startAt)}
                    </p>
                    <p className="truncate text-xs text-[var(--muted-foreground)] sm:text-sm">
                      {activeSelectedMeta.roomName} · {activeSelectedMeta.format}
                      {activeSelectedMeta.cinemaName ? ` · ${activeSelectedMeta.cinemaName}` : ''}
                    </p>
                    <div className="pt-0.5">
                      <CheckInWindowBadge windowInfo={activeCheckInWindow} />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    aria-hidden="true"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-dashed border-[var(--border)] bg-[var(--background)]/50 text-[var(--muted-foreground)]"
                  >
                    <Ticket className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-semibold text-[var(--foreground)]">
                      {parsedShowtimeId.success ? 'Suất chiếu đã chọn' : 'Chưa chọn suất chiếu'}
                    </h2>
                    <p className="truncate text-xs text-[var(--muted-foreground)]">
                      {parsedShowtimeId.success
                        ? `${parsedShowtimeId.data.slice(0, 8)}… · Sẵn sàng soát vé`
                        : 'Chọn suất chiếu để bắt đầu soát vé.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant={activeSelectedMeta || parsedShowtimeId.success ? 'outline' : 'primary'}
                  disabled={isCheckInPending}
                  onClick={() => {
                    if (!activeCheckInRef.current) setPickerOpen(true);
                  }}
                  className="min-h-10 flex-1 sm:flex-none"
                >
                  <ArrowLeftRight className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {activeSelectedMeta || parsedShowtimeId.success ? 'Đổi suất' : 'Chọn suất chiếu'}
                </Button>
                {parsedShowtimeId.success && (
                  <Button asChild variant="outline" className="min-h-10 flex-1 sm:flex-none">
                    <Link to={`/staff/showtimes/${parsedShowtimeId.data}/attendees`}>
                      <Users className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      DS khách
                    </Link>
                  </Button>
                )}
              </div>
            </div>
          </Card>

          {/* Main Console: on mobile, active result renders right above the form so actions stay in view */}
          <div className="grid gap-4 sm:gap-5 lg:grid-cols-[1.05fr_0.95fr] lg:items-start">
            {/* Result & Admission Confirmation */}
            <div
              ref={resultCardRef}
              style={{ scrollMarginTop: 'calc(var(--header-h, 90px) + 12px)' }}
              className={`flex flex-col gap-3 sm:gap-4 ${
                hasActiveResult ? 'order-first lg:order-2' : 'order-2'
              }`}
            >
              <Card className={`p-4 sm:p-5 ${!hasActiveResult ? 'hidden lg:block' : ''}`}>
                <h2 className="mb-3 font-display text-base font-bold text-[var(--foreground)] sm:text-lg">
                  Kết quả kiểm tra
                </h2>

                {effectiveVerifiedTicket && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex flex-col gap-3.5 rounded-xl border p-3.5 sm:p-4"
                    style={{
                      borderColor: 'var(--success-foreground)',
                      backgroundColor:
                        'color-mix(in srgb, var(--success-foreground) 6%, transparent)',
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Badge
                        className="inline-flex items-center gap-1.5 border bg-transparent"
                        style={{
                          color: 'var(--success-foreground)',
                          borderColor: 'var(--success-foreground)',
                        }}
                      >
                        <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                        Vé hợp lệ · chờ xác nhận
                      </Badge>
                    </div>

                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <p className="truncate text-base font-bold text-[var(--foreground)]">
                          {effectiveVerifiedTicket.customerName}
                        </p>
                        <p className="truncate text-xs text-[var(--muted-foreground)]">
                          {activeSelectedMeta
                            ? `${activeSelectedMeta.movieTitle} · ${activeSelectedMeta.roomName}`
                            : formatVietnamCompactTime(effectiveVerifiedTicket.showtimeStartAt)}
                        </p>
                        {activeSelectedMeta && (
                          <p className="text-xs text-[var(--muted-foreground)] tabular-nums">
                            {formatVietnamCompactTime(activeSelectedMeta.startAt)}
                          </p>
                        )}
                      </div>
                      <div className="shrink-0 text-right">
                        <span className="block text-[11px] font-medium text-[var(--muted-foreground)]">
                          Ghế
                        </span>
                        <span className="text-3xl font-extrabold leading-none tabular-nums text-[var(--foreground)]">
                          {effectiveVerifiedTicket.seatCode}
                        </span>
                      </div>
                    </div>

                    <p className="font-mono text-xs text-[var(--muted-foreground)]">
                      {effectiveVerifiedTicket.ticketCode} / {effectiveVerifiedTicket.bookingCode}
                    </p>

                    <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-3 sm:flex-row sm:items-center">
                      <Button
                        type="button"
                        variant="primary"
                        disabled={isCheckInPending}
                        onClick={handleConfirmCheckIn}
                        className="min-h-11 w-full sm:w-auto sm:flex-1"
                      >
                        <CheckCircle2 className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        {isCheckInPending ? 'Đang xác nhận…' : 'Xác nhận vào rạp'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isCheckInPending}
                        onClick={() => {
                          invalidateAttempt();
                          resetField('qrToken', { defaultValue: '' });
                          setFocus('qrToken');
                        }}
                        className="min-h-11 w-full sm:w-auto"
                      >
                        <X className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        Hủy
                      </Button>
                    </div>
                  </div>
                )}

                {!effectiveVerifiedTicket && lastResult && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex flex-col gap-3 rounded-xl border p-3.5 sm:p-4"
                    style={{
                      borderColor: 'var(--success-foreground)',
                      backgroundColor:
                        'color-mix(in srgb, var(--success-foreground) 8%, transparent)',
                    }}
                  >
                    <Badge
                      className="inline-flex w-fit items-center gap-1.5 border bg-transparent"
                      style={{
                        color: 'var(--success-foreground)',
                        borderColor: 'var(--success-foreground)',
                      }}
                    >
                      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Check-in thành công
                    </Badge>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-base font-bold text-[var(--foreground)]">
                          {lastResult.customerName}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-[var(--muted-foreground)]">
                          {lastResult.ticketCode} / {lastResult.bookingCode}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--muted-foreground)] tabular-nums">
                          {formatVietnamCompactTime(lastResult.checkedInAt)}
                        </p>
                      </div>
                      <span className="shrink-0 text-3xl font-extrabold leading-none tabular-nums text-[var(--foreground)]">
                        {lastResult.seatCode}
                      </span>
                    </div>
                  </div>
                )}

                {!effectiveVerifiedTicket && !lastResult && errorInfo && errorVisual && (
                  <div
                    role="alert"
                    className="flex flex-col gap-3 rounded-xl border p-3.5 sm:p-4"
                    style={{
                      borderColor: errorVisual.accent,
                      backgroundColor: `color-mix(in srgb, ${errorVisual.accent} 7%, transparent)`,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge
                        className="inline-flex items-center gap-1.5 border bg-transparent"
                        style={{ color: errorVisual.accent, borderColor: errorVisual.accent }}
                      >
                        <errorVisual.Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        {errorVisual.badgeLabel}
                      </Badge>
                    </div>
                    <div className="space-y-1 text-sm">
                      <p className="font-bold" style={{ color: errorVisual.accent }}>
                        {errorInfo.title}
                      </p>
                      <p className="text-[var(--foreground)]">{errorInfo.message}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {errorInfo.targetShowtimeId && (
                        <Button
                          type="button"
                          variant="primary"
                          disabled={isCheckInPending}
                          onClick={() => handleRedirectToTargetShowtime(errorInfo.targetShowtimeId)}
                          className="w-full sm:w-auto"
                        >
                          <ArrowRight className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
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
                )}

                {!hasActiveResult && (
                  <div className="space-y-1.5 text-sm text-[var(--muted-foreground)]">
                    <p className="font-medium text-[var(--foreground)]">Chờ kiểm tra vé</p>
                    <p className="text-xs leading-relaxed">
                      Quét hoặc nhập mã QR rồi nhấn <strong>Kiểm tra vé</strong>. Thông tin ghế và
                      nút xác nhận sẽ xuất hiện tại đây.
                    </p>
                  </div>
                )}
              </Card>

              {/* Collapsible Recent Admissions History (zero QR tokens stored) */}
              {recentAdmitted.length > 0 && (
                <Card className="overflow-hidden p-0">
                  <details className="group">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-[var(--foreground)] marker:content-none">
                      <span className="inline-flex items-center gap-2">
                        <History className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                        Vừa cho vào rạp ({recentAdmitted.length})
                      </span>
                      <ChevronDown
                        className="h-4 w-4 text-[var(--muted-foreground)] transition-transform group-open:rotate-180"
                        aria-hidden="true"
                      />
                    </summary>
                    <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)] px-4 text-xs">
                      {recentAdmitted.map((item) => (
                        <li
                          key={item.ticketCode}
                          className="flex items-center justify-between gap-3 py-2.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <Badge className="shrink-0 font-bold tabular-nums">
                              {item.seatCode}
                            </Badge>
                            <span className="truncate font-medium text-[var(--foreground)]">
                              {item.customerName}
                            </span>
                          </div>
                          <span className="shrink-0 tabular-nums text-[var(--muted-foreground)]">
                            {formatVietnamCompactTime(item.checkedInAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                </Card>
              )}
            </div>

            {/* Scan & Manual QR Input Card */}
            <Card className="order-1 p-4 sm:p-5 lg:order-1">
              <form
                onSubmit={handleSubmit((values) => {
                  triggerVerify(values);
                })}
                noValidate
                className="flex flex-col gap-3.5 sm:gap-4"
              >
                {/* Mobile-first primary QR scan trigger */}
                <div className="flex flex-col gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={isCheckInPending}
                    onClick={() => {
                      if (!activeCheckInRef.current) setCameraOpen((prev) => !prev);
                    }}
                    className="min-h-12 w-full text-base font-bold sm:min-h-11 sm:text-sm"
                  >
                    <Camera className="mr-2 h-5 w-5 shrink-0 sm:h-4 sm:w-4" aria-hidden="true" />
                    {cameraOpen ? 'Đóng camera quét QR' : 'Quét mã QR'}
                  </Button>
                </div>

                <QrCameraScanner
                  active={cameraOpen && !isCheckInPending}
                  onDetect={handleQrDetected}
                  onClose={() => setCameraOpen(false)}
                  getInputRevision={getInputRevision}
                />

                <div className="space-y-2.5 border-t border-[var(--border)]/70 pt-3">
                  <Input
                    label="Mã QR vé"
                    type="text"
                    placeholder="Nhập hoặc dán mã QR"
                    autoComplete="off"
                    disabled={isCheckInPending}
                    className="font-mono text-sm"
                    error={errors.qrToken?.message}
                    {...register('qrToken', { onChange: handleFieldChange('qrToken') })}
                  />

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Button
                      type="submit"
                      variant="outline"
                      disabled={isBusy}
                      className="min-h-11 w-full sm:flex-1"
                    >
                      <ScanLine className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      {isVerifying ? 'Đang kiểm tra vé…' : 'Kiểm tra vé'}
                    </Button>

                    <input
                      ref={quickFileInputRef}
                      type="file"
                      accept="image/*"
                      disabled={isCheckInPending}
                      onChange={handleQuickImageSelected}
                      className="sr-only"
                      aria-label="Chọn ảnh QR từ thiết bị"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={decodingImage || isCheckInPending}
                      onClick={() => quickFileInputRef.current?.click()}
                      className="min-h-10 w-full sm:w-auto"
                    >
                      <ImageUp className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      {decodingImage ? 'Đang giải mã…' : 'Chọn ảnh QR'}
                    </Button>
                  </div>

                  {imageError && (
                    <p role="alert" className="text-xs font-medium text-[var(--destructive)]">
                      {imageError}
                    </p>
                  )}
                </div>

                {/* Collapsible manual UUID showtime input */}
                <details
                  open={manualDetailsOpen}
                  onToggle={(event) => setManualOpen(event.currentTarget.open)}
                  className="group rounded-lg border border-[var(--border)]/70 bg-[var(--background)]/35"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-[var(--muted-foreground)] marker:content-none">
                    <span>Nhập suất thủ công (UUID)</span>
                    <ChevronDown
                      className="h-3.5 w-3.5 transition-transform group-open:rotate-180"
                      aria-hidden="true"
                    />
                  </summary>
                  <div className="space-y-2.5 border-t border-[var(--border)]/60 p-3">
                    <Input
                      label="ID suất chiếu (UUID)"
                      type="text"
                      placeholder="Chọn ở trên hoặc dán UUID suất chiếu"
                      autoComplete="off"
                      disabled={isCheckInPending}
                      className="font-mono text-xs sm:text-sm"
                      error={errors.showtimeId?.message}
                      {...register('showtimeId', { onChange: handleFieldChange('showtimeId') })}
                    />

                    {hasInvalidManualShowtime && !errors.showtimeId && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-lg border border-[var(--destructive)] bg-[var(--destructive)]/10 p-2.5 text-xs text-[var(--destructive)]"
                      >
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          ID suất chiếu chưa đúng định dạng UUID hợp lệ. Hãy chọn suất chiếu từ danh
                          sách hoặc kiểm tra lại mã đã dán.
                        </span>
                      </div>
                    )}
                  </div>
                </details>

                <details className="text-xs text-[var(--muted-foreground)]">
                  <summary className="cursor-pointer font-medium hover:text-[var(--foreground)]">
                    Lưu ý soát vé
                  </summary>
                  <p className="mt-1.5 leading-relaxed">
                    Bước kiểm tra không làm thay đổi trạng thái vé; mã QR không lưu vào bộ nhớ trình
                    duyệt. Ghế và suất chiếu chỉ được ghi nhận khi bạn nhấn{' '}
                    <strong>Xác nhận vào rạp</strong>.
                  </p>
                </details>
              </form>
            </Card>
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
      key={`staff-check-in-${sessionId}`}
      initialShowtimeId={initialShowtimeId}
      accessToken={accessToken}
    />
  );
}
