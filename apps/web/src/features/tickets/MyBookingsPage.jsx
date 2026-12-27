import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Ticket } from 'lucide-react';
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
      <header className="flex flex-col gap-2 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
            Tài khoản khách hàng
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold leading-[1.35] text-[var(--foreground)]">
            Lịch sử đặt vé
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Theo dõi trạng thái thanh toán, hoàn tiền và mở chi tiết đơn để xem mã vé QR.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link to="/bookings">Tra cứu bằng mã đơn</Link>
        </Button>
      </header>

      {!accessToken ? (
        <Card role="region" aria-label="Yêu cầu đăng nhập" className="flex flex-col gap-4 p-6">
          <div className="flex items-start gap-3">
            <Ticket className="mt-0.5 h-5 w-5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[var(--foreground)]">
                Đăng nhập để xem lịch sử đơn đặt vé
              </h2>
              <p className="mt-1 text-sm text-[var(--muted-foreground)]">
                Nếu bạn đặt vé với tư cách khách không tài khoản, vui lòng tra cứu bằng mã đơn CBK
                hoặc mở trực tiếp trang mã vé để xác minh email.
              </p>
            </div>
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
          <Card>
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
              <ul className="flex flex-col gap-3">
                {bookingsQuery.data.data.map((booking) => {
                  const statusMeta = getBookingStatusMeta(booking.status);
                  const refundLabel = getRefundStatusLabel(booking.refundStatus);
                  const safePaymentUrl =
                    booking.status === 'PENDING_PAYMENT'
                      ? getSafePaymentContinuation(booking.paymentUrl)
                      : null;

                  return (
                    <li key={booking.bookingId}>
                      <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 flex-1 flex-col gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-[var(--foreground)]">
                              {booking.bookingCode}
                            </span>
                            <Badge className="border bg-transparent" style={statusMeta.style}>
                              {statusMeta.label}
                            </Badge>
                            {refundLabel && <Badge>{refundLabel}</Badge>}
                          </div>

                          <h2 className="font-display text-xl font-bold leading-[1.35] text-[var(--foreground)]">
                            {booking.movieTitle}
                          </h2>

                          <p className="text-sm text-[var(--muted-foreground)]">
                            {booking.cinemaName} · {booking.roomName} ·{' '}
                            {formatVietnamTime(booking.showtimeStartAt)}
                          </p>

                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--muted-foreground)]">
                            <span>
                              Ghế:{' '}
                              <strong className="font-bold text-[var(--foreground)]">
                                {booking.seatCodes.join(', ')}
                              </strong>
                            </span>
                            <span>Đặt lúc: {formatVietnamTime(booking.createdAt)}</span>
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col items-start gap-3 sm:items-end">
                          <p className="text-lg font-bold text-[var(--foreground)]">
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
                                  <ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
                                </Link>
                              </Button>
                            )}
                            <Button asChild variant="outline">
                              <Link to={`/bookings/${booking.bookingCode}`}>Chi tiết đơn & vé</Link>
                            </Button>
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
                  <strong className="font-bold text-[var(--foreground)]">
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
