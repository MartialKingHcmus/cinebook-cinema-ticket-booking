import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Calendar, MapPin } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Select } from '../../components/ui/fields.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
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
import { MovieSearchBox } from '../movies/index.js';
import { SHOWTIME_HOURS, ShowtimeFilterPicker } from './ShowtimeFilterPicker.jsx';
import { ShowtimeChip } from './ShowtimeChip.jsx';

const DAY_PARTS = [
  { name: 'Sáng', hours: 'Trước 12:00', from: 0, to: 12 },
  { name: 'Chiều', hours: '12:00 đến 18:00', from: 12, to: 18 },
  { name: 'Tối', hours: 'Từ 18:00', from: 18, to: 24 },
];

function ShowtimeDateStrip({ options, date, onSelect }) {
  const scroller = useRef(null);
  const dates =
    date && !options.some((option) => option.value === date)
      ? [...options, { value: date, label: date }].sort((a, b) => a.value.localeCompare(b.value))
      : options;
  const days = [{ value: '', label: 'Tất cả ngày' }, ...dates];
  const selected = days.findIndex((day) => day.value === date);
  useEffect(() => {
    const strip = scroller.current;
    const button = strip?.querySelector('[aria-pressed="true"]');
    if (strip && button && typeof button.scrollIntoView === 'function') {
      const a = strip.getBoundingClientRect(),
        b = button.getBoundingClientRect();
      if (b.left < a.left || b.right > a.right) strip.scrollLeft += b.left - a.left;
    }
  }, [date]);
  return (
    <div ref={scroller} className="cine-showtime-date-scroll">
      <div
        role="group"
        aria-label="Chọn nhanh ngày chiếu"
        className="cine-showtime-date-strip"
        style={{ '--day-count': days.length }}
      >
        {days.map((day) => {
          const rawDate = day.value ? new Date(`${day.value}T12:00:00+07:00`) : null;
          const dt = rawDate && Number.isFinite(rawDate.getTime()) ? rawDate : null;
          const weekday = day.label.startsWith('Hôm nay')
            ? 'Hôm nay'
            : dt
              ? new Intl.DateTimeFormat('vi-VN', {
                  weekday: 'short',
                  timeZone: 'Asia/Ho_Chi_Minh',
                }).format(dt)
              : 'Lịch chiếu';
          const short = dt
            ? day.value.split('-').slice(1).reverse().join('/')
            : day.value || 'Tất cả';
          return (
            <button
              type="button"
              key={day.value}
              data-showtime-day={day.value}
              aria-label={day.label}
              aria-pressed={date === day.value}
              onClick={() => onSelect(day.value)}
            >
              <span>{weekday}</span>
              <strong>{short}</strong>
            </button>
          );
        })}
        {selected >= 0 && (
          <span
            aria-hidden="true"
            className="cine-showtime-date-line"
            style={{ transform: `translateX(${selected * 100}%)` }}
          />
        )}
      </div>
    </div>
  );
}

const vietnamHour = (value) =>
  Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(value)),
  );
const formatShowtimeTime = (isoValue) =>
  formatVietnamTime(isoValue, {
    dateStyle: undefined,
    timeStyle: 'short',
  });
function parseShowtimeFilters(searchParams) {
  const date = (searchParams.get('date') || '').trim();
  const rawFormat = searchParams.get('format') || '';
  const format = SHOWTIME_FORMATS.includes(rawFormat) ? rawFormat : '';
  const filteredMovieId = searchParams.get('movieId') || '';
  const cinemaId = (searchParams.get('cinemaId') || '').trim();
  const timeFrom = (searchParams.get('timeFrom') || '').trim();
  const timeTo = (searchParams.get('timeTo') || '').trim();
  const rawPage = Number(searchParams.get('page') || '1');
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  return { cinemaId, filteredMovieId, date, format, timeFrom, timeTo, page };
}

function groupShowtimesByMovie(items, movieId) {
  if (movieId) return [[movieId, items]];
  const movies = new Map();
  for (const item of items) {
    if (!movies.has(item.movieId)) movies.set(item.movieId, []);
    movies.get(item.movieId).push(item);
  }
  return [...movies];
}

