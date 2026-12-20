import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export const repo = 'MartialKingHcmus/cinebook-cinema-ticket-booking';
export const foundation = 'chore/tv5-automation-foundation';
export const tv5 = /^(?:chore|docs|test|feat|fix|refactor|hotfix)\/tv5-[a-z0-9-]+$/;
export const sha = /^[a-f0-9]{40}$/;
const origins = ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].flatMap(
  (prefix) => [prefix + repo, prefix + repo + '.git'],
);

function gitReader(cwd) {
  // No GitHub credentials, alternate index, GIT_DIR, user-supplied flags or shell.
  const { PATH, SystemRoot, HOME, USERPROFILE, TEMP, TMP } = process.env;
  return (...args) =>
    execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      cwd,
      env: { PATH, SystemRoot, HOME, USERPROFILE, TEMP, TMP, GIT_TERMINAL_PROMPT: '0' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      timeout: 15000,
    }).trimEnd();
}

export function workspace(cwd) {
  const git = gitReader(cwd);
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== realpathSync(cwd)) {
    throw new Error('RUN_AT_ROOT');
  }
  for (const flags of [[], ['--push']]) {
    if (!origins.includes(git('remote', 'get-url', ...flags, '--all', 'origin'))) {
      throw new Error('WRONG_ORIGIN');
    }
  }
  const common = realpathSync(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
  const branch = git('branch', '--show-current');
  const head = git('rev-parse', '--verify', 'HEAD^{commit}');
  const base = git('rev-parse', '--verify', 'refs/remotes/origin/develop^{commit}');
  const gitDir = git('rev-parse', '--absolute-git-dir');
  const operation = [
    'MERGE_HEAD',
    'REBASE_HEAD',
    'rebase-apply',
    'rebase-merge',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'sequencer',
  ].some((key) => existsSync(join(gitDir, key)));
  return { git, cwd, common, branch, head, base, operation };
}

const paths = (value) => value.split('\0').filter(Boolean);
const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];

// Read committed trees only. Never checkout or execute an assigned PR.
export function reviewScope(git, pr) {
  if (
    !pr.sameRepo ||
    !['develop', 'main'].includes(pr.base) ||
    !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(pr.branch) ||
    !sha.test(pr.head)
  )
    return { status: 'MANUAL_REVIEW' };
  try {
    const ref = (name) => git('rev-parse', '--verify', 'refs/remotes/origin/' + name + '^{commit}');
    if (ref(pr.branch) !== pr.head) return { status: 'FETCH_REQUIRED' };
    const base = ref(pr.base);
    const files = paths(git(...diff, '--name-only', '-z', base + '...' + pr.head));
    return {
      status: 'INSPECT_DIFF',
      base,
      files,
      tests: files.filter((file) => /\.(test|spec)\.[cm]?jsx?$/.test(file)),
      shared: files.filter((file) =>
        /^(?:\.github\/|packages\/contracts\/|docs\/api-contracts\/|[^/]+$)|\/src\/app\.js$/.test(
          file,
        ),
      ),
      migrations: files.filter((file) => file.includes('/db/migrations/')),
    };
  } catch {
    return { status: 'FETCH_REQUIRED' };
  }
}

