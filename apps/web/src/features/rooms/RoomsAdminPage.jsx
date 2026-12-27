import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Checkbox, Input, Select } from '../../components/ui/fields.jsx';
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
import { SeatLayoutEditorPage } from '../seat-layout/SeatLayoutEditorPage.jsx';
import { createRoom, listCinemaRooms, roomQueryKeys, updateRoom } from './rooms.api.js';

const FORMATS = ['2D', '3D', 'IMAX'];

const FORMAT_OPTIONS = FORMATS.map((fmt) => ({ value: fmt, label: fmt }));
const STATUS_FILTER_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'ACTIVE', label: 'ACTIVE' },
  { value: 'INACTIVE', label: 'INACTIVE' },
];

const createRoomSchema = z
  .object({
    name: z.string().trim().min(1, 'Tên phòng không được trống').max(150),
    screenType: z.enum(['2D', '3D', 'IMAX']),
    supportedFormats: z.array(z.enum(['2D', '3D', 'IMAX'])).min(1, 'Chọn ít nhất 1 định dạng'),
  })
  .refine((data) => data.supportedFormats.includes(data.screenType), {
    path: ['supportedFormats'],
    message: 'supportedFormats phải chứa screenType.',
  });

function statusBadgeClass(status) {
  return status === 'ACTIVE'
    ? 'border border-success-foreground bg-surface text-success-foreground'
    : 'border border-border bg-background text-muted-foreground';
}

