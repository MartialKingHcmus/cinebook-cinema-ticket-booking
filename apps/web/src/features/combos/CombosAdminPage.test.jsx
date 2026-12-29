// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PG_INT32_MAX } from './combo-form.schema.js';
import { CombosAdminPage } from './CombosAdminPage.jsx';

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

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location-search">{location.search}</span>;
}

function renderCombosPage(initialEntry = '/admin/combos', props = { accessToken: 'admin-jwt' }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    ...render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <QueryClientProvider client={client}>
          <CombosAdminPage {...props} />
          <LocationProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    ),
    client,
  };
}

function makeListResponse(data, metaOverrides = {}) {
  return new Response(
    JSON.stringify({
      data,
      meta: {
        page: 1,
        pageSize: 20,
        totalItems: data.length,
        totalPages: 1,
        requestId: 'req-combos-list',
        ...metaOverrides,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

const SAMPLE_COMBO = {
  id: '01937640-6666-7000-8000-000000000001',
  name: 'Combo Đôi Velvet',
  description: '1 bắp lớn + 2 nước ngọt 22oz',
  priceVnd: 129000,
  imageUrl: '/images/combos/combo-couple-velvet.svg',
  status: 'ACTIVE',
  items: [
    { id: 'i1', itemName: 'Bắp rang bơ lớn', quantity: 1 },
    { id: 'i2', itemName: 'Nước ngọt 22oz', quantity: 2 },
  ],
};

describe('CombosAdminPage redesigned UI/UX', () => {
  it('renders totalItems from meta, Vietnamese status badges, and safe lazy thumbnails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      makeListResponse([SAMPLE_COMBO], { totalItems: 42, totalPages: 3 }),
    );

    renderCombosPage();

    expect(await screen.findByText('Combo Đôi Velvet')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByText('Hiển thị 1 / 42 combo')).toBeTruthy();
    const tableRegion = screen.getByRole('region', { name: 'Danh sách combo' });
    expect(within(tableRegion).getByText('Đang bán')).toBeTruthy();
    const img = screen.getByRole('img', { name: 'Combo Đôi Velvet' });
    expect(img.getAttribute('src')).toBe('/images/combos/combo-couple-velvet.svg');
    expect(img.getAttribute('loading')).toBe('lazy');
  });

  it('validates blank price, PG_INT32_MAX overflow, and duplicate items in the create Drawer', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(makeListResponse([SAMPLE_COMBO]));

    renderCombosPage();
    await screen.findByText('Combo Đôi Velvet');

    fireEvent.click(screen.getByRole('button', { name: '+ Tạo combo' }));
    const dialog = screen.getByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('Tên combo'), {
      target: { value: 'Combo Test Validation' },
    });
    fireEvent.change(within(dialog).getByLabelText('Giá bán (VND)'), {
      target: { value: '' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu combo' }));
    expect(await within(dialog).findByText(/Vui lòng nhập giá combo/i)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Giá bán (VND)'), {
      target: { value: String(PG_INT32_MAX + 1) },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu combo' }));
    expect(await within(dialog).findByText(/không vượt quá/i)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Giá bán (VND)'), {
      target: { value: '75000' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '+ Thêm món' }));
    fireEvent.change(within(dialog).getByLabelText('Tên món 2'), {
      target: { value: '  bắp rang bơ lớn ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu combo' }));
    expect(await within(dialog).findByText(/Tên món bị trùng trong cùng combo/i)).toBeTruthy();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps 409 COMBO_NAME_CONFLICT directly to the name field and succeeds on retry', async () => {
    let postAttempt = 0;
    const payloads = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      if (init.method === 'POST') {
        postAttempt += 1;
        const body = JSON.parse(init.body);
        payloads.push(body);
        if (postAttempt === 1) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'COMBO_NAME_CONFLICT',
                message: 'Combo name already exists',
                details: [{ path: 'name', issue: 'Already in use' }],
                requestId: '123e4567-e89b-42d3-a456-426614174001',
              },
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            data: { ...body, id: '01937640-6666-7000-8000-000000000099' },
            meta: { requestId: 'req-create-ok' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return makeListResponse([SAMPLE_COMBO]);
    });

    renderCombosPage();
    await screen.findByText('Combo Đôi Velvet');

    fireEvent.click(screen.getByRole('button', { name: '+ Tạo combo' }));
    const dialog = screen.getByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('Tên combo'), {
      target: { value: 'Combo Đôi Velvet' },
    });
    fireEvent.change(within(dialog).getByLabelText('Mô tả'), {
      target: { value: 'Mô tả mới' },
    });
    fireEvent.change(within(dialog).getByLabelText('Hình minh họa'), {
      target: { value: '/images/combos/combo-imax-vip.svg' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu combo' }));

    expect(
      await within(dialog).findByText(/Tên combo đã tồn tại\. Vui lòng chọn tên khác\./i),
    ).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Tên combo'), {
      target: { value: 'Combo IMAX Đặc Biệt' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu combo' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Combo IMAX Đặc Biệt');
    });
    expect(payloads[1]).toMatchObject({
      name: 'Combo IMAX Đặc Biệt',
      description: 'Mô tả mới',
      priceVnd: 65000,
      imageUrl: '/images/combos/combo-imax-vip.svg',
      status: 'ACTIVE',
      items: [{ itemName: 'Bắp rang bơ lớn', quantity: 1 }],
    });
  });

  it('edits an existing combo via the shared Drawer and calls PATCH with full payload', async () => {
    const requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? 'GET', body: init.body });
      if (init.method === 'PATCH') {
        const parsed = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            data: { ...SAMPLE_COMBO, ...parsed },
            meta: { requestId: 'req-edit-ok' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return makeListResponse([SAMPLE_COMBO]);
    });

    renderCombosPage();
    await screen.findByText('Combo Đôi Velvet');

    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Chỉnh sửa combo')).toBeTruthy();
    expect(within(dialog).getByLabelText('Tên combo').value).toBe('Combo Đôi Velvet');
    expect(within(dialog).getByLabelText('Hình minh họa').value).toBe(
      '/images/combos/combo-couple-velvet.svg',
    );

    fireEvent.change(within(dialog).getByLabelText('Giá bán (VND)'), {
      target: { value: '139000' },
    });
    fireEvent.change(within(dialog).getByLabelText('Số lượng món 2'), {
      target: { value: '3' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật combo' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Đã cập nhật combo');
    });

    const patchReq = requests.find((r) => r.method === 'PATCH');
    expect(patchReq).toBeTruthy();
    expect(patchReq.url).toContain(`/admin/combos/${SAMPLE_COMBO.id}`);
    expect(JSON.parse(patchReq.body)).toMatchObject({
      name: 'Combo Đôi Velvet',
      priceVnd: 139000,
      imageUrl: '/images/combos/combo-couple-velvet.svg',
      status: 'ACTIVE',
      items: [
        { itemName: 'Bắp rang bơ lớn', quantity: 1 },
        { itemName: 'Nước ngọt 22oz', quantity: 3 },
      ],
    });
  });

  it('syncs search, status, and sort filters with URL search params and clears filters', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      requestedUrls.push(String(url));
      return makeListResponse([]);
    });

    renderCombosPage('/admin/combos?status=INACTIVE&sort=priceVnd&order=desc');

    expect(await screen.findByText('Không tìm thấy combo phù hợp')).toBeTruthy();
    expect(requestedUrls[0]).toContain('status=INACTIVE');
    expect(requestedUrls[0]).toContain('sort=priceVnd');
    expect(requestedUrls[0]).toContain('order=desc');

    fireEvent.change(screen.getByLabelText('Tìm kiếm combo'), { target: { value: 'velvet' } });
    await waitFor(() => {
      expect(screen.getByTestId('location-search').textContent).toContain('q=velvet');
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Xóa bộ lọc' })[0]);
    await waitFor(() => {
      expect(screen.getByTestId('location-search').textContent).toBe('');
    });
    expect(await screen.findByText('Chưa có combo')).toBeTruthy();
  });

  it('shows dismissible error alert above table when status toggle fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init = {}) => {
      if (init.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            error: {
              code: 'CONFLICT',
              message: 'Không thể ngừng bán lúc này',
              requestId: '123e4567-e89b-42d3-a456-426614174002',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return makeListResponse([SAMPLE_COMBO]);
    });

    renderCombosPage();
    await screen.findByText('Combo Đôi Velvet');

    fireEvent.click(screen.getByRole('button', { name: 'Ngừng bán' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Ngừng bán\?/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ngừng bán' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Không thể ngừng bán lúc này');
    fireEvent.click(within(alert).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('blocks unsafe combo image URLs in table rows (G3-01)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      makeListResponse([
        { ...SAMPLE_COMBO, id: 'c1', name: 'Bad 1', imageUrl: '//evil.example/a.svg' },
        { ...SAMPLE_COMBO, id: 'c2', name: 'Bad 2', imageUrl: 'javascript:alert(1)' },
        { ...SAMPLE_COMBO, id: 'c3', name: 'Bad 3', imageUrl: '/images/combos/../secret.svg' },
      ]),
    );

    renderCombosPage();
    expect(await screen.findByText('Bad 1')).toBeTruthy();
    expect(screen.getByText('Bad 2')).toBeTruthy();
    expect(screen.getByText('Bad 3')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });
});