export function ShowtimesDiscoverySection({
  movieId,
  cinemaId: fixedCinemaId,
  syncUrl = false,
  onSelectShowtime,
  pageSize = DEFAULT_SHOWTIME_PAGE_SIZE,
  heading = 'Lịch chiếu',
} = {}) {
  const timeErrorId = useId();

  const [selectedShowtimeId, setSelectedShowtimeId] = useState(null);
  const [movieSearchLabel, setMovieSearchLabel] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const [localFilters, setLocalFilters] = useState({
    cinemaId: fixedCinemaId || '',
    filteredMovieId: '',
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
    setSelectedShowtimeId(null);
    const next = { ...filters, ...patch };
    if (patch.date === '') {
      next.timeFrom = '';
      next.timeTo = '';
    }
    if (patch.page === undefined) next.page = 1;
    if (syncUrl) {
      const params = new URLSearchParams(searchParams);
      for (const key of ['cinemaId', 'movieId', 'date', 'format', 'timeFrom', 'timeTo', 'page'])
        params.delete(key);
      if (!movieId && next.filteredMovieId) params.set('movieId', next.filteredMovieId);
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
    ...(!movieId && filters.filteredMovieId ? { movieId: filters.filteredMovieId } : {}),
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

  const selectedShowtime = showtimes.find(
    (item) => item.id === selectedShowtimeId && item.isBookable,
  );
  const activeMovieLabel = showtimes.find(
    (item) => item.movieId === filters.filteredMovieId,
  )?.movieTitle;

  useEffect(() => {
    if (selectedShowtimeId && !selectedShowtime) setSelectedShowtimeId(null);
  }, [selectedShowtimeId, selectedShowtime]);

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
    (!movieId && filters.filteredMovieId) ||
    filters.date ||
    filters.format ||
    filters.timeFrom ||
    filters.timeTo,
  );

  return (
    <section aria-label={heading} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="display-wide heading-rule text-2xl font-bold text-foreground sm:text-3xl">
          {heading}
        </h2>
        <p className="text-metadata text-muted-foreground">
          Múi giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7)
        </p>
      </div>

      <div className="cine-showtime-filters space-y-4">
        {!movieId && (
          <MovieSearchBox
            value={filters.filteredMovieId ? activeMovieLabel || movieSearchLabel : ''}
            onSelectSuggestion={(movie) => {
              setMovieSearchLabel(movie.title);
              updateFilters({ filteredMovieId: movie.id });
            }}
            onSubmitSearch={(value) => {
              if (!value) updateFilters({ filteredMovieId: '' });
            }}
            suggestionOnly
          />
        )}
        {filters.filteredMovieId && !movieId && (
          <Button
            type="button"
            variant="outline"
            onClick={() => updateFilters({ filteredMovieId: '' })}
          >
            Bỏ lọc phim
          </Button>
        )}
        <ShowtimeDateStrip
          options={dateOptions}
          date={filters.date}
          onSelect={(date) => updateFilters({ date: date === filters.date ? '' : date })}
        />
        <div className="cine-showtime-control-grid grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {!fixedCinemaId && (
            <Select
              label="Rạp chiếu"
              value={filters.cinemaId}
              onChange={(event) => updateFilters({ cinemaId: event.target.value })}
            >
              <option value="">Tất cả rạp</option>
              {cinemas.map((cinema) => (
                <option key={cinema.id} value={cinema.id}>
                  {cinema.name}
                </option>
              ))}
            </Select>
          )}

          <ShowtimeFilterPicker
            label="Ngày chiếu"
            type="date"
            emptyLabel="Tất cả ngày"
            options={dateOptions}
            value={filters.date}
            onValueChange={(date) => updateFilters({ date })}
          />

          <Select
            label="Định dạng"
            value={filters.format}
            onChange={(event) => updateFilters({ format: event.target.value })}
          >
            <option value="">Tất cả định dạng</option>
            {SHOWTIME_FORMATS.map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt}
              </option>
            ))}
          </Select>

          <ShowtimeFilterPicker
            label="Từ giờ"
            type="time"
            emptyLabel="Không giới hạn"
            options={SHOWTIME_HOURS}
            value={filters.timeFrom}
            aria-invalid={Boolean(timeWindowError)}
            aria-describedby={timeWindowError ? timeErrorId : undefined}
            onValueChange={(timeFrom) => updateFilters({ timeFrom })}
          />

          <ShowtimeFilterPicker
            label="Đến giờ"
            type="time"
            emptyLabel="Không giới hạn"
            options={SHOWTIME_HOURS}
            value={filters.timeTo}
            aria-invalid={Boolean(timeWindowError)}
            aria-describedby={timeWindowError ? timeErrorId : undefined}
            onValueChange={(timeTo) => updateFilters({ timeTo })}
          />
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
                  filteredMovieId: '',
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
              <div key={group.key} className="cine-showtime-cinema space-y-3">
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                  <h3 className="inline-flex items-center gap-2 text-base font-semibold text-foreground">
                    <MapPin aria-hidden="true" className="h-4 w-4 text-primary" />
                    {group.cinemaName}
                  </h3>
                  <span className="inline-flex items-center gap-1 text-metadata text-muted-foreground">
                    <Calendar aria-hidden="true" className="h-3.5 w-3.5" />
                    {formatVietnamTime(group.items[0].startAt, {
                      dateStyle: 'medium',
                      timeStyle: undefined,
                    })}
                  </span>
                </header>

                {groupShowtimesByMovie(group.items, movieId).map(([key, items]) => (
                  <div key={key} className="space-y-3">
                    {!movieId && (
                      <h4 className="text-lg font-bold">
                        {items[0].movieTitle || 'Phim chưa rõ tên'}
                      </h4>
                    )}
                    {DAY_PARTS.map((part) => {
                      const slots = items
                        .filter((item) => {
                          const hour = vietnamHour(item.startAt);
                          return hour >= part.from && hour < part.to;
                        })
                        .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
                      if (!slots.length) return null;
                      const partSelectedShowtime = movieId
                        ? slots.find((item) => item.id === selectedShowtime?.id)
                        : null;
                      return (
                        <div className="cine-showtime-part" key={part.name}>
                          <h5>
                            {part.name}
                            <span>{part.hours}</span>
                          </h5>
                          <div className="min-w-0 space-y-3">
                            <ul className="cine-showtime-slots">
                              {slots.map((showtime) => (
                                <li key={showtime.id}>
                                  <ShowtimeChip
                                    showtime={showtime}
                                    selected={
                                      movieId ? selectedShowtimeId === showtime.id : undefined
                                    }
                                    onSelectShowtime={
                                      movieId
                                        ? () =>
                                            setSelectedShowtimeId((current) =>
                                              current === showtime.id ? null : showtime.id,
                                            )
                                        : onSelectShowtime
                                    }
                                  />
                                </li>
                              ))}
                            </ul>
                            {partSelectedShowtime && (
                              <div
                                role="region"
                                aria-label="Suất chiếu đã chọn"
                                className="cine-showtime-action-bar flex flex-wrap items-center justify-between gap-3"
                              >
                                <div className="min-w-0 text-sm">
                                  <span className="text-muted-foreground">Đã chọn: </span>
                                  <strong className="font-semibold text-foreground tabular-nums">
                                    {formatShowtimeTime(partSelectedShowtime.startAt)} –{' '}
                                    {formatShowtimeTime(partSelectedShowtime.endAt)}
                                  </strong>
                                  <span className="text-muted-foreground">
                                    {' '}
                                    · {partSelectedShowtime.format}
                                    {partSelectedShowtime.roomName
                                      ? ` · ${partSelectedShowtime.roomName}`
                                      : ''}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  {onSelectShowtime ? (
                                    <Button
                                      className="min-h-11"
                                      onClick={() => onSelectShowtime(partSelectedShowtime)}
                                    >
                                      Chọn ghế
                                    </Button>
                                  ) : (
                                    <Button asChild className="min-h-11">
                                      <Link to={`/showtimes/${partSelectedShowtime.id}/seats`}>
                                        Chọn ghế
                                      </Link>
                                    </Button>
                                  )}
                                  <Button
                                    variant="outline"
                                    className="min-h-11"
                                    onClick={() => setSelectedShowtimeId(null)}
                                  >
                                    Bỏ chọn suất
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ))}

            {meta.totalPages > 1 && (
              <Card className="space-y-3">
                <p className="text-small text-muted-foreground">
                  Tổng cộng {meta.totalItems} suất chiếu
                </p>
                <Pagination
                  label="Phân trang lịch chiếu"
                  page={meta.page}
                  totalPages={meta.totalPages}
                  onPageChange={(nextPage) => updateFilters({ page: nextPage })}
                />
              </Card>
            )}
          </div>
        )}
    </section>
  );
}
