import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { describe, expect, it } from 'vitest';
import {
  deriveQrToken,
  escapeLikeLiteral,
  hashQrToken,
  isValidQrTokenFormat,
  maskEmail,
  maskName,
  maskPhone,
  resolveQrSecret,
} from '../src/modules/booking-tickets/crypto.js';
import {
  bookingCodeParamSchema,
  customerBookingsQuerySchema,
  guestTicketAccessBodySchema,
  registerCustomerBookingTicketsOpenApi,
  registerPublicBookingTicketsOpenApi,
  registerStaffBookingTicketsOpenApi,
  staffAttendeesQuerySchema,
  staffCheckInBodySchema,
  ticketCodeParamSchema,
} from '../src/modules/booking-tickets/schemas.js';

const QR_SECRET_V1 = 'test-qr-secret-v1-at-least-16-chars';
const TICKET_ID = '01937651-9999-7000-8000-000000000001';
const SHOWTIME_ID = '01937650-1111-7000-8000-000000000001';

describe('booking-tickets crypto, masking, schemas, and OpenAPI', () => {
  it('derives deterministic CBK QR tokens, hashes consistently, and supports versioned secrets', () => {
    const secret = resolveQrSecret({ 1: QR_SECRET_V1 }, 1);
    expect(secret).toBe(QR_SECRET_V1);
    expect(() => resolveQrSecret({ 1: QR_SECRET_V1 }, 2)).toThrow(/version 2/);
    expect(resolveQrSecret(QR_SECRET_V1, 1)).toBe(QR_SECRET_V1);
    expect(() => resolveQrSecret(QR_SECRET_V1, 2)).toThrow(/version 2/);

    const token = deriveQrToken(TICKET_ID, 1, secret);
    expect(isValidQrTokenFormat(token)).toBe(true);
    expect(isValidQrTokenFormat('bad-qr')).toBe(false);
    expect(hashQrToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashQrToken(token)).toBe(hashQrToken(deriveQrToken(TICKET_ID, 1, secret)));
  });

  it('masks PII safely and escapes SQL LIKE literals', () => {
    expect(maskName('Nguyen Van A')).toBe('N*** A');
    expect(maskName('An')).toBe('A***');
    expect(maskName('Đặng Hoàng')).toBe('Đ*** Hoàng');
    expect(maskName('😀 An')).toBe('😀*** An');
    expect(maskName('Ánh')).toBe('Á***');
    expect(maskName('')).toBe('***');

    expect(maskEmail('khachhang@example.com')).toBe('kh***@example.com');
    expect(maskEmail('têst@example.com')).toBe('tê***@example.com');
    expect(maskEmail('a@b.com')).toBe('***@b.com');
    expect(maskEmail('ab@b.com')).toBe('***@b.com');
    expect(maskEmail('e\u0301clair@example.com')).toBe('éc***@example.com');

    expect(maskPhone('0901234567')).toBe('******4567');
    expect(maskPhone('1234')).toBe('******');
    expect(maskPhone(null)).toBeNull();

    expect(escapeLikeLiteral('CBK_100%\\A')).toBe('CBK\\_100\\%\\\\A');
  });

  it('validates bookingCode, ticketCode, queries, and strict request bodies', () => {
    expect(bookingCodeParamSchema.parse({ bookingCode: ' cbk9f4k2m8 ' }).bookingCode).toBe(
      'CBK9F4K2M8',
    );
    expect(bookingCodeParamSchema.safeParse({ bookingCode: 'BAD' }).success).toBe(false);

    expect(ticketCodeParamSchema.parse({ ticketCode: 'tk7m9p2q8x' }).ticketCode).toBe('TK7M9P2Q8X');
    expect(ticketCodeParamSchema.safeParse({ ticketCode: 'bad-code' }).success).toBe(false);

    expect(
      guestTicketAccessBodySchema.parse({
        bookingCode: 'cbk9f4k2m8',
        email: ' Guest@Example.com ',
      }),
    ).toEqual({ bookingCode: 'CBK9F4K2M8', email: 'guest@example.com' });

    expect(
      customerBookingsQuerySchema.parse({ page: '2', pageSize: '50', status: 'EXPIRED' }),
    ).toMatchObject({ page: 2, pageSize: 50, status: 'EXPIRED', sort: 'createdAt', order: 'desc' });
    expect(customerBookingsQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(customerBookingsQuerySchema.safeParse({ sort: 'dropTable' }).success).toBe(false);

    expect(staffAttendeesQuerySchema.safeParse({ status: 'CHECKED_IN' }).success).toBe(true);
    expect(staffAttendeesQuerySchema.safeParse({ status: 'UNKNOWN' }).success).toBe(false);

    expect(
      staffCheckInBodySchema.safeParse({
        showtimeId: SHOWTIME_ID,
        qrToken: 'CBK.token',
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('registers all 7 booking-tickets OpenAPI 3.1 operations cleanly (incl. BE-02 verify)', () => {
    const registry = new OpenAPIRegistry();
    registry.registerComponent('securitySchemes', 'bearerAuth', {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });

    registerPublicBookingTicketsOpenApi(registry);
    registerCustomerBookingTicketsOpenApi(registry);
    registerStaffBookingTicketsOpenApi(registry);

    const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'Booking Tickets Test', version: '0.1.0' },
    });

    expect(Object.keys(doc.paths)).toEqual([
      '/api/v1/bookings/{bookingCode}',
      '/api/v1/tickets/email-qr/{ticketId}/{signature}',
      '/api/v1/tickets/{ticketCode}/access',
      '/api/v1/users/me/bookings',
      '/api/v1/tickets/{ticketCode}',
      '/api/v1/staff/showtimes/{showtimeId}/attendees',
      '/api/v1/staff/check-ins/verify',
      '/api/v1/staff/check-ins',
    ]);
    expect(
      doc.paths['/api/v1/tickets/email-qr/{ticketId}/{signature}'].get.responses['200'],
    ).toBeDefined();
    expect(
      doc.paths['/api/v1/tickets/email-qr/{ticketId}/{signature}'].get.responses['404'],
    ).toBeDefined();
    expect(doc.paths['/api/v1/tickets/{ticketCode}'].get.responses['503']).toBeDefined();
    expect(doc.paths['/api/v1/tickets/{ticketCode}/access'].post.responses['503']).toBeDefined();
    expect(doc.paths['/api/v1/staff/check-ins/verify'].post.responses['200']).toBeDefined();
    expect(doc.paths['/api/v1/staff/check-ins/verify'].post.responses['403']).toBeDefined();
    expect(doc.paths['/api/v1/staff/check-ins/verify'].post.responses['503']).toBeDefined();
    expect(doc.paths['/api/v1/staff/check-ins'].post.responses['503']).toBeDefined();
    expect(
      doc.paths['/api/v1/staff/check-ins'].post.responses['422'].content['application/json'].schema
        .anyOf,
    ).toBeDefined();
  });
});
