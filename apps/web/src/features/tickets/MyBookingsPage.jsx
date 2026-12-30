import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, Building2, CalendarClock, ExternalLink, Ticket } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Select } from '../../components/ui/fields.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import {
  BOOKING_SORT_OPTIONS,
  BOOKING_STATUS_OPTIONS,
  fetchCustomerBookings,
  getBookingStatusMeta,
  getRefundStatusLabel,
  getSafePaymentContinuation,
  getTicketErrorMessage,
  resolveTicketsSessionId,
  ticketsQueryKeys,
} from './tickets.api.js';

const VALID_STATUS_SET = new Set(BOOKING_STATUS_OPTIONS.map((item) => item.value).filter(Boolean));
const VALID_SORT_SET = new Set(BOOKING_SORT_OPTIONS.map((item) => item.value));

const QUICK_STATUS_PILLS = [
  { value: '', label: 'Tất cả đơn' },
  { value: 'CONFIRMED', label: 'Đã xác nhận' },
  { value: 'PENDING_PAYMENT', label: 'Chờ thanh toán' },
  { value: 'CANCELLED', label: 'Đã hủy' },
];

function getStatusAccent(status) {
  switch (status) {
    case 'CONFIRMED':
      return 'var(--primary)';
    case 'PENDING_PAYMENT':
      return 'var(--warning-foreground)';
    case 'CANCELLED':
    case 'PAYMENT_FAILED':
      return 'var(--destructive)';
    default:
      return 'var(--border-interactive)';
  }
}

