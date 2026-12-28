import { Calendar, ChevronLeft, ChevronRight, Clock, Pencil, Plus, Rocket } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui/button.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import { SHOWTIME_STATUS_LABELS } from './showtimes.api.js';

const START_HOUR = 7;
const END_HOUR = 24;
const TOTAL_MINUTES = (END_HOUR - START_HOUR) * 60;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i);
const DAY_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const HOUR_WIDTH_PRESETS = {
  compact: { label: 'Vừa', px: 88 },
  wide: { label: 'Rộng', px: 124 },
  extra: { label: 'Rất rộng', px: 156 },
};

export function getTodayVnDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function getWeekDates(anchorDateStr) {
  const [y, m, d] = anchorDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = dt.getUTCDay(); // 0=Sun, 1=Mon
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  return Array.from({ length: 7 }, (_, i) => {
    const dateStr = addDays(anchorDateStr, mondayOffset + i);
    const [, month, day] = dateStr.split('-');
    return {
      dateStr,
      dayLabel: DAY_LABELS[i],
      shortDate: `${day}/${month}`,
    };
  });
}

function toVnMinutesOfDay(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return 0;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

function formatClock(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

const STATUS_BLOCK_STYLES = {
  draft: {
    border: 'border-dashed border-amber-400/80',
    bg: 'bg-amber-500/15 hover:bg-amber-500/25',
    text: 'text-foreground',
  },
  on_sale: {
    border: 'border-emerald-400/80',
    bg: 'bg-emerald-500/18 hover:bg-emerald-500/28',
    text: 'text-foreground',
  },
  started: {
    border: 'border-sky-400/80',
    bg: 'bg-sky-500/18 hover:bg-sky-500/28',
    text: 'text-foreground',
  },
  completed: {
    border: 'border-border',
    bg: 'bg-muted/40 hover:bg-muted/60',
    text: 'text-muted-foreground',
  },
};

export function ShowtimeTimelineBoard({
  selectedDate,
  onSelectDate,
  rooms,
  showtimes,
  movieTitleById,
  cinemaNameById,
  activeStatusFilter = '',
  statusCounts = null,
  onStatusFilterChange,
  onSlotClick,
  onEditShowtime,
  onPublishShowtime,
  hasAuthContext,
  hasScopedProviders,
}) {
  const [focusedShowtimeId, setFocusedShowtimeId] = useState(null);
  const [zoomKey, setZoomKey] = useState('wide');
  const weekStripRef = useRef(null);

  useEffect(() => {
    const strip = weekStripRef.current;
    const selected = strip?.querySelector('[aria-selected="true"]');
    if (!selected) return;
    const viewport = strip.getBoundingClientRect();
    const tab = selected.getBoundingClientRect();
    if (tab.left < viewport.left) strip.scrollLeft += tab.left - viewport.left;
    else if (tab.right > viewport.right) strip.scrollLeft += tab.right - viewport.right;
  }, [selectedDate]);

  const todayStr = getTodayVnDate();
  const weekDays = useMemo(() => getWeekDates(selectedDate), [selectedDate]);
  const hourWidth = HOUR_WIDTH_PRESETS[zoomKey]?.px ?? HOUR_WIDTH_PRESETS.wide.px;
  const gridHoursWidth = HOURS.length * hourWidth;

  const showtimesByRoom = useMemo(() => {
    const map = new Map();
    for (const st of showtimes) {
      const list = map.get(st.roomId) ?? [];
      list.push(st);
      map.set(st.roomId, list);
    }
    return map;
  }, [showtimes]);

  // Ensure any room that appears in showtimes is still displayed even if rooms list is partial
  const displayRooms = useMemo(() => {
    const byId = new Map(rooms.map((r) => [r.id, r]));
    for (const st of showtimes) {
      if (!byId.has(st.roomId)) {
        byId.set(st.roomId, {
          id: st.roomId,
          cinemaId: st.cinemaId,
          name: `Phòng ${String(st.roomId).slice(0, 6)}`,
          supportedFormats: [st.format],
        });
      }
    }
    return [...byId.values()];
  }, [rooms, showtimes]);

  const focusedShowtime = focusedShowtimeId
    ? (showtimes.find((s) => s.id === focusedShowtimeId) ?? null)
    : null;

  const nowPercent = useMemo(() => {
    if (selectedDate !== todayStr) return null;
    const nowMin = toVnMinutesOfDay(new Date().toISOString());
    if (nowMin < START_HOUR * 60 || nowMin > END_HOUR * 60) return null;
    return ((nowMin - START_HOUR * 60) / TOTAL_MINUTES) * 100;
  }, [selectedDate, todayStr]);

  return (
    <div className="space-y-4">
      {/* Week Strip Navigation */}
      <Card className="min-w-0 p-3 sm:p-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="flex w-full items-center gap-2 xl:w-auto">
            <Button
              type="button"
              variant="outline"
              aria-label="Tuần trước"
              onClick={() => onSelectDate(addDays(selectedDate, -7))}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Tuần trước</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              aria-label="Tuần sau"
              onClick={() => onSelectDate(addDays(selectedDate, 7))}
            >
              <span className="hidden sm:inline">Tuần sau</span>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant={selectedDate === todayStr ? 'primary' : 'outline'}
              onClick={() => onSelectDate(todayStr)}
            >
              <Calendar className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Hôm nay
            </Button>
          </div>

          <div
            ref={weekStripRef}
            className="min-w-0 basis-full overflow-x-auto xl:flex-1 xl:basis-[21rem]"
          >
            <div
              className="grid min-w-[20.75rem] grid-cols-7 gap-1 py-1"
              role="tablist"
              aria-label="Chọn ngày trong tuần"
            >
              {weekDays.map((day) => {
                const isSelected = day.dateStr === selectedDate;
                const isToday = day.dateStr === todayStr;
                return (
                  <button
                    key={day.dateStr}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => onSelectDate(day.dateStr)}
                    className={`flex min-h-14 flex-col items-center justify-center min-w-11 rounded-xl border px-0.5 py-1 text-center whitespace-nowrap transition-all ${
                      isSelected
                        ? 'border-primary bg-primary text-primary-foreground shadow-md -translate-y-0.5'
                        : 'border-border bg-background/50 text-foreground hover:border-primary/60 hover:bg-background'
                    }`}
                  >
                    <span className="text-[11px] font-semibold uppercase opacity-80">
                      {day.dayLabel}
                    </span>
                    <span className="mt-0.5 text-xs font-extrabold tabular-nums">
                      {day.shortDate}
                    </span>
                    {isToday && (
                      <span
                        className={`mt-1 h-1.5 w-1.5 rounded-full ${
                          isSelected ? 'bg-primary-foreground' : 'bg-primary'
                        }`}
                        aria-label="Hôm nay"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </Card>

      {/* Toolbar: Interactive Status Filter Legend + Timeline Width Zoom */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          {[
            {
              value: 'draft',
              label: SHOWTIME_STATUS_LABELS.draft,
              swatch: 'border-dashed border-amber-400 bg-amber-500/25',
            },
            {
              value: 'on_sale',
              label: SHOWTIME_STATUS_LABELS.on_sale,
              swatch: 'border-emerald-400 bg-emerald-500/30',
            },
            {
              value: 'started',
              label: SHOWTIME_STATUS_LABELS.started,
              swatch: 'border-sky-400 bg-sky-500/30',
            },
            {
              value: 'completed',
              label: SHOWTIME_STATUS_LABELS.completed,
              swatch: 'border-border bg-muted/60',
            },
          ].map((item) => {
            const isActive = activeStatusFilter === item.value;
            const clickable = typeof onStatusFilterChange === 'function';
            return (
              <button
                key={item.value}
                type="button"
                disabled={!clickable}
                aria-pressed={isActive}
                onClick={() => clickable && onStatusFilterChange(isActive ? '' : item.value)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 transition-colors ${
                  isActive
                    ? 'border-primary bg-primary/15 font-semibold text-foreground'
                    : 'border-transparent hover:border-border hover:bg-surface/60 hover:text-foreground'
                } disabled:cursor-default`}
              >
                <span className={`h-3 w-3 rounded border ${item.swatch}`} aria-hidden="true" />
                <span>{item.label}</span>
                {statusCounts && (
                  <span className="rounded-full bg-background/70 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-foreground">
                    {statusCounts[item.value] ?? 0}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface p-0.5"
            role="group"
            aria-label="Độ rộng khung giờ"
          >
            <span className="px-2 text-[11px] font-semibold text-muted-foreground">Khung giờ:</span>
            {Object.entries(HOUR_WIDTH_PRESETS).map(([key, preset]) => (
              <button
                key={key}
                type="button"
                aria-pressed={zoomKey === key}
                onClick={() => setZoomKey(key)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  zoomKey === key
                    ? 'bg-primary text-primary-foreground'
                    : 'text-foreground hover:bg-background/60'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <span className="lg:hidden">Cuộn ngang để xem thêm khung giờ.</span>
          <span className="hidden lg:inline">
            Nhấn vào ô trống để thêm suất chiếu nhanh · Kéo ngang để xem đầy đủ khung giờ.
          </span>
        </div>
      </div>

      {/* Google-Calendar-style Room × Time Grid */}
      <Card className="overflow-hidden p-0">
        {displayRooms.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            Chưa có phòng chiếu nào trong phạm vi rạp đang chọn.
          </div>
        ) : (
          <div
            role="region"
            aria-label="Trục thời gian suất chiếu"
            tabIndex={0}
            className="max-w-full overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
          >
            <div
              className="cine-timeline-grid"
              style={{ minWidth: `calc(var(--cine-timeline-room-width) + ${gridHoursWidth}px)` }}
            >
              {/* Time Header Row */}
              <div
                className="grid border-b border-border bg-background/70"
                style={{ gridTemplateColumns: 'var(--cine-timeline-room-width) minmax(0, 1fr)' }}
              >
                <div className="sticky left-0 z-30 flex items-center border-r border-border bg-surface px-4 py-3.5 text-xs font-bold uppercase tracking-wider text-muted-foreground shadow-[4px_0_12px_-4px_rgba(0,0,0,0.35)]">
                  Phòng chiếu
                </div>
                <div
                  className="relative z-0 grid"
                  style={{ gridTemplateColumns: `repeat(${HOURS.length}, minmax(0, 1fr))` }}
                >
                  {HOURS.map((hour) => (
                    <div
                      key={hour}
                      className="flex items-center justify-between border-r border-border/60 px-2.5 py-3.5 text-xs font-bold tabular-nums text-foreground/85 last:border-r-0"
                    >
                      <span>{String(hour).padStart(2, '0')}:00</span>
                      <span className="text-[10px] font-normal text-muted-foreground/60">:30</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Room Rows */}
              <div className="relative divide-y divide-border">
                {displayRooms.map((room) => {
                  const roomShowtimes = showtimesByRoom.get(room.id) ?? [];
                  const cinemaLabel = cinemaNameById.get(room.cinemaId) || '';
                  return (
                    <div
                      key={room.id}
                      className="grid items-stretch"
                      style={{
                        gridTemplateColumns: 'var(--cine-timeline-room-width) minmax(0, 1fr)',
                      }}
                    >
                      {/* Sticky Room Label */}
                      <div className="sticky left-0 z-20 flex flex-col justify-center border-r border-border bg-surface px-4 py-3.5 shadow-[4px_0_12px_-4px_rgba(0,0,0,0.35)]">
                        <p className="truncate text-sm font-bold text-foreground">{room.name}</p>
                        {cinemaLabel && (
                          <p className="truncate text-[11px] text-muted-foreground">
                            {cinemaLabel}
                          </p>
                        )}
                        {room.supportedFormats?.length > 0 && (
                          <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                            {room.supportedFormats.join(' · ')}
                          </p>
                        )}
                      </div>

                      {/* Horizontal Time Track */}
                      <div className="relative z-0 min-h-[6.5rem] overflow-hidden">
                        {/* Clickable Empty Hour Cells */}
                        <div
                          className="grid h-full"
                          style={{
                            gridTemplateColumns: `repeat(${HOURS.length}, minmax(0, 1fr))`,
                          }}
                        >
                          {HOURS.map((hour) => (
                            <button
                              key={hour}
                              type="button"
                              title={`Thêm suất chiếu tại ${room.name} lúc ${String(hour).padStart(2, '0')}:00`}
                              aria-label={`Thêm suất chiếu tại ${room.name} lúc ${String(hour).padStart(2, '0')}:00`}
                              disabled={!hasAuthContext || !hasScopedProviders}
                              onClick={() =>
                                onSlotClick({
                                  cinemaId: room.cinemaId,
                                  roomId: room.id,
                                  dateStr: selectedDate,
                                  hour,
                                })
                              }
                              className="group relative flex h-full items-center justify-center border-r border-border/50 transition-colors hover:bg-primary/10 last:border-r-0 disabled:cursor-default disabled:hover:bg-transparent"
                            >
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-y-0 left-1/2 border-l border-dashed border-border/30"
                              />
                              <Plus
                                className="h-4 w-4 text-primary opacity-0 transition-opacity group-hover:opacity-80"
                                aria-hidden="true"
                              />
                            </button>
                          ))}
                        </div>

                        {/* Live Current Time Marker */}
                        {nowPercent !== null && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-destructive"
                            style={{ left: `${nowPercent}%` }}
                          />
                        )}

                        {/* Positioned Showtime Event Blocks */}
                        {roomShowtimes.map((st) => {
                          const startMin = toVnMinutesOfDay(st.startAt);
                          const endMinRaw = toVnMinutesOfDay(st.endAt);
                          const endMin = endMinRaw > startMin ? endMinRaw : startMin + 120;
                          const bufferMin = Number(st.bufferMinutes ?? 15);
                          const occupiedEndMin = Math.min(END_HOUR * 60, endMin + bufferMin);

                          const clampedStart = Math.max(START_HOUR * 60, startMin);
                          const clampedEnd = Math.min(END_HOUR * 60, occupiedEndMin);
                          if (clampedEnd <= clampedStart) return null;

                          const leftPct = ((clampedStart - START_HOUR * 60) / TOTAL_MINUTES) * 100;
                          const widthPct = ((clampedEnd - clampedStart) / TOTAL_MINUTES) * 100;
                          const bufferSharePct =
                            clampedEnd > clampedStart
                              ? Math.min(35, (bufferMin / (clampedEnd - clampedStart)) * 100)
                              : 0;

                          const style =
                            STATUS_BLOCK_STYLES[st.status] ?? STATUS_BLOCK_STYLES.completed;
                          const isFocused = focusedShowtimeId === st.id;
                          const movieTitle =
                            movieTitleById.get(st.movieId) || st.movieId.slice(0, 8);

                          return (
                            <button
                              key={st.id}
                              type="button"
                              onClick={() =>
                                setFocusedShowtimeId((prev) => (prev === st.id ? null : st.id))
                              }
                              style={{
                                left: `${leftPct}%`,
                                width: `${Math.max(widthPct, 4.5)}%`,
                              }}
                              className={`absolute inset-y-2 z-10 flex overflow-hidden rounded-xl border text-left shadow-sm transition-all ${style.border} ${style.bg} ${style.text} ${
                                isFocused ? 'ring-2 ring-primary shadow-md' : ''
                              }`}
                            >
                              <div className="flex min-w-0 flex-1 flex-col justify-between gap-1 px-2.5 py-2">
                                <p className="line-clamp-2 text-xs font-bold leading-snug">
                                  {movieTitle}
                                </p>
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold tabular-nums opacity-95">
                                  <span>
                                    {formatClock(st.startAt)}–{formatClock(st.endAt)}
                                  </span>
                                  <span className="rounded bg-background/70 px-1.5 py-0.5 text-[10px] font-bold">
                                    {st.format}
                                  </span>
                                </div>
                              </div>
                              {bufferSharePct > 0 && (
                                <div
                                  title={`Buffer dọn phòng +${bufferMin}p`}
                                  style={{
                                    width: `${bufferSharePct}%`,
                                    backgroundImage:
                                      'repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(255,255,255,0.16) 3px, rgba(255,255,255,0.16) 6px)',
                                  }}
                                  className="h-full shrink-0 border-l border-border/50"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Selected Showtime Quick Action Strip */}
      {focusedShowtime && (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-primary/50 p-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-display text-base font-bold text-foreground">
                {movieTitleById.get(focusedShowtime.movieId) || focusedShowtime.movieId.slice(0, 8)}
              </p>
              <Badge>{focusedShowtime.format}</Badge>
              <Badge>
                {SHOWTIME_STATUS_LABELS[focusedShowtime.status] ?? focusedShowtime.status}
              </Badge>
            </div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                <Clock className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                {formatVietnamTime(focusedShowtime.startAt)} → {formatClock(focusedShowtime.endAt)}
              </span>
              <span>
                Hết dọn phòng (+{focusedShowtime.bufferMinutes ?? 15}p):{' '}
                {formatClock(focusedShowtime.occupiedUntilAt || focusedShowtime.endAt)}
              </span>
              <span>{cinemaNameById.get(focusedShowtime.cinemaId) || ''}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {focusedShowtime.status === 'draft' ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!hasAuthContext || !hasScopedProviders}
                  onClick={() => onEditShowtime(focusedShowtime)}
                >
                  <Pencil className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Sửa suất nháp
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={!hasAuthContext}
                  onClick={() => onPublishShowtime(focusedShowtime.id)}
                >
                  <Rocket className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Mở bán
                </Button>
              </>
            ) : (
              <span className="text-xs text-muted-foreground">
                Suất chiếu đã mở bán / hoàn tất (khóa chỉnh sửa).
              </span>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