export function RoomsAdminPage({ cinemaId: propCinemaId, accessToken, onSelectRoom } = {}) {
  const queryClient = useQueryClient();
  const [selectedCinemaId, setSelectedCinemaId] = useState('');
  const [selectedRoom, setSelectedRoom] = useState(null);
  const [pageState, setPageState] = useState({ cinemaId: propCinemaId ?? '', page: 1 });
  const [statusFilter, setStatusFilter] = useState('');
  const [actionError, setActionError] = useState('');
  const [confirmTarget, setConfirmTarget] = useState(null);

  const cinemasQuery = useQuery({
    queryKey: cinemaQueryKeys.adminCinemas({ page: 1, pageSize: 100 }, accessToken),
    queryFn: ({ signal }) => listAdminCinemas({ page: 1, pageSize: 100 }, accessToken, { signal }),
    enabled: !propCinemaId,
  });

  const cinemaId = propCinemaId || selectedCinemaId;
  const page = pageState.cinemaId === cinemaId ? pageState.page : 1;
  const setPage = (next) =>
    setPageState((prev) => {
      const current = prev.cinemaId === cinemaId ? prev.page : 1;
      const resolved = typeof next === 'function' ? next(current) : next;
      return { cinemaId, page: resolved };
    });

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

  const form = useForm({
    resolver: zodResolver(createRoomSchema),
    defaultValues: { name: '', screenType: '2D', supportedFormats: ['2D'] },
  });

  const currentFormats = form.watch('supportedFormats');

  const createRoomMutation = useMutation({
    mutationFn: (values) => createRoom(cinemaId, values, accessToken),
    onSuccess: () => {
      setActionError('');
      form.reset({ name: '', screenType: '2D', supportedFormats: ['2D'] });
      queryClient.invalidateQueries({ queryKey: roomQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, status }) => updateRoom(id, { status }, accessToken),
    onSuccess: () => {
      setActionError('');
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: roomQueryKeys.all });
    },
    onError: (err) => {
      setActionError(err.message);
      setConfirmTarget(null);
    },
  });

  function toggleFormat(format) {
    const next = currentFormats.includes(format)
      ? currentFormats.filter((f) => f !== format)
      : [...currentFormats, format];
    form.setValue('supportedFormats', next, { shouldValidate: true });
  }

  function handleOpenSeatLayout(room) {
    if (onSelectRoom) {
      onSelectRoom(room);
      return;
    }
    setSelectedRoom(room);
  }

  const availableCinemas = cinemasQuery.data?.data ?? [];
  const cinemaSelectOptions = [
    { value: '', label: '-- Chọn rạp chiếu --' },
    ...availableCinemas.map((cinema) => ({ value: cinema.id, label: cinema.name })),
  ];

  const rooms = roomsQuery.data?.data ?? [];
  const totalPages = roomsQuery.data?.meta?.totalPages ?? 1;

  return (
    <div className="space-y-6">
      <Card className="min-w-0 space-y-5 p-5">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-heading-md font-bold text-foreground">
              Quản lý Phòng chiếu (<span className="tabular-nums">{rooms.length}</span>)
            </h1>
            <p className="text-small text-muted-foreground">
              Cấu hình định dạng chiếu hỗ trợ, trạng thái hoạt động và sơ đồ ghế của từng phòng.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {!propCinemaId && (
              <Select
                label="Chọn rạp chiếu"
                value={selectedCinemaId}
                options={cinemaSelectOptions}
                disabled={cinemasQuery.isLoading}
                onChange={(e) => {
                  setSelectedCinemaId(e.target.value);
                  setSelectedRoom(null);
                  setPage(1);
                }}
              />
            )}
            <Select
              label="Lọc phòng theo trạng thái"
              value={statusFilter}
              options={STATUS_FILTER_OPTIONS}
              disabled={!cinemaId}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </header>

        {!cinemaId ? (
          <EmptyState
            title="Chưa chọn rạp chiếu"
            description="Vui lòng chọn một rạp chiếu để quản lý phòng chiếu."
          />
        ) : (
          <>
            {actionError && (
              <div
                role="alert"
                className="rounded-control border border-destructive bg-surface p-3 text-small text-destructive"
              >
                {actionError}
              </div>
            )}

            <form
              noValidate
              className="grid grid-cols-1 gap-4 rounded-control border border-border bg-background p-4 sm:grid-cols-3"
              onSubmit={form.handleSubmit((vals) => createRoomMutation.mutate(vals))}
            >
              <Input
                id="room-name"
                label="Tên phòng"
                placeholder="VD: Phòng 01 - IMAX"
                error={form.formState.errors.name?.message}
                {...form.register('name')}
              />

              <Select
                id="room-screen-type"
                label="Loại màn hình chính"
                options={FORMAT_OPTIONS}
                error={form.formState.errors.screenType?.message}
                {...form.register('screenType')}
              />

              <fieldset className="min-w-0 space-y-1">
                <legend className="text-small font-bold text-foreground">Định dạng hỗ trợ</legend>
                <div className="flex flex-wrap gap-3">
                  {FORMATS.map((fmt) => (
                    <Checkbox
                      key={fmt}
                      label={fmt}
                      checked={currentFormats.includes(fmt)}
                      onChange={() => toggleFormat(fmt)}
                    />
                  ))}
                </div>
                {form.formState.errors.supportedFormats && (
                  <p className="text-small text-destructive">
                    Lỗi: {form.formState.errors.supportedFormats.message}
                  </p>
                )}
              </fieldset>

              <div className="sm:col-span-3">
                <Button type="submit" loading={createRoomMutation.isPending}>
                  {createRoomMutation.isPending ? 'Đang tạo…' : 'Tạo phòng chiếu'}
                </Button>
              </div>
            </form>

            {roomsQuery.isLoading ? (
              <LoadingState label="Đang tải danh sách phòng…" />
            ) : roomsQuery.isError ? (
              <ErrorState message={roomsQuery.error.message} onRetry={() => roomsQuery.refetch()} />
            ) : rooms.length === 0 ? (
              <EmptyState
                title="Chưa có phòng chiếu"
                description="Hãy tạo phòng chiếu mới cho rạp này."
              />
            ) : (
              <Table label="Danh sách phòng chiếu" className="min-w-[42rem]">
                <TableCaption>Danh sách phòng chiếu có thể cuộn ngang theo vùng.</TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Phòng chiếu</TableHead>
                    <TableHead>Màn hình &amp; định dạng</TableHead>
                    <TableHead>Lưới ghế</TableHead>
                    <TableHead>Trạng thái</TableHead>
                    <TableHead>Thao tác</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rooms.map((room) => {
                    const nextStatus = room.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
                    return (
                      <TableRow key={room.id}>
                        <TableCell>
                          <p className="font-semibold text-foreground">{room.name}</p>
                          <p className="text-metadata tabular-nums text-muted-foreground">
                            v{room.layoutVersion ?? 1}
                          </p>
                        </TableCell>
                        <TableCell className="text-small text-foreground">
                          <span className="font-semibold">{room.screenType}</span>
                          <span className="text-muted-foreground">
                            {' '}
                            · {(room.supportedFormats ?? []).join(', ')}
                          </span>
                        </TableCell>
                        <TableCell className="text-small tabular-nums text-muted-foreground">
                          {room.totalRows ?? 0}×{room.totalCols ?? 0}
                        </TableCell>
                        <TableCell>
                          <Badge className={statusBadgeClass(room.status)}>{room.status}</Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button type="button" onClick={() => handleOpenSeatLayout(room)}>
                              Sơ đồ ghế
                            </Button>
                            <Button
                              type="button"
                              variant={room.status === 'ACTIVE' ? 'outline' : 'secondary'}
                              disabled={toggleStatusMutation.isPending}
                              onClick={() =>
                                setConfirmTarget({
                                  id: room.id,
                                  name: room.name,
                                  nextStatus,
                                })
                              }
                            >
                              {room.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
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
      </Card>

      {!onSelectRoom && selectedRoom && (
        <SeatLayoutEditorPage roomId={selectedRoom.id} accessToken={accessToken} />
      )}

      <ConfirmDialog
        open={Boolean(confirmTarget)}
        onClose={() => {
          if (!toggleStatusMutation.isPending) setConfirmTarget(null);
        }}
        onConfirm={() => {
          if (!confirmTarget || toggleStatusMutation.isPending) return;
          toggleStatusMutation.mutate({
            id: confirmTarget.id,
            status: confirmTarget.nextStatus,
          });
        }}
        loading={toggleStatusMutation.isPending}
        variant={confirmTarget?.nextStatus === 'INACTIVE' ? 'destructive' : 'primary'}
        title={
          confirmTarget?.nextStatus === 'INACTIVE'
            ? 'Xác nhận vô hiệu hóa phòng'
            : 'Xác nhận kích hoạt phòng'
        }
        description={
          confirmTarget
            ? `Chuyển phòng "${confirmTarget.name}" sang trạng thái ${confirmTarget.nextStatus}?`
            : ''
        }
        confirmLabel={confirmTarget?.nextStatus === 'INACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
      />
    </div>
  );
}
