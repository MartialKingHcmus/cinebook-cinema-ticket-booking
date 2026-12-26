import { useMemo } from 'react';
import { z } from 'zod';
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
  const { accessToken } = useAuth();
  // Rotate cache keys on session changes without putting credentials in query keys.
  const session = useMemo(
    () =>
      accessToken
        ? {
            scopeKey: crypto.randomUUID(),
            async loadReport(filters, signal) {
              const response = await apiRequest(
                '/reports/overview?' + new URLSearchParams(filters),
                { accessToken, cache: 'no-store', signal },
              );
              return overview.parse(response?.data);
            },
          }
        : null,
    [accessToken],
  );
  return <ReportsDashboard {...session} discoverOptions />;
}
