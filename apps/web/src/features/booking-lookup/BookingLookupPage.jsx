import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { AlertTriangle, CheckCircle2, Clock3, Search, Ticket } from 'lucide-react';
import { z } from 'zod';
import { navigationFor } from '../../app/navigation.js';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import {
  bookingCodeSchema,
  bookingLookupQueryKeys,
  cancelBookingRequest,
  fetchPublicBooking,
  getSafePaymentContinuation,
  resendBookingEmailRequest,
} from './booking-lookup.api.js';

const STATUS_META = {
  PENDING_PAYMENT: {
    label: 'Chờ thanh toán',
    className:
      'border border-[var(--warning-foreground)]/45 bg-[var(--warning-foreground)]/12 text-warning-foreground font-bold',
  },
  CONFIRMED: {
    label: 'Đã xác nhận',
    className:
      'border border-[var(--primary)]/45 bg-[var(--primary)]/14 text-[var(--primary)] font-bold',
  },
  PAYMENT_FAILED: {
    label: 'Thanh toán thất bại',
    className:
      'border border-[var(--destructive)]/45 bg-[var(--destructive)]/12 text-destructive font-bold',
  },
  EXPIRED: {
    label: 'Đã hết hạn',
    className: 'border border-[var(--border)] bg-[var(--surface-elevated)] text-muted-foreground',
  },
  CANCELLED: {
    label: 'Đã hủy',
    className: 'border border-[var(--border)] bg-[var(--surface-elevated)] text-muted-foreground',
  },
};

const TICKET_STATUS_LABEL = {
  VALID: 'Hợp lệ',
  CHECKED_IN: 'Đã check-in',
  CANCELLED: 'Đã hủy',
};

const REFUND_LABELS = {
  NONE: 'Không có yêu cầu hoàn tiền',
  PENDING: 'Đang chờ hoàn tiền',
  MANUAL_REVIEW: 'Đang chờ quản trị viên xác nhận hoàn tiền',
  SUCCEEDED: 'Đã hoàn tiền',
  FAILED: 'Hoàn tiền bị từ chối / thất bại',
};

const searchFormSchema = z.object({
  code: bookingCodeSchema,
});

const cancelEmailSchema = z.object({
  email: z.string().trim().email('Vui lòng nhập email đã dùng khi đặt vé.').max(255),
});

function getCancelErrorMessage(error) {
  switch (error?.code) {
    case 'CANCELLATION_CUTOFF_PASSED':
      return 'Chỉ có thể hủy vé trước giờ chiếu ít nhất 2 giờ.';
    case 'TICKET_ALREADY_CHECKED_IN':
      return 'Không thể hủy vì đã có vé check-in tại rạp.';
    case 'REFUND_IN_PROGRESS':
      return 'Đơn này đang trong quá trình xử lý hoàn tiền hoặc đối soát.';
    case 'REFUND_REJECTED':
      return 'Cổng thanh toán từ chối hoàn tiền cho đơn này.';
    case 'REFUND_STATE_CONFLICT':
      return 'Trạng thái hoàn tiền vừa thay đổi. Đang tải lại thông tin mới nhất từ hệ thống — không tự gửi lại yêu cầu hủy.';
    case 'BOOKING_NOT_CANCELLABLE':
      return 'Trạng thái đơn hiện tại không cho phép hủy.';
    case 'BOOKING_NOT_FOUND':
      return 'Không tìm thấy đơn hoặc email xác minh không khớp.';
    default:
      if (error?.status === 429) {
        return 'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.';
      }
      return 'Không thể thực hiện yêu cầu hủy đơn. Vui lòng thử lại sau.';
  }
}

