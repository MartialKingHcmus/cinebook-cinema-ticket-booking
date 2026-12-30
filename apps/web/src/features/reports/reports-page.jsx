import { useMemo } from 'react';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { ErrorState } from '../../components/async-state.jsx';
import { listScopedCinemas } from '../../app/manager-showtimes-providers.js';
import { useAuth } from '../../app/auth-context.js';
import { apiRequest } from '../../lib/api-client.js';
import { ReportsDashboard } from './reports-dashboard.jsx';

const metrics = {
  revenueVnd: z.int(),
  sold: z.int().nonnegative(),
  occupancyPercent: z.number().min(0).max(100).nullable(),
};
const rows = z.array(z.object({ id: z.uuid(), label: z.string(), ...metrics }));
const overview = z.object({
  metadata: z.object({
    coreReadAt: z.iso.datetime(),
    simulatedRefundVnd: z.int().positive().optional(),
    paymentConsistency: z.literal('eventual'),
    timeZone: z.literal('Asia/Ho_Chi_Minh'),
    revenueTime: z.literal('occurredAt'),
    attendanceTime: z.literal('startAt'),
  }),
  totals: z.object(metrics),
  byMovie: rows,
  byCinema: rows,
  daily: z.array(z.object({ day: z.iso.date(), ...metrics })),
});

function summarizeCashflow(bookings) {
  const summary = {
    collectedVnd: 0,
    collectedCount: 0,
    pendingPaymentVnd: 0,
    pendingPaymentCount: 0,
    refundedVnd: 0,
    refundedCount: 0,
    pendingRefundVnd: 0,
    pendingRefundCount: 0,
  };
  for (const booking of bookings) {
    const amount = Number(booking?.totalVnd ?? 0);
    const status = String(booking?.status ?? '').toUpperCase();
    const refund = String(booking?.refundStatus ?? 'NONE').toUpperCase();
    if (refund === 'REQUESTED' || refund === 'MANUAL_REVIEW' || refund === 'PENDING') {
      summary.pendingRefundVnd += amount;
      summary.pendingRefundCount += 1;
    } else if (refund === 'SUCCEEDED' || (status === 'CANCELLED' && refund === 'COMPLETED')) {
      summary.refundedVnd += amount;
      summary.refundedCount += 1;
    } else if (status === 'CONFIRMED') {
      summary.collectedVnd += amount;
      summary.collectedCount += 1;
    } else if (status === 'PENDING_PAYMENT') {
      summary.pendingPaymentVnd += amount;
      summary.pendingPaymentCount += 1;
    }
  }
  return summary;
}

