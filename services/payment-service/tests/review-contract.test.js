import grantExample from '../../../docs/api-contracts/examples/tv5-demo-grant.json';
import { demoGrantResponse } from '../src/modules/payments/demo.routes.js';
import { it, expect } from 'vitest';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import { payment as fixture } from '../../../docs/api-contracts/examples/tv5-review.json';
import { STEP03B_REFUND as refund } from '../../../docs/api-contracts/examples/merge-readiness-examples.json';
import document from '../../../docs/api-contracts/tv5-payment-openapi.draft.json';
import { draft, success, batch } from './review-contract.js';

it('keeps the review OpenAPI in sync with the draft schemas', () => {
  expect(document).toEqual(JSON.parse(JSON.stringify(draft)));
});
it('retains both movements after refund replay and distinguishes missing data from no capture', () => {
  const { bookingReferences } = batch.parse(fixture.request);
  const { data } = success.parse(fixture.success);
  expect(data.map((row) => row.bookingReference)).toEqual(bookingReferences);
  const [captured, refunded] = data[0].facts;
  expect(data[0].facts).toHaveLength(2);
  for (const attempt of [
    refund.success,
    refund.commitThenLostResponse.replay,
    refund.commitThenLostResponse.repeatedReplay,
  ]) {
    const result = attempt.response.body.data;
    expect(captured).toMatchObject({
      kind: 'CAPTURE',
      factId: result.paymentId,
      amountVnd: result.amountVnd,
    });
    expect(refunded).toEqual({
      kind: 'REFUND',
      factId: result.refundId,
      amountVnd: result.amountVnd,
      occurredAt: result.refundedAt,
    });
  }
  expect(data[1].facts).toEqual([]);
  expect(data[2].facts).toBeNull();
  expect(success.parse(fixture.rejectedRefund).data[0].facts).toEqual([captured]);
  expect(batch.safeParse({ bookingReferences: [] }).success).toBe(false);
  expect(batch.safeParse({ bookingReferences: ['same', 'same'] }).success).toBe(false);
  validationErrorResponseSchema.parse(fixture.invalid);
  expect(batch.safeParse({ bookingReferences: [' '] }).success).toBe(false);
  expect(
    batch.safeParse({ bookingReferences: Array.from({ length: 101 }, (_, i) => String(i)) })
      .success,
  ).toBe(false);
  expect(
    validationErrorResponseSchema.safeParse({ error: { ...fixture.invalid.error, details: {} } })
      .success,
  ).toBe(false);
  errorResponseSchema.parse(fixture.unavailable);
});

it('keeps only v4/v7 IDs in the response metadata', () => {
  const response = fixture.success;
  for (const requestId of [crypto.randomUUID(), response.meta.requestId]) {
    expect(success.safeParse({ ...response, meta: { requestId } }).success).toBe(true);
  }
  for (const requestId of ['req_legacy', '123e4567-e89b-12d3-a456-426614174000']) {
    expect(success.safeParse({ ...response, meta: { requestId } }).success).toBe(false);
  }
});

it('documents the Core-only issuance contract without a browser or bearer credential', () => {
  const op = draft.paths['/internal/payments/{paymentId}/demo-grant'].post;
  expect(op.security).toEqual([{ coreApiKey: [] }]);
  expect(op.parameters).toContainEqual(
    expect.objectContaining({ in: 'header', name: 'X-Request-Id', required: true }),
  );
  demoGrantResponse.parse(grantExample.success.data);
  errorResponseSchema.parse(grantExample.expired);
});
