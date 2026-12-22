// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CombosAdminPage } from '../combos/CombosAdminPage.jsx';
import { PricingAdminPage } from './PricingAdminPage.jsx';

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

describe('PricingAdminPage & CombosAdminPage', () => {
  it('renders pricing rules and resolves live server quote', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      if (String(url).includes('/pricing/quote') && opts?.method === 'POST') {
        return new Response(
          JSON.stringify({
            data: {
              cinemaId: '30000000-0000-4000-8000-000000000001',
              format: '2D',
              atTime: '2026-12-03T12:00:00.000Z',
              pricesBySeatType: {
                NORMAL: {
                  ruleId: '60000000-0000-4000-8000-000000000001',
                  priceVnd: 85000,
                  groupPriceVnd: null,
                },
                COUPLE: {
                  ruleId: '60000000-0000-4000-8000-000000000003',
                  priceVnd: 110000,
                  groupPriceVnd: 220000,
                },
              },
            },
            meta: { requestId: 'q1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '60000000-0000-4000-8000-000000000001',
              name: 'Nguyễn Trãi 2D - Ghế thường',
              scopeType: 'CINEMA',
              seatTypeCode: 'NORMAL',
              format: '2D',
              priceVnd: 85000,
              priority: 10,
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<PricingAdminPage accessToken="tok" />);

    expect(await screen.findByText('Nguyễn Trãi 2D - Ghế thường')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Cinema ID để tra giá'), {
      target: { value: '30000000-0000-4000-8000-000000000001' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Xem báo giá' }));

    await waitFor(() => {
      expect(screen.getByText(/220\.000.*cặp/i)).toBeTruthy();
    });
  });

  it('renders combos list and blocks duplicate combo item names client-side', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: '01937640-6666-7000-8000-000000000005',
              name: 'Combo Bap Nuoc 1',
              description: '1 Bắp lớn + 1 Nước ngọt lớn',
              priceVnd: 65000,
              status: 'ACTIVE',
              items: [{ id: 'i1', itemName: 'Bắp rang bơ lớn', quantity: 1 }],
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'c1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    renderWithQuery(<CombosAdminPage accessToken="tok" />);

    expect(await screen.findByText('Combo Bap Nuoc 1')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tên combo'), { target: { value: 'Combo Trùng' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Thêm món' }));
    fireEvent.change(screen.getByLabelText('Tên món 2'), {
      target: { value: '  bắp rang bơ lớn ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu combo' }));

    expect(await screen.findByText('Tên món bị trùng trong cùng combo')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
