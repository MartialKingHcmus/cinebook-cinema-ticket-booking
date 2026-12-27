import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios, resolveScenarioPaths, headingPrefixes } from './ui8-scenarios.mjs';
import { ROUTE_GROUP_READINESS } from '../src/app/route-readiness.js';

const worktree = fileURLToPath(new URL('../../../', import.meta.url));
const candidateHead = execFileSync(
  'git',
  [
    '-c',
    'safe.directory=' + worktree.replaceAll('\\', '/').replace(/\/$/, ''),
    'rev-parse',
    'HEAD',
  ],
  { cwd: worktree, encoding: 'utf8' },
).trim();
const sourcePaths = execFileSync(
  'git',
  [
    '-c',
    'safe.directory=' + worktree.replaceAll('\\', '/').replace(/\/$/, ''),
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    'apps/web/src',
    'apps/web/verification',
  ],
  { cwd: worktree, encoding: 'utf8' },
)
  .trim()
  .split(/\r?\n/);
const sourceManifest = await Promise.all(
  [...new Set(sourcePaths)].filter(Boolean).map(async (source) => ({
    path: source,
    sha256: createHash('sha256')
      .update(await readFile(path.join(worktree, source)))
      .digest('hex'),
  })),
);
const plan = scenarios.map((scenario) => ({
  ...scenario,
  readiness: ROUTE_GROUP_READINESS[scenario.group],
  verificationType: 'ROUTE_SMOKE_ONLY',
  routeSmoke: 'PLANNED',
  businessFlow: 'NOT RUN',
  roleBoundary: 'ROUTE_ENTRY_ONLY',
  clusterScopeAuthorization: 'NOT RUN',
}));
if (!process.argv.includes('--run')) {
  console.log(
    JSON.stringify(
      {
        candidateHead,
        sourceManifest,
        execution: 'PLAN ONLY; no browser or HTTP started',
        groups: plan,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}
if (process.env.CINEBOOK_HEAVY_WINDOW !== 'agent-b')
  throw new Error('Exclusive Agent B heavy window required.');
if (!process.env.CINEBOOK_E2E_CONFIG)
  throw new Error('CINEBOOK_E2E_CONFIG must name a private runtime handoff JSON file.');
const config = JSON.parse(await readFile(process.env.CINEBOOK_E2E_CONFIG, 'utf8'));
const origin = new URL(config.origin);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname) ||
  origin.username ||
  origin.password ||
  !['http:', 'https:'].includes(origin.protocol)
)
  throw new Error('Only isolated loopback runtime origins are allowed.');
if (!config.backendHead || config.qaModeConfirmed !== true)
  throw new Error('Exact Backend HEAD and confirmed QA-mode candidate are required.');
const groups = config.groups ?? [];
if (!groups.length || groups.some((group) => !Object.hasOwn(ROUTE_GROUP_READINESS, group)))
  throw new Error('Explicit known groups are required.');
if (groups.some((group) => !['qa-ready', 'accepted'].includes(ROUTE_GROUP_READINESS[group])))
  throw new Error('Requested group is locked. This runner cannot change readiness.');
const expectedHeadings = { ...headingPrefixes, ...config.expectedHeadings };
if (groups.includes('customer-booking-session') && !config.resources?.movieTitle)
  throw new Error('The actual published showtime movieTitle is required.');
const WS = createRequire(import.meta.url)('ws'); // Reuse installed verification tooling; never install dependencies here.
const output =
  process.env.CINEBOOK_E2E_OUTPUT ??
  (await mkdtemp(path.join(tmpdir(), 'cinebook-ui8-actual-results-')));
await mkdir(output, { recursive: true });
const results = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function browserRun(test) {
  const profile = await mkdtemp(path.join(tmpdir(), 'cinebook-ui8-private-browser-'));
  const child = spawn(
    config.chromeExecutable,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-extensions',
      '--incognito',
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      '--no-first-run',
      'about:blank',
    ],
    { windowsHide: true, stdio: 'ignore' },
  );
  let socket;
  const pending = new Map();
  const network = [];
  const requestMap = new Map();
  let nextId = 0;
  try {
    let port;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        port = Number(
          (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0],
        );
        break;
      } catch {
        await delay(100);
      }
    }
    if (!port) throw new Error('Chrome DevTools startup failed.');
    const version = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
    const target = await (
      await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })
    ).json();
    socket = new WS(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    socket.on('message', (bytes) => {
      const event = JSON.parse(bytes.toString());
      if (event.id && pending.has(event.id)) {
        const item = pending.get(event.id);
        pending.delete(event.id);
        clearTimeout(item.timer);
        event.error ? item.reject(new Error('CDP command failed')) : item.resolve(event.result);
      }
      if (event.method === 'Network.requestWillBeSent') {
        const request = event.params.request;
        const headers = request.headers ?? {};
        requestMap.set(event.params.requestId, {
          method: request.method,
          path: new URL(request.url).pathname,
          authorizationPresent: Object.keys(headers).some(
            (key) => key.toLowerCase() === 'authorization',
          ),
        });
      }
      if (event.method === 'Network.responseReceived')
        network.push({
          ...requestMap.get(event.params.requestId),
          status: event.params.response.status,
        });
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }, 15000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) throw new Error('Browser evaluation failed.');
      return result.result.value;
    };
    const wait = async (predicate) => {
      for (let i = 0; i < 150; i++) {
        if (await predicate()) return;
        await delay(100);
      }
      throw new Error('Browser expectation timed out.');
    };
    const navigate = async (url) => {
      await send('Page.navigate', { url: origin.origin + url });
      await wait(() => evaluate("document.readyState === 'complete'"));
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const api = { evaluate, navigate, wait, send, network, browser: version.Browser };
    await test(api);
  } finally {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error('Browser closed.'));
    }
    socket?.close();
    child.kill();
    await new Promise((resolve) =>
      child.exitCode !== null ? resolve() : child.once('exit', resolve),
    );
    // Only this runner's private credential-bearing profile, never DB or evidence.
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

