import { describe, expect, it } from 'vitest';
import { createOpenApi } from '../src/shared/openapi.js';

describe('Core Service OpenAPI 3.1 TV4 endpoints', () => {
  it('registers all 16 TV4 endpoints across seat-reservations, bookings, tickets/check-in, and admin-bookings', () => {
    const doc = createOpenApi();
    expect(doc.openapi).toBe('3.1.0');

    const expectedOperations = [
      ['get', '/api/v1/showtimes/{showtimeId}/seats', 'getShowtimeSeatMap'],
      ['post', '/api/v1/showtimes/{showtimeId}/seat-holds', 'createShowtimeSeatHold'],
      ['delete', '/api/v1/seat-holds/{holdId}', 'releaseSeatHold'],
      ['post', '/api/v1/bookings', 'createBooking'],
      ['post', '/api/v1/bookings/{bookingCode}/cancel', 'cancelBooking'],
      ['post', '/api/v1/bookings/{bookingCode}/mock-payment', 'submitMockBookingPayment'],
      ['post', '/internal/payment-events', 'handlePaymentWebhookEvent'],
      ['get', '/api/v1/bookings/{bookingCode}', 'getPublicBookingByCode'],
      ['post', '/api/v1/tickets/{ticketCode}/access', 'accessGuestTicketQr'],
      ['get', '/api/v1/users/me/bookings', 'listMyBookings'],
      ['get', '/api/v1/tickets/{ticketCode}', 'getCustomerTicketByCode'],
      ['get', '/api/v1/staff/showtimes/{showtimeId}/attendees', 'listStaffShowtimeAttendees'],
      ['post', '/api/v1/staff/check-ins', 'checkInStaffTicket'],
      ['get', '/api/v1/manager/bookings', 'listManagerBookings'],
      ['get', '/api/v1/manager/bookings/{bookingId}', 'getManagerBookingById'],
      ['post', '/api/v1/admin/bookings/{bookingId}/cancel', 'adminCancelBooking'],
    ];

    for (const [method, path, operationId] of expectedOperations) {
      const op = doc.paths?.[path]?.[method];
      expect(op, `Missing OpenAPI operation ${method.toUpperCase()} ${path}`).toBeDefined();
      expect(op.operationId).toBe(operationId);
    }

    expect(doc.components?.securitySchemes?.webhookHmacSignature).toBeDefined();
    expect(doc.paths['/internal/payment-events'].post.security).toEqual([
      { webhookHmacSignature: [] },
    ]);
    expect(
      doc.paths['/api/v1/showtimes/{showtimeId}/seat-holds'].post.responses['422'].description,
    ).toContain('ORPHAN_SEAT_NOT_ALLOWED');
  });
});
