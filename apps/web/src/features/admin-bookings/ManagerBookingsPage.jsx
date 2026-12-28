import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Armchair,
  CalendarClock,
  CheckCircle2,
  Clock,
  Popcorn,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Ticket,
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
import { fetchPublicMovies } from '../movies/movies.api.js';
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

import { Drawer } from '../../components/ui/overlay.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';

const VALID_STATUS_SET = new Set(
  OPS_BOOKING_STATUS_OPTIONS.map((item) => item.value).filter(Boolean),
);
const BOOKING_CODE_FILTER_REGEX = /^[A-Z0-9]{1,16}$/i;

const TRIAGE_LANES = OPS_BOOKING_STATUS_OPTIONS.map((option) =>
  option.value ? option : { ...option, label: 'Tất cả đơn' },
);

function indexById(rows) {
  return new Map(rows.map((row) => [row.id, row]));
}
async function loadDirectory(fetchPage, signal) {
  const first = await fetchPage(1);
  const rows = [...first.data];
  for (let page = 2; page <= first.meta?.totalPages; page++) {
    signal.throwIfAborted();
    rows.push(...(await fetchPage(page)).data);
  }
  return rows;
}
function bookingInfo(row, cinemas, showtimes, movies) {
  const showtime = showtimes.get(row.showtimeId);
  return {
    cinema: cinemas.get(row.cinemaId)?.name,
    movie: movies.get(showtime?.movieId)?.title,
    format: showtime?.format,
  };
}
function BookingLocation({ info }) {
  return (
    <div className="space-y-1 [overflow-wrap:anywhere]">
      <p className="font-bold">{info.movie || 'Chưa có tên phim'}</p>
      <p className="text-small text-muted-foreground">
        {info.cinema || 'Chưa có tên rạp'}
        {info.format && ' · ' + info.format}
      </p>
    </div>
  );
}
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
    case 'EXPIRED':
      return 'var(--muted-foreground)';
    case 'CANCELLED':
    case 'PAYMENT_FAILED':
      return 'var(--destructive)';
    default:
      return 'var(--primary)';
  }
}

const TICKET_BAR_PATTERN = [2, 1, 3, 1, 2, 2, 1, 3, 1, 2, 1, 1, 3, 2, 1, 2, 1, 3, 1, 2];

