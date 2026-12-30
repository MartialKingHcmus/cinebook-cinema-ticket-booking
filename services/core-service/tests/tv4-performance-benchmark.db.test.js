import * as manualRefund from '../src/db/migrations/202612300002_tv4_manual_refund.js';
import knex from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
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
import { createPostgresAdminBookingsRepository } from '../src/modules/admin-bookings/repository.js';
import { createPostgresBookingTicketsRepository } from '../src/modules/booking-tickets/repository.js';
import { createPostgresBookingStore } from '../src/modules/bookings/repository.js';
import { createPostgresSeatReservationStore } from '../src/modules/seat-reservations/repository.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

const DATASET_SCALE = {
  clusters: 2,
  cinemasPerCluster: 2,
  roomsPerCinema: 2,
  rowsPerRoom: 8,
  colsPerRoom: 10,
  movies: 4,
  showtimesPerRoom: 10,
  customerUsers: 200,
  bookedPerShowtime: 30,
  activeHoldsPerShowtime: 5,
  releasedHoldsTotal: 200,
};

const TV4_OWNED_TABLES = new Set([
  'showtime_seats',
  'seat_holds',
  'seat_hold_items',
  'bookings',
  'booking_seats',
  'booking_combos',
  'payment_webhook_events',
  'idempotency_keys',
  'tickets',
  'booking_events',
]);

export const CANDIDATE_INDEXES = [
  {
    name: 'idx_bookings_user_created_id',
    table: 'bookings',
    ddl: 'CREATE INDEX idx_bookings_user_created_id ON bookings (user_id, created_at DESC, id DESC) WHERE user_id IS NOT NULL',
  },
  {
    name: 'idx_bookings_showtime_status_created',
    table: 'bookings',
    ddl: 'CREATE INDEX idx_bookings_showtime_status_created ON bookings (showtime_id, status, created_at DESC, id DESC)',
  },
  {
    name: 'idx_bookings_pending_expires_at',
    table: 'bookings',
    ddl: "CREATE INDEX idx_bookings_pending_expires_at ON bookings (expires_at ASC) WHERE status = 'PENDING_PAYMENT'",
  },
  {
    name: 'idx_bookings_refund_next_retry',
    table: 'bookings',
    ddl: 'CREATE INDEX idx_bookings_refund_next_retry ON bookings (refund_next_retry_at ASC) WHERE refund_next_retry_at IS NOT NULL',
  },
  {
    name: 'idx_bookings_notification_next_retry',
    table: 'bookings',
    ddl: 'CREATE INDEX idx_bookings_notification_next_retry ON bookings (notification_next_retry_at ASC) WHERE notification_next_retry_at IS NOT NULL',
  },
  {
    name: 'idx_seat_holds_active_expires_at',
    table: 'seat_holds',
    ddl: "CREATE INDEX idx_seat_holds_active_expires_at ON seat_holds (expires_at ASC) WHERE status = 'ACTIVE'",
  },
  {
    name: 'idx_tickets_booking_id_status',
    table: 'tickets',
    ddl: 'CREATE INDEX idx_tickets_booking_id_status ON tickets (booking_id, status)',
  },
  {
    name: 'idx_booking_events_booking_type_created',
    table: 'booking_events',
    ddl: 'CREATE INDEX idx_booking_events_booking_type_created ON booking_events (booking_id, event_type, created_at ASC)',
  },
];

