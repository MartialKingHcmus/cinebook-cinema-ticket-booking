import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFeedback, discover, reconcile, triage } from '../planner.mjs';
import { foundation } from '../repository.mjs';
import { offline } from '../github.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const other = 'c'.repeat(40);
const snapshot = { branch: foundation, base, head, dirty: 0, operation: false };
const previous = { branch: foundation, base, head, pr: null, remoteHead: null };
const pr = {
  number: 7,
  branch: foundation,
  sameRepo: true,
  base: 'develop',
  head,
  ci: 'PASS',
  state: 'OPEN',
  feedback: [],
};
const online = { status: 'OK', heads: { develop: base, [foundation]: head }, pulls: [pr] };
const row =
  '| TV5 / T5-01 | TV5 | Payment | target | scope | RF-04, T4-02 | facts | validate | tests | P1 | Todo | 05 |';
const gateway = { name: 'feat/tv5-payment-gateway', local: head, ahead: 1, files: [] };
const source = { backlog: row, branches: [], tree: [] };
const payment = (data, github = offline) =>
  discover(data, github).find((task) => task.id === 'T5-01');

test('dependencies and missing approval block implementation despite backlog Todo', () => {
  assert.equal(payment(source).status, 'BLOCKED');
  assert.deepEqual(payment(source).dependencies, ['RF-04', 'T4-02']);
  assert.equal(
    payment({ ...source, backlog: row.replace('TV5 |', 'TV4 |') }).status,
    'VERIFY_SOURCE',
  );
  assert.ok(
    !discover({ ...source, backlog: row.replace('T5-01', 'T4-01') }, offline).some(
      (task) => task.id === 'T4-01',
    ),
  );
});

test('Done is reported as documented, while partial code, open PR and local branch are separate signals', () => {
  assert.equal(
    payment({ ...source, backlog: row.replace('Todo', 'Done') }).status,
    'DOCUMENTED_DONE',
  );
  const path = 'services/payment-service/src/modules/payments/';
  assert.equal(payment({ ...source, tree: [path + '.gitkeep'] }).status, 'BLOCKED');
  assert.equal(payment({ ...source, tree: [path + 'service.js'] }).status, 'PARTIAL');
  assert.equal(payment({ ...source, branches: [gateway] }).status, 'LOCAL_ONLY');
  assert.equal(
    payment({ ...source, branches: [{ ...gateway, upstream: 'origin/' + gateway.name }] }).status,
    'EXISTING_BRANCH',
  );
  const remote = { ...online, pulls: [{ ...pr, branch: gateway.name }] };
  assert.equal(payment(source, remote).status, 'PR_OPEN');
  remote.pulls[0].state = 'MERGED';
  assert.equal(payment(source, remote).status, 'PARTIAL');
  const aggregate = { ...gateway, name: 'test/tv5-local-validation', files: [path + 'service.js'] };
  assert.deepEqual(payment({ ...source, branches: [aggregate] }).branches, []);
});

test('new, duplicate, old, invalid, handled, edited and self feedback', () => {
  const item = { key: '7/line/4', version: 'first', hasText: true };
  assert.equal(classifyFeedback(item), 'NEW');
  for (const status of ['INVALID', 'ALREADY_FIXED', 'VERIFIED', 'FIXED', 'REPORTED']) {
    const seen = { version: 'first', status };
    assert.equal(classifyFeedback(item, seen), status);
    assert.equal(classifyFeedback({ ...item, version: 'second' }, seen), 'NEW');
  }
  assert.equal(classifyFeedback(item, { version: 'first', status: 'NEW' }), 'SEEN');
  assert.equal(classifyFeedback({ ...item, outdated: true }), 'OUTDATED');
  assert.equal(classifyFeedback({ ...item, self: true }), 'IGNORED');
  assert.equal(classifyFeedback({ ...item, hasText: false }), 'IGNORED');
  const remote = {
    pulls: [
      { ...pr, feedback: [item], ci: 'FAIL' },
      { ...pr, assigned: true, number: 8, branch: 'feat/tv1-auth' },
    ],
  };
  assert.deepEqual(triage(remote).next, { reason: 'REVIEW_FEEDBACK', pr: 7 });
  assert.deepEqual(triage(remote, { [item.key]: { version: 'first', status: 'NEW' } }).next, {
    reason: 'CI_FAILURE',
    pr: 7,
  });
  assert.deepEqual(triage({ pulls: remote.pulls.slice(1) }).next, {
    reason: 'REQUESTED_REVIEW',
    pr: 8,
  });
});

test('interruption after commit, push or PR opening resumes at observed step', () => {
  const absent = { ...online, pulls: [], heads: { develop: base } };
  assert.equal(reconcile(null, snapshot, absent).reason, 'VALIDATE_COMMIT');
  assert.equal(reconcile({ ...previous, head: base }, snapshot, absent).reason, 'RECHECK_COMMIT');
  assert.equal(reconcile(previous, snapshot, { ...online, pulls: [] }).reason, 'VERIFY_PR_ABSENT');
  assert.deepEqual(reconcile(previous, snapshot, online), {
    status: 'WAITING_REVIEW',
    reason: 'HUMAN_REVIEW',
    pr: 7,
  });
  const merged = { ...online, pulls: [{ ...pr, state: 'MERGED' }], heads: { develop: other } };
  assert.equal(reconcile({ ...previous, pr: 7 }, snapshot, merged).status, 'MERGED');
});

test('reject missing branch, stale HEAD, concurrent push, conflicting PR or wrong base', () => {
  const check = (remote, old = previous, local = snapshot) =>
    assert.equal(reconcile(old, local, remote).status, 'BLOCKED');
  check(offline);
  check(online, previous, { ...snapshot, branch: 'develop' });
  check(online, previous, { ...snapshot, operation: true });
  check(online, { ...previous, pr: 99 });
  check({ ...online, heads: { develop: base } });
  check({ ...online, heads: { develop: base, [foundation]: other } });
  check({ ...online, heads: { ...online.heads, develop: other } });
  check({ ...online, pulls: [pr, pr] });
  check({ ...online, pulls: [{ ...pr, byOwner: false }] });
  check({ ...online, pulls: [{ ...pr, base: 'main' }] });
  check({ ...online, pulls: [{ ...pr, state: 'CLOSED' }] });
  check({ ...online, pulls: [{ ...pr, head: other }] });
});

test('missing CI and failures can never be counted as a successful review', () => {
  for (const [ci, stage] of [
    ['UNKNOWN', 'WAITING_CI'],
    ['PENDING', 'WAITING_CI'],
    ['FAIL', 'FAILED'],
  ])
    assert.equal(
      reconcile(previous, snapshot, { ...online, pulls: [{ ...pr, ci }] }).status,
      stage,
    );
  assert.equal(
    reconcile(previous, snapshot, { ...online, pulls: [{ ...pr, feedback: [{ changes: true }] }] })
      .status,
    'CHANGES_REQUESTED',
  );
});
