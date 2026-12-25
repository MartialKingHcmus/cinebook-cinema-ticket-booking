import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ScanLine } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVietnamTime } from '../../lib/format.js';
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
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-2 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
            Vận hành rạp · Danh sách soát vé
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold leading-[1.35] text-[var(--foreground)]">
            Khách tham dự suất chiếu
          </h1>
          <p className="mt-1 font-mono text-xs text-[var(--muted-foreground)]">
            Suất chiếu: {showtimeId || rawShowtimeId}
          </p>
        </div>
        <Button asChild variant="primary">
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
        <div className="flex flex-col gap-4 border border-[var(--border)] bg-[var(--surface)] p-6">
          <p className="text-sm text-[var(--foreground)]">
            Vui lòng đăng nhập bằng tài khoản nhân viên rạp để xem danh sách khách tham dự.
          </p>
          <div>
            <Button asChild variant="primary">
              <Link to="/login">Đăng nhập</Link>
            </Button>
          </div>
        </div>
      ) : !showtimeId ? (
        <ErrorState message={parsedShowtimeId.error.issues[0]?.message || 'ID suất chiếu sai.'} />
      ) : (
        <>
          <form
            onSubmit={handleSearchSubmit}
            aria-label="Bộ lọc khách tham dự"
            className="grid gap-3 border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-3"
          >
            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)] sm:col-span-2">
              Tìm theo tên khách, mã đơn, mã vé hoặc ghế
              <div className="flex gap-2">
                <input
                  type="search"
                  value={searchDraft}
                  maxLength={100}
                  onChange={(event) => setSearchDraft(event.target.value)}
                  placeholder="Ví dụ: CBK9F4K2M8 hoặc C5"
                  className="w-full border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm font-normal normal-case tracking-normal text-[var(--foreground)]"
                />
                <Button type="submit" variant="outline">
                  Tìm
                </Button>
              </div>
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
              Trạng thái vé
              <select
                aria-label="Lọc theo trạng thái vé"
                value={status}
                onChange={(event) => updateFilters({ status: event.target.value, page: 1 })}
                className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm font-normal normal-case tracking-normal text-[var(--foreground)]"
              >
                {ATTENDEE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value || 'all'} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </form>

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
              <div className="overflow-x-auto border border-[var(--border)] bg-[var(--surface)]">
                <table className="w-full border-collapse text-left text-sm">
                  <thead className="border-b border-[var(--border)] text-xs font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
                    <tr>
                      <th className="px-4 py-3">Ghế</th>
                      <th className="px-4 py-3">Khách hàng</th>
                      <th className="px-4 py-3">Mã vé</th>
                      <th className="px-4 py-3">Mã đơn</th>
                      <th className="px-4 py-3">Trạng thái vé</th>
                      <th className="px-4 py-3">Giờ check-in</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {attendeesQuery.data.data.map((item) => {
                      const statusMeta = getTicketStatusMeta(item.ticketStatus);
                      return (
                        <tr key={item.ticketCode}>
                          <td className="px-4 py-3 font-bold text-[var(--foreground)]">
                            {item.seatCode}{' '}
                            <span className="text-xs font-normal text-[var(--muted-foreground)]">
                              ({item.seatType})
                            </span>
                          </td>
                          <td className="px-4 py-3 text-[var(--foreground)]">
                            {item.customerName}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-[var(--foreground)]">
                            {item.ticketCode}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-[var(--muted-foreground)]">
                            {item.bookingCode}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className="inline-block border px-2 py-0.5 text-xs font-bold"
                              style={statusMeta.style}
                            >
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-[var(--muted-foreground)]">
                            {item.checkedInAt ? formatVietnamTime(item.checkedInAt) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <nav
                aria-label="Phân trang danh sách khách"
                className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4 text-sm"
              >
                <p className="text-[var(--muted-foreground)]">
                  Trang <strong className="font-bold text-[var(--foreground)]">{page}</strong> /{' '}
                  <strong className="font-bold text-[var(--foreground)]">
                    {Math.max(attendeesQuery.data.meta.totalPages ?? 1, 1)}
                  </strong>{' '}
                  ({attendeesQuery.data.meta.totalItems ?? attendeesQuery.data.data.length} vé)
                </p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => updateFilters({ page: Math.max(page - 1, 1) })}
                  >
                    <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                    Trước
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={page >= (attendeesQuery.data.meta.totalPages ?? 1)}
                    onClick={() => updateFilters({ page: page + 1 })}
                  >
                    Sau
                    <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </nav>
            </div>
          )}
        </>
      )}
    </section>
  );
}
