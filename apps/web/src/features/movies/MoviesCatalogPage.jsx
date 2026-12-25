import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import {
  DEFAULT_MOVIE_PAGE_SIZE,
  fetchGenres,
  fetchPublicMovies,
  movieQueryKeys,
  parseMovieFiltersFromSearchParams,
} from './movies.api.js';
import { MovieCard } from './MovieCard.jsx';
import { MovieSearchBox } from './MovieSearchBox.jsx';

const STATUS_TABS = [
  { value: '', label: 'Tất cả phim' },
  { value: 'now_showing', label: 'Đang chiếu' },
  { value: 'coming_soon', label: 'Sắp chiếu' },
];

export function MoviesCatalogPage({ onSelectMovie, pageSize = DEFAULT_MOVIE_PAGE_SIZE } = {}) {
  const genreSelectId = useId();
  const sortSelectId = useId();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = parseMovieFiltersFromSearchParams(searchParams);

  const genresQuery = useQuery({
    queryKey: movieQueryKeys.genres({ page: 1, pageSize: 100 }),
    queryFn: () => fetchGenres({ page: 1, pageSize: 100 }),
    staleTime: 5 * 60_000,
  });

  const moviesQuery = useQuery({
    queryKey: movieQueryKeys.list({ ...filters, pageSize }),
    queryFn: () => fetchPublicMovies({ ...filters, pageSize }),
    staleTime: 30_000,
  });

  function updateFilters(patch) {
    const next = { ...filters, ...patch };
    if (patch.page === undefined) next.page = 1;
    const params = new URLSearchParams();
    if (next.q) params.set('q', next.q);
    if (next.status) params.set('status', next.status);
    if (next.genreId) params.set('genreId', next.genreId);
    if (next.sort && next.sort !== 'releaseDate') params.set('sort', next.sort);
    if (next.order && !(next.sort === 'releaseDate' && next.order === 'desc')) {
      params.set('order', next.order);
    }
    if (next.page > 1) params.set('page', String(next.page));
    setSearchParams(params);
  }

  function handleSelectMovie(movie) {
    if (onSelectMovie) {
      onSelectMovie(movie);
      return;
    }
    navigate(`/movies/${movie.id}`);
  }

  const genres = genresQuery.data?.data ?? [];
  const movies = moviesQuery.data?.data ?? [];
  const meta = moviesQuery.data?.meta ?? {
    page: filters.page,
    pageSize,
    totalItems: 0,
    totalPages: 0,
  };
  const hasActiveFilters = Boolean(filters.q || filters.status || filters.genreId);

  return (
    <section aria-labelledby="movies-catalog-heading" className="space-y-6">
      <header className="space-y-2">
        <h1 id="movies-catalog-heading" className="text-2xl font-bold text-foreground sm:text-3xl">
          Khám phá phim
        </h1>
        <p className="text-sm text-muted">
          Tìm phim đang chiếu, sắp chiếu theo thể loại hoặc tên phim để xem lịch chiếu.
        </p>
      </header>

      <div className="space-y-4 rounded-lg border border-border bg-surface p-4 sm:p-6">
        <div
          role="group"
          aria-label="Trạng thái chiếu phim"
          className="flex flex-wrap items-center gap-2"
        >
          {STATUS_TABS.map((tab) => {
            const active = filters.status === tab.value;
            return (
              <Button
                key={tab.value || 'all'}
                type="button"
                variant={active ? 'default' : 'outline'}
                aria-pressed={active}
                onClick={() => updateFilters({ status: tab.value })}
                className="min-h-11"
              >
                {tab.label}
              </Button>
            );
          })}
        </div>

        <MovieSearchBox
          value={filters.q}
          onSubmitSearch={(q) => updateFilters({ q })}
          onSelectSuggestion={handleSelectMovie}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor={genreSelectId} className="mb-1 block text-sm font-medium">
              Thể loại
            </label>
            <select
              id={genreSelectId}
              value={filters.genreId}
              onChange={(event) => updateFilters({ genreId: event.target.value })}
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
            >
              <option value="">Tất cả thể loại</option>
              {genres.map((genre) => (
                <option key={genre.id} value={genre.id}>
                  {genre.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={sortSelectId} className="mb-1 block text-sm font-medium">
              Sắp xếp theo
            </label>
            <select
              id={sortSelectId}
              value={`${filters.sort}:${filters.order}`}
              onChange={(event) => {
                const [sort, order] = event.target.value.split(':');
                updateFilters({ sort, order });
              }}
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
            >
              <option value="releaseDate:desc">Mới khởi chiếu</option>
              <option value="releaseDate:asc">Khởi chiếu cũ nhất</option>
              <option value="title:asc">Tên phim A → Z</option>
              <option value="title:desc">Tên phim Z → A</option>
            </select>
          </div>

          {hasActiveFilters && (
            <div className="flex items-end">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  updateFilters({
                    q: '',
                    status: '',
                    genreId: '',
                    sort: 'releaseDate',
                    order: 'desc',
                    page: 1,
                  })
                }
                className="min-h-11 w-full sm:w-auto"
              >
                Xóa bộ lọc
              </Button>
            </div>
          )}
        </div>
      </div>

      {moviesQuery.isPending && <LoadingState label="Đang tải danh sách phim…" />}

      {moviesQuery.isError && (
        <ErrorState
          message={moviesQuery.error?.message || 'Không thể tải danh sách phim.'}
          onRetry={() => moviesQuery.refetch()}
        />
      )}

      {!moviesQuery.isPending && !moviesQuery.isError && movies.length === 0 && (
        <EmptyState
          title="Không tìm thấy phim phù hợp"
          description="Hãy thử đổi từ khóa tìm kiếm, thể loại hoặc trạng thái chiếu."
        />
      )}

      {!moviesQuery.isPending && !moviesQuery.isError && movies.length > 0 && (
        <>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {movies.map((movie) => (
              <MovieCard
                key={movie.id}
                movie={movie}
                onSelectMovie={onSelectMovie ? () => handleSelectMovie(movie) : undefined}
              />
            ))}
          </div>

          <nav
            aria-label="Phân trang danh sách phim"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm"
          >
            <p className="text-muted">
              Trang {meta.page} / {Math.max(meta.totalPages, 1)} · {meta.totalItems} phim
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
                disabled={meta.totalPages === 0 || meta.page >= meta.totalPages}
                onClick={() => updateFilters({ page: meta.page + 1 })}
                className="min-h-11"
              >
                Trang sau
              </Button>
            </div>
          </nav>
        </>
      )}
    </section>
  );
}
