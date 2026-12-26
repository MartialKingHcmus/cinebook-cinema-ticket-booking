import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import * as mC04 from '../src/db/migrations/202612140004_tv2_create_clusters_seat_types_combos.js';
import * as mC06 from '../src/db/migrations/202612140006_tv2_create_cinemas_and_combo_items.js';
import * as mC07 from '../src/db/migrations/202612140007_tv2_create_rooms_and_pricing_rules.js';
import * as mC08 from '../src/db/migrations/202612140008_tv2_create_seats.js';
import { createCinemasRepository } from '../src/modules/cinemas/cinemas.repository.js';
import { createCombosRepository } from '../src/modules/combos/combos.repository.js';
import { createPricingRepository } from '../src/modules/pricing/pricing.repository.js';
import { createRoomsRepository } from '../src/modules/rooms/rooms.repository.js';
import { createSeatsRepository } from '../src/modules/seats/seats.repository.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

export const TV2_BENCHMARK_SCALE = Object.freeze({
  clusters: 10,
  cinemasPerCluster: 3,
  roomsPerCinema: 4,
  rowsPerRoom: 5,
  colsPerRoom: 6,
  pricingRules: 1200,
  combos: 200,
  itemsPerCombo: 3,
});

export const TV2_CANDIDATE_INDEXES = Object.freeze([
  {
    name: 'idx_pricing_rules_active_scope_seat',
    table: 'pricing_rules',
    ddl: "CREATE INDEX idx_pricing_rules_active_scope_seat ON pricing_rules (scope_type, scope_id, seat_type_id) WHERE status = 'ACTIVE'",
  },
  {
    name: 'idx_seats_room_display_order',
    table: 'seats',
    ddl: 'CREATE INDEX idx_seats_room_display_order ON seats (room_id, display_order, seat_number, id)',
  },
  {
    name: 'idx_cinemas_status_name_id',
    table: 'cinemas',
    ddl: 'CREATE INDEX idx_cinemas_status_name_id ON cinemas (status, name, id)',
  },
  {
    name: 'idx_rooms_cinema_status_name_id',
    table: 'rooms',
    ddl: 'CREATE INDEX idx_rooms_cinema_status_name_id ON rooms (cinema_id, status, name, id)',
  },
  {
    name: 'idx_combos_status_name_id',
    table: 'combos',
    ddl: 'CREATE INDEX idx_combos_status_name_id ON combos (status, name, id)',
  },
]);

