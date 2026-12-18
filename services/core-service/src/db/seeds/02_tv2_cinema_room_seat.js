export const CLUSTER_IDS = {
  HCM_CENTRAL: '20000000-0000-4000-8000-000000000001',
  HN_CENTRAL: '20000000-0000-4000-8000-000000000002',
};

export const CINEMA_IDS = {
  NGUYEN_TRAI: '30000000-0000-4000-8000-000000000001',
  HOAN_KIEM: '30000000-0000-4000-8000-000000000002',
};

export const ROOM_IDS = {
  NT_IMAX_01: '40000000-0000-4000-8000-000000000001',
  NT_2D_02: '40000000-0000-4000-8000-000000000002',
  HK_3D_01: '40000000-0000-4000-8000-000000000003',
};

export const SEAT_TYPE_IDS = {
  NORMAL: '51000000-0000-4000-8000-000000000001',
  VIP: '51000000-0000-4000-8000-000000000002',
  COUPLE: '51000000-0000-4000-8000-000000000003',
};

export const COUPLE_GROUP_IDS = {
  NT_IMAX_C1_C2: '01937640-5555-7000-8000-000000000099',
};

export const clusters = [
  {
    id: CLUSTER_IDS.HCM_CENTRAL,
    code: 'HCM-CENTRAL',
    name: 'Cinebook TP.HCM Trung Tâm',
    address: 'Quận 1, TP. Hồ Chí Minh',
    status: 'ACTIVE',
  },
  {
    id: CLUSTER_IDS.HN_CENTRAL,
    code: 'HN-CENTRAL',
    name: 'Cinebook Hà Nội Trung Tâm',
    address: 'Quận Hoàn Kiếm, Hà Nội',
    status: 'ACTIVE',
  },
];

export const cinemas = [
  {
    id: CINEMA_IDS.NGUYEN_TRAI,
    cluster_id: CLUSTER_IDS.HCM_CENTRAL,
    name: 'Cinebook Nguyễn Trãi',
    address: '123 Nguyễn Trãi, Quận 1, TP.HCM',
    phone: '02838123456',
    status: 'ACTIVE',
  },
  {
    id: CINEMA_IDS.HOAN_KIEM,
    cluster_id: CLUSTER_IDS.HN_CENTRAL,
    name: 'Cinebook Hoàn Kiếm',
    address: '45 Tràng Tiền, Quận Hoàn Kiếm, Hà Nội',
    phone: '02438123456',
    status: 'ACTIVE',
  },
];

export const rooms = [
  {
    id: ROOM_IDS.NT_IMAX_01,
    cinema_id: CINEMA_IDS.NGUYEN_TRAI,
    name: 'Phòng 01 - IMAX',
    screen_type: 'IMAX',
    supported_formats: ['2D', '3D', 'IMAX'],
    total_rows: 3,
    total_cols: 4,
    layout_version: 2,
    status: 'ACTIVE',
  },
  {
    id: ROOM_IDS.NT_2D_02,
    cinema_id: CINEMA_IDS.NGUYEN_TRAI,
    name: 'Phòng 02 - 2D',
    screen_type: '2D',
    supported_formats: ['2D'],
    total_rows: 2,
    total_cols: 2,
    layout_version: 1,
    status: 'ACTIVE',
  },
  {
    id: ROOM_IDS.HK_3D_01,
    cinema_id: CINEMA_IDS.HOAN_KIEM,
    name: 'Phòng 01 - 3D',
    screen_type: '3D',
    supported_formats: ['2D', '3D'],
    total_rows: 2,
    total_cols: 2,
    layout_version: 1,
    status: 'ACTIVE',
  },
];

export const seatTypes = [
  {
    id: SEAT_TYPE_IDS.NORMAL,
    code: 'NORMAL',
    name: 'Ghế thường',
    description: 'Ghế tiêu chuẩn',
  },
  {
    id: SEAT_TYPE_IDS.VIP,
    code: 'VIP',
    name: 'Ghế VIP',
    description: 'Ghế vị trí trung tâm',
  },
  {
    id: SEAT_TYPE_IDS.COUPLE,
    code: 'COUPLE',
    name: 'Ghế đôi',
    description: 'Cặp ghế đôi bán nguyên cặp',
  },
];

