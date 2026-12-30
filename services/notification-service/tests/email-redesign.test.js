import { describe, expect, it, vi } from 'vitest';
import {
  generateBookingTicketsPdfBuffer,
  loadBookingArtworkBuffers,
  normalizeEmailArtworkUrl,
  renderHtmlEmail,
  sendTemplateEmail,
} from '../src/modules/templates/index.js';
import {
  isSafeLocalAssetPath,
  resolveEmailQrImageUrl,
} from '../src/modules/templates/movie-artwork.js';
import { loadSeededTemplates } from './seeded-templates.js';

const WEB_ORIGIN = 'https://cinebook.example.test';
const EMAIL_QR_ORIGIN = 'https://api.cinebook.example.test';
const SAMPLE_QR_PATH =
  '/api/v1/tickets/email-qr/01937651-8f2a-7c10-9a11-000000000099/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_-';

function makeBookingPayload(count = 2, overrides = {}) {
  const tickets = Array.from({ length: count }, (_, idx) => ({
    ticketCode: `TK${String(idx + 1).padStart(8, '0')}`,
    seatCode: `B${String(idx + 1).padStart(2, '0')}`,
    qrToken: `CBK.fixture-token-${idx + 1}-abcdefghijklmnopqrstuvwxyz`,
    qrImagePath: SAMPLE_QR_PATH,
  }));
  return {
    bookingCode: 'CBKPEER6QEXHG',
    movieTitle: 'Avengers: Ngày Tận Thế',
    posterUrl:
      'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0d006955c37029794907.webp',
    backdropUrl: '/reference-medi-cine/backdrops/avengers.webp',
    cinemaName: 'CGV Vincom Landmark 81',
    roomName: 'Phòng 01',
    showtimeStartIso: '2026-12-30T11:00:00.000Z',
    showtimeEndIso: '2026-12-30T13:30:00.000Z',
    seats: tickets.map((t) => t.seatCode),
    combos: [{ name: 'Combo 1', quantity: 1 }],
    totalVnd: count * 112500,
    tickets,
    ...overrides,
  };
}

describe('Email artwork allowlist & URL safety', () => {
  it('accepts allowlisted HTTPS hosts and safe local project paths only', () => {
    expect(
      normalizeEmailArtworkUrl('https://cdn.moveek.com/poster.webp', { webOrigin: WEB_ORIGIN }),
    ).toBe('https://cdn.moveek.com/poster.webp');
    expect(
      normalizeEmailArtworkUrl('https://image.tmdb.org/t/p/w780/abc.jpg', {
        webOrigin: WEB_ORIGIN,
      }),
    ).toBe('https://image.tmdb.org/t/p/w780/abc.jpg');
    expect(
      normalizeEmailArtworkUrl('/reference-medi-cine/backdrops/avengers.webp', {
        webOrigin: WEB_ORIGIN,
      }),
    ).toBe('https://cinebook.example.test/reference-medi-cine/backdrops/avengers.webp');

    for (const unsafe of [
      'http://cdn.moveek.com/poster.webp',
      'https://evil.example.com/poster.webp',
      'https://user:pass@cdn.moveek.com/poster.webp',
      'javascript:alert(1)',
      'data:image/png;base64,abc',
      '//evil.example.com/a.webp',
      '/../secret.env',
      '/reference-medi-cine/%2e%2e/secret',
    ]) {
      expect(normalizeEmailArtworkUrl(unsafe, { webOrigin: WEB_ORIGIN })).toBeNull();
    }
    expect(isSafeLocalAssetPath('/reference-medi-cine/backdrops/avengers.webp')).toBe(true);
    expect(isSafeLocalAssetPath('/../etc/passwd')).toBe(false);
  });

  it('builds signed email QR image URL only for valid paths and origins', () => {
    expect(resolveEmailQrImageUrl(SAMPLE_QR_PATH, EMAIL_QR_ORIGIN)).toBe(
      `${EMAIL_QR_ORIGIN}${SAMPLE_QR_PATH}`,
    );
    expect(resolveEmailQrImageUrl('/api/v1/tickets/raw/CBK.secret', EMAIL_QR_ORIGIN)).toBeNull();
    expect(resolveEmailQrImageUrl(SAMPLE_QR_PATH, 'javascript:alert(1)')).toBeNull();
    expect(resolveEmailQrImageUrl(undefined, EMAIL_QR_ORIGIN)).toBeNull();
  });

  it('loads real local backdrop assets from default repo public root without network access', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network must not be called'));
    const artwork = await loadBookingArtworkBuffers({
      posterUrl: null,
      backdropUrl: '/reference-medi-cine/backdrops/avengers.webp',
      webOrigin: WEB_ORIGIN,
      fetchImpl,
    });
    expect(artwork.backdropBuffer).not.toBeNull();
    expect(artwork.backdropBuffer.byteLength).toBeGreaterThan(1000);
    expect(artwork.usedBlurredPosterFallback).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns null gracefully when remote artwork fetch fails or redirects', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('redirect blocked'));
    const artwork = await loadBookingArtworkBuffers({
      posterUrl: 'https://cdn.moveek.com/missing.webp',
      backdropUrl: 'https://image.tmdb.org/missing.jpg',
      webOrigin: WEB_ORIGIN,
      fetchImpl,
      publicRoot: 'Z:/does-not-exist-path',
    });
    expect(artwork.posterBuffer).toBeNull();
    expect(artwork.backdropBuffer).toBeNull();
  });
});

