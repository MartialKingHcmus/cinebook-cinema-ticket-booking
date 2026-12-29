export { ReportsDashboard } from './reports-dashboard.jsx';
export const reportsRoute = {
  path: 'manager/reports',
  lazy: async () => ({ Component: (await import('./reports-page.jsx')).ReportsPage }),
};
export const routes = [reportsRoute];