const seatId = (n) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const seats = [
  {
    id: seatId(1),
    room_id: ROOM_IDS.NT_IMAX_01,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    row_label: 'A',
    seat_number: 1,
    seat_code: 'A01',
    display_order: 1,
    position_x: 0,
    position_y: 0,
    seat_group_id: null,
    status: 'ACTIVE',
  },
  {
    id: seatId(2),
    room_id: ROOM_IDS.NT_IMAX_01,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    row_label: 'A',
    seat_number: 2,
    seat_code: 'A02',
    display_order: 2,
    position_x: 1,
    position_y: 0,
    seat_group_id: null,
    status: 'INACTIVE',
  },
  {
    id: seatId(3),
    room_id: ROOM_IDS.NT_IMAX_01,
    seat_type_id: SEAT_TYPE_IDS.VIP,
    row_label: 'B',
    seat_number: 1,
    seat_code: 'B01',
    display_order: 3,
    position_x: 0,
    position_y: 1,
    seat_group_id: null,
    status: 'ACTIVE',
  },
  {
    id: seatId(4),
    room_id: ROOM_IDS.NT_IMAX_01,
    seat_type_id: SEAT_TYPE_IDS.COUPLE,
    row_label: 'C',
    seat_number: 1,
    seat_code: 'C01',
    display_order: 4,
    position_x: 0,
    position_y: 2,
    seat_group_id: COUPLE_GROUP_IDS.NT_IMAX_C1_C2,
    status: 'ACTIVE',
  },
  {
    id: seatId(5),
    room_id: ROOM_IDS.NT_IMAX_01,
    seat_type_id: SEAT_TYPE_IDS.COUPLE,
    row_label: 'C',
    seat_number: 2,
    seat_code: 'C02',
    display_order: 5,
    position_x: 1,
    position_y: 2,
    seat_group_id: COUPLE_GROUP_IDS.NT_IMAX_C1_C2,
    status: 'ACTIVE',
  },
  {
    id: seatId(6),
    room_id: ROOM_IDS.NT_2D_02,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    row_label: 'A',
    seat_number: 1,
    seat_code: 'A01',
    display_order: 1,
    position_x: 0,
    position_y: 0,
    seat_group_id: null,
    status: 'ACTIVE',
  },
  {
    id: seatId(7),
    room_id: ROOM_IDS.NT_2D_02,
    seat_type_id: SEAT_TYPE_IDS.VIP,
    row_label: 'B',
    seat_number: 1,
    seat_code: 'B01',
    display_order: 2,
    position_x: 0,
    position_y: 1,
    seat_group_id: null,
    status: 'ACTIVE',
  },
  {
    id: seatId(8),
    room_id: ROOM_IDS.HK_3D_01,
    seat_type_id: SEAT_TYPE_IDS.NORMAL,
    row_label: 'A',
    seat_number: 1,
    seat_code: 'A01',
    display_order: 1,
    position_x: 0,
    position_y: 0,
    seat_group_id: null,
    status: 'ACTIVE',
  },
  {
    id: seatId(9),
    room_id: ROOM_IDS.HK_3D_01,
    seat_type_id: SEAT_TYPE_IDS.VIP,
    row_label: 'B',
    seat_number: 1,
    seat_code: 'B01',
    display_order: 2,
    position_x: 0,
    position_y: 1,
    seat_group_id: null,
    status: 'ACTIVE',
  },
];

export async function seed(knex) {
  await knex.transaction(async (trx) => {
    await trx('cinema_clusters').insert(clusters).onConflict('id').ignore();
    await trx('seat_types').insert(seatTypes).onConflict('id').ignore();
    await trx('cinemas').insert(cinemas).onConflict('id').ignore();
    await trx('rooms').insert(rooms).onConflict('id').ignore();
    await trx('seats').insert(seats).onConflict('id').ignore();
  });
}
