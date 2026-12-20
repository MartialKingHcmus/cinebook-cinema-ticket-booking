// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CinemasAdminPage } from './CinemasAdminPage.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithQuery(ui) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('CinemasAdminPage', () => {
  it('renders cluster and cinema lists from API', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/admin/cinema-clusters')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '20000000-0000-4000-8000-000000000001',
                code: 'HCM-CENTRAL',
                name: 'Cinebook TP.HCM Trung Tâm',
                address: 'Quận 1, TP.HCM',
                status: 'ACTIVE',
              },
            ],
            meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '30000000-0000-4000-8000-000000000001',
              clusterId: '20000000-0000-4000-8000-000000000001',
              name: 'Cinebook Nguyễn Trãi',
              address: '123 Nguyễn Trãi, Q1',
              phone: '02838123456',
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r2' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CinemasAdminPage accessToken="tok" />);

    expect(await screen.findByText('Cinebook Nguyễn Trãi')).toBeTruthy();
    expect(screen.getByText('(HCM-CENTRAL)')).toBeTruthy();
  });
});

