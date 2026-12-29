import { useQuery } from '@tanstack/react-query';
import { Calendar, Check, Clock, Film, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Badge } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { formatVietnamClock, formatVietnamDate, formatVietnamTime } from '../../lib/format.js';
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
  { value: 'ALL', label: 'Tất cả' },
  { value: 'OPEN_CHECKIN', label: 'Đang mở' },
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

export function ShowtimePosterThumb({ posterUrl, title, className = 'h-16 w-11 sm:h-20 sm:w-14' }) {
  const [failed, setFailed] = useState(false);

  if (posterUrl && !failed) {
    return (
      <img
        src={posterUrl}
        alt={title}
        width={56}
        height={80}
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
      <Film className="h-4 w-4 sm:h-5 sm:w-5" />
    </div>
  );
}

export function CheckInWindowBadge({ windowInfo, withDot = true }) {
  if (!windowInfo) return null;
  const styleByState = {
    OPEN: { color: 'var(--success-foreground)', borderColor: 'var(--success-foreground)' },
    UPCOMING: { color: 'var(--info-foreground)', borderColor: 'var(--info-foreground)' },
    CLOSED: { color: 'var(--muted-foreground)', borderColor: 'var(--border)' },
  };
  const dotColorByState = {
    OPEN: 'var(--success-foreground)',
    UPCOMING: 'var(--info-foreground)',
    CLOSED: 'var(--muted-foreground)',
  };
  const stateStyle = styleByState[windowInfo.state] ?? styleByState.CLOSED;
  const dotColor = dotColorByState[windowInfo.state] ?? dotColorByState.CLOSED;

  return (
    <Badge
      className="inline-flex items-center gap-1.5 border bg-transparent text-[11px]"
      style={stateStyle}
    >
      {withDot && (
        <span
          aria-hidden="true"
          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: dotColor }}
        />
      )}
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
  const [filtersOpen, setFiltersOpen] = useState(false);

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

  const activeAdvancedFilterCount = (dateFilter ? 1 : 0) + (formatFilter ? 1 : 0);
  const hasAnyFilter = Boolean(searchQuery || dateFilter || formatFilter || quickFilter !== 'ALL');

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
          const timeStr = formatVietnamClock(item.startAt).toLowerCase();
          const dateStr = formatVietnamDate(item.startAt).toLowerCase();
          const fullTimeStr = formatVietnamTime(item.startAt).toLowerCase();
          const haystack = [
            item.movieTitle,
            item.roomName,
            item.cinemaName,
            item.format,
            timeStr,
            dateStr,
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

  function clearFilters() {
    setSearchQuery('');
    setDateFilter('');
    setFormatFilter('');
    setQuickFilter('ALL');
  }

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
      className="tv4-showtime-picker-dialog m-auto max-h-[90dvh] w-[min(95vw,56rem)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-0 text-[var(--foreground)] shadow-2xl backdrop:bg-black/75"
    >
      <div className="tv4-showtime-picker-shell flex max-h-[90dvh] min-h-0 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3 sm:px-6 sm:py-4">
          <div className="min-w-0">
            <h2
              id="showtime-picker-title"
              className="truncate font-display text-xl font-bold sm:text-2xl"
            >
              Chọn suất chiếu
            </h2>
            <p className="hidden text-xs text-[var(--muted-foreground)] sm:mt-0.5 sm:block">
              Tìm theo tên phim, phòng hoặc giờ chiếu; lọc nhanh suất đang mở soát vé.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            aria-label="Đóng chọn suất chiếu"
            onClick={onClose}
            className="min-h-10 min-w-10 shrink-0 px-2"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </Button>
        </header>

        <div className="shrink-0 space-y-2.5 border-b border-[var(--border)] bg-[var(--background)]/40 px-4 py-2.5 sm:px-6 sm:py-3">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <label htmlFor="showtime-picker-search" className="sr-only">
                Tìm phim, phòng hoặc giờ
              </label>
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--muted-foreground)]"
                aria-hidden="true"
              />
              <input
                id="showtime-picker-search"
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Tìm phim, phòng, giờ…"
                className="block min-h-10 w-full rounded-control border border-border-interactive bg-surface py-1.5 pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              />
            </div>

            <Button
              type="button"
              variant={filtersOpen || activeAdvancedFilterCount > 0 ? 'secondary' : 'outline'}
              aria-expanded={filtersOpen}
              aria-controls="showtime-picker-advanced-filters"
              onClick={() => setFiltersOpen((prev) => !prev)}
              className="min-h-10 shrink-0 gap-1.5 px-3 text-xs font-semibold sm:text-sm"
            >
              <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Bộ lọc</span>
              {activeAdvancedFilterCount > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--primary)] px-1 text-[11px] font-bold text-[var(--primary-foreground)]">
                  {activeAdvancedFilterCount}
                </span>
              )}
            </Button>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
            {QUICK_FILTERS.map((chip) => {
              const active = quickFilter === chip.value;
              return (
                <button
                  key={chip.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setQuickFilter(chip.value)}
                  className={`min-h-8 shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] ${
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

          {filtersOpen && (
            <div
              id="showtime-picker-advanced-filters"
              className="grid gap-2.5 border-t border-[var(--border)]/70 pt-2.5 sm:grid-cols-2"
            >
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
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 sm:px-6 sm:py-4">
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
              description="Thử chuyển sang 'Tất cả', xóa bộ lọc ngày/định dạng hoặc nhập từ khóa khác."
            />
          ) : (
            <ul className="flex flex-col gap-2.5" role="listbox" aria-label="Danh sách suất chiếu">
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
                      className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--focus)] sm:gap-4 sm:p-3.5 ${
                        isSelected
                          ? 'border-[var(--primary)] bg-[var(--primary)]/10'
                          : 'border-[var(--border)] bg-[var(--background)]/45 hover:border-[var(--primary)]/60 hover:bg-[var(--background)]/80'
                      }`}
                    >
                      <ShowtimePosterThumb
                        posterUrl={item.moviePosterUrl}
                        title={item.movieTitle}
                        className="h-16 w-11 sm:h-20 sm:w-14"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="line-clamp-2 text-sm font-bold text-[var(--foreground)] sm:text-base">
                            {item.movieTitle}
                          </span>
                          {isSelected && (
                            <span
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-foreground)]"
                              aria-label="Đang chọn"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--muted-foreground)] tabular-nums sm:text-sm">
                          <span className="inline-flex items-center gap-1 font-semibold text-[var(--foreground)]">
                            <Clock
                              className="h-3.5 w-3.5 text-[var(--primary)]"
                              aria-hidden="true"
                            />
                            {formatVietnamClock(item.startAt)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                            {formatVietnamDate(item.startAt)}
                          </span>
                          <span className="truncate">
                            {item.roomName} · {item.format}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <CheckInWindowBadge windowInfo={item.checkInWindow} />
                          <span className="truncate text-[11px] text-[var(--muted-foreground)]">
                            {item.cinemaName}
                          </span>
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-2.5 text-xs text-[var(--muted-foreground)] sm:px-6 sm:py-3">
          <span>Hiển thị {filteredItems.length} suất chiếu</span>
          {hasAnyFilter && (
            <Button
              type="button"
              variant="ghost"
              onClick={clearFilters}
              className="min-h-9 px-2.5 text-xs"
            >
              Xóa bộ lọc
            </Button>
          )}
        </footer>
      </div>
    </dialog>
  );
}
