import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button } from '../../components/ui/button.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { SHOWTIME_FORMATS } from './showtimes.api.js';

export function ShowtimeFormDialog({
  open,
  editingShowtime,
  onClose,
  onSubmit,
  register,
  errors,
  setValue,
  movies,
  cinemas,
  rooms,
  watchedCinemaId,
  hasAuthContext,
  hasScopedProviders,
  hasScopedCinemasProvider,
  hasScopedRoomsProvider,
  errorMessage = null,
  isPending,
}) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal?.();
    } else if (!open && el.open) {
      el.close?.();
    }
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="showtime-form-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!isPending) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !isPending) onClose();
      }}
      className="m-auto w-[min(94vw,38rem)] overflow-hidden rounded-2xl border border-border bg-surface p-0 text-foreground shadow-2xl backdrop:bg-black/75"
    >
      <div className="flex flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-border px-6 py-4">
          <div>
            <h2 id="showtime-form-dialog-title" className="font-display text-xl font-bold">
              {editingShowtime ? 'Chỉnh sửa suất chiếu nháp' : 'Thêm suất chiếu mới'}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Hệ thống tự động kiểm tra trùng lịch kèm 15 phút buffer dọn phòng.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            aria-label="Đóng hộp thoại suất chiếu"
            disabled={isPending}
            onClick={onClose}
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </Button>
        </header>

        <form onSubmit={onSubmit} noValidate className="space-y-4 px-6 py-5">
          {!editingShowtime && <h2 className="sr-only">Tạo suất chiếu nháp mới</h2>}
          {errorMessage && (
            <div
              role="alert"
              className="rounded-control border border-destructive bg-destructive/10 p-3 text-sm font-medium text-destructive"
            >
              {errorMessage}
            </div>
          )}
          <Select label="Phim" error={errors.movieId?.message} {...register('movieId')}>
            <option value="">Chọn phim</option>
            {movies.map((movie) => (
              <option key={movie.id} value={movie.id}>
                {movie.title} ({movie.durationMinutes}p)
              </option>
            ))}
          </Select>

          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Rạp chiếu"
              disabled={!hasScopedCinemasProvider}
              error={errors.cinemaId?.message}
              {...register('cinemaId', {
                onChange: () => setValue('roomId', ''),
              })}
            >
              <option value="">
                {hasScopedCinemasProvider ? 'Chọn rạp' : 'Chưa tích hợp phạm vi rạp'}
              </option>
              {cinemas.map((cinema) => (
                <option key={cinema.id} value={cinema.id}>
                  {cinema.name}
                </option>
              ))}
            </Select>

            <Select
              label="Phòng chiếu"
              disabled={!hasScopedRoomsProvider || !watchedCinemaId}
              error={errors.roomId?.message}
              {...register('roomId')}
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
            </Select>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Select label="Định dạng" {...register('format')}>
              {SHOWTIME_FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt}
                </option>
              ))}
            </Select>

            <Input
              label="Giờ bắt đầu (UTC+7)"
              type="datetime-local"
              error={errors.startLocal?.message}
              {...register('startLocal')}
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={isPending || !hasAuthContext || !hasScopedProviders}
            >
              {isPending ? 'Đang lưu…' : editingShowtime ? 'Lưu suất chiếu' : 'Tạo suất nháp'}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
