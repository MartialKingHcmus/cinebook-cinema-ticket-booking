import { describe, expect, it } from 'vitest';
import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
import {
  formatComboList,
  formatSeatList,
  formatTicketList,
  formatVietnamDateTime,
  formatVndAmount,
  renderPlainTextEmail,
} from '../src/modules/templates/index.js';

async function loadSeededTemplates() {
  let inserted = [];
  const trx = () => ({
    insert: (rows) => {
      inserted = rows;
      return { onConflict: () => ({ ignore: async () => {} }) };
    },
    where: () => ({
      pluck: async () => inserted.map((row) => row.code),
    }),
  });
  await seed({ transaction: (callback) => callback(trx) });
  return Object.fromEntries(inserted.map((row) => [row.code, row]));
}

describe('Notification plain-text template renderer', () => {
  it('formats UTC timestamps in Asia/Ho_Chi_Minh including day rollover across midnight', () => {
    expect(formatVietnamDateTime('2026-11-29T13:00:00.000Z')).toBe('20:00 29/11/2026 (GMT+7)');
    expect(formatVietnamDateTime('2026-11-29T17:30:00.000Z')).toBe('00:30 30/11/2026 (GMT+7)');
    expect(() => formatVietnamDateTime('2026-11-29T20:00:00+07:00')).toThrow();
    expect(() => formatVietnamDateTime('not-a-date')).toThrow();
    expect(formatVietnamDateTime('2028-02-29T00:00:00Z')).toBe('07:00 29/02/2028 (GMT+7)');
  });

  it.each(['2026-02-30', '2026-02-29', '2026-04-31'])('rejects impossible date %s', (date) => {
    expect(() => formatVietnamDateTime(`${date}T09:00:00Z`)).toThrow();
  });

  it('formats VND amounts, seats, empty combos and ticket lists safely', () => {
    expect(formatVndAmount(115000)).toBe('115.000');
    expect(formatVndAmount(1295000)).toBe('1.295.000');
    expect(() => formatVndAmount(0)).toThrow();

    expect(formatSeatList(['F05', 'F06'])).toBe('F05, F06');
    expect(formatComboList([])).toBe('Không có');
    expect(
      formatComboList([
        { name: 'Combo Bắp Nước 1', quantity: 1 },
        { name: 'Nước Suối', quantity: 2 },
      ]),
    ).toBe('Combo Bắp Nước 1 x1, Nước Suối x2');

    const renderedTickets = formatTicketList([
      {
        ticketCode: 'TK7M9P2Q8X',
        seatCode: 'F05',
        qrToken: 'CBK.c2VjcmV0LXFyLXRva2VuLTE',
      },
      {
        ticketCode: 'TK3N8R5W2Z',
        seatCode: 'F06',
        qrToken: 'CBK.c2VjcmV0LXFyLXRva2VuLTI',
      },
    ]);
    expect(renderedTickets).toBe('- Ghế F05 | Mã vé: TK7M9P2Q8X\n- Ghế F06 | Mã vé: TK3N8R5W2Z');
    expect(renderedTickets).not.toContain('CBK.');
  });

  it('renders VERIFY_EMAIL seeded template with Vietnam expiry time', async () => {
    const templates = await loadSeededTemplates();
    const { subject, text } = renderPlainTextEmail({
      template: templates.VERIFY_EMAIL,
      recipientName: 'Nguyễn Văn A',
      payload: {
        actionUrl: 'https://web.example.test/verify-email?token=fixture-verify',
        expiresAt: '2026-12-11T13:00:00.000Z',
      },
    });

    expect(subject).toBe('[Cinebook] Xác thực địa chỉ email tài khoản của bạn');
    expect(text).toContain('Chào Nguyễn Văn A,');
    expect(text).toContain('https://web.example.test/verify-email?token=fixture-verify');
    expect(text).toContain('20:00 11/12/2026 (GMT+7)');
    expect(text).not.toMatch(/\{\{[^}]+\}\}/);
  });

  it('renders PASSWORD_RESET seeded template with Vietnam expiry time', async () => {
    const templates = await loadSeededTemplates();
    const { subject, text } = renderPlainTextEmail({
      template: templates.PASSWORD_RESET,
      recipientName: 'Trần Thị B',
      payload: {
        actionUrl: 'https://web.example.test/reset-password?token=fixture-reset',
        expiresAt: '2026-12-11T17:15:00.000Z',
      },
    });

    expect(subject).toBe('[Cinebook] Yêu cầu đặt lại mật khẩu');
    expect(text).toContain('Chào Trần Thị B,');
    expect(text).toContain('https://web.example.test/reset-password?token=fixture-reset');
    expect(text).toContain('00:15 12/12/2026 (GMT+7)');
    expect(text).not.toMatch(/\{\{[^}]+\}\}/);
  });

  it('renders BOOKING_TICKETS_QR with combos, multiple seats and never leaks qrToken', async () => {
    const templates = await loadSeededTemplates();
    const secretTokenA = 'CBK.dGhpcy1pcy1hLWZpeHR1cmUtcXItdG9rZW4tMQ';
    const secretTokenB = 'CBK.dGhpcy1pcy1hLWZpeHR1cmUtcXItdG9rZW4tMg';

    const { subject, text } = renderPlainTextEmail({
      template: templates.BOOKING_TICKETS_QR,
      recipientName: 'Nguyễn Văn A',
      payload: {
        bookingCode: 'CBK9F4K2M8',
        movieTitle: 'Dune: Part Two',
        cinemaName: 'Cinebook Nguyễn Du',
        roomName: 'Phòng 02',
        showtimeStartIso: '2026-11-29T13:00:00.000Z',
        seats: ['F05', 'F06'],
        combos: [{ name: 'Combo Bắp Nước 1', quantity: 1 }],
        totalVnd: 295000,
        tickets: [
          { ticketCode: 'TK7M9P2Q8X', seatCode: 'F05', qrToken: secretTokenA },
          { ticketCode: 'TK3N8R5W2Z', seatCode: 'F06', qrToken: secretTokenB },
        ],
      },
    });

    expect(subject).toBe('[Cinebook] Đặt vé thành công – Vé điện tử của bạn');
    expect(text).toContain('MÃ ĐẶT VÉ: CBK9F4K2M8');
    expect(text).toContain('- Phim: Dune: Part Two');
    expect(text).toContain('- Rạp: Cinebook Nguyễn Du');
    expect(text).toContain('- Phòng chiếu: Phòng 02');
    expect(text).toContain('- Suất chiếu: 20:00 29/11/2026 (GMT+7)');
    expect(text).toContain('- Ghế: F05, F06');
    expect(text).toContain('- Combo bắp nước: Combo Bắp Nước 1 x1');
    expect(text).toContain('- Tổng thanh toán: 295.000 VND');
    expect(text).toContain('- Ghế F05 | Mã vé: TK7M9P2Q8X\n- Ghế F06 | Mã vé: TK3N8R5W2Z');
    expect(text).not.toContain(secretTokenA);
    expect(text).not.toContain(secretTokenB);
    expect(text).not.toMatch(/\{\{[^}]+\}\}/);
  });

  it('renders BOOKING_TICKETS_QR cleanly when there are no combos', async () => {
    const templates = await loadSeededTemplates();
    const { text } = renderPlainTextEmail({
      template: templates.BOOKING_TICKETS_QR,
      recipientName: 'Khách Vãng Lai',
      payload: {
        bookingCode: 'CBK1A2B3C4',
        movieTitle: 'Demo Movie',
        cinemaName: 'Cinebook',
        roomName: 'Phòng 01',
        showtimeStartIso: '2026-12-11T13:00:00.000Z',
        seats: ['A01'],
        combos: [],
        totalVnd: 115000,
        tickets: [{ ticketCode: 'TK11111111', seatCode: 'A01', qrToken: 'CBK.Zml4dHVyZQ' }],
      },
    });

    expect(text).toContain('- Ghế: A01');
    expect(text).toContain('- Combo bắp nước: Không có');
    expect(text).toContain('- Tổng thanh toán: 115.000 VND');
    expect(text).toContain('- Ghế A01 | Mã vé: TK11111111');
  });

  const authInput = {
    template: {
      code: 'VERIFY_EMAIL',
      subject_template: '{{recipientName}}',
      body_template: '{{recipientName}}{{expiresAt}}',
    },
    recipientName: 'A',
    payload: {
      actionUrl: 'http://localhost:5173/verify?token=fixture',
      expiresAt: '2026-12-11T13:00:00.123456Z',
    },
  };

  it.each(['subject_template', 'body_template'])(
    'validates original placeholders in %s',
    (field) => {
      const render = (placeholder) =>
        renderPlainTextEmail({
          ...authInput,
          template: { ...authInput.template, [field]: 'OK {{recipientName}} ' + placeholder },
          payload: { ...authInput.payload, expiresAt: '2026-12-11T13:00:00Z' },
        });
      for (const malformed of [
        '{{ actionUrl }}',
        '{{}}',
        '{{bad-key}}',
        '{{name}',
        'name}}',
        '{{{recipientName}}}',
        '{{a{{recipientName}}b}}',
      ]) {
        expect(() => render(malformed)).toThrow('Malformed template placeholder');
      }
      for (const unknown of ['{{toString}}', '{{bookingCode}}']) {
        expect(() => render(unknown)).toThrow('Unknown template placeholder');
      }
    },
  );

  it('keeps placeholder-like recipient data literal in both fields and accepts UTC fractions', () => {
    const recipientName = 'A {{actionUrl}} {{ bad }} {{unknown}}';
    expect(renderPlainTextEmail({ ...authInput, recipientName })).toEqual({
      subject: recipientName,
      text: recipientName + '20:00 11/12/2026 (GMT+7)',
    });
  });

  it('requires a non-empty display name, web URL and UTC date-time with seconds', () => {
    expect(renderPlainTextEmail(authInput).subject).toBe('A');
    for (const recipientName of ['', '   ', '\u0000']) {
      expect(() => renderPlainTextEmail({ ...authInput, recipientName })).toThrow();
    }
    for (const invalid of [
      { actionUrl: '/verify' },
      { actionUrl: 'ftp://example.test/verify' },
      { expiresAt: '2026-12-11T13:00Z' },
      { expiresAt: '2026-12-11T13:00:00+00:00' },
    ]) {
      expect(() =>
        renderPlainTextEmail({ ...authInput, payload: { ...authInput.payload, ...invalid } }),
      ).toThrow();
    }
  });

  it('prevents second-order placeholder expansion and strips CRLF header injection', async () => {
    const templates = await loadSeededTemplates();
    const { subject, text } = renderPlainTextEmail({
      template: {
        ...templates.VERIFY_EMAIL,
        subject_template: 'Xin chào\r\nBcc: attacker@example.invalid',
      },
      recipientName: 'Khách {{actionUrl}}\r\nInjected',
      payload: {
        actionUrl: 'https://web.example.test/verify-email?token=fixture-verify',
        expiresAt: '2026-12-11T13:00:00.000Z',
      },
    });

    expect(subject).toBe('Xin chào Bcc: attacker@example.invalid');
    expect(subject).not.toMatch(/[\r\n]/);
    expect(text).toContain('Chào Khách {{actionUrl}} Injected,');
  });

  it('rejects malformed action links and preserves encoded token characters', async () => {
    const { VERIFY_EMAIL: template } = await loadSeededTemplates();
    const render = (actionUrl) =>
      renderPlainTextEmail({
        template,
        recipientName: 'Demo',
        payload: { actionUrl, expiresAt: '2026-12-11T13:00:00Z' },
      });

    for (const token of ['a\nb', 'a\rb', 'a\tb', 'a b', 'a\u0000b']) {
      expect(() => render('https://web.example.test/verify?token=' + token)).toThrow();
    }
    const url = 'https://web.example.test/verify?token=a%2Bb%3D';
    expect(render(url).text).toContain(url);
  });

  it('keeps action links out of the subject even if the template is misconfigured', async () => {
    const templates = await loadSeededTemplates();
    expect(() =>
      renderPlainTextEmail({
        template: { ...templates.PASSWORD_RESET, subject_template: '{{actionUrl}}' },
        recipientName: 'Demo',
        payload: {
          actionUrl: 'https://web.example.test/reset?token=fixture',
          expiresAt: '2026-12-11T13:00:00Z',
        },
      }),
    ).toThrow('Action URLs are only allowed in the email body');
  });

  it('rejects unknown placeholders, extra payload fields and invalid payloads', async () => {
    const templates = await loadSeededTemplates();

    expect(() =>
      renderPlainTextEmail({
        template: {
          ...templates.BOOKING_TICKETS_QR,
          body_template: 'Bad {{qrToken}}',
        },
        recipientName: 'Demo',
        payload: {
          bookingCode: 'CBK9F4K2M8',
          movieTitle: 'Demo Movie',
          cinemaName: 'Cinebook',
          roomName: 'Phòng 01',
          showtimeStartIso: '2026-12-11T13:00:00.000Z',
          seats: ['A01'],
          combos: [],
          totalVnd: 115000,
          tickets: [{ ticketCode: 'TK1', seatCode: 'A01', qrToken: 'CBK.x' }],
        },
      }),
    ).toThrow('Unknown template placeholder: qrToken');

    expect(() =>
      renderPlainTextEmail({
        template: templates.VERIFY_EMAIL,
        recipientName: 'Demo',
        payload: {
          actionUrl: 'https://web.example.test/verify-email?token=fixture',
          expiresAt: '2026-12-11T13:00:00.000Z',
          unexpected: 'boom',
        },
      }),
    ).toThrow();
  });
});
