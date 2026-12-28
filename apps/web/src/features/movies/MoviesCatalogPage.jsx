import { formatVietnamDate } from '../../lib/format.js';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router';
import { X } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import {
  fetchGenres,
  fetchPublicMovies,
  movieQueryKeys,
  parseMovieFiltersFromSearchParams,
} from './movies.api.js';
import { fetchPublicShowtimes, getVietnamDateKey } from '../showtimes/index.js';
import { MovieCard } from './MovieCard.jsx';
import { MovieSearchBox } from './MovieSearchBox.jsx';
import { MovieFilterMenu } from './MovieFilterMenu.jsx';

const STATUS_TABS = [
  { value: 'now_showing', label: 'Đang chiếu' },
  { value: 'coming_soon', label: 'Sắp chiếu' },
];
const SORTS = [
  { value: 'releaseDate:default', label: 'Ngày khởi chiếu' },
  { value: 'releaseDate:desc', label: 'Khởi chiếu mới nhất' },
  { value: 'releaseDate:asc', label: 'Khởi chiếu cũ nhất' },
  { value: 'title:asc', label: 'Tên phim A–Z' },
  { value: 'title:desc', label: 'Tên phim Z–A' },
];
const AGE_OPTIONS = ['P', 'K', 'T13', 'T16', 'T18', 'Chưa phân loại'];
const FORMATS = ['2D', '3D', 'IMAX'];
const TIME_OPTIONS = [
  { value: '', label: 'Tất cả khung giờ' },
  { value: 'morning', label: 'Sáng (00:00–11:59)' },
  { value: 'afternoon', label: 'Chiều (12:00–17:59)' },
  { value: 'evening', label: 'Tối (18:00–23:59)' },
];
const allOptions = (arr, label) => [
  { value: '', label },
  ...arr.map((value) => ({ value, label: value })),
];
const validDate = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    ? value
    : '';
const timeHours = {
  morning: ['00:00', '12:00'],
  afternoon: ['12:00', '18:00'],
  evening: ['18:00', '23:59'],
};
const sortRows = (rows, status, sort, order) =>
  [...rows].sort((a, b) =>
    sort === 'title'
      ? (order === 'desc' ? -1 : 1) * a.title.localeCompare(b.title, 'vi')
      : (order === 'desc' ? -1 : 1) * (a.releaseDate || '').localeCompare(b.releaseDate || '') ||
        a.title.localeCompare(b.title, 'vi'),
  );

async function allPages(request, options) {
  const first = await request({ ...options, page: 1, pageSize: 50 });
  const records = [...(first.data || [])],
    pages = first.meta?.totalPages || 1;
  if (pages > 100) throw new Error('Quá nhiều dữ liệu; vui lòng thu hẹp bộ lọc.');
  for (let p = 2; p <= pages; p++) {
    const result = await request({ ...options, page: p, pageSize: 50 });
    records.push(...(result.data || []));
  }
  return records;
}