function parsePositiveInt(raw, fallback, max = 100) {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export function MyBookingsPage() {
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const sessionId = resolveTicketsSessionId(accessToken, user);

  useEffect(() => {
    if (sessionId === 0) {
      queryClient.cancelQueries({ queryKey: ticketsQueryKeys.all });
      queryClient.removeQueries({ queryKey: ticketsQueryKeys.all });
      return;
    }
    const predicate = (query) =>
      query.queryKey[0] === ticketsQueryKeys.all[0] && query.queryKey[2] !== sessionId;
    queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
  }, [queryClient, sessionId]);

  const page = parsePositiveInt(searchParams.get('page'), 1, 10000);
  const pageSize = parsePositiveInt(searchParams.get('pageSize'), 10, 100);
  const rawStatus = searchParams.get('status') || '';
  const status = VALID_STATUS_SET.has(rawStatus) ? rawStatus : '';
  const rawSort = searchParams.get('sort') || 'createdAt';
  const sort = VALID_SORT_SET.has(rawSort) ? rawSort : 'createdAt';
  const order = searchParams.get('order') === 'asc' ? 'asc' : 'desc';

  const queryParams = { page, pageSize, status: status || undefined, sort, order };

  const bookingsQuery = useQuery({
    refetchInterval: (q) =>
      q.state.data?.data?.some((b) => ['MANUAL_REVIEW', 'PENDING'].includes(b.refundStatus))
        ? 15000
        : false,
    queryKey: ticketsQueryKeys.myBookings(queryParams, sessionId),
    queryFn: ({ signal }) => fetchCustomerBookings(queryParams, { accessToken, signal }),
    enabled: Boolean(accessToken) && sessionId > 0,
    staleTime: 15_000,
  });

  function updateFilters(next) {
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

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-3 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--primary)]">
            Tài khoản khách hàng
          </p>
          <h1
            className="mt-1 font-sans text-3xl font-bold leading-[1.3] text-[var(--foreground)]"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            Lịch sử đặt vé
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Theo dõi trạng thái thanh toán, hoàn tiền và mở chi tiết đơn để xem mã vé QR.
          </p>
        </div>
        <Button asChild variant="outline" className="shrink-0">
          <Link to="/bookings">Tra cứu bằng mã đơn</Link>
        </Button>
      </header>

      {!accessToken ? (
        <Card
          role="region"
          aria-label="Yêu cầu đăng nhập"
          className="flex flex-col gap-5 rounded-2xl border border-[var(--primary)]/35 p-6 shadow-xl sm:p-8"
        >
          <div>
            <h2
              className="font-sans text-xl font-bold text-[var(--foreground)]"
              style={{ fontFamily: 'var(--font-sans)' }}
            >
              Đăng nhập để xem lịch sử đơn đặt vé
            </h2>
            <p className="mt-1 text-sm text-[var(--muted-foreground)]">
              Nếu bạn đặt vé với tư cách khách không tài khoản, vui lòng tra cứu bằng mã đơn CBK
              hoặc mở trực tiếp trang mã vé để xác minh email.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button asChild variant="primary">
              <Link to="/login">Đăng nhập</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/bookings">Tra cứu đơn khách</Link>
            </Button>
          </div>
        </Card>
      ) : (
        <>
          <div className="space-y-4">
            {/* Quick Status Filter Pills */}
            <div
              role="group"
              aria-label="Lọc nhanh theo trạng thái đơn"
              className="flex flex-wrap gap-2"
            >
              {QUICK_STATUS_PILLS.map((pill) => {
                const active = status === pill.value;
                return (
                  <button
                    key={pill.value || 'ALL'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateFilters({ status: pill.value, page: 1 })}
                    className={
                      active
                        ? 'rounded-full border border-[var(--primary)] bg-[var(--primary)] px-3.5 py-1.5 text-xs font-bold text-[var(--primary-foreground)] transition'
                        : 'rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--foreground)] transition hover:border-[var(--primary)]/60 hover:bg-[var(--surface-hover)]'
                    }
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>

            <Card className="rounded-2xl border border-[var(--border)] p-4 sm:p-5">
              <form aria-label="Bộ lọc lịch sử đặt vé" className="grid gap-3 sm:grid-cols-3">
                <Select
                  label="Trạng thái"
                  aria-label="Lọc theo trạng thái"
                  value={status}
                  onChange={(event) => updateFilters({ status: event.target.value, page: 1 })}
                  options={BOOKING_STATUS_OPTIONS}
                />

                <Select
                  label="Sắp xếp theo"
                  aria-label="Sắp xếp theo"
                  value={sort}
                  onChange={(event) => updateFilters({ sort: event.target.value, page: 1 })}
                  options={BOOKING_SORT_OPTIONS}
                />

                <Select
                  label="Thứ tự"
                  aria-label="Thứ tự sắp xếp"
                  value={order}
                  onChange={(event) => updateFilters({ order: event.target.value, page: 1 })}
                  options={[
                    { value: 'desc', label: 'Mới nhất trước' },
                    { value: 'asc', label: 'Cũ nhất trước' },
                  ]}
                />
              </form>
            </Card>
          </div>

          {bookingsQuery.isPending ? (
            <LoadingState label="Đang tải lịch sử đặt vé…" />
          ) : bookingsQuery.isError ? (
            <ErrorState
              message={getTicketErrorMessage(bookingsQuery.error)}
              onRetry={() => bookingsQuery.refetch()}
            />
          ) : bookingsQuery.data.data.length === 0 ? (
            <EmptyState
              title="Chưa có đơn đặt vé phù hợp"
              description="Hãy thử đổi bộ lọc trạng thái hoặc chọn một suất chiếu mới để đặt vé."
            />
          ) : (
            <div className="flex flex-col gap-4">
              <ul className="flex flex-col gap-3.5">
                {bookingsQuery.data.data.map((booking) => {
                  const statusMeta = getBookingStatusMeta(booking.status);
                  const refundLabel = getRefundStatusLabel(
                    booking.refundStatus,
                    booking.refundMethod,
                  );
                  const safePaymentUrl =
                    booking.status === 'PENDING_PAYMENT'
                      ? getSafePaymentContinuation(booking.paymentUrl)
                      : null;
                  const accentColor = getStatusAccent(booking.status);

                  return (
                    <li key={booking.bookingId}>
                      <Card className="relative overflow-hidden rounded-2xl border border-[var(--border)] p-0 transition hover:border-[var(--primary)]/50">
                        <span
                          aria-hidden="true"
                          className="absolute bottom-0 left-0 top-0 w-1.5"
                          style={{ backgroundColor: accentColor }}
                        />

                        <div className="flex flex-col gap-4 p-5 pl-6 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--surface-elevated)] px-2 py-0.5 font-mono text-xs font-extrabold tracking-wider text-[var(--foreground)]">
                                <Ticket
                                  className="h-3.5 w-3.5 text-[var(--primary)]"
                                  aria-hidden="true"
                                />
                                {booking.bookingCode}
                              </span>
                              <Badge className="border font-bold" style={statusMeta.style}>
                                {statusMeta.label}
                              </Badge>
                              {refundLabel && <Badge>{refundLabel}</Badge>}
                            </div>

                            <h2
                              className="font-sans text-xl font-bold leading-[1.3] text-[var(--foreground)]"
                              style={{ fontFamily: 'var(--font-sans)' }}
                            >
                              {booking.movieTitle}
                            </h2>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted-foreground)] sm:text-sm">
                              <span className="inline-flex items-center gap-1.5">
                                <Building2
                                  className="h-3.5 w-3.5 text-[var(--primary)]"
                                  aria-hidden="true"
                                />
                                {booking.cinemaName} · {booking.roomName}
                              </span>
                              <span className="inline-flex items-center gap-1.5 tabular-nums">
                                <CalendarClock
                                  className="h-3.5 w-3.5 text-[var(--primary)]"
                                  aria-hidden="true"
                                />
                                {formatVietnamTime(booking.showtimeStartAt)}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[var(--muted-foreground)]">
                              <span className="inline-flex items-center gap-1.5">
                                <Armchair
                                  className="h-3.5 w-3.5 text-[var(--primary)]"
                                  aria-hidden="true"
                                />
                                <span>Ghế:</span>
                                <span className="sr-only">{booking.seatCodes.join(', ')}</span>
                                <span className="flex flex-wrap gap-1" aria-hidden="true">
                                  {booking.seatCodes.map((code) => (
                                    <span
                                      key={code}
                                      className="inline-flex min-w-8 items-center justify-center rounded border border-[var(--primary)]/45 bg-[var(--primary)]/10 px-1.5 py-0.5 font-mono text-[11px] font-extrabold text-[var(--foreground)]"
                                    >
                                      {code}
                                    </span>
                                  ))}
                                </span>
                              </span>
                              <span className="tabular-nums">
                                Đặt lúc: {formatVietnamTime(booking.createdAt)}
                              </span>
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-start gap-3 border-t border-dashed border-[var(--border)] pt-3 sm:items-end sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
                            <p className="text-xl font-extrabold tabular-nums text-[var(--primary)]">
                              {formatVnd(booking.totalVnd)}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {safePaymentUrl && (
                                <Button asChild variant="primary">
                                  <Link
                                    to={
                                      safePaymentUrl +
                                      '&bookingCode=' +
                                      encodeURIComponent(booking.bookingCode)
                                    }
                                    rel="noopener noreferrer"
                                    referrerPolicy="no-referrer"
                                  >
                                    Thanh toán tiếp
                                    <ExternalLink
                                      className="ml-1.5 h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                  </Link>
                                </Button>
                              )}
                              <Button asChild variant="outline">
                                <Link to={`/bookings/${booking.bookingCode}`}>
                                  Chi tiết đơn & vé
                                </Link>
                              </Button>
                            </div>
                          </div>
                        </div>
                      </Card>
                    </li>
                  );
                })}
              </ul>

              <div className="space-y-2 border-t border-[var(--border)] pt-4">
                <p className="text-sm text-[var(--muted-foreground)]">
                  Tổng:{' '}
                  <strong className="font-bold tabular-nums text-[var(--foreground)]">
                    {bookingsQuery.data.meta.totalItems ?? bookingsQuery.data.data.length}
                  </strong>{' '}
                  đơn
                </p>
                <Pagination
                  page={page}
                  totalPages={Math.max(bookingsQuery.data.meta.totalPages ?? 1, 1)}
                  onPageChange={(nextPage) => updateFilters({ page: nextPage })}
                  disabled={bookingsQuery.isFetching}
                  label="Phân trang lịch sử đặt vé"
                />
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
