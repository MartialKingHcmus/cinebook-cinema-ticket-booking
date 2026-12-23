function scoped(db, { scope, filters }) {
  const query = db('showtimes as s')
    .join('cinemas as c', 'c.id', 's.cinema_id')
    .join('movies as m', 'm.id', 's.movie_id')
    .whereNot('s.status', 'draft');
  if (scope.role === 'manager') query.whereIn('c.cluster_id', scope.clusterIds);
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
    async showtimes(args) {
      return scoped(db, args)
        .leftJoin('bookings as b', 'b.showtime_id', 's.id')
        .leftJoin('tickets as t', 't.booking_id', 'b.id')
        .where('s.start_at', '>=', args.from)
        .where('s.start_at', '<', args.to)
        .groupBy('s.id', 'c.id', 'm.id')
        .select(
          ...labels,
          's.id',
          's.sellable_seat_count as capacity',
          db.raw('array_remove(array_agg(t.status::text), NULL) as tickets'),
        );
    },
    // Booking time is only an upper bound. An earlier sale can be refunded this period.
    async bookings(args, after) {
      const query = scoped(db, args)
        .join('bookings as b', 'b.showtime_id', 's.id')
        .where('b.created_at', '<', args.to);
      if (after) query.where('b.booking_code', '>', after);
      return query
        .orderBy('b.booking_code')
        .limit(100)
        .select(...labels, 'b.booking_code as reference');
    },
  };
}
