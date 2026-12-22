import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  ALL_MANAGED_ROLE_NAMES,
  LOOPBACK_HOSTS,
  assertSafeIdentifier,
  quoteIdent,
} from './profiles.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const { Client } = coreReq('pg');

export const APPROVED_EMBEDDED_POSTGRES_VERSION = '17.12.0-beta.19';

const CAPABILITY_REGISTRY = new WeakMap();
const CLEANUP_TIMEOUT_MS = 15000;
const CONNECT_TIMEOUT_MS = 5000;
const CLIENT_END_TIMEOUT_MS = 2000;
const ACTIVE_CALLBACK_GRACE_MS = 250;
const EPHEMERAL_DIR_PREFIX = 'cinebook-gov1-ephem-';

function govError(code, message, extras = undefined) {
  const err = new Error(message);
  err.name = 'GovernanceError';
  err.code = code;
  if (extras && typeof extras === 'object') {
    Object.assign(err, extras);
  }
  return err;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function withTimeout(promise, ms, timeoutCode, timeoutMessage) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(govError(timeoutCode, timeoutMessage)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function inspectProcessState({
  pid,
  epProcess = null,
  startAttempted = false,
  clusterDir = null,
  probeKill = (targetPid) => process.kill(targetPid, 0),
}) {
  if (!startAttempted && !epProcess && pid === null) {
    if (clusterDir && (await fileExists(path.join(clusterDir, 'postmaster.pid')))) {
      return 'unknown';
    }
    return 'never_started';
  }
  if (epProcess) {
    return 'alive';
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    // Missing/invalid PID after a start attempt cannot prove process exit.
    return 'unknown';
  }
  try {
    probeKill(pid);
    return 'alive';
  } catch (err) {
    if (err?.code === 'ESRCH') {
      return 'exited';
    }
    // EPERM or unexpected OS errors keep process termination unconfirmed.
    return 'unknown';
  }
}

function assertHarnessTempDir(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath) {
    throw govError('GOV_CLEANUP_FAILED', 'Missing harness temp directory path');
  }
  const resolvedDir = path.resolve(dirPath);
  const resolvedTmp = path.resolve(os.tmpdir());
  const baseName = path.basename(resolvedDir);
  if (path.dirname(resolvedDir) !== resolvedTmp || !baseName.startsWith(EPHEMERAL_DIR_PREFIX)) {
    throw govError(
      'GOV_CLEANUP_FAILED',
      'Refusing directory cleanup outside harness ephemeral prefix',
    );
  }
  return resolvedDir;
}

function endTrackedClientOnce(client, entry, activeClients, faultHooks = null) {
  if (entry.endPromise) {
    return entry.endPromise;
  }
  const runEnd = async () => {
    // Never invoke client.end() concurrently while connect() is still completing.
    if (entry.connectPromise) {
      await entry.connectPromise.catch(() => {});
    }
    const endTimeoutMs = faultHooks?.clientEndTimeoutMs ?? CLIENT_END_TIMEOUT_MS;
    const endCall = faultHooks?.endClient
      ? faultHooks.endClient(client, () => client.end())
      : client.end();
    await withTimeout(
      endCall,
      endTimeoutMs,
      'GOV_CLEANUP_TIMEOUT',
      'PostgreSQL client end timed out',
    );
    activeClients.delete(client);
  };
  entry.endPromise = runEnd();
  return entry.endPromise;
}

async function runWithTrackedClient(
  connectionString,
  activeClients,
  fn,
  { faultHooks = null, isDisposed = () => false } = {},
) {
  if (isDisposed()) {
    throw govError('GOV_DISPOSED_CAPABILITY', 'Cannot open connection on disposed cluster');
  }
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  const socketErrors = [];
  client.on('error', (err) => {
    socketErrors.push(err?.code ?? 'SOCKET_ERROR');
  });

  let resolveCallbackDone;
  const callbackDonePromise = new Promise((resolve) => {
    resolveCallbackDone = resolve;
  });
  const entry = {
    client,
    connectPromise: null,
    callbackDonePromise,
    inCallback: false,
    endPromise: null,
  };
  activeClients.set(client, entry);

  let primaryError;
  let result;
  let hasResult = false;

  try {
    entry.connectPromise = withTimeout(
      client.connect(),
      CONNECT_TIMEOUT_MS,
      'GOV_CONNECT_TIMEOUT',
      'PostgreSQL client connect timed out',
    );
    await entry.connectPromise;
    if (isDisposed()) {
      throw govError('GOV_DISPOSED_CAPABILITY', 'Cluster disposed during client connect');
    }
    entry.inCallback = true;
    result = await fn(client);
    hasResult = true;
  } catch (error) {
    primaryError = error;
  } finally {
    entry.inCallback = false;
    resolveCallbackDone();
    try {
      await endTrackedClientOnce(client, entry, activeClients, faultHooks);
    } catch (endError) {
      const sanitizedEnd =
        endError?.name === 'GovernanceError'
          ? endError
          : govError('GOV_CLEANUP_FAILED', `Client end failed: ${endError?.code ?? 'ERROR'}`);
      if (!primaryError) {
        primaryError = sanitizedEnd;
      } else if (typeof primaryError === 'object') {
        primaryError.cleanupError = sanitizedEnd.code;
        if (Array.isArray(primaryError.cleanupErrors)) {
          primaryError.cleanupErrors.push(sanitizedEnd);
        } else {
          primaryError.cleanupErrors = [sanitizedEnd];
        }
      }
    }
  }

  if (primaryError) {
    throw primaryError;
  }
  if (hasResult) {
    return result;
  }
  return undefined;
}

export async function assertUnsafeClusterRejected(adminClient, expectedDbaUser) {
  const {
    rows: [server],
  } = await adminClient.query(`
    SELECT pg_catalog.current_database() AS db,
           pg_catalog.current_setting('server_version_num')::integer AS version,
           session_user AS session_user,
           current_user AS current_user,
           (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS system_identifier,
           r.rolsuper
    FROM pg_catalog.pg_roles r
    WHERE r.rolname = current_user
  `);
  if (!server || server.db !== 'postgres') {
    throw govError('GOV_UNSAFE_CLUSTER', 'Disposable cluster bootstrap must connect to /postgres');
  }
  if (Math.floor(server.version / 10000) !== 17) {
    throw govError('GOV_UNSUPPORTED_PG_VERSION', 'Cluster must run PostgreSQL 17');
  }
  if (server.session_user !== expectedDbaUser || server.current_user !== expectedDbaUser) {
    throw govError('GOV_UNSAFE_CLUSTER', 'Unexpected DBA session identity');
  }
  if (!server.rolsuper) {
    throw govError('GOV_UNTRUSTED_BOOTSTRAP_ROLE', 'Cluster admin identity must hold SUPERUSER');
  }
  if (!server.system_identifier) {
    throw govError('GOV_UNSAFE_CLUSTER', 'Unable to verify PostgreSQL system_identifier');
  }

  const { rows: existingDbs } = await adminClient.query(`
    SELECT datname
    FROM pg_catalog.pg_database
    WHERE datistemplate = false AND datname <> 'postgres'
  `);
  if (existingDbs.length > 0) {
    throw govError(
      'GOV_UNSAFE_CLUSTER',
      `Refusing pre-populated cluster containing databases: ${existingDbs.map((r) => r.datname).join(', ')}`,
    );
  }

  const { rows: existingRoles } = await adminClient.query(
    `
      SELECT rolname
      FROM pg_catalog.pg_roles
      WHERE rolname = ANY($1::text[])
         OR rolname LIKE 'cb\\_%' ESCAPE '\\'
         OR rolname ~ '^tv[1-5]_dev'
    `,
    [ALL_MANAGED_ROLE_NAMES],
  );
  if (existingRoles.length > 0) {
    throw govError(
      'GOV_UNSAFE_CLUSTER',
      `Refusing cluster with pre-existing Cinebook roles: ${existingRoles.map((r) => r.rolname).join(', ')}`,
    );
  }

  return { systemIdentifier: server.system_identifier };
}

export async function verifyDisposableCapability(
  capability,
  { client, expectedDatabase, mode = 'service-target' } = {},
) {
  if (!capability || typeof capability !== 'object') {
    throw govError(
      'GOV_UNVERIFIED_CLUSTER',
      'Authorized provisioning capability object is required',
    );
  }
  const record = CAPABILITY_REGISTRY.get(capability);
  if (!record) {
    throw govError(
      'GOV_UNVERIFIED_CLUSTER',
      'Forged, copied, or external disposable cluster capability rejected',
    );
  }
  if (record.isDisposed()) {
    throw govError(
      'GOV_DISPOSED_CAPABILITY',
      `Disposable cluster capability "${record.clusterId}" has already been disposed`,
    );
  }
  if (expectedDatabase !== undefined) {
    assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
    if (expectedDatabase === 'template0' || expectedDatabase === 'template1') {
      throw govError(
        'GOV_UNAUTHORIZED_DB',
        `Database "${expectedDatabase}" cannot be authorized for GOV.1 mutation`,
      );
    }
    if (mode === 'coordinator') {
      if (expectedDatabase !== 'postgres') {
        throw govError(
          'GOV_UNAUTHORIZED_DB',
          `Coordinator lock must target "postgres", not "${expectedDatabase}"`,
        );
      }
    } else if (mode === 'maintenance') {
      if (expectedDatabase !== 'postgres' || !record.allowPostgresMaintenance) {
        throw govError(
          'GOV_UNAUTHORIZED_DB',
          `Capability "${record.clusterId}" does not authorize postgres maintenance hardening`,
        );
      }
    } else {
      if (
        expectedDatabase === 'postgres' ||
        !record.authorizedDatabases.has(expectedDatabase) ||
        !record.isOwnedDatabase(expectedDatabase)
      ) {
        throw govError(
          'GOV_UNAUTHORIZED_DB',
          `Database "${expectedDatabase}" is not in owned inventory allowlist for cluster "${record.clusterId}"`,
        );
      }
    }
  }
  if (client) {
    const clientHost = client.host ?? client.connectionParameters?.host;
    const clientPort = Number(client.port ?? client.connectionParameters?.port);
    if (!LOOPBACK_HOSTS.includes(clientHost) || clientPort !== record.port) {
      throw govError(
        'GOV_CLUSTER_MISMATCH',
        `Client endpoint mismatch for disposable cluster "${record.clusterId}"`,
      );
    }
    let identity;
    try {
      const { rows } = await client.query(`
        SELECT pg_catalog.current_database() AS db,
               session_user AS session_user,
               (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS system_identifier
      `);
      identity = rows?.[0];
    } catch (queryErr) {
      if (queryErr?.code === '25P02') {
        throw govError(
          'GOV_CALLER_TRANSACTION_ACTIVE',
          'Client has an aborted caller-owned transaction (25P02) during capability verification; leaving caller transaction untouched',
          {
            txOutcome: 'PRE_BEGIN_REJECTED',
            dbLocalRolledBack: false,
            dbLocalCommitted: false,
            connectionTainted: true,
          },
        );
      }
      throw queryErr;
    }
    if (!identity || identity.system_identifier !== record.systemIdentifier) {
      throw govError(
        'GOV_CLUSTER_MISMATCH',
        `Connected PostgreSQL system_identifier does not match capability "${record.clusterId}"`,
      );
    }
    if (identity.session_user !== record.dbaUser) {
      throw govError(
        'GOV_UNTRUSTED_SESSION',
        `Connected session_user does not match harness DBA for cluster "${record.clusterId}"`,
      );
    }
    if (expectedDatabase !== undefined && identity.db !== expectedDatabase) {
      throw govError(
        'GOV_TARGET_MISMATCH',
        `Connected database "${identity.db}" does not match expected "${expectedDatabase}"`,
      );
    }
  }
  return Object.freeze({
    clusterId: record.clusterId,
    clusterKind: record.clusterKind,
    systemIdentifier: record.systemIdentifier,
    dbaUser: record.dbaUser,
  });
}

export async function validatePinnedEphemeralFixture(pkgJson, rawPath) {
  let parsed;
  try {
    parsed = JSON.parse(pkgJson);
  } catch {
    throw govError('GOV_INVALID_FIXTURE', 'GOV_EPHEMERAL_PG_PACKAGE_JSON must contain valid JSON');
  }
  const epVersion = parsed?.dependencies?.['embedded-postgres'];
  if (typeof epVersion !== 'string' || !epVersion.trim()) {
    throw govError(
      'GOV_INVALID_FIXTURE',
      `Exact pinned embedded-postgres@${APPROVED_EMBEDDED_POSTGRES_VERSION} dependency is required in fixture (${path.basename(rawPath)})`,
    );
  }
  const exactSemverRe = /^17\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
  if (!exactSemverRe.test(epVersion) || epVersion !== APPROVED_EMBEDDED_POSTGRES_VERSION) {
    throw govError(
      'GOV_INVALID_FIXTURE',
      `Fixture must pin exact embedded-postgres version "${APPROVED_EMBEDDED_POSTGRES_VERSION}" without ranges/tags (${path.basename(rawPath)})`,
    );
  }

  const fixtureDir = path.dirname(path.resolve(rawPath));
  const expectedPkgDir = path.join(fixtureDir, 'node_modules', 'embedded-postgres');
  const installedPkgPath = path.join(expectedPkgDir, 'package.json');

  let resolvedEntry;
  try {
    const epReq = createRequire(path.resolve(rawPath));
    resolvedEntry = epReq.resolve('embedded-postgres');
  } catch {
    throw govError(
      'GOV_INVALID_FIXTURE',
      `Resolved embedded-postgres package is missing for fixture (${path.basename(rawPath)})`,
    );
  }
  let realExpectedPkgDir;
  let realResolvedEntry;
  try {
    realExpectedPkgDir = await fs.realpath(expectedPkgDir);
    realResolvedEntry = await fs.realpath(resolvedEntry);
  } catch {
    throw govError(
      'GOV_INVALID_FIXTURE',
      `Resolved embedded-postgres path is invalid for fixture (${path.basename(rawPath)})`,
    );
  }
  if (!realResolvedEntry.startsWith(`${realExpectedPkgDir}${path.sep}`)) {
    throw govError(
      'GOV_INVALID_FIXTURE',
      `Resolved embedded-postgres must reside inside fixture node_modules (${path.basename(rawPath)})`,
    );
  }

  let installedMeta;
  try {
    installedMeta = JSON.parse(await fs.readFile(installedPkgPath, 'utf8'));
  } catch {
    throw govError(
      'GOV_INVALID_FIXTURE',
      'Installed embedded-postgres/package.json could not be parsed',
    );
  }
  if (
    installedMeta?.name !== 'embedded-postgres' ||
    installedMeta?.version !== APPROVED_EMBEDDED_POSTGRES_VERSION
  ) {
    throw govError(
      'GOV_INVALID_FIXTURE',
      `Installed embedded-postgres version "${String(installedMeta?.version)}" does not match approved "${APPROVED_EMBEDDED_POSTGRES_VERSION}"`,
    );
  }
  return installedMeta.version;
}

export async function openDisposableCluster(options = {}) {
  const { _faultHooks = null } = options;
  const externalUrl = process.env.GOV_DISPOSABLE_CLUSTER_ADMIN_URL;
  if (externalUrl) {
    throw govError(
      'GOV_UNVERIFIED_CLUSTER',
      'External cluster admin URLs are disabled in GOV.1 pending a TV1-approved infrastructure trust contract',
    );
  }

  const epPkg = process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON;
  if (!epPkg) {
    return null;
  }

  const fixturePkgText = await fs.readFile(epPkg, 'utf8');
  await validatePinnedEphemeralFixture(fixturePkgText, epPkg);

  const clusterId = `gov1_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const trackedDbs = new Set();
  const trackedRoles = new Set();
  const activeClients = new Map();
  let disposed = false;
  let ep = null;
  let startAttempted = false;
  let serverPid = null;
  let clusterDir = null;
  let closePromise = null;
  let adminUrl;
  let dbaUser;
  let port;
  let systemIdentifier;

  async function inspectOwnedProcessState() {
    const defaultInspect = () =>
      inspectProcessState({
        pid: serverPid,
        epProcess: ep?.process ?? null,
        startAttempted,
        clusterDir,
      });
    if (_faultHooks?.inspectProcess) {
      return _faultHooks.inspectProcess({
        pid: serverPid,
        epProcess: ep?.process ?? null,
        startAttempted,
        clusterDir,
        defaultInspect,
      });
    }
    return defaultInspect();
  }

  async function stopOwnedPostgresAndRemoveDir() {
    const errors = [];
    let stopConfirmed = false;
    let directoryRemoved = false;
    let processState = 'unknown';

    // Wait briefly for in-flight callbacks to exit cleanly before issuing a single coordinated client.end().
    const graceMs = _faultHooks?.activeCallbackGraceMs ?? ACTIVE_CALLBACK_GRACE_MS;
    const activeEntries = [...activeClients.values()];
    if (activeEntries.length > 0 && graceMs > 0) {
      let graceTimer;
      await Promise.race([
        Promise.allSettled(activeEntries.map((entry) => entry.callbackDonePromise)),
        new Promise((resolve) => {
          graceTimer = setTimeout(resolve, graceMs);
        }),
      ]).finally(() => clearTimeout(graceTimer));
    }

    for (const [client, entry] of [...activeClients.entries()]) {
      try {
        await endTrackedClientOnce(client, entry, activeClients, _faultHooks);
      } catch (err) {
        errors.push(
          err?.name === 'GovernanceError'
            ? err
            : govError('GOV_CLEANUP_FAILED', `Client cleanup failed: ${err?.code ?? 'ERROR'}`),
        );
      }
    }

    if (ep && (_faultHooks?.stop || startAttempted || ep.process)) {
      try {
        if (_faultHooks?.stop) {
          await withTimeout(
            _faultHooks.stop(() => ep.stop()),
            _faultHooks.stopTimeoutMs ?? CLEANUP_TIMEOUT_MS,
            'GOV_CLEANUP_TIMEOUT',
            'Ephemeral PostgreSQL stop timed out',
          );
        } else {
          await withTimeout(
            ep.stop(),
            CLEANUP_TIMEOUT_MS,
            'GOV_CLEANUP_TIMEOUT',
            'Ephemeral PostgreSQL stop timed out',
          );
        }
        processState = await inspectOwnedProcessState();
        if (processState === 'exited' || processState === 'never_started') {
          stopConfirmed = true;
        } else {
          errors.push(
            govError(
              'GOV_CLEANUP_FAILED',
              `Ephemeral PostgreSQL process state "${processState}" after stop; preserving directory`,
            ),
          );
        }
      } catch (stopErr) {
        processState = await inspectOwnedProcessState().catch(() => 'unknown');
        const errCode = stopErr?.code ?? 'STOP_ERROR';
        errors.push(
          govError(
            'GOV_CLEANUP_FAILED',
            `Ephemeral PostgreSQL stop incomplete (${errCode}); data directory preserved for manual recovery`,
            { causeCode: errCode },
          ),
        );
      }
    } else {
      processState = await inspectOwnedProcessState().catch(() => 'unknown');
      stopConfirmed = processState === 'never_started' || processState === 'exited';
      if (!stopConfirmed) {
        errors.push(
          govError(
            'GOV_CLEANUP_FAILED',
            `Owned PostgreSQL process state "${processState}" before removal; preserving directory`,
          ),
        );
      }
    }

    if (stopConfirmed && clusterDir) {
      try {
        const safeDir = assertHarnessTempDir(clusterDir);
        const rmFn = _faultHooks?.removeDir
          ? () =>
              _faultHooks.removeDir(safeDir, () => fs.rm(safeDir, { recursive: true, force: true }))
          : () => fs.rm(safeDir, { recursive: true, force: true });
        await withTimeout(
          rmFn(),
          CLEANUP_TIMEOUT_MS,
          'GOV_CLEANUP_TIMEOUT',
          'Temp directory removal timed out',
        );
        directoryRemoved = true;
      } catch (rmErr) {
        errors.push(
          govError(
            'GOV_CLEANUP_FAILED',
            `Temp directory cleanup failed (${rmErr?.code ?? 'RM_ERROR'})`,
          ),
        );
      }
    }

    if (errors.length > 0) {
      const recovery = Object.freeze({
        clusterId,
        clusterDir,
        port,
        serverPid,
        startAttempted,
        processState,
        processStoppedConfirmed: stopConfirmed,
        directoryRemoved,
        remainingActiveClients: activeClients.size,
        cleanupErrorCodes: errors.map((e) => e.code),
      });
      if (errors.length === 1) {
        errors[0].recovery = recovery;
        errors[0].cleanupErrors = errors;
        throw errors[0];
      }
      throw govError(
        'GOV_CLEANUP_FAILED',
        `Multiple cleanup failures (${errors.map((e) => e.code).join(', ')}); inspect recovery metadata`,
        {
          causeCode: errors[0].code,
          causeCodes: errors.map((e) => e.code),
          cleanupErrors: errors,
          recovery,
        },
      );
    }
  }

  try {
    const epReq = createRequire(epPkg);
    const EmbeddedPostgres = epReq('embedded-postgres').default;
    port = await getFreePort();
    dbaUser = `cinebook_ephem_dba_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
    const dbaPassword = `Dba#${randomUUID()}`;
    clusterDir = path.join(os.tmpdir(), `${EPHEMERAL_DIR_PREFIX}${clusterId}`);

    ep = new EmbeddedPostgres({
      databaseDir: clusterDir,
      user: dbaUser,
      password: dbaPassword,
      port,
      // Harness manages stop -> verify exited -> fs.rm sequentially; never let embedded-postgres remove dirs implicitly.
      persistent: true,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      onLog: () => {},
      onError: () => {},
    });
    if (_faultHooks?.initialise) {
      await _faultHooks.initialise(() => ep.initialise());
    } else {
      await ep.initialise();
    }
    startAttempted = true;
    try {
      if (_faultHooks?.start) {
        await _faultHooks.start(() => ep.start());
      } else {
        await ep.start();
      }
    } finally {
      if (Number.isInteger(ep.process?.pid) && ep.process.pid > 0) {
        serverPid = ep.process.pid;
      }
    }
    adminUrl = `postgresql://${encodeURIComponent(dbaUser)}:${encodeURIComponent(dbaPassword)}@127.0.0.1:${port}/postgres`;

    await runWithTrackedClient(
      adminUrl,
      activeClients,
      async (probe) => {
        if (_faultHooks?.afterConnect) {
          await _faultHooks.afterConnect(probe);
        }
        const verified = await assertUnsafeClusterRejected(probe, dbaUser);
        systemIdentifier = verified.systemIdentifier;
      },
      { faultHooks: _faultHooks, isDisposed: () => disposed },
    );
  } catch (error) {
    disposed = true;
    if (!closePromise) {
      closePromise = stopOwnedPostgresAndRemoveDir();
    }
    await closePromise.catch((cleanupErr) => {
      if (error && typeof error === 'object') {
        error.cleanupError = cleanupErr.code ?? 'GOV_CLEANUP_FAILED';
        error.cleanupErrors = cleanupErr.cleanupErrors ?? [cleanupErr];
        error.recovery = cleanupErr.recovery ?? null;
      }
    });
    throw error;
  }

  function urlFor(dbName, credentials) {
    if (disposed) {
      throw govError('GOV_DISPOSED_CAPABILITY', 'Cannot build URL for disposed cluster');
    }
    const endpoint = new URL(adminUrl);
    endpoint.pathname = `/${dbName}`;
    if (credentials) {
      endpoint.username = credentials.user;
      endpoint.password = credentials.password;
    }
    return endpoint.toString();
  }

  async function withAdmin(dbName, fn) {
    if (disposed) {
      throw govError('GOV_DISPOSED_CAPABILITY', 'Cannot open connection on disposed cluster');
    }
    return runWithTrackedClient(urlFor(dbName), activeClients, fn, {
      faultHooks: _faultHooks,
      isDisposed: () => disposed,
    });
  }

  function issueCapability(databases, capOptions = {}) {
    if (disposed) {
      throw govError(
        'GOV_DISPOSED_CAPABILITY',
        `Cannot issue capability for disposed cluster "${clusterId}"`,
      );
    }
    const { allowPostgresMaintenance = false } = capOptions;
    if (!Array.isArray(databases) || databases.length === 0) {
      throw govError('GOV_INVALID_CONTEXT', 'authorizedDatabases must be a non-empty list');
    }
    const authorized = new Set();
    for (const rawDb of databases) {
      const db = assertSafeIdentifier(rawDb, 'authorizedDatabase');
      if (db === 'postgres') {
        if (!allowPostgresMaintenance) {
          throw govError(
            'GOV_UNAUTHORIZED_DB',
            'Database "postgres" requires explicit allowPostgresMaintenance: true',
          );
        }
        continue;
      }
      if (db === 'template0' || db === 'template1' || !trackedDbs.has(db)) {
        throw govError(
          'GOV_UNAUTHORIZED_DB',
          `Database "${db}" is not owned by harness inventory for cluster "${clusterId}"`,
        );
      }
      authorized.add(db);
    }
    const token = Object.freeze({
      clusterId,
      clusterKind: 'ephemeral-harness',
    });
    CAPABILITY_REGISTRY.set(token, {
      clusterId,
      clusterKind: 'ephemeral-harness',
      systemIdentifier,
      host: '127.0.0.1',
      port,
      dbaUser,
      allowPostgresMaintenance,
      authorizedDatabases: authorized,
      isOwnedDatabase: (db) => trackedDbs.has(db),
      isDisposed: () => disposed,
    });
    return token;
  }

  return {
    clusterId,
    clusterKind: 'ephemeral-harness',
    systemIdentifier,
    port,
    dbaUser,
    get disposed() {
      return disposed;
    },
    get activeClientCount() {
      return activeClients.size;
    },
    urlFor,
    withAdmin,
    contextFor: issueCapability,
    issueCapability,
    async createDatabase(dbName) {
      assertSafeIdentifier(dbName, 'databaseName');
      await withAdmin('postgres', async (c) => {
        await c.query(`CREATE DATABASE ${quoteIdent(dbName)}`);
      });
      trackedDbs.add(dbName);
    },
    trackRole(roleName) {
      assertSafeIdentifier(roleName, 'roleName');
      trackedRoles.add(roleName);
    },
    getTrackedInventory() {
      return {
        databases: [...trackedDbs],
        roles: [...trackedRoles],
        clusterDir,
        serverPid,
      };
    },
    async close() {
      disposed = true;
      if (!closePromise) {
        closePromise = stopOwnedPostgresAndRemoveDir();
      }
      return closePromise;
    },
  };
}
