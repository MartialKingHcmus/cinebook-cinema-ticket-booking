import { CINEMA_IDS, SEAT_TYPE_IDS } from './02_tv2_cinema_room_seat.js';

export const PRICING_RULE_IDS = {
  NT_2D_NORMAL: '60000000-0000-4000-8000-000000000001',
  NT_2D_VIP: '60000000-0000-4000-8000-000000000002',
  NT_2D_COUPLE: '60000000-0000-4000-8000-000000000003',
  GLOBAL_NORMAL: '60000000-0000-4000-8000-000000000004',
  GLOBAL_VIP: '60000000-0000-4000-8000-000000000005',
  GLOBAL_COUPLE: '60000000-0000-4000-8000-000000000006',
  EXPIRED_NORMAL: '60000000-0000-4000-8000-000000000007',
};

export const COMBO_IDS = {
  BAP_NUOC_1: '01937640-6666-7000-8000-000000000005',
  BAP_NUOC_COUPLE: '71000000-0000-4000-8000-000000000002',
  INACTIVE_SEASONAL: '71000000-0000-4000-8000-000000000003',
};

export const pricingRules = [
  {
    id: PRICING_RULE_IDS.NT_2D_NORMAL,
    name: 'Nguyễn Trãi 2D - Ghế thường',
    scope_type: 'CINEMA',
    scope_id: CINEMA_IDS.NGUYEN_TRAI,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    format: '2D',
    price_vnd: 85000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 10,
    status: 'ACTIVE',
  },
  {
    id: PRICING_RULE_IDS.NT_2D_VIP,
    name: 'Nguyễn Trãi 2D - Ghế VIP',
    scope_type: 'CINEMA',
    scope_id: CINEMA_IDS.NGUYEN_TRAI,
    seat_type_id: SEAT_TYPE_IDS.VIP,
    format: '2D',
    price_vnd: 115000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 10,
    status: 'ACTIVE',
  },
  {
    id: PRICING_RULE_IDS.NT_2D_COUPLE,
    name: 'Nguyễn Trãi 2D - Ghế đôi',
    scope_type: 'CINEMA',
    scope_id: CINEMA_IDS.NGUYEN_TRAI,
    seat_type_id: SEAT_TYPE_IDS.COUPLE,
    format: '2D',
    price_vnd: 220000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 10,
    status: 'ACTIVE',
  },
  {
    id: PRICING_RULE_IDS.GLOBAL_NORMAL,
    name: 'Toàn hệ thống - Ghế thường',
    scope_type: 'GLOBAL',
    scope_id: null,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    format: null,
    price_vnd: 80000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 0,
    status: 'ACTIVE',
  },
  {
    id: PRICING_RULE_IDS.GLOBAL_VIP,
    name: 'Toàn hệ thống - Ghế VIP',
    scope_type: 'GLOBAL',
    scope_id: null,
    seat_type_id: SEAT_TYPE_IDS.VIP,
    format: null,
    price_vnd: 110000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 0,
    status: 'ACTIVE',
  },
  {
    id: PRICING_RULE_IDS.GLOBAL_COUPLE,
    name: 'Toàn hệ thống - Ghế đôi',
    scope_type: 'GLOBAL',
    scope_id: null,
    seat_type_id: SEAT_TYPE_IDS.COUPLE,
    format: null,
    price_vnd: 210000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 0,
    status: 'ACTIVE',
  },
  {
    id: PRICING_RULE_IDS.EXPIRED_NORMAL,
    name: 'Khuyến mãi cũ đã hết hạn',
    scope_type: 'GLOBAL',
    scope_id: null,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    format: '2D',
    price_vnd: 50000,
    valid_from: '2025-01-01T00:00:00.000Z',
    valid_to: '2025-12-31T23:59:59.000Z',
    priority: 99,
    status: 'ACTIVE',
  },
];

export const combos = [
  {
    id: COMBO_IDS.BAP_NUOC_1,
    name: 'Combo Bap Nuoc 1',
    description: '1 Bắp lớn + 1 Nước ngọt lớn',
    price_vnd: 65000,
    image_url: null,
    status: 'ACTIVE',
  },
  {
    id: COMBO_IDS.BAP_NUOC_COUPLE,
    name: 'Combo Couple',
    description: '1 Bắp lớn + 2 Nước ngọt lớn',
    price_vnd: 95000,
    image_url: null,
    status: 'ACTIVE',
  },
  {
    id: COMBO_IDS.INACTIVE_SEASONAL,
    name: 'Combo Mùa Lễ Cũ',
    description: 'Combo đã ngừng bán',
    price_vnd: 120000,
    image_url: null,
    status: 'INACTIVE',
  },
];

export const comboItems = [
  {
    id: '70000000-0000-4000-8000-000000000001',
    combo_id: COMBO_IDS.BAP_NUOC_1,
    item_name: 'Bắp rang bơ lớn',
    quantity: 1,
  },
  {
    id: '70000000-0000-4000-8000-000000000002',
    combo_id: COMBO_IDS.BAP_NUOC_1,
    item_name: 'Nước ngọt 22oz',
    quantity: 1,
  },
  {
    id: '70000000-0000-4000-8000-000000000003',
    combo_id: COMBO_IDS.BAP_NUOC_COUPLE,
    item_name: 'Bắp rang bơ lớn',
    quantity: 1,
  },
  {
    id: '70000000-0000-4000-8000-000000000004',
    combo_id: COMBO_IDS.BAP_NUOC_COUPLE,
    item_name: 'Nước ngọt 22oz',
    quantity: 2,
  },
  {
    id: '70000000-0000-4000-8000-000000000005',
    combo_id: COMBO_IDS.INACTIVE_SEASONAL,
    item_name: 'Bắp vị caramel',
    quantity: 1,
  },
];

export async function seed(knex) {
  await knex.transaction(async (trx) => {
    await trx('pricing_rules').insert(pricingRules).onConflict('id').ignore();
    await trx('combos').insert(combos).onConflict('id').ignore();
    await trx('combo_items').insert(comboItems).onConflict('id').ignore();
  });
}
