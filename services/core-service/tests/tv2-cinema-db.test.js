import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import * as mC04 from '../src/db/migrations/202612140004_tv2_create_clusters_seat_types_combos.js';
import * as mC06 from '../src/db/migrations/202612140006_tv2_create_cinemas_and_combo_items.js';
import * as mC07 from '../src/db/migrations/202612140007_tv2_create_rooms_and_pricing_rules.js';
import * as mC08 from '../src/db/migrations/202612140008_tv2_create_seats.js';
import {
  SEAT_TYPE_IDS,
  cinemas,
  clusters,
  rooms,
  seatTypes,
  seats,
  seed as seedCinemaRoomSeat,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import {
  comboItems,
  combos,
  pricingRules,
  seed as seedPricingCombo,
} from '../src/db/seeds/04_tv2_pricing_combo.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_FORMATS = new Set(['2D', '3D', 'IMAX']);

describe('TV2 migrations & seed invariants (unit)', () => {
  it('exports up and down functions for C04, C06, C07, C08', () => {
    for (const mod of [mC04, mC06, mC07, mC08]) {
      expect(typeof mod.up).toBe('function');
      expect(typeof mod.down).toBe('function');
    }
  });

  it('keeps cluster, cinema, and room hierarchy and format invariants valid', () => {
    const clusterIds = new Set(clusters.map((c) => c.id));
    const cinemaIds = new Set(cinemas.map((c) => c.id));
    expect(clusterIds.size).toBe(clusters.length);
    expect(cinemaIds.size).toBe(cinemas.length);

    for (const c of clusters) expect(c.id).toMatch(UUID_RE);
    for (const cinema of cinemas) {
      expect(cinema.id).toMatch(UUID_RE);
      expect(clusterIds.has(cinema.cluster_id)).toBe(true);
    }
    for (const room of rooms) {
      expect(room.id).toMatch(UUID_RE);
      expect(cinemaIds.has(room.cinema_id)).toBe(true);
      expect(VALID_FORMATS.has(room.screen_type)).toBe(true);
      expect(room.supported_formats.includes(room.screen_type)).toBe(true);
      expect(new Set(room.supported_formats).size).toBe(room.supported_formats.length);
    }
  });

  it('enforces seat layout uniqueness, bounds, COUPLE pairs, and INACTIVE test seat', () => {
    const roomMap = new Map(rooms.map((r) => [r.id, r]));
    const seatTypeIds = new Set(seatTypes.map((st) => st.id));
    const codeKeys = new Set();
    const posKeys = new Set();
    const coupleGroups = new Map();

    for (const s of seats) {
      const room = roomMap.get(s.room_id);
      expect(room).toBeDefined();
      expect(seatTypeIds.has(s.seat_type_id)).toBe(true);
      expect(s.position_x).toBeGreaterThanOrEqual(0);
      expect(s.position_x).toBeLessThan(room.total_cols);
      expect(s.position_y).toBeGreaterThanOrEqual(0);
      expect(s.position_y).toBeLessThan(room.total_rows);

      const ck = `${s.room_id}:${s.seat_code}`;
      const pk = `${s.room_id}:${s.position_x}:${s.position_y}`;
      expect(codeKeys.has(ck)).toBe(false);
      expect(posKeys.has(pk)).toBe(false);
      codeKeys.add(ck);
      posKeys.add(pk);

      if (s.seat_type_id === SEAT_TYPE_IDS.COUPLE) {
        expect(s.seat_group_id).toMatch(UUID_RE);
        const list = coupleGroups.get(s.seat_group_id) ?? [];
        list.push(s);
        coupleGroups.set(s.seat_group_id, list);
      } else {
        expect(s.seat_group_id).toBeNull();
      }
    }

    expect(coupleGroups.size).toBeGreaterThanOrEqual(1);
    for (const pair of coupleGroups.values()) {
      expect(pair).toHaveLength(2);
      expect(pair[0].room_id).toBe(pair[1].room_id);
      expect(pair[0].row_label).toBe(pair[1].row_label);
      expect(pair[0].position_y).toBe(pair[1].position_y);
      expect(Math.abs(pair[0].position_x - pair[1].position_x)).toBe(1);
      expect(pair[0].status).toBe(pair[1].status);
    }

    expect(seats.some((s) => s.status === 'INACTIVE')).toBe(true);
  });

  it('keeps pricing rules and combo fixtures valid and integer VND', () => {
    const seatTypeIds = new Set(seatTypes.map((st) => st.id));
    const comboIds = new Set(combos.map((c) => c.id));

    for (const r of pricingRules) {
      expect(Number.isInteger(r.price_vnd)).toBe(true);
      expect(r.price_vnd).toBeGreaterThanOrEqual(0);
      expect(seatTypeIds.has(r.seat_type_id)).toBe(true);
      if (r.scope_type === 'GLOBAL') expect(r.scope_id).toBeNull();
      else expect(r.scope_id).toMatch(UUID_RE);
      if (r.valid_from && r.valid_to) {
        expect(new Date(r.valid_to).getTime()).toBeGreaterThan(new Date(r.valid_from).getTime());
      }
    }

    const itemNamesByCombo = new Set();
    for (const c of combos) {
      expect(Number.isInteger(c.price_vnd)).toBe(true);
      expect(c.price_vnd).toBeGreaterThanOrEqual(0);
    }
    for (const item of comboItems) {
      expect(comboIds.has(item.combo_id)).toBe(true);
      expect(item.quantity).toBeGreaterThan(0);
      const key = `${item.combo_id}:${item.item_name.trim().toLowerCase()}`;
      expect(itemNamesByCombo.has(key)).toBe(false);
      itemNamesByCombo.add(key);
    }
  });
});

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

describe.skipIf(!databaseConfigured && !process.env.CI)('TV2 PostgreSQL 17', () => {
  let context;
  let db;

  beforeAll(async () => {
    context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv2_test_',
      requiredExtension: 'btree_gist',
    });
    ({ db } = await context.createSchema());
  });

  afterAll(async () => {
    await context?.close();
  });

  it('runs C04 -> C06 -> C07 -> C08 up, down, up cleanly and seeds idempotently', async () => {
    await mC04.up(db);
    await mC06.up(db);
    await mC07.up(db);
    await mC08.up(db);

    await mC08.down(db);
    await mC07.down(db);
    await mC06.down(db);
    await mC04.down(db);

    await mC04.up(db);
    await mC06.up(db);
    await mC07.up(db);
    await mC08.up(db);

    await seedCinemaRoomSeat(db);
    await seedPricingCombo(db);
    await seedCinemaRoomSeat(db);
    await seedPricingCombo(db);

    const [{ count: seatCount }] = await db('seats').count({ count: '*' });
    const [{ count: ruleCount }] = await db('pricing_rules').count({ count: '*' });
    expect(Number(seatCount)).toBe(seats.length);
    expect(Number(ruleCount)).toBe(pricingRules.length);
  });

  it('enforces DB unique, FK RESTRICT, FK CASCADE, and CHECK constraints', async () => {
    await expect(
      db('cinema_clusters').insert({
        id: randomUUID(),
        code: '  hcm-central ',
        name: 'Duplicate Cluster',
      }),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(db('cinema_clusters').where({ id: clusters[0].id }).del()).rejects.toMatchObject({
      code: '23503',
    });

    await expect(
      db('rooms').insert({
        id: randomUUID(),
        cinema_id: cinemas[0].id,
        name: 'Bad Room',
        screen_type: 'IMAX',
        supported_formats: ['2D'],
      }),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      db('pricing_rules').insert({
        id: randomUUID(),
        name: 'Bad Global Scope',
        scope_type: 'GLOBAL',
        scope_id: cinemas[0].id,
        seat_type_id: SEAT_TYPE_IDS.NORMAL,
        price_vnd: 80000,
      }),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      db('pricing_rules').insert({
        id: randomUUID(),
        name: 'Negative Price',
        scope_type: 'GLOBAL',
        scope_id: null,
        seat_type_id: SEAT_TYPE_IDS.NORMAL,
        price_vnd: -100,
      }),
    ).rejects.toMatchObject({ code: '23514' });

    const tempComboId = randomUUID();
    await db('combos').insert({
      id: tempComboId,
      name: 'Temp Combo Delete Test',
      price_vnd: 10000,
    });
    await db('combo_items').insert({
      id: randomUUID(),
      combo_id: tempComboId,
      item_name: 'Temp Item',
      quantity: 1,
    });
    await db('combos').where({ id: tempComboId }).del();
    const [{ count }] = await db('combo_items')
      .where({ combo_id: tempComboId })
      .count({ count: '*' });
    expect(Number(count)).toBe(0);
  });
});
