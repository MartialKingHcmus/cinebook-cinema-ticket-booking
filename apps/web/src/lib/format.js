const VIETNAM_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const DATE_PARTS = { day: '2-digit', month: '2-digit', year: 'numeric' };
const vietnamDate = new Intl.DateTimeFormat('vi-VN', {
  ...DATE_PARTS,
  timeZone: VIETNAM_TIME_ZONE,
});
const vietnamClock = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VIETNAM_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });

function validDate(value) {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export const formatVnd = (amount) => vnd.format(amount);

export function formatVietnamDate(value, options) {
  const date = validDate(value);
  if (!date) return '—';
  const formatter = options
    ? new Intl.DateTimeFormat('vi-VN', { ...options, timeZone: VIETNAM_TIME_ZONE })
    : vietnamDate;
  if (
    options?.day === '2-digit' &&
    options.month === '2-digit' &&
    Object.keys(options).length === 2
  ) {
    return formatter
      .formatToParts(date)
      .map((part) => (part.type === 'literal' ? '/' : part.value))
      .join('');
  }
  return formatter.format(date);
}

export function formatVietnamClock(value) {
  const date = validDate(value);
  return date ? vietnamClock.format(date) : '—';
}

export function formatVietnamTime(value) {
  const date = validDate(value);
  return date ? vietnamClock.format(date) + ' ' + vietnamDate.format(date) : '—';
}

export function formatVietnamCompactTime(value) {
  const date = validDate(value);
  return date ? vietnamClock.format(date) + ' · ' + vietnamDate.format(date) : '—';
}
