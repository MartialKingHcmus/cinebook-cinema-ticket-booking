import { it, expect } from 'vitest';
import { errorResponseSchema } from '@cinebook/contracts';
import { notification as fixture } from '../../../docs/api-contracts/examples/tv5-review.json';
import { M02 } from '../../../docs/api-contracts/examples/merge-readiness-examples.json';
import document from '../../../docs/api-contracts/tv5-notification-openapi.draft.json';
import { draft, success } from './review-contract.js';

it('keeps the review OpenAPI in sync with the draft schemas', () => {
  expect(document).toEqual(JSON.parse(JSON.stringify(draft)));
});
it('distinguishes durable ACK replay from the current delivery state', () => {
  const ack = M02.verify.response.body.data;
  expect(M02.sameKeySamePayload.response.body.data).toEqual(ack);
  expect(ack.status).toBe('QUEUED');
  expect(M02.sameKeyDifferentPayload.response.status).toBe(409);
  expect(M02.expiredAuth.response.status).toBe(422);
  for (const state of ['queued', 'sent', 'failed']) {
    const { data } = success.parse(fixture[state]);
    expect(data.notificationId).toBe(ack.notificationId);
    expect(data.status).toBe(state.toUpperCase());
    expect(data.sentAt !== null).toBe(state === 'sent');
    expect(success.safeParse({ ...fixture[state], data: { ...data, payload: {} } }).success).toBe(
      false,
    );
  }
  const { data, meta } = fixture.sent;
  expect(success.safeParse({ data: { ...data, sentAt: null }, meta }).success).toBe(false);
  expect(success.safeParse({ data: { ...data, status: 'FAILED' }, meta }).success).toBe(false);
  errorResponseSchema.parse(fixture.unauthorized);
  errorResponseSchema.parse(fixture.notFound);
});

it('keeps only v4/v7 IDs in the response metadata', () => {
  const response = fixture.sent;
  for (const requestId of [crypto.randomUUID(), response.meta.requestId]) {
    expect(success.safeParse({ ...response, meta: { requestId } }).success).toBe(true);
  }
  for (const requestId of ['req_legacy', '123e4567-e89b-12d3-a456-426614174000']) {
    expect(success.safeParse({ ...response, meta: { requestId } }).success).toBe(false);
  }
});
