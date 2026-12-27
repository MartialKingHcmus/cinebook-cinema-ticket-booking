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

export function ReportsPage() {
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
