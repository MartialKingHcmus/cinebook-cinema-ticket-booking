import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, legacyRooms } from './manager-demo-layout.mjs';

for (const [i, expected] of [160, 96, 108, 56].entries()) {
  test('Complete layout with ' + expected + ' physical seats', () => {
    const { seats, width, height } = layout(legacyRooms[i] ?? 'standard');
    assert.equal(seats.length, expected);
    assert.equal(new Set(seats.map((s) => s.seat_code)).size, expected);
    assert.equal(new Set(seats.map((s) => s.position_y * width + s.position_x)).size, expected);
    assert.deepEqual(new Set(seats.map((s) => s.type)), new Set(['NORMAL', 'VIP', 'COUPLE']));
    const pairs = new Map();
    for (const s of seats) {
      if (s.position_y !== height - 1) {
        assert.equal(s.seat_group_id, null);
        continue;
      }
      assert.equal(s.type, 'COUPLE');
      assert(s.seat_group_id);
      if (!pairs.has(s.seat_group_id)) pairs.set(s.seat_group_id, []);
      pairs.get(s.seat_group_id).push(s.position_x);
    }
    assert.equal(pairs.size, width / 2);
    for (const pair of pairs.values()) {
      assert.equal(pair.length, 2);
      assert.equal(pair[1], pair[0] + 1);
      assert.notEqual(pair[1], width / 2);
    }
  });
}
