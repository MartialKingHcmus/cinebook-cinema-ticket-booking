import { describe, expect, it, vi } from 'vitest';
import { createResendEmailService } from '../src/modules/bookings/resend-email-service.js';
import { deriveQrToken, hashQrToken } from '../src/modules/bookings/crypto.js';

const QR_SECRET = 'test-qr-secret-at-least-32-chars-long';
const BOOKING_ID = 'b1000000-0000-4000-8000-000000000010';
const TICKET_ID = 'e1000000-0000-4000-8000-000000000010';
const USER_ID = '11111111-1111-4111-8111-111111111111';

function makeFixture({
  userId = USER_ID,
  guestEmail = null,
  status = 'CONFIRMED',
  resendCount = 0,
  snapshotOverride = undefined,
} = {}) {
  const token = deriveQrToken(TICKET_ID, 1, QR_SECRET);
  const booking = {
    id: BOOKING_ID,
    bookingCode: 'CBKRESEND01',
    userId,
    guestEmail,
    status,
    notificationResendCount: resendCount,
  };
  const defaultSnapshot = {
    bookingCode: 'CBKRESEND01',
    recipientEmail: guestEmail ?? 'customer@example.test',
    recipientName: 'Nguyễn Minh Khôi',
    movieTitle: 'Chuyến tàu cuối cùng',
    cinemaName: 'Cinebook Nguyễn Du',
    roomName: 'Phòng 01',
    showtimeStartIso: '2027-06-16T07:00:00.000Z',
    showtimeEndIso: '2027-06-16T09:00:00.000Z',
    seats: ['A01'],
    combos: [],
    totalVnd: 80000,
    tickets: [
      {
        id: TICKET_ID,
        ticketCode: 'TKRESEND01',
        seatCode: 'A01',
        qrKeyVersion: 1,
        qrTokenHash: hashQrToken(token),
      },
    ],
  };

  const incrementBookingNotificationResendCount = vi.fn(async ({ expectedCount }) => {
    if (booking.notificationResendCount !== expectedCount) return null;
    booking.notificationResendCount += 1;
    return { ...booking };
  });

  const store = {
    withTransaction: async (fn) =>
      fn({
        findBookingSummaryByCodeUnlocked: async () => ({ ...booking }),
        lockBookingForUpdate: async () => ({ ...booking }),
        readBookingTicketEmailSnapshot: async () =>
          snapshotOverride === undefined ? defaultSnapshot : snapshotOverride,
        getClock: async () => new Date('2026-12-30T05:00:00.000Z'),
        incrementBookingNotificationResendCount,
      }),
  };
  const sendBookingTicketsEmail = vi.fn(async () => ({
    notificationId: 'c1000000-0000-4000-8000-000000000010',
    status: 'QUEUED',
  }));
  const service = createResendEmailService({
    store,
    notificationClient: { sendBookingTicketsEmail },
    qrSecret: QR_SECRET,
    qrKeyVersion: 1,
  });

  return { service, sendBookingTicketsEmail, incrementBookingNotificationResendCount, booking };
}

