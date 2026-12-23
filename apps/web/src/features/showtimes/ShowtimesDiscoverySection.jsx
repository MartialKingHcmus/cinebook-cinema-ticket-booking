import { useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Calendar, MapPin } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import {
  DEFAULT_SHOWTIME_PAGE_SIZE,
  SHOWTIME_FORMATS,
  fetchCinemaShowtimes,
  fetchMovieShowtimes,
  fetchPublicCinemasForFilter,
  fetchPublicShowtimes,
  getVietnamDateKey,
  getVietnamDateOptions,
  showtimeQueryKeys,
  validateTimeWindow,
} from './showtimes.api.js';
import { ShowtimeChip } from './ShowtimeChip.jsx';

function parseShowtimeFilters(searchParams) {
  const date = (searchParams.get('date') || '').trim();
  const rawFormat = searchParams.get('format') || '';
  const format = SHOWTIME_FORMATS.includes(rawFormat) ? rawFormat : '';
  const cinemaId = (searchParams.get('cinemaId') || '').trim();
  const timeFrom = (searchParams.get('timeFrom') || '').trim();
  const timeTo = (searchParams.get('timeTo') || '').trim();
  const rawPage = Number(searchParams.get('page') || '1');
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  return { cinemaId, date, format, timeFrom, timeTo, page };
}

