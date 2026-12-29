export const DEPLOYMENT_PROFILE_ENV_VAR = 'CINEBOOK_DEPLOYMENT_PROFILE';
export const DEPLOYMENT_PROFILE_CLOUD_DEMO = 'cloud-demo';
export const DEPLOYMENT_PROFILE_PRODUCTION = 'production';
export const DEPLOYMENT_PROFILE_DEFAULT = 'default';

const ALLOWED_EXPLICIT_PROFILES = new Set([
  DEPLOYMENT_PROFILE_PRODUCTION,
  DEPLOYMENT_PROFILE_CLOUD_DEMO,
]);
const HTTPS_EXACT_ORIGIN_REGEX = /^https:\/\/[^\s\p{Cc}\\/@?#*]+\/?$/iu;

export function resolveDeploymentProfile(env = process.env) {
  const raw = env?.[DEPLOYMENT_PROFILE_ENV_VAR];
  if (raw === undefined || raw === null) {
    return DEPLOYMENT_PROFILE_DEFAULT;
  }
  if (typeof raw !== 'string') {
    throw new Error(
      `Invalid ${DEPLOYMENT_PROFILE_ENV_VAR} (expected empty, "production", or "cloud-demo")`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return DEPLOYMENT_PROFILE_DEFAULT;
  }
  if (!ALLOWED_EXPLICIT_PROFILES.has(trimmed)) {
    throw new Error(
      `Invalid ${DEPLOYMENT_PROFILE_ENV_VAR} (expected empty, "production", or "cloud-demo")`,
    );
  }
  return trimmed;
}

export function assertExactHttpsWebOrigin(webOrigin, label = 'cloud-demo') {
  if (typeof webOrigin !== 'string' || !HTTPS_EXACT_ORIGIN_REGEX.test(webOrigin.trim())) {
    throw new Error(
      `Startup blocked (${label}): WEB_ORIGIN must be an exact https:// origin without path, query, fragment, credentials, or wildcard`,
    );
  }
  let parsed;
  try {
    parsed = new URL(webOrigin.trim());
  } catch {
    throw new Error(`Startup blocked (${label}): WEB_ORIGIN is not a valid URL`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error(`Startup blocked (${label}): WEB_ORIGIN must be an exact https:// origin`);
  }
  return parsed.origin;
}

export function assertCloudDemoConfig(env = process.env, { service = 'service' } = {}) {
  const profile = resolveDeploymentProfile(env);
  if (profile !== DEPLOYMENT_PROFILE_CLOUD_DEMO) {
    return profile;
  }

  if (env?.NODE_ENV !== 'production') {
    throw new Error(
      `${service} startup blocked: ${DEPLOYMENT_PROFILE_ENV_VAR}=cloud-demo requires NODE_ENV=production`,
    );
  }

  // VNPay Sandbox is permitted under explicit cloud-demo (alongside Mock) or dev/test;
  // pure production still strictly forbids both flags. Service runtime-assembly enforces
  // worker and secret isolation boundaries.

  const rawE2eBudget =
    typeof env?.CORE_ALLOW_E2E_RATE_LIMIT_BUDGET === 'string'
      ? env.CORE_ALLOW_E2E_RATE_LIMIT_BUDGET.trim().toLowerCase()
      : '';
  const rawGlobalMax =
    typeof env?.CORE_GLOBAL_RATE_LIMIT_MAX === 'string'
      ? env.CORE_GLOBAL_RATE_LIMIT_MAX.trim()
      : '';
  if (rawE2eBudget === 'true' || rawE2eBudget === '1' || rawGlobalMax !== '') {
    throw new Error(
      `${service} startup blocked: CORE_ALLOW_E2E_RATE_LIMIT_BUDGET and CORE_GLOBAL_RATE_LIMIT_MAX are forbidden in cloud-demo deployment profile`,
    );
  }

  assertExactHttpsWebOrigin(env?.WEB_ORIGIN, `${service} cloud-demo`);

  const governanceMode =
    typeof env?.DB_GOVERNANCE_MODE === 'string' ? env.DB_GOVERNANCE_MODE.trim().toLowerCase() : '';
  if (governanceMode !== 'governed') {
    throw new Error(`${service} startup blocked: cloud-demo requires DB_GOVERNANCE_MODE=governed`);
  }

  if (
    env?.DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE === '1' ||
    env?.DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT === '1'
  ) {
    throw new Error(
      `${service} startup blocked: local plaintext database fixture flags are forbidden in cloud-demo`,
    );
  }

  const pgSslMode = typeof env?.PGSSLMODE === 'string' ? env.PGSSLMODE.trim().toLowerCase() : '';
  if (pgSslMode !== '' && pgSslMode !== 'verify-full') {
    throw new Error(
      `${service} startup blocked: PGSSLMODE cannot downgrade PostgreSQL TLS in cloud-demo`,
    );
  }

  const sslMode = typeof env?.DB_SSL_MODE === 'string' ? env.DB_SSL_MODE.trim().toLowerCase() : '';
  if (sslMode !== 'verify-full') {
    throw new Error(`${service} startup blocked: cloud-demo requires DB_SSL_MODE=verify-full`);
  }

  const rootCert = typeof env?.DB_SSL_ROOT_CERT === 'string' ? env.DB_SSL_ROOT_CERT.trim() : '';
  if (rootCert === '') {
    throw new Error(
      `${service} startup blocked: cloud-demo requires DB_SSL_ROOT_CERT for verify-full PostgreSQL TLS`,
    );
  }

  return profile;
}

export function isMockPaymentAllowed({
  nodeEnv,
  deploymentProfile = DEPLOYMENT_PROFILE_DEFAULT,
  processNodeEnv = process.env.NODE_ENV,
} = {}) {
  const profile = resolveDeploymentProfile({
    [DEPLOYMENT_PROFILE_ENV_VAR]:
      deploymentProfile === DEPLOYMENT_PROFILE_DEFAULT ? undefined : deploymentProfile,
  });

  if (profile === DEPLOYMENT_PROFILE_PRODUCTION) {
    return false;
  }

  if (profile === DEPLOYMENT_PROFILE_CLOUD_DEMO) {
    if (processNodeEnv === 'production' && nodeEnv !== 'production') {
      return false;
    }
    return nodeEnv === 'production';
  }

  return processNodeEnv !== 'production' && ['development', 'test'].includes(nodeEnv);
}

export function isVnpaySandboxAllowed({
  nodeEnv,
  deploymentProfile = DEPLOYMENT_PROFILE_DEFAULT,
  processNodeEnv = process.env.NODE_ENV,
} = {}) {
  const profile = resolveDeploymentProfile({
    [DEPLOYMENT_PROFILE_ENV_VAR]:
      deploymentProfile === DEPLOYMENT_PROFILE_DEFAULT ? undefined : deploymentProfile,
  });

  if (profile === DEPLOYMENT_PROFILE_PRODUCTION) {
    return false;
  }

  if (profile === DEPLOYMENT_PROFILE_CLOUD_DEMO) {
    if (processNodeEnv === 'production' && nodeEnv !== 'production') {
      return false;
    }
    return nodeEnv === 'production';
  }

  return processNodeEnv !== 'production' && ['development', 'test'].includes(nodeEnv);
}
