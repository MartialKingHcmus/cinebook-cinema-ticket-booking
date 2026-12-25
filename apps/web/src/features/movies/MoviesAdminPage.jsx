import { useEffect, useId, useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import {
  ALL_MOVIE_STATUSES,
  MOVIE_STATUS_LABELS,
  createAdminMovie,
  deleteAdminMovie,
  fetchAdminMovies,
  fetchGenres,
  hasValidCatalogAuthContext,
  movieQueryKeys,
  normalizeCatalogCacheScope,
  patchAdminMovie,
} from './movies.api.js';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const optionalHttpUrl = z
  .string()
  .trim()
  .refine((val) => {
    if (!val) return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL phải hợp lệ và dùng giao thức http hoặc https.');

const movieFormSchema = z.object({
  title: z.string().trim().min(1, 'Tên phim là bắt buộc.').max(200, 'Tên phim tối đa 200 ký tự.'),
  slug: z
    .string()
    .trim()
    .min(1, 'Slug phim là bắt buộc.')
    .max(200, 'Slug tối đa 200 ký tự.')
    .regex(SLUG_REGEX, 'Slug chỉ gồm chữ thường a-z, số 0-9 và dấu gạch nối.'),
  durationMinutes: z.coerce
    .number({ invalid_type_error: 'Thời lượng phải là số nguyên dương.' })
    .int('Thời lượng phải là số nguyên dương.')
    .min(1, 'Thời lượng tối thiểu 1 phút.'),
  status: z.enum(ALL_MOVIE_STATUSES),
  ageRating: z.string().trim().max(20, 'Độ tuổi tối đa 20 ký tự.').optional().default(''),
  releaseDate: z
    .string()
    .trim()
    .refine((val) => !val || DATE_REGEX.test(val), 'Ngày khởi chiếu phải có dạng YYYY-MM-DD.')
    .optional()
    .default(''),
  director: z.string().trim().max(200, 'Tên đạo diễn tối đa 200 ký tự.').optional().default(''),
  castText: z.string().optional().default(''),
  posterUrl: optionalHttpUrl.optional().default(''),
  trailerUrl: optionalHttpUrl.optional().default(''),
  synopsis: z.string().trim().max(10000, 'Mô tả tối đa 10000 ký tự.').optional().default(''),
});

const EMPTY_FORM = {
  title: '',
  slug: '',
  durationMinutes: 120,
  status: 'coming_soon',
  ageRating: '',
  releaseDate: '',
  director: '',
  castText: '',
  posterUrl: '',
  trailerUrl: '',
  synopsis: '',
};

function slugifyTitle(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildMoviePayload(values, selectedGenreIds) {
  const castNames = values.castText
    ? [
        ...new Set(
          values.castText
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      ]
    : [];
  return {
    title: values.title,
    slug: values.slug,
    durationMinutes: Number(values.durationMinutes),
    status: values.status,
    ageRating: values.ageRating || null,
    releaseDate: values.releaseDate || null,
    director: values.director || null,
    castNames,
    posterUrl: values.posterUrl || null,
    trailerUrl: values.trailerUrl || null,
    synopsis: values.synopsis || null,
    genreIds: selectedGenreIds,
  };
}

function mapMovieErrorMessage(error, fallback) {
  switch (error?.code) {
    case 'SLUG_CONFLICT':
      return 'Slug phim đã tồn tại.';
    case 'MOVIE_IN_USE':
      return 'Phim đang có suất chiếu tham chiếu — không thể đổi thời lượng/slug, ẩn phim còn suất tương lai hoặc xóa phim còn suất chiếu.';
    case 'MOVIE_DELETE_NOT_ALLOWED':
      return 'Chỉ được xóa phim ở trạng thái ẩn (hidden).';
    case 'REFERENCE_INVALID':
      return 'Một hoặc nhiều thể loại được chọn không tồn tại.';
    case 'RESOURCE_NOT_FOUND':
      return 'Không tìm thấy phim.';
    default:
      return error?.message || fallback;
  }
}

export function MoviesAdminPage({ accessToken, cacheScope } = {}) {
  const hasAuthContext = hasValidCatalogAuthContext(accessToken, cacheScope);
  const sessionKey = hasAuthContext ? normalizeCatalogCacheScope(cacheScope) : 'unauthenticated';

  return (
    <MoviesAdminPageContent
      key={sessionKey}
      accessToken={hasAuthContext ? accessToken : undefined}
      cacheScope={hasAuthContext ? cacheScope : undefined}
      hasAuthContext={hasAuthContext}
    />
  );
}

function MoviesAdminPageContent({ accessToken, cacheScope, hasAuthContext }) {
  const filterStatusId = useId();
  const filterSearchId = useId();
  const titleId = useId();
  const slugId = useId();
  const durationId = useId();
  const statusId = useId();
  const ageRatingId = useId();
  const releaseDateId = useId();
  const directorId = useId();
  const castId = useId();
  const posterId = useId();
  const trailerId = useId();
  const synopsisId = useId();

  const queryClient = useQueryClient();
  const mountedRef = useRef(true);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterSearch, setFilterSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editingMovie, setEditingMovie] = useState(null);
  const [selectedGenreIds, setSelectedGenreIds] = useState([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    getValues,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(movieFormSchema),
    defaultValues: EMPTY_FORM,
  });

  const genresQuery = useQuery({
    queryKey: movieQueryKeys.genres({ page: 1, pageSize: 100 }),
    queryFn: () => fetchGenres({ page: 1, pageSize: 100 }),
    enabled: hasAuthContext,
  });

  const listParams = {
    q: filterSearch.trim() || undefined,
    status: filterStatus || undefined,
    page,
    pageSize: 20,
  };

  const moviesQuery = useQuery({
    queryKey: movieQueryKeys.adminList(listParams, cacheScope),
    queryFn: () => fetchAdminMovies(listParams, accessToken),
    enabled: hasAuthContext,
  });

  const saveMutation = useMutation({
    mutationFn: ({ values, genreIds, movieId, token, scope }) => {
      if (!hasValidCatalogAuthContext(token, scope)) {
        throw new Error('Phiên quản trị không hợp lệ hoặc chưa sẵn sàng.');
      }
      const payload = buildMoviePayload(values, genreIds);
      return movieId ? patchAdminMovie(movieId, payload, token) : createAdminMovie(payload, token);
    },
    onSuccess: (_data, variables) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'success',
        message: variables.movieId ? 'Đã cập nhật thông tin phim.' : 'Đã tạo phim mới.',
      });
      setEditingMovie(null);
      setSelectedGenreIds([]);
      reset(EMPTY_FORM);
      queryClient.invalidateQueries({ queryKey: ['tv3', 'movies'] });
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        message: mapMovieErrorMessage(error, 'Không thể lưu phim.'),
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: ({ movieId, token, scope }) => {
      if (!hasValidCatalogAuthContext(token, scope)) {
        throw new Error('Phiên quản trị không hợp lệ hoặc chưa sẵn sàng.');
      }
      return deleteAdminMovie(movieId, token);
    },
    onSuccess: () => {
      if (!mountedRef.current) return;
      setFeedback({ type: 'success', message: 'Đã xóa phim.' });
      setConfirmDeleteId(null);
      queryClient.invalidateQueries({ queryKey: ['tv3', 'movies'] });
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        message: mapMovieErrorMessage(error, 'Không thể xóa phim.'),
      });
      setConfirmDeleteId(null);
    },
  });

  function startEdit(movie) {
    if (!hasAuthContext) return;
    setEditingMovie(movie);
    setFeedback(null);
    setConfirmDeleteId(null);
    setSelectedGenreIds((movie.genres ?? []).map((genre) => genre.id));
    reset({
      title: movie.title || '',
      slug: movie.slug || '',
      durationMinutes: movie.durationMinutes || 120,
      status: movie.status || 'coming_soon',
      ageRating: movie.ageRating || '',
      releaseDate: movie.releaseDate || '',
      director: movie.director || '',
      castText: Array.isArray(movie.castNames) ? movie.castNames.join(', ') : '',
      posterUrl: movie.posterUrl || '',
      trailerUrl: movie.trailerUrl || '',
      synopsis: movie.synopsis || '',
    });
  }

  function cancelEdit() {
    setEditingMovie(null);
    setSelectedGenreIds([]);
    setFeedback(null);
    reset(EMPTY_FORM);
  }

  function toggleGenre(genreId) {
    setSelectedGenreIds((prev) =>
      prev.includes(genreId) ? prev.filter((id) => id !== genreId) : [...prev, genreId],
    );
  }

  const genres = hasAuthContext ? (genresQuery.data?.data ?? []) : [];
  const movies = hasAuthContext ? (moviesQuery.data?.data ?? []) : [];
  const meta = hasAuthContext
    ? (moviesQuery.data?.meta ?? { page, pageSize: 20, totalItems: 0, totalPages: 0 })
    : { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 };

  return (
    <section aria-labelledby="movies-admin-heading" className="space-y-6">
      <header className="space-y-1">
        <h1 id="movies-admin-heading" className="text-2xl font-bold text-foreground">
          Quản lý phim (Admin)
        </h1>
        <p className="text-sm text-muted">
          Tạo, cập nhật trạng thái hiển thị/ẩn và gán thể loại cho phim. Phim đã có suất chiếu sẽ
          được bảo vệ thời lượng và lịch sử theo chính sách hệ thống.
        </p>
      </header>

      {!hasAuthContext ? (
        <div
          role="alert"
          className="rounded-lg border border-border bg-surface p-4 text-sm text-foreground"
        >
          <p className="font-semibold">Phiên quản trị chưa sẵn sàng</p>
          <p className="mt-1 text-muted">
            Cần ngữ cảnh xác thực hợp lệ (access token và session scope từ hệ thống Auth UI.5) để
            tải danh sách và thực hiện thao tác quản lý phim.
          </p>
        </div>
      ) : (
        <>
          {feedback && (
            <div
              role={feedback.type === 'error' ? 'alert' : 'status'}
              className={`rounded-lg border p-3 text-sm font-medium ${
                feedback.type === 'error'
                  ? 'border-destructive bg-surface text-destructive'
                  : 'border-border bg-surface text-primary'
              }`}
            >
              {feedback.message}
            </div>
          )}

          <form
            onSubmit={handleSubmit((values) => {
              if (!hasAuthContext) return;
              setFeedback(null);
              saveMutation.mutate({
                values,
                genreIds: selectedGenreIds,
                movieId: editingMovie?.id ?? null,
                token: accessToken,
                scope: cacheScope,
              });
            })}
            noValidate
            className="space-y-4 rounded-lg border border-border bg-surface p-4"
          >
            <h2 className="text-base font-semibold text-foreground">
              {editingMovie ? `Chỉnh sửa phim: ${editingMovie.title}` : 'Thêm phim mới'}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label htmlFor={titleId} className="mb-1 block text-sm font-medium">
                  Tên phim
                </label>
                <input
                  id={titleId}
                  type="text"
                  aria-invalid={Boolean(errors.title)}
                  aria-describedby={errors.title ? `${titleId}-err` : undefined}
                  {...register('title', {
                    onBlur: () => {
                      if (!editingMovie && !getValues('slug')) {
                        setValue('slug', slugifyTitle(getValues('title')), {
                          shouldValidate: true,
                        });
                      }
                    },
                  })}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.title && (
                  <p id={`${titleId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.title.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={slugId} className="mb-1 block text-sm font-medium">
                  Slug
                </label>
                <input
                  id={slugId}
                  type="text"
                  aria-invalid={Boolean(errors.slug)}
                  aria-describedby={errors.slug ? `${slugId}-err` : undefined}
                  {...register('slug')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.slug && (
                  <p id={`${slugId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.slug.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={durationId} className="mb-1 block text-sm font-medium">
                  Thời lượng (phút)
                </label>
                <input
                  id={durationId}
                  type="number"
                  min={1}
                  aria-invalid={Boolean(errors.durationMinutes)}
                  aria-describedby={errors.durationMinutes ? `${durationId}-err` : undefined}
                  {...register('durationMinutes')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.durationMinutes && (
                  <p id={`${durationId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.durationMinutes.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={statusId} className="mb-1 block text-sm font-medium">
                  Trạng thái
                </label>
                <select
                  id={statusId}
                  {...register('status')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                >
                  {ALL_MOVIE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {MOVIE_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor={ageRatingId} className="mb-1 block text-sm font-medium">
                  Phân loại độ tuổi
                </label>
                <input
                  id={ageRatingId}
                  type="text"
                  placeholder="P, T13, T16, T18…"
                  {...register('ageRating')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
              </div>

              <div>
                <label htmlFor={releaseDateId} className="mb-1 block text-sm font-medium">
                  Ngày khởi chiếu
                </label>
                <input
                  id={releaseDateId}
                  type="date"
                  aria-invalid={Boolean(errors.releaseDate)}
                  aria-describedby={errors.releaseDate ? `${releaseDateId}-err` : undefined}
                  {...register('releaseDate')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.releaseDate && (
                  <p id={`${releaseDateId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.releaseDate.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={directorId} className="mb-1 block text-sm font-medium">
                  Đạo diễn
                </label>
                <input
                  id={directorId}
                  type="text"
                  {...register('director')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor={castId} className="mb-1 block text-sm font-medium">
                  Diễn viên (ngăn cách bởi dấu phẩy)
                </label>
                <input
                  id={castId}
                  type="text"
                  {...register('castText')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
              </div>

              <div>
                <label htmlFor={posterId} className="mb-1 block text-sm font-medium">
                  Poster URL
                </label>
                <input
                  id={posterId}
                  type="url"
                  aria-invalid={Boolean(errors.posterUrl)}
                  aria-describedby={errors.posterUrl ? `${posterId}-err` : undefined}
                  {...register('posterUrl')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.posterUrl && (
                  <p id={`${posterId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.posterUrl.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={trailerId} className="mb-1 block text-sm font-medium">
                  Trailer URL
                </label>
                <input
                  id={trailerId}
                  type="url"
                  aria-invalid={Boolean(errors.trailerUrl)}
                  aria-describedby={errors.trailerUrl ? `${trailerId}-err` : undefined}
                  {...register('trailerUrl')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.trailerUrl && (
                  <p id={`${trailerId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.trailerUrl.message}
                  </p>
                )}
              </div>

              <div className="sm:col-span-2 lg:col-span-4">
                <label htmlFor={synopsisId} className="mb-1 block text-sm font-medium">
                  Nội dung phim
                </label>
                <textarea
                  id={synopsisId}
                  rows={3}
                  {...register('synopsis')}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
              </div>
            </div>

            {genres.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-foreground">Thể loại</legend>
                <div className="flex flex-wrap gap-2">
                  {genres.map((genre) => {
                    const checked = selectedGenreIds.includes(genre.id);
                    return (
                      <label
                        key={genre.id}
                        className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md border px-3 py-1 text-xs font-medium ${
                          checked
                            ? 'border-primary bg-background text-primary'
                            : 'border-border bg-surface text-foreground'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleGenre(genre.id)}
                        />
                        <span>{genre.name}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}

            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saveMutation.isPending || !hasAuthContext}>
                {saveMutation.isPending ? 'Đang lưu…' : editingMovie ? 'Lưu thay đổi' : 'Tạo phim'}
              </Button>
              {editingMovie && (
                <Button type="button" variant="outline" onClick={cancelEdit}>
                  Hủy chỉnh sửa
                </Button>
              )}
            </div>
          </form>

          <div className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2">
            <div>
              <label htmlFor={filterSearchId} className="mb-1 block text-sm font-medium">
                Lọc theo tên phim
              </label>
              <input
                id={filterSearchId}
                type="search"
                value={filterSearch}
                onChange={(event) => {
                  setFilterSearch(event.target.value);
                  setPage(1);
                }}
                placeholder="Nhập từ khóa…"
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
              />
            </div>

            <div>
              <label htmlFor={filterStatusId} className="mb-1 block text-sm font-medium">
                Lọc trạng thái
              </label>
              <select
                id={filterStatusId}
                value={filterStatus}
                onChange={(event) => {
                  setFilterStatus(event.target.value);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
              >
                <option value="">Tất cả trạng thái</option>
                {ALL_MOVIE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {MOVIE_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {moviesQuery.isPending && <LoadingState label="Đang tải danh sách phim quản trị…" />}
          {moviesQuery.isError && (
            <ErrorState
              message={moviesQuery.error?.message || 'Không thể tải danh sách phim.'}
              onRetry={() => moviesQuery.refetch()}
            />
          )}
          {!moviesQuery.isPending && !moviesQuery.isError && movies.length === 0 && (
            <EmptyState
              title="Chưa có phim phù hợp"
              description="Hãy tạo phim mới hoặc thay đổi bộ lọc trạng thái."
            />
          )}
          {!moviesQuery.isPending && !moviesQuery.isError && movies.length > 0 && (
            <>
              <div
                role="region"
                aria-label="Bảng danh sách phim quản trị"
                tabIndex={0}
                className="overflow-x-auto rounded-lg border border-border bg-surface"
              >
                <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-background text-xs uppercase text-muted">
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Phim
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Thời lượng
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Trạng thái
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Thể loại
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {movies.map((movie) => (
                      <tr key={movie.id} className="border-b border-border last:border-b-0">
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground">{movie.title}</p>
                          <p className="font-mono text-xs text-muted">{movie.slug}</p>
                        </td>
                        <td className="px-4 py-3 text-foreground">{movie.durationMinutes} phút</td>
                        <td className="px-4 py-3">
                          <span className="rounded border border-border bg-background px-2 py-0.5 text-xs font-semibold text-foreground">
                            {MOVIE_STATUS_LABELS[movie.status] ?? movie.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted">
                          {(movie.genres ?? []).map((g) => g.name).join(', ') || '—'}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => startEdit(movie)}
                            >
                              Sửa
                            </Button>
                            {confirmDeleteId === movie.id ? (
                              <>
                                <Button
                                  type="button"
                                  disabled={deleteMutation.isPending || !hasAuthContext}
                                  onClick={() => {
                                    if (!hasAuthContext) return;
                                    deleteMutation.mutate({
                                      movieId: movie.id,
                                      token: accessToken,
                                      scope: cacheScope,
                                    });
                                  }}
                                >
                                  Xác nhận xóa
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  Hủy
                                </Button>
                              </>
                            ) : (
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => {
                                  if (!hasAuthContext) return;
                                  setConfirmDeleteId(movie.id);
                                }}
                              >
                                Xóa
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {meta.totalPages > 1 && (
                <nav
                  aria-label="Phân trang phim quản trị"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm"
                >
                  <p className="text-muted">
                    Trang {meta.page} / {meta.totalPages} · {meta.totalItems} phim
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={meta.page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      Trang trước
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={meta.page >= meta.totalPages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Trang sau
                    </Button>
                  </div>
                </nav>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
