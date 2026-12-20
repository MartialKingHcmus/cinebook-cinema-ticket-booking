import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowed, foundation, prerequisites, repo, reviewScope } from '../repository.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));

function fixture(t) {
  const root = resolve(tmpdir());
  const cwd = mkdtempSync(join(root, 'tv5-cli-'));
  t.after(() => {
    assert.equal(dirname(cwd), root);
    rmSync(cwd, { recursive: true, force: true });
  });
  const { PATH, SystemRoot, TEMP, TMP } = process.env;
  const options = {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
    env: {
      PATH,
      SystemRoot,
      TEMP,
      TMP,
      HOME: cwd,
      USERPROFILE: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
  };
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      options,
    ).trim();
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], options);
    assert.equal(result.error, undefined);
    return { ...JSON.parse(result.stdout || result.stderr), exit: result.status };
  };
  git('init', '--quiet', '-b', foundation);
  git('remote', 'add', 'origin', 'https://github.com/' + repo + '.git');
  mkdirSync(join(cwd, 'docs'));
  writeFileSync(join(cwd, 'docs', 'implementation-backlog.md'), '# Fixture\n');
  git('add', '--', 'docs/implementation-backlog.md');
  git('commit', '-qm', 'test: create a synthetic baseline');
  git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
  return { cwd, git, run };
}

test('CLI inspects a real Git fixture, selects the simulated task, pauses and resumes without restaging', (t) => {
  const { cwd, git, run } = fixture(t);
  const dir = join(cwd, '.git', 'cinebook-tv5');
  git('rm', '--cached', 'docs/implementation-backlog.md');
  writeFileSync(join(cwd, '.env'), 'never-read-this\n');
  const before = git('status', '--porcelain');
  const head = git('rev-parse', 'HEAD');
  const audit = run('audit');
  assert.equal(audit.git.staged, 1);
  assert.equal(audit.git.untracked, 2);
  assert.equal(JSON.stringify(audit).includes('never-read-this'), false);
  assert.equal(existsSync(dir), false);
  assert.equal(run('dry-run', '--demo', '--tasks', '1').result.status, 'SIMULATED');
  assert.equal(run('pause', '--demo').status, 'PAUSED');
  assert.equal(run('dry-run', '--demo').exit, 2);
  assert.equal(run('resume', '--demo').result.reason, 'RESUMED');
  assert.equal(run('status', '--demo').state.budget.tasks, 1);
  assert.equal(existsSync(join(dir, 'checkpoint.json')), false);
  assert.equal(readFileSync(join(cwd, '.env'), 'utf8'), 'never-read-this\n');
  assert.equal(git('status', '--porcelain'), before);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('CLI rejects forbidden modes, exhausted limits and wrong push identity', (t) => {
  const { run, git } = fixture(t);
  for (const verb of ['develop', 'fix', 'publish', 'approve', 'merge'])
    assert.equal(run(verb).exit, 2);
  assert.equal(run('plan', '--push').exit, 2);
  assert.equal(run('review', '--dry-run').github, 'OFFLINE');
  assert.equal(run('dry-run', '--demo', '--github').exit, 2);
  assert.equal(run('resume').exit, 2);
  assert.equal(run('dry-run', '--tasks', '0').status, 'PAUSED');
  assert.equal(run('resume').status, 'PAUSED');
  git('remote', 'set-url', '--push', 'origin', 'https://example.invalid/unrelated');
  assert.equal(run('audit').exit, 2);
});

test('validation checks history, index and untracked files independently', (t) => {
  const { run, git, cwd } = fixture(t);
  assert.deepEqual(run('validate').reasons, ['EMPTY']);
  mkdirSync(join(cwd, 'scripts', 'tv5'), { recursive: true });
  writeFileSync(join(cwd, 'scripts', 'tv5', 'README.md'), 'Safe\n');
  assert.equal(run('validate').ok, true);
  git('add', '--', 'scripts/tv5/README.md');
  git('commit', '-qm', 'test: synthetic allowed change');
  assert.equal(run('validate').ok, true);
  git('update-ref', 'refs/remotes/origin/' + foundation, 'HEAD');
  const pr = {
    branch: foundation,
    base: 'develop',
    sameRepo: true,
    head: git('rev-parse', 'HEAD'),
  };
  assert.deepEqual(reviewScope(git, pr).files, ['scripts/tv5/README.md']);
  assert.equal(reviewScope(git, { ...pr, head: '0'.repeat(40) }).status, 'FETCH_REQUIRED');
  assert.equal(reviewScope(git, { ...pr, sameRepo: false }).status, 'MANUAL_REVIEW');
  assert.equal(reviewScope(git, { ...pr, branch: '--help' }).status, 'MANUAL_REVIEW');
  writeFileSync(join(cwd, 'foreign.md'), 'other\n');
  assert.ok(run('validate').reasons.includes('OUT_OF_SCOPE'));
  git('add', '--', 'foreign.md');
  assert.ok(run('validate').reasons.includes('OUT_OF_SCOPE'));
  git('commit', '-qm', 'test: synthetic foreign change');
  git('rm', 'foreign.md');
  git('commit', '-qm', 'test: remove synthetic foreign change');
  assert.ok(run('validate').reasons.includes('OUT_OF_SCOPE'));
});

test('only designated source files, no secrets, no API calls, no fallback databases', () => {
  for (const name of [
    '.env',
    'scripts/tv5/../build-docs.mjs',
    'scripts/tv5/credentials.json',
    'scripts/tv5/tests/..\\x.test.mjs',
    'scripts/tv5/README.md:stream',
    'scripts/tv5/other.mjs',
    'services/payment-service/src/app.js',
    'Cinebook-TV5-Autonomous-Agent.txt',
  ])
    assert.equal(allowed(name), false);
  assert.equal(allowed('scripts/tv5/tests/state.test.mjs'), true);
  const env = {
    CORE_DATABASE_URL: 'runtime',
    get OPENAI_API_KEY() {
      throw new Error('unexpected access');
    },
  };
  assert.deepEqual(prerequisites(env), {
    database: 'BLOCKED',
    codex: 'UNAVAILABLE',
    publish: 'UNAVAILABLE',
  });
  for (const db of ['CORE', 'PAYMENT', 'NOTIFICATION'])
    Object.defineProperty(env, db + '_TEST_DATABASE_URL', {
      get() {
        throw new Error('unexpected access');
      },
    });
  assert.equal(prerequisites(env).database, 'NEEDS_TEST_DB_VALIDATE');
});
