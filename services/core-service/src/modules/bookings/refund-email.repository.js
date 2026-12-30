const table = 'refund_email_outbox';

export const ADMIN_CANCEL_REASON_LABELS = Object.freeze({
  OPERATIONAL_ISSUE: 'Sự cố vận hành rạp / suất chiếu',
  CUSTOMER_REQUEST: 'Yêu cầu hủy từ khách hàng',
});

function normalizeReasonLabel(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 200);
}

// Called inside the transaction that records the refund outcome.
export async function recordRefundEmail(
  trx,
  booking,
  templateCode,
  eventAt,
  now,
  { refundId = null, reasonLabel = null, amountVnd = null } = {},
) {
  const row = await trx('showtimes as st')
    .join('movies as m', 'm.id', 'st.movie_id')
    .join('cinemas as c', 'c.id', 'st.cinema_id')
    .join('rooms as r', 'r.id', 'st.room_id')
    .where('st.id', booking.showtime_id)
    .first(
      'm.title as movieTitle',
      'm.poster_url as posterUrl',
      'c.name as cinemaName',
      'r.name as roomName',
    );
  const contact = booking.user_id
    ? await trx('users').where('id', booking.user_id).first('email', 'full_name')
    : { email: booking.guest_email, full_name: booking.guest_name };
  const posterUrl =
    typeof row?.posterUrl === 'string' && row.posterUrl.trim() ? row.posterUrl.trim() : null;
  const cleanReason = normalizeReasonLabel(reasonLabel);
  const basePayload = row
    ? {
        movieTitle: row.movieTitle,
        ...(posterUrl ? { posterUrl } : {}),
        cinemaName: row.cinemaName,
        roomName: row.roomName,
        bookingCode: booking.booking_code,
        showtimeStartIso: booking.showtime_start_at.toISOString(),
        ...(cleanReason ? { reasonLabel: cleanReason } : {}),
      }
    : null;
  const message =
    basePayload && contact?.email && contact.full_name
      ? {
          templateCode,
          recipientEmail: contact.email,
          recipientName: contact.full_name,
          payload:
            templateCode === 'REFUND_REJECTED'
              ? {
                  ...basePayload,
                  rejectedAt: eventAt ?? now.toISOString(),
                  amountVnd: amountVnd ?? booking.total_vnd,
                }
              : templateCode === 'CANCELLATION_RECEIVED'
                ? {
                    ...basePayload,
                    requestedAt: eventAt ?? now.toISOString(),
                    amountVnd: amountVnd ?? booking.total_vnd,
                  }
                : {
                    ...basePayload,
                    ...(booking.refund_method && { refundMethod: booking.refund_method }),
                    refundedAt: eventAt ?? now.toISOString(),
                    refundedAmountVnd: booking.refund_amount_vnd,
                  },
        }
      : null;
  await trx(table)
    .insert({
      refund_id: refundId ?? booking.refund_id,
      booking_id: booking.id,
      created_at: now,
      message,
      status: message ? 'PENDING' : 'FAILED',
      next_attempt_at: message ? now : null,
    })
    .onConflict('refund_id')
    .ignore();
}

export function createRefundEmailRepository(db) {
  return {
    async claim(refundId) {
      return db.transaction(async (trx) => {
        const query = trx(table)
          .where({ status: 'PENDING' })
          .whereRaw('next_attempt_at <= statement_timestamp()');
        if (refundId) query.where({ refund_id: refundId });
        const job = await query.orderBy('next_attempt_at').forUpdate().skipLocked().first();
        if (!job) return null;
        // Lease the row before HTTP. A crashed worker leaves it eligible again.
        if (job.attempts < 6) {
          await trx(table)
            .where({ refund_id: job.refund_id })
            .update({
              attempts: ++job.attempts,
              next_attempt_at: trx.raw("clock_timestamp() + interval '15 seconds'"),
            });
        } else {
          await trx(table)
            .where({ refund_id: job.refund_id })
            .update({ status: 'FAILED', message: null, next_attempt_at: null });
          return { exhausted: true };
        }
        return job;
      });
    },
    async finish(job, { notificationId = null, nextAttemptAt = null }) {
      // A stale response cannot overwrite a newer claim.
      await db(table)
        .where({ refund_id: job.refund_id, attempts: job.attempts, status: 'PENDING' })
        .update({
          status: notificationId ? 'QUEUED' : nextAttemptAt ? 'PENDING' : 'FAILED',
          notification_id: notificationId,
          next_attempt_at: nextAttemptAt,
          ...(nextAttemptAt ? {} : { message: null }),
        });
    },
  };
}
