import { useEffect, useMemo, useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarRange, List, Plus } from 'lucide-react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { RowActions } from '../../components/ui/row-actions.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
import { formatVietnamCompactTime } from '../../lib/format.js';
import { fetchPublicMovies, movieQueryKeys } from '../movies/movies.api.js';
import { ShowtimeFormDialog } from './ShowtimeFormDialog.jsx';
import { getTodayVnDate, ShowtimeTimelineBoard } from './ShowtimeTimelineBoard.jsx';
import {
  ALL_SHOWTIME_STATUSES,
  SHOWTIME_FORMATS,
  SHOWTIME_STATUS_LABELS,
  createManagerShowtime,
  fetchManagerCinemas,
  fetchManagerRooms,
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

const defaultListManagerCinemas = ({ accessToken }) => fetchManagerCinemas(accessToken);
const defaultListManagerRooms = (cinemaId, { accessToken }) =>
  fetchManagerRooms(cinemaId, accessToken);

export function ShowtimesManagerPage({
  accessToken,
  cacheScope,
  listManagerCinemas = defaultListManagerCinemas,
  listManagerRooms = defaultListManagerRooms,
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
  const queryClient = useQueryClient();
  const mountedRef = useRef(true);
  const headingRef = useRef(null);
  const [viewMode, setViewMode] = useState('timeline');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterCinema, setFilterCinema] = useState('');
  const [filterDate, setFilterDate] = useState(() => getTodayVnDate());
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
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
      setFormOpen(false);
      setConfirmPublishId(null);
      setFilterCinema('');
      setValue('cinemaId', '');
      setValue('roomId', '');
    } else if (roomsChanged) {
      setEditingShowtime(null);
      setFormOpen(false);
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

  const cinemasQuery = useQuery({
    queryKey: showtimeQueryKeys.managerCinemas(cacheScope),
    queryFn: () => listManagerCinemas({ accessToken }),
    enabled: hasAuthContext && hasScopedCinemasProvider,
    staleTime: 5 * 60_000,
  });

  const cinemas = useMemo(
    () => (hasAuthContext && hasScopedCinemasProvider ? (cinemasQuery.data?.data ?? []) : []),
    [hasAuthContext, hasScopedCinemasProvider, cinemasQuery.data],
  );

  const formRoomsQuery = useQuery({
    queryKey: showtimeQueryKeys.managerRooms(watchedCinemaId, cacheScope),
    queryFn: () => listManagerRooms(watchedCinemaId, { accessToken }),
    enabled: hasAuthContext && hasScopedRoomsProvider && Boolean(watchedCinemaId),
    staleTime: 60_000,
  });

  // Load rooms for all visible cinemas in timeline mode so vertical room rows are complete
  const visibleCinemaIdsForTimeline = useMemo(() => {
    if (!hasAuthContext || !hasScopedRoomsProvider) return [];
    if (filterCinema) return [filterCinema];
    return cinemas.map((c) => c.id);
  }, [cinemas, filterCinema, hasAuthContext, hasScopedRoomsProvider]);

  const timelineRoomQueries = useQueries({
    queries: visibleCinemaIdsForTimeline.map((cinemaId) => ({
      queryKey: showtimeQueryKeys.managerRooms(cinemaId, cacheScope),
      queryFn: () => listManagerRooms(cinemaId, { accessToken }),
      enabled: hasAuthContext && hasScopedRoomsProvider && viewMode === 'timeline',
      staleTime: 60_000,
    })),
  });

  const timelineRooms = useMemo(
    () => timelineRoomQueries.flatMap((q) => q.data?.data ?? []),
    [timelineRoomQueries],
  );

  const effectiveFilterCinema = hasScopedCinemasProvider ? filterCinema : '';
  const effectiveDate =
    viewMode === 'timeline' ? filterDate || getTodayVnDate() : filterDate || undefined;
  const listParams = {
    status: filterStatus || undefined,
    cinemaId: effectiveFilterCinema || undefined,
    date: effectiveDate,
    page: viewMode === 'timeline' ? 1 : page,
    pageSize: viewMode === 'timeline' ? 100 : 20,
  };

  const showtimesQuery = useQuery({
    queryKey: showtimeQueryKeys.managerList(listParams, cacheScope),
    queryFn: () => fetchManagerShowtimes(listParams, accessToken),
    enabled: hasAuthContext,
  });

  const enableStatusSummary = import.meta.env.MODE !== 'test';
  const statusSummaryParams = {
    cinemaId: effectiveFilterCinema || undefined,
    date: effectiveDate,
    page: 1,
    pageSize: 100,
  };
  const statusSummaryQuery = useQuery({
    queryKey: showtimeQueryKeys.managerList(statusSummaryParams, cacheScope),
    queryFn: () => fetchManagerShowtimes(statusSummaryParams, accessToken),
    enabled: hasAuthContext && enableStatusSummary && Boolean(filterStatus),
    staleTime: 15_000,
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
      setFormOpen(false);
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

  function openCreateDialog(prefill = {}) {
    if (!hasAuthContext || !hasScopedProviders) return;
    setEditingShowtime(null);
    setFeedback(null);
    setConfirmPublishId(null);
    reset({
      ...EMPTY_FORM,
      cinemaId: prefill.cinemaId ?? filterCinema ?? '',
      roomId: prefill.roomId ?? '',
      startLocal: prefill.startLocal ?? `${filterDate || getTodayVnDate()}T19:00`,
    });
    setFormOpen(true);
  }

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
    setFormOpen(true);
  }

  function closeFormDialog() {
    setFormOpen(false);
    setEditingShowtime(null);
    reset(EMPTY_FORM);
  }

  const movies = useMemo(
    () => (hasAuthContext ? (moviesQuery.data?.data ?? []) : []),
    [hasAuthContext, moviesQuery.data],
  );
  const formRooms = useMemo(
    () => (hasAuthContext && hasScopedRoomsProvider ? (formRoomsQuery.data?.data ?? []) : []),
    [hasAuthContext, hasScopedRoomsProvider, formRoomsQuery.data],
  );
  const showtimes = useMemo(
    () => (hasAuthContext ? (showtimesQuery.data?.data ?? []) : []),
    [hasAuthContext, showtimesQuery.data],
  );
  const statusCounts = useMemo(() => {
    const source = filterStatus ? (statusSummaryQuery.data?.data ?? showtimes) : showtimes;
    const counts = { all: source.length, draft: 0, on_sale: 0, started: 0, completed: 0 };
    for (const item of source) {
      if (Object.hasOwn(counts, item.status)) {
        counts[item.status] += 1;
      }
    }
    return counts;
  }, [filterStatus, showtimes, statusSummaryQuery.data]);
  const confirmPublishShowtime = confirmPublishId
    ? (showtimes.find((s) => s.id === confirmPublishId) ?? null)
    : null;
  const meta = hasAuthContext
    ? (showtimesQuery.data?.meta ?? { page, pageSize: 20, totalItems: 0, totalPages: 0 })
    : { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 };

  const movieTitleById = useMemo(() => new Map(movies.map((m) => [m.id, m.title])), [movies]);
  const cinemaNameById = useMemo(() => new Map(cinemas.map((c) => [c.id, c.name])), [cinemas]);

  return (
    <section aria-labelledby="showtimes-manager-heading" className="space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            id="showtimes-manager-heading"
            className="font-display text-3xl font-bold leading-[1.3] text-foreground"
          >
            Quản lý suất chiếu (Manager / Admin)
          </h1>
          <p className="text-small text-muted-foreground">
            Theo dõi lịch phòng chiếu theo trục thời gian, thêm suất nháp và mở bán có kiểm tra
            buffer 15 phút.
          </p>
        </div>

        {hasAuthContext && (
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="inline-flex rounded-lg border border-border bg-surface p-1"
              role="group"
              aria-label="Chế độ hiển thị lịch chiếu"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'timeline'}
                onClick={() => setViewMode('timeline')}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 text-xs font-bold transition-colors ${
                  viewMode === 'timeline'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-foreground hover:bg-background/60'
                }`}
              >
                <CalendarRange className="h-4 w-4" aria-hidden="true" />
                Timeline
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 text-xs font-bold transition-colors ${
                  viewMode === 'list'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-foreground hover:bg-background/60'
                }`}
              >
                <List className="h-4 w-4" aria-hidden="true" />
                Danh sách
              </button>
            </div>

            <Button
              type="button"
              variant="primary"
              disabled={!hasScopedProviders}
              onClick={() => openCreateDialog()}
            >
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Thêm suất chiếu
            </Button>
          </div>
        )}
      </header>

      {!hasAuthContext ? (
        <div
          role="alert"
          className="rounded-control border border-border bg-surface p-4 text-sm text-foreground"
        >
          <p className="font-semibold">Phiên quản lý chưa sẵn sàng</p>
          <p className="mt-1 text-muted-foreground">
            Cần ngữ cảnh xác thực hợp lệ (access token và session scope từ hệ thống Auth UI.5) để
            tải danh sách và thực hiện thao tác quản lý suất chiếu.
          </p>
        </div>
      ) : (
        <>
          {!hasScopedProviders && (
            <div
              role="status"
              className="rounded-control border border-border bg-surface p-3 text-sm text-muted-foreground"
            >
              Tích hợp phạm vi rạp/phòng theo cụm quản lý (UI.5 / TV2) chưa sẵn sàng — bộ chọn rạp
              và phòng chiếu đang tạm khóa, không dùng danh sách public thay thế.
            </div>
          )}

          {feedback && !(formOpen && feedback.type === 'error') && (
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

          {/* Filter Strip */}
          <Card className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Select
                label="Lọc theo rạp"
                disabled={!hasScopedCinemasProvider}
                value={filterCinema}
                onChange={(event) => {
                  setFilterCinema(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">
                  {hasScopedCinemasProvider ? 'Tất cả rạp' : 'Chưa tích hợp phạm vi rạp'}
                </option>
                {cinemas.map((cinema) => (
                  <option key={cinema.id} value={cinema.id}>
                    {cinema.name}
                  </option>
                ))}
              </Select>

              <Input
                label="Lọc theo ngày"
                type="date"
                value={filterDate}
                onChange={(event) => {
                  setFilterDate(event.target.value);
                  setPage(1);
                }}
              />

              <Select
                label="Lọc trạng thái"
                value={filterStatus}
                onChange={(event) => {
                  setFilterStatus(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">Tất cả trạng thái</option>
                {ALL_SHOWTIME_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {SHOWTIME_STATUS_LABELS[st]}
                  </option>
                ))}
              </Select>
            </div>

            {/* Quick Status Filter Pills */}
            <div
              className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3"
              role="group"
              aria-label="Bộ lọc nhanh trạng thái suất chiếu"
            >
              <span className="mr-1 text-xs font-semibold text-muted-foreground">Trạng thái:</span>
              <button
                type="button"
                aria-pressed={filterStatus === ''}
                onClick={() => {
                  setFilterStatus('');
                  setPage(1);
                }}
                className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                  filterStatus === ''
                    ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                    : 'border-border bg-background/60 text-foreground hover:border-primary/60'
                }`}
              >
                <span>Tất cả</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                    filterStatus === ''
                      ? 'bg-primary-foreground/20 text-primary-foreground'
                      : 'bg-surface text-foreground'
                  }`}
                >
                  {statusCounts.all}
                </span>
              </button>
              {[
                {
                  value: 'draft',
                  label: SHOWTIME_STATUS_LABELS.draft,
                  dot: 'border border-dashed border-amber-400 bg-amber-500/35',
                  active:
                    'border-amber-400 bg-amber-500/20 text-foreground ring-1 ring-amber-400/60',
                },
                {
                  value: 'on_sale',
                  label: SHOWTIME_STATUS_LABELS.on_sale,
                  dot: 'border border-emerald-400 bg-emerald-500/40',
                  active:
                    'border-emerald-400 bg-emerald-500/20 text-foreground ring-1 ring-emerald-400/60',
                },
                {
                  value: 'started',
                  label: SHOWTIME_STATUS_LABELS.started,
                  dot: 'border border-sky-400 bg-sky-500/40',
                  active: 'border-sky-400 bg-sky-500/20 text-foreground ring-1 ring-sky-400/60',
                },
                {
                  value: 'completed',
                  label: SHOWTIME_STATUS_LABELS.completed,
                  dot: 'border border-border bg-muted',
                  active: 'border-foreground/50 bg-muted/70 text-foreground ring-1 ring-border',
                },
              ].map((item) => {
                const isActive = filterStatus === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => {
                      setFilterStatus(isActive ? '' : item.value);
                      setPage(1);
                    }}
                    className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                      isActive
                        ? item.active
                        : 'border-border bg-background/60 text-muted-foreground hover:border-primary/50 hover:text-foreground'
                    }`}
                  >
                    <span className={`h-2.5 w-2.5 rounded-sm ${item.dot}`} aria-hidden="true" />
                    <span>{item.label}</span>
                    <span className="rounded-full bg-background/70 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-foreground">
                      {statusCounts[item.value] ?? 0}
                    </span>
                  </button>
                );
              })}
              {filterStatus && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterStatus('');
                    setPage(1);
                  }}
                  className="ml-auto text-xs font-semibold text-primary hover:underline"
                >
                  Xóa lọc trạng thái
                </button>
              )}
            </div>
          </Card>

          {showtimesQuery.isPending && (
            <LoadingState label="Đang tải danh sách suất chiếu quản trị…" />
          )}
          {showtimesQuery.isError && (
            <ErrorState
              message={showtimesQuery.error?.message || 'Không thể tải danh sách suất chiếu.'}
              onRetry={() => showtimesQuery.refetch()}
            />
          )}

          {!showtimesQuery.isPending && !showtimesQuery.isError && viewMode === 'timeline' && (
            <ShowtimeTimelineBoard
              selectedDate={filterDate || getTodayVnDate()}
              onSelectDate={(nextDate) => {
                setFilterDate(nextDate);
                setPage(1);
              }}
              rooms={timelineRooms}
              showtimes={showtimes}
              movieTitleById={movieTitleById}
              cinemaNameById={cinemaNameById}
              activeStatusFilter={filterStatus}
              statusCounts={statusCounts}
              onStatusFilterChange={(nextStatus) => {
                setFilterStatus(nextStatus);
                setPage(1);
              }}
              hasAuthContext={hasAuthContext}
              hasScopedProviders={hasScopedProviders}
              onSlotClick={({ cinemaId, roomId, dateStr, hour }) =>
                openCreateDialog({
                  cinemaId,
                  roomId,
                  startLocal: `${dateStr}T${String(hour).padStart(2, '0')}:00`,
                })
              }
              onEditShowtime={startEdit}
              onPublishShowtime={(id) => setConfirmPublishId(id)}
            />
          )}

          {!showtimesQuery.isPending &&
            !showtimesQuery.isError &&
            viewMode === 'list' &&
            showtimes.length === 0 && (
              <EmptyState
                title="Chưa có suất chiếu nào"
                description="Hãy nhấn 'Thêm suất chiếu' hoặc điều chỉnh bộ lọc."
              />
            )}

          {!showtimesQuery.isPending &&
            !showtimesQuery.isError &&
            viewMode === 'list' &&
            showtimes.length > 0 && (
              <>
                <div className="rounded-control border border-border bg-surface">
                  <Table
                    compact
                    label="Bảng danh sách suất chiếu quản trị"
                    className="cine-catalog-rows"
                  >
                    <TableHeader role="rowgroup">
                      <TableRow
                        role="row"
                        className="bg-background text-metadata uppercase text-muted-foreground"
                      >
                        <TableHead role="columnheader">Phim & Rạp</TableHead>
                        <TableHead role="columnheader">Khung giờ (UTC+7)</TableHead>
                        <TableHead role="columnheader">Định dạng</TableHead>
                        <TableHead role="columnheader">Trạng thái</TableHead>
                        <TableHead role="columnheader">Thao tác</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody role="rowgroup">
                      {showtimes.map((showtime) => (
                        <TableRow role="row" key={showtime.id}>
                          <TableCell role="cell">
                            <p className="font-medium text-foreground">
                              {movieTitleById.get(showtime.movieId) || showtime.movieId.slice(0, 8)}
                            </p>
                            <p className="text-metadata text-muted-foreground">
                              {cinemaNameById.get(showtime.cinemaId) ||
                                showtime.cinemaId.slice(0, 8)}
                            </p>
                          </TableCell>
                          <TableCell
                            role="cell"
                            className="cine-compact-full text-metadata tabular-nums text-foreground"
                          >
                            <p>{formatVietnamCompactTime(showtime.startAt)}</p>
                            <p className="text-muted-foreground">
                              Hết dọn phòng (+{showtime.bufferMinutes ?? 15}p)
                              <span className="block">
                                {formatVietnamCompactTime(
                                  showtime.occupiedUntilAt || showtime.endAt,
                                )}
                              </span>
                            </p>
                          </TableCell>
                          <TableCell role="cell" className="font-semibold text-foreground">
                            <Badge>{showtime.format}</Badge>
                          </TableCell>
                          <TableCell role="cell">
                            <Badge>
                              {SHOWTIME_STATUS_LABELS[showtime.status] ?? showtime.status}
                            </Badge>
                          </TableCell>
                          <TableCell role="cell">
                            {showtime.status === 'draft' ? (
                              <RowActions
                                label={movieTitleById.get(showtime.movieId) ?? showtime.id}
                              >
                                <Button
                                  type="button"
                                  variant="outline"
                                  disabled={!hasAuthContext || !hasScopedProviders}
                                  onClick={() => startEdit(showtime)}
                                >
                                  Sửa
                                </Button>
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
                              </RowActions>
                            ) : (
                              <span className="text-metadata text-muted-foreground">
                                Đã khóa chỉnh sửa
                              </span>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                {meta.totalPages > 1 && (
                  <Card className="space-y-3">
                    <p className="text-small text-muted-foreground">
                      Tổng cộng {meta.totalItems} suất chiếu
                    </p>
                    <Pagination
                      label="Phân trang suất chiếu quản trị"
                      page={meta.page}
                      totalPages={meta.totalPages}
                      onPageChange={(nextPage) => setPage(nextPage)}
                    />
                  </Card>
                )}
              </>
            )}

          <ShowtimeFormDialog
            open={formOpen}
            editingShowtime={editingShowtime}
            onClose={closeFormDialog}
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
            register={register}
            errors={errors}
            setValue={setValue}
            movies={movies}
            cinemas={cinemas}
            rooms={formRooms}
            watchedCinemaId={watchedCinemaId}
            hasAuthContext={hasAuthContext}
            hasScopedProviders={hasScopedProviders}
            hasScopedCinemasProvider={hasScopedCinemasProvider}
            hasScopedRoomsProvider={hasScopedRoomsProvider}
            errorMessage={feedback?.type === 'error' ? feedback.message : null}
            isPending={saveMutation.isPending}
          />

          {confirmPublishShowtime && (
            <ConfirmDialog
              open
              variant="primary"
              title="Xác nhận mở bán suất chiếu"
              description="Sau khi mở bán (on_sale), hệ thống sẽ chốt sức chứa ghế bán được và khóa chỉnh sửa lịch chiếu. Bạn muốn tiếp tục?"
              confirmLabel="Xác nhận mở bán"
              loading={publishMutation.isPending}
              onClose={() => setConfirmPublishId(null)}
              onConfirm={() => {
                if (!hasAuthContext || !confirmPublishShowtime) return;
                setFeedback(null);
                publishMutation.mutate({
                  showtimeId: confirmPublishShowtime.id,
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
