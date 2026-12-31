import {
  ReportResourceNotFound,
  ReportLimitExceeded,
  ReportDeadlineExceeded,
} from './reports.errors.js';
function scoped(db, { scope, filters }) {
  const query = db('showtimes as s')
    .join('cinemas as c', 'c.id', 's.cinema_id')
    .join('movies as m', 'm.id', 's.movie_id')
    .whereNot('s.status', 'draft');
  if (scope.role === 'manager') query.whereIn('c.cluster_id', scope.clusterIds);
  else if (scope.role !== 'admin') throw new Error('Invalid report scope');
  if (filters.clusterId) query.where('c.cluster_id', filters.clusterId);
  if (filters.cinemaId) query.where('s.cinema_id', filters.cinemaId);
  if (filters.movieId) query.where('s.movie_id', filters.movieId);
  return query;
}
const labels = [
  'c.id as cinemaId',
  'c.name as cinemaName',
  'm.id as movieId',
  'm.title as movieTitle',
];

export function reportRepository(db) {
  return {
    async snapshot(args, maxBookings, deadline) {
      return db.transaction(
        async (trx) => {
          async function constrainStatement() {
            const ms = Math.floor(deadline - performance.now());
            if (ms <= 0) throw new ReportDeadlineExceeded();
            await trx.raw("select set_config('statement_timeout', ?, true)", [String(ms)]);
          }
          await constrainStatement();
          if (args.filters.cinemaId && args.scope.role === 'manager') {
            const cinema = await trx('cinemas')
              .where('id', args.filters.cinemaId)
              .whereIn('cluster_id', args.scope.clusterIds)
              .first('id');
            if (!cinema) throw new ReportResourceNotFound();
            await constrainStatement();
          }
          const {
            rows: [stamp],
          } = await trx.raw('select statement_timestamp() as sampled');
          // Restrict the reference list BEFORE any external calls. Keep older
          // bookings: a sale outside this period can still be refunded in it.
          const bookings = await scoped(trx, args)
            .join('bookings as b', 'b.showtime_id', 's.id')
            .where('b.created_at', '<', args.to)
            .orderBy('b.booking_code')
            .limit(maxBookings + 1)
            // Always ask Payment, even when its create response never reached Core.
            .select(
              ...labels,
              'b.booking_code as reference',
              trx.raw(`
              (b.status = 'EXPIRED'
                AND b.payment_id IS NULL AND b.payment_url IS NULL
                AND b.confirmed_at IS NULL AND b.cancelled_at IS NULL
                AND b.refund_status = 'NONE' AND b.refund_attempt = 0
                AND b.refund_id IS NULL AND b.refund_requested_at IS NULL
                AND b.refund_amount_vnd IS NULL
                AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.booking_id = b.id)
                AND NOT EXISTS (SELECT 1 FROM payment_webhook_events e
                                WHERE e.booking_reference = b.booking_code)
              ) AS "allowMissingPayment"
            `),
            );
          if (bookings.length > maxBookings) throw new ReportLimitExceeded();
          await constrainStatement();
          const showtimes = await scoped(trx, args)
            .leftJoin('bookings as b', 'b.showtime_id', 's.id')
            .leftJoin('tickets as t', 't.booking_id', 'b.id')
            .where('s.start_at', '>=', args.from)
            .where('s.start_at', '<', args.to)
            .groupBy('s.id', 'c.id', 'm.id')
            .select(
              ...labels,
              's.id',
              's.start_at as startAt',
              's.sellable_seat_count as capacity',
              trx.raw('array_remove(array_agg(t.status::text), NULL) as tickets'),
            );
          return { coreReadAt: stamp.sampled.toISOString(), bookings, showtimes };
        },
        { isolationLevel: 'repeatable read', readOnly: true },
      );
    },
  };
}
