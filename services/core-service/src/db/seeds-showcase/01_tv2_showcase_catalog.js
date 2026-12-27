import { CLUSTER_IDS, SEAT_TYPE_IDS } from '../seeds/02_tv2_cinema_room_seat.js';

/**
 * TV2 G3 Showcase Seed Tier (isolated from demo seeds `02_tv2_cinema_room_seat.js` and
 * `04_tv2_pricing_combo.js` so existing CI/regression fixtures remain untouched).
 *
 * Provides rich 3-city cinema/room/seat-layout (with center aisle gaps, VIP blocks, and atomic
 * COUPLE back rows for EXT-03 Seat POV), pricing rules, and combos with local SVG artwork.
 */
export const SHOWCASE_CLUSTER_IDS = Object.freeze({
  DN_CENTRAL: '21000000-0000-4000-8000-000000000001',
});

export const SHOWCASE_CINEMA_IDS = Object.freeze({
  LANDMARK_81: '31000000-0000-4000-8000-000000000001',
  CAU_RONG: '31000000-0000-4000-8000-000000000002',
  DONG_DA_INACTIVE: '31000000-0000-4000-8000-000000000003',
});

export const SHOWCASE_ROOM_IDS = Object.freeze({
  LM81_IMAX_01: '41000000-0000-4000-8000-000000000001',
  LM81_3D_02: '41000000-0000-4000-8000-000000000002',
  CR_2D_01: '41000000-0000-4000-8000-000000000003',
});

export const SHOWCASE_PRICING_RULE_IDS = Object.freeze({
  LM81_IMAX_NORMAL: '61000000-0000-4000-8000-000000000001',
  LM81_IMAX_VIP: '61000000-0000-4000-8000-000000000002',
  LM81_IMAX_COUPLE: '61000000-0000-4000-8000-000000000003',
  DN_CLUSTER_2D_NORMAL: '61000000-0000-4000-8000-000000000004',
  DN_CLUSTER_2D_VIP: '61000000-0000-4000-8000-000000000005',
  DN_CLUSTER_2D_COUPLE: '61000000-0000-4000-8000-000000000006',
});

export const SHOWCASE_COMBO_IDS = Object.freeze({
  IMAX_VIP: '72000000-0000-4000-8000-000000000001',
  COUPLE_VELVET: '72000000-0000-4000-8000-000000000002',
  FAMILY_PARTY: '72000000-0000-4000-8000-000000000003',
  NACHOS_CHEESE: '72000000-0000-4000-8000-000000000004',
  MIDNIGHT_INACTIVE: '72000000-0000-4000-8000-000000000005',
});

export const showcaseClusters = [
  {
    id: SHOWCASE_CLUSTER_IDS.DN_CENTRAL,
    code: 'DN-CENTRAL',
    name: 'Cinebook Đà Nẵng Trung Tâm',
    address: 'Quận Hải Châu, Đà Nẵng',
    status: 'ACTIVE',
  },
];

export const showcaseCinemas = [
  {
    id: SHOWCASE_CINEMA_IDS.LANDMARK_81,
    cluster_id: CLUSTER_IDS.HCM_CENTRAL,
    name: 'Cinebook Landmark 81',
    address: '720A Điện Biên Phủ, Bình Thạnh, TP.HCM',
    phone: '02838998181',
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_CINEMA_IDS.CAU_RONG,
    cluster_id: SHOWCASE_CLUSTER_IDS.DN_CENTRAL,
    name: 'Cinebook Cầu Rồng',
    address: '02 Bạch Đằng, Hải Châu, Đà Nẵng',
    phone: '02363889900',
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_CINEMA_IDS.DONG_DA_INACTIVE,
    cluster_id: CLUSTER_IDS.HN_CENTRAL,
    name: 'Cinebook Đống Đa (Đang nâng cấp)',
    address: '89 Thái Hà, Đống Đa, Hà Nội',
    phone: '02438556677',
    status: 'INACTIVE',
  },
];

