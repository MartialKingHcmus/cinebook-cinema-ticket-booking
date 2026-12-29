import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm, useWatch } from 'react-hook-form';
import { Clock3, Minus, Plus, ShoppingBag, Ticket } from 'lucide-react';
import { z } from 'zod';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import { authApi, authQueryKeys } from '../auth/index.js';
import { sandboxPaymentUrl } from '../payment-result/index.js';
import {
  bookingQueryKeys,
  createBooking,
  createIdempotencyKey,
  fetchActiveCombos,
  fetchPaymentOptions,
} from './booking.api.js';
import {
  MAX_COMBO_QUANTITY,
  computeComboSubtotal,
  formatCountdown,
  getBookingErrorMessage,
  resolveSafePaymentPath,
} from './booking.helpers.js';
import { useBooking } from './booking-context.js';

const VNPAY_REFUND_NOTICE = 'Đơn hủy có thể cần đối soát thủ công.';

const guestContactFormSchema = z.object({
  guestName: z.string().trim().min(2, 'Nhập họ tên tối thiểu 2 ký tự.').max(120),
  guestEmail: z.string().trim().email('Email không hợp lệ.').max(255),
  guestPhone: z.string().trim().min(9, 'Số điện thoại tối thiểu 9 ký tự.').max(20),
});

const DEFINITIVE_NON_COMMIT_CODES = new Set([
  'IDEMPOTENCY_CONFLICT',
  'HOLD_EXPIRED',
  'PAYMENT_PROVIDER_UNAVAILABLE',
  'VNPAY_AMOUNT_BELOW_MIN',
  'CHECKOUT_TOTAL_ZERO',
  'VALIDATION_ERROR',
  'INVALID_REQUEST',
  'PRICE_CHANGED',
]);

function buildCheckoutBaseFields({
  holdId,
  totalVnd,
  comboQuantities,
  isAuthenticated,
  guestValues,
}) {
  const comboItems = Object.entries(comboQuantities ?? {})
    .filter(([, qty]) => qty > 0)
    .map(([comboId, quantity]) => ({ comboId, quantity }))
    .sort((a, b) => a.comboId.localeCompare(b.comboId));
  const contact = isAuthenticated
    ? null
    : {
        guestName: String(guestValues?.guestName ?? '').trim(),
        guestEmail: String(guestValues?.guestEmail ?? '')
          .trim()
          .toLowerCase(),
        guestPhone: String(guestValues?.guestPhone ?? '').trim(),
      };
  return {
    holdId: holdId ?? null,
    acceptedTotalVnd: totalVnd,
    comboItems,
    contact,
  };
}

