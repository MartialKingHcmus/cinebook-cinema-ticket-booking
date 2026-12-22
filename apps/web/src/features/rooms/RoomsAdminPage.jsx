import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { createRoom, listCinemaRooms, roomQueryKeys, updateRoom } from './rooms.api.js';

const FORMATS = ['2D', '3D', 'IMAX'];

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

export function RoomsAdminPage({ cinemaId, accessToken, onSelectRoom } = {}) {
  const queryClient = useQueryClient();
  const [pageState, setPageState] = useState({ cinemaId, page: 1 });
  const [statusFilter, setStatusFilter] = useState('');
  const [actionError, setActionError] = useState('');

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
      queryClient.invalidateQueries({ queryKey: roomQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  function toggleFormat(format) {
    const next = currentFormats.includes(format)
      ? currentFormats.filter((f) => f !== format)
      : [...currentFormats, format];
    form.setValue('supportedFormats', next, { shouldValidate: true });
  }

  if (!cinemaId) {
    return (
      <EmptyState
        title="Chưa chọn rạp chiếu"
        description="Vui lòng chọn một rạp chiếu để quản lý phòng chiếu."
      />
    );
  }

  const rooms = roomsQuery.data?.data ?? [];
  const totalPages = roomsQuery.data?.meta?.totalPages ?? 1;

  return (
    <section className="space-y-5 rounded-xl border border-border bg-surface p-5">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-foreground">
            Quản lý Phòng chiếu ({rooms.length})
          </h2>
          <p className="text-sm text-muted">
            Cấu hình định dạng chiếu hỗ trợ và trạng thái hoạt động của từng phòng.
          </p>
        </div>
        <select
          aria-label="Lọc phòng theo trạng thái"
          className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="">Tất cả trạng thái</option>
          <option value="ACTIVE">ACTIVE</option>
          <option value="INACTIVE">INACTIVE</option>
        </select>
      </header>

      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive bg-surface p-3 text-sm text-destructive"
        >
          {actionError}
        </div>
      )}

      <form
        className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-background p-4 sm:grid-cols-3"
        onSubmit={form.handleSubmit((vals) => createRoomMutation.mutate(vals))}
      >
        <div>
          <label htmlFor="room-name" className="block text-xs font-medium text-muted">
            Tên phòng
          </label>
          <input
            id="room-name"
            className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            placeholder="VD: Phòng 01 - IMAX"
            {...form.register('name')}
          />
          {form.formState.errors.name && (
            <p className="mt-1 text-xs text-destructive">{form.formState.errors.name.message}</p>
          )}
        </div>

        <div>
          <label htmlFor="room-screen-type" className="block text-xs font-medium text-muted">
            Loại màn hình chính
          </label>
          <select
            id="room-screen-type"
            className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            {...form.register('screenType')}
          >
            {FORMATS.map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt}
              </option>
            ))}
          </select>
        </div>

        <fieldset>
          <legend className="text-xs font-medium text-muted">Định dạng hỗ trợ</legend>
          <div className="mt-2 flex flex-wrap gap-3">
            {FORMATS.map((fmt) => (
              <label key={fmt} className="inline-flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={currentFormats.includes(fmt)}
                  onChange={() => toggleFormat(fmt)}
                />
                <span>{fmt}</span>
              </label>
            ))}
          </div>
          {form.formState.errors.supportedFormats && (
            <p className="mt-1 text-xs text-destructive">
              {form.formState.errors.supportedFormats.message}
            </p>
          )}
        </fieldset>

        <div className="sm:col-span-3">
          <Button type="submit" disabled={createRoomMutation.isPending}>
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
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {rooms.map((room) => (
            <article
              key={room.id}
              className="flex flex-col justify-between gap-3 rounded-lg border border-border p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-foreground">{room.name}</h3>
                  <span className="rounded-full bg-background px-2.5 py-0.5 text-xs font-medium">
                    v{room.layoutVersion}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted">
                  Màn hình: <strong>{room.screenType}</strong> · Hỗ trợ:{' '}
                  {room.supportedFormats.join(', ')} · Lưới {room.totalRows}×{room.totalCols}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onSelectRoom && (
                  <Button type="button" onClick={() => onSelectRoom(room)}>
                    Sơ đồ ghế
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={toggleStatusMutation.isPending}
                  onClick={() =>
                    toggleStatusMutation.mutate({
                      id: room.id,
                      status: room.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                    })
                  }
                >
                  {room.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
      {totalPages > 1 && (
        <nav
          aria-label="Phân trang phòng chiếu"
          className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted"
        >
          <span>
            Trang {page} / {totalPages}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Trang trước
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Trang sau
            </Button>
          </div>
        </nav>
      )}
    </section>
  );
}