describe('createResendEmailService', () => {
  it('queues resend for authenticated customer owner with incremented sequence key', async () => {
    const { service, sendBookingTicketsEmail } = makeFixture({ resendCount: 1 });
    const result = await service.resendBookingTicketsEmail({
      bookingCode: 'CBKRESEND01',
      userId: USER_ID,
    });

    expect(result).toEqual({
      statusCode: 202,
      data: { bookingCode: 'CBKRESEND01', notificationStatus: 'QUEUED' },
    });
    expect(sendBookingTicketsEmail).toHaveBeenCalledTimes(1);
    expect(sendBookingTicketsEmail.mock.calls[0][1]).toEqual({
      idempotencyKey: `notify:booking-resend:${BOOKING_ID}:2`,
    });
  });

  it('allows guest resend with case-insensitive matching email', async () => {
    const { service, sendBookingTicketsEmail } = makeFixture({
      userId: null,
      guestEmail: 'guest@example.test',
    });
    const result = await service.resendBookingTicketsEmail({
      bookingCode: 'CBKRESEND01',
      email: '  GUEST@example.test ',
    });
    expect(result.statusCode).toBe(202);
    expect(sendBookingTicketsEmail).toHaveBeenCalledTimes(1);
  });

  it('fails closed with 404 on ownership mismatch or wrong guest email', async () => {
    const customerCase = makeFixture({ userId: USER_ID });
    await expect(
      customerCase.service.resendBookingTicketsEmail({
        bookingCode: 'CBKRESEND01',
        userId: '22222222-2222-4222-8222-222222222222',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'BOOKING_NOT_FOUND' });
    expect(customerCase.sendBookingTicketsEmail).not.toHaveBeenCalled();

    const guestCase = makeFixture({ userId: null, guestEmail: 'guest@example.test' });
    await expect(
      guestCase.service.resendBookingTicketsEmail({
        bookingCode: 'CBKRESEND01',
        email: 'other@example.test',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'BOOKING_NOT_FOUND' });
    expect(guestCase.sendBookingTicketsEmail).not.toHaveBeenCalled();
  });

  it('rejects non-confirmed bookings, redacted PII, and max resend count', async () => {
    const cancelled = makeFixture({ status: 'CANCELLED' });
    await expect(
      cancelled.service.resendBookingTicketsEmail({ bookingCode: 'CBKRESEND01', userId: USER_ID }),
    ).rejects.toMatchObject({ status: 409, code: 'BOOKING_NOT_CONFIRMED' });

    const redacted = makeFixture({ snapshotOverride: null });
    await expect(
      redacted.service.resendBookingTicketsEmail({ bookingCode: 'CBKRESEND01', userId: USER_ID }),
    ).rejects.toMatchObject({ status: 409, code: 'BOOKING_PII_REDACTED' });

    const capped = makeFixture({ resendCount: 5 });
    await expect(
      capped.service.resendBookingTicketsEmail({ bookingCode: 'CBKRESEND01', userId: USER_ID }),
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });

  it('returns 503 without burning resend quota when notification service fails, and retries the same sequence', async () => {
    const { service, sendBookingTicketsEmail, incrementBookingNotificationResendCount, booking } =
      makeFixture({ resendCount: 1 });
    sendBookingTicketsEmail.mockRejectedValueOnce(new Error('timeout'));
    await expect(
      service.resendBookingTicketsEmail({ bookingCode: 'CBKRESEND01', userId: USER_ID }),
    ).rejects.toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
    expect(incrementBookingNotificationResendCount).not.toHaveBeenCalled();
    expect(booking.notificationResendCount).toBe(1);

    const retry = await service.resendBookingTicketsEmail({
      bookingCode: 'CBKRESEND01',
      userId: USER_ID,
    });
    expect(retry.statusCode).toBe(202);
    expect(sendBookingTicketsEmail.mock.calls[0][1]).toEqual({
      idempotencyKey: `notify:booking-resend:${BOOKING_ID}:2`,
    });
    expect(sendBookingTicketsEmail.mock.calls[1][1]).toEqual({
      idempotencyKey: `notify:booking-resend:${BOOKING_ID}:2`,
    });
    expect(incrementBookingNotificationResendCount).toHaveBeenCalledTimes(1);
    expect(booking.notificationResendCount).toBe(2);
  });

  it('deduplicates concurrent resends with the same idempotency key and returns 202', async () => {
    const { service, sendBookingTicketsEmail, booking } = makeFixture({ resendCount: 0 });
    const [r1, r2] = await Promise.all([
      service.resendBookingTicketsEmail({ bookingCode: 'CBKRESEND01', userId: USER_ID }),
      service.resendBookingTicketsEmail({ bookingCode: 'CBKRESEND01', userId: USER_ID }),
    ]);
    expect(r1.statusCode).toBe(202);
    expect(r2.statusCode).toBe(202);
    expect(sendBookingTicketsEmail.mock.calls[0][1]).toEqual({
      idempotencyKey: `notify:booking-resend:${BOOKING_ID}:1`,
    });
    expect(sendBookingTicketsEmail.mock.calls[1][1]).toEqual({
      idempotencyKey: `notify:booking-resend:${BOOKING_ID}:1`,
    });
    expect(booking.notificationResendCount).toBe(1);
  });
});
