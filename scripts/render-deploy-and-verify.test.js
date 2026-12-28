import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deployAndVerifyRenderServices,
  parseReleaseSha,
  waitForRenderDeployLive,
} from './render-deploy-and-verify.mjs';

const VALID_SHA = 'e1a5d03321def506d12db4eadc97bccc46b287ca';
const WRONG_SHA = '9a183dade2a708963a06be5ef45ec63c43b79545';
const FAKE_KEY = 'rnd_test_secret_value_do_not_leak';

describe('Render provenance deploy and verification', () => {
  it('accepts exact 40-char hex SHAs and rejects short or invalid values', () => {
    assert.equal(parseReleaseSha(VALID_SHA), VALID_SHA);
    assert.equal(parseReleaseSha(`  ${VALID_SHA.toUpperCase()}  `), VALID_SHA);
    assert.throws(() => parseReleaseSha('e1a5d03'), /40-character/);
    assert.throws(() => parseReleaseSha(''), /40-character/);
    assert.throws(() => parseReleaseSha('z'.repeat(40)), /40-character/);
  });

  it('triggers deploy with commitId, polls until live with matching SHA, and checks /ready', async () => {
    const calls = [];
    const pollCounts = new Map();

    const fakeFetch = async (url, opts = {}) => {
      calls.push({ url, method: opts.method, body: opts.body });
      if (url.endsWith('/deploys') && opts.method === 'POST') {
        const parsed = JSON.parse(opts.body);
        assert.equal(parsed.commitId, VALID_SHA);
        assert.equal(opts.headers.Authorization, `Bearer ${FAKE_KEY}`);
        return new Response(JSON.stringify({ id: 'dep-123' }), { status: 201 });
      }
      if (url.includes('/deploys/dep-123')) {
        const count = (pollCounts.get(url) ?? 0) + 1;
        pollCounts.set(url, count);
        const status = count === 1 ? 'build_in_progress' : 'live';
        return new Response(JSON.stringify({ id: 'dep-123', status, commit: { id: VALID_SHA } }), {
          status: 200,
        });
      }
      if (url.endsWith('/ready')) {
        return new Response(JSON.stringify({ data: { status: 'ready' } }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const logs = [];
    const results = await deployAndVerifyRenderServices({
      services: [
        {
          name: 'cinebook-core',
          serviceId: 'srv-core',
          origin: 'https://cinebook-core.onrender.com',
        },
      ],
      releaseSha: VALID_SHA,
      apiKey: FAKE_KEY,
      pollIntervalMs: 1,
      readyPollIntervalMs: 1,
      fetchImpl: fakeFetch,
      sleepImpl: async () => {},
      logger: { log: (msg) => logs.push(msg) },
    });

    assert.equal(results.length, 1);
    assert.equal(results[0].deployId, 'dep-123');
    assert.equal(results[0].commitId, VALID_SHA);
    assert.equal(results[0].status, 'live');
    assert.equal(results[0].readyStatus, 200);
    assert.equal(
      calls.some((c) => c.url.endsWith('/ready')),
      true,
    );
    assert.equal(
      logs.some((l) => l.includes(FAKE_KEY)),
      false,
    );
  });

  it('fails closed on PROVENANCE_MISMATCH when live deploy commit differs from releaseSha', async () => {
    const fakeFetch = async () =>
      new Response(JSON.stringify({ id: 'dep-999', status: 'live', commit: { id: WRONG_SHA } }), {
        status: 200,
      });

    await assert.rejects(
      () =>
        waitForRenderDeployLive({
          serviceId: 'srv-core',
          serviceName: 'cinebook-core',
          deployId: 'dep-999',
          releaseSha: VALID_SHA,
          apiKey: FAKE_KEY,
          pollIntervalMs: 1,
          fetchImpl: fakeFetch,
          sleepImpl: async () => {},
        }),
      /PROVENANCE_MISMATCH/,
    );
  });

  it('fails immediately on terminal deploy failure without leaking API key', async () => {
    const fakeFetch = async () =>
      new Response(JSON.stringify({ id: 'dep-fail', status: 'update_failed' }), { status: 200 });

    await assert.rejects(
      () =>
        waitForRenderDeployLive({
          serviceId: 'srv-payment',
          serviceName: 'cinebook-payment',
          deployId: 'dep-fail',
          releaseSha: VALID_SHA,
          apiKey: FAKE_KEY,
          pollIntervalMs: 1,
          fetchImpl: fakeFetch,
          sleepImpl: async () => {},
        }),
      (err) => {
        assert.match(err.message, /update_failed/);
        assert.equal(err.message.includes(FAKE_KEY), false);
        return true;
      },
    );
  });
});
