import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { foundation, repo, sha } from './repository.mjs';

const nonNegative = (n) => Number.isSafeInteger(n) && n >= 0;
const optional = (n) => n === null || nonNegative(n);
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const exactly = (value, keys) => record(value) && Object.keys(value).sort().join(' ') === keys;
const defaults = {
  tasks: null,
  sessionMinutes: null,
  taskMinutes: null,
  ciRetries: 2,
  reviewRounds: 3,
  failures: 3,
};

export function start(now, limits = {}) {
  return {
    schemaVersion: 1,
    repo,
    mode: 'DRY_RUN',
    started: now,
    updated: now,
    paused: false,
    current: null,
    limits: { ...defaults, ...limits },
    budget: { tasks: 0, ciRetries: 0, reviewRounds: 0, failures: 0 },
    seen: {},
  };
}

export function limit(state, action, now) {
  const { budget, limits, started, current } = state;
  if (action === 'paidApi') return 'API_BUDGET_UNKNOWN';
  if (now < started || now < state.updated) return 'CLOCK';
  if (limits.sessionMinutes !== null && now - started >= limits.sessionMinutes * 60000)
    return 'SESSION_TIME';
  if (current && limits.taskMinutes !== null && now - current.started >= limits.taskMinutes * 60000)
    return 'TASK_TIME';
  if (budget.failures >= limits.failures) return 'FAILURES';
  if (action === 'tasks' && current) return 'ACTIVE_TASK';
  if (
    ['tasks', 'reviewRounds', 'ciRetries'].includes(action) &&
    limits[action] !== null &&
    budget[action] >= limits[action]
  )
    return action;
  return null;
}

export function charge(state, action, now) {
  if (!Object.hasOwn(state.budget, action)) throw new Error('BAD_COUNTER');
  const blocked = limit(state, action, now);
  if (blocked) throw new Error('LIMIT_' + blocked);
  state.budget[action]++;
}

const feedbackStates = [
  'NEW',
  'VALID',
  'INVALID',
  'ALREADY_FIXED',
  'OUTDATED',
  'NEEDS_CLARIFICATION',
  'BLOCKED',
  'FIXED',
  'VERIFIED',
  'REPORTED',
  'APPROVAL',
  'IGNORED',
];
const stages = [
  'DISCOVERED',
  'IN_PROGRESS',
  'IMPLEMENTED',
  'READY_FOR_PR',
  'WAITING_CI',
  'WAITING_REVIEW',
  'BLOCKED',
  'MERGED',
  'FAILED',
  'CHANGES_REQUESTED',
  'SIMULATED',
];

function validTask(task) {
  return (
    task === null ||
    (exactly(task, 'base branch head pr remoteHead started status') &&
      task.branch === foundation &&
      sha.test(task.base) &&
      sha.test(task.head) &&
      (task.remoteHead === null || sha.test(task.remoteHead)) &&
      optional(task.pr) &&
      nonNegative(task.started) &&
      stages.includes(task.status))
  );
}

function verify(data) {
  if (data?.schemaVersion !== 1 || data.repo !== repo || data.mode !== 'DRY_RUN')
    throw new Error('INCOMPATIBLE_STATE');
  if (
    !exactly(data, 'budget current limits mode paused repo schemaVersion seen started updated') ||
    typeof data.paused !== 'boolean' ||
    !nonNegative(data.started) ||
    !nonNegative(data.updated) ||
    !validTask(data.current) ||
    !exactly(data.limits, 'ciRetries failures reviewRounds sessionMinutes taskMinutes tasks') ||
    !Object.keys(defaults).every((key) =>
      defaults[key] === null
        ? optional(data.limits[key])
        : nonNegative(data.limits[key]) && data.limits[key] <= defaults[key],
    ) ||
    !exactly(data.budget, 'ciRetries failures reviewRounds tasks') ||
    !Object.values(data.budget).every(nonNegative) ||
    !record(data.seen) ||
    !Object.entries(data.seen).every(
      ([key, entry]) =>
        /^\d+\/(review|line|issue)\/\d+$/.test(key) &&
        exactly(entry, 'status version') &&
        feedbackStates.includes(entry.status) &&
        /^[0-9a-f]{64}$/.test(entry.version),
    )
  ) {
    throw new Error('INVALID_STATE');
  }
  return data;
}

// The path is fixed under Git's common directory, even from a linked worktree.
export function storage(common, create = true) {
  const root = join(common, 'cinebook-tv5');
  if (!create && !lstatSync(root, { throwIfNoEntry: false })) return root;
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (!lstatSync(root).isDirectory()) throw new Error('UNSAFE_DIRECTORY');
  return root;
}

function read(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > 4 * 1024 * 1024)
    throw new Error('UNSAFE_FILE');
  return readFileSync(path, 'utf8');
}

function writeTemporary(root, data) {
  const file = join(root, randomUUID() + '.tmp');
  const handle = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(handle, data);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  return file;
}

const filename = (demo) => (demo ? 'demo.json' : 'checkpoint.json');

export function load(root, demo = false) {
  const path = join(root, filename(demo));
  const raw = read(path);
  if (raw !== null) {
    try {
      return { state: verify(JSON.parse(raw)), recovered: false };
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.message !== 'INVALID_STATE') throw error;
    }
  }
  const backup = read(path + '.bak');
  if (backup !== null) {
    try {
      return { state: verify(JSON.parse(backup)), recovered: true };
    } catch {
      throw new Error('BAD_BACKUP');
    }
  }
  if (raw !== null) throw new Error('CORRUPT_STATE');
  return { state: null, recovered: false };
}

export function save(root, state, demo = false) {
  const path = join(root, filename(demo));
  const body = JSON.stringify(verify(state), null, 2) + '\n';
  for (const file of [path, path + '.bak']) {
    read(file);
    renameSync(writeTemporary(root, body), file);
  }
}

const host = createHash('sha256').update(hostname()).digest('hex');
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

export function acquire(root, now = Date.now()) {
  const path = join(root, 'writer.lock');
  const lease = {
    owner: 'TV5',
    host,
    run: randomUUID(),
    pid: process.pid,
    started: now,
    expires: now + 15 * 60000,
  };
  const file = writeTemporary(root, JSON.stringify(lease));
  try {
    try {
      linkSync(file, path);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Serialize takeovers and recheck the incumbent inside the critical section.
      const guard = join(root, 'recovery.lock');
      try {
        closeSync(openSync(guard, 'wx', 0o600));
      } catch {
        throw new Error('LOCKED');
      }
      try {
        const old = JSON.parse(read(path));
        if (
          old?.owner !== 'TV5' ||
          old.host !== host ||
          !nonNegative(old.expires) ||
          old.expires > now ||
          !nonNegative(old.pid) ||
          old.pid === 0 ||
          alive(old.pid)
        )
          throw new Error('LOCKED');
        unlinkSync(path);
        linkSync(file, path);
      } finally {
        unlinkSync(guard);
      }
    }
  } finally {
    unlinkSync(file);
  }
  return () => {
    if (JSON.parse(read(path))?.run !== lease.run) throw new Error('LOCK_LOST');
    unlinkSync(path);
  };
}
