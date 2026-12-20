import { foundation, tv5 } from './repository.mjs';

// Match evidence, not completion. One branch can contribute to several tasks.
const registry = {
  'RF-02': [/soa|compose/, /^docs\/architecture\/soa/, ['RF-01']],
  'RF-03': [/use-cases|(?:notification|payment)-db/, /^docs\/(?:database|requirements)\/tv5/, []],
  'RF-04': [/contract|fixtures/, /^docs\/api-contracts\/(?:tv4-tv5|tv5)/, ['RF-03']],
  'T5-01': [
    /payment-|refund/,
    /^(?:services\/payment-service\/src\/(?:db\/migrations|modules)|apps\/web\/src\/features\/payment-result)\//,
    ['RF-04', 'T4-02'],
  ],
  'T5-02': [
    /webhook|security|payment-gateway/,
    /\/(?:service-auth\.js|webhooks\/|.*webhook_deliveries)/,
    ['RF-04', 'T5-01'],
  ],
  'T5-03': [
    /notification|mailpit/,
    /^services\/notification-service\/src\/(?:db\/(?:migrations|seeds)|modules)\//,
    ['RF-04', 'T1-01', 'T4-04'],
  ],
  'T5-04': [
    /reports/,
    /\/(?:features|modules)\/reports\//,
    ['T1-03', 'T2-04', 'T3-02', 'T4-04', 'T5-01'],
  ],
  'IN-01': [/booking-payment/, /^tests\/e2e\/.*payment/, ['T4-02', 'T5-01', 'T5-02']],
  'IN-02': [/demo-integration/, /^tests\/e2e\//, ['T1–T5']],
};

export function discover(snapshot, remote) {
  const rows = snapshot.backlog
    .split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()));
  return Object.entries(registry)
    .map(([id, [topic, matches, dependencies]]) => {
      const row = rows.find((cells) => cells[1]?.endsWith('/ ' + id));
      const valid =
        row?.length === 14 &&
        row[8] &&
        row[12] &&
        /^(TV5|Mỗi TV|Provider|TV1.*TV5|TV4.*TV5)/.test(row[2]);
      const branches = snapshot.branches.filter(
        (b) =>
          b.name !== 'test/tv5-local-validation' &&
          (topic.test(b.name) || b.files.some((file) => matches.test(file))),
      );
      const pulls = remote.pulls.filter(
        (p) =>
          p.sameRepo &&
          tv5.test(p.branch) &&
          (topic.test(p.branch) || branches.some((b) => b.name === p.branch)),
      );
      const evidence = snapshot.tree.filter(
        (path) => !path.endsWith('/.gitkeep') && matches.test(path),
      );
      const active = branches.filter((b) => b.ahead > 0);
      let status = 'BLOCKED';
      if (!valid) status = 'VERIFY_SOURCE';
      else if (row[11] === 'Done') status = 'DOCUMENTED_DONE';
      else if (pulls.some((p) => p.state === 'OPEN')) status = 'PR_OPEN';
      else if (active.length)
        status = active.every((b) => !b.upstream && b.local && !b.remote)
          ? 'LOCAL_ONLY'
          : 'EXISTING_BRANCH';
      else if (evidence.length || pulls.some((p) => p.state === 'MERGED')) status = 'PARTIAL';
      return {
        id,
        status,
        priority: valid ? row[10] : null,
        backlog: valid ? row[11] : null,
        acceptance: valid ? row[8] : null,
        dependencies,
        evidence,
        branches: branches.map((b) => b.name),
        pulls: pulls.map((p) => p.number),
      };
    })
    .sort((a, b) => (a.priority ?? 'Z').localeCompare(b.priority ?? 'Z'));
}

export function classifyFeedback(event, previous) {
  if (event.self) return 'IGNORED';
  if (event.outdated) return 'OUTDATED';
  if (previous?.version === event.version)
    return previous.status === 'NEW' ? 'SEEN' : previous.status;
  if (event.approval) return 'APPROVAL';
  if (!event.hasText && !event.changes) return 'IGNORED';
  return 'NEW';
}

