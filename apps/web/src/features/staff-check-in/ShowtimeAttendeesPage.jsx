import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanLine } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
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
import { formatVietnamCompactTime } from '../../lib/format.js';
import {
  ATTENDEE_STATUS_OPTIONS,
  fetchShowtimeAttendees,
  getStaffCheckInErrorInfo,
  getTicketStatusMeta,
  resolveStaffSessionId,
  showtimeIdSchema,
  staffCheckInQueryKeys,
} from './staff-check-in.api.js';

const VALID_STATUS_SET = new Set(ATTENDEE_STATUS_OPTIONS.map((item) => item.value).filter(Boolean));

function parsePositiveInt(raw, fallback, max = 100) {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export function ShowtimeAttendeesPage() {
  const { showtimeId: rawShowtimeId = '' } = useParams();
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const sessionId = resolveStaffSessionId(accessToken, user);

  useEffect(() => {
    if (sessionId === 0) {
      queryClient.cancelQueries({ queryKey: staffCheckInQueryKeys.all });
      queryClient.removeQueries({ queryKey: staffCheckInQueryKeys.all });
      return;
    }
    const predicate = (query) =>
      query.queryKey[0] === staffCheckInQueryKeys.all[0] && query.queryKey[3] !== sessionId;
    queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
  }, [queryClient, sessionId]);

  const parsedShowtimeId = showtimeIdSchema.safeParse(rawShowtimeId);
  const showtimeId = parsedShowtimeId.success ? parsedShowtimeId.data : null;

  const page = parsePositiveInt(searchParams.get('page'), 1, 10000);
  const pageSize = parsePositiveInt(searchParams.get('pageSize'), 20, 100);
  const rawStatus = searchParams.get('status') || '';
  const status = VALID_STATUS_SET.has(rawStatus) ? rawStatus : '';
  const q = searchParams.get('q') || '';
  const [searchDraft, setSearchDraft] = useState(q);

  useEffect(() => {
    setSearchDraft(q);
  }, [q, showtimeId]);

  const queryParams = { page, pageSize, q: q || undefined, status: status || undefined };

  const attendeesQuery = useQuery({
    queryKey: staffCheckInQueryKeys.attendees(showtimeId ?? '', queryParams, sessionId),
    queryFn: ({ signal }) =>
      fetchShowtimeAttendees(showtimeId, queryParams, { accessToken, signal }),
    enabled: Boolean(accessToken) && Boolean(showtimeId) && sessionId > 0,
    staleTime: 10_000,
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

  function handleSearchSubmit(event) {
    event.preventDefault();
    updateFilters({ q: searchDraft.trim().slice(0, 100), page: 1 });
  }

  const errorInfo = attendeesQuery.isError ? getStaffCheckInErrorInfo(attendeesQuery.error) : null;

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-3 py-5 sm:gap-6 sm:px-4 sm:py-8">
      <header className="flex flex-col gap-3 border-b border-[var(--border)] pb-4 sm:flex-row sm:items-end sm:justify-between sm:pb-5">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
            Vận hành rạp · Danh sách soát vé
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold leading-[1.3] text-[var(--foreground)] sm:text-3xl">
            Khách tham dự suất chiếu
          </h1>
          <p className="mt-1 truncate font-mono text-xs text-[var(--muted-foreground)]">
            Suất chiếu: {showtimeId || rawShowtimeId}
          </p>
        </div>
        <Button asChild variant="primary" className="w-full shrink-0 sm:w-auto">
          <Link
            to={
              showtimeId
                ? `/staff/check-ins?showtimeId=${encodeURIComponent(showtimeId)}`
                : '/staff/check-ins'
            }
          >
            <ScanLine className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Mở màn hình check-in
          </Link>
        </Button>
      </header>

      {!accessToken ? (
        <Card className="flex flex-col gap-4 p-4 sm:p-6">
          <p className="text-sm text-[var(--foreground)]">
            Vui lòng đăng nhập bằng tài khoản nhân viên rạp để xem danh sách khách tham dự.
          </p>
          <div>
            <Button asChild variant="primary">
              <Link to="/login">Đăng nhập</Link>
            </Button>
          </div>
        </Card>
      ) : !showtimeId ? (
        <ErrorState message={parsedShowtimeId.error.issues[0]?.message || 'ID suất chiếu sai.'} />
      ) : (
        <>
          <Card className="p-4 sm:p-5">
            <form
              onSubmit={handleSearchSubmit}
              aria-label="Bộ lọc khách tham dự"
              className="grid gap-3 sm:grid-cols-3 sm:items-end"
            >
              <div className="flex items-end gap-2 sm:col-span-2">
                <div className="min-w-0 flex-1">
                  <Input
                    label="Tìm theo tên khách, mã đơn, mã vé hoặc ghế"
                    type="search"
                    value={searchDraft}
                    maxLength={100}
                    onChange={(event) => setSearchDraft(event.target.value)}
                    placeholder="VD: CBK9F4K2M8 hoặc C5"
                  />
                </div>
                <Button type="submit" variant="outline" className="shrink-0">
                  Tìm
                </Button>
              </div>

              <Select
                label="Trạng thái vé"
                aria-label="Lọc theo trạng thái vé"
                value={status}
                onChange={(event) => updateFilters({ status: event.target.value, page: 1 })}
                options={ATTENDEE_STATUS_OPTIONS}
              />
            </form>
          </Card>

          {attendeesQuery.isPending ? (
            <LoadingState label="Đang tải danh sách khách tham dự…" />
          ) : errorInfo ? (
            <ErrorState
              message={`${errorInfo.title}: ${errorInfo.message}`}
              onRetry={() => attendeesQuery.refetch()}
            />
          ) : attendeesQuery.data.data.length === 0 ? (
            <EmptyState
              title="Không có vé phù hợp"
              description="Thử xóa từ khóa tìm kiếm hoặc chọn lại trạng thái vé."
            />
          ) : (
            <div className="flex flex-col gap-4">
              <Card className="p-2 sm:p-4">
                <Table
                  compact
                  label="Danh sách khách tham dự suất chiếu"
                  className="tv4-attendees-table"
                >
                  <TableCaption className="px-2 pt-2 sm:px-0 sm:pt-0">
                    Hiển thị {attendeesQuery.data.data.length} /{' '}
                    {attendeesQuery.data.meta.totalItems ?? attendeesQuery.data.data.length} vé
                    thuộc suất chiếu.
                  </TableCaption>
                  <TableHeader role="rowgroup">
                    <TableRow role="row">
                      <TableHead role="columnheader">Ghế</TableHead>
                      <TableHead role="columnheader">Khách hàng</TableHead>
                      <TableHead role="columnheader">Mã vé</TableHead>
                      <TableHead role="columnheader">Mã đơn</TableHead>
                      <TableHead role="columnheader">Trạng thái vé</TableHead>
                      <TableHead role="columnheader">Giờ check-in</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody role="rowgroup">
                    {attendeesQuery.data.data.map((item) => {
                      const statusMeta = getTicketStatusMeta(item.ticketStatus);
                      return (
                        <TableRow role="row" key={item.ticketCode}>
                          <TableCell
                            role="cell"
                            className="tv4-attendees-seat font-bold text-[var(--foreground)] tabular-nums"
                          >
                            {item.seatCode}{' '}
                            <span className="text-xs font-normal text-[var(--muted-foreground)]">
                              ({item.seatType})
                            </span>
                          </TableCell>
                          <TableCell
                            role="cell"
                            className="tv4-attendees-name font-semibold text-[var(--foreground)] sm:font-normal"
                          >
                            {item.customerName}
                          </TableCell>
                          <TableCell
                            role="cell"
                            className="tv4-attendees-meta font-mono text-xs text-[var(--foreground)]"
                          >
                            <span className="cine-compact-only mr-1 font-sans text-[var(--muted-foreground)]">
                              Mã vé:
                            </span>
                            {item.ticketCode}
                          </TableCell>
                          <TableCell
                            role="cell"
                            className="tv4-attendees-meta font-mono text-xs text-[var(--muted-foreground)]"
                          >
                            <span className="cine-compact-only mr-1 font-sans">Mã đơn:</span>
                            {item.bookingCode}
                          </TableCell>
                          <TableCell role="cell" className="tv4-attendees-status">
                            <Badge className="border bg-transparent" style={statusMeta.style}>
                              {statusMeta.label}
                            </Badge>
                          </TableCell>
                          <TableCell
                            role="cell"
                            className="tv4-attendees-meta text-xs text-[var(--muted-foreground)] tabular-nums"
                          >
                            <span className="cine-compact-only mr-1">Giờ check-in:</span>
                            {item.checkedInAt ? formatVietnamCompactTime(item.checkedInAt) : '—'}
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
                  totalPages={Math.max(attendeesQuery.data.meta.totalPages ?? 1, 1)}
                  onPageChange={(nextPage) => updateFilters({ page: nextPage })}
                  disabled={attendeesQuery.isFetching}
                  label="Phân trang danh sách khách"
                />
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