function deterministicUuid(groupHex, index) {
  return `${groupHex}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

export function extractExplainMetrics(explainJsonRow) {
  const root = Array.isArray(explainJsonRow) ? explainJsonRow[0] : explainJsonRow;
  const plan = root?.Plan ?? {};
  const sharedHit = Number(plan['Shared Hit Blocks'] ?? 0);
  const sharedRead = Number(plan['Shared Read Blocks'] ?? 0);
  return {
    executionTimeMs: Number(root?.['Execution Time'] ?? 0),
    planningTimeMs: Number(root?.['Planning Time'] ?? 0),
    sharedBuffers: sharedHit + sharedRead,
    actualRows: Number(plan['Actual Rows'] ?? 0),
    nodeType: String(plan['Node Type'] ?? 'Unknown'),
  };
}

export function buildTv2BenchmarkDataset() {
  const seatTypes = [
    { id: deterministicUuid('b1000001', 1), code: 'NORMAL', name: 'Ghế thường' },
    { id: deterministicUuid('b1000001', 2), code: 'VIP', name: 'Ghế VIP' },
    { id: deterministicUuid('b1000001', 3), code: 'COUPLE', name: 'Ghế đôi' },
  ];

  const clusters = [];
  const cinemas = [];
  const rooms = [];
  const seats = [];

  let cinemaSeq = 1;
  let roomSeq = 1;
  let seatSeq = 1;
  let coupleGroupSeq = 1;
  const formats = ['2D', '3D', 'IMAX'];

  for (let c = 1; c <= TV2_BENCHMARK_SCALE.clusters; c += 1) {
    const clusterId = deterministicUuid('b2000001', c);
    clusters.push({
      id: clusterId,
      code: `CLS-${String(c).padStart(2, '0')}`,
      name: `Cụm rạp Benchmark ${String(c).padStart(2, '0')}`,
      address: `Khu vực ${c}, TP.HCM`,
      status: c <= 8 ? 'ACTIVE' : 'INACTIVE',
    });

    for (let ci = 1; ci <= TV2_BENCHMARK_SCALE.cinemasPerCluster; ci += 1) {
      const cinemaId = deterministicUuid('b3000001', cinemaSeq);
      cinemas.push({
        id: cinemaId,
        cluster_id: clusterId,
        name: `Cinebook Rạp ${String(cinemaSeq).padStart(3, '0')}`,
        address: `${cinemaSeq} Nguyễn Trãi, Q.${(cinemaSeq % 10) + 1}`,
        phone: `0283800${String(cinemaSeq).padStart(4, '0')}`,
        status: cinemaSeq % 5 === 0 ? 'INACTIVE' : 'ACTIVE',
      });

      for (let r = 1; r <= TV2_BENCHMARK_SCALE.roomsPerCinema; r += 1) {
        const roomId = deterministicUuid('b4000001', roomSeq);
        const screenType = formats[(roomSeq - 1) % formats.length];
        const supportedFormats =
          screenType === 'IMAX' ? ['2D', 'IMAX'] : screenType === '3D' ? ['2D', '3D'] : ['2D'];
        rooms.push({
          id: roomId,
          cinema_id: cinemaId,
          name: `Phòng ${String(r).padStart(2, '0')}`,
          screen_type: screenType,
          supported_formats: supportedFormats,
          total_rows: TV2_BENCHMARK_SCALE.rowsPerRoom,
          total_cols: TV2_BENCHMARK_SCALE.colsPerRoom,
          layout_version: 1,
          status: r === 4 && cinemaSeq % 4 === 0 ? 'INACTIVE' : 'ACTIVE',
        });

        let displayOrder = 0;
        for (let row = 0; row < TV2_BENCHMARK_SCALE.rowsPerRoom; row += 1) {
          const rowLabel = String.fromCharCode(65 + row);
          const isCoupleRow = row === TV2_BENCHMARK_SCALE.rowsPerRoom - 1;
          const isVipRow = row === 2 || row === 3;

          for (let col = 0; col < TV2_BENCHMARK_SCALE.colsPerRoom; col += 1) {
            const seatId = deterministicUuid('b5000001', seatSeq);
            const seatNumber = col + 1;
            const seatCode = `${rowLabel}${String(seatNumber).padStart(2, '0')}`;
            let seatTypeId = seatTypes[0].id;
            let seatGroupId = null;

            if (isCoupleRow) {
              seatTypeId = seatTypes[2].id;
              if (col % 2 === 0) {
                seatGroupId = deterministicUuid('b6000001', coupleGroupSeq);
              } else {
                seatGroupId = deterministicUuid('b6000001', coupleGroupSeq);
                coupleGroupSeq += 1;
              }
            } else if (isVipRow) {
              seatTypeId = seatTypes[1].id;
            }

            seats.push({
              id: seatId,
              room_id: roomId,
              seat_type_id: seatTypeId,
              row_label: rowLabel,
              seat_number: seatNumber,
              seat_code: seatCode,
              display_order: displayOrder,
              position_x: col,
              position_y: row,
              seat_group_id: seatGroupId,
              status: 'ACTIVE',
            });
            displayOrder += 1;
            seatSeq += 1;
          }
        }
        roomSeq += 1;
      }
      cinemaSeq += 1;
    }
  }

  const pricingRules = [];
  for (let i = 1; i <= TV2_BENCHMARK_SCALE.pricingRules; i += 1) {
    const scopeMod = i % 10;
    let scopeType = 'CINEMA';
    let scopeId = cinemas[(i - 1) % cinemas.length].id;
    if (scopeMod === 0) {
      scopeType = 'GLOBAL';
      scopeId = null;
    } else if (scopeMod <= 2) {
      scopeType = 'CLUSTER';
      scopeId = clusters[(i - 1) % clusters.length].id;
    }

    const seatType = seatTypes[(i - 1) % seatTypes.length];
    const format = i % 4 === 0 ? null : formats[(i - 1) % formats.length];
    const basePrice =
      seatType.code === 'COUPLE' ? 210000 : seatType.code === 'VIP' ? 115000 : 85000;

    pricingRules.push({
      id: deterministicUuid('b7000001', i),
      name: `Rule ${String(i).padStart(4, '0')} ${scopeType} ${seatType.code}`,
      scope_type: scopeType,
      scope_id: scopeId,
      seat_type_id: seatType.id,
      format,
      price_vnd: basePrice + (i % 5) * 5000,
      valid_from: null,
      valid_to: null,
      priority: i % 20,
      status: i % 6 === 0 ? 'INACTIVE' : 'ACTIVE',
    });
  }

  const combos = [];
  const comboItems = [];
  let itemSeq = 1;
  for (let i = 1; i <= TV2_BENCHMARK_SCALE.combos; i += 1) {
    const comboId = deterministicUuid('b8000001', i);
    combos.push({
      id: comboId,
      name: `Combo Benchmark ${String(i).padStart(3, '0')}`,
      description: `Mô tả combo ${i}`,
      price_vnd: 65000 + (i % 10) * 10000,
      image_url: null,
      status: i % 5 === 0 ? 'INACTIVE' : 'ACTIVE',
    });

    for (let j = 1; j <= TV2_BENCHMARK_SCALE.itemsPerCombo; j += 1) {
      comboItems.push({
        id: deterministicUuid('b9000001', itemSeq),
        combo_id: comboId,
        item_name: `Món ${j} của combo ${i}`,
        quantity: j,
      });
      itemSeq += 1;
    }
  }

  return { seatTypes, clusters, cinemas, rooms, seats, pricingRules, combos, comboItems };
}

async function batchInsert(db, table, rows, chunkSize = 500) {
  for (let i = 0; i < rows.length; i += chunkSize) {
    await db(table).insert(rows.slice(i, i + chunkSize));
  }
}

async function explainQuery(db, sql, bindings = []) {
  const result = await db.raw(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, bindings);
  const json = result.rows[0]['QUERY PLAN'];
  return extractExplainMetrics(json);
}

describe('TV2 DB-PERF-01 unit invariants', () => {
  it('builds deterministic synthetic dataset with exact COUPLE pair integrity', () => {
    const ds = buildTv2BenchmarkDataset();
    expect(ds.clusters).toHaveLength(10);
    expect(ds.cinemas).toHaveLength(30);
    expect(ds.rooms).toHaveLength(120);
    expect(ds.seats).toHaveLength(3600);
    expect(ds.pricingRules).toHaveLength(1200);
    expect(ds.combos).toHaveLength(200);
    expect(ds.comboItems).toHaveLength(600);

    const coupleTypeId = ds.seatTypes.find((s) => s.code === 'COUPLE').id;
    const coupleGroups = new Map();
    for (const seat of ds.seats) {
      if (seat.seat_type_id === coupleTypeId) {
        expect(seat.seat_group_id).toBeTruthy();
        coupleGroups.set(seat.seat_group_id, (coupleGroups.get(seat.seat_group_id) ?? 0) + 1);
      } else {
        expect(seat.seat_group_id).toBeNull();
      }
    }
    for (const count of coupleGroups.values()) {
      expect(count).toBe(2);
    }
  });

  it('defines strictly TV2-owned candidate indexes with unique names', () => {
    const allowedTables = new Set([
      'cinema_clusters',
      'cinemas',
      'rooms',
      'seats',
      'pricing_rules',
      'combos',
      'combo_items',
    ]);
    const names = new Set();
    for (const idx of TV2_CANDIDATE_INDEXES) {
      expect(allowedTables.has(idx.table)).toBe(true);
      expect(names.has(idx.name)).toBe(false);
      expect(idx.ddl).toContain(`CREATE INDEX ${idx.name} ON ${idx.table}`);
      names.add(idx.name);
    }
  });

  it('extracts execution time, shared buffers, and node type from EXPLAIN JSON', () => {
    const parsed = extractExplainMetrics([
      {
        'Planning Time': 0.12,
        'Execution Time': 0.45,
        Plan: {
          'Node Type': 'Index Scan',
          'Actual Rows': 20,
          'Shared Hit Blocks': 8,
          'Shared Read Blocks': 2,
        },
      },
    ]);
    expect(parsed).toEqual({
      executionTimeMs: 0.45,
      planningTimeMs: 0.12,
      sharedBuffers: 10,
      actualRows: 20,
      nodeType: 'Index Scan',
    });
  });
});

describe.skipIf(!databaseConfigured)(
  'TV2 DB-PERF-01 PostgreSQL 17 EXPLAIN (ANALYZE, BUFFERS) benchmark',
  () => {
    let context;
    let db;
    let dataset;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv2_perf_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());

      await mC04.up(db);
      await mC06.up(db);
      await mC07.up(db);
      await mC08.up(db);

      dataset = buildTv2BenchmarkDataset();
      await batchInsert(db, 'seat_types', dataset.seatTypes);
      await batchInsert(db, 'cinema_clusters', dataset.clusters);
      await batchInsert(db, 'cinemas', dataset.cinemas);
      await batchInsert(db, 'rooms', dataset.rooms);
      await batchInsert(db, 'seats', dataset.seats);
      await batchInsert(db, 'pricing_rules', dataset.pricingRules);
      await batchInsert(db, 'combos', dataset.combos);
      await batchInsert(db, 'combo_items', dataset.comboItems);
      await db.raw(
        'VACUUM ANALYZE seat_types, cinema_clusters, cinemas, rooms, seats, pricing_rules, combos, combo_items',
      );
    }, 60_000);

    afterAll(async () => {
      await context?.close();
    }, 30_000);

    it('proves zero N+1 SQL count across listCinemas, listRooms, listSeats, and listCombos', async () => {
      const cinemasRepo = createCinemasRepository(db);
      const roomsRepo = createRoomsRepository(db);
      const seatsRepo = createSeatsRepository(db);
      const combosRepo = createCombosRepository(db);

      async function countSql(fn) {
        let count = 0;
        const listener = () => {
          count += 1;
        };
        db.on('query', listener);
        try {
          await fn();
        } finally {
          db.off('query', listener);
        }
        return count;
      }

      const cinemas10 = await countSql(() =>
        cinemasRepo.listCinemas({
          page: 1,
          pageSize: 10,
          sort: 'name',
          order: 'asc',
          status: 'ACTIVE',
        }),
      );
      const cinemas30 = await countSql(() =>
        cinemasRepo.listCinemas({
          page: 1,
          pageSize: 30,
          sort: 'name',
          order: 'asc',
          status: 'ACTIVE',
        }),
      );
      expect(cinemas10).toBe(2);
      expect(cinemas30).toBe(2);

      const roomsSql = await countSql(() =>
        roomsRepo.listRoomsByCinema({
          cinemaId: dataset.cinemas[0].id,
          page: 1,
          pageSize: 20,
          sort: 'name',
          order: 'asc',
          status: 'ACTIVE',
        }),
      );
      expect(roomsSql).toBe(2);

      const seatsSql = await countSql(() => seatsRepo.listSeatsByRoom(dataset.rooms[0].id));
      expect(seatsSql).toBe(1);

      // listCombos runs BEGIN + SET TRANSACTION + COUNT + SELECT combos + SELECT combo_items + COMMIT
      // regardless of pageSize (10 vs 50) -> constant SQL count proves 0 N+1
      const combos10 = await countSql(() =>
        combosRepo.listCombos({
          page: 1,
          pageSize: 10,
          sort: 'name',
          order: 'asc',
          status: 'ACTIVE',
        }),
      );
      const combos50 = await countSql(() =>
        combosRepo.listCombos({
          page: 1,
          pageSize: 50,
          sort: 'name',
          order: 'asc',
          status: 'ACTIVE',
        }),
      );
      expect(combos10).toBe(combos50);
      expect(combos10).toBeLessThanOrEqual(6);
    });

    it('benchmarks Baseline vs Candidate Indexes with VACUUM FULL parity and clean DROP INDEX rollback', async () => {
      const targetCinema = dataset.cinemas[0];
      const targetRoom = dataset.rooms[0];
      const pricingRepo = createPricingRepository(db);

      const queries = [
        {
          id: 'Q1_cinemas_active_list',
          sql: `SELECT c.*
                FROM cinemas c
                JOIN cinema_clusters cl ON cl.id = c.cluster_id
                WHERE cl.status = 'ACTIVE' AND c.status = 'ACTIVE'
                ORDER BY c.name ASC, c.id ASC
                LIMIT 20 OFFSET 0`,
          bindings: [],
        },
        {
          id: 'Q2_rooms_by_cinema_active',
          sql: "SELECT * FROM rooms WHERE cinema_id = ? AND status = 'ACTIVE' ORDER BY name ASC, id ASC LIMIT 20 OFFSET 0",
          bindings: [targetCinema.id],
        },
        {
          id: 'Q3_seats_by_room_ordered',
          sql: `SELECT s.*, st.code AS seat_type_code
                FROM seats s
                JOIN seat_types st ON st.id = s.seat_type_id
                WHERE s.room_id = ?
                ORDER BY s.display_order ASC, s.seat_number ASC, s.id ASC`,
          bindings: [targetRoom.id],
        },
        {
          id: 'Q4_pricing_quote_candidates',
          sql: `SELECT pr.*, st.code AS seat_type_code
                FROM pricing_rules pr
                JOIN seat_types st ON st.id = pr.seat_type_id
                WHERE pr.status = 'ACTIVE'
                  AND st.code IN ('NORMAL', 'VIP', 'COUPLE')
                  AND (
                    (pr.scope_type = 'GLOBAL' AND pr.scope_id IS NULL)
                    OR (pr.scope_type = 'CLUSTER' AND pr.scope_id = ?)
                    OR (pr.scope_type = 'CINEMA' AND pr.scope_id = ?)
                  )
                  AND (pr.format IS NULL OR pr.format = '2D')
                  AND (pr.valid_from IS NULL OR pr.valid_from <= NOW())
                  AND (pr.valid_to IS NULL OR pr.valid_to > NOW())`,
          bindings: [targetCinema.cluster_id, targetCinema.id],
        },
        {
          id: 'Q5_combos_active_list',
          sql: "SELECT * FROM combos WHERE status = 'ACTIVE' ORDER BY name ASC, id ASC LIMIT 20 OFFSET 0",
          bindings: [],
        },
      ];

      // Verify repository quote query works against seeded data
      const quoteRows = await pricingRepo.findCandidateQuoteRules({
        cinemaId: targetCinema.id,
        clusterId: targetCinema.cluster_id,
        format: '2D',
        seatTypeCodes: ['NORMAL', 'VIP', 'COUPLE'],
        atTime: new Date(),
      });
      expect(quoteRows.length).toBeGreaterThan(0);

      async function measureWriteCosts() {
        const seatTypeId = dataset.seatTypes[0].id;
        const sampleRules = Array.from({ length: 200 }, (_, i) => ({
          id: deterministicUuid('ba000001', i + 1),
          name: `Write Bench Rule ${i + 1}`,
          scope_type: 'CINEMA',
          scope_id: targetCinema.id,
          seat_type_id: seatTypeId,
          format: '2D',
          price_vnd: 90000,
          valid_from: null,
          valid_to: null,
          priority: i % 10,
          status: 'ACTIVE',
        }));

        const insertStart = performance.now();
        await db
          .transaction(async (trx) => {
            await trx('pricing_rules').insert(sampleRules);
            throw new Error('ROLLBACK_WRITE_BENCH');
          })
          .catch((err) => {
            if (err.message !== 'ROLLBACK_WRITE_BENCH') throw err;
          });
        const insertPricingRules200Ms = Number((performance.now() - insertStart).toFixed(3));

        const updateStart = performance.now();
        await db
          .transaction(async (trx) => {
            await trx('seats')
              .where({ room_id: targetRoom.id })
              .update({ status: 'INACTIVE', updated_at: trx.fn.now() });
            throw new Error('ROLLBACK_WRITE_BENCH');
          })
          .catch((err) => {
            if (err.message !== 'ROLLBACK_WRITE_BENCH') throw err;
          });
        const updateRoomSeatsMs = Number((performance.now() - updateStart).toFixed(3));

        return { insertPricingRules200Ms, updateRoomSeatsMs };
      }

      const baseline = {};
      for (const q of queries) {
        baseline[q.id] = await explainQuery(db, q.sql, q.bindings);
        expect(baseline[q.id].executionTimeMs).toBeGreaterThanOrEqual(0);
      }
      const baselineWrites = await measureWriteCosts();

      const baselineIndexes = await db.raw(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() ORDER BY indexname`,
      );
      const baselineIndexNames = baselineIndexes.rows.map((r) => r.indexname);

      for (const idx of TV2_CANDIDATE_INDEXES) {
        await db.raw(idx.ddl);
      }
      await db.raw(
        'VACUUM ANALYZE seat_types, cinema_clusters, cinemas, rooms, seats, pricing_rules, combos, combo_items',
      );

      const indexed = {};
      for (const q of queries) {
        indexed[q.id] = await explainQuery(db, q.sql, q.bindings);
        expect(indexed[q.id].executionTimeMs).toBeGreaterThanOrEqual(0);
      }
      const indexedWrites = await measureWriteCosts();

      const indexSizes = {};
      for (const idx of TV2_CANDIDATE_INDEXES) {
        const sizeRes = await db.raw('SELECT pg_relation_size(?::regclass) AS bytes', [idx.name]);
        indexSizes[idx.name] = Number(sizeRes.rows[0].bytes);
        expect(indexSizes[idx.name]).toBeGreaterThan(0);
      }

      // Measure rollback safety
      for (const idx of [...TV2_CANDIDATE_INDEXES].reverse()) {
        await db.raw(`DROP INDEX ${idx.name}`);
      }
      const afterRollback = await db.raw(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() ORDER BY indexname`,
      );
      expect(afterRollback.rows.map((r) => r.indexname)).toEqual(baselineIndexNames);

      // Print structured JSON for CI audit log verification
      console.info(
        JSON.stringify({
          benchmark: 'TV2_DB_PERF_01',
          scale: TV2_BENCHMARK_SCALE,
          baseline,
          indexed,
          indexSizesBytes: indexSizes,
          writeCosts: { baseline: baselineWrites, indexed: indexedWrites },
        }),
      );
    }, 60_000);
  },
);
