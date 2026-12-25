import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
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

function parsePositiveInt(raw, fallback, max = 100) {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function BookingDetailDrawer({
  bookingId,
  sessionId,
  accessToken,
  canAttemptAdminCancel,
  onClose,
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

  return (
    <aside
      aria-label="Chi tiết đơn đặt vé"
      className="flex flex-col gap-4 border border-[var(--border)] bg-[var(--surface)] p-5 lg:col-span-5"
    >
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
            Chi tiết vận hành
          </p>
          <h2 className="mt-1 font-mono text-lg font-bold text-[var(--foreground)]">
            {selectedDetail?.bookingCode || bookingId}
          </h2>
        </div>
        <Button type="button" variant="ghost" aria-label="Đóng chi tiết" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      {detailQuery.isPending ? (
        <LoadingState label="Đang tải chi tiết đơn…" />
      ) : detailQuery.isError ? (
        <ErrorState
          message={getAdminBookingsErrorMessage(detailQuery.error)}
          onRetry={() => detailQuery.refetch()}
        />
      ) : selectedDetail ? (
        <div className="flex flex-col gap-4 text-sm">
          <dl className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                Trạng thái đơn
              </dt>
              <dd className="mt-1 font-bold text-[var(--foreground)]">
                {getBookingStatusMeta(selectedDetail.status).label}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                Trạng thái hoàn tiền
              </dt>
              <dd className="mt-1 font-bold text-[var(--foreground)]">
                {getRefundStatusMeta(selectedDetail.refundStatus).label}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                Tổng tiền
              </dt>
              <dd className="mt-1 font-bold text-[var(--foreground)]">
                {formatVnd(selectedDetail.totalVnd)}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-[var(--muted-foreground)]">
                Giờ chiếu
              </dt>
              <dd className="mt-1 text-[var(--foreground)]">
                {formatVietnamTime(selectedDetail.startAt)}
              </dd>
            </div>
          </dl>

          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              Ghế đã đặt
            </p>
            <p className="mt-1 font-mono font-bold text-[var(--foreground)]">
              {selectedDetail.seatCodes.join(', ')}
            </p>
          </div>

          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              Combo đi kèm
            </p>
            {selectedDetail.combos.length === 0 ? (
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">Không có combo.</p>
            ) : (
              <ul className="mt-1 divide-y divide-[var(--border)] border border-[var(--border)]">
                {selectedDetail.combos.map((combo, index) => (
                  <li
                    key={`${combo.name}-${index}`}
                    className="flex items-center justify-between px-3 py-2 text-xs"
                  >
                    <span>
                      {combo.name} × {combo.quantity}
                    </span>
                    <span className="font-bold">
                      {formatVnd(combo.unitPriceVnd * combo.quantity)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {cancelFeedback?.kind === 'success' && (
            <div
              role="status"
              className="flex flex-col gap-1 border p-3 text-xs"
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
              className="flex flex-col gap-1 border p-3 text-xs"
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
              <p>{cancelFeedback.data.message}</p>
            </div>
          )}

          {cancelFeedback?.kind === 'error' && (
            <ErrorState message={getAdminBookingsErrorMessage(cancelFeedback.error)} />
          )}

          {canAttemptAdminCancel && selectedDetail.status === 'CONFIRMED' && (
            <div className="border-t border-[var(--border)] pt-4">
              {!confirmingCancel ? (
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
              ) : (
                <div className="flex flex-col gap-3 border border-[var(--destructive)] bg-[var(--background)] p-4">
                  <p className="text-xs font-bold text-[var(--destructive)]">
                    Xác nhận hủy đơn và khởi tạo hoàn tiền toàn phần
                  </p>
                  <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
                    Lý do hủy
                    <select
                      aria-label="Lý do hủy đơn"
                      value={cancelReason}
                      onChange={(event) => setCancelReason(event.target.value)}
                      className="border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-normal normal-case tracking-normal text-[var(--foreground)]"
                    >
                      {ADMIN_CANCEL_REASON_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={cancelMutation.isPending}
                      onClick={handleConfirmCancel}
                    >
                      {cancelMutation.isPending ? 'Đang xử lý…' : 'Xác nhận hủy đơn'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={cancelMutation.isPending}
                      onClick={() => setConfirmingCancel(false)}
                    >
                      Quay lại
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}
    </aside>
  );
}

export function ManagerBookingsPage() {
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedBookingId, setSelectedBookingId] = useState(null);
  const sessionId = resolveAdminBookingsSessionId(accessToken, user);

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

  function handleOpenDetail(bookingId) {
    setSelectedBookingId(bookingId);
  }

  return (
    <section className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-2 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
            Vận hành · Quản trị đơn đặt vé
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold leading-[1.35] text-[var(--foreground)]">
            Quản lý đơn đặt vé
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Dữ liệu đã ẩn PII và mã QR theo chính sách bảo mật vận hành. Quản lý rạp xem theo cụm
            được phân công; chỉ Quản trị viên mới được phép hủy đơn vận hành.
          </p>
        </div>
        {accessToken && (
          <Button type="button" variant="outline" onClick={refreshAuthoritativeState}>
            <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Làm mới trạng thái
          </Button>
        )}
      </header>

      {!accessToken ? (
        <div className="flex flex-col gap-4 border border-[var(--border)] bg-[var(--surface)] p-6">
          <p className="text-sm text-[var(--foreground)]">
            Vui lòng đăng nhập bằng tài khoản Quản lý cụm rạp hoặc Quản trị viên để xem danh sách
            đơn đặt vé vận hành.
          </p>
          <div>
            <Button asChild variant="primary">
              <Link to="/login">Đăng nhập</Link>
            </Button>
          </div>
        </div>
      ) : (
        <>
          <form
            onSubmit={handleFilterSubmit}
            aria-label="Bộ lọc đơn đặt vé vận hành"
            className="grid gap-3 border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-2 lg:grid-cols-3"
          >
            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              Mã đơn
              <input
                type="text"
                maxLength={16}
                placeholder="CBK9F4K2M8"
                value={filterDraft.bookingCode}
                onChange={(event) =>
                  setFilterDraft((prev) => ({ ...prev, bookingCode: event.target.value }))
                }
                className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 font-mono text-sm font-normal uppercase tracking-normal text-[var(--foreground)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              Trạng thái
              <select
                aria-label="Lọc theo trạng thái đơn"
                value={status}
                onChange={(event) => updateSearchParams({ status: event.target.value, page: 1 })}
                className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm font-normal normal-case tracking-normal text-[var(--foreground)]"
              >
                {OPS_BOOKING_STATUS_OPTIONS.map((option) => (
                  <option key={option.value || 'all'} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              ID rạp (cinemaId)
              <input
                type="text"
                placeholder="UUID rạp"
                value={filterDraft.cinemaId}
                onChange={(event) =>
                  setFilterDraft((prev) => ({ ...prev, cinemaId: event.target.value }))
                }
                className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 font-mono text-xs font-normal tracking-normal text-[var(--foreground)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              ID suất chiếu (showtimeId)
              <input
                type="text"
                placeholder="UUID suất chiếu"
                value={filterDraft.showtimeId}
                onChange={(event) =>
                  setFilterDraft((prev) => ({ ...prev, showtimeId: event.target.value }))
                }
                className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 font-mono text-xs font-normal tracking-normal text-[var(--foreground)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              Từ thời điểm tạo (UTC ISO)
              <input
                type="text"
                placeholder="2026-12-01T00:00:00Z"
                value={filterDraft.createdFrom}
                onChange={(event) =>
                  setFilterDraft((prev) => ({ ...prev, createdFrom: event.target.value }))
                }
                className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 font-mono text-xs font-normal tracking-normal text-[var(--foreground)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              Đến thời điểm tạo (UTC ISO)
              <input
                type="text"
                placeholder="2026-12-31T23:59:59Z"
                value={filterDraft.createdTo}
                onChange={(event) =>
                  setFilterDraft((prev) => ({ ...prev, createdTo: event.target.value }))
                }
                className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 font-mono text-xs font-normal tracking-normal text-[var(--foreground)]"
              />
            </label>

            <div className="flex flex-wrap items-center gap-3 sm:col-span-2 lg:col-span-3">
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
              {filterValidationError && (
                <span role="alert" className="text-xs text-[var(--destructive)]">
                  {filterValidationError}
                </span>
              )}
            </div>
          </form>

          <div className="grid gap-6 lg:grid-cols-12">
            <div className={selectedBookingId ? 'lg:col-span-7' : 'lg:col-span-12'}>
              {listQuery.isPending ? (
                <LoadingState label="Đang tải danh sách đơn đặt vé…" />
              ) : listQuery.isError ? (
                <ErrorState
                  message={getAdminBookingsErrorMessage(listQuery.error)}
                  onRetry={() => listQuery.refetch()}
                />
              ) : listQuery.data.data.length === 0 ? (
                <EmptyState
                  title="Không tìm thấy đơn đặt vé phù hợp"
                  description="Kiểm tra lại phạm vi rạp hoặc nới lỏng bộ lọc thời gian."
                />
              ) : (
                <div className="flex flex-col gap-4">
                  <div className="overflow-x-auto border border-[var(--border)] bg-[var(--surface)]">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead className="border-b border-[var(--border)] text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
                        <tr>
                          <th className="px-4 py-3">Mã đơn</th>
                          <th className="px-4 py-3">Trạng thái</th>
                          <th className="px-4 py-3">Hoàn tiền</th>
                          <th className="px-4 py-3">Tổng tiền</th>
                          <th className="px-4 py-3">Giờ chiếu</th>
                          <th className="px-4 py-3 text-right">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {listQuery.data.data.map((row) => {
                          const statusMeta = getBookingStatusMeta(row.status);
                          const refundMeta = getRefundStatusMeta(row.refundStatus);
                          const isSelected = selectedBookingId === row.id;

                          return (
                            <tr
                              key={row.id}
                              style={
                                isSelected
                                  ? { backgroundColor: 'var(--surface-elevated)' }
                                  : undefined
                              }
                            >
                              <td className="px-4 py-3 font-mono text-xs font-bold text-[var(--foreground)]">
                                {row.bookingCode}
                              </td>
                              <td className="px-4 py-3">
                                <span
                                  className="inline-block border px-2 py-0.5 text-xs font-bold"
                                  style={statusMeta.style}
                                >
                                  {statusMeta.label}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                <span
                                  className="inline-block border px-2 py-0.5 text-xs"
                                  style={refundMeta.style}
                                >
                                  {refundMeta.label}
                                </span>
                              </td>
                              <td className="px-4 py-3 font-bold text-[var(--foreground)]">
                                {formatVnd(row.totalVnd)}
                              </td>
                              <td className="px-4 py-3 text-xs text-[var(--muted-foreground)]">
                                {formatVietnamTime(row.startAt)}
                              </td>
                              <td className="px-4 py-3 text-right">
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => handleOpenDetail(row.id)}
                                >
                                  Chi tiết
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <nav
                    aria-label="Phân trang đơn đặt vé"
                    className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4 text-sm"
                  >
                    <p className="text-[var(--muted-foreground)]">
                      Trang <strong className="font-bold text-[var(--foreground)]">{page}</strong> /{' '}
                      <strong className="font-bold text-[var(--foreground)]">
                        {Math.max(listQuery.data.meta.totalPages ?? 1, 1)}
                      </strong>{' '}
                      ({listQuery.data.meta.totalItems ?? listQuery.data.data.length} đơn)
                    </p>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={page <= 1}
                        onClick={() => updateSearchParams({ page: Math.max(page - 1, 1) })}
                      >
                        <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                        Trước
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={page >= (listQuery.data.meta.totalPages ?? 1)}
                        onClick={() => updateSearchParams({ page: page + 1 })}
                      >
                        Sau
                        <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </nav>
                </div>
              )}
            </div>

            {selectedBookingId && (
              <BookingDetailDrawer
                key={`${selectedBookingId}:${sessionId}`}
                bookingId={selectedBookingId}
                sessionId={sessionId}
                accessToken={accessToken}
                canAttemptAdminCancel={canAttemptAdminCancel}
                onClose={() => setSelectedBookingId(null)}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
