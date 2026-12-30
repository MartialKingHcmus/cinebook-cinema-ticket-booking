import { createHmac, randomUUID } from 'node:crypto';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { describe, expect, it } from 'vitest';
import {
  deriveQrToken,
  generateBookingCode,
  hashQrToken,
  registerBookingsOpenApi,
  verifyWebhookSignature,
} from '../src/modules/bookings/index.js';
import { DomainError } from '../src/modules/bookings/errors.js';
import {
  classifyNotificationDeliveryFailure,
  parseRetryAfterMs,
} from '../src/modules/bookings/notification-payload.js';
import { evaluateCheckoutPricing } from '../src/modules/bookings/pricing.js';
import {
  bookingCodeParamSchema,
  createBookingBodySchema,
  idempotencyKeyHeaderSchema,
  PG_INT32_MAX,
} from '../src/modules/bookings/schemas.js';

const HOLD_ID = '01937651-8f2a-7c10-9a11-000000000004';
const SEAT_ID = '01937640-4444-7000-8000-000000000101';
const SEAT_2_ID = '01937640-4444-7000-8000-000000000102';
const COMBO_ID = '01937651-8f2a-7c10-9a11-000000000005';
const RULE_ID = '60000000-0000-4000-8000-000000000002';
const WEBHOOK_SECRET = 'test-webhook-secret-at-least-16';
const QR_SECRET = 'test-qr-secret-at-least-16-chars';

