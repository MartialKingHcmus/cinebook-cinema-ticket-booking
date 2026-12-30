import { RefundReview } from './RefundReview.jsx';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Armchair,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Info,
  Popcorn,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Ticket,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import { fetchPublicMovies, movieQueryKeys } from '../movies/movies.api.js';
import { fetchManagerCinemas, fetchManagerShowtimes } from '../showtimes/showtimes.api.js';
import {
  ADMIN_CANCEL_REASON_OPTIONS,
  adminBookingsQueryKeys,
  adminCancelBooking,
  adminCancelSchema,
  fetchManagerBookingDetail,
  fetchManagerBookings,
  getAdminBookingsErrorMessage,
  getBookingStatusMeta,
  getRefundStatusMeta,
  hasAdminRole,
  isValidUuid,
  normalizeUtcIso,
  OPS_BOOKING_STATUS_OPTIONS,
  resolveAdminBookingsSessionId,
  shouldRefreshOnCancelError,
} from './admin-bookings.api.js';

const VALID_STATUS_SET = new Set(
  OPS_BOOKING_STATUS_OPTIONS.map((item) => item.value).filter(Boolean),
);
const BOOKING_CODE_FILTER_REGEX = /^[A-Z0-9]{1,16}$/i;

const TRIAGE_LANES = [
  { value: '', label: 'Tất cả đơn', accent: 'var(--primary)' },
  { value: 'CONFIRMED', label: 'Đã xác nhận', accent: 'var(--success-foreground)' },
  {
    value: 'PENDING_PAYMENT',
    label: 'Chờ thanh toán',
    accent: 'var(--warning-foreground, #f5b74a)',
  },
  { value: 'CANCELLED', label: 'Đã hủy', accent: 'var(--destructive)' },
];

function parsePositiveInt(raw, fallback, max = 100) {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function utcIsoToVnLocalInput(isoString) {
  if (!isoString) return '';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const get = (type) => parts.find((p) => p.type === type)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

function vnLocalInputToUtcIso(localStr) {
  const trimmed = String(localStr || '').trim();
  if (!trimmed) return '';
  const withSeconds = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed) ? `${trimmed}:00` : trimmed;
  const parsed = Date.parse(`${withSeconds}+07:00`);
  if (Number.isNaN(parsed)) return '';
  return new Date(parsed).toISOString();
}

function getVnDateRangePreset(presetKey) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')?.value ?? 2026);
  const m = Number(parts.find((p) => p.type === 'month')?.value ?? 1);
  const d = Number(parts.find((p) => p.type === 'day')?.value ?? 1);

  const fmt = (dateObj) => dateObj.toISOString().slice(0, 10);
  const endDateStr = fmt(new Date(Date.UTC(y, m - 1, d)));
  let startDateStr = endDateStr;
  if (presetKey === 'last7') {
    startDateStr = fmt(new Date(Date.UTC(y, m - 1, d - 6)));
  } else if (presetKey === 'last30') {
    startDateStr = fmt(new Date(Date.UTC(y, m - 1, d - 29)));
  } else if (presetKey === 'thisMonth') {
    startDateStr = fmt(new Date(Date.UTC(y, m - 1, 1)));
  }

  return {
    createdFrom: new Date(`${startDateStr}T00:00:00+07:00`).toISOString(),
    createdTo: new Date(`${endDateStr}T23:59:59+07:00`).toISOString(),
  };
}

function getEdgeColor(status, refundStatus) {
  if (refundStatus === 'MANUAL_REVIEW' || refundStatus === 'REQUESTED') {
    return 'var(--destructive)';
  }
  switch (status) {
    case 'CONFIRMED':
      return 'var(--success-foreground)';
    case 'PENDING_PAYMENT':
      return 'var(--warning-foreground, #f5b74a)';
    case 'CANCELLED':
    case 'PAYMENT_FAILED':
      return 'var(--destructive)';
    default:
      return 'var(--border)';
  }
}

const TICKET_BAR_PATTERN = [2, 1, 3, 1, 2, 2, 1, 3, 1, 2, 1, 1, 3, 2, 1, 2, 1, 3, 1, 2];