export function CheckoutPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { accessToken, sessionScope, user } = useAuth();
  const { state, dispatch } = useBooking();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [submitError, setSubmitError] = useState(null);

  const activeHold = state.activeHold;
  const countdown = formatCountdown(activeHold?.expiresAt, nowMs);
  const mountedRef = useRef(true);
  const activeHoldIdRef = useRef(activeHold?.holdId ?? null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeHoldIdRef.current = activeHold?.holdId ?? null;
  }, [activeHold?.holdId]);

  useEffect(() => {
    if (!activeHold?.expiresAt) return undefined;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activeHold?.expiresAt]);

  const combosQuery = useQuery({
    queryKey: bookingQueryKeys.activeCombos(),
    enabled: Boolean(activeHold),
    staleTime: 30_000,
    retry: 1,
    queryFn: ({ signal }) => fetchActiveCombos({ signal }),
  });

  const paymentOptionsQuery = useQuery({
    queryKey: bookingQueryKeys.paymentOptions(),
    enabled: Boolean(activeHold),
    retry: 0,
    staleTime: 60_000,
    queryFn: ({ signal }) => fetchPaymentOptions({ signal }),
  });

  const availableProviders = useMemo(() => {
    if (!paymentOptionsQuery.isSuccess) return [];
    const raw = paymentOptionsQuery.data?.data?.providers;
    return Array.isArray(raw) ? raw.filter((p) => p === 'MOCK' || p === 'VNPAY') : [];
  }, [paymentOptionsQuery.data?.data?.providers, paymentOptionsQuery.isSuccess]);
  const defaultProvider =
    paymentOptionsQuery.data?.data?.defaultProvider &&
    availableProviders.includes(paymentOptionsQuery.data.data.defaultProvider)
      ? paymentOptionsQuery.data.data.defaultProvider
      : (availableProviders[0] ?? null);
  const [selectedProviderChoice, setSelectedProviderChoice] = useState(null);
  const [lastAttempt, setLastAttempt] = useState(null);

  const isAuthenticatedCustomer = Boolean(accessToken);
  const profileQuery = useQuery({
    queryKey: authQueryKeys.profile(sessionScope),
    enabled: Boolean(accessToken && sessionScope && activeHold),
    staleTime: 60_000,
    retry: 1,
    queryFn: ({ signal }) => authApi.getMe(accessToken, { signal }),
  });

  const form = useForm({
    resolver: zodResolver(guestContactFormSchema),
    defaultValues: {
      guestName: '',
      guestEmail: '',
      guestPhone: '',
    },
  });
  const watchedGuestValues = useWatch({ control: form.control });

  const checkoutKeyRef = useRef(null);

  useEffect(() => {
    setLastAttempt(null);
    checkoutKeyRef.current = null;
  }, [activeHold?.holdId, isAuthenticatedCustomer]);

  const combos = useMemo(() => combosQuery.data?.data ?? [], [combosQuery.data?.data]);
  const comboSubtotalVnd = useMemo(
    () => computeComboSubtotal(state.comboQuantities, combos),
    [combos, state.comboQuantities],
  );
  const seatTotalVnd = activeHold?.seatTotalVnd ?? 0;
  const totalVnd = seatTotalVnd + comboSubtotalVnd;
  const vnpayEligible = totalVnd >= 5000;
  const currentBaseSignature = useMemo(
    () =>
      JSON.stringify(
        buildCheckoutBaseFields({
          holdId: activeHold?.holdId ?? null,
          totalVnd,
          comboQuantities: state.comboQuantities,
          isAuthenticated: isAuthenticatedCustomer,
          guestValues: watchedGuestValues,
        }),
      ),
    [
      activeHold?.holdId,
      totalVnd,
      state.comboQuantities,
      isAuthenticatedCustomer,
      watchedGuestValues,
    ],
  );
  // Keep exact provider/key/body for safe idempotent replay when payment-options
  // refetches to MOCK-only, empty, or error after an uncertain POST response.
  const pendingReplay =
    lastAttempt && lastAttempt.baseSignature === currentBaseSignature && lastAttempt.paymentProvider
      ? lastAttempt
      : null;
  const paymentOptionsLoading = Boolean(activeHold) && paymentOptionsQuery.isPending;
  const paymentOptionsError = Boolean(activeHold) && paymentOptionsQuery.isError;
  const paymentOptionsEmpty =
    Boolean(activeHold) && paymentOptionsQuery.isSuccess && availableProviders.length === 0;
  const showPaymentSelector = availableProviders.length > 1;
  const activePaymentProvider = (() => {
    if (pendingReplay) return pendingReplay.paymentProvider;
    if (availableProviders.length === 0) return null;
    const preferred =
      selectedProviderChoice && availableProviders.includes(selectedProviderChoice)
        ? selectedProviderChoice
        : defaultProvider;
    if (preferred === 'VNPAY' && !vnpayEligible && availableProviders.includes('MOCK')) {
      return 'MOCK';
    }
    return preferred;
  })();
  const singleVnpayBelowMin =
    !pendingReplay &&
    availableProviders.length === 1 &&
    activePaymentProvider === 'VNPAY' &&
    !vnpayEligible;
  const checkoutBlockedByPayment = pendingReplay
    ? false
    : paymentOptionsLoading || paymentOptionsError || paymentOptionsEmpty || singleVnpayBelowMin;

  const handleSelectProvider = (nextProvider) => {
    setSelectedProviderChoice(nextProvider);
    if (lastAttempt && lastAttempt.paymentProvider !== nextProvider) {
      setLastAttempt(null);
      checkoutKeyRef.current = null;
    }
  };

  const bookingMutation = useMutation({
    mutationFn: async ({ targetHoldId, contactValues }) => {
      if (!activeHold || activeHold.holdId !== targetHoldId) {
        throw new Error('Không có lượt giữ ghế hợp lệ.');
      }
      const baseFields = buildCheckoutBaseFields({
        holdId: targetHoldId,
        totalVnd,
        comboQuantities: state.comboQuantities,
        isAuthenticated: Boolean(accessToken),
        guestValues: contactValues,
      });
      const baseSignature = JSON.stringify(baseFields);
      const lockedAttempt =
        checkoutKeyRef.current?.baseSignature === baseSignature &&
        checkoutKeyRef.current?.paymentProvider
          ? checkoutKeyRef.current
          : null;
      if (!lockedAttempt && (checkoutBlockedByPayment || !activePaymentProvider)) {
        throw new Error('Phương thức thanh toán hiện chưa sẵn sàng.');
      }
      const explicitProvider = lockedAttempt
        ? lockedAttempt.paymentProvider
        : activePaymentProvider;
      const fingerprint = JSON.stringify({
        ...baseFields,
        paymentProvider: explicitProvider,
      });

      let key;
      if (state.checkoutIdempotencyKey && state.checkoutRequestFingerprint === fingerprint) {
        key = state.checkoutIdempotencyKey;
      } else if (checkoutKeyRef.current?.fingerprint === fingerprint) {
        key = checkoutKeyRef.current.key;
      } else {
        key = createIdempotencyKey();
      }
      const attempt = {
        fingerprint,
        baseSignature,
        paymentProvider: explicitProvider,
        key,
      };
      checkoutKeyRef.current = attempt;
      setLastAttempt(attempt);
      dispatch({ type: 'ENSURE_CHECKOUT_KEY', key, fingerprint });

      return createBooking(
        {
          holdId: targetHoldId,
          acceptedTotalVnd: totalVnd,
          comboItems: baseFields.comboItems,
          contact: baseFields.contact ?? undefined,
          paymentProvider: explicitProvider,
        },
        {
          accessToken,
          holdToken: activeHold.holdToken,
          idempotencyKey: key,
        },
      );
    },
    onSuccess: (response, variables) => {
      if (!mountedRef.current || activeHoldIdRef.current !== variables.targetHoldId) return;
      checkoutKeyRef.current = null;
      setLastAttempt(null);
      const booking = response?.data;
      dispatch({ type: 'RESET' });
      if (!booking?.bookingCode) {
        navigate('/');
        return;
      }
      const sandboxUrl = sandboxPaymentUrl(booking.payment?.paymentUrl, booking.bookingCode);
      if (sandboxUrl) {
        window.location.assign(sandboxUrl);
        return;
      }
      const nextUrl = resolveSafePaymentPath(booking.payment?.paymentUrl, booking.bookingCode);
      if (nextUrl.startsWith('/payment/mock')) {
        navigate(nextUrl + '&bookingCode=' + encodeURIComponent(booking.bookingCode), {
          replace: true,
        });
      } else {
        navigate(nextUrl);
      }
    },
    onError: (error, variables) => {
      if (error?.code === 'PRICE_CHANGED') {
        queryClient.invalidateQueries({ queryKey: bookingQueryKeys.activeCombos() });
      }
      if (!mountedRef.current || activeHoldIdRef.current !== variables.targetHoldId) return;
      if (DEFINITIVE_NON_COMMIT_CODES.has(error?.code)) {
        checkoutKeyRef.current = null;
        setLastAttempt(null);
      }
      if (error?.code === 'IDEMPOTENCY_CONFLICT') {
        dispatch({ type: 'ROTATE_CHECKOUT_KEY' });
      }
      if (error?.code === 'HOLD_EXPIRED') {
        const showtimeId = variables.targetShowtimeId;
        dispatch({
          type: 'HOLD_CLEARED',
          keepSelection: false,
          notice: getBookingErrorMessage(error),
        });
        if (showtimeId) navigate(`/showtimes/${showtimeId}/seats`);
        return;
      }
      setSubmitError(getBookingErrorMessage(error));
    },
  });

  if (!activeHold) {
    return (
      <section className="mx-auto max-w-2xl space-y-4">
        <h1 className="font-display text-2xl font-bold leading-[1.35]">Thanh toán vé</h1>
        <EmptyState
          title="Chưa có ghế đang giữ"
          description="Vui lòng chọn suất chiếu và giữ ghế trước khi thanh toán."
        />
        <Button asChild variant="outline">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </section>
    );
  }

  const handleSubmit = accessToken
    ? (event) => {
        event.preventDefault();
        if (countdown.expired || bookingMutation.isPending || checkoutBlockedByPayment) return;
        setSubmitError(null);
        bookingMutation.mutate({
          targetHoldId: activeHold.holdId,
          targetShowtimeId: activeHold.showtimeId,
          contactValues: undefined,
        });
      }
    : form.handleSubmit((values) => {
        if (countdown.expired || bookingMutation.isPending || checkoutBlockedByPayment) return;
        setSubmitError(null);
        bookingMutation.mutate({
          targetHoldId: activeHold.holdId,
          targetShowtimeId: activeHold.showtimeId,
          contactValues: values,
        });
      });

  const holdSeats = activeHold.seatsSnapshot ?? [];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5 md:flex-row md:items-center md:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Hoàn tất đơn đặt vé
          </p>
          <h1 className="font-display text-2xl font-bold leading-[1.35]">
            {activeHold.showtime?.movieTitle || 'Thanh toán vé'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {[
              activeHold.showtime?.cinemaName,
              activeHold.showtime?.roomName,
              activeHold.showtime?.startAt ? formatVietnamTime(activeHold.showtime.startAt) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>

        <div
          aria-live="polite"
          className="inline-flex items-center gap-2 rounded-lg border border-seat-current-hold bg-surface-elevated px-3 py-2 text-sm font-bold text-seat-current-hold"
        >
          <Clock3 aria-hidden="true" size={16} />
          <span>{countdown.expired ? 'Hết thời gian giữ ghế' : `Còn ${countdown.label}`}</span>
        </div>
      </header>

      {submitError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive bg-surface p-4 text-sm text-foreground"
        >
          {submitError}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="cine-checkout-form grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]"
      >
        <div className="space-y-6">
          {isAuthenticatedCustomer ? (
            <Card className="space-y-4 p-5" aria-labelledby="customer-contact-heading">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="customer-contact-heading" className="text-base font-bold">
                  Thông tin nhận vé
                </h2>
                {profileQuery.isPending && sessionScope ? (
                  <span role="status" className="text-xs text-muted-foreground">
                    Đang tải hồ sơ…
                  </span>
                ) : null}
              </div>

              {(() => {
                const profile = profileQuery.data;
                const displayName = profile?.fullName || user?.fullName || 'Chưa cập nhật';
                const displayEmail = profile?.email || user?.email || 'Chưa cập nhật';
                const rawPhone = profile?.phone ?? user?.phone;
                const displayPhone =
                  typeof rawPhone === 'string' && rawPhone.trim()
                    ? rawPhone.trim()
                    : 'Chưa cập nhật';
                return (
                  <dl className="grid gap-4 sm:grid-cols-2">
                    <div className="min-w-0 space-y-1">
                      <dt className="text-xs font-medium text-muted-foreground">Họ và tên</dt>
                      <dd className="break-words text-sm font-medium text-foreground">
                        {displayName}
                      </dd>
                    </div>
                    <div className="min-w-0 space-y-1">
                      <dt className="text-xs font-medium text-muted-foreground">Số điện thoại</dt>
                      <dd className="break-words text-sm font-medium text-foreground">
                        {displayPhone}
                      </dd>
                    </div>
                    <div className="min-w-0 space-y-1 sm:col-span-2">
                      <dt className="text-xs font-medium text-muted-foreground">Email</dt>
                      <dd className="break-all text-sm font-medium text-foreground">
                        {displayEmail}
                      </dd>
                    </div>
                  </dl>
                );
              })()}

              {profileQuery.isError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-muted-foreground"
                >
                  <span>
                    Không tải được đầy đủ hồ sơ tài khoản. Bạn vẫn có thể tiếp tục đặt vé bằng thông
                    tin tài khoản hiện tại.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => profileQuery.refetch()}
                  >
                    Thử lại
                  </Button>
                </div>
              ) : null}
            </Card>
          ) : (
            <Card className="space-y-4 p-5">
              <h2 className="text-base font-bold">Thông tin nhận vé (Khách)</h2>

              <Input
                id="guestName"
                label="Họ và tên"
                type="text"
                autoComplete="name"
                error={form.formState.errors.guestName?.message}
                {...form.register('guestName')}
              />

              <Input
                id="guestEmail"
                label="Email nhận vé QR"
                type="email"
                autoComplete="email"
                error={form.formState.errors.guestEmail?.message}
                {...form.register('guestEmail')}
              />

              <Input
                id="guestPhone"
                label="Số điện thoại"
                type="tel"
                autoComplete="tel"
                error={form.formState.errors.guestPhone?.message}
                {...form.register('guestPhone')}
              />
            </Card>
          )}

          <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
            <h2 className="inline-flex items-center gap-2 text-base font-bold">
              <ShoppingBag aria-hidden="true" size={18} />
              Combo bắp nước (tùy chọn)
            </h2>

            {combosQuery.isPending ? (
              <LoadingState label="Đang tải danh sách combo…" />
            ) : combosQuery.isError ? (
              <ErrorState
                message="Không thể tải danh sách combo. Bạn vẫn có thể đặt vé không kèm combo."
                onRetry={() => combosQuery.refetch()}
              />
            ) : combos.length === 0 ? (
              <p className="text-sm text-muted-foreground">Hiện chưa có combo đang mở bán.</p>
            ) : (
              <ul className="divide-y divide-border">
                {combos.map((combo) => {
                  const qty = state.comboQuantities[combo.id] ?? 0;
                  return (
                    <li
                      key={combo.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-foreground">{combo.name}</p>
                        {combo.description && (
                          <p className="text-xs text-muted-foreground">{combo.description}</p>
                        )}
                        <p className="mt-0.5 text-sm font-bold text-primary">
                          {formatVnd(combo.priceVnd ?? 0)}
                        </p>
                      </div>
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          aria-label={`Giảm ${combo.name}`}
                          disabled={qty <= 0}
                          onClick={() =>
                            dispatch({
                              type: 'SET_COMBO_QUANTITY',
                              comboId: combo.id,
                              quantity: Math.max(0, qty - 1),
                            })
                          }
                          className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border-interactive bg-surface text-foreground hover:bg-surface-hover disabled:opacity-40"
                        >
                          <Minus aria-hidden="true" size={14} />
                        </button>
                        <span
                          aria-live="polite"
                          className="w-6 text-center text-sm font-bold tabular-nums"
                        >
                          {qty}
                        </span>
                        <button
                          type="button"
                          aria-label={`Tăng ${combo.name}`}
                          disabled={qty >= MAX_COMBO_QUANTITY}
                          onClick={() =>
                            dispatch({
                              type: 'SET_COMBO_QUANTITY',
                              comboId: combo.id,
                              quantity: Math.min(MAX_COMBO_QUANTITY, qty + 1),
                            })
                          }
                          className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border-interactive bg-surface text-foreground hover:bg-surface-hover disabled:opacity-40"
                        >
                          <Plus aria-hidden="true" size={14} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <Card className="space-y-4 p-5">
          <h2 className="inline-flex items-center gap-2 border-b border-border pb-3 text-base font-bold">
            <Ticket aria-hidden="true" size={18} />
            Tóm tắt đơn vé
          </h2>

          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Ghế</dt>
              <dd className="text-right font-bold">
                {holdSeats.length > 0
                  ? holdSeats.map((s) => s.seatCode).join(', ')
                  : `${activeHold.seatIds.length} ghế`}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Tiền vé</dt>
              <dd className="font-bold">{formatVnd(seatTotalVnd)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Tiền combo</dt>
              <dd className="font-bold">{formatVnd(comboSubtotalVnd)}</dd>
            </div>
            <div className="flex justify-between gap-2 border-t border-border pt-3 text-base">
              <dt className="font-bold">Tổng thanh toán</dt>
              <dd className="font-bold text-primary">{formatVnd(totalVnd)}</dd>
            </div>
          </dl>

          {paymentOptionsLoading && (
            <p className="border-t border-border pt-3 text-sm text-muted-foreground">
              Đang tải phương thức thanh toán…
            </p>
          )}

          {paymentOptionsError && (
            <div
              role="alert"
              className="space-y-2 rounded-lg border border-destructive bg-surface p-3 text-sm text-foreground"
            >
              <p>Không tải được phương thức thanh toán khả dụng.</p>
              <Button
                type="button"
                variant="outline"
                className="min-h-10"
                onClick={() => paymentOptionsQuery.refetch()}
              >
                Thử lại phương thức thanh toán
              </Button>
            </div>
          )}

          {paymentOptionsEmpty && (
            <div
              role="alert"
              className="rounded-lg border border-destructive bg-surface p-3 text-sm text-foreground"
            >
              Hiện chưa có phương thức thanh toán khả dụng. Vui lòng thử lại sau.
            </div>
          )}

          {!pendingReplay &&
            !paymentOptionsLoading &&
            !paymentOptionsError &&
            availableProviders.length === 1 &&
            activePaymentProvider && (
              <div className="space-y-1 border-t border-border pt-3 text-sm">
                <p className="font-bold text-foreground">Phương thức thanh toán</p>
                <p className="text-muted-foreground">
                  {activePaymentProvider === 'VNPAY'
                    ? 'VNPay Sandbox (Cổng thử nghiệm)'
                    : 'Thanh toán giả lập (Mock)'}
                </p>
                {activePaymentProvider === 'VNPAY' && !singleVnpayBelowMin && (
                  <p className="text-xs text-muted-foreground">{VNPAY_REFUND_NOTICE}</p>
                )}
                {singleVnpayBelowMin && (
                  <p role="alert" className="text-xs text-destructive">
                    VNPay Sandbox chỉ áp dụng cho đơn từ 5.000đ trở lên.
                  </p>
                )}
              </div>
            )}

          {pendingReplay && !availableProviders.includes(pendingReplay.paymentProvider) && (
            <div className="space-y-1 border-t border-border pt-3 text-sm">
              <p className="font-bold text-foreground">Phương thức thanh toán</p>
              <p className="text-muted-foreground">
                {pendingReplay.paymentProvider === 'VNPAY'
                  ? 'VNPay Sandbox (Cổng thử nghiệm)'
                  : 'Thanh toán giả lập (Mock)'}
              </p>
              {pendingReplay.paymentProvider === 'VNPAY' && (
                <p className="text-xs text-muted-foreground">{VNPAY_REFUND_NOTICE}</p>
              )}
              <p className="text-xs text-muted-foreground">
                Đang giữ nguyên lựa chọn và mã yêu cầu của lượt gửi trước để thử lại an toàn, tránh
                tạo đơn trùng.
              </p>
            </div>
          )}

          {showPaymentSelector && (
            <div className="border-t border-border pt-3">
              <fieldset className="space-y-2.5">
                <legend className="mb-2 text-sm font-bold text-foreground">
                  Phương thức thanh toán
                </legend>
                {availableProviders.includes('MOCK') && (
                  <label
                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors ${
                      activePaymentProvider === 'MOCK'
                        ? 'border-primary bg-primary/10'
                        : 'border-border bg-background/60 hover:border-border-interactive'
                    }`}
                  >
                    <input
                      type="radio"
                      name="paymentProvider"
                      value="MOCK"
                      checked={activePaymentProvider === 'MOCK'}
                      disabled={bookingMutation.isPending}
                      onChange={() => handleSelectProvider('MOCK')}
                      className="mt-1 accent-[var(--primary)]"
                    />
                    <span className="min-w-0">
                      <span className="block font-semibold text-foreground">
                        Thanh toán giả lập (Mock)
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        Xác nhận nhanh, hỗ trợ hủy và hoàn tiền tự động.
                      </span>
                    </span>
                  </label>
                )}
                {availableProviders.includes('VNPAY') && (
                  <label
                    className={`flex items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors ${
                      activePaymentProvider === 'VNPAY'
                        ? 'border-primary bg-primary/10'
                        : 'border-border bg-background/60 hover:border-border-interactive'
                    } ${vnpayEligible ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                  >
                    <input
                      type="radio"
                      name="paymentProvider"
                      value="VNPAY"
                      checked={activePaymentProvider === 'VNPAY'}
                      disabled={bookingMutation.isPending || !vnpayEligible}
                      onChange={() => handleSelectProvider('VNPAY')}
                      className="mt-1 accent-[var(--primary)]"
                    />
                    <span className="min-w-0">
                      <span className="block font-semibold text-foreground">VNPay Sandbox</span>
                      <span className="block text-xs text-muted-foreground">
                        {vnpayEligible
                          ? `Cổng thử nghiệm VNPay. ${VNPAY_REFUND_NOTICE}`
                          : 'Chỉ áp dụng cho đơn từ 5.000đ trở lên.'}
                      </span>
                    </span>
                  </label>
                )}
              </fieldset>
            </div>
          )}

          <Button
            type="submit"
            className="min-h-11 w-full"
            disabled={countdown.expired || bookingMutation.isPending || checkoutBlockedByPayment}
          >
            {bookingMutation.isPending
              ? 'Đang tạo đơn…'
              : paymentOptionsLoading
                ? 'Đang tải phương thức thanh toán…'
                : activePaymentProvider === 'VNPAY'
                  ? 'Thanh toán qua VNPay Sandbox'
                  : 'Tạo đơn & Thanh toán'}
          </Button>
          <Button asChild variant="outline" className="min-h-11 w-full">
            <Link to={`/showtimes/${activeHold.showtimeId}/seats`}>Quay lại chọn ghế</Link>
          </Button>
        </Card>
      </form>
    </div>
  );
}
