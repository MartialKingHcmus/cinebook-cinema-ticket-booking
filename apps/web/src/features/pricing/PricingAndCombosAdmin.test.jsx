// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSafeComboImageUrl } from '../combos/combos.api.js';
import { CombosAdminPage } from '../combos/CombosAdminPage.jsx';
import { PricingAdminPage } from './PricingAdminPage.jsx';

let originalShowModal;
let originalClose;

beforeEach(() => {
  originalShowModal = HTMLDialogElement.prototype.showModal;
  originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  cleanup();
  if (originalShowModal) HTMLDialogElement.prototype.showModal = originalShowModal;
  else delete HTMLDialogElement.prototype.showModal;
  if (originalClose) HTMLDialogElement.prototype.close = originalClose;
  else delete HTMLDialogElement.prototype.close;
  vi.restoreAllMocks();
});

function renderWithQuery(ui) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>), client };
}

describe('PricingAdminPage & CombosAdminPage', () => {
  it('renders pricing rules table, resolves live server quote, and confirms deactivation', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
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
      if (opts?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            data: { id: '60000000-0000-4000-8000-000000000001', status: 'INACTIVE' },
            meta: { requestId: 'p1' },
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
    expect(screen.getByRole('region', { name: 'Danh sách quy tắc giá' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Cinema ID để tra giá'), {
      target: { value: '30000000-0000-4000-8000-000000000001' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Xem báo giá' }));

    await waitFor(() => {
      expect(screen.getByText(/220\.000.*cặp/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Vô hiệu hóa' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Vô hiệu hóa' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/admin/pricing-rules/60000000-0000-4000-8000-000000000001'),
        expect.objectContaining({ method: 'PATCH' }),
      );
    });
  });

  it('renders combos table, blocks duplicate item names, and handles error state', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: '01937640-6666-7000-8000-000000000005',
              name: 'Combo Bap Nuoc 1',
              description: '1 Bắp lớn + 1 Nước ngọt lớn',
              priceVnd: 65000,
              imageUrl: '/images/combos/combo-imax-vip.svg',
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
    const comboThumb = screen.getByRole('img', { name: 'Combo Bap Nuoc 1' });
    expect(comboThumb.getAttribute('src')).toBe('/images/combos/combo-imax-vip.svg');
    expect(comboThumb.getAttribute('loading')).toBe('lazy');
    expect(screen.getByRole('region', { name: 'Danh sách combo' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tên combo'), { target: { value: 'Combo Trùng' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Thêm món' }));
    fireEvent.change(screen.getByLabelText('Tên món 2'), {
      target: { value: '  bắp rang bơ lớn ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu combo' }));

    expect(await screen.findByText(/Tên món bị trùng trong cùng combo/i)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/admin/combos');
  });

  it('filters INACTIVE combos via /admin/combos and reactivates them via ConfirmDialog', async () => {
    const requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? 'GET', body: init.body });
      if (init.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            data: {
              id: '01937640-6666-7000-8000-000000000009',
              status: 'ACTIVE',
            },
            meta: { requestId: 'c-patch' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '01937640-6666-7000-8000-000000000009',
              name: 'Combo Ngưng Bán',
              description: 'Combo cũ',
              priceVnd: 55000,
              status: 'INACTIVE',
              items: [{ id: 'i2', itemName: 'Bắp vừa', quantity: 1 }],
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'c-list' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CombosAdminPage accessToken="admin-jwt" />);

    expect(await screen.findByText('Combo Ngưng Bán')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Lọc combo theo trạng thái'), {
      target: { value: 'INACTIVE' },
    });

    await waitFor(() => {
      expect(
        requests.some(
          (req) => req.url.includes('/admin/combos') && req.url.includes('status=INACTIVE'),
        ),
      ).toBe(true);
    });
    expect(
      requests.some((req) => req.url.includes('/combos') && !req.url.includes('/admin/combos')),
    ).toBe(false);

    fireEvent.click(await screen.findByRole('button', { name: 'Mở bán' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Xác nhận mở bán combo')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mở bán' }));

    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'PATCH' &&
            req.url.includes('/admin/combos/01937640-6666-7000-8000-000000000009'),
        ),
      ).toBe(true);
    });
  });

  it('filters and reactivates an inactive combo through the Admin API, then refetches its status', async () => {
    const requests = [];
    let comboStatus = 'INACTIVE';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const urlString = String(url);
      requests.push({ url: urlString, method: init.method ?? 'GET' });
      if (init.method === 'PATCH') {
        comboStatus = JSON.parse(init.body).status;
        return new Response(
          JSON.stringify({
            data: { id: '01937640-6666-7000-8000-000000000005', status: comboStatus },
            meta: { requestId: 'combo-patch' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const status = new URL(urlString).searchParams.get('status');
      const matches = !status || status === comboStatus;
      return new Response(
        JSON.stringify({
          data: matches
            ? [
                {
                  id: '01937640-6666-7000-8000-000000000005',
                  name: 'Combo Bap Nuoc 1',
                  description: '1 Bắp lớn + 1 Nước ngọt lớn',
                  priceVnd: 65000,
                  status: comboStatus,
                  items: [{ id: 'combo-item-1', itemName: 'Bắp rang bơ lớn', quantity: 1 }],
                },
              ]
            : [],
          meta: {
            page: 1,
            pageSize: 50,
            totalItems: matches ? 1 : 0,
            totalPages: 1,
            requestId: 'combo-list',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CombosAdminPage accessToken="admin-jwt" />);
    expect(await screen.findByText('Combo Bap Nuoc 1')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Lọc combo theo trạng thái'), {
      target: { value: 'INACTIVE' },
    });
    await waitFor(() =>
      expect(requests.some((request) => request.url.includes('status=INACTIVE'))).toBe(true),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở bán' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mở bán' }));

    await waitFor(() => expect(requests.some((request) => request.method === 'PATCH')).toBe(true));
    expect(await screen.findByText('Chưa có combo')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Lọc combo theo trạng thái'), {
      target: { value: 'ACTIVE' },
    });
    expect(await screen.findByText('Combo Bap Nuoc 1')).toBeTruthy();
    expect(requests.some((request) => request.url.includes('/admin/combos'))).toBe(true);
    expect(
      requests.some((request) => {
        const path = new URL(request.url).pathname;
        return path.endsWith('/combos') && !path.includes('/admin/combos');
      }),
    ).toBe(false);
  });

  it('renders empty and error states on PricingAdminPage and CombosAdminPage', async () => {
    let shouldFailPricing = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/admin/pricing-rules')) {
        if (shouldFailPricing) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'INTERNAL_ERROR',
                message: 'unsafe backend detail sentinel',
                requestId: '123e4567-e89b-42d3-a456-426614174000',
              },
            }),
            {
              status: 500,
              headers: {
                'Content-Type': 'application/json',
                'X-Request-Id': '123e4567-e89b-42d3-a456-426614174000',
              },
            },
          );
        }
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'p-empty' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'c-empty' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const pricingView = renderWithQuery(<PricingAdminPage accessToken="tok" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Yêu cầu thất bại. Vui lòng thử lại.');
    expect(alert.textContent).not.toContain('unsafe backend detail sentinel');
    expect(
      pricingView.client
        .getQueryCache()
        .getAll()
        .find((query) => query.state.error)?.state.error,
    ).toMatchObject({ status: 500, requestId: '123e4567-e89b-42d3-a456-426614174000' });
    shouldFailPricing = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Chưa có quy tắc giá')).toBeTruthy();
    pricingView.unmount();

    renderWithQuery(<CombosAdminPage accessToken="tok" />);
    expect(await screen.findByText('Chưa có combo')).toBeTruthy();
  });

  it('rejects protocol-relative, unsupported-scheme, traversal, and unapproved external combo image URLs (G3-01)', async () => {
    expect(isSafeComboImageUrl('/images/combos/combo-imax-vip.svg')).toBe(true);
    expect(isSafeComboImageUrl('//evil.example/combo.svg')).toBe(false);
    expect(isSafeComboImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeComboImageUrl('data:image/svg+xml,<svg/>')).toBe(false);
    expect(isSafeComboImageUrl('http://evil.example/combo.png')).toBe(false);
    expect(isSafeComboImageUrl('https://evil.example/combo.png')).toBe(false);
    expect(isSafeComboImageUrl('/images/combos/../secret.svg')).toBe(false);
    expect(isSafeComboImageUrl('/other-path/combo.svg')).toBe(false);
    expect(isSafeComboImageUrl('')).toBe(false);
    expect(isSafeComboImageUrl(null)).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: '72000000-0000-4000-8000-000000000091',
              name: 'Combo Protocol Relative',
              description: 'Blocked',
              priceVnd: 50000,
              imageUrl: '//evil.example/pwn.svg',
              status: 'ACTIVE',
              items: [{ id: 'i-bad-1', itemName: 'Bắp', quantity: 1 }],
            },
            {
              id: '72000000-0000-4000-8000-000000000092',
              name: 'Combo Unsafe Scheme',
              description: 'Blocked',
              priceVnd: 50000,
              imageUrl: 'javascript:alert(1)',
              status: 'ACTIVE',
              items: [{ id: 'i-bad-2', itemName: 'Nước', quantity: 1 }],
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 2, totalPages: 1, requestId: 'c-bad' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    renderWithQuery(<CombosAdminPage accessToken="tok" />);
    expect(await screen.findByText('Combo Protocol Relative')).toBeTruthy();
    expect(screen.getByText('Combo Unsafe Scheme')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });
});
