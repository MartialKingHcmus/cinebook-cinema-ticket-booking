import { MovieStatusBadge } from './MovieStatusBadge.jsx';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Image, Plus, X } from 'lucide-react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import {
  MovieAgeRatingField,
  MovieDurationField,
  MovieReleaseDateField,
  MovieStatusDropdown,
} from './MovieEditorControls.jsx';
import { validMovieDate } from './movie-editor-date.js';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { RowActions } from '../../components/ui/row-actions.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Input, Textarea } from '../../components/ui/fields.jsx';
import {
  dropdownControlClass,
  dropdownTextClass,
  dropdownArrowClass,
  dropdownMenuClass,
  dropdownOptionClass,
} from './movie-dropdown-styles.js';
import { Dialog } from '../../components/ui/overlay.jsx';
import { MovieTrailer } from './MovieTrailer.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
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

const MOVIE_STATUS_OPTIONS = ALL_MOVIE_STATUSES.map((value) => ({
  value,
  label: MOVIE_STATUS_LABELS[value],
}));
const MOVIE_STATUS_FILTER_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái' },
  ...MOVIE_STATUS_OPTIONS,
];

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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

const optionalPosterUrl = z
  .string()
  .trim()
  .refine((val) => {
    if (!val) return true;
    if (/^\/images\/posters\/[a-z0-9][a-z0-9_-]*\.(?:svg|png|jpe?g|webp)$/i.test(val)) return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL poster phải là http/https hợp lệ hoặc đường dẫn nội bộ /images/posters/*.');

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
    .refine((val) => !val || validMovieDate(val), 'Ngày khởi chiếu phải hợp lệ (ngày/tháng/năm).')
    .optional()
    .default(''),
  director: z.string().trim().max(200, 'Tên đạo diễn tối đa 200 ký tự.').optional().default(''),
  castText: z.string().optional().default(''),
  posterUrl: optionalPosterUrl.optional().default(''),
  backdropUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (value) =>
        !value ||
        validPreviewUrl(value) ||
        /^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:avif|gif|jpe?g|png|webp)$/i.test(value),
      'Dùng URL HTTP(S) hoặc đường dẫn ảnh nội bộ hợp lệ.',
    )
    .optional()
    .default(''),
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
  backdropUrl: '',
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
    backdropUrl: values.backdropUrl || null,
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

function validPreviewUrl(value) {
  if (!value?.trim()) return false;
  return optionalHttpUrl.safeParse(value).success;
}

function normalizeGenreQuery(value) {
  return value
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

function MovieGenrePicker({ genres, selectedIds, toggleGenre, loading, failed, onRetry }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef(null);
  const unavailable = loading || failed || selectedIds.length >= 20;
  const available = genres.filter((genre) => !selectedIds.includes(genre.id));
  const matches = available.filter((genre) =>
    normalizeGenreQuery(genre.name).includes(normalizeGenreQuery(query.trim())),
  );
  const expanded = open && !unavailable;
  const activeOption = matches[active];

  useEffect(() => {
    if (expanded && activeOption) {
      document
        .getElementById('admin-genre-option-' + activeOption.id)
        ?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [expanded, activeOption]);

  function choose(genre) {
    if (!genre || unavailable || !available.some((item) => item.id === genre.id)) return;
    toggleGenre(genre.id);
    setQuery('');
    setActive(-1);
    setOpen(false);
  }

  return (
    <div className="relative min-w-0 space-y-1">
      <label htmlFor="admin-movie-genre" className="block text-small font-bold">
        Thể loại
      </label>
      <div className="relative">
        <div className={dropdownControlClass}>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 pl-3">
            {genres
              .filter((genre) => selectedIds.includes(genre.id))
              .map((genre) => (
                <button
                  key={genre.id}
                  type="button"
                  aria-label={'Bỏ thể loại ' + genre.name}
                  onClick={() => toggleGenre(genre.id)}
                  className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-control bg-secondary-background px-2 text-small text-secondary-foreground hover:bg-surface-hover"
                >
                  <span className="wrap-anywhere">{genre.name}</span>
                  <X size={14} aria-hidden="true" className="shrink-0" />
                </button>
              ))}
            <input
              ref={inputRef}
              id="admin-movie-genre"
              type="text"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={expanded}
              aria-controls={expanded ? 'admin-movie-genre-options' : undefined}
              aria-activedescendant={
                expanded && activeOption ? 'admin-genre-option-' + activeOption.id : undefined
              }
              autoComplete="off"
              value={query}
              disabled={unavailable}
              placeholder={
                loading
                  ? 'Đang tải…'
                  : failed
                    ? 'Không tải được thể loại'
                    : selectedIds.length >= 20
                      ? 'Tối đa 20 thể loại'
                      : selectedIds.length
                        ? 'Thêm…'
                        : 'Tìm hoặc chọn thể loại'
              }
              className={dropdownTextClass + ' min-w-24 px-0! py-2'}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onBlur={() => {
                setOpen(false);
                setActive(-1);
              }}
              onChange={(event) => {
                setQuery(event.target.value);
                setOpen(true);
                setActive(-1);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape' && expanded) {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                  setActive(-1);
                } else if (event.key === 'Enter' && (expanded || query)) {
                  event.preventDefault();
                  choose(activeOption ?? matches[0]);
                } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  setOpen(true);
                  if (matches.length) {
                    setActive((index) =>
                      event.key === 'ArrowDown'
                        ? (index + 1) % matches.length
                        : index <= 0
                          ? matches.length - 1
                          : index - 1,
                    );
                  }
                }
              }}
            />
          </div>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Danh sách thể loại"
            aria-expanded={expanded}
            disabled={unavailable}
            className={dropdownArrowClass}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              inputRef.current?.focus();
              setOpen(!expanded);
              setActive(-1);
            }}
          >
            <ChevronDown size={16} aria-hidden="true" className={expanded ? 'rotate-180' : ''} />
          </button>
        </div>
        {expanded && (
          <div
            id="admin-movie-genre-options"
            role="listbox"
            aria-label="Thể loại có sẵn"
            className={dropdownMenuClass}
            onMouseDown={(event) => event.preventDefault()}
          >
            {matches.map((genre, index) => (
              <button
                key={genre.id}
                id={'admin-genre-option-' + genre.id}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={active === index}
                className={dropdownOptionClass}
                onClick={() => choose(genre)}
              >
                {genre.name}
              </button>
            ))}
            {!matches.length && (
              <p className="p-2 text-small text-muted-foreground">Không có thể loại phù hợp.</p>
            )}
          </div>
        )}
      </div>
      {failed && (
        <Button type="button" variant="ghost" onClick={onRetry}>
          Tải lại thể loại
        </Button>
      )}
    </div>
  );
}

function MovieArtworkPreview({ url, poster = false }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setFailed(false);
      const source = url?.trim() ?? '';
      const valid = poster
        ? validPreviewUrl(source)
        : movieFormSchema.shape.backdropUrl.safeParse(source).success;
      setSrc(valid ? source : '');
    }, 400);
    return () => clearTimeout(timer);
  }, [url, poster]);
  const label = poster ? 'Poster' : 'Ảnh nền';
  return (
    <div
      className={
        'relative grid w-full place-items-center overflow-hidden rounded-control border border-dashed border-border-interactive bg-background/60 text-muted-foreground ' +
        (poster ? 'aspect-[2/3]' : 'aspect-video')
      }
    >
      {src && src === url?.trim() && !failed ? (
        <img
          src={src}
          alt={'Xem trước ' + (poster ? 'poster' : 'ảnh nền')}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <div className="grid justify-items-center gap-1 px-2 text-center text-[13px] leading-[1.55]">
          <Image size={24} strokeWidth={1.5} className="mb-1" aria-hidden="true" />
          <span>{label}</span>
          <span>
            {failed && src === url?.trim() ? 'Không tải được ảnh' : poster ? '2:3' : '16:9'}
          </span>
        </div>
      )}
    </div>
  );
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
  const queryClient = useQueryClient();
  const mountedRef = useRef(true);
  const headingRef = useRef(null);
  const slugDetailsRef = useRef(null);
  const slugCustomizedRef = useRef(false);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterSearch, setFilterSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editingMovie, setEditingMovie] = useState(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [discardEditor, setDiscardEditor] = useState(false);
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
    control,
    handleSubmit,
    reset,
    setValue,
    getValues,
    watch,
    formState: { errors, isDirty },
  } = useForm({
    resolver: zodResolver(movieFormSchema),
    defaultValues: EMPTY_FORM,
  });

  const initialGenreIds = (editingMovie?.genres ?? []).map((genre) => genre.id);
  const genresChanged =
    selectedGenreIds.length !== initialGenreIds.length ||
    selectedGenreIds.some((id) => !initialGenreIds.includes(id));
  useEffect(() => {
    if (errors.slug && slugDetailsRef.current) slugDetailsRef.current.open = true;
  }, [errors.slug]);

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
      setEditorOpen(false);
      setDiscardEditor(false);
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
    setEditorOpen(true);
    setDiscardEditor(false);
    slugCustomizedRef.current = false;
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
      backdropUrl: movie.backdropUrl || '',
      trailerUrl: movie.trailerUrl || '',
      synopsis: movie.synopsis || '',
    });
  }

  function cancelEdit() {
    if (saveMutation.isPending) return;
    setEditorOpen(false);
    setDiscardEditor(false);
    slugCustomizedRef.current = false;
    setEditingMovie(null);
    setSelectedGenreIds([]);
    setFeedback(null);
    reset(EMPTY_FORM);
  }

  function requestCancelEdit() {
    if (saveMutation.isPending) return;
    if (isDirty || genresChanged) setDiscardEditor(true);
    else cancelEdit();
  }

  function openCreate() {
    cancelEdit();
    setConfirmDeleteId(null);
    setEditorOpen(true);
  }

  function toggleGenre(genreId) {
    setSelectedGenreIds((prev) =>
      prev.includes(genreId) ? prev.filter((id) => id !== genreId) : [...prev, genreId],
    );
  }

  const genres = hasAuthContext ? (genresQuery.data?.data ?? []) : [];
  const movies = hasAuthContext ? (moviesQuery.data?.data ?? []) : [];
  const confirmDeleteMovie = confirmDeleteId
    ? (movies.find((m) => m.id === confirmDeleteId) ?? null)
    : null;
  const meta = hasAuthContext
    ? (moviesQuery.data?.meta ?? { page, pageSize: 20, totalItems: 0, totalPages: 0 })
    : { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 };

  return (
    <section aria-labelledby="movies-admin-heading" className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            id="movies-admin-heading"
            className="text-heading-md font-bold text-foreground"
          >
            Quản lý phim (Admin)
          </h1>
          <p className="text-small text-muted-foreground">
            Tạo, cập nhật trạng thái hiển thị/ẩn và gán thể loại cho phim. Phim đã có suất chiếu sẽ
            được bảo vệ thời lượng và lịch sử theo chính sách hệ thống.
          </p>
        </div>
        {hasAuthContext && (
          <Button type="button" onClick={openCreate} className="gap-2" aria-haspopup="dialog">
            <Plus size={18} aria-hidden="true" /> Thêm phim mới
          </Button>
        )}
      </header>

      {!hasAuthContext ? (
        <div
          role="alert"
          className="rounded-control border border-border bg-surface p-4 text-sm text-foreground"
        >
          <p className="font-semibold">Phiên quản trị chưa sẵn sàng</p>
          <p className="mt-1 text-muted-foreground">
            Cần ngữ cảnh xác thực hợp lệ (access token và session scope từ hệ thống Auth UI.5) để
            tải danh sách và thực hiện thao tác quản lý phim.
          </p>
        </div>
      ) : (
        <>
          {feedback && !editorOpen && (
            <div
              role={feedback.type === 'error' ? 'alert' : 'status'}
              className={`rounded-control border p-3 text-sm font-medium ${
                feedback.type === 'error'
                  ? 'border-destructive bg-surface text-destructive'
                  : 'border-success-foreground bg-surface text-success-foreground'
              }`}
            >
              {feedback.message}
            </div>
          )}

          {editorOpen && (
            <Dialog
              open
              formPanel
              busy={saveMutation.isPending}
              title={editingMovie ? `Chỉnh sửa phim: ${editingMovie.title}` : 'Thêm phim mới'}
              onClose={requestCancelEdit}
              returnFocusRef={headingRef}
              footer={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-[50.8px] bg-transparent px-5 py-3 text-base font-semibold leading-[1.55]"
                    onClick={requestCancelEdit}
                    disabled={saveMutation.isPending}
                  >
                    Hủy
                  </Button>
                  <Button
                    type="submit"
                    form="admin-movie-editor"
                    className="min-h-[50.8px] px-5 py-3 text-base font-semibold leading-[1.55]"
                    loading={saveMutation.isPending}
                    disabled={!hasAuthContext}
                  >
                    {saveMutation.isPending
                      ? 'Đang lưu…'
                      : editingMovie
                        ? 'Lưu thay đổi'
                        : 'Tạo phim'}
                  </Button>
                </>
              }
            >
              <form
                id="admin-movie-editor"
                onSubmit={handleSubmit((values) => {
                  if (!hasAuthContext || saveMutation.isPending) return;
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
                className="space-y-5"
              >
                {!editingMovie && <h2 className="sr-only">Thêm phim mới</h2>}
                {feedback?.type === 'error' && (
                  <p
                    role="alert"
                    className="rounded-control border border-destructive p-3 text-sm text-destructive"
                  >
                    {feedback.message}
                  </p>
                )}
                <section className="space-y-3" aria-labelledby="movie-info-heading">
                  <h3 id="movie-info-heading" className="font-semibold text-foreground">
                    Thông tin phim
                  </h3>
                  <div className="grid gap-4 md:grid-cols-[1.08fr_1fr]">
                    <Input
                      id="admin-movie-title"
                      label={
                        <>
                          Tên phim{' '}
                          <span
                            aria-hidden="true"
                            className="ml-1 text-destructive after:content-['*']"
                          />
                        </>
                      }
                      type="text"
                      required
                      maxLength={200}
                      placeholder="Ví dụ: Hành trình phương Nam"
                      error={errors.title?.message}
                      {...register('title', {
                        onChange: (event) => {
                          if (!editingMovie && !slugCustomizedRef.current)
                            setValue('slug', slugifyTitle(event.target.value), {
                              shouldDirty: true,
                              shouldValidate: Boolean(errors.slug),
                            });
                        },
                        onBlur: () => {
                          if (!editingMovie && !getValues('slug') && !slugCustomizedRef.current)
                            setValue('slug', slugifyTitle(getValues('title')), {
                              shouldDirty: true,
                              shouldValidate: true,
                            });
                        },
                      })}
                    />
                    <MovieGenrePicker
                      genres={[
                        ...new Map(
                          [...(editingMovie?.genres ?? []), ...genres].map((genre) => [
                            genre.id,
                            genre,
                          ]),
                        ).values(),
                      ]}
                      selectedIds={selectedGenreIds}
                      toggleGenre={toggleGenre}
                      loading={genresQuery.isPending}
                      failed={genresQuery.isError}
                      onRetry={() => genresQuery.refetch()}
                    />
                  </div>
                  <div className="grid gap-4 min-[380px]:grid-cols-2 lg:grid-cols-[1fr_1fr_1.1fr_1.1fr]">
                    <Controller
                      name="durationMinutes"
                      control={control}
                      render={({ field, fieldState }) => (
                        <MovieDurationField field={field} error={fieldState.error?.message} />
                      )}
                    />
                    <Controller
                      name="ageRating"
                      control={control}
                      render={({ field, fieldState }) => (
                        <MovieAgeRatingField field={field} error={fieldState.error?.message} />
                      )}
                    />
                    <div className="max-sm:col-span-full">
                      <Controller
                        name="status"
                        control={control}
                        render={({ field, fieldState }) => (
                          <MovieStatusDropdown
                            id="admin-movie-status"
                            label="Trạng thái"
                            required
                            value={field.value}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                            controlRef={field.ref}
                            options={MOVIE_STATUS_OPTIONS}
                            error={fieldState.error?.message}
                          />
                        )}
                      />
                    </div>
                    <div className="max-sm:col-span-full">
                      <Controller
                        name="releaseDate"
                        control={control}
                        render={({ field, fieldState }) => (
                          <MovieReleaseDateField field={field} error={fieldState.error?.message} />
                        )}
                      />
                    </div>
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    <Input
                      id="admin-movie-directors"
                      label="Đạo diễn"
                      type="text"
                      description="Nếu nhiều đạo diễn, ngăn cách bằng dấu phẩy."
                      placeholder="Ví dụ: Victor Vũ"
                      error={errors.director?.message}
                      {...register('director')}
                    />
                    <Input
                      id="admin-movie-cast"
                      label="Diễn viên"
                      type="text"
                      description="Ngăn cách bằng dấu phẩy."
                      placeholder="Ví dụ: Hồng Đào, Steven Nguyễn"
                      {...register('castText')}
                    />
                  </div>
                  <Textarea
                    id="admin-movie-synopsis"
                    label="Tóm tắt phim"
                    rows={2}
                    placeholder="Nhập nội dung tóm tắt phim…"
                    error={errors.synopsis?.message}
                    {...register('synopsis')}
                  />
                  <details
                    ref={slugDetailsRef}
                    className="rounded-control border border-border bg-background px-3 py-2"
                  >
                    <summary className="cursor-pointer text-small font-semibold text-muted-foreground">
                      Slug{' '}
                      <span className="ml-1 font-normal">
                        {watch('slug') || 'sẽ tự tạo từ tên phim'}
                      </span>
                    </summary>
                    <div className="mt-2">
                      <Input
                        id="admin-movie-slug"
                        label={
                          <>
                            Slug{' '}
                            <span
                              aria-hidden="true"
                              className="ml-1 text-destructive after:content-['*']"
                            />
                          </>
                        }
                        type="text"
                        required
                        description="Tự tạo từ tên phim, có thể chỉnh sửa."
                        error={errors.slug?.message}
                        {...register('slug', {
                          onChange: () => {
                            slugCustomizedRef.current = true;
                          },
                        })}
                      />
                    </div>
                  </details>
                </section>
                <section
                  className="border-t border-border pt-3"
                  aria-labelledby="movie-media-heading"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-1">
                    <h3
                      id="movie-media-heading"
                      className="text-base leading-[1.55] font-semibold text-foreground"
                    >
                      Hình ảnh và trailer
                    </h3>
                    <span className="text-[13px] leading-[1.55] text-muted-foreground">
                      Không bắt buộc · Dùng liên kết HTTP(S)
                    </span>
                  </div>
                  <div className="grid items-start gap-4 md:grid-cols-[10rem_minmax(0,1fr)_15rem]">
                    <div className="grid min-w-0 gap-2 [&>div]:space-y-1.5 [&_label]:text-base [&_label]:leading-[1.55] [&_label]:font-semibold [&_input]:h-11 [&_input]:px-3.5 [&_input]:py-0 md:col-start-2 md:row-start-1">
                      <Input
                        id="admin-movie-poster"
                        label="Đường dẫn ảnh poster"
                        type="url"
                        placeholder="https://example.com/poster.jpg"
                        error={errors.posterUrl?.message}
                        {...register('posterUrl')}
                      />
                      <Input
                        id="admin-movie-backdrop"
                        label="Đường dẫn ảnh nền"
                        inputMode="url"
                        placeholder="https://… hoặc /backdrops/…"
                        error={errors.backdropUrl?.message}
                        {...register('backdropUrl')}
                      />
                      <Input
                        id="admin-movie-trailer"
                        label="Đường dẫn trailer"
                        type="url"
                        placeholder="https://www.youtube.com/watch?v=…"
                        error={errors.trailerUrl?.message}
                        {...register('trailerUrl')}
                      />
                    </div>
                    <div className="grid grid-cols-[1fr_1.6fr] items-start gap-3 md:contents">
                      <div className="min-w-0 md:col-start-1 md:row-start-1">
                        <MovieArtworkPreview poster url={watch('posterUrl')} />
                      </div>
                      <div className="grid min-w-0 gap-3 md:col-start-3 md:row-start-1 md:h-full md:content-between">
                        <MovieArtworkPreview url={watch('backdropUrl')} />
                        {validPreviewUrl(watch('trailerUrl')) ? (
                          <div className="[&>button]:w-full [&>a]:w-full [&>button]:min-h-11 [&>a]:min-h-11 [&>button]:bg-transparent [&>a]:bg-transparent [&>button]:px-3 [&>a]:px-3 [&>button]:text-base [&>a]:text-base [&>button]:font-semibold [&>a]:font-semibold">
                            <MovieTrailer
                              title={watch('title') || 'phim'}
                              trailerUrl={watch('trailerUrl').trim()}
                              preview
                            />
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            disabled
                            className="w-full min-h-[50.8px] bg-transparent px-5 py-3 text-base font-semibold leading-[1.55] disabled:border-border disabled:bg-transparent disabled:text-muted-foreground"
                          >
                            Xem thử trailer
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </section>
              </form>
            </Dialog>
          )}

          {discardEditor && (
            <ConfirmDialog
              open
              title="Bỏ thay đổi chưa lưu?"
              description="Nếu đóng biểu mẫu, bạn sẽ mất các thay đổi vừa nhập."
              cancelLabel="Tiếp tục chỉnh sửa"
              confirmLabel="Bỏ thay đổi"
              onClose={() => setDiscardEditor(false)}
              onConfirm={cancelEdit}
            />
          )}

          <Card className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Lọc theo tên phim"
              type="search"
              value={filterSearch}
              onChange={(event) => {
                setFilterSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Nhập từ khóa…"
            />

            <MovieStatusDropdown
              id="admin-movie-status-filter"
              label="Lọc trạng thái"
              value={filterStatus}
              options={MOVIE_STATUS_FILTER_OPTIONS}
              onChange={(value) => {
                setFilterStatus(value);
                setPage(1);
              }}
            />
          </Card>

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
              <div className="rounded-control border border-border bg-surface">
                <Table label="Bảng danh sách phim quản trị" role="table" compact>
                  <TableHeader role="rowgroup">
                    <TableRow
                      role="row"
                      className="bg-background text-metadata uppercase text-muted-foreground"
                    >
                      <TableHead role="columnheader">Phim</TableHead>
                      <TableHead role="columnheader">Thời lượng</TableHead>
                      <TableHead role="columnheader">Trạng thái</TableHead>
                      <TableHead role="columnheader">Thể loại</TableHead>
                      <TableHead role="columnheader">Thao tác</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody role="rowgroup">
                    {movies.map((movie) => (
                      <TableRow role="row" key={movie.id}>
                        <TableCell role="cell">
                          <div className="flex items-center gap-3">
                            {movie.posterUrl && (
                              <img
                                src={movie.posterUrl}
                                alt=""
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-16 w-11 shrink-0 rounded-control bg-secondary-background object-cover"
                                onError={(event) => {
                                  event.currentTarget.hidden = true;
                                }}
                              />
                            )}
                            <div className="min-w-0">
                              <p className="font-medium text-foreground">{movie.title}</p>
                              <p className="font-mono text-metadata text-muted-foreground">
                                {movie.slug}
                              </p>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell role="cell" className="text-foreground">
                          {movie.durationMinutes} phút
                        </TableCell>
                        <TableCell role="cell">
                          <MovieStatusBadge status={movie.status} />
                        </TableCell>
                        <TableCell role="cell" className="text-metadata text-muted-foreground">
                          {(movie.genres ?? []).map((g) => g.name).join(', ') || '—'}
                        </TableCell>
                        <TableCell role="cell">
                          <RowActions label={movie.title}>
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => startEdit(movie)}
                            >
                              Sửa
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              onClick={() => {
                                if (!hasAuthContext) return;
                                setConfirmDeleteId(movie.id);
                              }}
                            >
                              Xóa
                            </Button>
                          </RowActions>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {meta.totalPages > 1 && (
                <Card className="space-y-3">
                  <p className="text-small text-muted-foreground">
                    Tổng cộng {meta.totalItems} phim
                  </p>
                  <Pagination
                    label="Phân trang phim quản trị"
                    page={meta.page}
                    totalPages={meta.totalPages}
                    onPageChange={(nextPage) => setPage(nextPage)}
                  />
                </Card>
              )}
            </>
          )}

          {confirmDeleteMovie && (
            <ConfirmDialog
              open
              title="Xác nhận xóa phim"
              description={`Bạn có chắc muốn xóa phim "${confirmDeleteMovie.title}"? Chỉ phim đang ẩn (hidden) và chưa có suất chiếu mới xóa được.`}
              confirmLabel="Xác nhận xóa"
              loading={deleteMutation.isPending}
              disabled={!hasAuthContext}
              returnFocusRef={headingRef}
              onClose={() => setConfirmDeleteId(null)}
              onConfirm={() => {
                if (!hasAuthContext) return;
                deleteMutation.mutate({
                  movieId: confirmDeleteMovie.id,
                  token: accessToken,
                  scope: cacheScope,
                });
              }}
            />
          )}
        </>
      )}
    </section>
  );
}
