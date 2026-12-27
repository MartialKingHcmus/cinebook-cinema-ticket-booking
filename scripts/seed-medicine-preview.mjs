
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import knexFactory from 'knex';
import { seed as seedUsers } from '../services/core-service/src/db/seeds/01_tv1_roles_and_demo_users.js';
import { seed as seedRooms } from '../services/core-service/src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedAssignments } from '../services/core-service/src/db/seeds/03_tv1_demo_cluster_assignments.js';
import { seed as seedPricing } from '../services/core-service/src/db/seeds/04_tv2_pricing_combo.js';
import { DEMO_USERS } from '../services/core-service/src/db/fixtures/auth-demo.js';
import { buildShowtimeSeatSeedRows } from '../services/core-service/src/db/seeds/07_tv4_showtime_seats.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = new URL(process.env.CORE_DATABASE_URL || 'http://invalid');
if (process.env.NODE_ENV !== 'development' || url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' || url.port !== '15441' ||
    url.pathname !== '/cinebook_medicine_ui_test' || url.username !== 'medicine_demo') {
  throw new Error('Refusing seed: expected dedicated local medicine fixture database');
}
const database = knexFactory({client: 'pg', connection: process.env.CORE_DATABASE_URL});
const catalogue = JSON.parse(fs.readFileSync(path.join(root,'apps/web/src/routes/reference-catalogue.json'),'utf8'));
const stableId = (key) => {
  const s = createHash('sha256').update('cinebook-medicine-preview:'+key).digest('hex').slice(0,32);
  return s.slice(0,8)+'-'+s.slice(8,12)+'-4'+s.slice(13,16)+'-8'+s.slice(17,20)+'-'+s.slice(20);
};
const slug = (value) => value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu,'').replace(/đ/g,'d').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,100);
try {
  await database.raw('CREATE EXTENSION IF NOT EXISTS btree_gist');
  await database.migrate.latest({directory:path.join(root,'services/core-service/src/db/migrations'), extension:'js'});
  const counts = await database('movies').count('* as count').first();
  if (Number(counts.count) !== 0) throw new Error('Isolated catalogue is no longer empty; refusing to overwrite');
  await seedUsers(database);
  await seedRooms(database);
  await seedAssignments(database);
  await seedPricing(database);
  const names = [...new Set(catalogue.flatMap(movie=>movie.genres.map(g=>g.name)))];
  const genreByName = new Map(names.map(name => [name,{id:stableId('genre:'+name),name,slug:slug(name)+'-'+stableId('genre:'+name).slice(0,6)}]));
  const movies = catalogue.map(movie => ({
    id:movie.id,
    title:movie.title,
    slug:slug(movie.title)+'-'+movie.id.slice(0,6),
    synopsis:movie.synopsis,
    duration_minutes:movie.durationMinutes || 1,
    age_rating:movie.ageRating,
    release_date:movie.releaseDate,
    director:movie.directors.join(', ') || null,
    cast_names:movie.castNames,
    poster_url:movie.posterUrl,
    trailer_url:movie.trailerUrl,
    status:movie.status,
  }));
  const nowShowing = catalogue.filter(movie=>movie.status==='now_showing' && movie.durationMinutes);
  await database.transaction(async trx=>{
    await trx('genres').insert([...genreByName.values()]);
    await trx('movies').insert(movies);
    const links = catalogue.flatMap(movie=>movie.genres.map(genre=>({movie_id:movie.id,genre_id:genreByName.get(genre.name).id})));
    if(links.length)await trx('movie_genres').insert(links).onConflict(['movie_id','genre_id']).ignore();
    const rooms=await trx('rooms').where({status:'ACTIVE'}).select('id','cinema_id').orderBy('id');
    const roomSeats=await trx('seats').whereIn('room_id',rooms.map(r=>r.id)).select('id','room_id','status');
    const tomorrow = new Date(Date.now()+86400000);
    const localDay = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(tomorrow);
    const first = Date.parse(localDay+'T10:00:00+07:00');
    const showtimes = nowShowing.map((movie,i)=>{
      const slot=Math.floor(i/rooms.length),room=rooms[i%rooms.length];
      const startAt=new Date(first+(Math.floor(slot/3)*24+(slot%3)*4)*3600000);
      const endAt=new Date(startAt.getTime()+movie.durationMinutes*60000);
      return {id:stableId('showtime:'+movie.id),movie_id:movie.id,cinema_id:room.cinema_id,room_id:room.id,format:'2D',start_at:startAt.toISOString(),end_at:endAt.toISOString(),buffer_minutes:15,occupied_until_at:new Date(endAt.getTime()+900000).toISOString(),sellable_seat_count:roomSeats.filter(s=>s.room_id===room.id&&s.status==='ACTIVE').length,status:'on_sale',created_by:DEMO_USERS.admin.id};
    });
    if(showtimes.length){
      await trx('showtimes').insert(showtimes);
      await trx('showtime_seats').insert(buildShowtimeSeatSeedRows(showtimes,roomSeats));
    }
  });
  console.log(JSON.stringify({movies:movies.length,genres:genreByName.size,seededShowtimes:nowShowing.length,unknownDurations:catalogue.filter(m=>!m.durationMinutes).length}));
} finally { await database.destroy(); }