export function ShowtimesDiscoverySection({
  movieId,
  cinemaId: fixedCinemaId,
  syncUrl = false,
  onSelectShowtime,
  pageSize = DEFAULT_SHOWTIME_PAGE_SIZE,
  heading = 'Lịch chiếu',
} = {}) {
  const cinemaSelectId = useId();
  const dateInputId = useId();
  const formatSelectId = useId();
  const timeFromId = useId();
  const timeToId = useId();
  const timeErrorId = useId();

  const [searchParams, setSearchParams] = useSearchParams();
  const [localFilters, setLocalFilters] = useState({
    cinemaId: fixedCinemaId || '',
    date: '',
    format: '',
    timeFrom: '',
    timeTo: '',
    page: 1,
  });

  const filters = syncUrl ? parseShowtimeFilters(searchParams) : localFilters;
  const effectiveCinemaId = fixedCinemaId || filters.cinemaId;
  const timeWindowError = validateTimeWindow(filters);
  const dateOptions = useMemo(() => getVietnamDateOptions(7), []);

  function updateFilters(patch) {
    const next = { ...filters, ...patch };
    if (patch.page === undefined) next.page = 1;
    if (syncUrl) {
      const params = new URLSearchParams();
      if (!fixedCinemaId && next.cinemaId) params.set('cinemaId', next.cinemaId);
      if (next.date) params.set('date', next.date);
      if (next.format) params.set('format', next.format);
      if (next.timeFrom) params.set('timeFrom', next.timeFrom);
      if (next.timeTo) params.set('timeTo', next.timeTo);
      if (next.page > 1) params.set('page', String(next.page));
      setSearchParams(params);
    } else {
      setLocalFilters(next);
    }
  }

  const cinemasQuery = useQuery({
    queryKey: showtimeQueryKeys.publicCinemas(),
    queryFn: fetchPublicCinemasForFilter,
    staleTime: 5 * 60_000,
  });

  const queryParams = {
    cinemaId: movieId && effectiveCinemaId ? effectiveCinemaId : undefined,
    date: filters.date || undefined,
    format: filters.format || undefined,
    timeFrom: filters.date && filters.timeFrom ? filters.timeFrom : undefined,
    timeTo: filters.date && filters.timeTo ? filters.timeTo : undefined,
    page: filters.page,
    pageSize,
  };

  const showtimesQuery = useQuery({
    queryKey: movieId
      ? showtimeQueryKeys.byMovie(movieId, queryParams)
      : fixedCinemaId
        ? showtimeQueryKeys.byCinema(fixedCinemaId, queryParams)
        : showtimeQueryKeys.list({ ...queryParams, cinemaId: effectiveCinemaId || undefined }),
    queryFn: () => {
      if (movieId) return fetchMovieShowtimes(movieId, queryParams);
      if (fixedCinemaId) return fetchCinemaShowtimes(fixedCinemaId, queryParams);
      return fetchPublicShowtimes({ ...queryParams, cinemaId: effectiveCinemaId || undefined });
    },
    enabled: !timeWindowError,
    staleTime: 15_000,
  });

  const cinemas = useMemo(() => cinemasQuery.data?.data ?? [], [cinemasQuery.data]);
  const cinemaNameById = useMemo(() => {
    const map = new Map();
    for (const cinema of cinemas) {
      map.set(cinema.id, cinema.name);
    }
    return map;
  }, [cinemas]);

  // Server-side filtering applies before count/pagination for all three endpoints (OP-05, OP-06, OP-07).
  const showtimes = useMemo(() => showtimesQuery.data?.data ?? [], [showtimesQuery.data]);

  // Group by both cinemaId AND Vietnam calendar date (Asia/Ho_Chi_Minh) so multi-day results never mix dates.
  const groupedByCinema = useMemo(() => {
    const groups = new Map();
    for (const item of showtimes) {
      const vnDateKey = getVietnamDateKey(item.startAt);
      const key = `${item.cinemaId}::${vnDateKey}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          cinemaId: item.cinemaId,
          cinemaName: cinemaNameById.get(item.cinemaId) || `Rạp ${item.cinemaId.slice(0, 8)}`,
          vnDateKey,
          items: [],
        });
      }
      groups.get(key).items.push(item);
    }
    return [...groups.values()].sort((a, b) => {
      const dateCmp = a.vnDateKey.localeCompare(b.vnDateKey);
      if (dateCmp !== 0) return dateCmp;
      return a.cinemaName.localeCompare(b.cinemaName, 'vi');
    });
  }, [showtimes, cinemaNameById]);

  const meta = showtimesQuery.data?.meta ?? {
    page: filters.page,
    pageSize,
    totalItems: 0,
    totalPages: 0,
  };
  const hasFilters = Boolean(
    (!fixedCinemaId && filters.cinemaId) ||
    filters.date ||
    filters.format ||
    filters.timeFrom ||
    filters.timeTo,
  );

  return (
    <section aria-label={heading} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold text-foreground">{heading}</h2>
        <p className="text-xs text-muted">Múi giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7)</p>
      </div>

      <div className="space-y-4 rounded-lg border border-border bg-surface p-4">
        <div role="group" aria-label="Chọn nhanh ngày chiếu" className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={!filters.date ? 'default' : 'outline'}
            aria-pressed={!filters.date}
            onClick={() => updateFilters({ date: '', timeFrom: '', timeTo: '' })}
            className="min-h-11"
          >
            Tất cả ngày
          </Button>
          {dateOptions.map((option) => {
            const active = filters.date === option.value;
            return (
              <Button
                key={option.value}
                type="button"
                variant={active ? 'default' : 'outline'}
                aria-pressed={active}
                onClick={() => updateFilters({ date: option.value })}
                className="min-h-11"
              >
                {option.label}
              </Button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {!fixedCinemaId && (
            <div>
              <label htmlFor={cinemaSelectId} className="mb-1 block text-sm font-medium">
                Rạp chiếu
              </label>
              <select
                id={cinemaSelectId}
                value={filters.cinemaId}
                onChange={(event) => updateFilters({ cinemaId: event.target.value })}
                className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
              >
                <option value="">Tất cả rạp</option>
                {cinemas.map((cinema) => (
                  <option key={cinema.id} value={cinema.id}>
                    {cinema.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor={dateInputId} className="mb-1 block text-sm font-medium">
              Ngày chiếu
            </label>
            <input
              id={dateInputId}
              type="date"
              value={filters.date}
              onChange={(event) => updateFilters({ date: event.target.value })}
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
            />
          </div>

          <div>
            <label htmlFor={formatSelectId} className="mb-1 block text-sm font-medium">
              Định dạng
            </label>
            <select
              id={formatSelectId}
              value={filters.format}
              onChange={(event) => updateFilters({ format: event.target.value })}
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
            >
              <option value="">Tất cả định dạng</option>
              {SHOWTIME_FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={timeFromId} className="mb-1 block text-sm font-medium">
              Từ giờ
            </label>
            <input
              id={timeFromId}
              type="time"
              value={filters.timeFrom}
              aria-invalid={Boolean(timeWindowError)}
              aria-describedby={timeWindowError ? timeErrorId : undefined}
              onChange={(event) => updateFilters({ timeFrom: event.target.value })}
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
            />
          </div>

          <div>
            <label htmlFor={timeToId} className="mb-1 block text-sm font-medium">
              Đến giờ
            </label>
            <input
              id={timeToId}
              type="time"
              value={filters.timeTo}
              aria-invalid={Boolean(timeWindowError)}
              aria-describedby={timeWindowError ? timeErrorId : undefined}
              onChange={(event) => updateFilters({ timeTo: event.target.value })}
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
            />
          </div>
        </div>

        {timeWindowError && (
          <p id={timeErrorId} role="alert" className="text-sm font-medium text-destructive">
            {timeWindowError}
          </p>
        )}

        {hasFilters && (
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                updateFilters({
                  cinemaId: fixedCinemaId || '',
                  date: '',
                  format: '',
                  timeFrom: '',
                  timeTo: '',
                  page: 1,
                })
              }
              className="min-h-11"
            >
              Đặt lại bộ lọc lịch chiếu
            </Button>
          </div>
        )}
      </div>

      {!timeWindowError && showtimesQuery.isPending && (
        <LoadingState label="Đang tải danh sách suất chiếu…" />
      )}

      {!timeWindowError && showtimesQuery.isError && (
        <ErrorState
          message={showtimesQuery.error?.message || 'Không thể tải danh sách suất chiếu.'}
          onRetry={() => showtimesQuery.refetch()}
        />
      )}

      {!timeWindowError &&
        !showtimesQuery.isPending &&
        !showtimesQuery.isError &&
        groupedByCinema.length === 0 && (
          <EmptyState
            title="Chưa có suất chiếu phù hợp"
            description="Hãy chọn ngày chiếu, rạp chiếu, định dạng hoặc khung giờ khác."
          />
        )}

      {!timeWindowError &&
        !showtimesQuery.isPending &&
        !showtimesQuery.isError &&
        groupedByCinema.length > 0 && (
          <div className="space-y-4">
            {groupedByCinema.map((group) => (
              <article
                key={group.key}
                className="space-y-3 rounded-lg border border-border bg-surface p-4"
              >
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                  <h3 className="inline-flex items-center gap-2 text-base font-semibold text-foreground">
                    <MapPin aria-hidden="true" className="h-4 w-4 text-primary" />
                    {group.cinemaName}
                  </h3>
                  <span className="inline-flex items-center gap-1 text-xs text-muted">
                    <Calendar aria-hidden="true" className="h-3.5 w-3.5" />
                    {formatVietnamTime(group.items[0].startAt, {
                      dateStyle: 'medium',
                      timeStyle: undefined,
                    })}
                  </span>
                </header>

                <div className="flex flex-wrap gap-3">
                  {group.items.map((showtime) => (
                    <ShowtimeChip
                      key={showtime.id}
                      showtime={showtime}
                      onSelectShowtime={onSelectShowtime}
                    />
                  ))}
                </div>
              </article>
            ))}

            {meta.totalPages > 1 && (
              <nav
                aria-label="Phân trang lịch chiếu"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm"
              >
                <p className="text-muted">
                  Trang {meta.page} / {meta.totalPages} · {meta.totalItems} suất chiếu
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={meta.page <= 1}
                    onClick={() => updateFilters({ page: meta.page - 1 })}
                    className="min-h-11"
                  >
                    Trang trước
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={meta.page >= meta.totalPages}
                    onClick={() => updateFilters({ page: meta.page + 1 })}
                    className="min-h-11"
                  >
                    Trang sau
                  </Button>
                </div>
              </nav>
            )}
          </div>
        )}
    </section>
  );
}