function BookingDetailSection({ normalizedCode, accessToken, workOnly, personal, checkIn }) {
  const queryClient = useQueryClient();
  const [showCancelForm, setShowCancelForm] = useState(false);
  const [showResendForm, setShowResendForm] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [pendingCancelPayload, setPendingCancelPayload] = useState(null);
  const [cancelFeedback, setCancelFeedback] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mountedRef = useRef(true);
  const activeCodeRef = useRef(normalizedCode);

  useEffect(() => {
    mountedRef.current = true;
    activeCodeRef.current = normalizedCode;
    return () => {
      mountedRef.current = false;
    };
  }, [normalizedCode]);

  const cancelForm = useForm({
    resolver: zodResolver(cancelEmailSchema),
    defaultValues: { email: '' },
  });
  const resendForm = useForm({
    resolver: zodResolver(cancelEmailSchema),
    defaultValues: { email: '' },
  });

  const lookupQuery = useQuery({
    refetchInterval: (q) =>
      ['MANUAL_REVIEW', 'PENDING'].includes(q.state.data?.data?.refundStatus) ? 15000 : false,
    queryKey: bookingLookupQueryKeys.detail(normalizedCode),
    enabled: Boolean(normalizedCode),
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => fetchPublicBooking(normalizedCode, { signal }),
  });

  const cancelMutation = useMutation({
    mutationFn: ({ targetCode, email }) =>
      cancelBookingRequest(targetCode, {
        accessToken,
        email,
      }),
    onSuccess: (response, variables) => {
      queryClient.invalidateQueries({
        queryKey: bookingLookupQueryKeys.detail(variables.targetCode),
      });
      if (!mountedRef.current || activeCodeRef.current !== variables.targetCode) {
        return;
      }
      const result = response?.data;
      setConfirmCancelOpen(false);
      setPendingCancelPayload(null);
      setShowCancelForm(false);
      cancelForm.reset({ email: '' });
      if (result?.status === 'CANCELLED' && result?.refundStatus === 'SUCCEEDED') {
        setCancelFeedback({
          kind: 'success',
          message: `Đã hủy đơn và hoàn tiền ${formatVnd(result.refundedAmountVnd ?? 0)}.`,
        });
      } else if (result?.refundStatus === 'MANUAL_REVIEW') {
        setCancelFeedback({
          kind: 'warning',
          message:
            'Khoản hoàn tiền cần đối soát thủ công; hệ thống đã dừng thử lại tự động. Vui lòng liên hệ rạp và cung cấp mã đặt vé để kiểm tra.',
        });
      } else {
        setCancelFeedback({
          kind: 'info',
          message: 'Yêu cầu hủy đơn và hoàn tiền đã được tiếp nhận, hệ thống đang xử lý.',
        });
      }
    },
    onError: (error, variables) => {
      // Always refresh authoritative state on any 409 conflict for the original booking without replaying cancel.
      if (error?.status === 409) {
        queryClient.invalidateQueries({
          queryKey: bookingLookupQueryKeys.detail(variables.targetCode),
        });
      }
      if (!mountedRef.current || activeCodeRef.current !== variables.targetCode) {
        return;
      }
      setConfirmCancelOpen(false);
      setPendingCancelPayload(null);
      setCancelFeedback({
        kind: 'error',
        message: getCancelErrorMessage(error),
      });
    },
  });

  const resendMutation = useMutation({
    mutationFn: ({ targetCode, email }) =>
      resendBookingEmailRequest(targetCode, { accessToken, email }),
    onSuccess: (_response, variables) => {
      if (!mountedRef.current || activeCodeRef.current !== variables.targetCode) return;
      setShowResendForm(false);
      resendForm.reset({ email: '' });
      setCancelFeedback({
        kind: 'success',
        message: 'Đã đưa email vé điện tử vào hàng đợi gửi lại.',
      });
    },
    onError: (error, variables) => {
      if (!mountedRef.current || activeCodeRef.current !== variables.targetCode) return;
      setCancelFeedback({
        kind: 'error',
        message:
          error?.status === 404
            ? 'Không tìm thấy đơn hoặc email xác minh không khớp.'
            : error?.status === 429
              ? 'Bạn đã gửi lại tối đa số lần cho phép hoặc thao tác quá nhanh.'
              : error?.code === 'BOOKING_PII_REDACTED'
                ? 'Thông tin liên hệ của đơn đã được ẩn danh theo chính sách lưu trữ.'
                : 'Không thể gửi lại email vé lúc này. Vui lòng thử lại sau.',
      });
    },
  });

  const booking = lookupQuery.data?.data ?? null;

  useEffect(() => {
    if (booking?.status !== 'PENDING_PAYMENT') return undefined;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [booking?.status]);

  const statusMeta = booking ? (STATUS_META[booking.status] ?? { label: booking.status }) : null;
  const continuationUrl =
    booking?.status === 'PENDING_PAYMENT' && Date.parse(booking.expiresAt) > nowMs
      ? getSafePaymentContinuation(booking.paymentUrl, booking.bookingCode)
      : null;
  const sandboxUrl = continuationUrl?.startsWith('https://') ? continuationUrl : null;
  const safeContinueUrl = sandboxUrl ? null : continuationUrl;

  if (lookupQuery.isPending) {
    return <LoadingState label="Đang tải thông tin đơn vé…" />;
  }

  if (lookupQuery.isError) {
    return (
      <ErrorState
        message={
          lookupQuery.error.status === 404
            ? 'Không tìm thấy đơn đặt vé với mã này.'
            : lookupQuery.error.status === 429
              ? 'Bạn tra cứu quá nhiều lần. Vui lòng chờ rồi thử lại.'
              : 'Không thể tải thông tin đơn đặt vé.'
        }
        onRetry={() => lookupQuery.refetch()}
      />
    );
  }

  return (
    <Card className="space-y-5 p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Mã đặt chỗ
          </p>
          <p className="font-mono text-xl font-bold text-foreground">{booking.bookingCode}</p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <Badge className={statusMeta.className}>{statusMeta.label}</Badge>
          {booking.refundStatus !== 'NONE' && (
            <Badge>
              {booking.refundMethod === 'MANUAL_SIMULATED'
                ? 'Đã hủy vé và hoàn tiền mô phỏng'
                : booking.refundMethod === 'MANUAL'
                  ? 'Đã hủy vé và ghi nhận hoàn tiền'
                  : (REFUND_LABELS[booking.refundStatus] ?? booking.refundStatus)}
            </Badge>
          )}
        </div>
      </div>

      {cancelFeedback &&
        !(
          ['SUCCEEDED', 'FAILED'].includes(booking.refundStatus) &&
          ['info', 'warning'].includes(cancelFeedback.kind)
        ) && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-border-interactive bg-surface-elevated p-4 text-sm text-foreground"
          >
            {cancelFeedback.kind === 'success' ? (
              <CheckCircle2
                aria-hidden="true"
                size={18}
                className="mt-0.5 text-success-foreground"
              />
            ) : cancelFeedback.kind === 'error' ? (
              <AlertTriangle aria-hidden="true" size={18} className="mt-0.5 text-destructive" />
            ) : (
              <Clock3 aria-hidden="true" size={18} className="mt-0.5 text-warning-foreground" />
            )}
            <span>{cancelFeedback.message}</span>
          </div>
        )}

      <div className="space-y-1">
        <h2
          className="font-sans text-xl font-bold leading-[1.35]"
          style={{ fontFamily: 'var(--font-sans)' }}
        >
          {booking.showtime.movieTitle}
        </h2>
        <p className="text-sm text-muted-foreground">
          {booking.showtime.cinemaName} · {booking.showtime.roomName} ·{' '}
          {formatVietnamTime(booking.showtime.startAt)}
        </p>
      </div>

      <dl className="grid gap-3 rounded-lg bg-background p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Người đặt</dt>
          <dd className="font-bold">{booking.contactMasked.name}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Email</dt>
          <dd className="font-bold">{booking.contactMasked.email}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Ghế</dt>
          <dd className="font-bold">{booking.seats.map((seat) => seat.seatCode).join(', ')}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Tổng thanh toán</dt>
          <dd className="font-bold text-primary">{formatVnd(booking.totalVnd)}</dd>
        </div>
      </dl>

      {booking.combos?.length > 0 && (
        <div className="space-y-2 text-sm">
          <h3 className="font-bold">Combo đã chọn</h3>
          <ul className="space-y-1 text-muted-foreground">
            {booking.combos.map((combo, idx) => (
              <li key={`${combo.name}-${idx}`}>
                {combo.quantity} × {combo.name} ({formatVnd(combo.unitPriceVnd)})
              </li>
            ))}
          </ul>
        </div>
      )}

      {booking.tickets?.length > 0 && (
        <div className="space-y-2">
          <h3 className="inline-flex items-center gap-1.5 text-sm font-bold">
            <Ticket aria-hidden="true" size={16} />
            Vé đã phát hành
          </h3>
          <ul className="grid gap-2 sm:grid-cols-2">
            {booking.tickets.map((ticket) => (
              <li
                key={ticket.ticketCode}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--primary)]/30 bg-[var(--surface-elevated)] px-4 py-3 text-sm shadow-sm"
              >
                <div className="min-w-0">
                  <p className="font-mono font-bold text-[var(--foreground)]">
                    {ticket.ticketCode}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                    Ghế {ticket.seatCode} ·{' '}
                    {['MANUAL_REVIEW', 'PENDING'].includes(booking.refundStatus)
                      ? 'Tạm ngưng soát vé'
                      : (TICKET_STATUS_LABEL[ticket.status] ?? ticket.status)}
                  </p>
                </div>
                {personal && !['MANUAL_REVIEW', 'PENDING'].includes(booking.refundStatus) && (
                  <Button
                    asChild
                    variant="primary"
                    className="shrink-0 px-4 py-1.5 text-xs font-bold"
                  >
                    <Link to={`/tickets/${encodeURIComponent(ticket.ticketCode)}`}>Xem vé</Link>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap gap-3 border-t border-border pt-4">
        {checkIn && (
          <Button asChild>
            <Link to={'/staff/check-ins?showtimeId=' + encodeURIComponent(booking.showtime.id)}>
              Soát vé suất này
            </Link>
          </Button>
        )}
        {!workOnly && sandboxUrl && (
          <Button asChild>
            <a href={sandboxUrl} referrerPolicy="no-referrer">
              Tiếp tục thanh toán
            </a>
          </Button>
        )}
        {!workOnly && safeContinueUrl && (
          <Button asChild>
            <Link
              to={safeContinueUrl + '&bookingCode=' + encodeURIComponent(booking.bookingCode)}
              referrerPolicy="no-referrer"
            >
              Tiếp tục thanh toán
            </Link>
          </Button>
        )}

        {!workOnly && booking.status === 'CONFIRMED' && !showResendForm && !showCancelForm && (
          <Button
            type="button"
            variant="outline"
            disabled={resendMutation.isPending}
            onClick={() => {
              setCancelFeedback(null);
              if (accessToken) {
                resendMutation.mutate({ targetCode: normalizedCode });
              } else {
                setShowResendForm(true);
              }
            }}
          >
            {resendMutation.isPending ? 'Đang gửi lại…' : 'Gửi lại email vé'}
          </Button>
        )}

        {!workOnly && booking.canCancel && !showCancelForm && (
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              setCancelFeedback(null);
              setShowResendForm(false);
              if (accessToken) {
                setPendingCancelPayload({ targetCode: normalizedCode });
                setConfirmCancelOpen(true);
              } else {
                setShowCancelForm(true);
              }
            }}
          >
            Hủy đơn & Hoàn tiền
          </Button>
        )}
      </div>

      {showResendForm && !accessToken && (
        <section
          aria-label="Xác minh gửi lại email vé"
          className="space-y-3 rounded-lg border border-border bg-surface-elevated p-4"
        >
          <h3 className="text-sm font-bold text-foreground">
            Xác minh email để gửi lại vé {booking.bookingCode}
          </h3>
          <form
            onSubmit={resendForm.handleSubmit((values) => {
              resendMutation.mutate({ targetCode: normalizedCode, email: values.email });
            })}
            className="space-y-3"
          >
            <Input
              id="resendEmail"
              type="email"
              label="Email đã dùng khi đặt vé"
              autoComplete="email"
              error={resendForm.formState.errors.email?.message}
              {...resendForm.register('email')}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={resendMutation.isPending}>
                {resendMutation.isPending ? 'Đang gửi lại…' : 'Xác nhận gửi lại'}
              </Button>
              <Button type="button" variant="outline" onClick={() => setShowResendForm(false)}>
                Đóng
              </Button>
            </div>
          </form>
        </section>
      )}

      {showCancelForm && !accessToken && (
        <section
          aria-label="Xác minh hủy đơn"
          className="space-y-3 rounded-lg border border-destructive bg-surface-elevated p-4"
        >
          <h3 className="text-sm font-bold text-foreground">
            Xác minh email chủ đơn {booking.bookingCode}
          </h3>
          <p className="text-xs text-muted-foreground">
            Vé sẽ chỉ bị hủy và ghế được mở lại sau khi cổng thanh toán xác nhận hoàn tiền thành
            công.
          </p>

          <form
            onSubmit={cancelForm.handleSubmit((values) => {
              setPendingCancelPayload({ targetCode: normalizedCode, email: values.email });
              setConfirmCancelOpen(true);
            })}
            className="space-y-3"
          >
            <Input
              id="cancelEmail"
              type="email"
              label="Email đã dùng khi đặt vé (xác minh chủ đơn)"
              autoComplete="email"
              error={cancelForm.formState.errors.email?.message}
              {...cancelForm.register('email')}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="destructive" disabled={cancelMutation.isPending}>
                Tiếp tục hủy
              </Button>
              <Button type="button" variant="outline" onClick={() => setShowCancelForm(false)}>
                Đóng
              </Button>
            </div>
          </form>
        </section>
      )}

      <ConfirmDialog
        open={confirmCancelOpen}
        hideHeaderClose
        loading={cancelMutation.isPending}
        variant="destructive"
        title={`Xác nhận hủy toàn bộ đơn ${booking.bookingCode}?`}
        description="Vé sẽ chỉ bị hủy và ghế được mở lại sau khi cổng thanh toán xác nhận hoàn tiền thành công."
        confirmLabel="Xác nhận hủy đơn"
        cancelLabel="Đóng"
        onClose={() => {
          if (!cancelMutation.isPending) {
            setConfirmCancelOpen(false);
            setPendingCancelPayload(null);
          }
        }}
        onConfirm={() => {
          if (pendingCancelPayload) {
            cancelMutation.mutate(pendingCancelPayload);
          }
        }}
      />
    </Card>
  );
}

export function BookingLookupPage() {
  const { bookingCode: paramCode } = useParams();
  const navigate = useNavigate();
  const { accessToken, user, bookingNavigation } = useAuth();
  const { workOnly, personal, checkIn } = bookingNavigation ?? navigationFor(user);

  const normalizedCode = paramCode ? bookingCodeSchema.safeParse(paramCode).data : undefined;

  const searchForm = useForm({
    resolver: zodResolver(searchFormSchema),
    defaultValues: { code: paramCode ?? '' },
  });

  useEffect(() => {
    searchForm.reset({ code: paramCode ?? '' });
  }, [paramCode, searchForm]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Card className="space-y-3 p-5">
        <h1
          className="font-sans text-2xl font-bold leading-[1.35]"
          style={{ fontFamily: 'var(--font-sans)' }}
        >
          Tra cứu đơn đặt vé
        </h1>
        <form
          onSubmit={searchForm.handleSubmit(({ code }) => {
            navigate(`/bookings/${encodeURIComponent(code)}`);
          })}
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <div className="flex-1">
            <Input
              id="bookingCodeSearch"
              label="Mã đặt chỗ"
              type="text"
              placeholder="Nhập mã đặt chỗ (ví dụ: CBK9F4K2M8)"
              error={searchForm.formState.errors.code?.message}
              className="uppercase"
              {...searchForm.register('code')}
            />
          </div>
          <Button type="submit" className="min-h-11">
            <Search aria-hidden="true" size={16} className="mr-1.5" />
            Tra cứu
          </Button>
        </form>
      </Card>

      {paramCode && !normalizedCode ? (
        <EmptyState
          title="Mã đặt chỗ không hợp lệ"
          description="Vui lòng nhập mã đặt chỗ bắt đầu bằng CBK."
        />
      ) : !normalizedCode ? (
        <EmptyState
          title="Nhập mã đặt chỗ để kiểm tra"
          description="Dữ liệu cá nhân được che một phần để bảo vệ quyền riêng tư."
        />
      ) : (
        <BookingDetailSection
          key={normalizedCode}
          workOnly={workOnly}
          personal={personal}
          checkIn={checkIn}
          normalizedCode={normalizedCode}
          accessToken={accessToken}
        />
      )}
    </div>
  );
}
