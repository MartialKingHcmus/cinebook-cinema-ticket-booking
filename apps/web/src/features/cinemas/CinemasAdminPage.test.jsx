// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cinemaQueryKeys, getAuthCacheScope } from './cinemas.api.js';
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

  it('isolates query cache keys by auth scope without exposing raw tokens', () => {
    const publicKey = cinemaQueryKeys.cinemas({ page: 1 });
    const adminAKey = cinemaQueryKeys.cinemas({ page: 1 }, 'secret-admin-token-a');
    const adminBKey = cinemaQueryKeys.cinemas({ page: 1 }, 'secret-admin-token-b');

    expect(getAuthCacheScope()).toBe('public');
    expect(publicKey).not.toEqual(adminAKey);
    expect(adminAKey).not.toEqual(adminBKey);
    expect(JSON.stringify(adminAKey)).not.toContain('secret-admin-token-a');
  });

  it('supports filtering INACTIVE cinemas and reactivating them with admin token', async () => {
    const requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers });
      if (String(url).includes('/admin/cinema-clusters')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'r1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            data: {
              id: '30000000-0000-4000-8000-000000000002',
              status: 'ACTIVE',
            },
            meta: { requestId: 'r3' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '30000000-0000-4000-8000-000000000002',
              clusterId: '20000000-0000-4000-8000-000000000001',
              name: 'Cinebook Đang Bảo Trì',
              address: '456 Lê Lợi, Q1',
              phone: null,
              status: 'INACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r2' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CinemasAdminPage accessToken="admin-jwt" />);

    expect(await screen.findByText('Cinebook Đang Bảo Trì')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Lọc rạp theo trạng thái'), {
      target: { value: 'INACTIVE' },
    });

    await waitFor(() => {
      expect(requests.some((req) => req.url.includes('status=INACTIVE'))).toBe(true);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Kích hoạt' }));
    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'PATCH' &&
            req.url.includes('/admin/cinemas/30000000-0000-4000-8000-000000000002'),
        ),
      ).toBe(true);
    });
  });
});
