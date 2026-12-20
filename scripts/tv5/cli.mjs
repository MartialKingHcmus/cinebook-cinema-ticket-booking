import { parseArgs } from 'node:util';
import {
  workspace,
  foundation,
  inspect,
  validate,
  prerequisites,
  reviewScope,
  tv5,
} from './repository.mjs';
import { offline, readGitHub } from './github.mjs';
import { discover, reconcile, triage } from './planner.mjs';
import { acquire, charge, limit, load, save, start, storage } from './state.mjs';

function argumentsForRun() {
  return parseArgs({
    allowPositionals: true,
    options: {
      github: { type: 'boolean' },
      demo: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      login: { type: 'string' },
      tasks: { type: 'string' },
      sessionMinutes: { type: 'string' },
      taskMinutes: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
}
const commands = ['audit', 'plan', 'review', 'validate', 'dry-run', 'status', 'pause', 'resume'];
const emit = (result) => console.log(JSON.stringify(result, null, 2));

function options(command, positionals, values) {
  if (positionals.length !== 1 || !commands.includes(command)) throw new Error('UNAVAILABLE');
  if (
    (values.demo && values.github) ||
    (values.login && !values.github) ||
    (values.github && ['pause', 'status', 'validate'].includes(command)) ||
    (values.demo && !['dry-run', 'pause', 'resume', 'status'].includes(command))
  )
    throw new Error('BAD_OPTIONS');
  const limits = {};
  for (const key of ['tasks', 'sessionMinutes', 'taskMinutes']) {
    if (values[key] === undefined) continue;
    if (command !== 'dry-run' || !/^\d+$/.test(values[key]) || !Number.isSafeInteger(+values[key]))
      throw new Error('INVALID_LIMIT');
    limits[key] = Number(values[key]);
  }
  return limits;
}

function report(command, snapshot, remote, seen) {
  const git = { ...snapshot };
  delete git.tree;
  delete git.backlog;
  const tasks = discover(snapshot, remote);
  const review = triage(remote, seen);
  const pulls = remote.pulls.map(({ feedback: _feedback, ...pr }) => pr);
  const summary = {
    mode: 'DRY_RUN',
    github: remote.status,
    issues: remote.issues,
    pulls,
    review,
    queue: 'BLOCKED',
    reason: 'BUSINESS_DISABLED',
    prerequisites: prerequisites(process.env),
    apiCost: 'UNKNOWN',
  };
  if (command === 'audit') return { ...summary, git };
  if (command === 'review') return summary;
  return { ...summary, tasks };
}

async function run() {
  const { positionals, values } = argumentsForRun();
  const [command] = positionals;
  if (values.help || !command)
    return emit({ commands, unavailable: ['develop', 'fix', 'publish'] });
  const limits = options(command, positionals, values);
  const work = workspace(process.cwd());
  if (command === 'validate') {
    const result = validate(work);
    if (!result.ok) process.exitCode = 2;
    return emit(result);
  }
  const writing = ['dry-run', 'pause', 'resume'].includes(command);
  const root = storage(work.common, writing);
  const release = writing ? acquire(root) : () => {};
  try {
    const { state: old, recovered } = load(root, values.demo);
    if (command === 'status') return emit({ state: old, recovered, demo: Boolean(values.demo) });
    if (old && Object.keys(limits).length) throw new Error('LIMITS_ALREADY_SET');
    let now = Date.now();
    const state = old ?? start(now, limits);
    const checkpoint = () => {
      state.updated = Math.max(state.updated, Date.now());
      save(root, state, values.demo);
    };
    if (command === 'pause') {
      state.paused = true;
      checkpoint();
      return emit({ status: 'PAUSED' });
    }
    if (command === 'resume' && !old) throw new Error('NO_CHECKPOINT');
    if (writing && !values.demo && work.branch !== foundation) throw new Error('WRONG_BRANCH');
    if (writing && state.paused && command !== 'resume') throw new Error('PAUSED');
    const stop = (reason) => {
      state.paused = true;
      checkpoint();
      process.exitCode = 2;
      emit({ status: 'PAUSED', reason, budget: state.budget });
    };
    if (writing) {
      const reason = limit(state, state.current ? 'resume' : 'tasks', now);
      if (reason) return stop(reason);
      state.paused = false;
      if (!state.current) {
        charge(state, 'tasks', now);
        state.current = {
          branch: foundation,
          head: work.head,
          base: work.base,
          started: now,
          status: 'DISCOVERED',
          remoteHead: null,
          pr: null,
        };
      }
      checkpoint();
    }
    const snapshot = inspect(work);
    const remote = values.github ? await readGitHub(values.login) : offline;
    const output = report(command, snapshot, remote, state.seen);
    if (command === 'review') {
      for (const pr of output.pulls) {
        if (pr.state === 'OPEN' && (pr.assigned || tv5.test(pr.branch))) {
          pr.scope = reviewScope(work.git, pr);
        }
      }
    }
    if (values.github && remote.status !== 'OK') process.exitCode = 2;
    if (!writing) return emit(output);
    now = Date.now();
    const expired = limit(state, 'resume', now);
    if (expired) return stop(expired);
    const latest = workspace(work.cwd);
    if (
      latest.head !== work.head ||
      latest.branch !== work.branch ||
      latest.base !== work.base ||
      latest.operation
    )
      return stop('WORKTREE_CHANGED');
    const task = state.current;
    const result = values.demo
      ? { status: 'SIMULATED', reason: task.status === 'SIMULATED' ? 'RESUMED' : 'SIMULATE_AUDIT' }
      : reconcile(task, snapshot, remote);
    if (values.github && remote.status !== 'OK') charge(state, 'failures', now);
    else if (remote.status === 'OK') state.budget.failures = 0;
    if (values.demo || result.status !== 'BLOCKED') {
      task.pr = result.pr ?? task.pr;
      task.remoteHead = remote.heads[work.branch] ?? task.remoteHead;
      task.head = work.head;
      task.base = work.base;
    }
    task.status = result.status;
    for (const event of output.review.events) {
      if (event.status !== 'SEEN')
        state.seen[event.key] = { version: event.version, status: event.status };
    }
    if (limit(state, 'resume', now)) return stop('FAILURES');
    checkpoint();
    emit({
      ...output,
      id: values.demo ? 'SIM-01' : 'TV5-AUTOMATION',
      recovered,
      result,
      budget: state.budget,
    });
  } finally {
    release();
  }
}

run().catch((error) => {
  // Child-process errors and HTTP errors may contain untrusted input.
  const code = /^[A-Z_]{2,40}$/.test(error.message) ? error.message : 'CHECK_FAILED';
  console.error(JSON.stringify({ status: 'BLOCKED', code }));
  process.exitCode = 2;
});
