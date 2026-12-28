// Artwork for existing catalog entries, keyed by their seeded movie IDs.
const existingArtwork = [
  [
    'aa640d10-1bd4-5b83-a411-050ff1efded3',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b22180b2b56c630349438.webp',
  ],
  [
    '09b105f5-be34-5f80-8d0e-487592b20c57',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b1f86f9147dd333814800.webp',
  ],
  [
    'ca976e4f-21f1-5a89-99cc-384276f048df',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6afa82408464f288245726.webp',
  ],
  [
    '7ccd03c0-920d-5b61-a652-4c5ba04f1445',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b1780b6a9592994936487.webp',
  ],
  [
    '28793b1c-32af-5793-b36c-d894c8a49721',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6af68420bd29f330752542.webp',
  ],
  [
    'a85a29a8-6f7e-5fc9-959a-4758b732930c',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6a5dc145331fa663259122.webp',
  ],
  [
    '229fee97-a5d4-5c79-9d9e-632bd3e1d025',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6af554481c6a0618700258.webp',
  ],
  [
    'a2bbfa43-2622-5e5e-a3bf-1617f646894e',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6ad721541769a250956944.webp',
  ],
  [
    '78e6f676-4c16-5665-8c46-c813b29337aa',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b0e42f3aa7f6199685820.webp',
  ],
  [
    'eed1a567-9bc3-5773-854f-4cf5fa9f383a',
    'https://cdn.moveek.com/storage/media/cache/large/686f5156b798c522310613.webp',
  ],
  ['31c8deca-29ad-5c51-906b-bffb1bc1e481', '/reference-medi-cine/backdrops/avengers.webp'],
  ['d380ff95-8bb2-5cf8-bf1f-2a3ab4d8b62e', '/reference-medi-cine/backdrops/don-hang-ma-am.webp'],
  [
    '672f9d17-ab5d-5364-860f-a8d2ab02e7bd',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b0ce35a39e62158270703.webp',
  ],
  [
    '46417ad3-1681-53e6-b33f-d67626590ab5',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b0ce66a79003190630514.webp',
  ],
  [
    '7ec978d8-fa65-516f-b259-aef10e71e87b',
    'https://image.tmdb.org/t/p/w1920_and_h1080_bestv2/xWT5F1DNxciNLEMXRl49iq8zvN7.jpg',
  ],
  [
    '02f18da6-45ef-55a1-b636-af968703dd9f',
    'https://image.tmdb.org/t/p/w1920_and_h1080_multi_faces/bJZIsxMa3Bk5RvkseyKrvjrQYxr.jpg',
  ],
  [
    '4a642660-638c-586a-9192-c04cf3880769',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6af695333f173560851495.webp',
  ],
  [
    '8af245d0-1eab-503b-af5b-a437f4176294',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6af6946893bc8184438338.webp',
  ],
  [
    '22276d57-0f4b-5f66-aef7-9f8dcb16954d',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b01934ed00b2460755915.webp',
  ],
  [
    'b82a1828-f3ad-5362-a325-f355fda591ec',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b0cfec83e7d7036164442.webp',
  ],
  ['71d3b380-7370-53e3-9d3a-2d66c01e5904', '/reference-medi-cine/backdrops/me-min.webp'],
  [
    '79d26e8a-fdcd-5fcf-8a65-aa2590e20b4e',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6ad57e5b1c060778114777.webp',
  ],
  [
    '6dd07f30-c5c8-5286-8b42-7a454b314fbf',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6ae8c555da365877723687.webp',
  ],
  [
    '6307356b-24c5-5ee4-b261-b66e4d3779d0',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6ad8c22a586da274285460.webp',
  ],
  [
    'ce5286db-dadc-579e-b1b3-47035af1b095',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6a3cadd2a7e90538037741.webp',
  ],
  ['39414d1f-608a-5e00-a5b1-8e98513cde75', '/reference-medi-cine/backdrops/mv-005.jpg'],
  [
    'e1243b8d-2af7-5101-9e58-85615084ab24',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6ae9538659dcd348995400.webp',
  ],
  [
    '67b22f1c-c174-58f8-8d77-78bc20fa5cf2',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6af96292dedd6817696130.webp',
  ],
  [
    'd9747e4a-e74e-54a8-892d-cf92806fad80',
    'https://cdn.moveek.com/storage/media/cache/large_2x/69f8681af3030272146599.webp',
  ],
  [
    '74011e51-d598-5c82-8fdf-690551603fa1',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6aab897d5dfb4137959568.webp',
  ],
  [
    '0c4220bb-ec7e-5194-85e4-1043333895e7',
    'https://cdn.moveek.com/storage/media/cache/large_2x/6b163f797ece3536776016.webp',
  ],
];

export async function up(knex) {
  await knex.schema.alterTable('movies', (table) => {
    table.text('backdrop_url').nullable();
  });
  for (const [id, backdropUrl] of existingArtwork) {
    await knex('movies')
      .where({ id })
      .whereNull('backdrop_url')
      .update({ backdrop_url: backdropUrl });
  }
}

export async function down(knex) {
  await knex.schema.alterTable('movies', (table) => table.dropColumn('backdrop_url'));
}