export function ReportsPage({ enableOperationalWidgets = import.meta.env.MODE !== 'test' } = {}) {
  const { accessToken, sessionScope } = useAuth();
  // Rotate cache keys on session changes without putting credentials in query keys.
  const session = useMemo(
    () =>
      accessToken
        ? {
            scopeKey: sessionScope ?? crypto.randomUUID(),
            loadReport: (filters, signal) => loadReportsOverview(filters, signal, accessToken),
          }
        : null,
    [accessToken, sessionScope],
  );
  const cinemas = useQuery({
    queryKey: ['reports', session?.scopeKey, 'cinema-options'],
    enabled: Boolean(session),
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => listScopedCinemas({ accessToken, signal }),
  });

  const operationalShowtimes = useQuery({
    queryKey: ['reports', session?.scopeKey, 'on-sale-showtimes'],
    enabled: Boolean(session) && enableOperationalWidgets,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      try {
        return (
          (await apiRequest('/manager/showtimes?status=on_sale&page=1&pageSize=50', {
            accessToken,
            cache: 'no-store',
            signal,
          })) ?? null
        );
      } catch {
        return null;
      }
    },
  });

  const operationalBookings = useQuery({
    queryKey: ['reports', session?.scopeKey, 'cashflow-bookings'],
    enabled: Boolean(session) && enableOperationalWidgets,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      try {
        const items = [];
        let total;
        for (let page = 1; ; page++) {
          const result = await apiRequest('/manager/bookings?page=' + page + '&pageSize=100', {
            accessToken,
            cache: 'no-store',
            signal,
          });
          const { meta, data } = result;
          total ??= meta.totalItems;
          if (meta.page !== page || meta.totalItems !== total) return null;
          items.push(...data);
          if (page >= meta.totalPages) break;
        }
        // A moving page boundary can repeat an order. Never show partial totals.
        if (items.length !== total || new Set(items.map((item) => item.id)).size !== total) {
          return null;
        }
        return { data: items };
      } catch {
        return null;
      }
    },
  });

  const publicMovies = useQuery({
    queryKey: ['reports', session?.scopeKey, 'movie-posters'],
    enabled: Boolean(session) && enableOperationalWidgets,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      try {
        return (await apiRequest('/movies?page=1&pageSize=50', { signal })) ?? null;
      } catch {
        return null;
      }
    },
  });

  const movieMediaMap = useMemo(() => {
    const items = Array.isArray(publicMovies.data?.data) ? publicMovies.data.data : [];
    const map = {};
    for (const movie of items) {
      if (movie?.id) {
        map[movie.id] = {
          title: movie.title,
          posterUrl: movie.posterUrl ?? null,
          ageRating: movie.ageRating ?? null,
        };
      }
    }
    return map;
  }, [publicMovies.data]);

  const cinemaNameMap = useMemo(() => {
    const items = Array.isArray(cinemas.data?.data) ? cinemas.data.data : [];
    const map = {};
    for (const cinema of items) {
      if (cinema?.id) map[cinema.id] = cinema.name;
    }
    return map;
  }, [cinemas.data]);

  const upcomingShowtimes = useMemo(() => {
    const items = Array.isArray(operationalShowtimes.data?.data)
      ? operationalShowtimes.data.data
      : [];
    const nowMs = Date.now();
    return items
      .filter((st) => Date.parse(st.startAt) > nowMs)
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
      .slice(0, 8)
      .map((st) => ({
        id: st.id,
        startAt: st.startAt,
        format: st.format,
        movieTitle: movieMediaMap[st.movieId]?.title || `Phim ${String(st.movieId).slice(0, 8)}`,
        cinemaName: cinemaNameMap[st.cinemaId] || '',
      }));
  }, [cinemaNameMap, movieMediaMap, operationalShowtimes.data]);

  const activeShowtimesCount = operationalShowtimes.data
    ? Number(
        operationalShowtimes.data?.meta?.totalItems ?? operationalShowtimes.data?.data?.length ?? 0,
      )
    : null;

  const cashflowSummary = useMemo(() => {
    const items = operationalBookings.data?.data;
    if (!Array.isArray(items)) return null;
    return summarizeCashflow(items);
  }, [operationalBookings.data]);

  return (
    <>
      {cinemas.isError && (
        <ErrorState
          message="Chưa tải được danh sách rạp trong phạm vi được phép."
          onRetry={() => cinemas.refetch()}
        />
      )}
      <ReportsDashboard
        {...session}
        cinemas={cinemas.isSuccess ? cinemas.data.data : []}
        discoverOptions
        cashflowSummary={cashflowSummary}
        activeShowtimesCount={activeShowtimesCount}
        upcomingShowtimes={upcomingShowtimes}
        movieMediaMap={movieMediaMap}
      />
    </>
  );
}

export async function loadReportsOverview(filters, signal, accessToken) {
  if (typeof accessToken !== 'string' || !accessToken.trim()) {
    throw new TypeError('An authenticated session is required for reports.');
  }
  const response = await apiRequest('/reports/overview', {
    accessToken,
    query: filters,
    cache: 'no-store',
    signal,
  });
  return overview.parse(response?.data);
}
