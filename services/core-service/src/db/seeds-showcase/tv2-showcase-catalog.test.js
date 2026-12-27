import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CINEMA_IDS,
  CLUSTER_IDS,
  ROOM_IDS,
  SEAT_TYPE_IDS,
} from '../seeds/02_tv2_cinema_room_seat.js';
import { COMBO_IDS, PRICING_RULE_IDS } from '../seeds/04_tv2_pricing_combo.js';
import {
  SHOWCASE_CINEMA_IDS,
  SHOWCASE_CLUSTER_IDS,
  SHOWCASE_COMBO_IDS,
  SHOWCASE_PRICING_RULE_IDS,
  SHOWCASE_ROOM_IDS,
  showcaseCinemas,
  showcaseClusters,
  showcaseComboItems,
  showcaseCombos,
  showcasePricingRules,
  showcaseRooms,
  showcaseSeats,
} from './01_tv2_showcase_catalog.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

describe('TV2 G3 Showcase catalog seed invariants', () => {
  it('has zero UUID collisions with base demo seeds (02 & 04)', () => {
    const demoIds = new Set([
      ...Object.values(CLUSTER_IDS),
      ...Object.values(CINEMA_IDS),
      ...Object.values(ROOM_IDS),
      ...Object.values(PRICING_RULE_IDS),
      ...Object.values(COMBO_IDS),
    ]);
    const showcaseIds = [
      ...Object.values(SHOWCASE_CLUSTER_IDS),
      ...Object.values(SHOWCASE_CINEMA_IDS),
      ...Object.values(SHOWCASE_ROOM_IDS),
      ...Object.values(SHOWCASE_PRICING_RULE_IDS),
      ...Object.values(SHOWCASE_COMBO_IDS),
    ];

    expect(new Set(showcaseIds).size).toBe(showcaseIds.length);
    for (const id of showcaseIds) {
      expect(demoIds.has(id)).toBe(false);
    }
  });

  it('satisfies EXT-03 Seat POV geometry invariants (center aisle, bounds, VIP, atomic COUPLE pairs)', () => {
    for (const room of showcaseRooms) {
      const roomSeats = showcaseSeats.filter((s) => s.room_id === room.id);
      const aisleCol = Math.floor(room.total_cols / 2);

      // Sparse center aisle must contain zero seats
      expect(roomSeats.some((s) => s.position_x === aisleCol)).toBe(false);
      // Every seat must stay inside [0..total_cols-1] x [0..total_rows-1]
      for (const seat of roomSeats) {
        expect(seat.position_x).toBeGreaterThanOrEqual(0);
        expect(seat.position_x).toBeLessThan(room.total_cols);
        expect(seat.position_y).toBeGreaterThanOrEqual(0);
        expect(seat.position_y).toBeLessThan(room.total_rows);
      }

      // Every COUPLE group must have exactly 2 adjacent seats on the same row
      const coupleSeats = roomSeats.filter((s) => s.seat_type_id === SEAT_TYPE_IDS.COUPLE);
      expect(coupleSeats.length).toBeGreaterThanOrEqual(2);
      const byGroup = new Map();
      for (const seat of coupleSeats) {
        expect(seat.couple_group_id).toBeTruthy();
        const list = byGroup.get(seat.couple_group_id) ?? [];
        list.push(seat);
        byGroup.set(seat.couple_group_id, list);
      }
      for (const pair of byGroup.values()) {
        expect(pair).toHaveLength(2);
        expect(pair[0].position_y).toBe(pair[1].position_y);
        expect(Math.abs(pair[0].position_x - pair[1].position_x)).toBe(1);
      }

      // Must include VIP seats for multi-tier pricing/POV demo
      expect(roomSeats.some((s) => s.seat_type_id === SEAT_TYPE_IDS.VIP)).toBe(true);
    }
  });

  it('includes both ACTIVE and INACTIVE cinemas/combos and valid local SVG combo assets', () => {
    expect(showcaseClusters.length).toBeGreaterThanOrEqual(1);
    expect(showcaseCinemas.some((c) => c.status === 'ACTIVE')).toBe(true);
    expect(showcaseCinemas.some((c) => c.status === 'INACTIVE')).toBe(true);
    expect(showcaseCombos.some((c) => c.status === 'ACTIVE')).toBe(true);
    expect(showcaseCombos.some((c) => c.status === 'INACTIVE')).toBe(true);
    expect(showcasePricingRules.length).toBeGreaterThanOrEqual(6);

    for (const combo of showcaseCombos) {
      expect(combo.image_url).toMatch(/^\/images\/combos\/[a-z0-9-]+\.svg$/);
      const assetPath = path.join(REPO_ROOT, 'apps/web/public', combo.image_url);
      expect(existsSync(assetPath)).toBe(true);
      const items = showcaseComboItems.filter((item) => item.combo_id === combo.id);
      expect(items.length).toBeGreaterThanOrEqual(2);
    }
  });
});

