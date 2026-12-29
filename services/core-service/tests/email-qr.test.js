import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  buildEmailQrImagePath,
  deriveQrToken,
  hashQrToken,
} from '../src/modules/bookings/crypto.js';
import {
  createBookingTicketsService,
  createPublicBookingTicketsRouter,
  deriveEmailQrSignature,
  verifyEmailQrSignature,
} from '../src/modules/booking-tickets/index.js';

const SECRET = 'test-only-ticket-qr-signing-secret-v1-00001';
const TICKET_ID = '01937651-8f2a-7c10-9a11-000000000099';
const SHOWTIME_END_FUTURE = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const SHOWTIME_END_PAST = new Date(Date.now() - 60_000).toISOString();
const SERVER_NOW = new Date().toISOString();

function makeTicketRow(overrides = {}) {
  const qrToken = deriveQrToken(TICKET_ID, 1, SECRET);
  return {
    id: TICKET_ID,
    ticketStatus: 'VALID',
    qrKeyVersion: 1,
    qrTokenHash: hashQrToken(qrToken),
    bookingStatus: 'CONFIRMED',
    refundStatus: 'NONE',
    showtimeEndAt: SHOWTIME_END_FUTURE,
    serverNow: SERVER_NOW,
    ...overrides,
  };
}

function buildTestApp(row) {
  const repository = {
    findTicketForEmailQr: vi.fn().mockResolvedValue(row),
  };
  const service = createBookingTicketsService({
    repository,
    qrSecrets: { 1: SECRET },
  });
  const app = express();
  app.use((req, _res, next) => {
    req.id = '01937651-8f2a-7c10-9a11-000000000001';
    next();
  });
  app.use(
    '/api/v1',
    createPublicBookingTicketsRouter({
      service,
      rateLimitMiddleware: false,
    }),
  );
  return { app, repository };
}

describe('Signed email QR endpoint', () => {
  it('derives an email QR HMAC distinct from qrToken and binds showtimeEndIso', () => {
    const sig = deriveEmailQrSignature(TICKET_ID, SHOWTIME_END_FUTURE, 1, SECRET);
    const qrToken = deriveQrToken(TICKET_ID, 1, SECRET);
    expect(sig).not.toBe(qrToken.replace('CBK.', ''));
    expect(verifyEmailQrSignature(sig, TICKET_ID, SHOWTIME_END_FUTURE, 1, SECRET)).toBe(true);
    expect(verifyEmailQrSignature(sig, TICKET_ID, SHOWTIME_END_PAST, 1, SECRET)).toBe(false);
    expect(
      verifyEmailQrSignature(
        sig,
        '00000000-0000-4000-8000-000000000000',
        SHOWTIME_END_FUTURE,
        1,
        SECRET,
      ),
    ).toBe(false);
    expect(verifyEmailQrSignature(sig, TICKET_ID, SHOWTIME_END_FUTURE, 2, SECRET)).toBe(false);
    expect(buildEmailQrImagePath(TICKET_ID, SHOWTIME_END_FUTURE, 1, SECRET)).toBe(
      `/api/v1/tickets/email-qr/${TICKET_ID}/${sig}`,
    );
  });

  it('serves PNG with no-store and cross-origin resource policy for eligible ticket', async () => {
    const row = makeTicketRow();
    const { app, repository } = buildTestApp(row);
    const path = buildEmailQrImagePath(TICKET_ID, SHOWTIME_END_FUTURE, 1, SECRET);

    const res = await request(app).get(path);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^image\/png/);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(res.body).subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    expect(repository.findTicketForEmailQr).toHaveBeenCalledWith(TICKET_ID);
  });

  it('allows refundStatus FAILED while still CONFIRMED + VALID', async () => {
    const { app } = buildTestApp(makeTicketRow({ refundStatus: 'FAILED' }));
    const path = buildEmailQrImagePath(TICKET_ID, SHOWTIME_END_FUTURE, 1, SECRET);
    const res = await request(app).get(path);
    expect(res.status).toBe(200);
  });

  it.each([
    ['checked-in ticket', { ticketStatus: 'CHECKED_IN' }],
    ['cancelled ticket', { ticketStatus: 'CANCELLED' }],
    ['cancelled booking', { bookingStatus: 'CANCELLED' }],
    ['pending booking', { bookingStatus: 'PENDING_PAYMENT' }],
    ['refund pending', { refundStatus: 'PENDING' }],
    ['refund succeeded', { refundStatus: 'SUCCEEDED' }],
    ['refund manual review', { refundStatus: 'MANUAL_REVIEW' }],
    ['ended showtime', { showtimeEndAt: SHOWTIME_END_PAST }],
    ['missing ticket', null],
  ])('returns 404 for %s', async (_label, override) => {
    const row = override === null ? null : makeTicketRow(override);
    const { app } = buildTestApp(row);
    const path = buildEmailQrImagePath(TICKET_ID, SHOWTIME_END_FUTURE, 1, SECRET);
    const res = await request(app).get(path);
    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toMatch(/no-store/);
  });

  it('returns 404 for invalid signature or invalid UUID', async () => {
    const { app } = buildTestApp(makeTicketRow());
    const badSig = await request(app).get(
      `/api/v1/tickets/email-qr/${TICKET_ID}/invalid-signature-value-000000000000`,
    );
    expect(badSig.status).toBe(404);

    const badUuid = await request(app).get(
      `/api/v1/tickets/email-qr/not-a-uuid/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789`,
    );
    expect(badUuid.status).toBe(404);
  });
});
