import { describe, expect, it } from 'vitest';
import { findOrphanSeats } from '../src/modules/seat-reservations/orphan-seats.js';
import {
  TARGET_SEATMAP_LATENCY_MS,
  assertLoopbackUrl,
  buildSeatMapDataset,
  extractMetrics,
  parseArgs,
  summarizeRuns,
} from '../scripts/tv4-http-benchmark.mjs';

describe('EXT-05 TV4 SeatMap HTTP benchmark harness helpers', () => {
  it('allows only http/https loopback URLs and rejects external targets', () => {
    expect(assertLoopbackUrl('http://127.0.0.1:3001').hostname).toBe('127.0.0.1');
    expect(assertLoopbackUrl('http://localhost:3001').hostname).toBe('localhost');
    expect(assertLoopbackUrl('http://[::1]:3001').hostname).toBe('[::1]');
    expect(() => assertLoopbackUrl('https://cinebook.example.com')).toThrow(/non-loopback/i);
    expect(() => assertLoopbackUrl('http://192.168.1.25:3001')).toThrow(/non-loopback/i);
    expect(() => assertLoopbackUrl('ftp://127.0.0.1:21')).toThrow(/non-loopback/i);
  });

  it('parses CLI flags accurately including inline and space-separated values', () => {
    const parsed = parseArgs([
      '--mode=compose-ratelimit',
      '--connections',
      '1,5,20',
      '--duration=10',
      '--runs=2',
      '--warmup',
      '3',
      '--pool-max=8',
      '--with-candidate-indexes',
      '--base-url=http://127.0.0.1:4001',
      '--showtime-id=00000000-0000-4000-8000-000000000001',
      '--out=docs/reports/benchmarks/tmp.json',
    ]);

    expect(parsed).toEqual({
      mode: 'compose-ratelimit',
      connections: [1, 5, 20],
      duration: 10,
      runs: 2,
      warmup: 3,
      poolMax: 8,
      withCandidateIndexes: true,
      baseUrl: 'http://127.0.0.1:4001',
      showtimeId: '00000000-0000-4000-8000-000000000001',
      out: 'docs/reports/benchmarks/tmp.json',
    });
  });

  it('extracts metrics accurately for both 200 OK and 304 Not Modified responses', () => {
    const okMetrics = extractMetrics(
      {
        '2xx': 100,
        '3xx': 0,
        non2xx: 0,
        errors: 0,
        timeouts: 0,
        requests: { total: 100, average: 50 },
        latency: { average: 12.3, p50: 10, p90: 18, p97_5: 25, p99: 31, max: 40 },
        statusCodeStats: { 200: { count: 100 } },
      },
      { expectedStatusCode: 200 },
    );
    expect(okMetrics.expectedStatusCount).toBe(100);
    expect(okMetrics.unexpectedStatusCount).toBe(0);
    expect(okMetrics.errorRatePct).toBe(0);

    // Autocannon reports HTTP 304 inside 3xx and non2xx, NOT 2xx.
    const notModifiedMetrics = extractMetrics(
      {
        '2xx': 0,
        '3xx': 250,
        non2xx: 250,
        errors: 0,
        timeouts: 0,
        requests: { total: 250, average: 125 },
        latency: { average: 4.1, p50: 4, p90: 6, p97_5: 9, p99: 12, max: 18 },
        statusCodeStats: { 304: { count: 250 } },
      },
      { expectedStatusCode: 304 },
    );
    expect(notModifiedMetrics.expectedStatusCount).toBe(250);
    expect(notModifiedMetrics.unexpectedStatusCount).toBe(0);
    expect(notModifiedMetrics.errorRatePct).toBe(0);

    const mixedMetrics = extractMetrics(
      {
        '2xx': 10,
        '3xx': 90,
        non2xx: 90,
        errors: 0,
        timeouts: 0,
        requests: { total: 100, average: 50 },
        latency: { average: 2, p50: 2, p90: 3, p97_5: 4, p99: 5, max: 6 },
        statusCodeStats: { 200: { count: 10 }, 304: { count: 90 } },
      },
      { expectedStatusCode: 304 },
    );
    expect(mixedMetrics.expectedStatusCount).toBe(90);
    expect(mixedMetrics.unexpectedStatusCount).toBe(10);
    expect(mixedMetrics.errorRatePct).toBe(10);
  });

  it('enforces the composite < 100 ms acceptance gate (zero errors AND latency below threshold)', () => {
    expect(TARGET_SEATMAP_LATENCY_MS).toBe(100);

    const cleanFastRuns = [
      extractMetrics(
        {
          '2xx': 100,
          non2xx: 0,
          requests: { total: 100, average: 100 },
          latency: { average: 10, p50: 9, p90: 15, p97_5: 20, p99: 28, max: 35 },
          statusCodeStats: { 200: { count: 100 } },
        },
        { expectedStatusCode: 200 },
      ),
      extractMetrics(
        {
          '2xx': 100,
          non2xx: 0,
          requests: { total: 100, average: 110 },
          latency: { average: 11, p50: 10, p90: 16, p97_5: 22, p99: 30, max: 40 },
          statusCodeStats: { 200: { count: 100 } },
        },
        { expectedStatusCode: 200 },
      ),
    ];
    const passSummary = summarizeRuns(cleanFastRuns);
    expect(passSummary.allRunsSuccessful).toBe(true);
    expect(passSummary.passesAcceptanceAtP97_5).toBe(true);
    expect(passSummary.passesAcceptanceAtP99).toBe(true);

    // Fast latency with 429/unexpected status must FAIL
    const errorFastRuns = [
      extractMetrics(
        {
          '2xx': 50,
          non2xx: 50,
          requests: { total: 100, average: 200 },
          latency: { average: 2, p50: 2, p90: 3, p97_5: 4, p99: 5, max: 6 },
          statusCodeStats: { 200: { count: 50 }, 429: { count: 50 } },
        },
        { expectedStatusCode: 200 },
      ),
    ];
    const errSummary = summarizeRuns(errorFastRuns);
    expect(errSummary.allRunsSuccessful).toBe(false);
    expect(errSummary.passesAcceptanceAtP97_5).toBe(false);
    expect(errSummary.passesAcceptanceAtP99).toBe(false);

    // Zero errors with p99 >= 100 ms must FAIL p99 gate
    const slowRuns = [
      extractMetrics(
        {
          '2xx': 100,
          non2xx: 0,
          requests: { total: 100, average: 40 },
          latency: { average: 55, p50: 50, p90: 80, p97_5: 95, p99: 105, max: 130 },
          statusCodeStats: { 200: { count: 100 } },
        },
        { expectedStatusCode: 200 },
      ),
    ];
    const slowSummary = summarizeRuns(slowRuns);
    expect(slowSummary.allRunsSuccessful).toBe(true);
    expect(slowSummary.passesAcceptanceAtP97_5).toBe(true);
    expect(slowSummary.passesAcceptanceAtP99).toBe(false);
  });

  it('builds a deterministic C01..C16 dataset with 160 seats/room, 80 showtimes, and orphan-free write targets', () => {
    const dataset = buildSeatMapDataset(new Date('2026-12-27T08:00:00.000Z'));

    expect(dataset.clusters).toHaveLength(1);
    expect(dataset.cinemas).toHaveLength(2);
    expect(dataset.rooms).toHaveLength(4);
    expect(dataset.seats).toHaveLength(640);
    expect(dataset.showtimes).toHaveLength(80);
    expect(dataset.showtimeSeats).toHaveLength(12800);
    expect(dataset.readStateCounts).toEqual({
      total: 160,
      booked: 20,
      held: 18,
      blocked: 2,
      available: 120,
    });

    // Verify COUPLE seats are paired with complete seat_group_id groups of size 2
    const coupleGroups = new Map();
    for (const seat of dataset.seats) {
      if (seat.seat_group_id) {
        coupleGroups.set(seat.seat_group_id, (coupleGroups.get(seat.seat_group_id) ?? 0) + 1);
      }
    }
    expect(coupleGroups.size).toBe(32); // 8 pairs/room * 4 rooms
    for (const count of coupleGroups.values()) {
      expect(count).toBe(2);
    }

    // Verify write-concurrency targets never leave a 1-seat orphan gap when applied together
    const room0Seats = dataset.seats
      .filter((s) => s.room_id === dataset.rooms[0].id)
      .map((s) => ({
        seatId: s.id,
        seatCode: s.seat_code,
        rowLabel: s.row_label,
        seatNumber: s.seat_number,
        positionX: s.position_x,
        positionY: s.position_y,
        physicalStatus: s.status,
        status: s.status === 'INACTIVE' ? 'BLOCKED' : 'AVAILABLE',
      }));
    const allWriteIds = [
      dataset.writeTargets.sameSeatId,
      ...dataset.writeTargets.disjointSeatPairs.flat(),
      dataset.writeTargets.idempotentSeatId,
    ];
    expect(new Set(allWriteIds).size).toBe(22);
    expect(findOrphanSeats(room0Seats, allWriteIds)).toEqual([]);
  });
});
