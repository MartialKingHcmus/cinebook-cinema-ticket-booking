import { formatVietnamCompactTime, formatVnd } from '../../lib/format.js';

export const SCOPE_LABELS = {
  GLOBAL: 'Toàn hệ thống',
  CLUSTER: 'Cụm rạp',
  CINEMA: 'Rạp chiếu',
};

export const SEAT_LABELS = { NORMAL: 'Ghế thường', VIP: 'Ghế VIP', COUPLE: 'Ghế đôi' };
export const STATUS_LABELS = { ACTIVE: 'Đang bật', INACTIVE: 'Đã tắt' };

export const scopeOptions = Object.entries(SCOPE_LABELS).map(([value, label]) => ({
  value,
  label,
}));
export const seatOptions = Object.entries(SEAT_LABELS).map(([value, label]) => ({ value, label }));
export const formatOptions = ['2D', '3D', 'IMAX'].map((value) => ({ value, label: value }));
export const anyFormat = { value: '', label: 'Mọi định dạng' };

export function formatRulePrice(price, seatType) {
  return formatVnd(price) + (seatType === 'COUPLE' ? ' / cặp' : ' / ghế');
}

export function scopeName(rule, cinemas, clusters) {
  if (rule.scopeType === 'GLOBAL') return SCOPE_LABELS.GLOBAL;
  const items = rule.scopeType === 'CINEMA' ? cinemas : clusters;
  return items.find(({ id }) => id === rule.scopeId)?.name ?? SCOPE_LABELS[rule.scopeType];
}

export function ruleValidity(rule, now) {
  if (rule.status === 'INACTIVE') return { label: STATUS_LABELS.INACTIVE, tone: 'muted' };
  if (rule.validFrom && Date.parse(rule.validFrom) > now) {
    return { label: 'Chưa đến hạn', tone: 'warning' };
  }
  if (rule.validTo && Date.parse(rule.validTo) <= now) {
    return { label: 'Hết hạn', tone: 'warning' };
  }
  return { label: 'Đang hiệu lực', tone: 'success' };
}

const vietnamInputFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function toVietnamDateInput(value) {
  if (!value) return '';
  const parts = Object.fromEntries(
    vietnamInputFormat.formatToParts(new Date(value)).map(({ type, value: text }) => [type, text]),
  );
  return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
}

export function pricingDatePayload(value, previous) {
  if (value === toVietnamDateInput(previous)) return previous ?? null;
  return value ? new Date(value + '+07:00').toISOString() : null;
}

export function validityDescription(rule) {
  const { validFrom, validTo } = rule;
  if (validFrom && validTo) {
    return (
      'Từ ' + formatVietnamCompactTime(validFrom) + '\nĐến ' + formatVietnamCompactTime(validTo)
    );
  }
  if (validFrom)
    return 'Từ ' + formatVietnamCompactTime(validFrom) + ' · Không giới hạn ngày kết thúc';
  if (validTo) return 'Đến ' + formatVietnamCompactTime(validTo);
  return 'Không giới hạn';
}