export function inspect({ git, base, head, branch, operation }) {
  const refs = new Map();
  const list = git(
    'for-each-ref',
    '--format=%(refname) %(objectname) %(upstream:short)',
    'refs/heads',
    'refs/remotes/origin',
  );
  for (const line of list.split('\n')) {
    const [ref, oid, upstream] = line.split(' ');
    const name = ref.replace(/^refs\/(heads|remotes\/origin)\//, '');
    if (!tv5.test(name)) continue;
    const row = refs.get(name) ?? { name, local: null, remote: null, upstream: null };
    if (ref.startsWith('refs/heads/')) {
      row.local = oid;
      row.upstream = upstream || null;
    } else row.remote = oid;
    refs.set(name, row);
  }
  const worktrees = git('worktree', 'list', '--porcelain').split('\n');
  const branches = [...refs.values()].map((row) => {
    const tip = row.local ?? row.remote;
    const [behind, ahead] = git('rev-list', '--left-right', '--count', base + '...' + tip)
      .split(/\s+/)
      .map(Number);
    const fork = git('merge-base', base, tip);
    const files = ahead ? paths(git(...diff, '--name-only', '-z', fork, tip)) : [];
    return {
      ...row,
      fork,
      ahead,
      behind,
      files,
      tests: files.filter((file) => /\.(test|spec)\.[cm]?jsx?$/.test(file)),
      checkedOut: worktrees.includes('branch refs/heads/' + row.name),
    };
  });
  const status = paths(
    git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'),
  );
  return {
    base,
    head,
    branch,
    operation,
    branches,
    dirty: status.length,
    staged: status.filter((entry) => ![' ', '?'].includes(entry[0])).length,
    untracked: status.filter((entry) => entry.startsWith('??')).length,
    tree: paths(
      git(
        'ls-tree',
        '-r',
        '-z',
        '--name-only',
        base,
        '--',
        'services',
        'apps/web/src/features',
        'docs',
      ),
    ),
    backlog: git('show', base + ':docs/implementation-backlog.md'),
  };
}

// A narrow check for the foundation PR. This is never permission to publish.
export function allowed(path) {
  return /^scripts\/tv5\/(?:README\.md|(?:cli|repository|planner|github|state)\.mjs|tests\/[a-z-]+\.test\.mjs)$/.test(
    path,
  );
}

export function prerequisites(env) {
  const databases = ['CORE', 'PAYMENT', 'NOTIFICATION'].every((name) =>
    Object.hasOwn(env, name + '_TEST_DATABASE_URL'),
  );
  return {
    database: databases ? 'NEEDS_TEST_DB_VALIDATE' : 'BLOCKED',
    codex: 'UNAVAILABLE',
    publish: 'UNAVAILABLE',
  };
}

export function validate({ git, cwd, head, base, branch, operation }) {
  const reasons = [];
  if (branch !== foundation || operation) reasons.push('BRANCH_OR_OPERATION');
  if (git('merge-base', base, head) !== base) reasons.push('BASE_MOVED');
  const history = git(
    'log',
    '-m',
    '--format=',
    '--name-only',
    '-z',
    '--no-renames',
    base + '..' + head,
  );
  const files = [
    ...new Set([
      ...paths(history),
      ...paths(git(...diff, '--name-only', '-z', base)),
      ...paths(git(...diff, '--cached', '--name-only', '-z', base)),
      ...paths(git('ls-files', '--others', '--exclude-standard', '-z')),
    ]),
  ];
  if (!files.length) reasons.push('EMPTY');
  if (files.some((file) => !allowed(file))) reasons.push('OUT_OF_SCOPE');
  else {
    for (const dir of ['scripts', 'scripts/tv5', 'scripts/tv5/tests']) {
      if (lstatSync(join(cwd, dir), { throwIfNoEntry: false })?.isSymbolicLink())
        reasons.push('LINK');
    }
    if (
      !reasons.includes('LINK') &&
      files.some((file) => !lstatSync(join(cwd, file), { throwIfNoEntry: false })?.isFile())
    )
      reasons.push('NOT_REGULAR');
    if (
      git('ls-files', '--stage', '--', 'scripts/tv5')
        .split('\n')
        .some((line) => line && !line.startsWith('100644 '))
    )
      reasons.push('INDEX_MODE');
  }
  try {
    git(...diff, '--check', base);
    git(...diff, '--cached', '--check', base);
  } catch {
    reasons.push('DIFF_CHECK');
  }
  return { check: 'SCOPE_AND_DIFF', head, base, files: files.length, reasons, ok: !reasons.length };
}
