const SHA_REGEX = /^[0-9a-f]{40}$/;
export const REQUIRED_WORKFLOWS = Object.freeze(['CI', 'Compose E2E & Verification']);
const FAILURE_CONCLUSIONS = new Set([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
]);

function normalizeSha(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return SHA_REGEX.test(s) ? s : null;
}

/**
 * Evaluates whether a workflow_run or workflow_dispatch release may proceed.
 * Fail-closed: both CI and Compose E2E & Verification must have a completed
 * `success` run for the exact release SHA, and older SHAs are blocked unless
 * explicit rollback is enabled on workflow_dispatch.
 */
export function evaluateCloudDeployGate({
  eventName,
  target = 'all',
  enableAutoDeploy = 'false',
  triggeringBranch = '',
  triggeringEvent = '',
  triggeringConclusion = '',
  releaseSha,
  currentMainTipSha = null,
  allowRollback = false,
  workflowRuns = [],
} = {}) {
  if (target === 'smoke-only') {
    return {
      decision: 'deploy',
      shouldDeploy: true,
      exitCode: 0,
      reason: 'SMOKE_ONLY_ALLOWED',
    };
  }

  const sha = normalizeSha(releaseSha);
  if (!sha) {
    return {
      decision: 'block',
      shouldDeploy: false,
      exitCode: 1,
      reason: 'INVALID_RELEASE_SHA',
    };
  }

  if (eventName === 'workflow_run') {
    if (triggeringBranch !== 'main') {
      return {
        decision: 'skip',
        shouldDeploy: false,
        exitCode: 0,
        reason: 'NON_MAIN_BRANCH_SKIPPED',
      };
    }
    if (triggeringEvent !== 'push') {
      return {
        decision: 'skip',
        shouldDeploy: false,
        exitCode: 0,
        reason: 'NON_PUSH_EVENT_SKIPPED',
      };
    }
    if (String(enableAutoDeploy).trim().toLowerCase() !== 'true') {
      return {
        decision: 'skip',
        shouldDeploy: false,
        exitCode: 0,
        reason: 'AUTO_DEPLOY_DISABLED',
      };
    }
    if (triggeringConclusion !== 'success') {
      return {
        decision: 'block',
        shouldDeploy: false,
        exitCode: 1,
        reason: `TRIGGERING_WORKFLOW_${String(triggeringConclusion || 'UNKNOWN').toUpperCase()}`,
      };
    }
    const mainTip = normalizeSha(currentMainTipSha);
    if (mainTip && sha !== mainTip) {
      return {
        decision: 'skip',
        shouldDeploy: false,
        exitCode: 0,
        reason: 'SUPERSEDED_MAIN_SHA',
      };
    }
  } else if (eventName === 'workflow_dispatch') {
    const mainTip = normalizeSha(currentMainTipSha);
    if (mainTip && sha !== mainTip && !allowRollback) {
      return {
        decision: 'block',
        shouldDeploy: false,
        exitCode: 1,
        reason: 'OLDER_SHA_REQUIRES_ALLOW_ROLLBACK',
      };
    }
  } else {
    return {
      decision: 'block',
      shouldDeploy: false,
      exitCode: 1,
      reason: 'UNSUPPORTED_EVENT',
    };
  }

  const runs = Array.isArray(workflowRuns) ? workflowRuns : [];
  const missingOrPending = [];
  const failed = [];

  for (const name of REQUIRED_WORKFLOWS) {
    const matching = runs.filter((r) => {
      if (!r || r.name !== name) return false;
      if (eventName === 'workflow_run' && r.event && r.event !== 'push') return false;
      return true;
    });
    const hasSuccess = matching.some(
      (r) => r.status === 'completed' && r.conclusion === 'success',
    );
    if (hasSuccess) continue;

    const latestFailed = matching.some(
      (r) => r.status === 'completed' && FAILURE_CONCLUSIONS.has(r.conclusion),
    );
    if (latestFailed) {
      failed.push(name);
    } else {
      missingOrPending.push(name);
    }
  }

  if (failed.length > 0) {
    return {
      decision: 'block',
      shouldDeploy: false,
      exitCode: 1,
      reason: `REQUIRED_WORKFLOW_FAILED:${failed.join(',')}`,
    };
  }

  if (missingOrPending.length > 0) {
    if (eventName === 'workflow_run') {
      // Fail-closed wait: the other workflow completion event will re-trigger preflight.
      return {
        decision: 'wait',
        shouldDeploy: false,
        exitCode: 0,
        reason: `WAITING_FOR_WORKFLOWS:${missingOrPending.join(',')}`,
      };
    }
    return {
      decision: 'block',
      shouldDeploy: false,
      exitCode: 1,
      reason: `REQUIRED_WORKFLOW_NOT_GREEN:${missingOrPending.join(',')}`,
    };
  }

  return {
    decision: 'deploy',
    shouldDeploy: true,
    exitCode: 0,
    reason: 'ALL_REQUIRED_GATES_GREEN',
  };
}
