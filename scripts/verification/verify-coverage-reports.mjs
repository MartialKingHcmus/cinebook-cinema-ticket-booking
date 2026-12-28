import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_MIN_LINE_COVERAGE_PCT = 60;

export const REQUIRED_WORKSPACES = Object.freeze([
  { id: 'core-service', dir: 'services/core-service', group: 'service' },
  { id: 'payment-service', dir: 'services/payment-service', group: 'service' },
  { id: 'notification-service', dir: 'services/notification-service', group: 'service' },
  { id: 'web', dir: 'apps/web', group: 'frontend' },
]);

/**
 * Computes normalized line totals from either Vitest `coverage-summary.json`
 * or Istanbul `coverage-final.json` without omitting any tracked source files.
 */
export function extractLineTotals(coveragePayload, sourceFormat) {
  if (sourceFormat === 'summary') {
    const lines = coveragePayload?.total?.lines;
    if (!lines || typeof lines.pct !== 'number' || typeof lines.total !== 'number') {
      throw new Error('Malformed coverage-summary.json: missing total.lines');
    }
    return {
      totalLines: lines.total,
      coveredLines: lines.covered ?? Math.round((lines.pct / 100) * lines.total),
      pct: Number(lines.pct.toFixed(2)),
    };
  }

  let totalLines = 0;
  let coveredLines = 0;
  for (const fileCov of Object.values(coveragePayload || {})) {
    const stmtCounts = Object.values(fileCov?.s || {});
    totalLines += stmtCounts.length;
    coveredLines += stmtCounts.filter((hits) => Number(hits) > 0).length;
  }
  if (totalLines === 0) {
    throw new Error('Coverage report has 0 tracked units');
  }
  return {
    totalLines,
    coveredLines,
    pct: Number(((coveredLines / totalLines) * 100).toFixed(2)),
  };
}

/**
 * Evaluates each workspace independently against minPct (`>= 60%`) so no
 * aggregate total can mask an under-covered workspace.
 */
export function evaluateWorkspaceCoverageSummaries(
  workspaceTotalsById,
  { minPct = DEFAULT_MIN_LINE_COVERAGE_PCT } = {},
) {
  const workspaces = [];
  const failures = [];
  let servicesTotalLines = 0;
  let servicesCoveredLines = 0;

  for (const ws of REQUIRED_WORKSPACES) {
    const entry = workspaceTotalsById?.[ws.id];
    if (!entry) {
      failures.push(`${ws.id}: missing coverage report`);
      workspaces.push({ id: ws.id, group: ws.group, status: 'MISSING', pct: null });
      continue;
    }
    const passed = entry.pct >= minPct;
    if (!passed) {
      failures.push(`${ws.id}: ${entry.pct}% < ${minPct}% required`);
    }
    if (ws.group === 'service') {
      servicesTotalLines += entry.totalLines;
      servicesCoveredLines += entry.coveredLines;
    }
    workspaces.push({
      id: ws.id,
      group: ws.group,
      status: passed ? 'PASS' : 'FAIL',
      totalLines: entry.totalLines,
      coveredLines: entry.coveredLines,
      pct: entry.pct,
    });
  }

  const servicesAggregatePct =
    servicesTotalLines > 0
      ? Number(((servicesCoveredLines / servicesTotalLines) * 100).toFixed(2))
      : 0;
  if (servicesTotalLines === 0 || servicesAggregatePct < minPct) {
    failures.push(`servicesAggregate: ${servicesAggregatePct}% < ${minPct}% required`);
  }

  return {
    status: failures.length === 0 ? 'PASS' : 'FAIL',
    minPct,
    workspaces,
    servicesAggregate: {
      totalLines: servicesTotalLines,
      coveredLines: servicesCoveredLines,
      pct: servicesAggregatePct,
      passed: servicesTotalLines > 0 && servicesAggregatePct >= minPct,
    },
    failures,
  };
}

export function verifyWorkspaceCoverageDirectory(
  rootDir = process.cwd(),
  { minPct = DEFAULT_MIN_LINE_COVERAGE_PCT } = {},
) {
  const totalsById = {};
  for (const ws of REQUIRED_WORKSPACES) {
    const summaryPath = path.join(rootDir, ws.dir, 'coverage', 'coverage-summary.json');
    const finalPath = path.join(rootDir, ws.dir, 'coverage', 'coverage-final.json');
    if (existsSync(summaryPath)) {
      const data = JSON.parse(readFileSync(summaryPath, 'utf8'));
      totalsById[ws.id] = extractLineTotals(data, 'summary');
    } else if (existsSync(finalPath)) {
      const data = JSON.parse(readFileSync(finalPath, 'utf8'));
      totalsById[ws.id] = extractLineTotals(data, 'final');
    }
  }
  return evaluateWorkspaceCoverageSummaries(totalsById, { minPct });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rootArg = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const report = verifyWorkspaceCoverageDirectory(rootArg);
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'PASS') {
    process.exitCode = 1;
  }
}