export function MoviesCatalogPage({ onSelectMovie, pageSize = 24 } = {}) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const raw = parseMovieFiltersFromSearchParams(params);
  const status = params.get('all') === '1' ? '' : raw.status || 'now_showing';
  const sortValue =
    params.has('sort') || params.has('order') ? raw.sort + ':' + raw.order : 'releaseDate:default';
  const filters = {
    ...raw,
    status,
    sort: raw.sort,
    order:
      sortValue === 'releaseDate:default' ? (status === 'coming_soon' ? 'asc' : 'desc') : raw.order,
  };
  const age = AGE_OPTIONS.includes(params.get('age')) ? params.get('age') : '';
  const format = FORMATS.includes(params.get('format')) ? params.get('format') : '';
  const date = validDate(params.get('date'));
  const time = date && timeHours[params.get('time')] ? params.get('time') : '';
  const hasSchedule = Boolean(format || date),
    hasExtra = Boolean(age || hasSchedule);
  const genresQuery = useQuery({
    queryKey: movieQueryKeys.genres({ page: 1, pageSize: 100 }),
    queryFn: () => fetchGenres({ page: 1, pageSize: 100 }),
    staleTime: 5 * 60_000,
  });
  const movieQuery = useQuery({
    queryKey: hasExtra
      ? ['cine-catalogue-extra', filters, age, format, date, time, pageSize]
      : movieQueryKeys.list({ ...filters, pageSize }),
    queryFn: async () => {
      if (!hasExtra) return fetchPublicMovies({ ...filters, pageSize });
      const [all, showtimes] = await Promise.all([
        allPages(fetchPublicMovies, filters),
        hasSchedule
          ? allPages(fetchPublicShowtimes, {
              date: date || undefined,
              format: format || undefined,
              timeFrom: time ? timeHours[time][0] : undefined,
              timeTo: time ? timeHours[time][1] : undefined,
            })
          : Promise.resolve([]),
      ]);
      const ids = new Set(
        showtimes
          .filter((s) => s.isBookable !== false && Date.parse(s.startAt) > Date.now())
          .map((s) => s.movieId),
      );
      const selected = sortRows(
        all.filter((m) => (!age || m.ageRating === age) && (!hasSchedule || ids.has(m.id))),
        status,
        filters.sort,
        filters.order,
      );
      const max = Math.max(1, Math.ceil(selected.length / pageSize)),
        page = Math.min(filters.page, max);
      return {
        data: selected.slice((page - 1) * pageSize, page * pageSize),
        meta: { page, pageSize, totalItems: selected.length, totalPages: max },
      };
    },
    staleTime: 30_000,
  });
  function updateFilters(patch) {
    const next = { ...filters, age, format, date, time, ...patch };
    if (patch.page === undefined) next.page = 1;
    const p = new URLSearchParams();
    if (next.q) p.set('q', next.q);
    if (next.status === 'coming_soon') p.set('status', next.status);
    if (!next.status) p.set('all', '1');
    if (next.genreId) p.set('genreId', next.genreId);
    const nextSort = patch.sortValue ?? sortValue;
    if (nextSort !== 'releaseDate:default') {
      const [sort, order] = nextSort.split(':');
      if (sort !== 'releaseDate') p.set('sort', sort);
      p.set('order', order);
    }
    if (next.age) p.set('age', next.age);
    if (next.format) p.set('format', next.format);
    if (next.date) p.set('date', next.date);
    if (next.date && next.time) p.set('time', next.time);
    if (next.page > 1) p.set('page', String(next.page));
    setParams(p);
  }
  const clear = () =>
    updateFilters({
      q: '',
      status: 'now_showing',
      genreId: '',
      sortValue: 'releaseDate:default',
      age: '',
      format: '',
      date: '',
      time: '',
      page: 1,
    });
  const handleSelectMovie = (movie) => {
    if (onSelectMovie) {
      onSelectMovie(movie);
      return;
    }
    const p = new URLSearchParams();
    if (date) p.set('date', date);
    if (format) p.set('format', format);
    navigate('/movies/' + movie.id + (p.size ? '?' + p : ''));
  };
  const genres = genresQuery.data?.data ?? [],
    movies = sortRows(movieQuery.data?.data ?? [], status, filters.sort, filters.order),
    meta = movieQuery.data?.meta ?? { page: filters.page, pageSize, totalItems: 0, totalPages: 0 };
  const sorted = SORTS.find((s) => s.value === sortValue) || SORTS[0],
    genre = genres.find((g) => g.id === filters.genreId);
  const now = getVietnamDateKey(Date.now()),
    tomorrow = getVietnamDateKey(Date.now() + 86400000);
  const chips = [
    ...(filters.q ? [{ key: 'q', label: filters.q }] : []),
    ...(filters.genreId ? [{ key: 'genreId', label: genre?.name || 'Thể loại' }] : []),
    ...(age ? [{ key: 'age', label: age }] : []),
    ...(format ? [{ key: 'format', label: format }] : []),
    ...(date ? [{ key: 'date', label: 'Ngày ' + formatVietnamDate(date) }] : []),
    ...(time ? [{ key: 'time', label: TIME_OPTIONS.find((s) => s.value === time)?.label }] : []),
  ];
  return (
    <section aria-labelledby="movies-catalog-heading" className="cine-catalog">
      <header className="cine-catalog-head">
        <div>
          <h1 id="movies-catalog-heading" className="display-wide">
            Chọn phim cho bạn.
          </h1>
          <p>Một câu chuyện hay đang chờ trên màn ảnh lớn.</p>
        </div>
        <div className="cine-catalog-search">
          <MovieSearchBox
            value={filters.q}
            onSubmitSearch={(q) => updateFilters({ q })}
            onSelectSuggestion={handleSelectMovie}
          />
        </div>
      </header>
      <nav aria-label="Trạng thái chiếu phim" className="cine-catalog-tabs">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            aria-pressed={status === tab.value}
            onClick={() => updateFilters({ status: tab.value })}
          >
            {tab.label}
          </button>
        ))}
        <button
          className="cine-all-tab"
          type="button"
          aria-pressed={!status}
          onClick={() => updateFilters({ status: '' })}
        >
          Tất cả phim
        </button>
      </nav>
      <div aria-label="Bộ lọc phim" className="cine-catalog-filters">
        <div className="cine-catalog-filter-left">
          <MovieFilterMenu
            label="Thể loại"
            triggerLabel={genre?.name || 'Thể loại'}
            value={filters.genreId}
            options={[
              { value: '', label: 'Tất cả thể loại' },
              ...genres.map((g) => ({ value: g.id, label: g.name })),
            ]}
            onChange={(genreId) => updateFilters({ genreId })}
          />
          <MovieFilterMenu
            label="Phân loại tuổi"
            triggerLabel={age || 'Phân loại tuổi'}
            value={age}
            options={allOptions(AGE_OPTIONS, 'Tất cả')}
            onChange={(age) => updateFilters({ age })}
          />
          <MovieFilterMenu
            label="Định dạng"
            triggerLabel={format || 'Định dạng'}
            value={format}
            options={allOptions(FORMATS, 'Tất cả')}
            onChange={(format) => updateFilters({ format })}
          />
          <MovieFilterMenu label="Lịch chiếu" value={date || time} align="end-on-mobile">
            <div className="cine-schedule-filter">
              <label htmlFor="movies-date">Ngày chiếu</label>
              <div className="flex gap-2">
                <button
                  type="button"
                  aria-pressed={date === now}
                  onClick={() => updateFilters({ date: now })}
                >
                  Hôm nay
                </button>
                <button
                  type="button"
                  aria-pressed={date === tomorrow}
                  onClick={() => updateFilters({ date: tomorrow })}
                >
                  Ngày mai
                </button>
              </div>
              <input
                id="movies-date"
                type="date"
                value={date}
                onChange={(e) =>
                  updateFilters({ date: e.target.value, time: e.target.value ? time : '' })
                }
              />
              {date && (
                <button
                  type="button"
                  className="cine-inline-link"
                  onClick={() => updateFilters({ date: '', time: '' })}
                >
                  Tất cả ngày
                </button>
              )}
              <label htmlFor="movies-time">Khung giờ</label>
              <select
                id="movies-time"
                value={time}
                onChange={(e) => updateFilters({ date: date || now, time: e.target.value })}
              >
                {TIME_OPTIONS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          </MovieFilterMenu>
        </div>
        <div className="cine-catalog-sort">
          <span>Sắp xếp</span>
          <MovieFilterMenu
            label="Sắp xếp theo"
            triggerLabel={sorted.label}
            value={sortValue}
            options={SORTS}
            align="end"
            onChange={(sortValue) => updateFilters({ sortValue })}
          />
        </div>
      </div>
      {(chips.length > 0 || sortValue !== 'releaseDate:default') && (
        <div aria-label="Bộ lọc đang áp dụng" className="cine-filter-chips">
          {chips.map((c) => (
            <button
              key={c.key}
              onClick={() =>
                updateFilters({ [c.key]: '', ...(c.key === 'date' ? { time: '' } : {}) })
              }
            >
              {c.label}
              <X size={14} />
            </button>
          ))}
          {sortValue !== 'releaseDate:default' && (
            <button onClick={() => updateFilters({ sortValue: 'releaseDate:default' })}>
              {sorted.label}
              <X size={14} />
            </button>
          )}
          <button className="cine-clear-filter" type="button" onClick={clear}>
            Xóa bộ lọc
          </button>
        </div>
      )}
      <div className="cine-catalog-results" aria-busy={movieQuery.isPending}>
        <p role={movieQuery.isPending ? undefined : 'status'}>
          {movieQuery.isPending
            ? 'Đang tải danh sách phim.'
            : movieQuery.isError
              ? 'Không tải được danh sách phim.'
              : meta.totalItems +
                ' phim ' +
                (status === 'now_showing'
                  ? 'đang chiếu'
                  : status === 'coming_soon'
                    ? 'sắp chiếu'
                    : 'phù hợp') +
                ' · Đang hiện ' +
                movies.length}
        </p>
        {movieQuery.isPending && <LoadingState label="Đang tải danh sách phim." />}
        {movieQuery.isError && (
          <ErrorState
            message={movieQuery.error?.message || 'Không thể tải danh sách phim.'}
            onRetry={() => movieQuery.refetch()}
          />
        )}
        {!movieQuery.isPending && !movieQuery.isError && !movies.length && (
          <EmptyState
            title="Không tìm thấy phim phù hợp"
            description="Hãy thử đổi từ khóa tìm kiếm, thể loại hoặc trạng thái chiếu."
          />
        )}
        {!movieQuery.isPending && !movieQuery.isError && movies.length > 0 && (
          <>
            <ul className="cine-catalog-grid">
              {movies.map((movie) => (
                <li key={movie.id}>
                  <MovieCard
                    movie={movie}
                    onSelectMovie={onSelectMovie ? () => handleSelectMovie(movie) : undefined}
                    to={
                      '/movies/' +
                      movie.id +
                      (date || format
                        ? '?' +
                          new URLSearchParams({ ...(date && { date }), ...(format && { format }) })
                        : '')
                    }
                    showStatus={!status}
                  />
                </li>
              ))}
            </ul>
            <div className="cine-catalog-pagination">
              <Pagination
                label="Phân trang danh sách phim"
                page={meta.page}
                totalPages={Math.max(meta.totalPages, 1)}
                onPageChange={(nextPage) => updateFilters({ page: nextPage })}
              />
            </div>
          </>
        )}
      </div>
    </section>
  );
}