describe('bookings schemas, crypto and M03 pricing rules', () => {
  it('enforces M03 acceptedTotalVnd schema bounds [-1, 0.5, INT32_MAX + 1]', () => {
    for (const invalid of [-1, 0.5, PG_INT32_MAX + 1]) {
      expect(
        createBookingBodySchema.safeParse({ holdId: HOLD_ID, acceptedTotalVnd: invalid }).success,
      ).toBe(false);
    }
    expect(
      createBookingBodySchema.safeParse({ holdId: HOLD_ID, acceptedTotalVnd: 0 }).success,
    ).toBe(true);
    expect(
      createBookingBodySchema.safeParse({ holdId: HOLD_ID, acceptedTotalVnd: PG_INT32_MAX })
        .success,
    ).toBe(true);
  });

  it('implements all M03 checkout pricing cases including 0-component, 0-total, overflow and PRICE_CHANGED', () => {
    // M03 zeroComponentPositiveTotal: seat 115000 + combo 0 => 115000
    const zeroCombo = evaluateCheckoutPricing({
      seatQuotes: [
        { seatId: SEAT_ID, seatCode: 'F05', seatType: 'VIP', ruleId: RULE_ID, priceVnd: 115000 },
      ],
      comboQuotes: [{ comboId: COMBO_ID, name: 'Free water', quantity: 1, unitPriceVnd: 0 }],
      acceptedTotalVnd: 115000,
    });
    expect(zeroCombo.totalVnd).toBe(115000);

    // M03 zeroTotal: server total === 0 => 422 CHECKOUT_TOTAL_ZERO even before price compare
    try {
      evaluateCheckoutPricing({
        seatQuotes: [
          { seatId: SEAT_ID, seatCode: 'F05', seatType: 'NORMAL', ruleId: RULE_ID, priceVnd: 0 },
        ],
        comboQuotes: [],
        acceptedTotalVnd: 115000,
      });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect(error.status).toBe(422);
      expect(error.code).toBe('CHECKOUT_TOTAL_ZERO');
    }

    // M03 priceChanged: accepted 0 vs server 115000 => 409 PRICE_CHANGED with ruleId breakdown
    try {
      evaluateCheckoutPricing({
        seatQuotes: [
          { seatId: SEAT_ID, seatCode: 'F05', seatType: 'VIP', ruleId: RULE_ID, priceVnd: 115000 },
        ],
        comboQuotes: [],
        acceptedTotalVnd: 0,
      });
      expect.unreachable();
    } catch (error) {
      expect(error.status).toBe(409);
      expect(error.code).toBe('PRICE_CHANGED');
      expect(error.details).toEqual({
        previousAcceptedTotalVnd: 0,
        currentTotalVnd: 115000,
        seats: [{ seatId: SEAT_ID, priceVnd: 115000, ruleId: RULE_ID }],
        combos: [],
      });
    }

    // M03 invalidServerTotal: [-1, 0.5, INT32_MAX + 1] => 500 INTERNAL_ERROR
    for (const badPrice of [-1, 0.5, PG_INT32_MAX + 1]) {
      try {
        evaluateCheckoutPricing({
          seatQuotes: [
            {
              seatId: SEAT_ID,
              seatCode: 'F05',
              seatType: 'VIP',
              ruleId: RULE_ID,
              priceVnd: badPrice,
            },
          ],
          comboQuotes: [],
          acceptedTotalVnd: 115000,
        });
        expect.unreachable();
      } catch (error) {
        expect(error.status).toBe(500);
        expect(error.code).toBe('INTERNAL_ERROR');
      }
    }

    // Couple odd price 220001 splits deterministically 110001 + 110000
    const coupleSplit = evaluateCheckoutPricing({
      seatQuotes: [
        {
          seatId: SEAT_2_ID,
          seatCode: 'J02',
          seatType: 'COUPLE',
          seatGroupId: 'grp-1',
          displayOrder: 2,
          seatNumber: 2,
          ruleId: RULE_ID,
          priceVnd: 110000,
          groupPriceVnd: 220001,
        },
        {
          seatId: SEAT_ID,
          seatCode: 'J01',
          seatType: 'COUPLE',
          seatGroupId: 'grp-1',
          displayOrder: 1,
          seatNumber: 1,
          ruleId: RULE_ID,
          priceVnd: 110000,
          groupPriceVnd: 220001,
        },
      ],
      comboQuotes: [],
      acceptedTotalVnd: 220001,
    });
    expect(coupleSplit.seatLines.find((s) => s.seatId === SEAT_ID).priceVnd).toBe(110001);
    expect(coupleSplit.seatLines.find((s) => s.seatId === SEAT_2_ID).priceVnd).toBe(110000);
  });

  it('generates high-entropy booking codes and PII-free QR tokens, and distinguishes STALE_TIMESTAMP from INVALID_WEBHOOK_SIGNATURE', () => {
    const code = generateBookingCode();
    expect(code).toMatch(/^CBK[0-9A-HJKMNP-TV-Z]{10}$/);

    const qr = deriveQrToken('01937652-0001-7000-8000-000000000001', 1, QR_SECRET);
    expect(qr).toMatch(/^CBK\.[A-Za-z0-9_-]{43}$/);
    expect(hashQrToken(qr)).toMatch(/^[0-9a-f]{64}$/);

    const eventId = '01937652-aabb-4cdd-8e11-223344556677';
    const rawBody = JSON.stringify({ eventId, status: 'SUCCEEDED' });
    const ts = 1795943910;
    const sig = `v1=${createHmac('sha256', WEBHOOK_SECRET)
      .update(`${ts}.${eventId}.${rawBody}`)
      .digest('hex')}`;

    expect(() =>
      verifyWebhookSignature({
        rawBody,
        timestampHeader: String(ts),
        eventIdHeader: eventId,
        signatureHeader: sig,
        webhookSecret: WEBHOOK_SECRET,
        nowSeconds: ts + 100,
      }),
    ).not.toThrow();

    try {
      verifyWebhookSignature({
        rawBody,
        timestampHeader: String(ts),
        eventIdHeader: eventId,
        signatureHeader: sig,
        webhookSecret: WEBHOOK_SECRET,
        nowSeconds: ts + 301,
      });
      expect.unreachable();
    } catch (error) {
      expect(error.status).toBe(401);
      expect(error.code).toBe('STALE_TIMESTAMP');
    }

    try {
      verifyWebhookSignature({
        rawBody,
        timestampHeader: String(ts),
        eventIdHeader: eventId,
        signatureHeader: 'v1=0000',
        webhookSecret: WEBHOOK_SECRET,
        nowSeconds: ts + 10,
      });
      expect.unreachable();
    } catch (error) {
      expect(error.status).toBe(401);
      expect(error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    }
  });

  it('enforces strict UUIDv4 Idempotency-Key, normalizes bookingCode, and registers OpenAPI 3.1 ops', () => {
    expect(idempotencyKeyHeaderSchema.safeParse(randomUUID()).success).toBe(true);
    // Reject UUIDv7 (version 7 instead of 4) and malformed strings.
    expect(
      idempotencyKeyHeaderSchema.safeParse('01937651-8f2a-7c10-9a11-000000000004').success,
    ).toBe(false);
    expect(idempotencyKeyHeaderSchema.safeParse('not-a-uuid').success).toBe(false);
    expect(idempotencyKeyHeaderSchema.safeParse(undefined).success).toBe(false);

    expect(bookingCodeParamSchema.parse({ bookingCode: ' cbk9f4k2m8 ' }).bookingCode).toBe(
      'CBK9F4K2M8',
    );

    const registry = new OpenAPIRegistry();
    registry.registerComponent('securitySchemes', 'bearerAuth', {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
    registerBookingsOpenApi(registry);

    const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'Bookings Test', version: '0.1.0' },
    });

    expect(Object.keys(doc.paths)).toEqual([
      '/api/v1/bookings/payment-options',
      '/api/v1/bookings',
      '/api/v1/bookings/{bookingCode}/cancel',
      '/api/v1/bookings/{bookingCode}/resend-email',
      '/internal/payment-events',
    ]);
    expect(doc.paths['/api/v1/bookings'].post.responses['503']).toBeDefined();
  });

  it('R38-F01: fails closed on malformed COUPLE groups and mismatched/missing groupPriceVnd', () => {
    expect(() =>
      evaluateCheckoutPricing({
        seatQuotes: [
          {
            seatId: SEAT_ID,
            seatCode: 'J01',
            seatType: 'COUPLE',
            seatGroupId: null,
            ruleId: RULE_ID,
            priceVnd: 115000,
            groupPriceVnd: 220000,
          },
        ],
        comboQuotes: [],
        acceptedTotalVnd: 115000,
      }),
    ).toThrowError(expect.objectContaining({ status: 422, code: 'INVALID_COUPLE_GROUP' }));

    expect(() =>
      evaluateCheckoutPricing({
        seatQuotes: [
          {
            seatId: SEAT_ID,
            seatCode: 'A01',
            seatType: 'VIP',
            seatGroupId: 'grp-1',
            ruleId: RULE_ID,
            priceVnd: 115000,
          },
        ],
        comboQuotes: [],
        acceptedTotalVnd: 115000,
      }),
    ).toThrowError(expect.objectContaining({ status: 422, code: 'INVALID_COUPLE_GROUP' }));

    expect(() =>
      evaluateCheckoutPricing({
        seatQuotes: [
          {
            seatId: SEAT_ID,
            seatCode: 'J01',
            seatType: 'COUPLE',
            seatGroupId: 'grp-1',
            displayOrder: 1,
            ruleId: RULE_ID,
            priceVnd: 115000,
            groupPriceVnd: null,
          },
          {
            seatId: SEAT_2_ID,
            seatCode: 'J02',
            seatType: 'COUPLE',
            seatGroupId: 'grp-1',
            displayOrder: 2,
            ruleId: RULE_ID,
            priceVnd: 115000,
            groupPriceVnd: 220000,
          },
        ],
        comboQuotes: [],
        acceptedTotalVnd: 220000,
      }),
    ).toThrowError(expect.objectContaining({ status: 500, code: 'INTERNAL_ERROR' }));

    expect(() =>
      evaluateCheckoutPricing({
        seatQuotes: [
          {
            seatId: SEAT_ID,
            seatCode: 'J01',
            seatType: 'COUPLE',
            seatGroupId: 'grp-1',
            displayOrder: 1,
            ruleId: RULE_ID,
            priceVnd: 115000,
            groupPriceVnd: 220000,
          },
          {
            seatId: SEAT_2_ID,
            seatCode: 'J02',
            seatType: 'COUPLE',
            seatGroupId: 'grp-1',
            displayOrder: 2,
            ruleId: RULE_ID,
            priceVnd: 115000,
            groupPriceVnd: 230000,
          },
        ],
        comboQuotes: [],
        acceptedTotalVnd: 220000,
      }),
    ).toThrowError(expect.objectContaining({ status: 500, code: 'INTERNAL_ERROR' }));
  });

  it('classifies notification §4.4 permanent 4xx stops, 429 Retry-After delays, and bounded exponential backoff', () => {
    const now = new Date('2026-12-23T10:00:00.000Z');

    for (const status of [400, 401, 403, 404, 409, 422]) {
      const permanent = classifyNotificationDeliveryFailure(
        Object.assign(new Error('client error'), { status }),
        { retryCount: 0, maxNotifyRetries: 5, now },
      );
      expect(permanent).toEqual({
        permanent: true,
        terminal: true,
        nextRetryAt: null,
        delayMs: null,
      });
    }

    const rateLimited = classifyNotificationDeliveryFailure(
      Object.assign(new Error('rate limited'), {
        status: 429,
        headers: { 'retry-after': '120' },
      }),
      { retryCount: 0, maxNotifyRetries: 5, now },
    );
    expect(rateLimited.permanent).toBe(false);
    expect(rateLimited.terminal).toBe(false);
    expect(rateLimited.delayMs).toBe(120_000);
    expect(rateLimited.nextRetryAt.toISOString()).toBe('2026-12-23T10:02:00.000Z');

    expect(
      parseRetryAfterMs(
        { headers: { 'Retry-After': 'Wed, 23 Dec 2026 10:05:00 GMT' } },
        now.getTime(),
      ),
    ).toBe(300_000);

    // Retry-After > 30 minutes (both integer seconds 3600 and HTTP-date 11:00Z) must NOT be capped at 30 minutes
    const longSec429 = classifyNotificationDeliveryFailure(
      Object.assign(new Error('rate limited 1h'), {
        status: 429,
        headers: { 'retry-after': '3600' },
      }),
      { retryCount: 0, maxNotifyRetries: 5, now },
    );
    expect(longSec429.nextRetryAt.toISOString()).toBe('2026-12-23T11:00:00.000Z');

    const longDate429 = classifyNotificationDeliveryFailure(
      Object.assign(new Error('rate limited until 11:00Z'), {
        status: 429,
        headers: { 'Retry-After': 'Wed, 23 Dec 2026 11:00:00 GMT' },
      }),
      { retryCount: 0, maxNotifyRetries: 5, now },
    );
    expect(longDate429.nextRetryAt.toISOString()).toBe('2026-12-23T11:00:00.000Z');

    // Internal 5xx exponential backoff stays capped at 30 minutes when Retry-After is absent
    const capped5xx = classifyNotificationDeliveryFailure(
      Object.assign(new Error('503'), { status: 503 }),
      { retryCount: 10, maxNotifyRetries: 15, now },
    );
    expect(capped5xx.delayMs).toBe(30 * 60_000);

    const b1 = classifyNotificationDeliveryFailure(
      Object.assign(new Error('503'), { status: 503 }),
      { retryCount: 1, maxNotifyRetries: 5, now },
    );
    const b2 = classifyNotificationDeliveryFailure(
      Object.assign(new Error('503'), { status: 503 }),
      { retryCount: 2, maxNotifyRetries: 5, now },
    );
    expect(b1.delayMs).toBe(120_000);
    expect(b2.delayMs).toBe(240_000);

    const exhausted = classifyNotificationDeliveryFailure(new Error('timeout'), {
      retryCount: 5,
      maxNotifyRetries: 5,
      now,
    });
    expect(exhausted).toEqual({
      permanent: false,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    });
  });
});
