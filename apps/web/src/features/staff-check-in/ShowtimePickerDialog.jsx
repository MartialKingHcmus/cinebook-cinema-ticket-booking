import { useQuery } from '@tanstack/react-query';
import { Calendar, Check, Clock, DoorOpen, Film, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Badge } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import {
  fetchStaffShowtimePickerData,
  getShowtimeCheckInWindow,
  staffCheckInQueryKeys,
} from './staff-check-in.api.js';

const FORMAT_OPTIONS = [
  { value: '', label: 'Tất cả định dạng' },
  { value: '2D', label: '2D' },
  { value: '3D', label: '3D' },
  { value: 'IMAX', label: 'IMAX' },
];

const QUICK_FILTERS = [
  { value: 'ALL', label: 'Tất cả suất chiếu' },
  { value: 'OPEN_CHECKIN', label: 'Đang mở soát vé' },
  { value: 'TODAY', label: 'Hôm nay' },
];

function toVnDateKey(isoString) {
  if (!isoString) return '';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

function toVnTimeLabel(isoString) {
  if (!isoString) return '';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

export function ShowtimePosterThumb({ posterUrl, title, className = 'h-20 w-14' }) {
  const [failed, setFailed] = useState(false);

  if (posterUrl && !failed) {
    return (
      <img
        src={posterUrl}
        alt={title}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${className} shrink-0 rounded-md border border-[var(--border)] bg-[var(--background)] object-cover`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${className} flex shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]`}
    >
      <Film className="h-5 w-5" />
    </div>
  );
}

export function CheckInWindowBadge({ windowInfo }) {
  if (!windowInfo) return null;
  const styleByState = {
    OPEN: { color: 'var(--success-foreground)', borderColor: 'var(--success-foreground)' },
    UPCOMING: { color: 'var(--info-foreground)', borderColor: 'var(--info-foreground)' },
    CLOSED: { color: 'var(--muted-foreground)', borderColor: 'var(--border)' },
  };
  return (
    <Badge
      className="border bg-transparent text-[11px]"
      style={styleByState[windowInfo.state] ?? styleByState.CLOSED}
    >
      {windowInfo.statusLabel}
    </Badge>
  );
}

export function ShowtimePickerDialog({ open, selectedShowtimeId, onSelect, onClose }) {
  const dialogRef = useRef(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [formatFilter, setFormatFilter] = useState('');
  const [quickFilter, setQuickFilter] = useState('ALL');

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal?.();
    } else if (!open && el.open) {
      el.close?.();
    }
  }, [open]);

  const pickerQuery = useQuery({
    queryKey: [...staffCheckInQueryKeys.all, 'showtime-picker'],
    queryFn: ({ signal }) => fetchStaffShowtimePickerData({ signal }),
    enabled: open,
    staleTime: 30_000,
  });

  const filteredItems = useMemo(() => {
    const items = pickerQuery.data ?? [];
    const normalizedSearch = searchQuery.trim().toLowerCase();
    const todayKey = toVnDateKey(new Date().toISOString());
    const nowMs = Date.now();

    return items
      .map((item) => ({
        ...item,
        checkInWindow: getShowtimeCheckInWindow(item.startAt, item.endAt, nowMs),
      }))
      .filter((item) => {
        if (quickFilter === 'OPEN_CHECKIN' && item.checkInWindow?.state !== 'OPEN') return false;
        if (quickFilter === 'TODAY' && toVnDateKey(item.startAt) !== todayKey) return false;
        if (formatFilter && item.format !== formatFilter) return false;
        if (dateFilter && toVnDateKey(item.startAt) !== dateFilter) return false;
        if (normalizedSearch) {
          const timeStr = toVnTimeLabel(item.startAt).toLowerCase();
          const fullTimeStr = formatVietnamTime(item.startAt).toLowerCase();
          const haystack = [
            item.movieTitle,
            item.roomName,
            item.cinemaName,
            item.format,
            timeStr,
            fullTimeStr,
            item.checkInWindow?.rangeLabel ?? '',
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(normalizedSearch)) return false;
        }
        return true;
      });
  }, [pickerQuery.data, searchQuery, dateFilter, formatFilter, quickFilter]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="showtime-picker-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto max-h-[90vh] w-[min(95vw,60rem)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-0 text-[var(--foreground)] shadow-2xl backdrop:bg-black/75"
    >
      <div className="flex max-h-[90vh] flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-[var(--border)] px-6 py-5">
          <div>
            <h2 id="showtime-picker-title" className="font-display text-2xl font-bold">
              Chọn suất chiếu soát vé
            </h2>
            <p className="mt-1 text-sm text-[var(--muted-foreground)]">
              Tìm theo tên phim, phòng chiếu hoặc giờ chiếu; lọc nhanh suất đang mở soát vé, ngày và
              định dạng.
            </p>
          </div>
          <Button type="button" variant="ghost" aria-label="Đóng chọn suất chiếu" onClick={onClose}>
            <X className="h-5 w-5" aria-hidden="true" />
          </Button>
        </header>

        <div className="space-y-3 border-b border-[var(--border)] bg-[var(--background)]/40 px-6 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {QUICK_FILTERS.map((chip) => {
              const active = quickFilter === chip.value;
              return (
                <button
                  key={chip.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setQuickFilter(chip.value)}
                  className={`min-h-9 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:border-[var(--primary)]/60'
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>

          <div className="grid gap-3 sm:grid-cols-[1.5fr_1fr_0.9fr]">
            <Input
              label="Tìm phim, phòng hoặc giờ"
              type="search"
              placeholder="VD: Chuyến tàu, IMAX, 19:00…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            <Input
              label="Ngày chiếu"
              type="date"
              value={dateFilter}
              onChange={(event) => setDateFilter(event.target.value)}
            />
            <Select
              label="Định dạng"
              value={formatFilter}
              onChange={(event) => setFormatFilter(event.target.value)}
            >
              {FORMAT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          {pickerQuery.isPending ? (
            <LoadingState label="Đang tải danh sách suất chiếu…" />
          ) : pickerQuery.isError ? (
            <ErrorState
              message="Không thể tải danh sách suất chiếu."
              onRetry={() => pickerQuery.refetch()}
            />
          ) : filteredItems.length === 0 ? (
            <EmptyState
              title="Không tìm thấy suất chiếu phù hợp"
              description="Thử chuyển sang 'Tất cả suất chiếu', xóa bộ lọc ngày/định dạng hoặc nhập từ khóa khác."
            />
          ) : (
            <ul className="flex flex-col gap-3" role="listbox" aria-label="Danh sách suất chiếu">
              {filteredItems.map((item) => {
                const isSelected = item.id === selectedShowtimeId;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onSelect(item);
                        onClose();
                      }}
                      className={`flex w-full items-center gap-4 rounded-xl border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--focus)] ${
                        isSelected
                          ? 'border-[var(--primary)] bg-[var(--primary)]/10'
                          : 'border-[var(--border)] bg-[var(--background)]/45 hover:border-[var(--primary)]/60 hover:bg-[var(--background)]/80'
                      }`}
                    >
                      <ShowtimePosterThumb
                        posterUrl={item.moviePosterUrl}
                        title={item.movieTitle}
                        className="h-20 w-14"
                      />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-base font-bold text-[var(--foreground)]">
                            {item.movieTitle}
                          </span>
                          {item.movieAgeRating && (
                            <Badge className="text-[11px]">{item.movieAgeRating}</Badge>
                          )}
                          <Badge className="text-[11px]">{item.format}</Badge>
                          <CheckInWindowBadge windowInfo={item.checkInWindow} />
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--muted-foreground)] tabular-nums">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
                            <Clock className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                            Suất chiếu: {toVnTimeLabel(item.startAt)}
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <Calendar className="h-4 w-4" aria-hidden="true" />
                            {toVnDateKey(item.startAt).split('-').reverse().join('/')}
                          </span>
                          <span>
                            {item.cinemaName} · {item.roomName}
                          </span>
                        </div>

                        {item.checkInWindow && (
                          <div className="inline-flex items-center gap-1.5 rounded-md bg-[var(--surface)]/80 px-2.5 py-1 text-xs font-medium text-[var(--foreground)] tabular-nums">
                            <DoorOpen
                              className="h-3.5 w-3.5 text-[var(--primary)]"
                              aria-hidden="true"
                            />
                            Thời gian check-in: {item.checkInWindow.rangeLabel} (trước 60 phút → hết
                            suất)
                          </div>
                        )}
                      </div>

                      {isSelected && (
                        <span
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-foreground)]"
                          aria-label="Đang chọn"
                        >
                          <Check className="h-4 w-4" aria-hidden="true" />
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-6 py-3.5 text-xs text-[var(--muted-foreground)]">
          <span className="inline-flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            Hiển thị {filteredItems.length} suất chiếu
          </span>
          {(searchQuery || dateFilter || formatFilter || quickFilter !== 'ALL') && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setSearchQuery('');
                setDateFilter('');
                setFormatFilter('');
                setQuickFilter('ALL');
              }}
            >
              Xóa bộ lọc
            </Button>
          )}
        </footer>
      </div>
    </dialog>
  );
}
