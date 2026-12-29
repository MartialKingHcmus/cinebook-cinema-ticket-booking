import { useId, useRef, useState } from 'react';
import { Armchair, Pencil, Plus, RefreshCw } from 'lucide-react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { RowActions } from '../../components/ui/row-actions.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Dialog } from '../../components/ui/overlay.jsx';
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
import { cinemaQueryKeys, listAdminCinemas } from '../cinemas/cinemas.api.js';
import { RoomDimensionField, SeatLayoutEditorPage } from '../seat-layout/index.js';
import { createRoom, listCinemaRooms, roomQueryKeys, updateRoom } from './rooms.api.js';

const FORMATS = ['2D', '3D', 'IMAX'];
const FORMAT_OPTIONS = FORMATS.map((fmt) => ({ value: fmt, label: fmt }));
const ENTITY_STATES = [
  { value: 'ACTIVE', label: 'Hoạt động' },
  { value: 'INACTIVE', label: 'Ngừng hoạt động' },
];
const STATUS_FILTER_OPTIONS = [{ value: '', label: 'Tất cả' }, ...ENTITY_STATES];

const roomInfoFields = {
  name: z
    .string()
    .trim()
    .min(1, 'Tên phòng không được trống')
    .max(150, 'Tên phòng tối đa 150 ký tự'),
  screenType: z.enum(['2D', '3D', 'IMAX']),
  supportedFormats: z.array(z.enum(['2D', '3D', 'IMAX'])).min(1, 'Chọn ít nhất 1 định dạng'),
};
const dimensions = z.coerce
  .number()
  .int('Nhập một số nguyên')
  .min(0, 'Tối thiểu 0')
  .max(50, 'Tối đa 50');
const formatRule = (data) => data.supportedFormats.includes(data.screenType);
const formatRuleError = {
  path: ['supportedFormats'],
  message: 'Định dạng hỗ trợ phải có loại màn hình chính.',
};
const createRoomSchema = z
  .object({
    ...roomInfoFields,
    totalRows: dimensions,
    totalCols: dimensions,
    status: z.enum(['ACTIVE', 'INACTIVE']),
  })
  .refine(formatRule, formatRuleError);
const updateRoomSchema = z.object(roomInfoFields).refine(formatRule, formatRuleError);
const DEFAULT_ROOM = {
  name: '',
  screenType: '2D',
  supportedFormats: ['2D'],
  totalRows: 6,
  totalCols: 10,
  status: 'ACTIVE',
};

