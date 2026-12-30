import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { describe, expect, it } from 'vitest';
import {
  adminCancelBodySchema,
  adminCancelPendingDtoSchema,
  adminCancelSucceededDtoSchema,
  bookingIdParamSchema,
  managerBookingsQuerySchema,
  registerAdminBookingsOpenApi,
} from '../src/modules/admin-bookings/index.js';

const UUID_1 = '01937651-8f2a-7c10-9a11-000000000003';
const UUID_2 = '01937651-8f2a-7c10-9a11-000000000004';

describe('admin-bookings schemas and OpenAPI registration', () => {
  it('validates bookingId param, manager query filters, time bounds, and admin cancel body strictly', () => {
    expect(bookingIdParamSchema.parse({ bookingId: UUID_1 })).toEqual({ bookingId: UUID_1 });
    expect(bookingIdParamSchema.safeParse({ bookingId: 'not-a-uuid' }).success).toBe(false);

    const parsedQuery = managerBookingsQuerySchema.parse({
      page: '2',
      pageSize: '50',
      cinemaId: UUID_1,
      showtimeId: UUID_2,
      status: 'CONFIRMED',
      bookingCode: ' cbk9f4k2m8 ',
      createdFrom: '2026-12-01T00:00:00.000Z',
      createdTo: '2026-12-10T00:00:00.000Z',
    });
    expect(parsedQuery).toMatchObject({
      page: 2,
      pageSize: 50,
      cinemaId: UUID_1,
      showtimeId: UUID_2,
      status: 'CONFIRMED',
      bookingCode: 'CBK9F4K2M8',
    });

    // Reject createdFrom > createdTo, non-Z offset timestamps, extra unknown params, and bad pageSize.
    expect(
      managerBookingsQuerySchema.safeParse({
        createdFrom: '2026-12-10T00:00:00.000Z',
        createdTo: '2026-12-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(
      managerBookingsQuerySchema.safeParse({ createdFrom: '2026-12-01T00:00:00+07:00' }).success,
    ).toBe(false);
    expect(managerBookingsQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(managerBookingsQuerySchema.safeParse({ sort: 'totalVnd' }).success).toBe(false);

    expect(adminCancelBodySchema.parse({ reason: 'CUSTOMER_REQUEST' })).toEqual({
      reason: 'CUSTOMER_REQUEST',
    });
    expect(adminCancelBodySchema.parse({ reason: 'OPERATIONAL_ISSUE' })).toEqual({
      reason: 'OPERATIONAL_ISSUE',
    });
    expect(adminCancelBodySchema.safeParse({ reason: 'OTHER' }).success).toBe(false);
    expect(
      adminCancelBodySchema.safeParse({ reason: 'CUSTOMER_REQUEST', extra: true }).success,
    ).toBe(false);
  });

  it('registers all 5 T4-05 operations in OpenAPI 3.1 cleanly', () => {
    const registry = new OpenAPIRegistry();
    registry.registerComponent('securitySchemes', 'bearerAuth', {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });

    registerAdminBookingsOpenApi(registry);

    const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'Admin Bookings Test', version: '0.1.0' },
    });

    expect(Object.keys(doc.paths)).toEqual([
      '/api/v1/manager/bookings',
      '/api/v1/manager/bookings/{bookingId}',
      '/api/v1/admin/bookings/{bookingId}/refund-review',
      '/api/v1/admin/bookings/{bookingId}/cancel',
    ]);
    const cancelResponses = doc.paths['/api/v1/admin/bookings/{bookingId}/cancel'].post.responses;
    expect(cancelResponses['200']).toBeDefined();
    expect(cancelResponses['202']).toBeDefined();

    // R39-F03: contract OpenAPI draft + mock 202 PENDING and MANUAL_REVIEW stay in sync
    const contractDraft = JSON.parse(
      readFileSync(
        resolve(process.cwd(), '../../docs/api-contracts/tv4-tv5-openapi.draft.json'),
        'utf8',
      ),
    );
    expect(
      contractDraft.components.schemas.BookingRefundPending.properties.data.properties.refundStatus
        .enum,
    ).toEqual(['PENDING', 'MANUAL_REVIEW']);
    const examplesMock = JSON.parse(
      readFileSync(
        resolve(process.cwd(), '../../docs/api-contracts/examples/merge-readiness-examples.json'),
        'utf8',
      ),
    );
    expect(
      adminCancelPendingDtoSchema.parse(examplesMock.M04.adminCancel.pending.body.data)
        .refundStatus,
    ).toBe('PENDING');
    const manualReviewMock = adminCancelPendingDtoSchema.parse(
      examplesMock.M04.adminCancel.manualReview.body.data,
    );
    expect(manualReviewMock.refundStatus).toBe('MANUAL_REVIEW');
    expect(manualReviewMock.message).toMatch(/manual reconciliation/i);
    expect(
      adminCancelSucceededDtoSchema.parse(examplesMock.M04.adminCancel.confirmed.body.data).status,
    ).toBe('CANCELLED');
  });
});
