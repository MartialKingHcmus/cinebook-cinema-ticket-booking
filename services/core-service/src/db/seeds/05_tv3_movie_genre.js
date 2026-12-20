const movieId = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const genreId = (n) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const genres = [
  [1, 'Hành động', 'hanh-dong'],
  [2, 'Tâm lý', 'tam-ly'],
  [3, 'Hài', 'hai'],
  [4, 'Hoạt hình', 'hoat-hinh'],
  [5, 'Phiêu lưu', 'phieu-luu'],
  [6, 'Khoa học viễn tưởng', 'khoa-hoc-vien-tuong'],
  [7, 'Tình cảm', 'tinh-cam'],
  [8, 'Bí ẩn', 'bi-an'],
].map(([n, name, slug]) => ({ id: genreId(n), name, slug }));

// Explicit numbers keep references stable when adding or reordering fixtures.
const catalog = [
  [1, 'Chuyến tàu cuối cùng', 'chuyen-tau-cuoi-cung', 120, 'now_showing', '2026-12-01', [1]],
  [2, 'Mùa gió qua sân', 'mua-gio-qua-san', 99, 'now_showing', '2026-11-20', [2, 7]],
  [3, 'Hẻm nhỏ nhiều chuyện', 'hem-nho-nhieu-chuyen', 95, 'now_showing', '2026-11-22', [3]],
  [4, 'Cánh buồm giấy', 'canh-buom-giay', 84, 'now_showing', '2026-11-25', [4, 5]],
  [5, 'Tín hiệu từ biển', 'tin-hieu-tu-bien', 118, 'now_showing', '2026-11-28', [5, 6, 8]],
  [6, 'Bản đồ đêm', 'ban-do-dem', 106, 'now_showing', '2026-11-30', [1, 8]],
  [7, 'Chuyến tàu mùa xuân', 'chuyen-tau-mua-xuan', 112, 'coming_soon', '2027-01-01', [3, 7]],
  [8, 'Đảo mây', 'dao-may', 90, 'coming_soon', '2027-01-08', [4, 5]],
  [9, 'Vùng sáng thứ hai', 'vung-sang-thu-hai', 134, 'coming_soon', '2027-01-15', [1, 6]],
  [10, 'Lá thư không tên', 'la-thu-khong-ten', 103, 'coming_soon', '2027-01-22', [2, 8]],
  [11, 'Góc phố cũ', 'goc-pho-cu', 97, 'hidden', '2025-03-04', [2]],
  [12, 'Mật mã sương mù', 'mat-ma-suong-mu', 115, 'hidden', '2025-06-08', [5, 8]],
];

const movies = catalog.map(([n, title, slug, duration_minutes, status, release_date]) => ({
  id: movieId(n),
  title,
  slug,
  duration_minutes,
  status,
  release_date,
  synopsis:
    n === 1
      ? 'Nội dung phim giả lập phục vụ review contract.'
      : `Phim giả lập Cinebook – ${title}.`,
  director: 'Đạo diễn mẫu',
  cast_names: ['Diễn viên mẫu'],
  poster_url: `https://example.com/cinebook/poster-${n === 1 ? 'demo' : slug}.jpg`,
  age_rating: 'T13',
}));

const links = catalog.flatMap(([n, , , , , , ids]) =>
  ids.map((id) => ({ movie_id: movieId(n), genre_id: genreId(id) })),
);

async function insertFixtures(trx, table, rows) {
  await trx(table).insert(rows).onConflict('id').ignore();
  // A reused UUID must never attach demo links to an unrelated record.
  const matches = await trx(table)
    .whereIn(
      ['id', 'slug'],
      rows.map(({ id, slug }) => [id, slug]),
    )
    .select('id');
  if (matches.length !== rows.length) throw new Error(`TV3 fixture ID conflict in ${table}`);
}

export async function seed(knex) {
  await knex.transaction(async (trx) => {
    await insertFixtures(trx, 'genres', genres);
    await insertFixtures(trx, 'movies', movies);
    await trx('movie_genres').insert(links).onConflict(['movie_id', 'genre_id']).ignore();
  });
}
