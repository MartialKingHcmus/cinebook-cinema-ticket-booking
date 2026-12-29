import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateCloudDeployGate } from './deploy-cloud-gate.mjs';

const SHA_NEW = '6a46cd543b6e29df70806b21459af60a3f99b215';
const SHA_OLD = '21a108a34359ce9b108967c1fd4570d63e604cd0';

const greenRuns = [
  { name: 'CI', event: 'push', status: 'completed', conclusion: 'success' },
  {
    name: 'Compose E2E & Verification',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
  },
];

describe('evaluateCloudDeployGate (fail-closed CD)', () => {
  it('skips workflow_run cleanly when ENABLE_CLOUD_AUTO_DEPLOY is not true', () => {
    const res = evaluateCloudDeployGate({
      eventName: 'workflow_run',
      enableAutoDeploy: 'false',
      triggeringBranch: 'main',
      triggeringEvent: 'push',
      triggeringConclusion: 'success',
      releaseSha: SHA_NEW,
      currentMainTipSha: SHA_NEW,
      workflowRuns: greenRuns,
    });
    assert.equal(res.shouldDeploy, false);
    assert.equal(res.exitCode, 0);
    assert.equal(res.reason, 'AUTO_DEPLOY_DISABLED');
  });

  it('skips non-main branches and non-push workflow_run events', () => {
    assert.equal(
      evaluateCloudDeployGate({
        eventName: 'workflow_run',
        enableAutoDeploy: 'true',
        triggeringBranch: 'develop',
        triggeringEvent: 'push',
        triggeringConclusion: 'success',
        releaseSha: SHA_NEW,
        workflowRuns: greenRuns,
      }).reason,
      'NON_MAIN_BRANCH_SKIPPED',
    );
    assert.equal(
      evaluateCloudDeployGate({
        eventName: 'workflow_run',
        enableAutoDeploy: 'true',
        triggeringBranch: 'main',
        triggeringEvent: 'pull_request',
        triggeringConclusion: 'success',
        releaseSha: SHA_NEW,
        workflowRuns: greenRuns,
      }).reason,
      'NON_PUSH_EVENT_SKIPPED',
    );
  });

  it('waits cleanly (shouldDeploy=false, exitCode=0) when Compose E2E is still in progress', () => {
    const res = evaluateCloudDeployGate({
      eventName: 'workflow_run',
      enableAutoDeploy: 'true',
      triggeringBranch: 'main',
      triggeringEvent: 'push',
      triggeringConclusion: 'success',
      releaseSha: SHA_NEW,
      currentMainTipSha: SHA_NEW,
      workflowRuns: [
        { name: 'CI', event: 'push', status: 'completed', conclusion: 'success' },
        {
          name: 'Compose E2E & Verification',
          event: 'push',
          status: 'in_progress',
          conclusion: null,
        },
      ],
    });
    assert.equal(res.decision, 'wait');
    assert.equal(res.shouldDeploy, false);
    assert.equal(res.exitCode, 0);
  });

  it('blocks (exitCode=1) when Compose E2E fails even if CI passed', () => {
    const res = evaluateCloudDeployGate({
      eventName: 'workflow_run',
      enableAutoDeploy: 'true',
      triggeringBranch: 'main',
      triggeringEvent: 'push',
      triggeringConclusion: 'success',
      releaseSha: SHA_NEW,
      currentMainTipSha: SHA_NEW,
      workflowRuns: [
        { name: 'CI', event: 'push', status: 'completed', conclusion: 'success' },
        {
          name: 'Compose E2E & Verification',
          event: 'push',
          status: 'completed',
          conclusion: 'failure',
        },
      ],
    });
    assert.equal(res.decision, 'block');
    assert.equal(res.shouldDeploy, false);
    assert.equal(res.exitCode, 1);
  });

  it('blocks (exitCode=1) when CI fails even if Compose E2E passed', () => {
    const res = evaluateCloudDeployGate({
      eventName: 'workflow_run',
      enableAutoDeploy: 'true',
      triggeringBranch: 'main',
      triggeringEvent: 'push',
      triggeringConclusion: 'success',
      releaseSha: SHA_NEW,
      currentMainTipSha: SHA_NEW,
      workflowRuns: [
        { name: 'CI', event: 'push', status: 'completed', conclusion: 'failure' },
        {
          name: 'Compose E2E & Verification',
          event: 'push',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    });
    assert.equal(res.decision, 'block');
    assert.equal(res.shouldDeploy, false);
    assert.equal(res.exitCode, 1);
  });

  it('deploys only when both CI and Compose E2E succeed on current main tip', () => {
    const res = evaluateCloudDeployGate({
      eventName: 'workflow_run',
      enableAutoDeploy: 'true',
      triggeringBranch: 'main',
      triggeringEvent: 'push',
      triggeringConclusion: 'success',
      releaseSha: SHA_NEW,
      currentMainTipSha: SHA_NEW,
      workflowRuns: greenRuns,
    });
    assert.equal(res.decision, 'deploy');
    assert.equal(res.shouldDeploy, true);
    assert.equal(res.exitCode, 0);
  });

  it('skips superseded main pushes automatically', () => {
    const res = evaluateCloudDeployGate({
      eventName: 'workflow_run',
      enableAutoDeploy: 'true',
      triggeringBranch: 'main',
      triggeringEvent: 'push',
      triggeringConclusion: 'success',
      releaseSha: SHA_OLD,
      currentMainTipSha: SHA_NEW,
      workflowRuns: greenRuns,
    });
    assert.equal(res.decision, 'skip');
    assert.equal(res.shouldDeploy, false);
    assert.equal(res.exitCode, 0);
    assert.equal(res.reason, 'SUPERSEDED_MAIN_SHA');
  });

  it('blocks manual deploy of older SHA unless allowRollback=true', () => {
    const blocked = evaluateCloudDeployGate({
      eventName: 'workflow_dispatch',
      releaseSha: SHA_OLD,
      currentMainTipSha: SHA_NEW,
      allowRollback: false,
      workflowRuns: greenRuns,
    });
    assert.equal(blocked.decision, 'block');
    assert.equal(blocked.reason, 'OLDER_SHA_REQUIRES_ALLOW_ROLLBACK');

    const allowed = evaluateCloudDeployGate({
      eventName: 'workflow_dispatch',
      releaseSha: SHA_OLD,
      currentMainTipSha: SHA_NEW,
      allowRollback: true,
      workflowRuns: greenRuns,
    });
    assert.equal(allowed.decision, 'deploy');
    assert.equal(allowed.shouldDeploy, true);
  });
});