describe('HTML email redesign (all 5 templates)', () => {
  it('escapes HTML injection payloads in booking emails and preserves horizontal layout', () => {
    const html = renderHtmlEmail({
      templateCode: 'BOOKING_TICKETS_QR',
      recipientName: 'An <script>alert(1)</script>',
      payload: makeBookingPayload(2, {
        movieTitle: '<b>Phim</b> "Độc" & Lạ',
        cinemaName: 'Rạp <img src=x onerror=alert(1)>',
      }),
      webOrigin: WEB_ORIGIN,
      emailQrOrigin: EMAIL_QR_ORIGIN,
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;Phim&lt;/b&gt; &quot;Độc&quot; &amp; Lạ');
    expect(html).toContain('width="72%"');
    expect(html).toContain('width="28%"');
    expect(html).toContain('table-layout:fixed');
    expect(html).toContain('Vé 01/02');
    expect(html).toContain('Vé 02/02');
    expect(html).toContain(`href="${WEB_ORIGIN}/bookings/CBKPEER6QEXHG"`);
    expect(html).not.toContain('/booking-lookup');
    expect(html).toContain(`${EMAIL_QR_ORIGIN}${SAMPLE_QR_PATH}`);
    expect(html).not.toContain('CBK.fixture-token-1');
  });

  it('falls back to PDF guidance when qrImagePath is absent', () => {
    const payload = makeBookingPayload(1);
    delete payload.tickets[0].qrImagePath;
    const html = renderHtmlEmail({
      templateCode: 'BOOKING_TICKETS_QR',
      recipientName: 'Nguyễn Văn An',
      payload,
      webOrigin: WEB_ORIGIN,
      emailQrOrigin: EMAIL_QR_ORIGIN,
    });
    expect(html).toContain('Mở tệp <strong>PDF</strong>');
    expect(html).not.toContain('/api/v1/tickets/email-qr/');
  });

  it('renders auth and refund emails with no QR or PDF on refund templates', async () => {
    const templates = await loadSeededTemplates();
    for (const code of ['VERIFY_EMAIL', 'PASSWORD_RESET']) {
      const html = renderHtmlEmail({
        templateCode: code,
        recipientName: 'Nguyễn Văn An',
        payload: {
          actionUrl: `${WEB_ORIGIN}/action?token=fixture`,
          expiresAt: '2026-12-30T11:00:00.000Z',
        },
        webOrigin: WEB_ORIGIN,
      });
      expect(html).toContain('CINEBOOK');
      expect(html).toContain(code === 'VERIFY_EMAIL' ? 'Xác thực email' : 'Đặt lại mật khẩu');
    }

    for (const code of ['BOOKING_CANCELLED', 'LATE_PAYMENT_REFUNDED']) {
      const transport = {
        sendMail: vi.fn().mockResolvedValue({ accepted: ['demo@example.test'] }),
      };
      const message = {
        templateCode: code,
        recipientEmail: 'demo@example.test',
        recipientName: 'Nguyễn Văn An',
        payload: {
          bookingCode: 'CBK9F4K2M8',
          movieTitle: 'Avengers: Ngày Tận Thế',
          posterUrl: 'https://cdn.moveek.com/poster.webp',
          cinemaName: 'CGV Vincom Landmark 81',
          roomName: 'Phòng 01',
          showtimeStartIso: '2026-12-30T11:00:00.000Z',
          refundedAt: '2026-12-29T07:30:00.000Z',
          refundedAmountVnd: 225000,
        },
      };
      const res = await sendTemplateEmail({
        transport,
        from: 'no-reply@cinebook.test',
        webOrigin: WEB_ORIGIN,
        template: templates[code],
        message,
      });
      expect(res).toEqual({ outcome: 'SENT' });
      const [sent] = transport.sendMail.mock.calls[0];
      expect(sent.attachments).toEqual([]);
      expect(sent.html).toContain('225.000');
      expect(sent.html).not.toContain('email-qr');
      if (code === 'BOOKING_CANCELLED') {
        await sendTemplateEmail({
          transport,
          from: 'no-reply@cinebook.test',
          webOrigin: WEB_ORIGIN,
          template: templates[code],
          message: {
            ...message,
            payload: { ...message.payload, refundMethod: 'MANUAL_SIMULATED' },
          },
        });
        const [demo] = transport.sendMail.mock.calls[1];
        expect(demo.subject).toContain('Sandbox');
        for (const content of [demo.html, demo.text])
          expect(content).toContain('Không có chuyển tiền thực tế');
      }
      if (code === 'LATE_PAYMENT_REFUNDED') {
        expect(sent.html).toContain('chưa phát hành vé');
      } else {
        expect(sent.html).toContain('hết hiệu lực');
      }
    }
  });
});

describe('Horizontal PDF ticket generation', () => {
  it.each([1, 2, 8])(
    'generates a compact %i-page horizontal PDF buffer under 2 MB',
    async (count) => {
      const payload = makeBookingPayload(count);
      const pdfBuffer = await generateBookingTicketsPdfBuffer({
        payload,
        artwork: { posterBuffer: null, backdropBuffer: null },
      });
      expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
      expect(pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(pdfBuffer.byteLength).toBeLessThan(2 * 1024 * 1024);
      const pageMatches = pdfBuffer.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) ?? [];
      expect(pageMatches.length).toBe(count);
    },
  );

  it('renders cancel reason on BOOKING_CANCELLED email and escapes HTML', () => {
    const html = renderHtmlEmail({
      templateCode: 'BOOKING_CANCELLED',
      recipientName: 'Nguyễn Văn An',
      payload: {
        bookingCode: 'CBKREASON01',
        movieTitle: 'Mùa gió qua sân',
        posterUrl: 'https://cdn.moveek.com/storage/media/cache/short/poster.jpg',
        cinemaName: 'Cinebook Nguyễn Du',
        roomName: 'Phòng 01',
        showtimeStartIso: '2026-12-30T11:00:00.000Z',
        refundedAt: '2026-12-29T07:30:00.000Z',
        refundedAmountVnd: 80000,
        reasonLabel: 'Sự cố <script>vận hành</script>',
      },
      webOrigin: 'https://cinebook.example.test',
    });
    expect(html).toContain('Lý do hủy');
    expect(html).toContain('Sự cố &lt;script&gt;vận hành&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('renders REFUND_REJECTED email cloned from refund layout without QR or PDF', () => {
    const html = renderHtmlEmail({
      templateCode: 'REFUND_REJECTED',
      recipientName: 'Phạm Gia Hân',
      payload: {
        bookingCode: 'CBKREJECT01',
        movieTitle: 'Hẻm nhỏ nhiều chuyện',
        posterUrl: 'https://cdn.moveek.com/storage/media/cache/short/poster.jpg',
        cinemaName: 'Cinebook Nguyễn Du',
        roomName: 'Phòng 02',
        showtimeStartIso: '2026-12-30T13:00:00.000Z',
        rejectedAt: '2026-12-30T04:00:00.000Z',
        amountVnd: 80000,
        reasonLabel: 'Không tìm thấy giao dịch hoàn tiền',
      },
      webOrigin: 'https://cinebook.example.test',
    });
    expect(html).toContain('Yêu cầu hoàn tiền bị từ chối');
    expect(html).toContain('Lý do từ chối');
    expect(html).toContain('Không tìm thấy giao dịch hoàn tiền');
    expect(html).toContain('80.000 ₫');
    expect(html).toContain('Đơn đặt vé vẫn còn hiệu lực nếu chưa đến giờ chiếu');
    expect(html).toContain('https://cinebook.example.test/bookings/CBKREJECT01');
    expect(html).not.toContain('email-qr');
    expect(html).not.toContain('MÃ VÉ');
  });

  it('renders CANCELLATION_RECEIVED email without QR or PDF', () => {
    const html = renderHtmlEmail({
      templateCode: 'CANCELLATION_RECEIVED',
      recipientName: 'Nguyễn Minh Khôi',
      payload: {
        bookingCode: 'CBKRECV01',
        movieTitle: 'Chuyến tàu cuối cùng',
        posterUrl: 'https://cdn.moveek.com/storage/media/cache/short/poster.jpg',
        cinemaName: 'Cinebook Nguyễn Du',
        roomName: 'Phòng 01',
        showtimeStartIso: '2026-12-30T11:00:00.000Z',
        requestedAt: '2026-12-30T05:00:00.000Z',
        amountVnd: 80000,
        reasonLabel: 'Yêu cầu hủy từ khách hàng',
      },
      webOrigin: 'https://cinebook.example.test',
    });
    expect(html).toContain('Đã tiếp nhận yêu cầu hủy');
    expect(html).toContain('Lý do hủy');
    expect(html).toContain('Yêu cầu hủy từ khách hàng');
    expect(html).toContain('80.000 ₫');
    expect(html).toContain('https://cinebook.example.test/bookings/CBKRECV01');
    expect(html).not.toContain('email-qr');
  });
});
