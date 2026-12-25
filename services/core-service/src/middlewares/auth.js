import { decodeProtectedHeader, jwtVerify } from 'jose';
import { AppError, sendErrorResponse } from '@cinebook/contracts/http-errors';
import { extractSingleRawHeader } from '@cinebook/contracts/s2s-client';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

function resolvePublicKeyForToken(token, { publicKey, publicKeys }) {
  let header;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    return null;
  }
  if (!header || header.alg !== 'EdDSA') {
    return null;
  }
  if (publicKeys) {
    if (typeof header.kid === 'string' && KEY_ID_REGEX.test(header.kid)) {
      if (Object.hasOwn(publicKeys, header.kid)) {
        return publicKeys[header.kid];
      }
      return null;
    }
    if (publicKey) return publicKey;
    const keys = Object.values(publicKeys);
    return keys.length === 1 ? keys[0] : null;
  }
  return publicKey ?? null;
}

function parseBearerToken(req) {
  const raw = extractSingleRawHeader(req, 'authorization');
  if (raw.status === 'missing') {
    return { present: false, valid: false, token: null };
  }
  if (raw.status !== 'present' || typeof raw.value !== 'string') {
    return { present: true, valid: false, token: null };
  }
  const match = /^Bearer\s+([^\s]+)$/.exec(raw.value.trim());
  if (!match || !match[1]) {
    return { present: true, valid: false, token: null };
  }
  return { present: true, valid: true, token: match[1] };
}

async function resolveVerifiedPrincipal({
  database,
  token,
  publicKey,
  publicKeys,
  issuer,
  audience,
}) {
  const verifyingKey = resolvePublicKeyForToken(token, { publicKey, publicKeys });
  if (
    !verifyingKey ||
    verifyingKey.type !== 'public' ||
    verifyingKey.algorithm?.name !== 'Ed25519'
  ) {
    return null;
  }

  let payload;
  try {
    const verified = await jwtVerify(token, verifyingKey, {
      issuer,
      audience,
      algorithms: ['EdDSA'],
      requiredClaims: ['sub', 'sid', 'jti', 'iat', 'nbf', 'exp'],
    });
    payload = verified.payload;
  } catch {
    return null;
  }

  const userId = payload.sub;
  const sessionId = payload.sid;
  if (
    typeof userId !== 'string' ||
    !UUID_REGEX.test(userId) ||
    typeof sessionId !== 'string' ||
    !UUID_REGEX.test(sessionId)
  ) {
    return null;
  }

  const userRow = await database('users')
    .where({ id: userId })
    .first('id', 'email', 'full_name', 'status', 'email_verified_at');
  if (!userRow || userRow.status !== 'ACTIVE') {
    return null;
  }

  const familyRow = await database('refresh_token_families')
    .where({ id: sessionId, user_id: userId })
    .first('id', 'revoked_at', 'reuse_detected_at');
  if (!familyRow || familyRow.revoked_at !== null || familyRow.reuse_detected_at !== null) {
    return null;
  }

  const roleRows = await database('user_roles')
    .join('roles', 'user_roles.role_id', 'roles.id')
    .where('user_roles.user_id', userId)
    .select('roles.code')
    .orderBy('roles.code', 'asc');
  const roles = Object.freeze(roleRows.map((row) => String(row.code).toLowerCase()));
  if (roles.length === 0) {
    return null;
  }

  const clusterRows = await database('user_cluster_assignments')
    .where({ user_id: userId, active: true })
    .select('cluster_id', 'assignment_role');

  const assignedClusters = Object.freeze(
    [
      ...new Set(
        clusterRows
          .filter((row) => roles.includes(String(row.assignment_role).toLowerCase()))
          .map((row) => String(row.cluster_id)),
      ),
    ].sort(),
  );

  return Object.freeze({
    id: userRow.id,
    email: userRow.email,
    roles,
    clusterIds: assignedClusters,
    sessionId,
  });
}

function unauthorized(res, req, message = 'Authentication required') {
  return sendErrorResponse(res, req, 401, 'UNAUTHENTICATED', message);
}

