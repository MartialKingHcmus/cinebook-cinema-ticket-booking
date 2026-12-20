import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { acquire, charge, limit, load, save, start, storage } from '../state.mjs';
import { foundation } from '../repository.mjs';

function temp(t) {
  const base = resolve(tmpdir());
  const dir = mkdtempSync(join(base, 'tv5-state-'));
  t.after(() => {
    assert.equal(dirname(dir), base);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const task = {
  branch: foundation,
  started: 10,
  head: 'a'.repeat(40),
  base: 'b'.repeat(40),
  status: 'IN_PROGRESS',
  remoteHead: null,
  pr: null,
};

test('atomic save, load, backup recovery, demo isolation and no silent reset', (t) => {
  const root = storage(temp(t));
  assert.equal(load(root).state, null);
  const state = start(1);
  state.current = task;
  charge(state, 'ciRetries', 20);
  save(root, state);
  assert.deepEqual(load(root), { state, recovered: false });
  assert.equal(load(root, true).state, null);
  writeFileSync(join(root, 'checkpoint.json'), '{');
  assert.deepEqual(load(root), { state, recovered: true });
  writeFileSync(join(root, 'checkpoint.json.bak'), '!');
  assert.throws(() => load(root), /BAD_BACKUP/);
});

test('reject incompatible version, wrong repository, unapproved mode and invalid state', (t) => {
  const root = storage(temp(t));
  save(root, start(0));
  for (const patch of [{ schemaVersion: 2 }, { repo: 'another' }, { mode: 'PUBLISH' }]) {
    writeFileSync(join(root, 'checkpoint.json'), JSON.stringify({ ...start(0), ...patch }));
    assert.throws(() => load(root), /INCOMPATIBLE_STATE/);
  }
  assert.throws(() => save(root, { ...start(0), payload: 'blocked' }), /INVALID_STATE/);
  assert.throws(() => save(root, start(0, { ciRetries: 20 })), /INVALID_STATE/);
  assert.throws(
    () => save(root, { ...start(0), current: { ...task, branch: 'main' } }),
    /INVALID_STATE/,
  );
});

test('do not follow a redirected state directory or a non-regular checkpoint', (t) => {
  const dir = temp(t);
  const outside = temp(t);
  symlinkSync(outside, join(dir, 'cinebook-tv5'), 'junction');
  assert.throws(() => storage(dir), /UNSAFE_DIRECTORY/);
  const root = storage(temp(t));
  symlinkSync(outside, join(root, 'checkpoint.json'), 'junction');
  assert.throws(() => save(root, start(0)), /UNSAFE_FILE/);
});

test('a single writer across tasks and branches, even after expiry while alive', (t) => {
  const root = storage(temp(t));
  const done = acquire(root, 1);
  assert.throws(() => acquire(root, 2), /LOCKED/);
  assert.throws(() => acquire(root, 999999), /LOCKED/);
  done();
  acquire(root)();
});

test('reclaim only an expired local lease of a dead process', (t) => {
  const root = storage(temp(t));
  const lock = join(root, 'writer.lock');
  const release = acquire(root, 1);
  const lease = JSON.parse(readFileSync(lock, 'utf8'));
  const dead = { ...lease, pid: 2147483647 };
  writeFileSync(lock, JSON.stringify(dead));
  assert.throws(() => acquire(root, 10), /LOCKED/);
  writeFileSync(lock, JSON.stringify({ ...dead, host: 'different' }));
  assert.throws(() => acquire(root, 999999), /LOCKED/);
  writeFileSync(lock, JSON.stringify(dead));
  const current = acquire(root, 999999);
  assert.throws(release, /LOCK_LOST/);
  current();
});

test('no default task/time cap, finite boundaries, only one active task and no unknown API spend', () => {
  const open = start(0);
  assert.equal(limit(open, 'tasks', Date.now()), null);
  assert.equal(limit(open, 'paidApi', 10), 'API_BUDGET_UNKNOWN');
  const state = start(1, { tasks: 1, sessionMinutes: 2, taskMinutes: 1 });
  charge(state, 'tasks', 10);
  assert.equal(limit(state, 'tasks', 11), 'tasks');
  state.current = task;
  assert.equal(limit(state, 'tasks', 11), 'ACTIVE_TASK');
  assert.equal(limit(state, 'resume', 60009), null);
  assert.equal(limit(state, 'resume', 60010), 'TASK_TIME');
  assert.equal(limit(state, 'resume', 120001), 'SESSION_TIME');
  assert.equal(limit(state, 'resume', 0), 'CLOCK');
});

test('retry, review and failure budgets survive reopening', (t) => {
  const root = storage(temp(t));
  const initial = start(0);
  charge(initial, 'ciRetries', 1);
  charge(initial, 'reviewRounds', 1);
  save(root, initial);
  const { state } = load(root);
  charge(state, 'ciRetries', 2);
  assert.throws(() => charge(state, 'ciRetries', 3), /LIMIT_ciRetries/);
  for (let i = 0; i < 2; i++) charge(state, 'reviewRounds', 3);
  assert.throws(() => charge(state, 'reviewRounds', 4), /LIMIT_reviewRounds/);
  for (let i = 0; i < 3; i++) charge(state, 'failures', 5);
  assert.equal(limit(state, 'resume', 5), 'FAILURES');
  assert.throws(() => charge(state, 'push', 6), /BAD_COUNTER/);
});
