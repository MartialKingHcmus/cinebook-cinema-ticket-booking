import { describe, expect, it, vi } from 'vitest';
import { createComboBodySchema, updateComboBodySchema } from './combos.schema.js';
import { toComboDto, toComboItemDto } from './combos.repository.js';
import { createCombosService } from './combos.service.js';

const COMBO_ID = '01937640-6666-7000-8000-000000000005';

const sampleCombo = {
  id: COMBO_ID,
  name: 'Combo Bap Nuoc 1',
  description: '1 Bắp lớn + 1 Nước ngọt lớn',
  priceVnd: 65000,
  imageUrl: null,
  status: 'ACTIVE',
  items: [{ id: '70000000-0000-4000-8000-000000000001', itemName: 'Bắp rang bơ lớn', quantity: 1 }],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

function makeMockRepo(overrides = {}) {
  return {
    listCombos: vi.fn().mockResolvedValue({ items: [sampleCombo], totalItems: 1 }),
    findComboById: vi.fn().mockResolvedValue(sampleCombo),
    insertComboWithItems: vi.fn().mockImplementation(async (rec, items) => ({
      ...sampleCombo,
      id: rec.id,
      name: rec.name,
      priceVnd: rec.price_vnd,
      items: items.map((i) => ({ id: i.id, itemName: i.item_name, quantity: i.quantity })),
    })),
    updateComboWithItems: vi.fn().mockImplementation(async (_id, patch, items) => ({
      ...sampleCombo,
      name: patch.name ?? sampleCombo.name,
      priceVnd: patch.price_vnd ?? sampleCombo.priceVnd,
      status: patch.status ?? sampleCombo.status,
      items: items
        ? items.map((i) => ({ id: i.id, itemName: i.item_name, quantity: i.quantity }))
        : sampleCombo.items,
    })),
    ...overrides,
  };
}

describe('combos module unit tests', () => {
  it('maps combo and combo_items DB rows to camelCase DTOs', () => {
    const item = toComboItemDto({
      id: '70000000-0000-4000-8000-000000000001',
      item_name: 'Bắp lớn',
      quantity: 2,
    });
    const combo = toComboDto(
      {
        id: COMBO_ID,
        name: 'Combo 1',
        description: null,
        price_vnd: 65000,
        image_url: null,
        status: 'ACTIVE',
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      [item],
    );
    expect(combo.items).toHaveLength(1);
    expect(combo.items[0].itemName).toBe('Bắp lớn');
  });

  it('rejects duplicate itemName (case-insensitive after trim) in create/update schemas', () => {
    const createRes = createComboBodySchema.safeParse({
      name: 'Combo Dup',
      priceVnd: 50000,
      items: [
        { itemName: 'Bắp Lớn', quantity: 1 },
        { itemName: '  bắp lớn ', quantity: 2 },
      ],
    });
    expect(createRes.success).toBe(false);

    const updateRes = updateComboBodySchema.safeParse({
      items: [
        { itemName: 'Pepsi', quantity: 1 },
        { itemName: 'PEPSI', quantity: 1 },
      ],
    });
    expect(updateRes.success).toBe(false);
  });

  it('rejects public query for INACTIVE combos with 400 INVALID_REQUEST', async () => {
    const repo = makeMockRepo();
    const service = createCombosService({ repository: repo });
    const guest = { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };

    await expect(
      service.listCombos(
        { page: 1, pageSize: 20, sort: 'name', order: 'asc', status: 'INACTIVE' },
        guest,
      ),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
  });

  it('forces status ACTIVE for public listCombos and allows all statuses for admin', async () => {
    const repo = makeMockRepo();
    const service = createCombosService({ repository: repo });
    const guest = { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };
    const admin = { isAuthenticated: true, isAdmin: true, isManager: false, clusterIds: [] };

    await service.listCombos({ page: 1, pageSize: 20, sort: 'name', order: 'asc' }, guest);
    expect(repo.listCombos).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ACTIVE' }));

    await service.listCombos(
      { page: 1, pageSize: 20, sort: 'priceVnd', order: 'desc', status: 'INACTIVE' },
      admin,
    );
    expect(repo.listCombos).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'INACTIVE' }),
    );
  });

  it('creates combo including 0 VND promo combo (M03)', async () => {
    const repo = makeMockRepo();
    const service = createCombosService({ repository: repo });

    const created = await service.createCombo({
      name: 'Free Drink Voucher',
      priceVnd: 0,
      items: [{ itemName: 'Nước suối', quantity: 1 }],
    });
    expect(created.priceVnd).toBe(0);
    expect(created.items).toHaveLength(1);
  });

  it('maps 23505 on createCombo to 409 COMBO_NAME_CONFLICT', async () => {
    const repo = makeMockRepo({
      insertComboWithItems: vi.fn().mockRejectedValue({ code: '23505' }),
    });
    const service = createCombosService({ repository: repo });

    await expect(
      service.createCombo({
        name: 'Combo Bap Nuoc 1',
        priceVnd: 65000,
        items: [{ itemName: 'Bắp', quantity: 1 }],
      }),
    ).rejects.toMatchObject({ status: 409, code: 'COMBO_NAME_CONFLICT' });
  });

  it('throws 404 RESOURCE_NOT_FOUND when updating missing combo', async () => {
    const repo = makeMockRepo({ updateComboWithItems: vi.fn().mockResolvedValue(null) });
    const service = createCombosService({ repository: repo });

    await expect(service.updateCombo(COMBO_ID, { priceVnd: 70000 })).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('updates combo metadata and optionally replaces combo items', async () => {
    const repo = makeMockRepo();
    const service = createCombosService({ repository: repo });

    const updated = await service.updateCombo(COMBO_ID, {
      name: 'Combo Updated',
      priceVnd: 75000,
      items: [{ itemName: 'Bắp caramel', quantity: 2 }],
    });
    expect(updated.name).toBe('Combo Updated');
    expect(updated.priceVnd).toBe(75000);
    expect(updated.items[0].itemName).toBe('Bắp caramel');
  });

  it('rejects priceVnd or item quantity exceeding PostgreSQL 32-bit integer max', () => {
    expect(
      createComboBodySchema.safeParse({
        name: 'Overflow Combo',
        priceVnd: 2_147_483_648,
        items: [{ itemName: 'Popcorn', quantity: 1 }],
      }).success,
    ).toBe(false);

    expect(
      updateComboBodySchema.safeParse({
        items: [{ itemName: 'Popcorn', quantity: 2_147_483_648 }],
      }).success,
    ).toBe(false);
  });
});
