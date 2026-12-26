import { useCallback } from 'react';
import { ReportsDashboard } from '../features/reports/index.js';
import { apiRequest } from '../lib/api-client.js';
import { useAuth } from './auth-context.js';

export async function loadReportsOverview(filters, signal, accessToken) {
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new TypeError('An authenticated session is required for reports.');
  }

  const response = await apiRequest('/reports/overview', { accessToken, query: filters, signal });
  return response.data;
}

export function ReportsRoute() {
  const auth = useAuth();
  const loadReport = useCallback(
    (filters, signal) => loadReportsOverview(filters, signal, auth.accessToken),
    [auth.accessToken],
  );

  return (
    <ReportsDashboard
      scopeKey={auth.sessionScope}
      loadReport={auth.accessToken ? loadReport : undefined}
    />
  );
}
