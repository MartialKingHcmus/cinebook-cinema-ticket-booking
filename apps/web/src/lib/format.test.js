import { describe, expect, it } from 'vitest';
import { formatVietnamClock, formatVietnamDate, formatVietnamTime, formatVnd } from './format.js';

describe('Vietnam display formatting', () => {
  it('formats money in VND without fractional units', () => {
    expect(formatVnd(95000)).toContain('95.000');
  });
  it('formats the calendar date and clock in Vietnam', () => {
    const value = '2026-12-20T12:30:00.000Z';
    expect(formatVietnamDate(value)).toBe('20/12/2026');
    expect(formatVietnamDate('2026-12-20')).toBe('20/12/2026');
    expect(formatVietnamDate(value, { day: '2-digit', month: '2-digit' })).toBe('20/12');
    expect(formatVietnamClock(value)).toBe('19:30');
    expect(formatVietnamTime(value)).toBe('19:30 20/12/2026');
  });

  it('uses 00:00 at midnight and advances the calendar day from UTC', () => {
    const value = Date.parse('2026-12-20T17:00:00.000Z');
    expect(formatVietnamClock(value)).toBe('00:00');
    expect(formatVietnamTime(value)).toBe('00:00 21/12/2026');
  });

  it.each([undefined, null, '', 'bad date', new Date(NaN)])(
    'shows a placeholder for %s',
    (value) => {
      expect(formatVietnamDate(value)).toBe('—');
      expect(formatVietnamClock(value)).toBe('—');
      expect(formatVietnamTime(value)).toBe('—');
    },
  );
});