export const showcaseRooms = [
  {
    id: SHOWCASE_ROOM_IDS.LM81_IMAX_01,
    cinema_id: SHOWCASE_CINEMA_IDS.LANDMARK_81,
    name: 'Phòng IMAX Laser 01',
    screen_type: 'IMAX',
    supported_formats: ['2D', '3D', 'IMAX'],
    total_rows: 6,
    total_cols: 9,
    layout_version: 1,
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_ROOM_IDS.LM81_3D_02,
    cinema_id: SHOWCASE_CINEMA_IDS.LANDMARK_81,
    name: 'Phòng 3D Atmos 02',
    screen_type: '3D',
    supported_formats: ['2D', '3D'],
    total_rows: 5,
    total_cols: 9,
    layout_version: 1,
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_ROOM_IDS.CR_2D_01,
    cinema_id: SHOWCASE_CINEMA_IDS.CAU_RONG,
    name: 'Phòng 2D Standard 01',
    screen_type: '2D',
    supported_formats: ['2D'],
    total_rows: 5,
    total_cols: 9,
    layout_version: 1,
    status: 'ACTIVE',
  },
];

/**
 * Generates deterministic physical seats with a center aisle gap at `positionX === 4`,
 * VIP center rows, and atomic adjacent COUPLE pairs on the back row.
 */
