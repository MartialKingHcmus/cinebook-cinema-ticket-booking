import { describe, expect, it } from 'vitest';
import { formatVietnamTime, formatVnd } from './format.js';

describe('Vietnam display formatting', () => {
  it('formats money in VND without fractional units', () => {
    expect(formatVnd(95000)).toContain('95.000');
  });
  it('formats UTC time in Vietnam timezone', () => {
    expect(formatVietnamTime('2026-12-20T12:30:00.000Z')).toContain('19:30');
  });
});
