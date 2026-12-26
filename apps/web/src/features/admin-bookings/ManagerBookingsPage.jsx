import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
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
    <Card
      role="region"
      aria-label="Chi tiết đơn đặt vé"
      className="flex flex-col gap-4 p-5 lg:col-span-5"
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
            <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-4">
              <Select
                label="Lý do hủy đơn"
                aria-label="Lý do hủy đơn"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                options={ADMIN_CANCEL_REASON_OPTIONS}
              />
              <div>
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
              </div>
              <ConfirmDialog
                open={confirmingCancel}
                loading={cancelMutation.isPending}
                variant="destructive"
                title={`Xác nhận hủy đơn ${selectedDetail.bookingCode}`}
                description={`Đơn sẽ được gửi hủy vận hành và khởi tạo hoàn tiền toàn phần với lý do: ${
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
      ) : null}
    </Card>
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
          <Button
            type="button"
            variant="outline"
            onClick={refreshAuthoritativeState}
            className="shrink-0 whitespace-nowrap"
          >
            <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Làm mới trạng thái
          </Button>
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
          <Card>
            <form
              onSubmit={handleFilterSubmit}
              aria-label="Bộ lọc đơn đặt vé vận hành"
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
            >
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

              <Input
                label="ID rạp (cinemaId)"
                type="text"
                placeholder="UUID rạp"
                value={filterDraft.cinemaId}
                onChange={(event) =>
                  setFilterDraft((prev) => ({ ...prev, cinemaId: event.target.value }))
                }
                className="font-mono text-xs"
              />

              <Input
                label="ID suất chiếu (showtimeId)"
                type="text"
                placeholder="UUID suất chiếu"
                value={filterDraft.showtimeId}
                onChange={(event) =>
                  setFilterDraft((prev) => ({ ...prev, showtimeId: event.target.value }))
                }
                className="font-mono text-xs"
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
          </Card>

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
                  <Card className="p-4">
                    <Table label="Danh sách đơn đặt vé vận hành" className="min-w-[44rem]">
                      <TableCaption>
                        Hiển thị {listQuery.data.data.length} /{' '}
                        {listQuery.data.meta.totalItems ?? listQuery.data.data.length} đơn đặt vé
                        vận hành (đã ẩn PII & mã QR).
                      </TableCaption>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Mã đơn</TableHead>
                          <TableHead>Trạng thái</TableHead>
                          <TableHead>Hoàn tiền</TableHead>
                          <TableHead>Tổng tiền</TableHead>
                          <TableHead>Giờ chiếu</TableHead>
                          <TableHead className="text-right">Thao tác</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {listQuery.data.data.map((row) => {
                          const statusMeta = getBookingStatusMeta(row.status);
                          const refundMeta = getRefundStatusMeta(row.refundStatus);
                          const isSelected = selectedBookingId === row.id;

                          return (
                            <TableRow
                              key={row.id}
                              style={
                                isSelected
                                  ? { backgroundColor: 'var(--surface-elevated)' }
                                  : undefined
                              }
                            >
                              <TableCell className="font-mono text-xs font-bold text-[var(--foreground)]">
                                {row.bookingCode}
                              </TableCell>
                              <TableCell>
                                <Badge className="border bg-transparent" style={statusMeta.style}>
                                  {statusMeta.label}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                <Badge className="border bg-transparent" style={refundMeta.style}>
                                  {refundMeta.label}
                                </Badge>
                              </TableCell>
                              <TableCell className="font-bold text-[var(--foreground)]">
                                {formatVnd(row.totalVnd)}
                              </TableCell>
                              <TableCell className="text-xs text-[var(--muted-foreground)]">
                                {formatVietnamTime(row.startAt)}
                              </TableCell>
                              <TableCell className="text-right">
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => handleOpenDetail(row.id)}
                                >
                                  Chi tiết
                                </Button>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </Card>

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
