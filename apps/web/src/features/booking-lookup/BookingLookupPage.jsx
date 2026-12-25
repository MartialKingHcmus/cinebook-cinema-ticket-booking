import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { AlertTriangle, CheckCircle2, Clock3, Search, Ticket } from 'lucide-react';
import { z } from 'zod';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import {
  bookingCodeSchema,
  bookingLookupQueryKeys,
  cancelBookingRequest,
  fetchPublicBooking,
  getSafePaymentContinuation,
} from './booking-lookup.api.js';

const STATUS_META = {
  PENDING_PAYMENT: { label: 'Chờ thanh toán', tone: 'text-warning-foreground' },
  CONFIRMED: { label: 'Đã xác nhận', tone: 'text-success-foreground' },
  PAYMENT_FAILED: { label: 'Thanh toán thất bại', tone: 'text-destructive' },
  EXPIRED: { label: 'Đã hết hạn', tone: 'text-muted-foreground' },
  CANCELLED: { label: 'Đã hủy', tone: 'text-muted-foreground' },
};

const REFUND_LABELS = {
  NONE: 'Không có yêu cầu hoàn tiền',
  PENDING: 'Đang chờ hoàn tiền',
  MANUAL_REVIEW: 'Đang đối soát thủ công (đã dừng retry tự động)',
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
      return error?.message || 'Không thể thực hiện yêu cầu hủy đơn.';
  }
}