function BookingTicketPanel({
  bookingId,
  sessionId,
  accessToken,
  canAttemptAdminCancel,
  cinemas,
  showtimes,
  movies,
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
  });

  const refreshAuthoritativeState = () => {
    queryClient.invalidateQueries({ queryKey: adminBookingsQueryKeys.all });
  };

  const cancelMutation = useMutation({
    mutationFn: ({ bookingId: targetBookingId, reason }) =>
      adminCancelBooking(targetBookingId, { reason }, { accessToken }),
    onSuccess: (data, variables) => {
      refreshAuthoritativeState();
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
  const refundMeta = selectedDetail ? getRefundStatusMeta(selectedDetail.refundStatus) : null;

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
        <div className="relative grid overflow-hidden rounded-2xl border border-[var(--primary)]/45 bg-[var(--surface)] shadow-xl">
          {/* Left Main Cinema Ticket Body */}
          <div className="flex flex-col gap-4 p-5">
            {/* Ticket Top Strip */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-dashed border-[var(--border)] pb-3.5">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--primary)]/15 text-[var(--primary)]">
                  <Ticket className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--primary)]">
                    Mã đơn
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2">
                    <h2 className="font-mono text-xl font-extrabold tracking-wider text-[var(--foreground)]">
                      {selectedDetail.bookingCode}
                    </h2>
                    {statusMeta && (
                      <Badge className="border bg-transparent font-bold" style={statusMeta.style}>
                        {statusMeta.label}
                      </Badge>
                    )}
                    {refundMeta && selectedDetail.refundStatus !== 'NONE' && (
                      <Badge className="border bg-transparent" style={refundMeta.style}>
                        {refundMeta.label}
                      </Badge>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Ticket Details Grid: Time + Seats | Combos */}
            <BookingLocation info={bookingInfo(selectedDetail, cinemas, showtimes, movies)} />
            <p className="text-small text-muted-foreground">
              Ngày tạo đơn · {formatVietnamTime(selectedDetail.createdAt)}
            </p>
            <div className="grid gap-3">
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

            {cancelFeedback?.kind === 'pending' && (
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
                    ? 'Yêu cầu hoàn tiền cần đối soát thủ công'
                    : 'Đang chờ xử lý hoàn tiền'}
                </p>
                <p>{cancelFeedback.data.message}</p>
              </div>
            )}

            {cancelFeedback?.kind === 'error' && (
              <ErrorState message={getAdminBookingsErrorMessage(cancelFeedback.error)} />
            )}

            {canAttemptAdminCancel && selectedDetail.status === 'CONFIRMED' && (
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
                  Hủy đơn và hoàn tiền
                </Button>
                <ConfirmDialog
                  open={confirmingCancel}
                  loading={cancelMutation.isPending}
                  variant="destructive"
                  title={`Xác nhận hủy đơn ${selectedDetail.bookingCode}`}
                  description={`Yêu cầu hủy đơn và hoàn toàn bộ tiền với lý do ${
                    ADMIN_CANCEL_REASON_OPTIONS.find((opt) => opt.value === cancelReason)?.label ??
                    cancelReason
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
          <div className="space-y-4 border-t border-dashed border-border bg-background/50 p-5">
            <div className="space-y-1 text-center md:text-left">
              <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
                Giá trị đơn
              </p>
              <p className="text-2xl font-extrabold tabular-nums text-[var(--primary)]">
                {formatVnd(selectedDetail.totalVnd)}
              </p>
              <p className="text-xs text-[var(--muted-foreground)]">
                {selectedDetail.seatCodes.length} vé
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
                CINEBOOK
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
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(() =>
    Boolean(
      searchParams.get('showtimeId') ||
      searchParams.get('createdFrom') ||
      searchParams.get('createdTo'),
    ),
  );
  const [movieId, setMovieId] = useState('');
  const sessionId = resolveAdminBookingsSessionId(accessToken, user);

  useEffect(() => {
    setSelectedBookingId(null);
    setMovieId('');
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
    setMovieId('');
    setFilterDraft({ bookingCode, cinemaId, showtimeId, createdFrom, createdTo });
    setFilterValidationError(null);
  }, [bookingCode, cinemaId, showtimeId, createdFrom, createdTo]);

  const queryParams = {
    page,
    pageSize,
    status: status || undefined,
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
  });

  const enabled = Boolean(accessToken) && sessionId > 0;
  const directoryQueries = useQueries({
    queries: [
      ['cinemas', (page) => fetchManagerCinemas(accessToken, { page, pageSize: 100 })],
      ['showtimes', (page) => fetchManagerShowtimes({ page, pageSize: 100 }, accessToken)],
      ['movies', (page) => fetchPublicMovies({ page, pageSize: 100 })],
    ].map(([key, fetchPage]) => ({
      queryKey: [...adminBookingsQueryKeys.all, 'directory', sessionId, key],
      queryFn: ({ signal }) => loadDirectory(fetchPage, signal),
      enabled,
      staleTime: 60000,
      select: indexById,
    })),
  });
  const [cinemas, showtimes, movies] = directoryQueries.map((q) => q.data ?? new Map());
  const availableShows = [...showtimes.values()].filter(
    (st) => !filterDraft.cinemaId || st.cinemaId === filterDraft.cinemaId,
  );
  const movieIds = new Set(availableShows.map((st) => st.movieId));
  const rows = useMemo(() => listQuery.data?.data ?? [], [listQuery.data]);
  const entireList =
    !status && listQuery.isSuccess && listQuery.data.meta.totalItems === rows.length;
  const triageCountQueries = useQueries({
    queries: TRIAGE_LANES.map((lane) => {
      const countParams = { ...queryParams, page: 1, pageSize: 1, status: lane.value || undefined };
      return {
        queryKey: adminBookingsQueryKeys.list(countParams, sessionId),
        queryFn: ({ signal }) => fetchManagerBookings(countParams, { accessToken, signal }),
        enabled: enabled && listQuery.isSuccess && !entireList && lane.value !== status,
        staleTime: 10000,
      };
    }),
  });
  const pageSummary = useMemo(() => {
    let totalVnd = 0;
    let refundAttentionCount = 0;
    const byStatus = Object.fromEntries(TRIAGE_LANES.map((lane) => [lane.value, 0]));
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
      setFilterValidationError('Mã đơn chỉ gồm 1–16 ký tự chữ in hoa hoặc số.');
      return;
    }
    if (filterDraft.cinemaId.trim() && !isValidUuid(filterDraft.cinemaId)) {
      setFilterValidationError('Vui lòng chọn lại rạp.');
      return;
    }
    if (filterDraft.showtimeId.trim() && !isValidUuid(filterDraft.showtimeId)) {
      setFilterValidationError('Vui lòng chọn lại suất chiếu.');
      return;
    }
    const normalizedFrom = filterDraft.createdFrom.trim()
      ? normalizeUtcIso(filterDraft.createdFrom)
      : undefined;
    const normalizedTo = filterDraft.createdTo.trim()
      ? normalizeUtcIso(filterDraft.createdTo)
      : undefined;
    if (filterDraft.createdFrom.trim() && !normalizedFrom) {
      setFilterValidationError('Thời điểm bắt đầu không phải mốc thời gian hợp lệ.');
      return;
    }
    if (filterDraft.createdTo.trim() && !normalizedTo) {
      setFilterValidationError('Thời điểm kết thúc không phải mốc thời gian hợp lệ.');
      return;
    }
    if (normalizedFrom && normalizedTo && Date.parse(normalizedFrom) > Date.parse(normalizedTo)) {
      setFilterValidationError('Thời điểm bắt đầu phải trước hoặc bằng thời điểm kết thúc.');
      return;
    }

    if (movieId && !filterDraft.showtimeId) {
      setFilterValidationError('Chọn suất chiếu của phim để tìm đơn.');
      setShowAdvancedFilters(true);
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

  const hasAdvancedActive = Boolean(showtimeId || createdFrom || createdTo);

  return (
    <section className="min-w-0 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-heading-md font-bold text-foreground">Quản lý đơn đặt vé</h1>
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
              Làm mới
            </Button>
          </div>
        )}
      </header>

      {!accessToken ? (
        <Card className="flex flex-col gap-4 p-6">
          <p className="text-sm text-[var(--foreground)]">
            Vui lòng đăng nhập bằng tài khoản Quản lý cụm rạp hoặc Quản trị viên để xem danh sách
            đơn đặt vé.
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
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
            {TRIAGE_LANES.map((lane, laneIndex) => {
              const active = status === lane.value;
              const authoritativeTotal = triageCountQueries[laneIndex]?.data?.meta?.totalItems;
              const laneCount = active
                ? listQuery.data?.meta.totalItems
                : entireList
                  ? pageSummary.byStatus[lane.value]
                  : authoritativeTotal;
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
                      {laneCount ?? '—'}
                    </p>
                  </div>
                  <span
                    className="h-8 w-1.5 rounded-full"
                    style={{ backgroundColor: getEdgeColor(lane.value) }}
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
              aria-label="Bộ lọc đơn đặt vé"
              className="space-y-3"
            >
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto_auto]">
                <Input
                  label="Mã đơn"
                  type="text"
                  maxLength={16}
                  placeholder="Nhập mã đơn"
                  value={filterDraft.bookingCode}
                  onChange={(event) =>
                    setFilterDraft((prev) => ({ ...prev, bookingCode: event.target.value }))
                  }
                  className="font-mono uppercase"
                />

                <Select
                  label="Rạp chiếu"
                  value={filterDraft.cinemaId}
                  options={[
                    { value: '', label: 'Tất cả rạp' },
                    ...[...cinemas.values()].map((c) => ({ value: c.id, label: c.name })),
                  ]}
                  onChange={(event) => {
                    setMovieId('');
                    setFilterDraft({
                      ...filterDraft,
                      cinemaId: event.target.value,
                      showtimeId: '',
                    });
                  }}
                />
                <Select
                  label="Trạng thái"
                  aria-label="Lọc theo trạng thái đơn"
                  value={status}
                  onChange={(event) => updateSearchParams({ status: event.target.value, page: 1 })}
                  options={OPS_BOOKING_STATUS_OPTIONS}
                />

                <div className="flex items-end gap-2">
                  <Button type="submit" variant="primary">
                    Tìm kiếm
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setMovieId('');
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
                    aria-expanded={showAdvancedFilters}
                    onClick={() => setShowAdvancedFilters((v) => !v)}
                  >
                    <SlidersHorizontal className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Lọc nâng cao{hasAdvancedActive ? ' •' : ''}
                  </Button>
                </div>
              </div>

              {directoryQueries.some((q) => q.isError) && (
                <p role="alert" className="text-small text-destructive">
                  Không tải được một số tên phim hoặc rạp.{' '}
                  <button
                    type="button"
                    className="underline"
                    onClick={() =>
                      directoryQueries.filter((q) => q.isError).forEach((q) => q.refetch())
                    }
                  >
                    Thử lại
                  </button>
                </p>
              )}
              {showAdvancedFilters && (
                <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
                  <Select
                    label="Tìm suất theo phim"
                    value={movieId}
                    onChange={(event) => {
                      setMovieId(event.target.value);
                      setFilterDraft({ ...filterDraft, showtimeId: '' });
                    }}
                    options={[
                      { value: '', label: 'Tất cả phim' },
                      ...[...movies.values()]
                        .filter((m) => movieIds.has(m.id))
                        .map((m) => ({ value: m.id, label: m.title })),
                    ]}
                  />
                  <Select
                    label="Suất chiếu"
                    value={filterDraft.showtimeId}
                    onChange={(event) =>
                      setFilterDraft({ ...filterDraft, showtimeId: event.target.value })
                    }
                    options={[
                      { value: '', label: movieId ? 'Chọn suất chiếu' : 'Tất cả suất chiếu' },
                      ...availableShows
                        .filter((st) => !movieId || movieId === st.movieId)
                        .map((st) => ({
                          value: st.id,
                          label: [
                            formatVietnamTime(st.startAt),
                            movies.get(st.movieId)?.title,
                            cinemas.get(st.cinemaId)?.name,
                            st.format,
                          ]
                            .filter(Boolean)
                            .join(' · '),
                        })),
                    ]}
                  />
                  <div className="space-y-3 rounded-xl border border-[var(--border)]/70 bg-[var(--background)]/35 p-3 sm:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--foreground)]">
                        <CalendarClock
                          className="h-3.5 w-3.5 text-[var(--primary)]"
                          aria-hidden="true"
                        />
                        Khoảng thời gian tạo đơn (giờ Việt Nam UTC+7)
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

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Input
                          label="Từ ngày giờ"
                          type="datetime-local"
                          value={utcIsoToVnLocalInput(filterDraft.createdFrom)}
                          onChange={(event) => {
                            const iso = vnLocalInputToUtcIso(event.target.value);
                            setFilterDraft((prev) => ({ ...prev, createdFrom: iso }));
                          }}
                        />
                      </div>

                      <div className="space-y-2">
                        <Input
                          label="Đến ngày giờ"
                          type="datetime-local"
                          value={utcIsoToVnLocalInput(filterDraft.createdTo)}
                          onChange={(event) => {
                            const iso = vnLocalInputToUtcIso(event.target.value);
                            setFilterDraft((prev) => ({ ...prev, createdTo: iso }));
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {filterValidationError && (
                <p role="alert" className="text-xs font-medium text-[var(--destructive)]">
                  {filterValidationError}
                </p>
              )}
            </form>
          </Card>
          {/* Full-width Dispatch Queue + Slide-Over Inspection Receipt */}
          <div className="rounded-xl border border-border bg-surface p-4">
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
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--muted-foreground)]">
                    <span>
                      Hiển thị {(page - 1) * pageSize + 1}–{(page - 1) * pageSize + rows.length} /{' '}
                      {listQuery.data.meta.totalItems ?? rows.length} đơn
                    </span>
                    <span className="tabular-nums">
                      Tổng giá trị trang này:{' '}
                      <strong className="text-[var(--foreground)]">
                        {formatVnd(pageSummary.totalVnd)}
                      </strong>
                    </span>
                  </div>
                  <Table
                    label="Danh sách đơn đặt vé"
                    className="table-fixed [overflow-wrap:anywhere]"
                  >
                    <TableHeader>
                      <TableRow>
                        <TableHead className="lg:w-44">Mã đơn</TableHead>
                        <TableHead>Phim / Rạp</TableHead>
                        <TableHead className="hidden xl:table-cell xl:w-44">Suất chiếu</TableHead>
                        <TableHead className="text-right lg:w-36">Giá trị đơn</TableHead>
                        <TableHead className="hidden lg:table-cell lg:w-44">Trạng thái</TableHead>
                        <TableHead className="w-28 text-right">Thao tác</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((row) => {
                        const statusMeta = getBookingStatusMeta(row.status);
                        const refundMeta = getRefundStatusMeta(row.refundStatus);
                        const badges = (
                          <div className="flex flex-wrap gap-1">
                            <Badge className="border bg-transparent" style={statusMeta.style}>
                              {statusMeta.label}
                            </Badge>
                            {row.refundStatus && row.refundStatus !== 'NONE' && (
                              <Badge className="border bg-transparent" style={refundMeta.style}>
                                {refundMeta.label}
                              </Badge>
                            )}
                          </div>
                        );
                        return (
                          <TableRow key={row.id}>
                            <TableCell className="align-middle">
                              <span className="font-mono font-bold">{row.bookingCode}</span>
                              <div className="mt-1 lg:hidden">{badges}</div>
                            </TableCell>
                            <TableCell className="align-middle">
                              <BookingLocation
                                info={bookingInfo(row, cinemas, showtimes, movies)}
                              />
                              <div className="text-small xl:hidden">
                                {formatVietnamTime(row.startAt)}
                              </div>
                            </TableCell>
                            <TableCell className="hidden align-middle xl:table-cell">
                              {formatVietnamTime(row.startAt)}
                            </TableCell>
                            <TableCell className="text-right align-middle font-bold tabular-nums">
                              {formatVnd(row.totalVnd)}
                            </TableCell>
                            <TableCell className="hidden align-middle lg:table-cell">
                              {badges}
                            </TableCell>
                            <TableCell className="text-right align-middle">
                              <Button
                                variant="outline"
                                className="px-3"
                                aria-haspopup="dialog"
                                onClick={() => setSelectedBookingId(row.id)}
                              >
                                Chi tiết
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  {listQuery.data.meta.totalPages > 1 && (
                    <div className="border-t border-[var(--border)] pt-4">
                      <Pagination
                        page={page}
                        totalPages={Math.max(listQuery.data.meta.totalPages ?? 1, 1)}
                        onPageChange={(nextPage) => updateSearchParams({ page: nextPage })}
                        disabled={listQuery.isFetching}
                        label="Phân trang đơn đặt vé"
                      />
                    </div>
                  )}{' '}
                </div>
              )}
            </div>
          </div>
          {selectedBookingId && (
            <Drawer open title="Chi tiết đơn đặt vé" onClose={() => setSelectedBookingId(null)}>
              <BookingTicketPanel
                key={selectedBookingId + ':' + sessionId}
                bookingId={selectedBookingId}
                sessionId={sessionId}
                accessToken={accessToken}
                canAttemptAdminCancel={canAttemptAdminCancel}
                cinemas={cinemas}
                showtimes={showtimes}
                movies={movies}
              />
            </Drawer>
          )}
        </>
      )}
    </section>
  );
}
