import { describe, expect, it } from 'vitest';
import { buildSinglePageJpegPdf } from './ticket-pdf.js';

describe('ticket-pdf generator', () => {
  it('wraps JPEG bytes into a valid single-page PDF 1.4 binary', () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdfBytes = buildSinglePageJpegPdf({
      jpegBytes: fakeJpeg,
      widthPx: 1800,
      heightPx: 740,
    });
    const text = new TextDecoder('latin1').decode(pdfBytes);

    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text).toContain('/Type /Page');
    expect(text).toContain('/Width 1800 /Height 740');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text).toContain(`/Length ${fakeJpeg.byteLength}`);
    expect(text).toContain('/MediaBox [0 0 648 266.4]');
    expect(text).toContain('xref\n0 6\n');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('rejects empty JPEG bytes or invalid dimensions', () => {
    expect(() =>
      buildSinglePageJpegPdf({ jpegBytes: new Uint8Array(), widthPx: 100, heightPx: 100 }),
    ).toThrow();
    expect(() =>
      buildSinglePageJpegPdf({ jpegBytes: new Uint8Array([1, 2]), widthPx: 0, heightPx: 100 }),
    ).toThrow();
  });
});