export function buildShowcaseSeatsForRoom({ roomId, roomPrefix, totalRows, totalCols }) {
  const aisleCol = Math.floor(totalCols / 2); // column 4 for 9-col rooms
  const seats = [];
  let seq = 1;

  for (let rowIdx = 0; rowIdx < totalRows; rowIdx += 1) {
    const rowLabel = String.fromCharCode(65 + rowIdx);
    const isBackRow = rowIdx === totalRows - 1;
    const isVipRow = !isBackRow && rowIdx >= 2;
    let seatNum = 1;

    for (let colIdx = 0; colIdx < totalCols; colIdx += 1) {
      if (colIdx === aisleCol) continue; // Sparse aisle gap for EXT-03 Seat POV

      const isCoupleLeft =
        isBackRow && (colIdx === 0 || colIdx === 2 || colIdx === 5 || colIdx === 7);
      const isCoupleRight =
        isBackRow && (colIdx === 1 || colIdx === 3 || colIdx === 6 || colIdx === 8);
      const isCouple = isCoupleLeft || isCoupleRight;

      let seatGroupId = null;
      if (isCouple) {
        const pairIndex =
          colIdx < aisleCol ? Math.floor(colIdx / 2) + 1 : Math.floor((colIdx - 1) / 2) + 1;
        seatGroupId = `52${roomPrefix}0000-0000-4000-8000-0000000000${String(pairIndex).padStart(2, '0')}`;
      }

      const seatTypeId = isCouple
        ? SEAT_TYPE_IDS.COUPLE
        : isVipRow
          ? SEAT_TYPE_IDS.VIP
          : SEAT_TYPE_IDS.NORMAL;

      seats.push({
        id: `53${roomPrefix}0000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        room_id: roomId,
        seat_type_id: seatTypeId,
        row_label: rowLabel,
        seat_number: seatNum,
        seat_code: `${rowLabel}${String(seatNum).padStart(2, '0')}`,
        seat_group_id: seatGroupId,
        display_order: seq,
        position_x: colIdx,
        position_y: rowIdx,
        status: 'ACTIVE',
      });

      seatNum += 1;
      seq += 1;
    }
  }

  return seats;
}

export const showcaseSeats = [
  ...buildShowcaseSeatsForRoom({
    roomId: SHOWCASE_ROOM_IDS.LM81_IMAX_01,
    roomPrefix: '01',
    totalRows: 6,
    totalCols: 9,
  }),
  ...buildShowcaseSeatsForRoom({
    roomId: SHOWCASE_ROOM_IDS.LM81_3D_02,
    roomPrefix: '02',
    totalRows: 5,
    totalCols: 9,
  }),
  ...buildShowcaseSeatsForRoom({
    roomId: SHOWCASE_ROOM_IDS.CR_2D_01,
    roomPrefix: '03',
    totalRows: 5,
    totalCols: 9,
  }),
];

export const showcasePricingRules = [
  {
    id: SHOWCASE_PRICING_RULE_IDS.LM81_IMAX_NORMAL,
    name: 'Landmark 81 IMAX - Ghế thường',
    scope_type: 'CINEMA',
    scope_id: SHOWCASE_CINEMA_IDS.LANDMARK_81,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    format: 'IMAX',
    price_vnd: 145000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 20,
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_PRICING_RULE_IDS.LM81_IMAX_VIP,
    name: 'Landmark 81 IMAX - Ghế VIP',
    scope_type: 'CINEMA',
    scope_id: SHOWCASE_CINEMA_IDS.LANDMARK_81,
    seat_type_id: SEAT_TYPE_IDS.VIP,
    format: 'IMAX',
    price_vnd: 175000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 20,
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_PRICING_RULE_IDS.LM81_IMAX_COUPLE,
    name: 'Landmark 81 IMAX - Ghế đôi',
    scope_type: 'CINEMA',
    scope_id: SHOWCASE_CINEMA_IDS.LANDMARK_81,
    seat_type_id: SEAT_TYPE_IDS.COUPLE,
    format: 'IMAX',
    price_vnd: 340000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 20,
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_PRICING_RULE_IDS.DN_CLUSTER_2D_NORMAL,
    name: 'Cụm Đà Nẵng 2D - Ghế thường',
    scope_type: 'CLUSTER',
    scope_id: SHOWCASE_CLUSTER_IDS.DN_CENTRAL,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    format: '2D',
    price_vnd: 75000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 10,
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_PRICING_RULE_IDS.DN_CLUSTER_2D_VIP,
    name: 'Cụm Đà Nẵng 2D - Ghế VIP',
    scope_type: 'CLUSTER',
    scope_id: SHOWCASE_CLUSTER_IDS.DN_CENTRAL,
    seat_type_id: SEAT_TYPE_IDS.VIP,
    format: '2D',
    price_vnd: 95000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 10,
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_PRICING_RULE_IDS.DN_CLUSTER_2D_COUPLE,
    name: 'Cụm Đà Nẵng 2D - Ghế đôi',
    scope_type: 'CLUSTER',
    scope_id: SHOWCASE_CLUSTER_IDS.DN_CENTRAL,
    seat_type_id: SEAT_TYPE_IDS.COUPLE,
    format: '2D',
    price_vnd: 186000,
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: null,
    priority: 10,
    status: 'ACTIVE',
  },
];

export const showcaseCombos = [
  {
    id: SHOWCASE_COMBO_IDS.IMAX_VIP,
    name: 'Combo IMAX Premiere',
    description: '1 Bắp caramel khổng lồ + 2 Pepsi 32oz + 1 Khoai tây lắc',
    price_vnd: 149000,
    image_url: '/images/combos/combo-imax-vip.svg',
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_COMBO_IDS.COUPLE_VELVET,
    name: 'Combo Velvet Đôi',
    description: '1 Bắp phô mai lớn + 2 Trà đào cam sả',
    price_vnd: 129000,
    image_url: '/images/combos/combo-couple-velvet.svg',
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_COMBO_IDS.FAMILY_PARTY,
    name: 'Combo Gia Đình 4 Người',
    description: '2 Bắp lớn (Ngọt + Phô mai) + 4 Nước ngọt 22oz',
    price_vnd: 215000,
    image_url: '/images/combos/combo-family-party.svg',
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_COMBO_IDS.NACHOS_CHEESE,
    name: 'Combo Nachos Phô Mai',
    description: '1 Khay Nachos sốt phô mai nóng + 1 Pepsi 22oz',
    price_vnd: 89000,
    image_url: '/images/combos/combo-nachos-cheese.svg',
    status: 'ACTIVE',
  },
  {
    id: SHOWCASE_COMBO_IDS.MIDNIGHT_INACTIVE,
    name: 'Combo Suất Khuya (Ngừng bán)',
    description: '1 Bắp vừa + 1 Cà phê sữa đá (mẫu INACTIVE cho Admin)',
    price_vnd: 72000,
    image_url: '/images/combos/combo-midnight-seasonal.svg',
    status: 'INACTIVE',
  },
];

export const showcaseComboItems = [
  {
    id: '73000000-0000-4000-8000-000000000001',
    combo_id: SHOWCASE_COMBO_IDS.IMAX_VIP,
    item_name: 'Bắp caramel khổng lồ',
    quantity: 1,
  },
  {
    id: '73000000-0000-4000-8000-000000000002',
    combo_id: SHOWCASE_COMBO_IDS.IMAX_VIP,
    item_name: 'Pepsi 32oz',
    quantity: 2,
  },
  {
    id: '73000000-0000-4000-8000-000000000003',
    combo_id: SHOWCASE_COMBO_IDS.IMAX_VIP,
    item_name: 'Khoai tây lắc phô mai',
    quantity: 1,
  },
  {
    id: '73000000-0000-4000-8000-000000000004',
    combo_id: SHOWCASE_COMBO_IDS.COUPLE_VELVET,
    item_name: 'Bắp phô mai lớn',
    quantity: 1,
  },
  {
    id: '73000000-0000-4000-8000-000000000005',
    combo_id: SHOWCASE_COMBO_IDS.COUPLE_VELVET,
    item_name: 'Trà đào cam sả',
    quantity: 2,
  },
  {
    id: '73000000-0000-4000-8000-000000000006',
    combo_id: SHOWCASE_COMBO_IDS.FAMILY_PARTY,
    item_name: 'Bắp rang bơ lớn',
    quantity: 2,
  },
  {
    id: '73000000-0000-4000-8000-000000000007',
    combo_id: SHOWCASE_COMBO_IDS.FAMILY_PARTY,
    item_name: 'Nước ngọt 22oz',
    quantity: 4,
  },
  {
    id: '73000000-0000-4000-8000-000000000008',
    combo_id: SHOWCASE_COMBO_IDS.NACHOS_CHEESE,
    item_name: 'Nachos sốt phô mai',
    quantity: 1,
  },
  {
    id: '73000000-0000-4000-8000-000000000009',
    combo_id: SHOWCASE_COMBO_IDS.NACHOS_CHEESE,
    item_name: 'Pepsi 22oz',
    quantity: 1,
  },
  {
    id: '73000000-0000-4000-8000-000000000010',
    combo_id: SHOWCASE_COMBO_IDS.MIDNIGHT_INACTIVE,
    item_name: 'Bắp vừa',
    quantity: 1,
  },
  {
    id: '73000000-0000-4000-8000-000000000011',
    combo_id: SHOWCASE_COMBO_IDS.MIDNIGHT_INACTIVE,
    item_name: 'Cà phê sữa đá',
    quantity: 1,
  },
];

export async function seed(knex) {
  await knex.transaction(async (trx) => {
    await trx('cinema_clusters').insert(showcaseClusters).onConflict('id').ignore();
    await trx('cinemas').insert(showcaseCinemas).onConflict('id').ignore();
    await trx('rooms').insert(showcaseRooms).onConflict('id').ignore();
    await trx('seats').insert(showcaseSeats).onConflict('id').ignore();
    await trx('pricing_rules').insert(showcasePricingRules).onConflict('id').ignore();
    await trx('combos').insert(showcaseCombos).onConflict('id').ignore();
    await trx('combo_items').insert(showcaseComboItems).onConflict('id').ignore();
  });
}
