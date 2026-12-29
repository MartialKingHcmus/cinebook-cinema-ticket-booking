import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createRefundEmailDispatcher } from '../src/modules/bookings/refund-email.js';

function setup({ age = 0, attempts = 1 } = {}) {
  const job = {
    created_at: new Date(Date.now() - age),
    attempts,
    refund_id: randomUUID(),
    message: { templateCode: 'BOOKING_CANCELLED' },
  };
  const repo = { claim: vi.fn().mockResolvedValueOnce(job), finish: vi.fn() };
  const client = { sendEmail: vi.fn() };
  return { job, repo, client, dispatch: createRefundEmailDispatcher(repo, client) };
}

describe('refund email handoff', () => {
  it('stops at the refund deadline without contacting notification', async () => {
    const { job, repo, client, dispatch } = setup({ age: 900000 });
    await dispatch();
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect(repo.finish).toHaveBeenCalledWith(job, {});
  });
  it.each([
    [409, 1],
    [422, 1],
    [503, 6],
  ])('stops on %i at attempt %i', async (status, attempts) => {
    const { job, repo, client, dispatch } = setup({ attempts });
    client.sendEmail.mockRejectedValue({ status });
    await dispatch();
    expect(repo.finish).toHaveBeenCalledWith(job, { nextAttemptAt: null });
  });
  it('retries a mismatched ACK without accepting the wrong notification', async () => {
    const { job, repo, client, dispatch } = setup();
    client.sendEmail.mockResolvedValue({
      notificationId: randomUUID(),
      status: 'QUEUED',
      idempotencyKey: 'wrong',
    });
    await dispatch();
    expect(repo.finish).toHaveBeenCalledWith(job, { nextAttemptAt: expect.any(Date) });
    expect(repo.finish.mock.calls[0][1].nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      job.created_at.getTime() + 30000,
    );
  });
  it('does not schedule Retry-After past the deadline', async () => {
    const { job, repo, client, dispatch } = setup({ age: 800000 });
    client.sendEmail.mockRejectedValue({ status: 429, retryAfterMs: 110000 });
    await dispatch();
    expect(repo.finish).toHaveBeenCalledWith(job, { nextAttemptAt: null });
  });
});
