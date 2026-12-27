#!/usr/bin/env node
/**
 * EXT-05 — TV4 SeatMap HTTP Benchmark (Autocannon) & Controlled Write Concurrency
 *
 * Reproducible local benchmark harness for TV4 SeatMap public read endpoint:
 *   1. seatmap_guest_bootstrap_200: GET /api/v1/showtimes/:showtimeId/seats (no cookie -> 200, Cache-Control: private, no-store, Set-Cookie: cbk_guest_sid)
 *   2. seatmap_cookie_full_200:     GET /api/v1/showtimes/:showtimeId/seats (valid guest cookie -> 200, Cache-Control: private, no-cache)
 *   3. seatmap_etag_304:            GET /api/v1/showtimes/:showtimeId/seats (valid guest cookie + If-None-Match -> 304, Cache-Control: private, no-cache)
 *
 * Plus 3 controlled write-concurrency checks on a dedicated isolated showtime (no external payment calls):
 *   - W1_same_seat_contention:   20 concurrent POST /seat-holds by 20 users for the same seat (A01) -> 1x201, 19x409, 0x5xx
 *   - W2_disjoint_parallel_holds: 10 concurrent POST /seat-holds by 10 users for disjoint non-orphan edge pairs -> 10x201, 0x409, 0x422, 0x5xx
 *   - W3_idempotent_retry_burst: 10 concurrent POST /seat-holds by 1 user with identical Idempotency-Key -> 1x201, 9x200 (same holdId), 0x5xx
 *
 * Modes:
 *   --mode=isolated (default):
 *     Creates an isolated PostgreSQL 17 schema on loopback CORE_TEST_DATABASE_URL
 *     (/cinebook_core_test), applies C01..C16 migrations, seeds deterministic data
 *     (1 cluster, 2 cinemas, 4 rooms x 160 seats = 640 seats, 80 showtimes = 12,800 showtime_seats),
 *     mounts production helmet/cors/cookieParser/compression + real TV2 pricingService
 *     + real TV4 seat-reservations module on 127.0.0.1:0, runs warm-up + N independent
 *     Autocannon passes per concurrency level + W1/W2/W3 write checks, writes raw JSON,
 *     and drops the isolated schema.
 *
 *   --mode=compose-ratelimit:
 *     Targets a loopback Docker Compose core-service (--base-url http://127.0.0.1:3001)
 *     without weakening default rate limiting (120 req/min). Discovers an on_sale showtime
 *     (or uses --showtime-id), captures low-rate SeatMap latency with a guest cookie, and
 *     verifies the exact 120 -> 121 429 RATE_LIMITED boundary with zero 5xx responses.
 *
 * Safety invariants:
 *   - Loopback hosts ONLY (refuses non-loopback targets; never benchmarks production).
 *   - Does NOT modify app.js, rate-limit defaults, migrations, or package lockfiles.
 *   - Uses npx --yes autocannon@9.0.0 -j so no shared lockfile change is required.
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import knex from 'knex';
import { createErrorMiddleware, createNotFoundHandler } from '@cinebook/contracts/http-errors';
import { createRequestIdMiddleware, withRouteBase } from '@cinebook/contracts/request-context';
import { createPricingRepository } from '../src/modules/pricing/pricing.repository.js';
import { createPricingService } from '../src/modules/pricing/pricing.service.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  createSeatReservationsModule,
  createTv2PricingProvider,
} from '../src/modules/seat-reservations/index.js';
import { openIsolatedTestDatabase } from '../tests/support/postgres-test-database.js';
import * as mC01 from '../src/db/migrations/202612140001_tv1_create_users_and_roles.js';
import * as mC02 from '../src/db/migrations/202612140002_tv1_create_user_roles_and_token_families.js';
import * as mC03 from '../src/db/migrations/202612140003_tv1_create_refresh_tokens.js';
import * as mC04 from '../src/db/migrations/202612140004_tv2_create_clusters_seat_types_combos.js';
import * as mC05 from '../src/db/migrations/202612140005_tv1_create_user_cluster_assignments.js';
import * as mC06 from '../src/db/migrations/202612140006_tv2_create_cinemas_and_combo_items.js';
import * as mC07 from '../src/db/migrations/202612140007_tv2_create_rooms_and_pricing_rules.js';
import * as mC08 from '../src/db/migrations/202612140008_tv2_create_seats.js';
import * as mC09 from '../src/db/migrations/202612140009_create_movies_and_genres.js';
import * as mC10 from '../src/db/migrations/202612140010_create_movie_genres.js';
import * as mC11 from '../src/db/migrations/202612140011_create_showtimes.js';
import * as mC12 from '../src/db/migrations/202612140012_tv4_create_enums_and_showtime_seats_holds.js';
import * as mC13 from '../src/db/migrations/202612140013_tv4_create_seat_hold_items_and_bookings.js';
import * as mC14 from '../src/db/migrations/202612140014_tv4_create_booking_lines_webhook_idempotency.js';
import * as mC15 from '../src/db/migrations/202612140015_tv4_create_tickets.js';
import * as mC16 from '../src/db/migrations/202612140016_tv4_create_booking_events_and_reverse_fks.js';

export const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
export const AUTOCANNON_VERSION = '9.0.0';
export const AUTOCANNON_PACKAGE = `autocannon@${AUTOCANNON_VERSION}`;
export const TARGET_SEATMAP_LATENCY_MS = 100;

const BENCH_HOLD_SECRET = 'tv4-ext05-bench-hold-secret-32chars-min';
const BENCH_IP_PEPPER = 'tv4-ext05-bench-ip-pepper-32chars-min';

const DATASET_SCALE = {
  clusters: 1,
  cinemas: 2,
  roomsPerCinema: 2,
  rowsPerRoom: 10,
  colsPerRoom: 16,
  showtimesPerRoom: 20,
  customerUsers: 25,
};

const CANDIDATE_INDEXES = [
  'CREATE INDEX idx_bookings_user_created_id ON bookings (user_id, created_at DESC, id DESC) WHERE user_id IS NOT NULL',
  'CREATE INDEX idx_bookings_showtime_status_created ON bookings (showtime_id, status, created_at DESC, id DESC)',
  "CREATE INDEX idx_bookings_pending_expires_at ON bookings (expires_at ASC) WHERE status = 'PENDING_PAYMENT'",
  'CREATE INDEX idx_bookings_refund_next_retry ON bookings (refund_next_retry_at ASC) WHERE refund_next_retry_at IS NOT NULL',
  'CREATE INDEX idx_bookings_notification_next_retry ON bookings (notification_next_retry_at ASC) WHERE notification_next_retry_at IS NOT NULL',
  "CREATE INDEX idx_seat_holds_active_expires_at ON seat_holds (expires_at ASC) WHERE status = 'ACTIVE'",
  'CREATE INDEX idx_tickets_booking_id_status ON tickets (booking_id, status)',
  'CREATE INDEX idx_booking_events_booking_type_created ON booking_events (booking_id, event_type, created_at ASC)',
];

const ROW_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

export function parseArgs(argv) {
  const opts = {
    mode: 'isolated',
    connections: [1, 10, 30],
    duration: 15,
    runs: 3,
    warmup: 5,
    poolMax: 10,
    withCandidateIndexes: false,
    baseUrl: 'http://127.0.0.1:3001',
    showtimeId: null,
    out: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inlineValue = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;
    const nextValue = () => (inlineValue !== undefined ? inlineValue : argv[++i]);

    if (flag === '--mode') opts.mode = nextValue();
    else if (flag === '--connections') {
      opts.connections = nextValue()
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((v) => Number.isInteger(v) && v >= 1);
    } else if (flag === '--duration') opts.duration = Number(nextValue());
    else if (flag === '--runs') opts.runs = Number(nextValue());
    else if (flag === '--warmup') opts.warmup = Number(nextValue());
    else if (flag === '--pool-max') opts.poolMax = Number(nextValue());
    else if (flag === '--with-candidate-indexes') opts.withCandidateIndexes = true;
    else if (flag === '--base-url') opts.baseUrl = nextValue();
    else if (flag === '--showtime-id') opts.showtimeId = nextValue();
    else if (flag === '--out') opts.out = nextValue();
    else if (flag === '--help' || flag === '-h') {
      console.log(
        [
          'Usage: node services/core-service/scripts/tv4-http-benchmark.mjs [options]',
          '  --mode=isolated|compose-ratelimit   Benchmark mode (default: isolated)',
          '  --connections=1,10,30               Comma-separated concurrency levels',
          '  --duration=15                       Seconds per run (default: 15)',
          '  --runs=3                            Measured runs per concurrency (default: 3)',
          '  --warmup=5                          Warm-up seconds per endpoint (default: 5)',
          '  --pool-max=10                       Knex PG pool max size (default: 10)',
          '  --with-candidate-indexes            Apply 8 DB-PERF-01 candidate indexes in isolated schema',
          '  --base-url=http://127.0.0.1:3001    Loopback target for compose-ratelimit mode',
          '  --showtime-id=<uuid>                Optional on_sale showtimeId for compose-ratelimit mode',
          '  --out=<path.json>                   Output path for raw JSON results',
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  return opts;
}

export function assertLoopbackUrl(urlString) {
  const parsed = new URL(urlString);
  if (!['http:', 'https:'].includes(parsed.protocol) || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing non-loopback benchmark target: ${urlString}`);
  }
  return parsed;
}

function deterministicUuid(groupHex, index) {
  return `${groupHex}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

export function buildSeatMapDataset(anchorDate = new Date()) {
  const anchorUtcMs = Date.UTC(
    anchorDate.getUTCFullYear(),
    anchorDate.getUTCMonth(),
    anchorDate.getUTCDate() + 1,
    1,
    0,
    0,
  );
  const nowMs = anchorDate.getTime();

  const creatorUserId = deterministicUuid('b4000001', 1);
  const users = [
    {
      id: creatorUserId,
      email: 'tv4-http-bench-admin@cinebook.test',
      password_hash: '$2b$10$tv4HttpBenchmarkPlaceholderHashValue00000000000000000',
      full_name: 'TV4 HTTP Benchmark Admin',
      status: 'ACTIVE',
    },
  ];
  const customerUserIds = [];
  for (let u = 1; u <= DATASET_SCALE.customerUsers; u += 1) {
    const id = deterministicUuid('b4000001', u + 10);
    customerUserIds.push(id);
    users.push({
      id,
      email: `tv4-http-bench-customer-${String(u).padStart(2, '0')}@cinebook.test`,
      password_hash: '$2b$10$tv4HttpBenchmarkPlaceholderHashValue00000000000000000',
      full_name: `TV4 Benchmark Customer ${u}`,
      status: 'ACTIVE',
    });
  }

  const clusterId = deterministicUuid('b4000002', 1);
  const clusters = [
    {
      id: clusterId,
      code: 'tv4-bench-cluster-1',
      name: 'TV4 Bench Cluster 1',
      address: 'HCMC Test Cluster',
      status: 'ACTIVE',
    },
  ];

  const cinemas = [];
  const rooms = [];
  const seats = [];
  const roomSeatIdsByRoomId = new Map();
  const roomSeatsByRoomId = new Map();

  const seatTypes = [
    { id: deterministicUuid('b4000005', 1), code: 'NORMAL', name: 'Ghế thường' },
    { id: deterministicUuid('b4000005', 2), code: 'VIP', name: 'Ghế VIP' },
    { id: deterministicUuid('b4000005', 3), code: 'COUPLE', name: 'Ghế đôi' },
  ];
  const seatTypeIdByCode = Object.fromEntries(seatTypes.map((st) => [st.code, st.id]));

  const pricingRules = [
    {
      id: deterministicUuid('b4000006', 1),
      name: 'Bench GLOBAL NORMAL',
      scope_type: 'GLOBAL',
      scope_id: null,
      seat_type_id: seatTypeIdByCode.NORMAL,
      format: null,
      price_vnd: 90000,
      valid_from: null,
      valid_to: null,
      priority: 10,
      status: 'ACTIVE',
    },
    {
      id: deterministicUuid('b4000006', 2),
      name: 'Bench GLOBAL VIP',
      scope_type: 'GLOBAL',
      scope_id: null,
      seat_type_id: seatTypeIdByCode.VIP,
      format: null,
      price_vnd: 120000,
      valid_from: null,
      valid_to: null,
      priority: 10,
      status: 'ACTIVE',
    },
    {
      id: deterministicUuid('b4000006', 3),
      name: 'Bench GLOBAL COUPLE',
      scope_type: 'GLOBAL',
      scope_id: null,
      seat_type_id: seatTypeIdByCode.COUPLE,
      format: null,
      price_vnd: 220000,
      valid_from: null,
      valid_to: null,
      priority: 10,
      status: 'ACTIVE',
    },
  ];

  let roomSeq = 1;
  let seatSeq = 1;
  let coupleGroupSeq = 1;
  for (let c = 1; c <= DATASET_SCALE.cinemas; c += 1) {
    const cinemaId = deterministicUuid('b4000003', c);
    cinemas.push({
      id: cinemaId,
      cluster_id: clusterId,
      name: `TV4 Bench Cinema ${c}`,
      address: `District ${c}, HCMC`,
      status: 'ACTIVE',
    });

    for (let r = 0; r < DATASET_SCALE.roomsPerCinema; r += 1) {
      const roomId = deterministicUuid('b4000004', roomSeq);
      const isImax = r % 2 === 1;
      rooms.push({
        id: roomId,
        cinema_id: cinemaId,
        name: `Bench Room ${String(roomSeq).padStart(2, '0')}`,
        screen_type: isImax ? 'IMAX' : '2D',
        supported_formats: isImax ? ['2D', 'IMAX'] : ['2D'],
        total_rows: DATASET_SCALE.rowsPerRoom,
        total_cols: DATASET_SCALE.colsPerRoom,
        layout_version: 1,
        status: 'ACTIVE',
      });

      const roomSeats = [];
      let displayOrder = 0;
      for (let y = 0; y < DATASET_SCALE.rowsPerRoom; y += 1) {
        const rowLabel = ROW_LABELS[y];
        for (let x = 0; x < DATASET_SCALE.colsPerRoom; x += 1) {
          let seatTypeCode = 'NORMAL';
          let seatGroupId = null;
          let status = 'ACTIVE';

          if (y >= 5 && y <= 7) {
            seatTypeCode = 'VIP';
          } else if (y === 8) {
            seatTypeCode = 'COUPLE';
            const pairIdx = Math.floor(x / 2);
            seatGroupId = deterministicUuid('b4000008', coupleGroupSeq + pairIdx);
          } else if (y === 9 && (x === 0 || x === DATASET_SCALE.colsPerRoom - 1)) {
            status = 'INACTIVE';
          }

          const seatNumber = x + 1;
          const seatCode = `${rowLabel}${String(seatNumber).padStart(2, '0')}`;
          const seatRow = {
            id: deterministicUuid('b4000007', seatSeq),
            room_id: roomId,
            seat_type_id: seatTypeIdByCode[seatTypeCode],
            row_label: rowLabel,
            seat_number: seatNumber,
            seat_code: seatCode,
            display_order: displayOrder,
            position_x: x,
            position_y: y,
            seat_group_id: seatGroupId,
            status,
          };
          seats.push(seatRow);
          roomSeats.push({ ...seatRow, seat_type_code: seatTypeCode });
          seatSeq += 1;
          displayOrder += 1;
        }
        if (y === 8) {
          coupleGroupSeq += DATASET_SCALE.colsPerRoom / 2;
        }
      }

      roomSeatsByRoomId.set(roomId, roomSeats);
      roomSeatIdsByRoomId.set(
        roomId,
        roomSeats.map((s) => s.id),
      );
      roomSeq += 1;
    }
  }

  const movies = [
    {
      id: deterministicUuid('b4000009', 1),
      title: 'TV4 SeatMap Benchmark Film One',
      slug: 'tv4-seatmap-benchmark-film-1',
      synopsis: 'Synthetic movie for EXT-05 SeatMap HTTP benchmark.',
      duration_minutes: 120,
      director: 'Bench Director',
      cast_names: ['Actor A', 'Actor B'],
      poster_url: null,
      trailer_url: null,
      age_rating: 'T13',
      release_date: '2026-12-01',
      status: 'now_showing',
    },
    {
      id: deterministicUuid('b4000009', 2),
      title: 'TV4 SeatMap Benchmark Film Two',
      slug: 'tv4-seatmap-benchmark-film-2',
      synopsis: 'Second synthetic movie for EXT-05 SeatMap HTTP benchmark.',
      duration_minutes: 115,
      director: 'Bench Director',
      cast_names: ['Actor C'],
      poster_url: null,
      trailer_url: null,
      age_rating: 'P',
      release_date: '2026-12-10',
      status: 'now_showing',
    },
  ];

  const showtimes = [];
  const showtimeSeats = [];
  let showtimeSeq = 1;
  let showtimeSeatSeq = 1;
  const targetReadShowtimeId = deterministicUuid('b4000010', 1);
  const writeShowtimeId = deterministicUuid('b4000010', 2);

  for (let rIdx = 0; rIdx < rooms.length; rIdx += 1) {
    const room = rooms[rIdx];
    const roomSeats = roomSeatsByRoomId.get(room.id);
    const activeCount = roomSeats.filter((s) => s.status === 'ACTIVE').length;

    for (let sIdx = 0; sIdx < DATASET_SCALE.showtimesPerRoom; sIdx += 1) {
      const startMs = anchorUtcMs + sIdx * 86_400_000 + rIdx * 30 * 60_000;
      const endMs = startMs + 120 * 60_000;
      const occupiedMs = endMs + 15 * 60_000;
      const showtimeId = deterministicUuid('b4000010', showtimeSeq);
      const format = room.supported_formats[sIdx % room.supported_formats.length];

      showtimes.push({
        id: showtimeId,
        movie_id: movies[showtimeSeq % movies.length].id,
        cinema_id: room.cinema_id,
        room_id: room.id,
        format,
        start_at: new Date(startMs).toISOString(),
        end_at: new Date(endMs).toISOString(),
        buffer_minutes: 15,
        occupied_until_at: new Date(occupiedMs).toISOString(),
        sellable_seat_count: activeCount,
        status: 'on_sale',
        created_by: creatorUserId,
      });

      for (const seat of roomSeats) {
        showtimeSeats.push({
          id: deterministicUuid('b4000011', showtimeSeatSeq),
          showtime_id: showtimeId,
          seat_id: seat.id,
          status: seat.status === 'INACTIVE' ? 'BLOCKED' : 'AVAILABLE',
          current_hold_id: null,
          hold_expires_at: null,
          current_booking_id: null,
        });
        showtimeSeatSeq += 1;
      }

      showtimeSeq += 1;
    }
  }

  // Configure realistic mixed state on targetReadShowtimeId (room 0, 160 seats):
  //   - 2 BLOCKED (row J x=0, x=15, already marked above)
  //   - 20 BOOKED (row A x=0..15 + row B x=0..3) backed by CONVERTED hold + CONFIRMED booking
  //   - 18 HELD (row C x=0..15 + row D x=0..1) backed by ACTIVE hold (exact 7-minute TTL)
  //   - 120 AVAILABLE
  const targetRoom = rooms[0];
  const targetRoomSeats = roomSeatsByRoomId.get(targetRoom.id);
  const bookedSeats = targetRoomSeats.filter(
    (s) => s.position_y === 0 || (s.position_y === 1 && s.position_x <= 3),
  );
  const heldSeats = targetRoomSeats.filter(
    (s) => s.position_y === 2 || (s.position_y === 3 && s.position_x <= 1),
  );

  const readHoldCreatedAt = new Date(nowMs);
  const readHoldExpiresAt = new Date(nowMs + 7 * 60_000);
  const convertedHoldId = deterministicUuid('b4000012', 1);
  const activeHoldId = deterministicUuid('b4000012', 2);
  const targetShowtime = showtimes[0];

  const seatHolds = [
    {
      id: convertedHoldId,
      showtime_id: targetReadShowtimeId,
      actor_type: 'CUSTOMER',
      user_id: customerUserIds[0],
      client_ip_hash: null,
      hold_key_version: 1,
      status: 'CONVERTED',
      expires_at: readHoldExpiresAt.toISOString(),
      created_at: readHoldCreatedAt.toISOString(),
      updated_at: readHoldCreatedAt.toISOString(),
    },
    {
      id: activeHoldId,
      showtime_id: targetReadShowtimeId,
      actor_type: 'CUSTOMER',
      user_id: customerUserIds[1],
      client_ip_hash: null,
      hold_key_version: 1,
      status: 'ACTIVE',
      expires_at: readHoldExpiresAt.toISOString(),
      created_at: readHoldCreatedAt.toISOString(),
      updated_at: readHoldCreatedAt.toISOString(),
    },
  ];

  const seatHoldItems = [
    ...bookedSeats.map((s, idx) => ({
      id: deterministicUuid('b4000013', idx + 1),
      hold_id: convertedHoldId,
      showtime_id: targetReadShowtimeId,
      seat_id: s.id,
    })),
    ...heldSeats.map((s, idx) => ({
      id: deterministicUuid('b4000013', idx + 100),
      hold_id: activeHoldId,
      showtime_id: targetReadShowtimeId,
      seat_id: s.id,
    })),
  ];

  const confirmedBookingId = deterministicUuid('b4000014', 1);
  const bookedTotalVnd = bookedSeats.length * 90000;
  const bookings = [
    {
      id: confirmedBookingId,
      booking_code: 'CBKBENCH0001',
      hold_id: convertedHoldId,
      user_id: customerUserIds[0],
      guest_name: null,
      guest_email: null,
      guest_phone: null,
      showtime_id: targetReadShowtimeId,
      showtime_start_at: targetShowtime.start_at,
      showtime_end_at: targetShowtime.end_at,
      status: 'CONFIRMED',
      refund_status: 'NONE',
      notification_status: 'SENT',
      subtotal_vnd: bookedTotalVnd,
      total_vnd: bookedTotalVnd,
      expires_at: readHoldExpiresAt.toISOString(),
      confirmed_at: readHoldCreatedAt.toISOString(),
    },
  ];

  const bookedIdSet = new Set(bookedSeats.map((s) => s.id));
  const heldIdSet = new Set(heldSeats.map((s) => s.id));

  // Write concurrency targets on writeShowtimeId (room 0 layout, all 158 ACTIVE seats AVAILABLE).
  // All targets are edge-aligned to guarantee zero orphan-seat 422 rejections in any lock order.
  const seatIdByCode = new Map(targetRoomSeats.map((s) => [s.seat_code, s.id]));
  const writeTargets = {
    sameSeatId: seatIdByCode.get('A01'),
    disjointSeatPairs: [
      [seatIdByCode.get('B01'), seatIdByCode.get('B02')],
      [seatIdByCode.get('B15'), seatIdByCode.get('B16')],
      [seatIdByCode.get('C01'), seatIdByCode.get('C02')],
      [seatIdByCode.get('C15'), seatIdByCode.get('C16')],
      [seatIdByCode.get('D01'), seatIdByCode.get('D02')],
      [seatIdByCode.get('D15'), seatIdByCode.get('D16')],
      [seatIdByCode.get('E01'), seatIdByCode.get('E02')],
      [seatIdByCode.get('E15'), seatIdByCode.get('E16')],
      [seatIdByCode.get('F01'), seatIdByCode.get('F02')],
      [seatIdByCode.get('F15'), seatIdByCode.get('F16')],
    ],
    idempotentSeatId: seatIdByCode.get('G01'),
  };

  return {
    users,
    customerUserIds,
    clusters,
    cinemas,
    rooms,
    seatTypes,
    pricingRules,
    seats,
    movies,
    showtimes,
    showtimeSeats,
    seatHolds,
    seatHoldItems,
    bookings,
    readStatePatch: {
      showtimeId: targetReadShowtimeId,
      bookedSeatIds: [...bookedIdSet],
      heldSeatIds: [...heldIdSet],
      confirmedBookingId,
      activeHoldId,
      holdExpiresAt: readHoldExpiresAt.toISOString(),
    },
    targetReadShowtimeId,
    writeShowtimeId,
    writeTargets,
    readStateCounts: {
      total: targetRoomSeats.length,
      booked: bookedSeats.length,
      held: heldSeats.length,
      blocked: targetRoomSeats.filter((s) => s.status === 'INACTIVE').length,
      available:
        targetRoomSeats.length -
        bookedSeats.length -
        heldSeats.length -
        targetRoomSeats.filter((s) => s.status === 'INACTIVE').length,
    },
  };
}

async function batchInsert(db, table, rows, chunkSize = 500) {
  for (let i = 0; i < rows.length; i += chunkSize) {
    await db(table).insert(rows.slice(i, i + chunkSize));
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function runAutocannon({ url, connections, duration, amount, headers = [] }) {
  return new Promise((resolveRun, rejectRun) => {
    const args = ['--yes', AUTOCANNON_PACKAGE, '-c', String(connections), '-j'];
    if (amount) args.push('-a', String(amount));
    else args.push('-d', String(duration));
    for (const [name, value] of headers) {
      args.push('-H', `${name}: ${value}`);
    }
    args.push(url);

    // Invoke npm's npx-cli.js directly via node on Windows so headers/query strings are never altered by cmd.exe.
    const winNpxCli = resolve(dirname(process.execPath), 'node_modules/npm/bin/npx-cli.js');
    const useWinNodeDirect = process.platform === 'win32' && existsSync(winNpxCli);
    const child = useWinNodeDirect
      ? spawn(process.execPath, [winNpxCli, ...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
      : spawn('npx', args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', rejectRun);
    child.on('close', (code) => {
      if (code !== 0) {
        rejectRun(new Error(`autocannon exited with code ${code}: ${stderr.slice(0, 500)}`));
        return;
      }
      const trimmed = stdout.trim();
      const jsonStart = trimmed.indexOf('{');
      if (jsonStart < 0) {
        rejectRun(new Error(`autocannon did not emit JSON: ${trimmed.slice(0, 300)}`));
        return;
      }
      try {
        resolveRun(JSON.parse(trimmed.slice(jsonStart)));
      } catch (err) {
        rejectRun(new Error(`Failed to parse autocannon JSON: ${err.message}`));
      }
    });
  });
}

export function extractMetrics(raw, { expectedStatusCode = 200 } = {}) {
  const statusCodeStats = raw.statusCodeStats ?? {};
  const statusKey = String(expectedStatusCode);
  const statsCount = statusCodeStats[statusKey]?.count;
  const fallbackExpected =
    expectedStatusCode >= 200 && expectedStatusCode < 300
      ? Number(raw['2xx'] ?? 0)
      : expectedStatusCode >= 300 && expectedStatusCode < 400
        ? Number(raw['3xx'] ?? 0)
        : 0;
  const expectedStatusCount = statsCount !== undefined ? Number(statsCount) : fallbackExpected;
  const totalRequests = Number(
    raw.requests?.total ?? Number(raw['2xx'] ?? 0) + Number(raw.non2xx ?? 0),
  );
  const unexpectedStatusCount = Math.max(0, totalRequests - expectedStatusCount);
  const errors = Number(raw.errors ?? 0);
  const timeouts = Number(raw.timeouts ?? 0);
  const failedTotal = unexpectedStatusCount + errors + timeouts;
  const denominator = totalRequests + errors + timeouts;
  const errorRatePct = denominator > 0 ? Number(((failedTotal / denominator) * 100).toFixed(3)) : 0;

  return {
    requestsTotal: totalRequests,
    reqPerSec: Number((raw.requests?.average ?? 0).toFixed(1)),
    latencyAvgMs: Number((raw.latency?.average ?? 0).toFixed(2)),
    p50Ms: Number((raw.latency?.p50 ?? 0).toFixed(2)),
    p90Ms: Number((raw.latency?.p90 ?? 0).toFixed(2)),
    // Exact Autocannon HDR histogram percentile keys (autocannon JSON does not emit p95).
    p97_5Ms: Number((raw.latency?.p97_5 ?? 0).toFixed(2)),
    p99Ms: Number((raw.latency?.p99 ?? 0).toFixed(2)),
    maxMs: Number((raw.latency?.max ?? 0).toFixed(2)),
    expectedStatusCode,
    expectedStatusCount,
    unexpectedStatusCount,
    statusCodeStats,
    errors,
    timeouts,
    errorRatePct,
  };
}

export function summarizeRuns(runs, { targetLatencyMs = TARGET_SEATMAP_LATENCY_MS } = {}) {
  const medianP97_5Ms = median(runs.map((r) => r.p97_5Ms));
  const medianP99Ms = median(runs.map((r) => r.p99Ms));
  const maxErrorRatePct = runs.length > 0 ? Math.max(...runs.map((r) => r.errorRatePct)) : 0;
  const totalExpectedStatus = runs.reduce((acc, r) => acc + r.expectedStatusCount, 0);
  const totalUnexpectedStatus = runs.reduce((acc, r) => acc + r.unexpectedStatusCount, 0);
  const totalErrors = runs.reduce((acc, r) => acc + r.errors + r.timeouts, 0);
  const allRunsSuccessful =
    runs.length > 0 &&
    runs.every(
      (r) =>
        r.expectedStatusCount > 0 &&
        r.unexpectedStatusCount === 0 &&
        r.errors === 0 &&
        r.timeouts === 0,
    ) &&
    totalExpectedStatus > 0 &&
    totalUnexpectedStatus === 0 &&
    totalErrors === 0 &&
    maxErrorRatePct === 0;

  return {
    runsCount: runs.length,
    medianReqPerSec: median(runs.map((r) => r.reqPerSec)),
    medianAvgMs: median(runs.map((r) => r.latencyAvgMs)),
    medianP50Ms: median(runs.map((r) => r.p50Ms)),
    medianP90Ms: median(runs.map((r) => r.p90Ms)),
    medianP97_5Ms,
    medianP99Ms,
    maxErrorRatePct,
    totalExpectedStatus,
    totalUnexpectedStatus,
    totalErrors,
    allRunsSuccessful,
    passesAcceptanceAtP97_5: allRunsSuccessful && medianP97_5Ms < targetLatencyMs,
    passesAcceptanceAtP99: allRunsSuccessful && medianP99Ms < targetLatencyMs,
    runs,
  };
}

function resolveGitContext() {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const porcelain = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
    return {
      sourceCommitSha: sha,
      sourceTreeDirty: porcelain.length > 0,
    };
  } catch {
    return {
      sourceCommitSha: 'unknown',
      sourceTreeDirty: null,
    };
  }
}

function extractGuestCookieHeader(setCookieValues) {
  for (const raw of setCookieValues) {
    const firstPart = raw.split(';')[0];
    if (firstPart.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`)) {
      return firstPart;
    }
  }
  return null;
}

async function postHoldRequest({ baseUrl, showtimeId, userId, idempotencyKey, seatIds }) {
  const started = performance.now();
  const res = await fetch(`${baseUrl}/api/v1/showtimes/${showtimeId}/seat-holds`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Bench-User-Id': userId,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ seatIds }),
  });
  const body = await res.json().catch(() => null);
  const latencyMs = Number((performance.now() - started).toFixed(2));
  return { status: res.status, body, latencyMs };
}

function countByStatus(items) {
  const counts = {};
  for (const item of items) {
    const key = String(item.status);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

async function runWriteConcurrencyChecks({ baseUrl, db, dataset }) {
  const showtimeId = dataset.writeShowtimeId;
  const { sameSeatId, disjointSeatPairs, idempotentSeatId } = dataset.writeTargets;

  // W1: 20 distinct customers race for the same edge seat (A01)
  const w1Started = performance.now();
  const w1Responses = await Promise.all(
    dataset.customerUserIds.slice(0, 20).map((userId) =>
      postHoldRequest({
        baseUrl,
        showtimeId,
        userId,
        idempotencyKey: randomUUID(),
        seatIds: [sameSeatId],
      }),
    ),
  );
  const w1WallMs = Number((performance.now() - w1Started).toFixed(2));
  const w1Counts = countByStatus(w1Responses);
  const [{ count: w1DbActive }] = await db('seat_hold_items as shi')
    .join('seat_holds as sh', 'sh.id', 'shi.hold_id')
    .where({ 'shi.showtime_id': showtimeId, 'shi.seat_id': sameSeatId, 'sh.status': 'ACTIVE' })
    .count({ count: '*' });
  const w1Latencies = w1Responses.map((r) => r.latencyMs);
  const w1 = {
    scenario: 'W1_same_seat_contention',
    description: '20 concurrent distinct customers holding the same seat (A01)',
    requestsSent: w1Responses.length,
    statusCounts: w1Counts,
    dbActiveHoldsForSeat: Number(w1DbActive),
    wallMs: w1WallMs,
    p50Ms: percentile(w1Latencies, 50),
    p95Ms: percentile(w1Latencies, 95),
    maxMs: percentile(w1Latencies, 100),
    passed:
      w1Counts['201'] === 1 &&
      w1Counts['409'] === 19 &&
      Number(w1DbActive) === 1 &&
      Object.keys(w1Counts).every((s) => Number(s) < 500),
  };

  // W2: 10 distinct customers concurrently hold 10 disjoint non-orphan edge pairs (rows B-F)
  const w2Started = performance.now();
  const w2Responses = await Promise.all(
    disjointSeatPairs.map((pair, idx) =>
      postHoldRequest({
        baseUrl,
        showtimeId,
        userId: dataset.customerUserIds[idx],
        idempotencyKey: randomUUID(),
        seatIds: pair,
      }),
    ),
  );
  const w2WallMs = Number((performance.now() - w2Started).toFixed(2));
  const w2Counts = countByStatus(w2Responses);
  const w2SeatIds = disjointSeatPairs.flat();
  const [{ count: w2DbActive }] = await db('seat_hold_items as shi')
    .join('seat_holds as sh', 'sh.id', 'shi.hold_id')
    .where({ 'shi.showtime_id': showtimeId, 'sh.status': 'ACTIVE' })
    .whereIn('shi.seat_id', w2SeatIds)
    .countDistinct({ count: 'sh.id' });
  const w2Latencies = w2Responses.map((r) => r.latencyMs);
  const w2 = {
    scenario: 'W2_disjoint_parallel_holds',
    description:
      '10 concurrent distinct customers holding 10 disjoint non-orphan edge pairs (rows B-F)',
    requestsSent: w2Responses.length,
    statusCounts: w2Counts,
    dbActiveHoldsCreated: Number(w2DbActive),
    wallMs: w2WallMs,
    p50Ms: percentile(w2Latencies, 50),
    p95Ms: percentile(w2Latencies, 95),
    maxMs: percentile(w2Latencies, 100),
    passed: w2Counts['201'] === 10 && Number(w2DbActive) === 10,
  };

  // W3: 1 customer sends 10 concurrent retries with the exact same Idempotency-Key for G01
  const sharedKey = randomUUID();
  const w3Started = performance.now();
  const w3Responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      postHoldRequest({
        baseUrl,
        showtimeId,
        userId: dataset.customerUserIds[20],
        idempotencyKey: sharedKey,
        seatIds: [idempotentSeatId],
      }),
    ),
  );
  const w3WallMs = Number((performance.now() - w3Started).toFixed(2));
  const w3Counts = countByStatus(w3Responses);
  const uniqueHoldIds = [...new Set(w3Responses.map((r) => r.body?.data?.holdId).filter(Boolean))];
  const w3Latencies = w3Responses.map((r) => r.latencyMs);
  const w3 = {
    scenario: 'W3_idempotent_retry_burst',
    description: '10 concurrent requests from 1 customer with identical Idempotency-Key (G01)',
    requestsSent: w3Responses.length,
    statusCounts: w3Counts,
    uniqueHoldIdsCount: uniqueHoldIds.length,
    wallMs: w3WallMs,
    p50Ms: percentile(w3Latencies, 50),
    p95Ms: percentile(w3Latencies, 95),
    maxMs: percentile(w3Latencies, 100),
    passed: w3Counts['201'] === 1 && w3Counts['200'] === 9 && uniqueHoldIds.length === 1,
  };

  return {
    W1_same_seat_contention: w1,
    W2_disjoint_parallel_holds: w2,
    W3_idempotent_retry_burst: w3,
  };
}

async function runIsolatedBenchmark(opts) {
  const ctx = await openIsolatedTestDatabase({
    envName: 'CORE_TEST_DATABASE_URL',
    expectedDatabase: 'cinebook_core_test',
    schemaPrefix: 'tv4_http_bench_',
    requiredExtension: 'btree_gist',
  });

  let schemaHandle = null;
  let benchPool = null;
  let server = null;

  try {
    schemaHandle = await ctx.createSchema();
    const { db, name: schemaName } = schemaHandle;

    console.log(`[EXT-05-TV4] Applying migrations C01..C16 on isolated schema ${schemaName}...`);
    const migrations = [
      mC01,
      mC02,
      mC03,
      mC04,
      mC05,
      mC06,
      mC07,
      mC08,
      mC09,
      mC10,
      mC11,
      mC12,
      mC13,
      mC14,
      mC15,
      mC16,
    ];
    for (const migration of migrations) {
      await migration.up(db);
    }

    const dataset = buildSeatMapDataset(new Date());
    console.log(
      `[EXT-05-TV4] Seeding synthetic dataset (${dataset.rooms.length} rooms, ${dataset.seats.length} seats, ${dataset.showtimes.length} showtimes, ${dataset.showtimeSeats.length} showtime_seats)...`,
    );
    await batchInsert(db, 'users', dataset.users);
    await batchInsert(db, 'cinema_clusters', dataset.clusters);
    await batchInsert(db, 'cinemas', dataset.cinemas);
    await batchInsert(db, 'rooms', dataset.rooms);
    await batchInsert(db, 'seat_types', dataset.seatTypes);
    await batchInsert(db, 'pricing_rules', dataset.pricingRules);
    await batchInsert(db, 'seats', dataset.seats);
    await batchInsert(db, 'movies', dataset.movies);
    await batchInsert(db, 'showtimes', dataset.showtimes);
    await batchInsert(db, 'showtime_seats', dataset.showtimeSeats);
    await batchInsert(db, 'seat_holds', dataset.seatHolds);
    await batchInsert(db, 'seat_hold_items', dataset.seatHoldItems);
    await batchInsert(db, 'bookings', dataset.bookings);
    // Apply reverse-FK references after seat_holds and bookings exist (C16).
    await db('showtime_seats')
      .where({ showtime_id: dataset.readStatePatch.showtimeId })
      .whereIn('seat_id', dataset.readStatePatch.bookedSeatIds)
      .update({
        status: 'BOOKED',
        current_booking_id: dataset.readStatePatch.confirmedBookingId,
      });
    await db('showtime_seats')
      .where({ showtime_id: dataset.readStatePatch.showtimeId })
      .whereIn('seat_id', dataset.readStatePatch.heldSeatIds)
      .update({
        status: 'HELD',
        current_hold_id: dataset.readStatePatch.activeHoldId,
        hold_expires_at: dataset.readStatePatch.holdExpiresAt,
      });

    if (opts.withCandidateIndexes) {
      console.log('[EXT-05-TV4] Creating 8 TV4 DB-PERF-01 candidate indexes...');
      for (const ddl of CANDIDATE_INDEXES) {
        await db.raw(ddl);
      }
    }

    await db.raw(
      'VACUUM ANALYZE users, cinema_clusters, cinemas, rooms, seat_types, pricing_rules, seats, movies, showtimes, showtime_seats, seat_holds, seat_hold_items, bookings',
    );

    const {
      rows: [pgInfo],
    } = await db.raw('SELECT version() AS version');

    benchPool = knex({
      client: 'pg',
      connection: {
        connectionString: process.env.CORE_TEST_DATABASE_URL,
        connectionTimeoutMillis: 5000,
      },
      searchPath: [schemaName, 'public'],
      pool: { min: 2, max: opts.poolMax },
    });

    const pricingRepository = createPricingRepository(benchPool);
    const pricingService = createPricingService({ repository: pricingRepository });
    const pricingProvider = createTv2PricingProvider({ pricingService });
    const seatReservationsModule = createSeatReservationsModule({
      database: benchPool,
      pricingProvider,
      optionalAuthenticate: (req, _res, next) => {
        const benchUserId = req.get('X-Bench-User-Id');
        if (benchUserId) {
          req.user = { id: benchUserId, roles: ['CUSTOMER'] };
        }
        next();
      },
      holdSecret: BENCH_HOLD_SECRET,
      ipHashPepper: BENCH_IP_PEPPER,
      cookieSecure: false,
    });

    const app = express();
    app.disable('x-powered-by');
    app.use(createRequestIdMiddleware());
    app.use(helmet());
    app.use(cors({ origin: 'http://localhost:5173', credentials: true }));
    app.use(cookieParser());
    app.use(compression());
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/v1', ...withRouteBase('/api/v1', seatReservationsModule.router));
    app.use(createNotFoundHandler());
    app.use(createErrorMiddleware({ logger: { error() {}, warn() {}, info() {} } }));

    server = await new Promise((resolveServer) => {
      const s = app.listen(0, '127.0.0.1', () => resolveServer(s));
    });
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const seatMapPath = `/api/v1/showtimes/${dataset.targetReadShowtimeId}/seats`;
    const seatMapUrl = `${baseUrl}${seatMapPath}`;
    console.log(
      `[EXT-05-TV4] Isolated TV4 HTTP harness listening on ${baseUrl} (PG pool max=${opts.poolMax})`,
    );

    // Preflight 1: guest bootstrap 200 (no cookie)
    const bootstrapRes = await fetch(seatMapUrl);
    const bootstrapCacheControl = bootstrapRes.headers.get('cache-control') ?? '';
    const bootstrapEtag = bootstrapRes.headers.get('etag');
    const setCookies =
      typeof bootstrapRes.headers.getSetCookie === 'function'
        ? bootstrapRes.headers.getSetCookie()
        : [bootstrapRes.headers.get('set-cookie')].filter(Boolean);
    const guestCookieHeader = extractGuestCookieHeader(setCookies);
    const bootstrapBody = await bootstrapRes.json();

    const bootstrapSeats = bootstrapBody?.data?.seatMap?.seats;
    if (
      bootstrapRes.status !== 200 ||
      !bootstrapCacheControl.includes('no-store') ||
      !guestCookieHeader ||
      !bootstrapEtag ||
      bootstrapSeats?.length !== 160
    ) {
      throw new Error(
        `Bootstrap preflight failed: status=${bootstrapRes.status}, cacheControl="${bootstrapCacheControl}", cookie=${Boolean(guestCookieHeader)}, etag=${Boolean(bootstrapEtag)}, seats=${bootstrapSeats?.length}`,
      );
    }

    // Preflight 2: authenticated guest cookie full 200
    const cookieRes = await fetch(seatMapUrl, { headers: { Cookie: guestCookieHeader } });
    const cookieCacheControl = cookieRes.headers.get('cache-control') ?? '';
    const cookieEtag = cookieRes.headers.get('etag');
    if (
      cookieRes.status !== 200 ||
      !cookieCacheControl.includes('no-cache') ||
      cookieEtag !== bootstrapEtag
    ) {
      throw new Error(
        `Cookie preflight failed: status=${cookieRes.status}, cacheControl="${cookieCacheControl}", etagMatch=${cookieEtag === bootstrapEtag}`,
      );
    }

    // Preflight 3: conditional ETag 304
    const etagRes = await fetch(seatMapUrl, {
      headers: { Cookie: guestCookieHeader, 'If-None-Match': cookieEtag },
    });
    const etagText = await etagRes.text();
    if (etagRes.status !== 304 || etagText.length !== 0) {
      throw new Error(
        `ETag 304 preflight failed: status=${etagRes.status}, bodyLen=${etagText.length}`,
      );
    }

    const preflight = {
      seatCount: bootstrapSeats.length,
      bootstrapCacheControl,
      cookieCacheControl,
      etagPresent: Boolean(bootstrapEtag),
      etag304Verified: true,
    };
    console.log('[EXT-05-TV4] Preflight OK:', JSON.stringify(preflight));

    async function refreshReadFixtureHold() {
      const nowDate = new Date();
      const createdAtIso = nowDate.toISOString();
      const expiresAtIso = new Date(nowDate.getTime() + 7 * 60_000).toISOString();
      await benchPool.transaction(async (trx) => {
        await trx('seat_holds').where({ id: dataset.readStatePatch.activeHoldId }).update({
          created_at: createdAtIso,
          expires_at: expiresAtIso,
          updated_at: createdAtIso,
        });
        await trx('showtime_seats')
          .where({ showtime_id: dataset.readStatePatch.showtimeId })
          .whereIn('seat_id', dataset.readStatePatch.heldSeatIds)
          .update({
            status: 'HELD',
            current_hold_id: dataset.readStatePatch.activeHoldId,
            hold_expires_at: expiresAtIso,
          });
      });
    }

    const scenarios = [
      {
        id: 'seatmap_guest_bootstrap_200',
        label: 'GET /api/v1/showtimes/:showtimeId/seats (no cookie, guest bootstrap 200)',
        cacheControl: 'private, no-store',
        expectedStatusCode: 200,
        buildHeaders: async () => [],
      },
      {
        id: 'seatmap_cookie_full_200',
        label: 'GET /api/v1/showtimes/:showtimeId/seats (valid guest cookie, full 200)',
        cacheControl: 'private, no-cache',
        expectedStatusCode: 200,
        buildHeaders: async () => [['Cookie', guestCookieHeader]],
      },
      {
        id: 'seatmap_etag_304',
        label: 'GET /api/v1/showtimes/:showtimeId/seats (guest cookie + If-None-Match -> 304)',
        cacheControl: 'private, no-cache',
        expectedStatusCode: 304,
        buildHeaders: async () => {
          const freshRes = await fetch(seatMapUrl, { headers: { Cookie: guestCookieHeader } });
          const freshEtag = freshRes.headers.get('etag');
          if (freshRes.status !== 200 || !freshEtag) {
            throw new Error(
              `Failed to capture fresh ETag before seatmap_etag_304: status=${freshRes.status}`,
            );
          }
          return [
            ['Cookie', guestCookieHeader],
            ['If-None-Match', freshEtag],
          ];
        },
      },
    ];

    const readResults = {};
    for (const sc of scenarios) {
      // Refresh the seeded 7-minute ACTIVE hold before each scenario so the fixture stays in the
      // exact 120 AVAILABLE / 20 BOOKED / 18 HELD / 2 BLOCKED state without altering hold TTL rules.
      await refreshReadFixtureHold();
      const scHeaders = await sc.buildHeaders();

      readResults[sc.id] = {
        label: sc.label,
        path: seatMapPath,
        cacheControl: sc.cacheControl,
        expectedStatusCode: sc.expectedStatusCode,
        levels: {},
      };

      if (opts.warmup > 0) {
        console.log(`[EXT-05-TV4] Warm-up ${sc.id} (${opts.warmup}s @ c=5)...`);
        await runAutocannon({
          url: seatMapUrl,
          connections: 5,
          duration: opts.warmup,
          headers: scHeaders,
        });
      }

      for (const c of opts.connections) {
        const runs = [];
        for (let runIdx = 1; runIdx <= opts.runs; runIdx += 1) {
          console.log(
            `[EXT-05-TV4] Measuring ${sc.id} | c=${c} | run ${runIdx}/${opts.runs} (${opts.duration}s)...`,
          );
          const raw = await runAutocannon({
            url: seatMapUrl,
            connections: c,
            duration: opts.duration,
            headers: scHeaders,
          });
          runs.push(extractMetrics(raw, { expectedStatusCode: sc.expectedStatusCode }));
        }
        const summary = summarizeRuns(runs, { targetLatencyMs: TARGET_SEATMAP_LATENCY_MS });
        readResults[sc.id].levels[`c${c}`] = summary;
        console.log(
          `  -> median req/s=${summary.medianReqPerSec}, p50=${summary.medianP50Ms}ms, p90=${summary.medianP90Ms}ms, p97.5=${summary.medianP97_5Ms}ms, p99=${summary.medianP99Ms}ms, err=${summary.maxErrorRatePct}%, pass99=${summary.passesAcceptanceAtP99}`,
        );
      }
    }

    console.log('[EXT-05-TV4] Running controlled write/concurrency checks (W1/W2/W3)...');
    const writeConcurrencyResults = await runWriteConcurrencyChecks({
      baseUrl,
      db: benchPool,
      dataset,
    });
    console.log('[EXT-05-TV4] Write concurrency checks:', JSON.stringify(writeConcurrencyResults));

    const gitContext = resolveGitContext();

    return {
      benchmark: 'EXT-05-TV4-SEATMAP-HTTP',
      mode: 'isolated',
      generatedAt: new Date().toISOString(),
      environment: {
        ...gitContext,
        nodeVersion: process.version,
        autocannonVersion: AUTOCANNON_VERSION,
        platform: `${os.platform()} ${os.release()} (${os.arch()})`,
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        cpuCores: os.cpus().length,
        totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
        postgresVersion: pgInfo.version,
        pgPoolMax: opts.poolMax,
        candidateIndexesApplied: opts.withCandidateIndexes,
      },
      dataset: {
        clusters: dataset.clusters.length,
        cinemas: dataset.cinemas.length,
        rooms: dataset.rooms.length,
        seatsPerRoom: DATASET_SCALE.rowsPerRoom * DATASET_SCALE.colsPerRoom,
        totalSeats: dataset.seats.length,
        showtimes: dataset.showtimes.length,
        showtimeSeats: dataset.showtimeSeats.length,
        readShowtimeStateCounts: dataset.readStateCounts,
      },
      parameters: {
        connections: opts.connections,
        durationSeconds: opts.duration,
        runsPerLevel: opts.runs,
        warmupSeconds: opts.warmup,
        targetSeatMapLatencyMs: TARGET_SEATMAP_LATENCY_MS,
        rateLimitNote:
          'Isolated harness mounts production TV4 seat-reservations router + real TV2 pricingService + helmet/cors/cookieParser/compression/requestId without altering app.js default 120 req/min limiter; use --mode=compose-ratelimit for live Compose rate-limit checks.',
      },
      preflight,
      results: readResults,
      writeConcurrency: writeConcurrencyResults,
    };
  } finally {
    if (server) {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
    if (benchPool) {
      await benchPool.destroy();
    }
    if (schemaHandle) {
      await schemaHandle.close();
    }
    await ctx.close();
  }
}

async function waitForFreshRateLimitWindow(probeUrl) {
  const res = await fetch(probeUrl);
  const rlHeader = res.headers.get('ratelimit') ?? '';
  const retryAfter = Number(res.headers.get('retry-after') ?? 0);
  const remMatch = /r=(\d+)/.exec(rlHeader);
  const resetMatch = /t=(\d+)/.exec(rlHeader);
  const remaining = remMatch ? Number(remMatch[1]) : null;
  const resetSeconds = resetMatch ? Number(resetMatch[1]) : null;
  const waitSec =
    res.status === 429
      ? Math.max(retryAfter, resetSeconds ?? 60) + 1
      : remaining !== null && remaining < 120
        ? (resetSeconds ?? 60) + 1
        : 0;
  if (waitSec > 0) {
    console.log(
      `[EXT-05-TV4] Waiting ${waitSec}s for a fresh 60s express-rate-limit window (status=${res.status}, ratelimit="${rlHeader}")...`,
    );
    await new Promise((r) => setTimeout(r, waitSec * 1000));
  }
}

async function runComposeRateLimitCheck(opts) {
  assertLoopbackUrl(opts.baseUrl);
  const root = opts.baseUrl.replace(/\/$/, '');

  let showtimeId = opts.showtimeId;
  if (!showtimeId) {
    const discoverRes = await fetch(`${root}/api/v1/showtimes?status=on_sale&page=1&pageSize=1`);
    const discoverBody = await discoverRes.json().catch(() => null);
    showtimeId = discoverBody?.data?.[0]?.id ?? null;
    if (!showtimeId) {
      throw new Error(
        `Could not discover an on_sale showtime from ${root}; pass --showtime-id=<uuid>`,
      );
    }
  }

  const seatMapUrl = `${root}/api/v1/showtimes/${showtimeId}/seats`;
  await waitForFreshRateLimitWindow(seatMapUrl);

  const probe = await fetch(seatMapUrl);
  const setCookies =
    typeof probe.headers.getSetCookie === 'function'
      ? probe.headers.getSetCookie()
      : [probe.headers.get('set-cookie')].filter(Boolean);
  const guestCookieHeader = extractGuestCookieHeader(setCookies);
  if (probe.status !== 200 || !guestCookieHeader) {
    throw new Error(
      `Compose SeatMap probe failed: status=${probe.status}, cookie=${Boolean(guestCookieHeader)}`,
    );
  }

  await waitForFreshRateLimitWindow(seatMapUrl);
  const cookieRunRaw = await runAutocannon({
    url: seatMapUrl,
    connections: 1,
    amount: 50,
    headers: [['Cookie', guestCookieHeader]],
  });
  const cookieMetrics = extractMetrics(cookieRunRaw, { expectedStatusCode: 200 });

  await waitForFreshRateLimitWindow(seatMapUrl);
  const probeTotal = 130;
  let status200Count = 0;
  let status429Count = 0;
  let status5xxCount = 0;
  let first429AtRequest = null;
  let first429ErrorCode = null;
  for (let i = 1; i <= probeTotal; i += 1) {
    const res = await fetch(seatMapUrl, { headers: { Cookie: guestCookieHeader } });
    const body = await res.json().catch(() => null);
    if (res.status === 200) status200Count += 1;
    else if (res.status === 429) {
      status429Count += 1;
      if (first429AtRequest === null) {
        first429AtRequest = i;
        first429ErrorCode = body?.error?.code ?? null;
      }
    } else if (res.status >= 500) {
      status5xxCount += 1;
    }
  }

  return {
    benchmark: 'EXT-05-TV4-SEATMAP-COMPOSE-VERIFICATION',
    mode: 'compose-ratelimit',
    generatedAt: new Date().toISOString(),
    environment: {
      ...resolveGitContext(),
      nodeVersion: process.version,
      autocannonVersion: AUTOCANNON_VERSION,
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      targetBaseUrl: root,
      showtimeId,
    },
    underCapComposeLatency: {
      seatmap_cookie_full_c1_a50: {
        ...cookieMetrics,
        allRequestsSuccessful:
          cookieMetrics.expectedStatusCount === 50 &&
          cookieMetrics.unexpectedStatusCount === 0 &&
          cookieMetrics.errors === 0 &&
          cookieMetrics.timeouts === 0,
        passesAcceptanceAtP97_5:
          cookieMetrics.expectedStatusCount === 50 &&
          cookieMetrics.unexpectedStatusCount === 0 &&
          cookieMetrics.p97_5Ms < TARGET_SEATMAP_LATENCY_MS,
        passesAcceptanceAtP99:
          cookieMetrics.expectedStatusCount === 50 &&
          cookieMetrics.unexpectedStatusCount === 0 &&
          cookieMetrics.p99Ms < TARGET_SEATMAP_LATENCY_MS,
      },
    },
    exactRateLimitBoundary: {
      url: seatMapUrl,
      totalSent: probeTotal,
      status200Count,
      first429AtRequest,
      status429Count,
      status5xxCount,
      first429ErrorCode,
      exactThresholdVerified:
        status200Count === 120 &&
        first429AtRequest === 121 &&
        status429Count === probeTotal - 120 &&
        status5xxCount === 0 &&
        first429ErrorCode === 'RATE_LIMITED',
    },
  };
}

function isDirectCliInvocation() {
  if (!process.argv[1]) return false;
  return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const output =
    opts.mode === 'compose-ratelimit'
      ? await runComposeRateLimitCheck(opts)
      : await runIsolatedBenchmark(opts);

  if (opts.out) {
    const absOut = resolve(process.cwd(), opts.out);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, JSON.stringify(output, null, 2) + '\n', 'utf8');
    console.log(`[EXT-05-TV4] Raw JSON results saved to ${absOut}`);
  } else {
    console.log(JSON.stringify(output, null, 2));
  }
}

if (isDirectCliInvocation()) {
  main().catch((error) => {
    console.error('[EXT-05-TV4] Benchmark failed:', error.message);
    process.exit(1);
  });
}
