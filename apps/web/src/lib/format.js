export const formatVnd = (amount) =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(amount);
export const formatVietnamTime = (value, options = {}) =>
  new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    dateStyle: 'medium',
    timeStyle: 'short',
    ...options,
  }).format(new Date(value));

const vietnamDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const vietnamClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const formatVietnamDate = (value) => vietnamDate.format(new Date(value));
export const formatVietnamClock = (value) => vietnamClock.format(new Date(value));
export const formatVietnamCompactTime = (value) =>
  formatVietnamClock(value) + ' · ' + formatVietnamDate(value);