function BookingDetailSection({ normalizedCode, accessToken }) {
  const queryClient = useQueryClient();
  const [showCancelForm, setShowCancelForm] = useState(false);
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

  const lookupQuery = useQuery({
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
            result.message ||
            'Khoản hoàn tiền cần đối soát thủ công; hệ thống đã dừng retry tự động.',
        });
      } else {
        setCancelFeedback({
          kind: 'info',
          message: result?.message || 'Yêu cầu hoàn tiền đang được xử lý.',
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
      setCancelFeedback({
        kind: 'error',
        message: getCancelErrorMessage(error),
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
  const safeContinueUrl =
    booking?.status === 'PENDING_PAYMENT' && Date.parse(booking.expiresAt) > nowMs
      ? getSafePaymentContinuation(booking.paymentUrl)
      : null;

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
    <section className="space-y-5 rounded-xl border border-border bg-surface p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Mã đặt chỗ
          </p>
          <p className="font-mono text-xl font-bold text-foreground">{booking.bookingCode}</p>
        </div>
        <div className="text-right">
          <p className={`text-sm font-bold ${statusMeta.tone}`}>{statusMeta.label}</p>
          {booking.refundStatus !== 'NONE' && (
            <p className="text-xs text-muted-foreground">
              {REFUND_LABELS[booking.refundStatus] ?? booking.refundStatus}
            </p>
          )}
        </div>
      </div>

      {cancelFeedback && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-border-interactive bg-surface-elevated p-4 text-sm text-foreground"
        >
          {cancelFeedback.kind === 'success' ? (
            <CheckCircle2 aria-hidden="true" size={18} className="mt-0.5 text-success-foreground" />
          ) : cancelFeedback.kind === 'error' ? (
            <AlertTriangle aria-hidden="true" size={18} className="mt-0.5 text-destructive" />
          ) : (
            <Clock3 aria-hidden="true" size={18} className="mt-0.5 text-warning-foreground" />
          )}
          <span>{cancelFeedback.message}</span>
        </div>
      )}

      <div className="space-y-1">
        <h2 className="font-display text-xl font-bold leading-[1.35]">
          {booking.showtime.movieTitle}
        </h2>
        <p className="text-sm text-muted-foreground">
          {booking.showtime.cinemaName} · {booking.showtime.roomName} ·{' '}
          {formatVietnamTime(booking.showtime.startAt)}
        </p>
      </div>

      <dl className="grid gap-3 rounded-lg bg-background p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Người đặt (đã che)</dt>
          <dd className="font-bold">{booking.contactMasked.name}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Email (đã che)</dt>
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
                className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm"
              >
                <div>
                  <p className="font-mono font-bold">{ticket.ticketCode}</p>
                  <p className="text-xs text-muted-foreground">
                    Ghế {ticket.seatCode} · {ticket.status}
                  </p>
                </div>
                <Button asChild variant="outline" className="px-3 py-1 text-xs">
                  <Link to={`/tickets/${encodeURIComponent(ticket.ticketCode)}`}>Xem vé</Link>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap gap-3 border-t border-border pt-4">
        {safeContinueUrl && (
          <Button asChild>
            <a href={safeContinueUrl} referrerPolicy="no-referrer">
              Tiếp tục thanh toán
            </a>
          </Button>
        )}

        {booking.canCancel && !showCancelForm && (
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              setCancelFeedback(null);
              setShowCancelForm(true);
            }}
          >
            Hủy đơn & Hoàn tiền
          </Button>
        )}
      </div>

      {showCancelForm && (
        <section
          aria-label="Xác nhận hủy đơn"
          className="space-y-3 rounded-lg border border-destructive bg-surface-elevated p-4"
        >
          <h3 className="text-sm font-bold text-foreground">
            Xác nhận hủy toàn bộ đơn {booking.bookingCode}?
          </h3>
          <p className="text-xs text-muted-foreground">
            Vé sẽ chỉ bị hủy và ghế được mở lại sau khi cổng thanh toán xác nhận hoàn tiền thành
            công.
          </p>

          {accessToken ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                disabled={cancelMutation.isPending}
                onClick={() => cancelMutation.mutate({ targetCode: normalizedCode })}
              >
                {cancelMutation.isPending ? 'Đang xử lý…' : 'Xác nhận hủy'}
              </Button>
              <Button type="button" variant="outline" onClick={() => setShowCancelForm(false)}>
                Đóng
              </Button>
            </div>
          ) : (
            <form
              onSubmit={cancelForm.handleSubmit((values) =>
                cancelMutation.mutate({ targetCode: normalizedCode, email: values.email }),
              )}
              className="space-y-3"
            >
              <div className="space-y-1">
                <label htmlFor="cancelEmail" className="text-xs font-bold text-foreground">
                  Email đã dùng khi đặt vé (xác minh chủ đơn)
                </label>
                <input
                  id="cancelEmail"
                  type="email"
                  autoComplete="email"
                  className="w-full rounded-lg border border-border-interactive bg-surface px-3 py-2 text-sm text-foreground"
                  {...cancelForm.register('email')}
                />
                {cancelForm.formState.errors.email && (
                  <p role="alert" className="text-xs text-destructive">
                    {cancelForm.formState.errors.email.message}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="destructive" disabled={cancelMutation.isPending}>
                  {cancelMutation.isPending ? 'Đang xử lý…' : 'Xác nhận hủy'}
                </Button>
                <Button type="button" variant="outline" onClick={() => setShowCancelForm(false)}>
                  Đóng
                </Button>
              </div>
            </form>
          )}
        </section>
      )}
    </section>
  );
}

export function BookingLookupPage() {
  const { bookingCode: paramCode } = useParams();
  const navigate = useNavigate();
  const { accessToken } = useAuth();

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
      <header className="space-y-3 rounded-xl border border-border bg-surface p-5">
        <h1 className="font-display text-2xl font-bold leading-[1.35]">Tra cứu đơn đặt vé</h1>
        <form
          onSubmit={searchForm.handleSubmit(({ code }) => {
            navigate(`/bookings/${encodeURIComponent(code)}`);
          })}
          className="flex flex-col gap-3 sm:flex-row"
        >
          <div className="flex-1 space-y-1">
            <label htmlFor="bookingCodeSearch" className="sr-only">
              Mã đặt chỗ
            </label>
            <input
              id="bookingCodeSearch"
              type="text"
              placeholder="Nhập mã đặt chỗ (ví dụ: CBK9F4K2M8)"
              className="w-full rounded-lg border border-border-interactive bg-surface px-3 py-2 text-sm text-foreground uppercase focus-visible:outline-2 focus-visible:outline-focus"
              {...searchForm.register('code')}
            />
            {searchForm.formState.errors.code && (
              <p role="alert" className="text-xs text-destructive">
                {searchForm.formState.errors.code.message}
              </p>
            )}
          </div>
          <Button type="submit" className="min-h-10">
            <Search aria-hidden="true" size={16} className="mr-1.5" />
            Tra cứu
          </Button>
        </form>
      </header>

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
          normalizedCode={normalizedCode}
          accessToken={accessToken}
        />
      )}
    </div>
  );
}
