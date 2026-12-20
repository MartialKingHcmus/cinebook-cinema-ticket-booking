import { createHash } from 'node:crypto';
import { repo, sha, tv5 } from './repository.mjs';

const api = 'https://api.github.com/repos/' + repo;
const unavailable = (status) => ({ status, pulls: [], issues: [], heads: {} });
export const offline = unavailable('OFFLINE');

function provider(request) {
  let remaining = 40;
  return async function pages(path, field = null) {
    const items = [];
    for (let page = 1; page <= 5; page++) {
      if (--remaining < 0) throw new Error('LIMIT');
      const url = new URL(api + path);
      url.searchParams.set('per_page', 100);
      url.searchParams.set('page', page);
      const response = await request(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'cinebook-tv5-inspector' },
      });
      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' ||
            response.headers.has('retry-after')))
      )
        throw new Error('RATE_LIMIT');
      if (!response.ok) throw new Error('UNAVAILABLE');
      const data = await response.json();
      const rows = field ? data[field] : data;
      if (!Array.isArray(rows)) throw new Error('UNAVAILABLE');
      items.push(...rows);
      // Never follow an arbitrary URL supplied by a response.
      if (!response.headers.get('link')?.includes('rel="next"')) return items;
    }
    throw new Error('LIMIT');
  };
}

function feedback(pr, kind, entry) {
  const id = entry.id;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('UNAVAILABLE');
  const version = createHash('sha256')
    .update(
      JSON.stringify([entry.body, entry.state, entry.updated_at, entry.commit_id, pr.head.sha]),
    )
    .digest('hex');
  return {
    key: [pr.number, kind, id].join('/'),
    version,
    thread: kind === 'line' ? (entry.in_reply_to_id ?? id) : null,
    review: kind === 'review' ? id : (entry.pull_request_review_id ?? null),
    commit: sha.test(entry.commit_id) ? entry.commit_id : null,
    self: entry.user?.login === pr.user.login || entry.user?.type === 'Bot',
    outdated: (kind === 'line' && entry.position === null) || entry.state === 'DISMISSED',
    approval: entry.state === 'APPROVED' && entry.commit_id === pr.head.sha,
    changes: entry.state === 'CHANGES_REQUESTED',
    hasText: Boolean(entry.body?.trim()),
  };
}

export function checkStatus(checks, head) {
  const runs = checks.filter((run) => run.head_sha === head && run.app?.slug === 'github-actions');
  if (!runs.length) return 'UNKNOWN';
  if (
    runs.some((run) =>
      ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(run.conclusion),
    )
  )
    return 'FAIL';
  if (runs.some((run) => run.status !== 'completed')) return 'PENDING';
  return runs.some((run) => run.name === 'checks') &&
    runs.every((run) => run.conclusion === 'success')
    ? 'PASS'
    : 'UNKNOWN';
}

// Only public metadata. Do not forward a token, cookies, raw bodies or CI logs.
export async function readGitHub(owner, request = fetch) {
  if (owner !== undefined && !/^[a-zA-Z0-9-]{1,39}$/.test(owner)) throw new Error('INVALID_LOGIN');
  const pages = provider(request);
  try {
    const heads = {};
    for (const ref of await pages('/branches')) {
      if (ref.name !== 'develop' && !tv5.test(ref.name)) continue;
      if (!sha.test(ref.commit.sha)) throw new Error('UNAVAILABLE');
      heads[ref.name] = ref.commit.sha;
    }
    if (!heads.develop) throw new Error('UNAVAILABLE');
    const all = await pages('/pulls?state=all');
    const pulls = [];
    for (const pr of all) {
      const open = pr.state === 'open';
      if (!open && !tv5.test(pr.head.ref)) continue;
      if (!Number.isSafeInteger(pr.number) || pr.number < 1 || !sha.test(pr.head.sha)) {
        throw new Error('UNAVAILABLE');
      }
      const ownBranch = tv5.test(pr.head.ref) && pr.head.repo?.full_name === repo;
      const assigned = Boolean(
        owner && pr.requested_reviewers?.some((user) => user.login === owner),
      );
      const row = {
        number: pr.number,
        branch: pr.head.ref,
        head: pr.head.sha,
        base: pr.base.ref,
        sameRepo: pr.head.repo?.full_name === repo,
        byOwner: owner ? pr.user.login === owner : null,
        state: pr.merged_at ? 'MERGED' : open ? 'OPEN' : 'CLOSED',
        assigned,
        ci: 'UNKNOWN',
        feedback: [],
      };
      pulls.push(row);
      if (!open || (!ownBranch && !assigned)) continue;
      const root = '/pulls/' + pr.number;
      for (const [kind, path] of [
        ['review', root + '/reviews'],
        ['line', root + '/comments'],
        ['issue', '/issues/' + pr.number + '/comments'],
      ]) {
        for (const item of await pages(path)) row.feedback.push(feedback(pr, kind, item));
      }
      const checks = await pages('/commits/' + row.head + '/check-runs', 'check_runs');
      row.ci = checkStatus(checks, row.head);
    }
    const issues = owner
      ? (await pages('/issues?state=open&assignee=' + owner))
          .filter((item) => !item.pull_request && Number.isSafeInteger(item.number))
          .map((item) => item.number)
      : null;
    return { status: 'OK', heads, pulls, issues };
  } catch (error) {
    return unavailable(
      ['RATE_LIMIT', 'LIMIT'].includes(error.message) ? error.message : 'UNAVAILABLE',
    );
  }
}
