// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildQrSvgPath, decodeAlignedQrImageData, encodeQrMatrix } from './qr-code.js';

function rasterizeQrToImageData(modules, scale = 4, quietZone = 4) {
  const size = modules.length;
  const total = (size + quietZone * 2) * scale;
  const data = new Uint8ClampedArray(total * total * 4);
  data.fill(255);

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (!modules[r][c]) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        const y = (r + quietZone) * scale + dy;
        for (let dx = 0; dx < scale; dx += 1) {
          const x = (c + quietZone) * scale + dx;
          const idx = (y * total + x) * 4;
          data[idx] = 9;
          data[idx + 1] = 14;
          data[idx + 2] = 23;
          data[idx + 3] = 255;
        }
      }
    }
  }

  return { data, width: total, height: total };
}

function assertFinderAt(modules, top, left) {
  for (let dr = 0; dr < 7; dr += 1) {
    for (let dc = 0; dc < 7; dc += 1) {
      const expected =
        dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
      expect(modules[top + dr][left + dc]).toBe(expected);
    }
  }
}

describe('QR Code encoder & aligned decoder (ISO/IEC 18004 Level M)', () => {
  it('encodes short, real Cinebook CBK tokens, max-length tokens, and UTF-8 payloads with valid finder/timing/dark modules', () => {
    const cases = [
      { value: 'CBK.test', minVersion: 1 },
      { value: 'CBK.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcDE', minVersion: 3 },
      { value: `CBK.${'A1b2C3d4'.repeat(16)}`, minVersion: 7 },
      { value: 'Vé xem phim Cinebook 2026', minVersion: 2 },
    ];

    for (const item of cases) {
      const qr = encodeQrMatrix(item.value);
      expect(qr.version).toBeGreaterThanOrEqual(item.minVersion);
      expect(qr.version).toBeLessThanOrEqual(10);
      expect(qr.size).toBe(qr.version * 4 + 17);
      expect(qr.modules).toHaveLength(qr.size);

      assertFinderAt(qr.modules, 0, 0);
      assertFinderAt(qr.modules, 0, qr.size - 7);
      assertFinderAt(qr.modules, qr.size - 7, 0);

      for (let i = 8; i < qr.size - 8; i += 1) {
        expect(qr.modules[6][i]).toBe(i % 2 === 0);
        expect(qr.modules[i][6]).toBe(i % 2 === 0);
      }
      expect(qr.modules[4 * qr.version + 9][8]).toBe(true);

      const path = buildQrSvgPath(qr.modules, 4);
      expect(path).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);
    }
  });

  it('round-trips Cinebook CBK tokens through RGBA rasterization and decodeAlignedQrImageData', () => {
    const tokens = [
      'CBK.9F4K2M8X7Q1Z',
      'CBK.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcDE',
      'CBK.qR7tY9uI2oP5aS8dF1gH4jK6lZ0xC3vB8nM2wE5rT7yU9iO1pA4sD6fG8hJ0kL2z',
    ];

    for (const token of tokens) {
      const qr = encodeQrMatrix(token);
      const imageData = rasterizeQrToImageData(qr.modules, 4, 4);
      expect(decodeAlignedQrImageData(imageData)).toBe(token);
    }
  });

  it('rejects empty or oversized payloads cleanly', () => {
    expect(() => encodeQrMatrix('')).toThrow(RangeError);
    expect(() => encodeQrMatrix('X'.repeat(214))).toThrow(RangeError);
  });
});
