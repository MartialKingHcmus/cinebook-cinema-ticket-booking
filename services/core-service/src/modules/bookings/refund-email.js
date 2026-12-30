import {
  classifyNotificationDeliveryFailure,
  GOV_D09_RETRY_DELAYS_MS,
  GOV_D09_BOOKING_DEADLINE_MS,
} from './notification-payload.js';
import { z } from 'zod';

export function createRefundEmailDispatcher(repository, client) {
  return async function dispatch({ refundId, limit = 1 } = {}) {
    for (let i = 0; i < limit; i++) {
      const job = await repository.claim(refundId);
      if (!job) return;
      if (job.exhausted) continue;
      const deadlineMs = job.created_at.getTime() + GOV_D09_BOOKING_DEADLINE_MS;
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        await repository.finish(job, {});
        continue;
      }
      const kind =
        job.message.templateCode === 'BOOKING_CANCELLED'
          ? 'booking-cancelled'
          : job.message.templateCode === 'REFUND_REJECTED'
            ? 'refund-rejected'
            : job.message.templateCode === 'CANCELLATION_RECEIVED'
              ? 'cancellation-received'
              : 'late-refund';
      const idempotencyKey = 'notify:' + kind + ':' + job.refund_id;
      let notificationId;
      try {
        const ack = await client.sendEmail(job.message, {
          idempotencyKey,
          signal: AbortSignal.timeout(Math.min(5000, remaining)),
        });
        if (
          ack?.status !== 'QUEUED' ||
          ack.idempotencyKey !== idempotencyKey ||
          !z.uuid().safeParse(ack.notificationId).success
        )
          throw new Error('Invalid refund email ACK');
        notificationId = ack.notificationId;
      } catch (error) {
        const decision = classifyNotificationDeliveryFailure(error, {
          retryCount: job.attempts - 1,
          retryScheduleMs: GOV_D09_RETRY_DELAYS_MS,
          deadlineMs,
        });
        await repository.finish(job, { nextAttemptAt: decision.nextRetryAt });
        continue;
      }
      await repository.finish(job, { notificationId });
    }
  };
}