export function createAuthMiddlewares({
  database,
  publicKey,
  publicKeys,
  issuer = 'cinebook-core',
  audience = 'cinebook-web',
} = {}) {
  if (!database) {
    throw new TypeError('createAuthMiddlewares requires a database handle');
  }
  if (!publicKey && (!publicKeys || Object.keys(publicKeys).length === 0)) {
    throw new TypeError('createAuthMiddlewares requires publicKey or publicKeys');
  }

  async function authenticateMiddleware(req, res, next) {
    try {
      const parsed = parseBearerToken(req);
      if (!parsed.present || !parsed.valid) {
        return unauthorized(res, req);
      }
      const principal = await resolveVerifiedPrincipal({
        database,
        token: parsed.token,
        publicKey,
        publicKeys,
        issuer,
        audience,
      });
      if (!principal) {
        return unauthorized(res, req);
      }
      req.user = principal;
      return next();
    } catch (error) {
      return next(error);
    }
  }

  async function optionalAuthenticateMiddleware(req, res, next) {
    try {
      const parsed = parseBearerToken(req);
      if (!parsed.present) {
        req.user = null;
        return next();
      }
      if (!parsed.valid) {
        return unauthorized(res, req);
      }
      const principal = await resolveVerifiedPrincipal({
        database,
        token: parsed.token,
        publicKey,
        publicKeys,
        issuer,
        audience,
      });
      if (!principal) {
        return unauthorized(res, req);
      }
      req.user = principal;
      return next();
    } catch (error) {
      return next(error);
    }
  }

  // Dual signature supports both Express middleware `(req, res, next)` (TV2/TV4)
  // and middleware factory `authenticate()` (TV3).
  function authenticate(reqOrOptions, res, next) {
    if (arguments.length >= 2 && typeof next === 'function') {
      return authenticateMiddleware(reqOrOptions, res, next);
    }
    return authenticateMiddleware;
  }

  function optionalAuthenticate(reqOrOptions, res, next) {
    if (arguments.length >= 2 && typeof next === 'function') {
      return optionalAuthenticateMiddleware(reqOrOptions, res, next);
    }
    return optionalAuthenticateMiddleware;
  }

  function authorize(...allowedRoles) {
    const normalizedAllowed = new Set(
      allowedRoles
        .flat()
        .filter((r) => typeof r === 'string' && r.trim().length > 0)
        .map((r) => r.trim().toLowerCase()),
    );
    if (normalizedAllowed.size === 0) {
      throw new TypeError('authorize requires at least one allowed role');
    }
    return function authorizeMiddleware(req, res, next) {
      if (!req.user?.id) {
        return unauthorized(res, req);
      }
      const userRoles = Array.isArray(req.user.roles) ? req.user.roles : [];
      const permitted = userRoles.some((role) => normalizedAllowed.has(String(role).toLowerCase()));
      if (!permitted) {
        return sendErrorResponse(res, req, 403, 'FORBIDDEN', 'Insufficient permissions');
      }
      return next();
    };
  }

  function scopeToCinema(resolveScope, { outsideScopeStatus = 404 } = {}) {
    if (typeof resolveScope !== 'function') {
      throw new TypeError('scopeToCinema requires a resolver function');
    }
    const deniedStatus = outsideScopeStatus === 403 ? 403 : 404;

    return async function scopeToCinemaMiddleware(req, res, next) {
      try {
        if (!req.user?.id) {
          return unauthorized(res, req);
        }
        const roles = Array.isArray(req.user.roles)
          ? req.user.roles.map((r) => String(r).toLowerCase())
          : [];
        if (roles.includes('admin')) {
          return next();
        }

        const resolved = await resolveScope(req);
        if (!resolved || (!resolved.cinemaId && !resolved.clusterId)) {
          return sendErrorResponse(res, req, 404, 'RESOURCE_NOT_FOUND', 'Resource not found');
        }

        let targetClusterId = resolved.clusterId ? String(resolved.clusterId) : null;
        if (!targetClusterId && resolved.cinemaId) {
          const cinema = await database('cinemas')
            .where({ id: String(resolved.cinemaId) })
            .first('cluster_id');
          if (!cinema) {
            return sendErrorResponse(res, req, 404, 'RESOURCE_NOT_FOUND', 'Resource not found');
          }
          targetClusterId = String(cinema.cluster_id);
        }

        const userClusterIds = Array.isArray(req.user.clusterIds)
          ? req.user.clusterIds.map(String)
          : [];
        if (!userClusterIds.includes(targetClusterId)) {
          if (deniedStatus === 403) {
            return sendErrorResponse(
              res,
              req,
              403,
              'FORBIDDEN',
              'Access denied for this cinema cluster',
            );
          }
          return sendErrorResponse(res, req, 404, 'RESOURCE_NOT_FOUND', 'Resource not found');
        }

        req.scope = Object.freeze({
          clusterId: targetClusterId,
          cinemaId: resolved.cinemaId ? String(resolved.cinemaId) : null,
          resourceId: resolved.resourceId ? String(resolved.resourceId) : null,
        });
        return next();
      } catch (error) {
        return next(error);
      }
    };
  }

  function requireOwner(resolveOwnerId) {
    if (typeof resolveOwnerId !== 'function') {
      throw new TypeError('requireOwner requires an owner resolver function');
    }
    return async function requireOwnerMiddleware(req, res, next) {
      try {
        if (!req.user?.id) {
          return unauthorized(res, req);
        }
        const ownerId = await resolveOwnerId(req);
        if (!ownerId || String(ownerId) !== String(req.user.id)) {
          return sendErrorResponse(res, req, 404, 'RESOURCE_NOT_FOUND', 'Resource not found');
        }
        return next();
      } catch (error) {
        if (error instanceof AppError) {
          return sendErrorResponse(
            res,
            req,
            error.status,
            error.code,
            error.message,
            error.details,
          );
        }
        return next(error);
      }
    };
  }

  return Object.freeze({
    authenticate,
    optionalAuthenticate,
    authorize,
    scopeToCinema,
    requireOwner,
  });
}