for (const scenario of scenarios.filter(({ group }) => groups.includes(group))) {
  if (scenario.requires && config.candidateKind !== scenario.requires) {
    results.push({
      group: scenario.group,
      status: 'BLOCKED_CANDIDATE',
      verificationType: 'ROUTE_SMOKE_ONLY',
      businessFlow: 'NOT RUN',
      roleBoundary: 'NOT RUN',
      clusterScopeAuthorization: 'NOT RUN',
    });
    continue;
  }
  let routes;
  try {
    routes = resolveScenarioPaths(scenario, config.resources);
  } catch {
    results.push({
      group: scenario.group,
      status: 'BLOCKED_RESOURCE',
      verificationType: 'ROUTE_SMOKE_ONLY',
      businessFlow: 'NOT RUN',
      roleBoundary: 'NOT RUN',
      clusterScopeAuthorization: 'NOT RUN',
    });
    continue;
  }
  for (const persona of [
    scenario.role,
    ...(scenario.wrongRole ? [scenario.wrongRole] : []),
    'anonymous',
  ]) {
    try {
      // Space independent logins and refreshes within the real Core limiter.
      await delay(4500);
      await browserRun(async ({ evaluate, navigate, wait, send, network, browser }) => {
        if (persona !== 'anonymous') {
          const account = config.accounts?.[persona];
          if (!account?.email || !account.password)
            throw new Error('Disposable account handoff missing.');
          await navigate('/login');
          await wait(() => evaluate("!!document.getElementById('login-email')"));
          await evaluate(
            `(() => { const put=(id,value)=>{const e=document.getElementById(id);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));};put('login-email',${JSON.stringify(account.email)});put('login-password',${JSON.stringify(account.password)});document.querySelector('form button[type=submit]').click();})()`,
          );
          await wait(() => evaluate("document.body.innerText.includes('Đăng xuất')"));
          if (!network.some((event) => event.path?.endsWith('/auth/login') && event.status === 200))
            throw new Error('Real login was not confirmed.');
        }
        for (let i = 0; i < routes.length; i++) {
          const mark = network.length;
          await navigate(routes[i]);
          await wait(() => evaluate("!!document.querySelector('h1')"));
          const state = await evaluate(
            "({heading:document.querySelector('h1')?.textContent,login:!!document.getElementById('login-email'),locked:document.body.innerText.includes('Khu vực này đang khóa an toàn'),forbidden:document.body.innerText.includes('Không đủ quyền'),overflow:document.documentElement.scrollWidth>innerWidth})",
          );
          const publicBranch = scenario.access === 'public-session-branch';
          let pass = !state.locked && !state.overflow;
          if (!publicBranch && persona === 'anonymous') pass &&= state.login;
          else if (!publicBranch && persona !== scenario.role) pass &&= state.forbidden;
          else
            pass &&=
              !state.login &&
              !state.forbidden &&
              state.heading
                ?.trim()
                .startsWith(
                  expectedHeadings[scenario.group][i].replace(
                    '{movieTitle}',
                    config.resources?.movieTitle ?? '',
                  ),
                );
          if (
            publicBranch &&
            network
              .slice(mark)
              .some(
                (event) =>
                  event.method === 'GET' &&
                  event.path?.startsWith('/api/v1/showtimes/') &&
                  event.path.endsWith('/seats') &&
                  event.authorizationPresent !== (persona === 'customer'),
              )
          )
            pass = false;
          const screenshot = `${scenario.group}-${persona}-${i}.png`;
          const image = await send('Page.captureScreenshot', { format: 'png', fromSurface: false });
          await writeFile(path.join(output, screenshot), Buffer.from(image.data, 'base64'));
          results.push({
            group: scenario.group,
            persona,
            routeIndex: i,
            status: pass ? 'ROUTE_SMOKE_PASS' : 'FAIL',
            verificationType: 'ROUTE_SMOKE_ONLY',
            routeSmoke: pass ? 'PASS' : 'FAIL',
            roleBoundary: 'ROUTE_ENTRY_ONLY',
            clusterScopeAuthorization: 'NOT RUN',
            browser,
            state,
            network: network.slice(mark),
            screenshot,
            businessFlow: 'NOT RUN',
          });
        }
      });
    } catch (error) {
      results.push({
        group: scenario.group,
        persona,
        status: 'FAIL',
        reason: error.message,
        verificationType: 'ROUTE_SMOKE_ONLY',
        routeSmoke: 'FAIL',
        roleBoundary: 'NOT RUN',
        clusterScopeAuthorization: 'NOT RUN',
        businessFlow: 'NOT RUN',
      });
    }
    await writeFile(
      path.join(output, 'results.json'),
      JSON.stringify(
        {
          candidateHead,
          sourceManifest,
          backendHead: config.backendHead,
          backendHeadSource: 'handoff',
          results,
        },
        null,
        2,
      ),
    );
  }
}
console.log(
  JSON.stringify(
    {
      output,
      candidateHead,
      routeSmokePass: results.filter((r) => r.status === 'ROUTE_SMOKE_PASS').length,
      failures: results.filter((r) => r.status === 'FAIL').length,
      blocked: results.filter((r) => r.status.startsWith('BLOCKED')).length,
      verificationType: 'ROUTE_SMOKE_ONLY',
      businessFlowE2E: 'NOT RUN',
      clusterScopeAuthorization: 'NOT RUN',
    },
    null,
    2,
  ),
);
await writeFile(
  path.join(output, 'results.json'),
  JSON.stringify(
    {
      candidateHead,
      sourceManifest,
      backendHead: config.backendHead,
      backendHeadSource: 'handoff',
      results,
    },
    null,
    2,
  ),
);
if (results.some((r) => r.status !== 'ROUTE_SMOKE_PASS')) process.exitCode = 1;