function normalizedName(value) {
  return value
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

function RoomStatus({ status }) {
  return (
    <span
      className={
        'inline-flex items-center gap-1.5 text-small font-medium ' +
        (status === 'ACTIVE' ? 'text-success-foreground' : 'text-muted-foreground')
      }
    >
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      {ENTITY_STATES.find((item) => item.value === status)?.label ?? status}
    </span>
  );
}

function FormatChip({ format, primary }) {
  return (
    <span
      className={
        'inline-flex items-center rounded-small border px-2 py-1 text-xs font-semibold ' +
        (primary
          ? 'border-primary bg-secondary-background text-primary'
          : 'border-border bg-secondary-background text-secondary-foreground')
      }
    >
      {format}
    </span>
  );
}

function RoomGridPreview({ rows, cols }) {
  const id = useId();
  const r = Number(rows);
  const c = Number(cols);
  const valid =
    Number.isInteger(r) && Number.isInteger(c) && r >= 0 && c >= 0 && r <= 50 && c <= 50;
  return (
    <div className="space-y-2 rounded-control border border-border bg-background p-4">
      <div className="flex flex-wrap justify-between gap-2 text-small">
        <p className="font-semibold">Lưới ghế dự kiến</p>
        {valid && (
          <output className="font-semibold tabular-nums text-primary">{r * c} ô lưới</output>
        )}
      </div>
      {valid && r > 0 && c > 0 ? (
        <>
          <div className="mx-auto w-1/2 rounded-[50%] border-t-2 border-border-interactive pt-1 text-center text-small text-muted-foreground">
            Màn hình
          </div>
          <svg
            aria-hidden="true"
            viewBox={'0 0 ' + c * 20 + ' ' + r * 16}
            width={c * 20}
            height={r * 16}
            className="mx-auto max-h-36 max-w-full text-muted-foreground"
          >
            <defs>
              <pattern id={id} width="20" height="16" patternUnits="userSpaceOnUse">
                <rect
                  x="3"
                  y="3"
                  width="14"
                  height="10"
                  rx="2"
                  fill="none"
                  stroke="currentColor"
                  strokeDasharray="2 2"
                  opacity=".8"
                />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={'url(#' + id + ')'} />
          </svg>
        </>
      ) : (
        <p className="text-small text-muted-foreground">
          {valid ? 'Chưa khai báo kích thước lưới.' : 'Nhập số hàng và cột hợp lệ từ 0 đến 50.'}
        </p>
      )}
      <p className="text-small text-muted-foreground">
        Khai báo kích thước phòng không tự tạo ghế. Thêm và lưu ghế trong trình chỉnh sửa sơ đồ sau
        khi tạo phòng.
      </p>
    </div>
  );
}

function RoomFormDialog({ editor, cinemaName, busy, error, onClose, onSubmit, returnFocusRef }) {
  const room = editor.room;
  const form = useForm({
    resolver: zodResolver(room ? updateRoomSchema : createRoomSchema),
    defaultValues: room
      ? {
          name: room.name,
          screenType: room.screenType,
          supportedFormats: room.supportedFormats ?? [room.screenType],
        }
      : DEFAULT_ROOM,
  });
  const formats = form.watch('supportedFormats');
  const screenType = form.watch('screenType');
  const rows = form.watch('totalRows');
  const cols = form.watch('totalCols');
  const errors = form.formState.errors;

  function toggleFormat(format) {
    form.setValue(
      'supportedFormats',
      formats.includes(format) ? formats.filter((value) => value !== format) : [...formats, format],
      { shouldValidate: true },
    );
  }

  return (
    <Dialog
      open
      title={room ? 'Sửa thông tin phòng chiếu' : 'Thêm phòng chiếu mới'}
      busy={busy}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Hủy
          </Button>
          <Button type="submit" form="room-editor-form" loading={busy}>
            {busy ? 'Đang lưu…' : room ? 'Lưu thay đổi' : 'Tạo phòng chiếu'}
          </Button>
        </>
      }
    >
      <form
        id="room-editor-form"
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit(onSubmit)}
      >
        {error && (
          <p
            role="alert"
            className="rounded-control border border-destructive p-3 text-small text-destructive"
          >
            {error}
          </p>
        )}
        {cinemaName && (
          <p className="text-small text-muted-foreground">
            Rạp chiếu: <strong className="text-foreground">{cinemaName}</strong>
          </p>
        )}
        <Input
          id="room-name"
          label="Tên phòng"
          placeholder="Ví dụ: Phòng 01 - IMAX"
          error={errors.name?.message}
          {...form.register('name')}
        />
        <Select
          id="room-screen-type"
          label="Loại màn hình chính"
          options={FORMAT_OPTIONS}
          error={errors.screenType?.message}
          {...form.register('screenType', {
            onChange: (event) => {
              const value = event.target.value;
              const current = form.getValues('supportedFormats');
              if (!current.includes(value))
                form.setValue('supportedFormats', [...current, value], { shouldValidate: true });
            },
          })}
        />
        <fieldset className="space-y-2">
          <legend className="text-small font-bold">Định dạng hỗ trợ</legend>
          <div className="grid grid-cols-3 gap-2">
            {FORMATS.map((format) => (
              <Button
                key={format}
                type="button"
                variant={formats.includes(format) ? 'default' : 'outline'}
                aria-pressed={formats.includes(format)}
                onClick={() => toggleFormat(format)}
              >
                {format}
              </Button>
            ))}
          </div>
          <p className="text-small text-muted-foreground">
            Phải có định dạng màn hình chính ({screenType}).
          </p>
          {errors.supportedFormats && (
            <p role="alert" className="text-small text-destructive">
              Lỗi: {errors.supportedFormats.message}
            </p>
          )}
        </fieldset>
        {!room ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Controller
                name="totalRows"
                control={form.control}
                render={({ field }) => (
                  <RoomDimensionField
                    id="room-total-rows"
                    label="Số hàng"
                    error={errors.totalRows?.message}
                    disabled={busy}
                    {...field}
                  />
                )}
              />
              <Controller
                name="totalCols"
                control={form.control}
                render={({ field }) => (
                  <RoomDimensionField
                    id="room-total-cols"
                    label="Số cột"
                    error={errors.totalCols?.message}
                    disabled={busy}
                    {...field}
                  />
                )}
              />
            </div>
            <Select
              id="room-create-status"
              label="Trạng thái"
              options={ENTITY_STATES}
              {...form.register('status')}
            />
            <RoomGridPreview rows={rows} cols={cols} />
          </>
        ) : (
          <p className="rounded-control border border-border bg-background p-3 text-small text-muted-foreground">
            Lưới hiện tại: {room.totalRows} hàng × {room.totalCols} cột. Thay đổi kích thước và ghế
            trong mục Sơ đồ ghế.
          </p>
        )}
      </form>
    </Dialog>
  );
}

