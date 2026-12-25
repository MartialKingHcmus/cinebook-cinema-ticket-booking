import {
  MVP_BUFFER_MINUTES,
  PUBLIC_MOVIE_STATUSES,
  VIETNAM_UTC_OFFSET_MINUTES,
} from './showtimes.constants.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const VN_OFFSET_MS = VIETNAM_UTC_OFFSET_MINUTES * MINUTE_MS;

function toTimestampMs(value) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error('Invalid timestamp value');
  }
  return ms;
}

export function computeShowtimeWindow(
  startAt,
  durationMinutes,
  bufferMinutes = MVP_BUFFER_MINUTES,
) {
  if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
    throw new Error('durationMinutes must be a positive integer');
  }
  if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0) {
    throw new Error('bufferMinutes must be a non-negative integer');
  }
  const startMs = toTimestampMs(startAt);
  const endMs = startMs + durationMinutes * MINUTE_MS;
  const occupiedUntilMs = endMs + bufferMinutes * MINUTE_MS;

  return {
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    bufferMinutes,
    occupiedUntilAt: new Date(occupiedUntilMs).toISOString(),
  };
}

export function hasScheduleOverlap(aStart, aOccupiedUntil, bStart, bOccupiedUntil) {
  const aStartMs = toTimestampMs(aStart);
  const aEndMs = toTimestampMs(aOccupiedUntil);
  const bStartMs = toTimestampMs(bStart);
  const bEndMs = toTimestampMs(bOccupiedUntil);
  return aStartMs < bEndMs && aEndMs > bStartMs;
}

function parseTimeMinutes(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
}

export function vietnamDateRangeToUtc({ date, timeFrom, timeTo } = {}) {
  if (!date) return null;
  const [year, month, day] = date.split('-').map(Number);
  const vnMidnightUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - VN_OFFSET_MS;

  const fromOffsetMs = timeFrom ? parseTimeMinutes(timeFrom) * MINUTE_MS : 0;
  const toOffsetMs = timeTo ? parseTimeMinutes(timeTo) * MINUTE_MS : DAY_MS;

  return {
    startFromUtc: new Date(vnMidnightUtcMs + fromOffsetMs).toISOString(),
    startToUtc: new Date(vnMidnightUtcMs + toOffsetMs).toISOString(),
  };
}

export function deriveBookability({ movieStatus, showtimeStatus, startAt, endAt, now }) {
  const nowMs = toTimestampMs(now);
  const startMs = toTimestampMs(startAt);
  const endMs = toTimestampMs(endAt);

  if (!PUBLIC_MOVIE_STATUSES.includes(movieStatus)) {
    return { isBookable: false, unavailableReason: 'CATALOG_UNAVAILABLE' };
  }
  if (showtimeStatus === 'completed' || nowMs >= endMs) {
    return { isBookable: false, unavailableReason: 'COMPLETED' };
  }
  if (showtimeStatus === 'started' || nowMs >= startMs) {
    return { isBookable: false, unavailableReason: 'STARTED' };
  }
  if (showtimeStatus !== 'on_sale') {
    return { isBookable: false, unavailableReason: 'NOT_ON_SALE' };
  }
  return { isBookable: true, unavailableReason: null };
}

export function validateActiveCouplePairs(activeSeats) {
  const groups = new Map();
  for (const seat of activeSeats) {
    if (seat.seat_type_code !== 'COUPLE') continue;
    if (!seat.seat_group_id) return false;
    groups.set(seat.seat_group_id, (groups.get(seat.seat_group_id) ?? 0) + 1);
  }
  for (const count of groups.values()) {
    if (count !== 2) return false;
  }
  return true;
}
