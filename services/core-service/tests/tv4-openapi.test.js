import { describe, expect, it } from 'vitest';
import { createOpenApi } from '../src/shared/openapi.js';

describe('Core Service OpenAPI 3.1 TV4 endpoints', () => {
  it('registers all 16 TV4 endpoints across seat-reservations, bookings, tickets/check-in, and admin-bookings', () => {
    const doc = createOpenApi();
    expect(doc.openapi).toBe('3.1.0');

    const expectedOperations = [
      {
        method: 'get',
        path: '/api/v1/showtimes/{showtimeId}/seats',
        id: 'getShowtimeSeatMap',
        statuses: ['200', '304', '400', '401', '404', '409', '422', '503'],
        pathParams: ['showtimeId'],
        optionalHeaders: ['If-None-Match'],
      },
      {
        method: 'post',
        path: '/api/v1/showtimes/{showtimeId}/seat-holds',
        id: 'createShowtimeSeatHold',
        statuses: ['200', '201', '400', '401', '404', '409', '422', '429'],
        pathParams: ['showtimeId'],
        requiredHeaders: ['Idempotency-Key'],
        bodyRequired: true,
      },
      {
        method: 'delete',
        path: '/api/v1/seat-holds/{holdId}',
        id: 'releaseSeatHold',
        statuses: ['204', '400', '401', '404', '409'],
        pathParams: ['holdId'],
        optionalHeaders: ['X-Hold-Token'],
      },
      {
        method: 'post',
        path: '/api/v1/bookings',
        id: 'createBooking',
        statuses: ['200', '201', '400', '401', '404', '409', '422', '503'],
        requiredHeaders: ['Idempotency-Key'],
        optionalHeaders: ['X-Hold-Token'],
        bodyRequired: true,
      },
      {
        method: 'post',
        path: '/api/v1/bookings/{bookingCode}/cancel',
        id: 'cancelBooking',
        statuses: ['200', '202', '400', '401', '404', '409', '429'],
        pathParams: ['bookingCode'],
        bodyRequired: false,
      },
      {
        method: 'post',
        path: '/api/v1/bookings/{bookingCode}/mock-payment',
        id: 'submitMockBookingPayment',
        statuses: ['200', '400', '401', '404', '409', '422', '429', '503'],
        pathParams: ['bookingCode'],
        bodyRequired: true,
      },
      {
        method: 'post',
        path: '/internal/payment-events',
        id: 'handlePaymentWebhookEvent',
        statuses: ['200', '401', '422'],
        requiredHeaders: ['X-Webhook-Timestamp', 'X-Webhook-Event-Id', 'X-Webhook-Signature'],
        bodyRequired: true,
      },
      {
        method: 'get',
        path: '/api/v1/bookings/{bookingCode}',
        id: 'getPublicBookingByCode',
        statuses: ['200', '400', '404', '429'],
        pathParams: ['bookingCode'],
      },
      {
        method: 'post',
        path: '/api/v1/tickets/{ticketCode}/access',
        id: 'accessGuestTicketQr',
        statuses: ['200', '400', '404', '422', '429', '503'],
        pathParams: ['ticketCode'],
        bodyRequired: true,
      },
      {
        method: 'get',
        path: '/api/v1/users/me/bookings',
        id: 'listMyBookings',
        statuses: ['200', '400', '401', '403'],
      },
      {
        method: 'get',
        path: '/api/v1/tickets/{ticketCode}',
        id: 'getCustomerTicketByCode',
        statuses: ['200', '400', '401', '403', '404', '503'],
        pathParams: ['ticketCode'],
      },
      {
        method: 'get',
        path: '/api/v1/staff/showtimes/{showtimeId}/attendees',
        id: 'listStaffShowtimeAttendees',
        statuses: ['200', '400', '401', '403', '404'],
        pathParams: ['showtimeId'],
      },
      {
        method: 'post',
        path: '/api/v1/staff/check-ins',
        id: 'checkInStaffTicket',
        statuses: ['200', '401', '403', '404', '409', '422', '503'],
        bodyRequired: true,
      },
      {
        method: 'get',
        path: '/api/v1/manager/bookings',
        id: 'listManagerBookings',
        statuses: ['200', '400', '401', '403', '404'],
      },
      {
        method: 'get',
        path: '/api/v1/manager/bookings/{bookingId}',
        id: 'getManagerBookingById',
        statuses: ['200', '400', '401', '403', '404'],
        pathParams: ['bookingId'],
      },
      {
        method: 'post',
        path: '/api/v1/admin/bookings/{bookingId}/cancel',
        id: 'adminCancelBooking',
        statuses: ['200', '202', '400', '401', '403', '404', '409', '422'],
        pathParams: ['bookingId'],
        bodyRequired: true,
      },
    ];

    for (const expected of expectedOperations) {
      const { method, path } = expected;
      const op = doc.paths?.[path]?.[method];
      expect(op, `Missing OpenAPI operation ${method.toUpperCase()} ${path}`).toBeDefined();
      expect(op.operationId).toBe(expected.id);
      expect(Object.keys(op.responses).sort()).toEqual(expected.statuses.sort());

      const parameters = op.parameters ?? [];
      expect(
        parameters
          .filter((parameter) => parameter.in === 'path')
          .map((parameter) => parameter.name)
          .sort(),
      ).toEqual((expected.pathParams ?? []).sort());
      for (const name of expected.pathParams ?? []) {
        expect(
          parameters.find((parameter) => parameter.in === 'path' && parameter.name === name)
            ?.required,
        ).toBe(true);
      }

      for (const name of expected.requiredHeaders ?? []) {
        expect(
          parameters.find((parameter) => parameter.in === 'header' && parameter.name === name)
            ?.required,
        ).toBe(true);
      }
      for (const name of expected.optionalHeaders ?? []) {
        expect(
          parameters.find((parameter) => parameter.in === 'header' && parameter.name === name)
            ?.required,
        ).toBe(false);
      }

      if (expected.bodyRequired !== undefined) {
        expect(op.requestBody?.required).toBe(expected.bodyRequired);
        expect(op.requestBody?.content?.['application/json']?.schema).toBeDefined();
      }

      for (const [status, response] of Object.entries(op.responses)) {
        if (Number(status) >= 400) {
          expect(
            response.content?.['application/json']?.schema,
            `${expected.id} ${status} error schema`,
          ).toBeDefined();
        }
        if (status !== '204' && status !== '304') {
          expect(
            response.content?.['application/json']?.schema,
            `${expected.id} ${status} response schema`,
          ).toBeDefined();
        }
      }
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
