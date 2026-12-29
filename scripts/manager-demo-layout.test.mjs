import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isLegacySeedMovie,
  layout,
  LEGACY_SEED_MOVIES,
  legacyRooms,
} from './manager-demo-layout.mjs';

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

test('Detects all 12 legacy seed movies for both old example.com URLs and current SVG posters', () => {
  assert.equal(LEGACY_SEED_MOVIES.length, 12);
  for (const [index, [id, slug]] of LEGACY_SEED_MOVIES.entries()) {
    assert.equal(
      isLegacySeedMovie({ id, slug, poster_url: `https://example.com/cinebook/${slug}.jpg` }),
      true,
    );
    const svgPoster = `/images/posters/poster-${index === 0 ? 'demo' : slug}.svg`;
    assert.equal(isLegacySeedMovie({ id, slug, poster_url: svgPoster }), true);
    // Rejects admin-replaced real poster even if id and slug match
    assert.equal(
      isLegacySeedMovie({
        id,
        slug,
        poster_url: 'https://cdn.moveek.com/storage/media/cache/hero_poster/real.webp',
      }),
      false,
    );
    // Rejects mismatched slug or id
    assert.equal(isLegacySeedMovie({ id, slug: `${slug}-edited`, poster_url: svgPoster }), false);
    assert.equal(
      isLegacySeedMovie({
        id: '99999999-0000-4000-8000-000000000001',
        slug,
        poster_url: svgPoster,
      }),
      false,
    );
  }

  // Never flags any real UI demo catalogue movie from seed 08
  const uiCatalogue = JSON.parse(
    readFileSync(
      new URL('../services/core-service/src/db/fixtures/ui-demo-catalogue.json', import.meta.url),
      'utf8',
    ),
  );
  for (const movie of uiCatalogue) {
    assert.equal(
      isLegacySeedMovie({ id: movie.id, slug: movie.title, poster_url: movie.posterUrl }),
      false,
    );
  }
});