export function RoomsAdminPage({ cinemaId: propCinemaId, accessToken, onSelectRoom } = {}) {
  const queryClient = useQueryClient();
  const headingRef = useRef(null);
  const [selectedCinemaId, setSelectedCinemaId] = useState('');
  const [selectedRoom, setSelectedRoom] = useState(null);
  const [layoutState, setLayoutState] = useState({ dirty: false, saving: false });
  const [discardLayout, setDiscardLayout] = useState(false);
  const [pageState, setPageState] = useState({ cinemaId: propCinemaId ?? '', page: 1 });
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [formatFilter, setFormatFilter] = useState('');
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [editor, setEditor] = useState(null);
  const [editorError, setEditorError] = useState('');

  const cinemasQuery = useQuery({
    queryKey: cinemaQueryKeys.adminCinemas({ page: 1, pageSize: 100 }, accessToken),
    queryFn: ({ signal }) => listAdminCinemas({ page: 1, pageSize: 100 }, accessToken, { signal }),
    enabled: !propCinemaId,
  });
  const cinemaId = propCinemaId || selectedCinemaId;
  const page = pageState.cinemaId === cinemaId ? pageState.page : 1;
  const setPage = (next) => setPageState({ cinemaId, page: next });
  const roomsQuery = useQuery({
    queryKey: roomQueryKeys.byCinema(
      cinemaId,
      { page, pageSize: 50, status: statusFilter || undefined },
      accessToken,
    ),
    queryFn: () =>
      listCinemaRooms(
        cinemaId,
        { page, pageSize: 50, status: statusFilter || undefined },
        accessToken,
      ),
    enabled: Boolean(cinemaId),
  });

  const saveRoomMutation = useMutation({
    mutationFn: ({ target, values }) =>
      target.room
        ? updateRoom(target.room.id, values, accessToken)
        : createRoom(target.cinemaId, values, accessToken),
    onSuccess: (result, { target }) => {
      setEditorError('');
      setEditor(null);
      setFeedback(
        target.room
          ? 'Đã cập nhật thông tin phòng chiếu.'
          : 'Đã tạo phòng chiếu. Hãy cấu hình sơ đồ ghế nếu cần.',
      );
      queryClient.invalidateQueries({ queryKey: roomQueryKeys.all });
      if (target.room && result?.data?.id)
        setSelectedRoom((previous) =>
          previous?.id === target.room.id ? { ...previous, ...result.data } : previous,
        );
      if (!target.room && result?.data?.id) handleOpenSeatLayout(result.data);
    },
    onError: (err) => setEditorError(err.message),
  });
  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, status }) => updateRoom(id, { status }, accessToken),
    onSuccess: () => {
      setActionError('');
      setFeedback('Đã cập nhật trạng thái phòng chiếu.');
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: roomQueryKeys.all });
    },
    onError: (err) => {
      setActionError(err.message);
      setConfirmTarget(null);
    },
  });

  function handleOpenSeatLayout(room) {
    if (onSelectRoom) {
      onSelectRoom(room);
      return;
    }
    setLayoutState({ dirty: false, saving: false });
    setDiscardLayout(false);
    setSelectedRoom(room);
  }
  function closeLayout() {
    setSelectedRoom(null);
    setDiscardLayout(false);
    setLayoutState({ dirty: false, saving: false });
  }
  function requestCloseLayout() {
    if (layoutState.saving) return;
    if (layoutState.dirty) setDiscardLayout(true);
    else closeLayout();
  }
  function openEditor(room = null) {
    if (!cinemaId) return;
    setEditorError('');
    setActionError('');
    setFeedback('');
    setEditor({ room, cinemaId });
  }
  function closeEditor() {
    if (!saveRoomMutation.isPending) {
      setEditor(null);
      setEditorError('');
    }
  }
  function changeStatus(status) {
    setStatusFilter(status);
    setPage(1);
  }
  function clearFilters() {
    setSearch('');
    setFormatFilter('');
    changeStatus('');
  }

  const availableCinemas = cinemasQuery.data?.data ?? [];
  const cinemaSelectOptions = [
    { value: '', label: '-- Chọn rạp chiếu --' },
    ...availableCinemas.map((cinema) => ({ value: cinema.id, label: cinema.name })),
  ];
  const cinemaName = availableCinemas.find((cinema) => cinema.id === cinemaId)?.name;
  const rooms = roomsQuery.data?.data ?? [];
  const totalItems = roomsQuery.data?.meta?.totalItems ?? rooms.length;
  const totalPages = roomsQuery.data?.meta?.totalPages ?? 1;
  const term = normalizedName(search.trim());
  const filtered = rooms.filter(
    (room) =>
      (!term || normalizedName(room.name).includes(term)) &&
      (!formatFilter || (room.supportedFormats ?? [room.screenType]).includes(formatFilter)),
  );
  const hasFilters = Boolean(search || formatFilter || statusFilter);

  return (
    <section className="space-y-5" aria-labelledby="rooms-admin-heading">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <h1
            id="rooms-admin-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-heading-md font-bold text-foreground"
          >
            Quản lý phòng chiếu
          </h1>
          <p className="text-small text-muted-foreground">
            Cấu hình định dạng chiếu hỗ trợ, trạng thái hoạt động và sơ đồ ghế của từng phòng.
          </p>
          {cinemaId && !roomsQuery.isPending && !roomsQuery.isError && (
            <p className="text-small tabular-nums text-muted-foreground">
              <strong className="text-foreground">{totalItems}</strong> phòng{' '}
              {statusFilter ? 'trong trạng thái đã chọn' : 'chiếu'}
              {cinemaName ? ' · ' + cinemaName : ''}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="gap-2"
            disabled={!cinemaId || roomsQuery.isFetching}
            onClick={() => roomsQuery.refetch()}
          >
            <RefreshCw size={16} aria-hidden="true" /> Làm mới
          </Button>
          <Button
            type="button"
            className="gap-2"
            aria-haspopup="dialog"
            disabled={!cinemaId}
            onClick={() => openEditor()}
          >
            <Plus size={18} aria-hidden="true" /> Thêm phòng chiếu
          </Button>
        </div>
      </header>

      {!propCinemaId && (
        <Card className="space-y-3">
          <div className="max-w-md">
            <Select
              label="Chọn rạp chiếu"
              value={selectedCinemaId}
              options={cinemaSelectOptions}
              disabled={cinemasQuery.isLoading}
              onChange={(event) => {
                setSelectedCinemaId(event.target.value);
                setPageState({ cinemaId: event.target.value, page: 1 });
                setSearch('');
                setFormatFilter('');
                setStatusFilter('');
                setActionError('');
                setFeedback('');
              }}
            />
          </div>
          {cinemasQuery.isError && (
            <ErrorState
              message={cinemasQuery.error.message}
              onRetry={() => cinemasQuery.refetch()}
            />
          )}
        </Card>
      )}

      {!cinemaId ? (
        <Card>
          <EmptyState
            title="Chưa chọn rạp chiếu"
            description="Vui lòng chọn một rạp chiếu để quản lý phòng chiếu."
          />
        </Card>
      ) : (
        <>
          {actionError && (
            <p
              role="alert"
              className="rounded-control border border-destructive bg-surface p-3 text-small text-destructive"
            >
              {actionError}
            </p>
          )}
          {feedback && (
            <p
              role="status"
              className="rounded-control border border-success-foreground bg-surface p-3 text-small text-success-foreground"
            >
              {feedback}
            </p>
          )}
          <Card className="space-y-4">
            <div
              className="flex flex-wrap items-center gap-1 border-b border-border"
              role="group"
              aria-label="Lọc phòng theo trạng thái"
            >
              {STATUS_FILTER_OPTIONS.map((status) => (
                <button
                  key={status.value}
                  type="button"
                  aria-pressed={statusFilter === status.value}
                  onClick={() => changeStatus(status.value)}
                  className={
                    'min-h-11 border-b-2 px-3 text-small font-semibold transition-colors ' +
                    (statusFilter === status.value
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted-foreground hover:text-foreground')
                  }
                >
                  {status.label}
                </button>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
              <Input
                label="Tìm tên phòng"
                type="search"
                placeholder="Nhập tên phòng…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Select
                label="Định dạng hỗ trợ"
                value={formatFilter}
                options={[{ value: '', label: 'Tất cả định dạng' }, ...FORMAT_OPTIONS]}
                onChange={(event) => setFormatFilter(event.target.value)}
              />
            </div>
            {totalPages > 1 && (
              <p className="text-small text-muted-foreground">
                Tìm kiếm tên và định dạng áp dụng cho các phòng ở trang hiện tại. Trạng thái lọc
                trực tiếp từ máy chủ.
              </p>
            )}
          </Card>

          {roomsQuery.isLoading ? (
            <LoadingState label="Đang tải danh sách phòng…" />
          ) : roomsQuery.isError ? (
            <ErrorState message={roomsQuery.error.message} onRetry={() => roomsQuery.refetch()} />
          ) : filtered.length === 0 ? (
            <Card className="space-y-3">
              <EmptyState
                title={hasFilters ? 'Không tìm thấy phòng chiếu' : 'Chưa có phòng chiếu'}
                description={
                  hasFilters
                    ? 'Thử tên phòng, định dạng hoặc trạng thái khác.'
                    : 'Hãy tạo phòng chiếu mới cho rạp này.'
                }
              />
              <div className="flex justify-center">
                {hasFilters ? (
                  <Button variant="outline" onClick={clearFilters}>
                    Xóa bộ lọc
                  </Button>
                ) : (
                  <Button onClick={() => openEditor()}>Thêm phòng chiếu</Button>
                )}
              </div>
            </Card>
          ) : (
            <div className="overflow-hidden rounded-control border border-border bg-surface">
              <Table compact label="Danh sách phòng chiếu" className="cine-catalog-rows">
                <TableCaption className="sr-only">Danh sách phòng chiếu của rạp</TableCaption>
                <TableHeader role="rowgroup" className="bg-background text-muted-foreground">
                  <TableRow role="row">
                    <TableHead role="columnheader">Phòng chiếu</TableHead>
                    <TableHead role="columnheader">Màn hình &amp; định dạng</TableHead>
                    <TableHead role="columnheader">Hàng × Cột</TableHead>
                    <TableHead role="columnheader" className="text-right">
                      Thao tác
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody role="rowgroup">
                  {filtered.map((room) => (
                    <TableRow
                      role="row"
                      key={room.id}
                      className="transition-colors hover:bg-surface-hover"
                    >
                      <TableCell role="cell" className="lg:w-[30%]">
                        <p className="font-semibold wrap-anywhere">{room.name}</p>
                        <RoomStatus status={room.status} />
                      </TableCell>
                      <TableCell role="cell" className="space-y-1">
                        <p className="text-small text-muted-foreground">Định dạng</p>
                        <div className="flex flex-wrap gap-1">
                          {(room.supportedFormats ?? [room.screenType]).map((format) => (
                            <FormatChip
                              key={format}
                              format={format}
                              primary={format === room.screenType}
                            />
                          ))}
                        </div>
                      </TableCell>
                      <TableCell role="cell" className="tabular-nums">
                        <p className="text-small text-muted-foreground cine-compact-only">
                          Hàng × Cột
                        </p>
                        <p className="font-semibold">
                          {room.totalRows ?? 0} × {room.totalCols ?? 0}
                        </p>
                        <p className="text-small text-muted-foreground">
                          Phiên bản v{room.layoutVersion ?? 1}
                        </p>
                      </TableCell>
                      <TableCell role="cell">
                        <RowActions label={room.name}>
                          <Button
                            type="button"
                            variant="secondary"
                            className="gap-2"
                            aria-haspopup="dialog"
                            onClick={() => handleOpenSeatLayout(room)}
                          >
                            <Armchair size={16} aria-hidden="true" /> Sơ đồ ghế
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            className="gap-1.5"
                            aria-label={'Sửa thông tin ' + room.name}
                            aria-haspopup="dialog"
                            onClick={() => openEditor(room)}
                          >
                            <Pencil size={16} aria-hidden="true" />{' '}
                            <span className="cine-compact-only">Sửa thông tin</span>
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={toggleStatusMutation.isPending}
                            onClick={() =>
                              setConfirmTarget({
                                id: room.id,
                                name: room.name,
                                nextStatus: room.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                              })
                            }
                          >
                            {room.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                          </Button>
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {hasFilters && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3 text-small text-muted-foreground">
                  <span aria-live="polite">
                    {filtered.length} / {rooms.length} phòng trên trang này
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-primary"
                    onClick={clearFilters}
                  >
                    Xóa bộ lọc
                  </Button>
                </div>
              )}
            </div>
          )}
          {totalPages > 1 && (
            <Pagination
              label="Phân trang phòng chiếu"
              page={page}
              totalPages={totalPages}
              onPageChange={setPage}
              disabled={roomsQuery.isFetching}
            />
          )}
        </>
      )}

      {editor && (
        <RoomFormDialog
          key={editor.room?.id ?? 'create'}
          editor={editor}
          cinemaName={cinemaName}
          busy={saveRoomMutation.isPending}
          error={editorError}
          onClose={closeEditor}
          returnFocusRef={headingRef}
          onSubmit={(values) => {
            if (!saveRoomMutation.isPending) {
              setEditorError('');
              saveRoomMutation.mutate({ target: editor, values });
            }
          }}
        />
      )}

      {!onSelectRoom && selectedRoom && (
        <Dialog
          open
          fullScreen
          hideHeader
          title={'Sơ đồ ghế · ' + selectedRoom.name}
          busy={layoutState.saving}
          onClose={requestCloseLayout}
          returnFocusRef={headingRef}
        >
          <div className="flex min-h-full flex-col lg:h-full">
            <SeatLayoutEditorPage
              roomId={selectedRoom.id}
              designer
              roomName={selectedRoom.name}
              roomStatus={selectedRoom.status}
              screenType={selectedRoom.screenType}
              onClose={requestCloseLayout}
              onEditRoomInfo={() => openEditor(selectedRoom)}
              accessToken={accessToken}
              onEditStateChange={setLayoutState}
              onSaved={() => queryClient.invalidateQueries({ queryKey: roomQueryKeys.all })}
            />
          </div>
        </Dialog>
      )}

      {discardLayout && (
        <ConfirmDialog
          open
          title="Bỏ thay đổi sơ đồ ghế?"
          description="Bản nháp chưa lưu. Nếu đóng ngay, các thay đổi này sẽ bị mất."
          confirmLabel="Bỏ thay đổi"
          cancelLabel="Tiếp tục chỉnh sửa"
          onClose={() => setDiscardLayout(false)}
          onConfirm={closeLayout}
        />
      )}

      {confirmTarget && (
        <ConfirmDialog
          open
          onClose={() => {
            if (!toggleStatusMutation.isPending) setConfirmTarget(null);
          }}
          onConfirm={() => {
            if (!confirmTarget || toggleStatusMutation.isPending) return;
            toggleStatusMutation.mutate({ id: confirmTarget.id, status: confirmTarget.nextStatus });
          }}
          loading={toggleStatusMutation.isPending}
          variant={confirmTarget.nextStatus === 'INACTIVE' ? 'destructive' : 'primary'}
          title={
            confirmTarget.nextStatus === 'INACTIVE'
              ? 'Xác nhận vô hiệu hóa phòng'
              : 'Xác nhận kích hoạt phòng'
          }
          description={
            'Chuyển phòng "' +
            confirmTarget.name +
            '" sang trạng thái ' +
            (ENTITY_STATES.find((item) => item.value === confirmTarget.nextStatus)?.label ??
              confirmTarget.nextStatus) +
            '?'
          }
          confirmLabel={confirmTarget.nextStatus === 'INACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
        />
      )}
    </section>
  );
}
