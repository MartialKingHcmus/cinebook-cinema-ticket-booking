import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import { fetchPublicMovies, movieQueryKeys } from '../movies/movies.api.js';
import {
  ALL_SHOWTIME_STATUSES,
  SHOWTIME_FORMATS,
  SHOWTIME_STATUS_LABELS,
  createManagerShowtime,
  fetchManagerShowtimes,
  hasValidShowtimeAuthContext,
  normalizeAuthCacheScope,
  patchManagerShowtime,
  publishManagerShowtime,
  showtimeQueryKeys,
} from './showtimes.api.js';

const LOCAL_DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

const showtimeFormSchema = z.object({
  movieId: z.string().min(1, 'Vui lòng chọn phim.'),
  cinemaId: z.string().min(1, 'Vui lòng chọn rạp chiếu.'),
  roomId: z.string().min(1, 'Vui lòng chọn phòng chiếu.'),
  format: z.enum(SHOWTIME_FORMATS),
  startLocal: z
    .string()
    .trim()
    .regex(LOCAL_DATETIME_REGEX, 'Vui lòng nhập thời điểm bắt đầu hợp lệ (giờ Việt Nam).'),
});

function toVietnamRfc3339(localDateTime) {
  const trimmed = String(localDateTime || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}:00+07:00`;
  }
  return `${trimmed}+07:00`;
}

function toVietnamLocalInput(isoString) {
  if (!isoString) return '';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const get = (type) => parts.find((p) => p.type === type)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

function mapManagerErrorMessage(error, fallback) {
  switch (error?.code) {
    case 'SHOWTIME_OVERLAP':
      return 'Phòng chiếu đã có lịch trùng (gồm 15 phút buffer dọn phòng).';
    case 'SHOWTIME_NOT_SELLABLE':
      return 'Suất chiếu chưa đủ điều kiện mở bán (kiểm tra giờ bắt đầu, layout ghế ACTIVE/COUPLE và bảng giá hiệu lực).';
    case 'MOVIE_NOT_PUBLIC':
      return 'Phim đang ẩn nên không thể mở bán suất chiếu.';
    case 'SHOWTIME_LOCKED':
      return 'Suất chiếu đã có ghế/đặt chỗ tham chiếu nên không thể sửa.';
    case 'ROOM_FORMAT_UNSUPPORTED':
      return 'Phòng chiếu không hỗ trợ định dạng đã chọn.';
    case 'ROOM_CINEMA_MISMATCH':
      return 'Phòng chiếu không thuộc rạp đã chọn.';
    case 'DEPENDENCY_UNAVAILABLE':
      return 'Dịch vụ tích hợp chưa sẵn sàng. Vui lòng thử lại sau.';
    default:
      return error?.message || fallback;
  }
}

const EMPTY_FORM = {
  movieId: '',
  cinemaId: '',
  roomId: '',
  format: '2D',
  startLocal: '',
};

/**
 * Manager Showtimes management screen (feature-owned UI, DEFERRED UI.5/UI.6 wiring).
 *
 * Integration contract — provider & authorization transition invariant:
 * - `listManagerCinemas` / `listManagerRooms` function identity is NOT authorization identity.
 * - Whenever assigned-cluster or authorization scope changes, the caller MUST advance `cacheScope`
 *   (or include a scope revision in `cacheScope`) so the session-keyed wrapper remounts, isolates
 *   React Query cache, and clears all stale scoped options/edit/publish state.
 * - Removing or swapping a provider within the same session clears local edit/publish/room state
 *   and fails closed without falling back to unscoped public endpoints.
 */
export function ShowtimesManagerPage({
  accessToken,
  cacheScope,
  listManagerCinemas,
  listManagerRooms,
} = {}) {
  const hasAuthContext = hasValidShowtimeAuthContext(accessToken, cacheScope);
  const sessionKey = hasAuthContext ? normalizeAuthCacheScope(cacheScope) : 'unauthenticated';

  return (
    <ShowtimesManagerPageContent
      key={sessionKey}
      accessToken={hasAuthContext ? accessToken : undefined}
      cacheScope={hasAuthContext ? cacheScope : undefined}
      hasAuthContext={hasAuthContext}
      listManagerCinemas={listManagerCinemas}
      listManagerRooms={listManagerRooms}
    />
  );
}

function ShowtimesManagerPageContent({
  accessToken,
  cacheScope,
  hasAuthContext,
  listManagerCinemas,
  listManagerRooms,
}) {
  const movieIdField = useId();
  const cinemaIdField = useId();
  const roomIdField = useId();
  const formatField = useId();
  const startField = useId();
  const filterStatusId = useId();
  const filterCinemaId = useId();
  const filterDateId = useId();

  const queryClient = useQueryClient();
  const mountedRef = useRef(true);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterCinema, setFilterCinema] = useState('');
  const [filterDate, setFilterDate] = useState('');
  const [page, setPage] = useState(1);
  const [editingShowtime, setEditingShowtime] = useState(null);
  const [confirmPublishId, setConfirmPublishId] = useState(null);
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
    control,
    reset,
    setValue,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(showtimeFormSchema),
    defaultValues: EMPTY_FORM,
  });

  const watchedCinemaId = useWatch({ control, name: 'cinemaId' });

  const hasScopedCinemasProvider = typeof listManagerCinemas === 'function';
  const hasScopedRoomsProvider = typeof listManagerRooms === 'function';
  const hasScopedProviders = hasScopedCinemasProvider && hasScopedRoomsProvider;

  const prevProvidersRef = useRef({ listManagerCinemas, listManagerRooms });
  useEffect(() => {
    const prev = prevProvidersRef.current;
    const cinemasChanged = prev.listManagerCinemas !== listManagerCinemas;
    const roomsChanged = prev.listManagerRooms !== listManagerRooms;
    prevProvidersRef.current = { listManagerCinemas, listManagerRooms };

    if (!cinemasChanged && !roomsChanged) return;
    if (cinemasChanged || !hasScopedProviders) {
      setEditingShowtime(null);
      setConfirmPublishId(null);
      setFilterCinema('');
      setValue('cinemaId', '');
      setValue('roomId', '');
    } else if (roomsChanged) {
      setEditingShowtime(null);
      setConfirmPublishId(null);
      setValue('roomId', '');
    }
  }, [hasScopedProviders, listManagerCinemas, listManagerRooms, setValue]);

  const moviesQuery = useQuery({
    queryKey: movieQueryKeys.list({ page: 1, pageSize: 100 }),
    queryFn: () => fetchPublicMovies({ page: 1, pageSize: 100 }),
    enabled: hasAuthContext,
    staleTime: 60_000,
  });

  // DEFERRED (UI.5 Auth & TV2 scope handoff): require injected authenticated cluster-scoped
  // listManagerCinemas/listManagerRooms once TV1/TV2 expose them. Never fall back to
  // unscoped public lists in Manager selectors.
  const cinemasQuery = useQuery({
    queryKey: showtimeQueryKeys.managerCinemas(cacheScope),
    queryFn: () => listManagerCinemas({ accessToken }),
    enabled: hasAuthContext && hasScopedCinemasProvider,
    staleTime: 5 * 60_000,
  });

  const roomsQuery = useQuery({
    queryKey: showtimeQueryKeys.managerRooms(watchedCinemaId, cacheScope),
    queryFn: () => listManagerRooms(watchedCinemaId, { accessToken }),
    enabled: hasAuthContext && hasScopedRoomsProvider && Boolean(watchedCinemaId),
    staleTime: 60_000,
  });

  const effectiveFilterCinema = hasScopedCinemasProvider ? filterCinema : '';
  const listParams = {
    status: filterStatus || undefined,
    cinemaId: effectiveFilterCinema || undefined,
    date: filterDate || undefined,
    page,
    pageSize: 20,
  };

  const showtimesQuery = useQuery({
    queryKey: showtimeQueryKeys.managerList(listParams, cacheScope),
    queryFn: () => fetchManagerShowtimes(listParams, accessToken),
    enabled: hasAuthContext,
  });

  const saveMutation = useMutation({
    mutationFn: ({ values, showtimeId, token, scope, scopedReady }) => {
      if (!hasValidShowtimeAuthContext(token, scope)) {
        throw new Error('Phiên quản lý không hợp lệ hoặc chưa sẵn sàng.');
      }
      if (!scopedReady) {
        throw new Error('Nguồn danh sách rạp/phòng theo cụm quản lý chưa sẵn sàng.');
      }
      const payload = {
        movieId: values.movieId,
        cinemaId: values.cinemaId,
        roomId: values.roomId,
        format: values.format,
        startAt: toVietnamRfc3339(values.startLocal),
      };
      return showtimeId
        ? patchManagerShowtime(showtimeId, payload, token)
        : createManagerShowtime(payload, token);
    },
    onSuccess: (_data, variables) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'success',
        message: variables.showtimeId ? 'Đã cập nhật suất chiếu nháp.' : 'Đã tạo suất chiếu nháp.',
      });
      setEditingShowtime(null);
      reset(EMPTY_FORM);
      queryClient.invalidateQueries({ queryKey: ['tv3', 'showtimes'] });
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        message: mapManagerErrorMessage(error, 'Không thể lưu suất chiếu.'),
      });
    },
  });

  const publishMutation = useMutation({
    mutationFn: ({ showtimeId, token, scope }) => {
      if (!hasValidShowtimeAuthContext(token, scope)) {
        throw new Error('Phiên quản lý không hợp lệ hoặc chưa sẵn sàng.');
      }
      return publishManagerShowtime(showtimeId, token);
    },
    onSuccess: () => {
      if (!mountedRef.current) return;
      setFeedback({ type: 'success', message: 'Đã mở bán suất chiếu thành công.' });
      setConfirmPublishId(null);
      queryClient.invalidateQueries({ queryKey: ['tv3', 'showtimes'] });
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        message: mapManagerErrorMessage(error, 'Không thể mở bán suất chiếu.'),
      });
      setConfirmPublishId(null);
    },
  });

  function startEdit(showtime) {
    if (!hasAuthContext || !hasScopedProviders) return;
    setEditingShowtime(showtime);
    setFeedback(null);
    setConfirmPublishId(null);
    reset({
      movieId: showtime.movieId,
      cinemaId: showtime.cinemaId,
      roomId: showtime.roomId,
      format: showtime.format,
      startLocal: toVietnamLocalInput(showtime.startAt),
    });
  }

  function cancelEdit() {
    setEditingShowtime(null);
    setFeedback(null);
    reset(EMPTY_FORM);
  }

  const movies = useMemo(
    () => (hasAuthContext ? (moviesQuery.data?.data ?? []) : []),
    [hasAuthContext, moviesQuery.data],
  );
  const cinemas = useMemo(
    () => (hasAuthContext && hasScopedCinemasProvider ? (cinemasQuery.data?.data ?? []) : []),
    [hasAuthContext, hasScopedCinemasProvider, cinemasQuery.data],
  );
  const rooms = useMemo(
    () => (hasAuthContext && hasScopedRoomsProvider ? (roomsQuery.data?.data ?? []) : []),
    [hasAuthContext, hasScopedRoomsProvider, roomsQuery.data],
  );
  const showtimes = hasAuthContext ? (showtimesQuery.data?.data ?? []) : [];
  const meta = hasAuthContext
    ? (showtimesQuery.data?.meta ?? { page, pageSize: 20, totalItems: 0, totalPages: 0 })
    : { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 };

  const movieTitleById = useMemo(() => new Map(movies.map((m) => [m.id, m.title])), [movies]);
  const cinemaNameById = useMemo(() => new Map(cinemas.map((c) => [c.id, c.name])), [cinemas]);

  return (
    <section aria-labelledby="showtimes-manager-heading" className="space-y-6">
      <header className="space-y-1">
        <h1 id="showtimes-manager-heading" className="text-2xl font-bold text-foreground">
          Quản lý suất chiếu (Manager / Admin)
        </h1>
        <p className="text-sm text-muted">
          Tạo suất nháp (draft), chỉnh sửa lịch chiếu có kiểm tra buffer 15 phút và mở bán (publish)
          trong phạm vi cụm rạp được phân quyền.
        </p>
      </header>

      {!hasAuthContext ? (
        <div
          role="alert"
          className="rounded-lg border border-border bg-surface p-4 text-sm text-foreground"
        >
          <p className="font-semibold">Phiên quản lý chưa sẵn sàng</p>
          <p className="mt-1 text-muted">
            Cần ngữ cảnh xác thực hợp lệ (access token và session scope từ hệ thống Auth UI.5) để
            tải danh sách và thực hiện thao tác quản lý suất chiếu.
          </p>
        </div>
      ) : (
        <>
          {!hasScopedProviders && (
            <div
              role="status"
              className="rounded-lg border border-border bg-surface p-3 text-sm text-muted"
            >
              Tích hợp phạm vi rạp/phòng theo cụm quản lý (UI.5 / TV2) chưa sẵn sàng — bộ chọn rạp
              và phòng chiếu đang tạm khóa, không dùng danh sách public thay thế.
            </div>
          )}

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
              if (!hasAuthContext || !hasScopedProviders) return;
              setFeedback(null);
              saveMutation.mutate({
                values,
                showtimeId: editingShowtime?.id ?? null,
                token: accessToken,
                scope: cacheScope,
                scopedReady: hasScopedProviders,
              });
            })}
            noValidate
            className="space-y-4 rounded-lg border border-border bg-surface p-4"
          >
            <h2 className="text-base font-semibold text-foreground">
              {editingShowtime ? 'Chỉnh sửa suất chiếu nháp' : 'Tạo suất chiếu nháp mới'}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label htmlFor={movieIdField} className="mb-1 block text-sm font-medium">
                  Phim
                </label>
                <select
                  id={movieIdField}
                  aria-invalid={Boolean(errors.movieId)}
                  aria-describedby={errors.movieId ? `${movieIdField}-err` : undefined}
                  {...register('movieId')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                >
                  <option value="">Chọn phim</option>
                  {movies.map((movie) => (
                    <option key={movie.id} value={movie.id}>
                      {movie.title} ({movie.durationMinutes}p)
                    </option>
                  ))}
                </select>
                {errors.movieId && (
                  <p id={`${movieIdField}-err`} className="mt-1 text-xs text-destructive">
                    {errors.movieId.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={cinemaIdField} className="mb-1 block text-sm font-medium">
                  Rạp chiếu
                </label>
                <select
                  id={cinemaIdField}
                  disabled={!hasScopedCinemasProvider}
                  aria-invalid={Boolean(errors.cinemaId)}
                  aria-describedby={errors.cinemaId ? `${cinemaIdField}-err` : undefined}
                  {...register('cinemaId', {
                    onChange: () => setValue('roomId', ''),
                  })}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground disabled:opacity-60"
                >
                  <option value="">
                    {hasScopedCinemasProvider ? 'Chọn rạp' : 'Chưa tích hợp phạm vi rạp'}
                  </option>
                  {cinemas.map((cinema) => (
                    <option key={cinema.id} value={cinema.id}>
                      {cinema.name}
                    </option>
                  ))}
                </select>
                {errors.cinemaId && (
                  <p id={`${cinemaIdField}-err`} className="mt-1 text-xs text-destructive">
                    {errors.cinemaId.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={roomIdField} className="mb-1 block text-sm font-medium">
                  Phòng chiếu
                </label>
                <select
                  id={roomIdField}
                  disabled={!hasScopedRoomsProvider || !watchedCinemaId}
                  aria-invalid={Boolean(errors.roomId)}
                  aria-describedby={errors.roomId ? `${roomIdField}-err` : undefined}
                  {...register('roomId')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground disabled:opacity-60"
                >
                  <option value="">
                    {!hasScopedRoomsProvider
                      ? 'Chưa tích hợp phạm vi phòng'
                      : watchedCinemaId
                        ? 'Chọn phòng'
                        : 'Chọn rạp trước'}
                  </option>
                  {rooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name} ({(room.supportedFormats ?? []).join('/')})
                    </option>
                  ))}
                </select>
                {errors.roomId && (
                  <p id={`${roomIdField}-err`} className="mt-1 text-xs text-destructive">
                    {errors.roomId.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={formatField} className="mb-1 block text-sm font-medium">
                  Định dạng
                </label>
                <select
                  id={formatField}
                  {...register('format')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                >
                  {SHOWTIME_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor={startField} className="mb-1 block text-sm font-medium">
                  Giờ bắt đầu (UTC+7)
                </label>
                <input
                  id={startField}
                  type="datetime-local"
                  aria-invalid={Boolean(errors.startLocal)}
                  aria-describedby={errors.startLocal ? `${startField}-err` : undefined}
                  {...register('startLocal')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.startLocal && (
                  <p id={`${startField}-err`} className="mt-1 text-xs text-destructive">
                    {errors.startLocal.message}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={saveMutation.isPending || !hasAuthContext || !hasScopedProviders}
              >
                {saveMutation.isPending
                  ? 'Đang lưu…'
                  : editingShowtime
                    ? 'Lưu suất chiếu'
                    : 'Tạo suất nháp'}
              </Button>
              {editingShowtime && (
                <Button type="button" variant="outline" onClick={cancelEdit}>
                  Hủy chỉnh sửa
                </Button>
              )}
            </div>
          </form>

          <div className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-surface p-4 sm:grid-cols-3">
            <div>
              <label htmlFor={filterCinemaId} className="mb-1 block text-sm font-medium">
                Lọc theo rạp
              </label>
              <select
                id={filterCinemaId}
                disabled={!hasScopedCinemasProvider}
                value={filterCinema}
                onChange={(event) => {
                  setFilterCinema(event.target.value);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground disabled:opacity-60"
              >
                <option value="">
                  {hasScopedCinemasProvider ? 'Tất cả rạp' : 'Chưa tích hợp phạm vi rạp'}
                </option>
                {cinemas.map((cinema) => (
                  <option key={cinema.id} value={cinema.id}>
                    {cinema.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={filterDateId} className="mb-1 block text-sm font-medium">
                Lọc theo ngày
              </label>
              <input
                id={filterDateId}
                type="date"
                value={filterDate}
                onChange={(event) => {
                  setFilterDate(event.target.value);
                  setPage(1);
                }}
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
                {ALL_SHOWTIME_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {SHOWTIME_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {showtimesQuery.isPending && (
            <LoadingState label="Đang tải danh sách suất chiếu quản trị…" />
          )}
          {showtimesQuery.isError && (
            <ErrorState
              message={showtimesQuery.error?.message || 'Không thể tải danh sách suất chiếu.'}
              onRetry={() => showtimesQuery.refetch()}
            />
          )}
          {!showtimesQuery.isPending && !showtimesQuery.isError && showtimes.length === 0 && (
            <EmptyState
              title="Chưa có suất chiếu nào"
              description="Hãy tạo suất chiếu nháp mới hoặc điều chỉnh bộ lọc."
            />
          )}
          {!showtimesQuery.isPending && !showtimesQuery.isError && showtimes.length > 0 && (
            <>
              <div
                role="region"
                aria-label="Bảng danh sách suất chiếu quản trị"
                tabIndex={0}
                className="overflow-x-auto rounded-lg border border-border bg-surface"
              >
                <table className="w-full min-w-[780px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-background text-xs uppercase text-muted">
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Phim & Rạp
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Khung giờ (UTC+7)
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Định dạng
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Trạng thái
                      </th>
                      <th scope="col" className="px-4 py-3 font-semibold">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {showtimes.map((showtime) => (
                      <tr key={showtime.id} className="border-b border-border last:border-b-0">
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground">
                            {movieTitleById.get(showtime.movieId) || showtime.movieId.slice(0, 8)}
                          </p>
                          <p className="text-xs text-muted">
                            {cinemaNameById.get(showtime.cinemaId) || showtime.cinemaId.slice(0, 8)}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-xs text-foreground">
                          <p>{formatVietnamTime(showtime.startAt)}</p>
                          <p className="text-muted">
                            Hết dọn phòng (+{showtime.bufferMinutes ?? 15}p):{' '}
                            {formatVietnamTime(showtime.occupiedUntilAt || showtime.endAt)}
                          </p>
                        </td>
                        <td className="px-4 py-3 font-semibold text-foreground">
                          {showtime.format}
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded border border-border bg-background px-2 py-0.5 text-xs font-semibold text-foreground">
                            {SHOWTIME_STATUS_LABELS[showtime.status] ?? showtime.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {showtime.status === 'draft' ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                disabled={!hasAuthContext || !hasScopedProviders}
                                onClick={() => startEdit(showtime)}
                              >
                                Sửa
                              </Button>
                              {confirmPublishId === showtime.id ? (
                                <>
                                  <Button
                                    type="button"
                                    disabled={publishMutation.isPending || !hasAuthContext}
                                    onClick={() => {
                                      if (!hasAuthContext) return;
                                      publishMutation.mutate({
                                        showtimeId: showtime.id,
                                        token: accessToken,
                                        scope: cacheScope,
                                      });
                                    }}
                                  >
                                    Xác nhận mở bán
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => setConfirmPublishId(null)}
                                  >
                                    Hủy
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  type="button"
                                  disabled={!hasAuthContext}
                                  onClick={() => {
                                    if (!hasAuthContext) return;
                                    setConfirmPublishId(showtime.id);
                                  }}
                                >
                                  Mở bán
                                </Button>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-muted">Đã khóa chỉnh sửa</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {meta.totalPages > 1 && (
                <nav
                  aria-label="Phân trang suất chiếu quản trị"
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