export function triage(remote, seen = {}) {
  const byKey = new Map();
  const failed = [];
  const assigned = [];
  for (const pr of remote.pulls.filter((p) => p.state === 'OPEN')) {
    if (pr.assigned) assigned.push(pr.number);
    if (!pr.sameRepo || !tv5.test(pr.branch)) continue;
    if (pr.ci === 'FAIL') failed.push(pr.number);
    for (const event of pr.feedback) {
      const status = classifyFeedback(event, seen[event.key]);
      byKey.set(event.key, { ...event, pr: pr.number, status });
    }
  }
  const events = [...byKey.values()];
  const fresh = events.find((item) => item.status === 'NEW');
  const next = fresh
    ? { reason: 'REVIEW_FEEDBACK', pr: fresh.pr }
    : failed.length
      ? { reason: 'CI_FAILURE', pr: failed[0] }
      : assigned.length
        ? { reason: 'REQUESTED_REVIEW', pr: assigned[0] }
        : null;
  return { events, failed, assigned, next };
}

// Reconcile observations only. Never infer that an external write is authorized.
export function reconcile(previous, snapshot, remote) {
  const { branch, base, head, operation, dirty } = snapshot;
  const state = (status, reason, pr = null) => ({ status, reason, pr });
  if (operation || branch !== foundation || (previous && previous.branch !== branch))
    return state('BLOCKED', 'WORKTREE');
  if (remote.status !== 'OK') return state('BLOCKED', remote.status);
  const pulls = remote.pulls.filter((p) => p.branch === branch && p.sameRepo);
  if (pulls.length > 1) return state('BLOCKED', 'AMBIGUOUS_PR');
  const pr = pulls[0];
  if (pr?.byOwner === false) return state('BLOCKED', 'WRONG_AUTHOR');
  if (pr?.base !== undefined && pr.base !== 'develop') return state('BLOCKED', 'WRONG_BASE');
  if (previous?.pr && previous.pr !== pr?.number) return state('BLOCKED', 'PR_DRIFT');
  if (pr?.state === 'MERGED' && pr.head === head)
    return state('MERGED', 'VERIFY_INTEGRATION', pr.number);
  if (pr && pr.state !== 'OPEN') return state('BLOCKED', 'BRANCH_REUSED', pr.number);
  const tip = remote.heads[branch] ?? null;
  if (base !== remote.heads.develop || (previous && previous.base !== base))
    return state('BLOCKED', 'BASE_MOVED', pr?.number);
  if (
    (tip && head !== tip) ||
    (previous?.remoteHead && tip !== previous.remoteHead && tip !== head) ||
    (pr && (tip !== head || pr.head !== head))
  )
    return state('BLOCKED', 'REMOTE_MOVED', pr?.number);
  if (previous && previous.head !== head && tip !== head) return state('BLOCKED', 'RECHECK_COMMIT');
  if (dirty) return state('IN_PROGRESS', 'CHECK_DIFF', pr?.number);
  if (pr) {
    if (pr.ci === 'FAIL') return state('FAILED', 'DIAGNOSE_CI', pr.number);
    if (pr.ci !== 'PASS') return state('WAITING_CI', 'VERIFY_CHECKS', pr.number);
    if (pr.feedback.some((event) => event.changes && !event.outdated && !event.self))
      return state('CHANGES_REQUESTED', 'REVIEW_FEEDBACK', pr.number);
    return state('WAITING_REVIEW', 'HUMAN_REVIEW', pr.number);
  }
  if (tip === head) return state('READY_FOR_PR', 'VERIFY_PR_ABSENT');
  return head === base ? state('DISCOVERED', 'PLAN') : state('IMPLEMENTED', 'VALIDATE_COMMIT');
}