function RefundFeedbackToast({ toast, onDismiss }) {
  if (!toast) return null;
  const styles = {
    success: {
      Icon: CheckCircle2,
      className: 'border-success/50 bg-surface text-foreground',
      iconStyle: { color: 'var(--success-foreground)' },
    },
    info: {
      Icon: Info,
      className: 'border-border bg-surface text-foreground',
      iconStyle: { color: 'var(--primary)' },
    },
    warning: {
      Icon: AlertTriangle,
      className: 'border-warning/60 bg-surface text-foreground',
      iconStyle: { color: 'var(--warning-foreground, #f5b74a)' },
    },
    error: {
      Icon: XCircle,
      className: 'border-destructive/50 bg-surface text-foreground',
      iconStyle: { color: 'var(--destructive)' },
    },
  };
  const cfg = styles[toast.kind] ?? styles.info;
  const { Icon } = cfg;
  return (
    <div
      role={toast.kind === 'error' || toast.kind === 'warning' ? 'alert' : 'status'}
      aria-live="polite"
      className={`fixed bottom-4 right-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] items-start gap-2.5 rounded-xl border p-3.5 text-sm shadow-xl ${cfg.className}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" style={cfg.iconStyle} aria-hidden="true" />
      <p className="min-w-0 flex-1 leading-snug">{toast.message}</p>
      <button
        type="button"
        aria-label="Đóng thông báo"
        onClick={onDismiss}
        className="rounded-md p-0.5 text-muted-foreground hover:text-foreground"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

function BookingTicketPanel({
  bookingId,
  sessionId,
  accessToken,
  canAttemptAdminCancel,
  onFeedback,
}) {
  const queryClient = useQueryClient();
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState('OPERATIONAL_ISSUE');
  const [cancelFeedback, setCancelFeedback] = useState(null);
  const mountedRef = useRef(true);
  const activeBookingIdRef = useRef(bookingId);

  useEffect(() => {
    mountedRef.current = true;
    activeBookingIdRef.current = bookingId;
    return () => {
      mountedRef.current = false;
    };
  }, [bookingId]);

  const detailQuery = useQuery({
    queryKey: adminBookingsQueryKeys.detail(bookingId, sessionId),
    queryFn: ({ signal }) => fetchManagerBookingDetail(bookingId, { accessToken, signal }),
    enabled: Boolean(accessToken) && Boolean(bookingId) && sessionId > 0,
    staleTime: 5_000,
    refetchInterval: (q) =>
      ['MANUAL_REVIEW', 'PENDING'].includes(q.state.data?.refundStatus) ? 15000 : false,
  });

  const refreshAuthoritativeState = () => {
    queryClient.invalidateQueries({ queryKey: adminBookingsQueryKeys.all });
  };

  const cancelMutation = useMutation({
    mutationFn: ({ bookingId: targetBookingId, reason }) =>
      adminCancelBooking(targetBookingId, { reason }, { accessToken }),
    onSuccess: (data, variables) => {
      refreshAuthoritativeState();
      if (data?.status === 'CANCELLED') {
        onFeedback?.({ kind: 'success', message: 'Đã hủy đơn và ghi nhận hoàn tiền.' });
      } else {
        onFeedback?.({
          kind: 'info',
          message: 'Yêu cầu hoàn tiền đang được xử lý. Vui lòng chờ kết quả.',
        });
      }
      if (!mountedRef.current || activeBookingIdRef.current !== variables.bookingId) {
        return;
      }
      setConfirmingCancel(false);
      setCancelFeedback({
        kind: data?.status === 'CANCELLED' ? 'success' : 'pending',
        data,
      });
    },
    onError: (error, variables) => {
      if (shouldRefreshOnCancelError(error)) {
        refreshAuthoritativeState();
      }
      if (error?.status === 409) {
        onFeedback?.({
          kind: 'warning',
          message: 'Yêu cầu đã được xử lý. Trạng thái đơn đã được cập nhật.',
        });
      } else if (error?.status === 503 || error?.status === 0 || !error?.status) {
        onFeedback?.({
          kind: 'warning',
          message: 'Chưa xác định được kết quả. Vui lòng đồng bộ trạng thái trước khi tiếp tục.',
        });
      }
      if (!mountedRef.current || activeBookingIdRef.current !== variables.bookingId) {
        return;
      }
      setConfirmingCancel(false);
      setCancelFeedback({
        kind: 'error',
        error,
      });
    },
  });

  function handleConfirmCancel() {
    if (!canAttemptAdminCancel || !bookingId) return;
    const parsed = adminCancelSchema.safeParse({ reason: cancelReason });
    if (!parsed.success) return;
    cancelMutation.mutate({ bookingId, reason: parsed.data.reason });
  }

  const selectedDetail = detailQuery.data;
  const statusMeta = selectedDetail ? getBookingStatusMeta(selectedDetail.status) : null;
  const refundMeta = selectedDetail
    ? getRefundStatusMeta(selectedDetail.refundStatus, selectedDetail.refundMethod)
    : null;

  return (
    <div
      role="region"
      aria-label="Chi tiết đơn đặt vé"
      className="border-t border-dashed border-[var(--border)] bg-[var(--background)]/45 p-4 sm:p-5"
    >
      {detailQuery.isPending ? (
        <LoadingState label="Đang tải chi tiết đơn…" />
      ) : detailQuery.isError ? (
        <ErrorState
          message={getAdminBookingsErrorMessage(detailQuery.error)}
          onRetry={() => detailQuery.refetch()}
        />
      ) : selectedDetail ? (
        <div className="relative grid min-w-0 rounded-2xl border border-[var(--primary)]/45 bg-[var(--surface)] shadow-xl md:grid-cols-[minmax(0,1fr)_16.5rem]">
          {/* Left Main Cinema Ticket Body */}
          <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-5">
            {/* Ticket Top Strip */}
            <div className="flex min-w-0 items-start gap-2.5 border-b border-dashed border-[var(--border)] pb-3.5">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--primary)]/15 text-[var(--primary)]">
                <Ticket className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 wrap-anywhere">
                <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--primary)]">
                  Vé điện tử đối soát · Cinebook
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-2">
                  <h2 className="font-mono text-xl font-extrabold tracking-wider text-[var(--foreground)]">
                    {selectedDetail.bookingCode}
                  </h2>
                  {statusMeta && (
                    <Badge
                      className="max-w-full wrap-anywhere border bg-transparent whitespace-normal font-bold"
                      style={statusMeta.style}
                    >
                      {statusMeta.label}
                    </Badge>
                  )}
                  {refundMeta && (
                    <Badge
                      className="max-w-full wrap-anywhere border bg-transparent whitespace-normal"
                      style={refundMeta.style}
                    >
                      {refundMeta.label}
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            {/* Ticket Details Grid: Time + Seats | Combos */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-3 rounded-xl border border-[var(--border)]/70 bg-[var(--background)]/40 p-3.5">
                <div>
                  <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                    <Clock className="h-3.5 w-3.5 text-[var(--primary)]" aria-hidden="true" />
                    Suất chiếu (UTC+7)
                  </p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-[var(--foreground)]">
                    {formatVietnamTime(selectedDetail.startAt)}
                  </p>
                </div>

                <div className="border-t border-dashed border-[var(--border)] pt-2.5">
                  <p className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                    <Armchair className="h-3.5 w-3.5 text-[var(--primary)]" aria-hidden="true" />
                    Ghế đã đặt ({selectedDetail.seatCodes.length})
                  </p>
                  {selectedDetail.seatCodes.length > 1 && (
                    <span className="sr-only">{selectedDetail.seatCodes.join(', ')}</span>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {selectedDetail.seatCodes.map((code) => (
                      <span
                        key={code}
                        className="inline-flex min-w-10 items-center justify-center rounded-md border border-[var(--primary)]/50 bg-[var(--primary)]/12 px-2.5 py-1 font-mono text-xs font-extrabold text-[var(--foreground)]"
                      >
                        {code}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)]/70 bg-[var(--background)]/40 p-3.5">
                <p className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                  <Popcorn className="h-3.5 w-3.5 text-[var(--primary)]" aria-hidden="true" />
                  Combo bắp nước
                </p>
                {selectedDetail.combos.length === 0 ? (
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Đơn vé không kèm combo bắp nước.
                  </p>
                ) : (
                  <ul className="divide-y divide-[var(--border)]/70">
                    {selectedDetail.combos.map((combo, index) => (
                      <li
                        key={`${combo.name}-${index}`}
                        className="flex items-center justify-between py-1.5 text-xs first:pt-0 last:pb-0"
                      >
                        <span className="font-medium text-[var(--foreground)]">
                          {combo.name} × {combo.quantity}
                        </span>
                        <span className="font-bold tabular-nums text-[var(--foreground)]">
                          {formatVnd(combo.unitPriceVnd * combo.quantity)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {cancelFeedback?.kind === 'success' && (
              <div
                role="status"
                className="flex flex-col gap-1 rounded-lg border p-3 text-xs"
                style={{ borderColor: 'var(--success-foreground)' }}
              >
                <p
                  className="flex items-center gap-1.5 font-bold"
                  style={{ color: 'var(--success-foreground)' }}
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Đã hủy và hoàn tiền thành công
                </p>
                <p>
                  Số tiền hoàn: <strong>{formatVnd(cancelFeedback.data.refundedAmountVnd)}</strong>
                </p>
              </div>
            )}

            {cancelFeedback?.kind === 'pending' &&
              ['NONE', 'PENDING'].includes(selectedDetail.refundStatus) && (
                <div
                  role="status"
                  className="flex flex-col gap-1 rounded-lg border p-3 text-xs"
                  style={{ borderColor: 'var(--warning-foreground)' }}
                >
                  <p
                    className="flex items-center gap-1.5 font-bold"
                    style={{ color: 'var(--warning-foreground)' }}
                  >
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                    {cancelFeedback.data.refundStatus === 'MANUAL_REVIEW'
                      ? 'Yêu cầu hoàn tiền cần đối soát thủ công (202)'
                      : 'Đang chờ xử lý hoàn tiền (202)'}
                  </p>
                  <p>
                    {cancelFeedback.data.refundStatus === 'MANUAL_REVIEW'
                      ? 'Khoản hoàn tiền cần đối soát thủ công; hệ thống đã dừng thử lại tự động. Kiểm tra giao dịch với bộ phận thanh toán trước khi xử lý tiếp.'
                      : 'Yêu cầu hoàn tiền đã được tiếp nhận và đang chờ hệ thống xử lý.'}
                  </p>
                </div>
              )}

            {cancelFeedback?.kind === 'error' && (
              <ErrorState message={getAdminBookingsErrorMessage(cancelFeedback.error)} />
            )}

            {selectedDetail.refundStatus === 'SUCCEEDED' && (
              <p
                role="status"
                className="flex items-start gap-2 border-t border-dashed border-[var(--border)] pt-3.5 text-xs text-[var(--muted-foreground)]"
              >
                <Info
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success-foreground)]"
                  aria-hidden="true"
                />
                <span>Đơn này đã được hoàn tiền. Không thể hoàn tiền lần nữa.</span>
              </p>
            )}

            {selectedDetail.refundStatus === 'PENDING' && (
              <p
                role="status"
                className="flex items-start gap-2 border-t border-dashed border-[var(--border)] pt-3.5 text-xs text-[var(--muted-foreground)]"
              >
                <Clock
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning-foreground,#f5b74a)]"
                  aria-hidden="true"
                />
                <span>Yêu cầu hoàn tiền đang được xử lý. Vui lòng chờ kết quả.</span>
              </p>
            )}

            {selectedDetail.refundStatus === 'FAILED' && (
              <p
                role="status"
                className="flex items-start gap-2 border-t border-dashed border-[var(--border)] pt-3.5 text-xs text-[var(--destructive)]"
              >
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Hoàn tiền không thành công. Vui lòng kiểm tra lại giao dịch.</span>
              </p>
            )}

            {canAttemptAdminCancel &&
              selectedDetail.status === 'CONFIRMED' &&
              selectedDetail.refundStatus === 'MANUAL_REVIEW' && (
                <RefundReview
                  key={bookingId}
                  booking={selectedDetail}
                  sessionId={sessionId}
                  accessToken={accessToken}
                  refresh={refreshAuthoritativeState}
                  onFeedback={onFeedback}
                />
              )}
            {canAttemptAdminCancel &&
              selectedDetail.status === 'CONFIRMED' &&
              ['NONE', 'FAILED'].includes(selectedDetail.refundStatus) && (
                <div className="flex flex-wrap items-end gap-3 border-t border-dashed border-[var(--border)] pt-3.5">
                  <div className="min-w-[14rem] flex-1">
                    <Select
                      label="Lý do hủy đơn"
                      aria-label="Lý do hủy đơn"
                      value={cancelReason}
                      onChange={(event) => setCancelReason(event.target.value)}
                      options={ADMIN_CANCEL_REASON_OPTIONS}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => {
                      setConfirmingCancel(true);
                      setCancelFeedback(null);
                    }}
                  >
                    Hủy đơn vận hành (Admin)
                  </Button>
                  <ConfirmDialog
                    open={confirmingCancel}
                    loading={cancelMutation.isPending}
                    variant="destructive"
                    title={`Xác nhận hủy đơn ${selectedDetail.bookingCode}`}
                    description={`Đơn sẽ được gửi hủy vận hành và khởi tạo hoàn tiền toàn phần với lý do: ${
                      ADMIN_CANCEL_REASON_OPTIONS.find((opt) => opt.value === cancelReason)
                        ?.label ?? cancelReason
                    }.`}
                    confirmLabel="Xác nhận hủy đơn"
                    cancelLabel="Quay lại"
                    onClose={() => {
                      if (!cancelMutation.isPending) {
                        setConfirmingCancel(false);
                      }
                    }}
                    onConfirm={handleConfirmCancel}
                  />
                </div>
              )}
          </div>

          {/* Right Perforated Ticket Stub */}
          <div className="relative flex flex-col justify-between gap-4 border-t border-dashed border-[var(--border)] bg-[var(--background)]/65 p-5 md:border-l md:border-t-0">
            {/* Circular Ticket Tear Notches */}
            <span
              aria-hidden="true"
              className="hidden h-5 w-5 rounded-full border border-[var(--primary)]/40 bg-[var(--background)] md:absolute md:-left-2.5 md:-top-2.5 md:block"
            />
            <span
              aria-hidden="true"
              className="hidden h-5 w-5 rounded-full border border-[var(--primary)]/40 bg-[var(--background)] md:absolute md:-bottom-2.5 md:-left-2.5 md:block"
            />

            <div className="space-y-1 text-center md:text-left">
              <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
                Tổng thanh toán
              </p>
              <p className="text-2xl font-extrabold tabular-nums text-[var(--primary)]">
                {formatVnd(selectedDetail.totalVnd)}
              </p>
              <p className="text-xs text-[var(--muted-foreground)]">
                {selectedDetail.seatCodes.length} vé ghế
                {selectedDetail.combos.length > 0
                  ? ` · ${selectedDetail.combos.reduce((acc, c) => acc + c.quantity, 0)} combo`
                  : ''}
              </p>
            </div>

            <div className="space-y-2 border-t border-dashed border-[var(--border)] pt-3">
              <div
                aria-hidden="true"
                className="flex h-10 items-stretch justify-between gap-0.5 rounded-md bg-[var(--surface)]/80 px-2.5 py-2"
              >
                {TICKET_BAR_PATTERN.map((weight, idx) => (
                  <span
                    key={idx}
                    className="rounded-xs bg-[var(--foreground)]/65"
                    style={{ width: `${weight * 2}px` }}
                  />
                ))}
              </div>
              <p className="text-center font-mono text-[10px] tracking-widest text-[var(--muted-foreground)]">
                ĐỐI SOÁT VẬN HÀNH · ĐÃ ẨN QR
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ManagerBookingsPage() {
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedBookingId, setSelectedBookingId] = useState(null);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const sessionId = resolveAdminBookingsSessionId(accessToken, user);

  const showToast = (next) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(next);
    toastTimerRef.current = setTimeout(() => setToast(null), 6000);
  };

  useEffect(
    () => () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    setSelectedBookingId(null);
    if (sessionId === 0) {
      queryClient.cancelQueries({ queryKey: adminBookingsQueryKeys.all });
      queryClient.removeQueries({ queryKey: adminBookingsQueryKeys.all });
      return;
    }
    const predicate = (query) =>
      query.queryKey[0] === adminBookingsQueryKeys.all[0] && query.queryKey[2] !== sessionId;
    queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
  }, [queryClient, sessionId]);

  const page = parsePositiveInt(searchParams.get('page'), 1, 10000);
  const pageSize = parsePositiveInt(searchParams.get('pageSize'), 20, 100);
  const rawStatus = searchParams.get('status') || '';
  const status = VALID_STATUS_SET.has(rawStatus) ? rawStatus : '';
  const bookingCode = (searchParams.get('bookingCode') || '').trim().toUpperCase();
  const cinemaId = (searchParams.get('cinemaId') || '').trim();
  const showtimeId = (searchParams.get('showtimeId') || '').trim();
  const createdFrom = (searchParams.get('createdFrom') || '').trim();
  const createdTo = (searchParams.get('createdTo') || '').trim();

  const [filterDraft, setFilterDraft] = useState({
    bookingCode,
    cinemaId,
    showtimeId,
    createdFrom,
    createdTo,
  });
  const [filterValidationError, setFilterValidationError] = useState(null);

  useEffect(() => {
    setFilterDraft({ bookingCode, cinemaId, showtimeId, createdFrom, createdTo });
    setFilterValidationError(null);
  }, [bookingCode, cinemaId, showtimeId, createdFrom, createdTo]);

  const queryParams = {
    page,
    pageSize,
    status: status || undefined,
    refundStatus: searchParams.get('refundStatus') || undefined,
    bookingCode: bookingCode || undefined,
    cinemaId: cinemaId || undefined,
    showtimeId: showtimeId || undefined,
    createdFrom: createdFrom || undefined,
    createdTo: createdTo || undefined,
  };

  const canAttemptAdminCancel = hasAdminRole(user);

  const listQuery = useQuery({
    queryKey: adminBookingsQueryKeys.list(queryParams, sessionId),
    queryFn: ({ signal }) => fetchManagerBookings(queryParams, { accessToken, signal }),
    enabled: Boolean(accessToken) && sessionId > 0,
    staleTime: 10_000,
    refetchInterval: (q) =>
      (q.state.data?.data ?? []).some((row) =>
        ['MANUAL_REVIEW', 'PENDING'].includes(row.refundStatus),
      )
        ? 15000
        : false,
  });

  const enableFilterLookups =
    import.meta.env.MODE !== 'test' && Boolean(accessToken) && sessionId > 0;
  const draftCinemaIdValid = isValidUuid(filterDraft.cinemaId.trim())
    ? filterDraft.cinemaId.trim()
    : '';

  const managerCinemasQuery = useQuery({
    queryKey: ['tv4', 'admin-bookings', sessionId, 'filter-cinemas'],
    queryFn: () => fetchManagerCinemas(accessToken),
    enabled: enableFilterLookups,
    staleTime: 5 * 60_000,
  });

  const managerShowtimesQuery = useQuery({
    queryKey: ['tv4', 'admin-bookings', sessionId, 'filter-showtimes', draftCinemaIdValid || 'all'],
    queryFn: () =>
      fetchManagerShowtimes(
        { cinemaId: draftCinemaIdValid || undefined, page: 1, pageSize: 100 },
        accessToken,
      ),
    enabled: enableFilterLookups,
    staleTime: 30_000,
  });

  const filterMoviesQuery = useQuery({
    queryKey: movieQueryKeys.list({ page: 1, pageSize: 100 }),
    queryFn: () => fetchPublicMovies({ page: 1, pageSize: 100 }),
    enabled: enableFilterLookups,
    staleTime: 5 * 60_000,
  });

  const managerCinemas = useMemo(
    () => managerCinemasQuery.data?.data ?? [],
    [managerCinemasQuery.data],
  );
  const managerShowtimes = useMemo(
    () => managerShowtimesQuery.data?.data ?? [],
    [managerShowtimesQuery.data],
  );
  const filterMovieTitleById = useMemo(
    () => new Map((filterMoviesQuery.data?.data ?? []).map((m) => [m.id, m.title])),
    [filterMoviesQuery.data],
  );

  const triageCountQueries = useQueries({
    queries: TRIAGE_LANES.map((lane) => {
      const countParams = {
        page: 1,
        pageSize: 1,
        status: lane.value || undefined,
        bookingCode: bookingCode || undefined,
        cinemaId: cinemaId || undefined,
        showtimeId: showtimeId || undefined,
        createdFrom: createdFrom || undefined,
        createdTo: createdTo || undefined,
      };
      return {
        queryKey: ['tv4', 'admin-bookings', sessionId, 'triage-count', countParams],
        queryFn: ({ signal }) => fetchManagerBookings(countParams, { accessToken, signal }),
        enabled: enableFilterLookups,
        staleTime: 10_000,
      };
    }),
  });

  const rows = useMemo(() => listQuery.data?.data ?? [], [listQuery.data]);

  const pageSummary = useMemo(() => {
    let totalVnd = 0;
    let refundAttentionCount = 0;
    const byStatus = { CONFIRMED: 0, PENDING_PAYMENT: 0, CANCELLED: 0 };
    for (const row of rows) {
      totalVnd += Number(row.totalVnd ?? 0);
      if (row.refundStatus === 'MANUAL_REVIEW' || row.refundStatus === 'PENDING') {
        refundAttentionCount += 1;
      }
      if (Object.hasOwn(byStatus, row.status)) {
        byStatus[row.status] += 1;
      }
    }
    return { totalVnd, refundAttentionCount, byStatus };
  }, [rows]);

  const refreshAuthoritativeState = () => {
    queryClient.invalidateQueries({ queryKey: adminBookingsQueryKeys.all });
  };

  function updateSearchParams(next) {
    const updated = new URLSearchParams(searchParams);
    Object.entries(next).forEach(([key, value]) => {
      if (value === '' || value === undefined || value === null) {
        updated.delete(key);
      } else {
        updated.set(key, String(value));
      }
    });
    setSearchParams(updated, { replace: true });
  }

  function handleFilterSubmit(event) {
    event.preventDefault();
    const trimmedBookingCode = filterDraft.bookingCode.trim().toUpperCase();
    if (trimmedBookingCode && !BOOKING_CODE_FILTER_REGEX.test(trimmedBookingCode)) {
      setFilterValidationError('bookingCode chỉ gồm 1–16 ký tự chữ in hoa hoặc số.');
      return;
    }
    if (filterDraft.cinemaId.trim() && !isValidUuid(filterDraft.cinemaId)) {
      setFilterValidationError('cinemaId phải là UUID hợp lệ.');
      return;
    }
    if (filterDraft.showtimeId.trim() && !isValidUuid(filterDraft.showtimeId)) {
      setFilterValidationError('showtimeId phải là UUID hợp lệ.');
      return;
    }
    const normalizedFrom = filterDraft.createdFrom.trim()
      ? normalizeUtcIso(filterDraft.createdFrom)
      : undefined;
    const normalizedTo = filterDraft.createdTo.trim()
      ? normalizeUtcIso(filterDraft.createdTo)
      : undefined;
    if (filterDraft.createdFrom.trim() && !normalizedFrom) {
      setFilterValidationError('createdFrom không phải mốc thời gian hợp lệ.');
      return;
    }
    if (filterDraft.createdTo.trim() && !normalizedTo) {
      setFilterValidationError('createdTo không phải mốc thời gian hợp lệ.');
      return;
    }
    if (normalizedFrom && normalizedTo && Date.parse(normalizedFrom) > Date.parse(normalizedTo)) {
      setFilterValidationError('createdFrom phải nhỏ hơn hoặc bằng createdTo.');
      return;
    }

    setFilterValidationError(null);
    updateSearchParams({
      bookingCode: filterDraft.bookingCode.trim().toUpperCase(),
      cinemaId: filterDraft.cinemaId.trim(),
      showtimeId: filterDraft.showtimeId.trim(),
      createdFrom: normalizedFrom || '',
      createdTo: normalizedTo || '',
      page: 1,
    });
  }

  const hasAdvancedActive = Boolean(cinemaId || showtimeId || createdFrom || createdTo);

  return (
    <section className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 py-8">
      <header className="flex flex-col gap-3 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold leading-[1.3] text-[var(--foreground)]">
            Điều phối đơn đặt vé
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Theo dõi trạng thái thanh toán, đối soát biên lai ghế/combo và xử lý hoàn tiền vận hành
            (đã ẩn PII & mã QR).
          </p>
        </div>
        {accessToken && (
          <div className="flex flex-wrap items-center gap-2.5">
            {pageSummary.refundAttentionCount > 0 && (
              <Badge
                className="inline-flex items-center gap-1.5 border bg-transparent px-3 py-1.5"
                style={{ color: 'var(--destructive)', borderColor: 'var(--destructive)' }}
              >
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                {pageSummary.refundAttentionCount} đơn cần soát hoàn tiền
              </Badge>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={refreshAuthoritativeState}
              className="shrink-0 whitespace-nowrap"
            >
              <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Làm mới trạng thái
            </Button>
          </div>
        )}
      </header>

      {!accessToken ? (
        <Card className="flex flex-col gap-4 p-6">
          <p className="text-sm text-[var(--foreground)]">
            Vui lòng đăng nhập bằng tài khoản Quản lý cụm rạp hoặc Quản trị viên để xem danh sách
            đơn đặt vé vận hành.
          </p>
          <div>
            <Button asChild variant="primary">
              <Link to="/login">Đăng nhập</Link>
            </Button>
          </div>
        </Card>
      ) : (
        <>
          {/* Cash-State Triage Strip */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {TRIAGE_LANES.map((lane, laneIndex) => {
              const active = status === lane.value;
              const authoritativeTotal = triageCountQueries[laneIndex]?.data?.meta?.totalItems;
              const laneCount =
                typeof authoritativeTotal === 'number'
                  ? authoritativeTotal
                  : lane.value === ''
                    ? (listQuery.data?.meta?.totalItems ?? rows.length)
                    : pageSummary.byStatus[lane.value];
              return (
                <button
                  key={lane.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => updateSearchParams({ status: lane.value, page: 1 })}
                  className={`flex items-center justify-between rounded-xl border px-4 py-3 text-left transition-all ${
                    active
                      ? 'border-[var(--primary)] bg-[var(--primary)]/12 shadow-sm'
                      : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--primary)]/50'
                  }`}
                >
                  <div>
                    <p className="text-xs font-semibold text-[var(--muted-foreground)]">
                      {lane.label}
                    </p>
                    <p className="mt-0.5 text-xl font-extrabold tabular-nums text-[var(--foreground)]">
                      {laneCount}
                    </p>
                  </div>
                  <span
                    className="h-8 w-1.5 rounded-full"
                    style={{ backgroundColor: lane.accent }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          {/* Dispatch Filter Bar */}
          <Card className="p-4">
            <form
              onSubmit={handleFilterSubmit}
              aria-label="Bộ lọc đơn đặt vé vận hành"
              className="space-y-3"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[1.2fr_1fr_1fr_auto_auto]">
                <Input
                  label="Mã đơn"
                  type="text"
                  maxLength={16}
                  placeholder="CBK9F4K2M8"
                  value={filterDraft.bookingCode}
                  onChange={(event) =>
                    setFilterDraft((prev) => ({ ...prev, bookingCode: event.target.value }))
                  }
                  className="font-mono uppercase"
                />

                <Select
                  label="Trạng thái"
                  aria-label="Lọc theo trạng thái đơn"
                  value={status}
                  onChange={(event) => updateSearchParams({ status: event.target.value, page: 1 })}
                  options={OPS_BOOKING_STATUS_OPTIONS}
                />

                <Select
                  label="Trạng thái hoàn tiền"
                  value={searchParams.get('refundStatus') || ''}
                  onChange={(e) => updateSearchParams({ refundStatus: e.target.value, page: 1 })}
                  options={[
                    { value: '', label: 'Tất cả' },
                    { value: 'PENDING', label: 'Đang xử lý' },
                    { value: 'MANUAL_REVIEW', label: 'Chờ đối soát' },
                    { value: 'SUCCEEDED', label: 'Đã hoàn tiền' },
                    { value: 'FAILED', label: 'Hoàn tiền thất bại' },
                  ]}
                />
                <div className="flex items-end gap-2">
                  <Button type="submit" variant="primary">
                    Áp dụng bộ lọc
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setFilterDraft({
                        bookingCode: '',
                        cinemaId: '',
                        showtimeId: '',
                        createdFrom: '',
                        createdTo: '',
                      });
                      setFilterValidationError(null);
                      setSearchParams(new URLSearchParams(), { replace: true });
                    }}
                  >
                    Xóa lọc
                  </Button>
                </div>

                <div className="flex items-end justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    aria-expanded={showAdvancedFilters || hasAdvancedActive}
                    onClick={() => setShowAdvancedFilters((v) => !v)}
                  >
                    <SlidersHorizontal className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Lọc nâng cao
                  </Button>
                </div>
              </div>

              <div
                className={
                  showAdvancedFilters || hasAdvancedActive
                    ? 'grid grid-cols-1 gap-4 border-t border-[var(--border)] pt-4 sm:grid-cols-2'
                    : 'sr-only'
                }
              >
                <div className="min-w-0 space-y-2 rounded-xl border border-[var(--border)]/70 bg-[var(--background)]/35 p-3">
                  {enableFilterLookups && (
                    <Select
                      label="Chọn nhanh rạp"
                      aria-label="Chọn nhanh rạp theo danh sách"
                      value={
                        managerCinemas.some((c) => c.id === filterDraft.cinemaId.trim())
                          ? filterDraft.cinemaId.trim()
                          : ''
                      }
                      onChange={(event) => {
                        const nextCinemaId = event.target.value;
                        setFilterDraft((prev) => ({
                          ...prev,
                          cinemaId: nextCinemaId,
                          showtimeId: '',
                        }));
                      }}
                    >
                      <option value="">Tất cả rạp</option>
                      {managerCinemas.map((cinema) => (
                        <option key={cinema.id} value={cinema.id}>
                          {cinema.name}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Input
                    label="ID rạp (cinemaId)"
                    type="text"
                    placeholder="Nhập hoặc dán ID rạp"
                    value={filterDraft.cinemaId}
                    onChange={(event) =>
                      setFilterDraft((prev) => ({ ...prev, cinemaId: event.target.value }))
                    }
                    className="font-mono text-xs"
                  />
                </div>

                <div className="min-w-0 space-y-2 rounded-xl border border-[var(--border)]/70 bg-[var(--background)]/35 p-3">
                  {enableFilterLookups && (
                    <Select
                      label={
                        draftCinemaIdValid
                          ? 'Chọn nhanh suất chiếu (theo rạp đã chọn)'
                          : 'Chọn nhanh suất chiếu (tất cả rạp)'
                      }
                      aria-label="Chọn nhanh suất chiếu theo danh sách"
                      value={
                        managerShowtimes.some((st) => st.id === filterDraft.showtimeId.trim())
                          ? filterDraft.showtimeId.trim()
                          : ''
                      }
                      onChange={(event) =>
                        setFilterDraft((prev) => ({ ...prev, showtimeId: event.target.value }))
                      }
                    >
                      <option value="">
                        {managerShowtimes.length === 0
                          ? 'Không có suất chiếu trong rạp này'
                          : `Chọn từ ${managerShowtimes.length} suất chiếu`}
                      </option>
                      {managerShowtimes.map((st) => {
                        const title = filterMovieTitleById.get(st.movieId) || 'Suất chiếu';
                        return (
                          <option key={st.id} value={st.id}>
                            {formatVietnamTime(st.startAt)} · {title} ({st.format})
                          </option>
                        );
                      })}
                    </Select>
                  )}
                  <Input
                    label="ID suất chiếu (showtimeId)"
                    type="text"
                    placeholder="Nhập hoặc dán ID suất chiếu"
                    value={filterDraft.showtimeId}
                    onChange={(event) =>
                      setFilterDraft((prev) => ({ ...prev, showtimeId: event.target.value }))
                    }
                    className="font-mono text-xs"
                  />
                </div>

                <div className="min-w-0 space-y-3 rounded-xl border border-[var(--border)]/70 bg-[var(--background)]/35 p-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs font-bold text-[var(--foreground)]">
                      <CalendarClock
                        className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 wrap-anywhere">
                        Khoảng thời gian tạo đơn (giờ Việt Nam UTC+7)
                      </span>
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { key: 'today', label: 'Hôm nay' },
                        { key: 'last7', label: '7 ngày qua' },
                        { key: 'last30', label: '30 ngày qua' },
                        { key: 'thisMonth', label: 'Tháng này' },
                      ].map((preset) => (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => {
                            const range = getVnDateRangePreset(preset.key);
                            setFilterDraft((prev) => ({
                              ...prev,
                              createdFrom: range.createdFrom,
                              createdTo: range.createdTo,
                            }));
                          }}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--foreground)] transition-colors hover:border-[var(--primary)] hover:bg-[var(--primary)]/15"
                        >
                          {preset.label}
                        </button>
                      ))}
                      {(filterDraft.createdFrom || filterDraft.createdTo) && (
                        <button
                          type="button"
                          onClick={() =>
                            setFilterDraft((prev) => ({
                              ...prev,
                              createdFrom: '',
                              createdTo: '',
                            }))
                          }
                          className="px-2 py-1 text-[11px] font-semibold text-[var(--primary)] hover:underline"
                        >
                          Xóa mốc giờ
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Input
                        label="Chọn từ thời điểm"
                        type="datetime-local"
                        className="min-w-0 max-w-full"
                        value={utcIsoToVnLocalInput(filterDraft.createdFrom)}
                        onChange={(event) => {
                          const iso = vnLocalInputToUtcIso(event.target.value);
                          setFilterDraft((prev) => ({ ...prev, createdFrom: iso }));
                        }}
                      />
                      <Input
                        label="Từ thời điểm tạo (UTC ISO)"
                        type="text"
                        placeholder="2026-12-01T00:00:00Z"
                        value={filterDraft.createdFrom}
                        onChange={(event) =>
                          setFilterDraft((prev) => ({ ...prev, createdFrom: event.target.value }))
                        }
                        className="font-mono text-xs"
                      />
                    </div>

                    <div className="space-y-2">
                      <Input
                        label="Chọn đến thời điểm"
                        type="datetime-local"
                        className="min-w-0 max-w-full"
                        value={utcIsoToVnLocalInput(filterDraft.createdTo)}
                        onChange={(event) => {
                          const iso = vnLocalInputToUtcIso(event.target.value);
                          setFilterDraft((prev) => ({ ...prev, createdTo: iso }));
                        }}
                      />
                      <Input
                        label="Đến thời điểm tạo (UTC ISO)"
                        type="text"
                        placeholder="2026-12-31T23:59:59Z"
                        value={filterDraft.createdTo}
                        onChange={(event) =>
                          setFilterDraft((prev) => ({ ...prev, createdTo: event.target.value }))
                        }
                        className="font-mono text-xs"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {filterValidationError && (
                <p role="alert" className="text-xs font-medium text-[var(--destructive)]">
                  {filterValidationError}
                </p>
              )}
            </form>
          </Card>

          {/* Full-width Dispatch Queue + Slide-Over Inspection Receipt */}
          <div>
            <div>
              {listQuery.isPending ? (
                <LoadingState label="Đang tải danh sách đơn đặt vé…" />
              ) : listQuery.isError ? (
                <ErrorState
                  message={getAdminBookingsErrorMessage(listQuery.error)}
                  onRetry={() => listQuery.refetch()}
                />
              ) : rows.length === 0 ? (
                <EmptyState
                  title="Không tìm thấy đơn đặt vé phù hợp"
                  description="Kiểm tra lại phạm vi rạp hoặc nới lỏng bộ lọc thời gian."
                />
              ) : (
                <div className="flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]">
                    <span>
                      Hiển thị <strong>{rows.length}</strong> /{' '}
                      <strong>{listQuery.data.meta.totalItems ?? rows.length}</strong> đơn đặt vé
                      vận hành
                    </span>
                    <span className="tabular-nums">
                      Tổng giá trị trang này:{' '}
                      <strong className="text-[var(--foreground)]">
                        {formatVnd(pageSummary.totalVnd)}
                      </strong>
                    </span>
                  </div>

                  <ul className="flex flex-col gap-2.5" aria-label="Danh sách đơn đặt vé vận hành">
                    {rows.map((row) => {
                      const statusMeta = getBookingStatusMeta(row.status);
                      const refundMeta = getRefundStatusMeta(row.refundStatus, row.refundMethod);
                      const isSelected = selectedBookingId === row.id;
                      const edgeColor = getEdgeColor(row.status, row.refundStatus);

                      return (
                        <li
                          key={row.id}
                          className={`group relative rounded-xl border transition-all ${
                            isSelected
                              ? 'border-[var(--primary)] bg-[var(--surface-elevated)] shadow-md'
                              : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--primary)]/50'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 left-0 w-1.5 rounded-l-xl"
                            style={{ backgroundColor: edgeColor }}
                          />
                          <button
                            type="button"
                            className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-4 rounded-xl py-3.5 pl-5 pr-4 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                            aria-expanded={isSelected}
                            aria-labelledby={`toggle-${row.id}`}
                            aria-describedby={`summary-${row.id} amount-${row.id}`}
                            onClick={() =>
                              setSelectedBookingId((prev) => (prev === row.id ? null : row.id))
                            }
                          >
                            <span id={`summary-${row.id}`} className="min-w-0 space-y-1.5">
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-base font-extrabold tracking-wide text-[var(--foreground)]">
                                  {row.bookingCode}
                                </span>
                                <Badge
                                  className="border bg-transparent text-[11px]"
                                  style={statusMeta.style}
                                >
                                  {statusMeta.label}
                                </Badge>
                                {refundMeta && (
                                  <Badge
                                    className="border bg-transparent text-[11px]"
                                    style={refundMeta.style}
                                  >
                                    {refundMeta.label}
                                  </Badge>
                                )}
                              </span>
                              <span className="inline-flex items-center gap-1.5 text-xs tabular-nums text-[var(--muted-foreground)]">
                                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                                Suất chiếu: {formatVietnamTime(row.startAt)}
                              </span>
                            </span>

                            <span className="flex items-center gap-4">
                              <span
                                id={`amount-${row.id}`}
                                className="text-right text-lg font-extrabold tabular-nums text-[var(--foreground)]"
                              >
                                {formatVnd(row.totalVnd)}
                              </span>
                              <Button asChild variant={isSelected ? 'primary' : 'outline'}>
                                <span id={`toggle-${row.id}`}>
                                  {isSelected ? 'Thu gọn' : 'Chi tiết'}
                                  <ChevronDown
                                    className={`ml-1 h-4 w-4 transition-transform duration-150 ${isSelected ? 'rotate-180' : ''}`}
                                    aria-hidden="true"
                                  />
                                </span>
                              </Button>
                            </span>
                          </button>

                          {isSelected && (
                            <BookingTicketPanel
                              key={`${row.id}:${sessionId}`}
                              bookingId={row.id}
                              sessionId={sessionId}
                              accessToken={accessToken}
                              canAttemptAdminCancel={canAttemptAdminCancel}
                              onFeedback={showToast}
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>

                  <div className="border-t border-[var(--border)] pt-4">
                    <Pagination
                      page={page}
                      totalPages={Math.max(listQuery.data.meta.totalPages ?? 1, 1)}
                      onPageChange={(nextPage) => updateSearchParams({ page: nextPage })}
                      disabled={listQuery.isFetching}
                      label="Phân trang đơn đặt vé"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
      <RefundFeedbackToast toast={toast} onDismiss={() => setToast(null)} />
    </section>
  );
}