function deterministicUuid(groupHex, index) {
  return `${groupHex}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function deterministicHash(prefix, index) {
  return `${prefix}${String(index).padStart(64 - prefix.length, '0')}`;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function extractPlanNodes(planNode, acc = []) {
  if (!planNode) return acc;
  const label = planNode['Index Name']
    ? `${planNode['Node Type']}(${planNode['Index Name']})`
    : planNode['Node Type'];
  acc.push(label);
  if (Array.isArray(planNode.Plans)) {
    for (const child of planNode.Plans) {
      extractPlanNodes(child, acc);
    }
  }
  return acc;
}

function toKnexRawSql(sql, bindings = []) {
  if (bindings.length === 0 || sql.includes('?')) {
    return sql;
  }
  let expectedIndex = 0;
  const converted = sql.replace(/\$(\d+)/g, (_match, numStr) => {
    expectedIndex += 1;
    if (Number(numStr) !== expectedIndex) {
      throw new Error(
        `Unexpected non-sequential parameter placeholder $${numStr} (expected $${expectedIndex})`,
      );
    }
    return '?';
  });
  if (expectedIndex !== bindings.length) {
    throw new Error(
      `Placeholder count mismatch while converting PG SQL: found ${expectedIndex}, bindings=${bindings.length}`,
    );
  }
  return converted;
}

function buildSyntheticDataset(anchorDate = new Date()) {
  const anchorMs = anchorDate.getTime();
  const HOLD_TTL_MS = 7 * 60_000;
  const PRICING_RULE_ID = deterministicUuid('b4000099', 1);
  const adminUserId = deterministicUuid('b4000001', 1);

  const users = [
    {
      id: adminUserId,
      email: 'tv4-perf-admin@cinebook.test',
      password_hash: '$2b$10$tv4PerformanceBenchmarkPlaceholderHashValue00000000000',
      full_name: 'TV4 Benchmark Admin',
      status: 'ACTIVE',
    },
  ];
  const customerUserIds = [];
  for (let u = 1; u <= DATASET_SCALE.customerUsers; u += 1) {
    const id = deterministicUuid('b4000002', u);
    customerUserIds.push(id);
    users.push({
      id,
      email: `tv4-perf-customer-${u}@cinebook.test`,
      password_hash: '$2b$10$tv4PerformanceBenchmarkPlaceholderHashValue00000000000',
      full_name: `Customer ${u}`,
      phone: `090${String(u).padStart(7, '0')}`,
      status: 'ACTIVE',
    });
  }

  const normalSeatTypeId = deterministicUuid('b4000003', 1);
  const seatTypes = [
    {
      id: normalSeatTypeId,
      code: 'NORMAL',
      name: 'Standard Seat',
      description: 'TV4 benchmark seat type',
    },
  ];

  const clusters = [];
  const cinemas = [];
  const rooms = [];
  const seats = [];
  const seatsByRoom = new Map();

  let cinemaSeq = 1;
  let roomSeq = 1;
  let seatSeq = 1;
  const rowLabels = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  for (let c = 1; c <= DATASET_SCALE.clusters; c += 1) {
    const clusterId = deterministicUuid('b4000004', c);
    clusters.push({
      id: clusterId,
      code: `tv4-perf-cluster-${c}`,
      name: `TV4 Benchmark Cluster ${c}`,
      address: `Cluster ${c} HQ`,
      status: 'ACTIVE',
    });

    for (let ci = 1; ci <= DATASET_SCALE.cinemasPerCluster; ci += 1) {
      const cinemaId = deterministicUuid('b4000005', cinemaSeq);
      cinemas.push({
        id: cinemaId,
        cluster_id: clusterId,
        name: `TV4 Benchmark Cinema ${cinemaSeq}`,
        address: `District ${cinemaSeq}, HCMC`,
        status: 'ACTIVE',
      });
      cinemaSeq += 1;

      for (let r = 1; r <= DATASET_SCALE.roomsPerCinema; r += 1) {
        const roomId = deterministicUuid('b4000006', roomSeq);
        rooms.push({
          id: roomId,
          cinema_id: cinemaId,
          name: `Room ${r}`,
          screen_type: '2D',
          supported_formats: ['2D'],
          total_rows: DATASET_SCALE.rowsPerRoom,
          total_cols: DATASET_SCALE.colsPerRoom,
          layout_version: 1,
          status: 'ACTIVE',
        });
        roomSeq += 1;

        const roomSeats = [];
        for (let rowIdx = 0; rowIdx < DATASET_SCALE.rowsPerRoom; rowIdx += 1) {
          for (let colIdx = 0; colIdx < DATASET_SCALE.colsPerRoom; colIdx += 1) {
            const seatId = deterministicUuid('b4000007', seatSeq);
            const seatRow = {
              id: seatId,
              room_id: roomId,
              seat_type_id: normalSeatTypeId,
              row_label: rowLabels[rowIdx],
              seat_number: colIdx + 1,
              seat_code: `${rowLabels[rowIdx]}${String(colIdx + 1).padStart(2, '0')}`,
              display_order: rowIdx * DATASET_SCALE.colsPerRoom + colIdx,
              position_x: colIdx,
              position_y: rowIdx,
              seat_group_id: null,
              status: 'ACTIVE',
            };
            seats.push(seatRow);
            roomSeats.push(seatRow);
            seatSeq += 1;
          }
        }
        seatsByRoom.set(roomId, roomSeats);
      }
    }
  }

  const movies = [];
  for (let m = 1; m <= DATASET_SCALE.movies; m += 1) {
    movies.push({
      id: deterministicUuid('b4000008', m),
      title: `TV4 Benchmark Movie ${m}`,
      slug: `tv4-perf-movie-${m}`,
      duration_minutes: 120,
      status: 'now_showing',
      release_date: '2026-12-01',
    });
  }

  const showtimes = [];
  const showtimeSeats = [];
  const seatHolds = [];
  const seatHoldItems = [];
  const bookings = [];
  const bookingSeats = [];
  const tickets = [];
  const bookingEvents = [];
  const bookedSeatAssignments = [];
  const heldSeatAssignments = [];

  let showtimeSeq = 1;
  let showtimeSeatSeq = 1;
  let holdSeq = 1;
  let holdItemSeq = 1;
  let bookingSeq = 1;
  let bookingSeatSeq = 1;
  let ticketSeq = 1;
  let eventSeq = 1;

  for (let rIdx = 0; rIdx < rooms.length; rIdx += 1) {
    const room = rooms[rIdx];
    const roomSeats = seatsByRoom.get(room.id);

    for (let s = 0; s < DATASET_SCALE.showtimesPerRoom; s += 1) {
      const showtimeId = deterministicUuid('b4000009', showtimeSeq);
      const startMs = anchorMs + (s + 2) * 86_400_000;
      const endMs = startMs + 120 * 60_000;
      const occupiedMs = endMs + 15 * 60_000;
      const showtimeStartIso = new Date(startMs).toISOString();
      const showtimeEndIso = new Date(endMs).toISOString();

      showtimes.push({
        id: showtimeId,
        movie_id: movies[(showtimeSeq - 1) % movies.length].id,
        cinema_id: room.cinema_id,
        room_id: room.id,
        format: '2D',
        start_at: showtimeStartIso,
        end_at: showtimeEndIso,
        buffer_minutes: 15,
        occupied_until_at: new Date(occupiedMs).toISOString(),
        sellable_seat_count: roomSeats.length,
        status: 'on_sale',
        created_by: adminUserId,
      });

      // Initialize all 80 showtime_seats as AVAILABLE first to avoid circular FK insert order.
      for (const seat of roomSeats) {
        showtimeSeats.push({
          id: deterministicUuid('b4000010', showtimeSeatSeq),
          showtime_id: showtimeId,
          seat_id: seat.id,
          status: 'AVAILABLE',
          current_hold_id: null,
          hold_expires_at: null,
          current_booking_id: null,
        });
        showtimeSeatSeq += 1;
      }

      // 30 booked/historical bookings per showtime -> 2,400 bookings total
      for (let b = 0; b < DATASET_SCALE.bookedPerShowtime; b += 1) {
        const seat = roomSeats[b];
        const isGuest = b % 5 === 4;
        const userId = isGuest ? null : customerUserIds[(bookingSeq - 1) % customerUserIds.length];
        const createdMs = anchorMs - (bookingSeq % 60) * 3_600_000 - 15 * 60_000;
        const holdExpiresMs = createdMs + HOLD_TTL_MS;
        const holdId = deterministicUuid('b4000011', holdSeq);
        holdSeq += 1;

        seatHolds.push({
          id: holdId,
          showtime_id: showtimeId,
          actor_type: isGuest ? 'GUEST' : 'CUSTOMER',
          user_id: userId,
          client_ip_hash: isGuest ? deterministicHash('a', holdSeq) : null,
          hold_key_version: 1,
          status: 'CONVERTED',
          created_at: new Date(createdMs).toISOString(),
          expires_at: new Date(holdExpiresMs).toISOString(),
          updated_at: new Date(createdMs + 60_000).toISOString(),
        });

        seatHoldItems.push({
          id: deterministicUuid('b4000012', holdItemSeq),
          hold_id: holdId,
          showtime_id: showtimeId,
          seat_id: seat.id,
        });
        holdItemSeq += 1;

        // Deterministic mix across 40 bookings per 40-slot cycle (total 2,400 = 60 cycles):
        // 30 CONFIRMED (SENT), 1 CONFIRMED (retry pending), 7 CANCELLED (SUCCEEDED),
        // 1 CANCELLED (refund PENDING retry), 1 PENDING_PAYMENT (expired awaiting sweeper)
        const bucket = (bookingSeq - 1) % 40;
        let status = 'CONFIRMED';
        let refundStatus = 'NONE';
        let refundReason = null;
        let refundAmountVnd = null;
        let refundRequestedAt = null;
        let refundNextRetryAt = null;
        let notificationStatus = 'SENT';
        let notificationNextRetryAt = null;
        let paymentId = deterministicUuid('b4000017', bookingSeq);
        let confirmedAt = new Date(createdMs + 90_000).toISOString();
        let cancelledAt = null;
        let expiresAt = new Date(createdMs + 10 * 60_000).toISOString();

        if (bucket === 30) {
          notificationStatus = 'NONE';
          notificationNextRetryAt = new Date(anchorMs - 60_000).toISOString();
        } else if (bucket >= 31 && bucket <= 37) {
          status = 'CANCELLED';
          refundStatus = 'SUCCEEDED';
          refundReason = 'CUSTOMER_CANCELLED_BEFORE_CUTOFF';
          refundAmountVnd = 90000;
          refundRequestedAt = new Date(createdMs + 180_000).toISOString();
          cancelledAt = new Date(createdMs + 240_000).toISOString();
        } else if (bucket === 38) {
          status = 'CANCELLED';
          refundStatus = 'PENDING';
          refundReason = 'CUSTOMER_CANCELLED_BEFORE_CUTOFF';
          refundAmountVnd = 90000;
          refundRequestedAt = new Date(anchorMs - 120_000).toISOString();
          refundNextRetryAt = new Date(anchorMs - 30_000).toISOString();
          cancelledAt = new Date(anchorMs - 120_000).toISOString();
        } else if (bucket === 39) {
          status = 'PENDING_PAYMENT';
          notificationStatus = 'NONE';
          paymentId = null;
          confirmedAt = null;
          expiresAt = new Date(anchorMs - 120_000).toISOString();
        }

        const bookingId = deterministicUuid('b4000013', bookingSeq);
        bookings.push({
          id: bookingId,
          booking_code: `CBK${String(bookingSeq).padStart(7, '0')}`,
          hold_id: holdId,
          user_id: userId,
          guest_name: isGuest ? `Guest ${bookingSeq}` : null,
          guest_email: isGuest ? `guest${bookingSeq}@cinebook.test` : null,
          guest_phone: isGuest ? `091${String(bookingSeq).padStart(7, '0')}` : null,
          showtime_id: showtimeId,
          showtime_start_at: showtimeStartIso,
          showtime_end_at: showtimeEndIso,
          status,
          refund_status: refundStatus,
          refund_attempt: refundStatus === 'PENDING' ? 1 : 0,
          refund_requested_at: refundRequestedAt,
          refund_next_retry_at: refundNextRetryAt,
          refund_reason: refundReason,
          refund_amount_vnd: refundAmountVnd,
          notification_status: notificationStatus,
          notification_next_retry_at: notificationNextRetryAt,
          payment_id: paymentId,
          subtotal_vnd: 90000,
          total_vnd: 90000,
          expires_at: expiresAt,
          confirmed_at: confirmedAt,
          cancelled_at: cancelledAt,
          created_at: new Date(createdMs).toISOString(),
          updated_at: new Date(createdMs + 60_000).toISOString(),
        });

        const bookingSeatId = deterministicUuid('b4000014', bookingSeatSeq);
        bookingSeats.push({
          id: bookingSeatId,
          booking_id: bookingId,
          showtime_id: showtimeId,
          seat_id: seat.id,
          seat_code_snapshot: seat.seat_code,
          seat_type_snapshot: 'NORMAL',
          price_vnd: 90000,
          pricing_rule_id: PRICING_RULE_ID,
        });
        bookingSeatSeq += 1;

        if (status === 'CONFIRMED' || status === 'PENDING_PAYMENT') {
          bookedSeatAssignments.push({
            showtime_id: showtimeId,
            seat_id: seat.id,
            current_booking_id: bookingId,
          });
        }

        let ticketId = null;
        if (status === 'CONFIRMED' || status === 'CANCELLED') {
          ticketId = deterministicUuid('b4000015', ticketSeq);
          const isCheckedIn = status === 'CONFIRMED' && ticketSeq % 4 === 0;
          tickets.push({
            id: ticketId,
            booking_id: bookingId,
            booking_seat_id: bookingSeatId,
            showtime_id: showtimeId,
            ticket_code: `TKT${String(ticketSeq).padStart(7, '0')}`,
            qr_token_hash: deterministicHash('f', ticketSeq),
            qr_key_version: 1,
            status: status === 'CANCELLED' ? 'CANCELLED' : isCheckedIn ? 'CHECKED_IN' : 'VALID',
            checked_in_at: isCheckedIn ? new Date(createdMs + 300_000).toISOString() : null,
            checked_in_by: isCheckedIn ? adminUserId : null,
            created_at: confirmedAt,
          });
          ticketSeq += 1;
        }

        bookingEvents.push({
          id: deterministicUuid('b4000016', eventSeq),
          booking_id: bookingId,
          ticket_id: ticketId,
          event_type:
            status === 'CONFIRMED'
              ? 'BOOKING_TICKETS_EMAIL_SNAPSHOT'
              : status === 'CANCELLED'
                ? 'BOOKING_CANCELLED'
                : 'BOOKING_CREATED',
          payload:
            status === 'CONFIRMED'
              ? {
                  recipientEmail: isGuest
                    ? `guest${bookingSeq}@cinebook.test`
                    : 'user@cinebook.test',
                  recipientName: isGuest ? `Guest ${bookingSeq}` : 'Customer',
                }
              : { source: 'benchmark' },
          created_at: new Date(createdMs + 95_000).toISOString(),
        });
        eventSeq += 1;
        bookingSeq += 1;
      }

      // 5 ACTIVE holds per showtime -> 400 ACTIVE holds total (80 expired, 320 live)
      for (let h = 0; h < DATASET_SCALE.activeHoldsPerShowtime; h += 1) {
        const seat = roomSeats[DATASET_SCALE.bookedPerShowtime + h];
        const isExpired = h === 0;
        const isGuest = h % 2 === 0;
        const holdCreatedMs = isExpired ? anchorMs - 10 * 60_000 : anchorMs - 60_000;
        const holdExpiresMs = holdCreatedMs + HOLD_TTL_MS;
        const holdId = deterministicUuid('b4000011', holdSeq);
        holdSeq += 1;

        seatHolds.push({
          id: holdId,
          showtime_id: showtimeId,
          actor_type: isGuest ? 'GUEST' : 'CUSTOMER',
          // h ranges 0..4 < customerUsers (200), guaranteeing unique (user_id, showtime_id)
          user_id: isGuest ? null : customerUserIds[(showtimeSeq * 5 + h) % customerUserIds.length],
          client_ip_hash: isGuest ? deterministicHash('b', holdSeq) : null,
          hold_key_version: 1,
          status: 'ACTIVE',
          created_at: new Date(holdCreatedMs).toISOString(),
          expires_at: new Date(holdExpiresMs).toISOString(),
          updated_at: new Date(holdCreatedMs).toISOString(),
        });

        seatHoldItems.push({
          id: deterministicUuid('b4000012', holdItemSeq),
          hold_id: holdId,
          showtime_id: showtimeId,
          seat_id: seat.id,
        });
        holdItemSeq += 1;

        heldSeatAssignments.push({
          showtime_id: showtimeId,
          seat_id: seat.id,
          current_hold_id: holdId,
          hold_expires_at: new Date(holdExpiresMs).toISOString(),
        });
      }

      showtimeSeq += 1;
    }
  }

  // 200 historical RELEASED holds for realistic table cardinality (3,000 holds total)
  for (let rh = 0; rh < DATASET_SCALE.releasedHoldsTotal; rh += 1) {
    const showtime = showtimes[rh % showtimes.length];
    const createdMs = anchorMs - (rh + 30) * 60_000;
    const holdId = deterministicUuid('b4000011', holdSeq);
    holdSeq += 1;
    seatHolds.push({
      id: holdId,
      showtime_id: showtime.id,
      actor_type: 'GUEST',
      user_id: null,
      client_ip_hash: deterministicHash('c', holdSeq),
      hold_key_version: 1,
      status: 'RELEASED',
      created_at: new Date(createdMs).toISOString(),
      expires_at: new Date(createdMs + HOLD_TTL_MS).toISOString(),
      updated_at: new Date(createdMs + 30_000).toISOString(),
    });
  }

  const targetConfirmedEvent = bookingEvents.find(
    (e) => e.event_type === 'BOOKING_TICKETS_EMAIL_SNAPSHOT',
  );
  const targetTicket = tickets.find((t) => t.status === 'VALID') ?? tickets[0];

  return {
    users,
    seatTypes,
    clusters,
    cinemas,
    rooms,
    seats,
    movies,
    showtimes,
    showtimeSeats,
    seatHolds,
    seatHoldItems,
    bookings,
    bookingSeats,
    tickets,
    bookingEvents,
    bookedSeatAssignments,
    heldSeatAssignments,
    targets: {
      clusterId: clusters[0].id,
      showtimeId: showtimes[0].id,
      customerUserId: customerUserIds[0],
      bookingIdWithTicket: targetTicket.booking_id,
      bookingIdWithSnapshot: targetConfirmedEvent.booking_id,
      ticketQrHash: targetTicket.qr_token_hash,
    },
  };
}

async function captureKnexQueries(db, fn) {
  const captured = [];
  const listener = (queryData) => {
    captured.push({
      sql: queryData.sql,
      bindings: Array.isArray(queryData.bindings) ? [...queryData.bindings] : [],
    });
  };
  db.on('query', listener);
  try {
    const result = await fn();
    return { result, queries: captured };
  } finally {
    db.off('query', listener);
  }
}

async function explainQuery(db, { sql, bindings = [], rollbackWrite = false, runs = 3 }) {
  const knexSql = toKnexRawSql(sql, bindings);
  const runOnce = async (format) => {
    const stmt = `EXPLAIN (ANALYZE, BUFFERS, FORMAT ${format}) ${knexSql}`;
    if (rollbackWrite) {
      let rows;
      const trx = await db.transaction();
      try {
        ({ rows } = await trx.raw(stmt, bindings));
      } finally {
        await trx.rollback();
      }
      return rows;
    }
    const { rows } = await db.raw(stmt, bindings);
    return rows;
  };

  await runOnce('JSON');

  const execTimes = [];
  const planTimes = [];
  let samplePlan = null;

  for (let i = 0; i < runs; i += 1) {
    const rows = await runOnce('JSON');
    const doc = rows[0]['QUERY PLAN'][0];
    execTimes.push(doc['Execution Time']);
    planTimes.push(doc['Planning Time']);
    if (i === runs - 1) {
      samplePlan = doc;
    }
  }

  const root = samplePlan.Plan;
  return {
    planningTimeMs: round3(median(planTimes)),
    executionTimeMs: round3(median(execTimes)),
    actualRows: root['Actual Rows'] ?? null,
    sharedHitBlocks: root['Shared Hit Blocks'] ?? 0,
    sharedReadBlocks: root['Shared Read Blocks'] ?? 0,
    sharedDirtiedBlocks: root['Shared Dirtied Blocks'] ?? 0,
    totalBufferBlocks: (root['Shared Hit Blocks'] ?? 0) + (root['Shared Read Blocks'] ?? 0),
    nodes: extractPlanNodes(root),
  };
}

async function measureSeatMapEndToEnd(db, showtimeId, runs = 3) {
  const seatStore = createPostgresSeatReservationStore(db);
  await seatStore.getSeatMapData(showtimeId);
  const times = [];
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    await seatStore.getSeatMapData(showtimeId);
    times.push(performance.now() - start);
  }
  return round3(median(times));
}

async function measureWriteOverhead(db, targetBookingId) {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: deterministicUuid('b4000098', i + 1),
    booking_id: targetBookingId,
    ticket_id: null,
    event_type: 'BENCHMARK_WRITE_PROBE',
    payload: { probe: i + 1 },
  }));
  const insertSql = db('booking_events').insert(rows).toSQL();
  const res = await explainQuery(db, {
    sql: insertSql.sql,
    bindings: insertSql.bindings,
    rollbackWrite: true,
    runs: 3,
  });
  return {
    executionTimeMs: res.executionTimeMs,
    totalBufferBlocks: res.totalBufferBlocks,
    sharedDirtiedBlocks: res.sharedDirtiedBlocks,
  };
}

async function readStorageStats(db) {
  const tableList = [...TV4_OWNED_TABLES].map((t) => `'${t}'`).join(', ');
  const { rows: tables } = await db.raw(`
    SELECT
      c.relname AS table_name,
      pg_relation_size(c.oid)::bigint AS heap_bytes,
      pg_indexes_size(c.oid)::bigint AS indexes_bytes,
      pg_total_relation_size(c.oid)::bigint AS total_bytes,
      c.reltuples::bigint AS estimated_rows
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relkind = 'r'
      AND c.relname IN (${tableList})
    ORDER BY c.relname
  `);

  const { rows: indexes } = await db.raw(`
    SELECT
      t.relname AS table_name,
      i.relname AS index_name,
      pg_relation_size(i.oid)::bigint AS size_bytes
    FROM pg_index ix
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND t.relname IN (${tableList})
    ORDER BY t.relname, i.relname
  `);

  return {
    tables: tables.map((r) => ({
      tableName: r.table_name,
      heapBytes: Number(r.heap_bytes),
      indexesBytes: Number(r.indexes_bytes),
      totalBytes: Number(r.total_bytes),
      estimatedRows: Number(r.estimated_rows),
    })),
    indexes: indexes.map((r) => ({
      tableName: r.table_name,
      indexName: r.index_name,
      sizeBytes: Number(r.size_bytes),
    })),
  };
}

function buildBenchmarkQueries(db, targets) {
  return [
    {
      id: 'Q1_seat_map',
      ...db('showtime_seats as ss')
        .join('seats as s', 's.id', 'ss.seat_id')
        .join('seat_types as stype', 'stype.id', 's.seat_type_id')
        .select('ss.id', 'ss.seat_id', 's.seat_code', 'stype.code', 'ss.status')
        .where('ss.showtime_id', targets.showtimeId)
        .orderBy([
          { column: 's.display_order', order: 'asc' },
          { column: 's.seat_number', order: 'asc' },
          { column: 's.id', order: 'asc' },
        ])
        .toSQL(),
    },
    {
      id: 'Q2_customer_history',
      ...db('bookings as b')
        .select('b.id', 'b.booking_code', 'b.status', 'b.total_vnd', 'b.created_at')
        .where('b.user_id', targets.customerUserId)
        .orderBy([
          { column: 'b.created_at', order: 'desc' },
          { column: 'b.id', order: 'desc' },
        ])
        .limit(10)
        .toSQL(),
    },
    {
      id: 'Q3_manager_bookings',
      ...db('bookings as b')
        .join('showtimes as st', 'st.id', 'b.showtime_id')
        .join('cinemas as c', 'c.id', 'st.cinema_id')
        .select('b.id', 'b.booking_code', 'b.status', 'b.created_at')
        .whereIn('c.cluster_id', [targets.clusterId])
        .andWhere('b.showtime_id', targets.showtimeId)
        .andWhere('b.status', 'CONFIRMED')
        .orderBy([
          { column: 'b.created_at', order: 'desc' },
          { column: 'b.id', order: 'desc' },
        ])
        .limit(20)
        .toSQL(),
    },
    {
      id: 'Q4_sweeper_expired_bookings',
      ...db('bookings')
        .select('id')
        .where({ status: 'PENDING_PAYMENT' })
        .andWhereRaw('expires_at <= clock_timestamp()')
        .orderBy('expires_at', 'asc')
        .limit(25)
        .toSQL(),
    },
    {
      id: 'Q5_sweeper_expired_holds',
      ...db('seat_holds')
        .select('id')
        .where({ status: 'ACTIVE' })
        .andWhereRaw('expires_at <= clock_timestamp()')
        .orderBy('expires_at', 'asc')
        .limit(25)
        .toSQL(),
    },
    {
      id: 'Q6_sweeper_refund_retries',
      ...db('bookings')
        .select('id')
        .whereNotNull('refund_next_retry_at')
        .andWhereRaw('refund_next_retry_at <= clock_timestamp()')
        .orderBy('refund_next_retry_at', 'asc')
        .limit(25)
        .toSQL(),
    },
    {
      id: 'Q7_sweeper_notification_retries',
      ...db('bookings')
        .select('id')
        .whereNotNull('notification_next_retry_at')
        .andWhereRaw('notification_next_retry_at <= clock_timestamp()')
        .orderBy('notification_next_retry_at', 'asc')
        .limit(25)
        .toSQL(),
    },
    {
      id: 'Q8_tickets_by_booking_status',
      ...db('tickets')
        .select('id', 'ticket_code', 'status')
        .where({ booking_id: targets.bookingIdWithTicket, status: 'VALID' })
        .toSQL(),
    },
    {
      id: 'Q9_booking_email_snapshot',
      ...db('booking_events')
        .select('payload')
        .where({
          booking_id: targets.bookingIdWithSnapshot,
          event_type: 'BOOKING_TICKETS_EMAIL_SNAPSHOT',
        })
        .orderBy('created_at', 'asc')
        .limit(1)
        .toSQL(),
    },
    {
      id: 'Q10_ticket_by_qr_hash',
      ...db('tickets')
        .select('id', 'booking_id', 'showtime_id', 'status')
        .where('qr_token_hash', targets.ticketQrHash)
        .limit(1)
        .toSQL(),
    },
  ];
}

describe('TV4 performance benchmark dataset and index invariants (unit)', () => {
  it('builds a deterministic synthetic dataset satisfying C12-C16 CHECK and UNIQUE constraints', () => {
    const dataset = buildSyntheticDataset(new Date('2026-12-26T12:00:00.000Z'));

    expect(dataset.clusters).toHaveLength(2);
    expect(dataset.cinemas).toHaveLength(4);
    expect(dataset.rooms).toHaveLength(8);
    expect(dataset.seats).toHaveLength(640);
    expect(dataset.showtimes).toHaveLength(80);
    expect(dataset.showtimeSeats).toHaveLength(6400);
    expect(dataset.seatHolds).toHaveLength(3000);
    expect(dataset.bookings).toHaveLength(2400);
    expect(dataset.bookingSeats).toHaveLength(2400);
    expect(dataset.tickets).toHaveLength(2340);
    expect(dataset.bookingEvents).toHaveLength(2400);

    const activeCustomerShowtimes = new Set();
    for (const hold of dataset.seatHolds) {
      const ttlMs = Date.parse(hold.expires_at) - Date.parse(hold.created_at);
      expect(ttlMs).toBe(7 * 60_000);
      if (hold.actor_type === 'CUSTOMER') {
        expect(hold.user_id).toBeTruthy();
        expect(hold.client_ip_hash).toBeNull();
        if (hold.status === 'ACTIVE') {
          const key = `${hold.user_id}:${hold.showtime_id}`;
          expect(activeCustomerShowtimes.has(key)).toBe(false);
          activeCustomerShowtimes.add(key);
        }
      } else {
        expect(hold.user_id).toBeNull();
        expect(hold.client_ip_hash).toHaveLength(64);
      }
    }

    const bookingCodes = new Set();
    const paymentIds = new Set();
    for (const b of dataset.bookings) {
      expect(b.booking_code.length).toBeLessThanOrEqual(16);
      expect(bookingCodes.has(b.booking_code)).toBe(false);
      bookingCodes.add(b.booking_code);
      expect(b.subtotal_vnd).toBeGreaterThanOrEqual(0);
      expect(b.total_vnd).toBeGreaterThan(0);
      expect(Date.parse(b.showtime_end_at)).toBeGreaterThan(Date.parse(b.showtime_start_at));
      expect(b.user_id !== null || Boolean(b.guest_name && b.guest_email && b.guest_phone)).toBe(
        true,
      );
      expect(b.refund_status === 'NONE').toBe(b.refund_reason === null);
      if (b.refund_status === 'PENDING') {
        expect(b.refund_next_retry_at).toBeTruthy();
      } else {
        expect(b.refund_next_retry_at).toBeNull();
      }
      if (b.status === 'CONFIRMED' && b.notification_status === 'NONE') {
        expect(b.notification_next_retry_at).toBeTruthy();
      }
      if (b.notification_status === 'SENT' || b.notification_status === 'QUEUED') {
        expect(b.notification_next_retry_at).toBeNull();
      }
      if (b.status === 'CONFIRMED') expect(b.confirmed_at).toBeTruthy();
      if (b.status === 'CANCELLED') expect(b.cancelled_at).toBeTruthy();
      if (b.payment_id) {
        expect(paymentIds.has(b.payment_id)).toBe(false);
        paymentIds.add(b.payment_id);
      }
    }

    const ticketCodes = new Set();
    const qrHashes = new Set();
    for (const t of dataset.tickets) {
      expect(t.ticket_code.length).toBeLessThanOrEqual(16);
      expect(ticketCodes.has(t.ticket_code)).toBe(false);
      ticketCodes.add(t.ticket_code);
      expect(t.qr_token_hash).toHaveLength(64);
      expect(qrHashes.has(t.qr_token_hash)).toBe(false);
      qrHashes.add(t.qr_token_hash);
      expect(t.status === 'CHECKED_IN').toBe(t.checked_in_at !== null);
      expect(t.status === 'CHECKED_IN').toBe(t.checked_in_by !== null);
    }
  });

  it('defines 8 non-redundant candidate indexes strictly on TV4-owned tables', () => {
    expect(CANDIDATE_INDEXES).toHaveLength(8);
    const names = new Set();
    for (const idx of CANDIDATE_INDEXES) {
      expect(TV4_OWNED_TABLES.has(idx.table)).toBe(true);
      expect(names.has(idx.name)).toBe(false);
      names.add(idx.name);
      expect(idx.ddl).toContain(`CREATE INDEX ${idx.name} ON ${idx.table}`);
    }
  });

  it('converts pg-positioned $1..$N SQL placeholders cleanly', () => {
    const dryDb = knex({ client: 'pg' });
    const sql = 'select "id" from "bookings" where "user_id" = $1 and "status" = $2 limit $3';
    const bindings = ['u1', 'CONFIRMED', 10];
    const converted = toKnexRawSql(sql, bindings);
    const compiled = dryDb.raw(converted, bindings).toSQL().toNative();
    expect(compiled.sql).toContain('$3');
    expect(compiled.bindings).toEqual(bindings);
  });
});

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV4 Booking, Hold & Ticket EXPLAIN (ANALYZE, BUFFERS) benchmark (PostgreSQL 17)',
  () => {
    let context;
    let db;
    let dataset;
    let serverVersion;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv4_perf_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());

      for (const migration of [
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
        manualRefund,
      ]) {
        await migration.up(db);
      }

      const {
        rows: [ver],
      } = await db.raw('SHOW server_version');
      serverVersion = ver.server_version;

      dataset = buildSyntheticDataset(new Date());

      await db.transaction(async (trx) => {
        await trx('users').insert(dataset.users);
        await trx('seat_types').insert(dataset.seatTypes);
        await trx('cinema_clusters').insert(dataset.clusters);
        await trx('cinemas').insert(dataset.cinemas);
        await trx('rooms').insert(dataset.rooms);
        await trx.batchInsert('seats', dataset.seats, 500);
        await trx('movies').insert(dataset.movies);
        await trx('showtimes').insert(dataset.showtimes);
        await trx.batchInsert('showtime_seats', dataset.showtimeSeats, 500);
        await trx.batchInsert('seat_holds', dataset.seatHolds, 500);
        await trx.batchInsert('seat_hold_items', dataset.seatHoldItems, 500);
        await trx.batchInsert('bookings', dataset.bookings, 300);
        await trx.batchInsert('booking_seats', dataset.bookingSeats, 500);
        await trx.batchInsert('tickets', dataset.tickets, 500);
        await trx.batchInsert('booking_events', dataset.bookingEvents, 500);

        for (let i = 0; i < dataset.bookedSeatAssignments.length; i += 200) {
          const chunk = dataset.bookedSeatAssignments.slice(i, i + 200);
          const placeholders = chunk.map(() => '(?::uuid, ?::uuid, ?::uuid)').join(', ');
          const bindings = chunk.flatMap((row) => [
            row.showtime_id,
            row.seat_id,
            row.current_booking_id,
          ]);
          await trx.raw(
            `UPDATE showtime_seats AS ss
             SET status = 'BOOKED', current_booking_id = v.booking_id, current_hold_id = NULL, hold_expires_at = NULL
             FROM (VALUES ${placeholders}) AS v(showtime_id, seat_id, booking_id)
             WHERE ss.showtime_id = v.showtime_id AND ss.seat_id = v.seat_id`,
            bindings,
          );
        }

        for (let i = 0; i < dataset.heldSeatAssignments.length; i += 200) {
          const chunk = dataset.heldSeatAssignments.slice(i, i + 200);
          const placeholders = chunk
            .map(() => '(?::uuid, ?::uuid, ?::uuid, ?::timestamptz)')
            .join(', ');
          const bindings = chunk.flatMap((row) => [
            row.showtime_id,
            row.seat_id,
            row.current_hold_id,
            row.hold_expires_at,
          ]);
          await trx.raw(
            `UPDATE showtime_seats AS ss
             SET status = 'HELD', current_hold_id = v.hold_id, hold_expires_at = v.hold_expires_at, current_booking_id = NULL
             FROM (VALUES ${placeholders}) AS v(showtime_id, seat_id, hold_id, hold_expires_at)
             WHERE ss.showtime_id = v.showtime_id AND ss.seat_id = v.seat_id`,
            bindings,
          );
        }
      });

      await db.raw(
        'VACUUM ANALYZE users, seat_types, cinema_clusters, cinemas, rooms, seats, movies, showtimes, showtime_seats, seat_holds, seat_hold_items, bookings, booking_seats, tickets, booking_events',
      );
    }, 180000);

    afterAll(async () => {
      await context?.close();
    }, 30000);

    it('verifies O(1) query count across TV4 repositories', async () => {
      const seatStore = createPostgresSeatReservationStore(db);
      const ticketsRepo = createPostgresBookingTicketsRepository(db);
      const adminRepo = createPostgresAdminBookingsRepository(db);
      const bookingStore = createPostgresBookingStore(db);

      const seatMapRun = await captureKnexQueries(db, () =>
        seatStore.getSeatMapData(dataset.targets.showtimeId),
      );
      expect(seatMapRun.result.seats).toHaveLength(80);
      expect(seatMapRun.queries.length).toBeLessThanOrEqual(2);

      const customerRun = await captureKnexQueries(db, () =>
        ticketsRepo.listCustomerBookings(dataset.targets.customerUserId, {
          page: 1,
          pageSize: 10,
          sort: 'createdAt',
          order: 'desc',
        }),
      );
      expect(customerRun.result.totalItems).toBeGreaterThan(0);
      expect(customerRun.queries.length).toBeLessThanOrEqual(3);

      const managerRun = await captureKnexQueries(db, () =>
        adminRepo.listOperationsBookings({
          scopedClusterIds: [dataset.targets.clusterId],
          page: 1,
          pageSize: 20,
          showtimeId: dataset.targets.showtimeId,
          status: 'CONFIRMED',
        }),
      );
      expect(managerRun.result.totalItems).toBeGreaterThan(0);
      expect(managerRun.queries.length).toBeLessThanOrEqual(6);

      const expiredBookings = await bookingStore.findExpiredPendingBookingIds(25);
      const expiredHolds = await bookingStore.findExpiredActiveHoldIds(25);
      const refundCandidates = await bookingStore.findRefundRetryCandidateIds(25);
      const notifyCandidates = await bookingStore.findNotificationRetryCandidateIds(25);
      expect(expiredBookings.length).toBe(25);
      expect(expiredHolds.length).toBe(25);
      expect(refundCandidates.length).toBe(25);
      expect(notifyCandidates.length).toBe(25);
    });

    it('benchmarks Q1-Q10 before/after candidate indexes, Q1 < 100ms, write overhead, and rollback', async () => {
      const queries = buildBenchmarkQueries(db, dataset.targets);
      const baselineStorage = await readStorageStats(db);
      const baselinePlans = {};
      for (const q of queries) {
        baselinePlans[q.id] = await explainQuery(db, q);
      }
      const baselineSeatMapE2eMs = await measureSeatMapEndToEnd(db, dataset.targets.showtimeId);
      const baselineWriteOverhead = await measureWriteOverhead(
        db,
        dataset.targets.bookingIdWithSnapshot,
      );

      for (const idx of CANDIDATE_INDEXES) {
        await db.raw(idx.ddl);
      }
      await db.raw('VACUUM ANALYZE showtime_seats, seat_holds, bookings, tickets, booking_events');

      const indexedStorage = await readStorageStats(db);
      const indexedPlans = {};
      for (const q of queries) {
        indexedPlans[q.id] = await explainQuery(db, q);
      }
      const indexedSeatMapE2eMs = await measureSeatMapEndToEnd(db, dataset.targets.showtimeId);
      const indexedWriteOverhead = await measureWriteOverhead(
        db,
        dataset.targets.bookingIdWithSnapshot,
      );

      expect(indexedPlans.Q1_seat_map.executionTimeMs).toBeLessThan(100);
      expect(indexedSeatMapE2eMs).toBeLessThan(100);

      // Verify clean rollback of all 8 candidate indexes
      for (const idx of [...CANDIDATE_INDEXES].reverse()) {
        await db.raw(`DROP INDEX IF EXISTS ${idx.name}`);
      }
      const afterRollback = await readStorageStats(db);
      for (const idx of CANDIDATE_INDEXES) {
        expect(afterRollback.indexes.some((row) => row.indexName === idx.name)).toBe(false);
      }

      console.info(
        JSON.stringify(
          {
            benchmark: 'TV4_DB_PERF_01',
            serverVersion,
            baselineIndexCount: baselineStorage.indexes.length,
            indexedIndexCount: indexedStorage.indexes.length,
            baselineSeatMapE2eMs,
            indexedSeatMapE2eMs,
            baselineWriteOverhead,
            indexedWriteOverhead,
            queries: queries.map((q) => ({
              id: q.id,
              baselineMs: baselinePlans[q.id].executionTimeMs,
              baselineBlocks: baselinePlans[q.id].totalBufferBlocks,
              baselineNodes: baselinePlans[q.id].nodes,
              indexedMs: indexedPlans[q.id].executionTimeMs,
              indexedBlocks: indexedPlans[q.id].totalBufferBlocks,
              indexedNodes: indexedPlans[q.id].nodes,
            })),
          },
          null,
          2,
        ),
      );
    }, 180000);
  },
);
