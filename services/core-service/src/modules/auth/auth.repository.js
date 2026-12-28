import { randomUUID } from 'node:crypto';
import { AppError } from '@cinebook/contracts/http-errors';

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function escapeLikeLiteral(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function formatUserSummary(row, roles) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    status: row.status,
    roles: [...roles],
  };
}

function formatUserProfile(row, roles) {
  return {
    ...formatUserSummary(row, roles),
    phone: row.phone ?? null,
    emailVerifiedAt: toIsoOrNull(row.email_verified_at),
    createdAt: toIsoOrNull(row.created_at),
    updatedAt: toIsoOrNull(row.updated_at),
  };
}

async function readUserRoles(trx, userId) {
  const rows = await trx('user_roles')
    .join('roles', 'user_roles.role_id', 'roles.id')
    .where('user_roles.user_id', userId)
    .select('roles.code')
    .orderBy('roles.code', 'asc');
  return rows.map((r) => r.code);
}

async function lockAdminRoleGuard(trx) {
  // Serialize admin lock/demotion mutations via transaction-scoped advisory lock before locking user rows
  // so concurrent transactions cannot race past the last-active-admin invariant while keeping `roles` SELECT-only for cb_core_app.
  if (typeof trx.raw === 'function') {
    await trx.raw(
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cinebook:auth:admin_role_guard', 0))",
    );
    return;
  }
  await trx('roles').where({ code: 'admin' }).forUpdate().first('id');
}

async function assertNotLastActiveAdmin(trx, userId) {
  const activeAdmins = await trx('user_roles')
    .join('roles', 'user_roles.role_id', 'roles.id')
    .join('users', 'user_roles.user_id', 'users.id')
    .where('roles.code', 'admin')
    .where('users.status', 'ACTIVE')
    .orderBy('users.id', 'asc')
    .forUpdate('users')
    .select('users.id');
  const remaining = activeAdmins.filter((row) => String(row.id) !== String(userId));
  if (remaining.length === 0) {
    throw new AppError(409, 'LAST_ADMIN_REQUIRED', 'At least one active admin account is required');
  }
}

async function revokeAllUserSessionsInTrx(trx, userId, now) {
  const familyRows = await trx('refresh_token_families')
    .where({ user_id: userId })
    .whereNull('revoked_at')
    .select('id');
  if (familyRows.length === 0) return 0;

  const familyIds = familyRows.map((f) => f.id);
  await trx('refresh_token_families').whereIn('id', familyIds).update({ revoked_at: now });
  await trx('refresh_tokens')
    .whereIn('family_id', familyIds)
    .whereNull('revoked_at')
    .update({ revoked_at: now });
  return familyIds.length;
}

export function createAuthRepository(database) {
  if (!database) {
    throw new TypeError('createAuthRepository requires a database handle');
  }

  return Object.freeze({
    async registerCustomer({
      email,
      passwordHash,
      fullName,
      phone = null,
      verificationTokenHash,
      verificationExpiresAt,
    }) {
      try {
        return await database.transaction(async (trx) => {
          const existing = await trx('users')
            .whereRaw('lower(btrim(email)) = ?', [email])
            .first('id');
          if (existing) {
            throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email already registered');
          }

          const customerRole = await trx('roles').where({ code: 'customer' }).first('id');
          if (!customerRole) {
            throw new AppError(500, 'INTERNAL_ERROR', 'Customer role seed is missing');
          }

          const userId = randomUUID();
          const tokenId = randomUUID();
          const now = new Date();

          const [created] = await trx('users')
            .insert({
              id: userId,
              email,
              password_hash: passwordHash,
              full_name: fullName,
              phone,
              status: 'PENDING_VERIFICATION',
              created_at: now,
              updated_at: now,
            })
            .returning(['id', 'email', 'full_name', 'status']);

          await trx('user_roles').insert({
            user_id: userId,
            role_id: customerRole.id,
          });

          await trx('email_verification_tokens').insert({
            id: tokenId,
            user_id: userId,
            token_hash: verificationTokenHash,
            expires_at: verificationExpiresAt,
            created_at: now,
          });

          return {
            userId: created.id,
            email: created.email,
            fullName: created.full_name,
            status: created.status,
            tokenId,
          };
        });
      } catch (error) {
        if (error?.code === '23505') {
          throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email already registered');
        }
        throw error;
      }
    },

    async verifyEmailByTokenHash({ tokenHash, now = new Date() }) {
      return database.transaction(async (trx) => {
        const tokenRow = await trx('email_verification_tokens')
          .where({ token_hash: tokenHash })
          .forUpdate()
          .first('*');
        if (!tokenRow) {
          throw new AppError(400, 'INVALID_TOKEN', 'Verification token is invalid');
        }
        if (tokenRow.used_at !== null) {
          throw new AppError(409, 'TOKEN_ALREADY_USED', 'Verification token has already been used');
        }
        if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
          throw new AppError(410, 'TOKEN_EXPIRED', 'Verification token has expired');
        }

        const userRow = await trx('users')
          .where({ id: tokenRow.user_id })
          .forUpdate()
          .first('id', 'status', 'email_verified_at');
        if (!userRow || userRow.status === 'LOCKED') {
          throw new AppError(403, 'ACCOUNT_LOCKED', 'Account is locked');
        }

        await trx('email_verification_tokens').where({ id: tokenRow.id }).update({ used_at: now });

        const nextVerifiedAt = userRow.email_verified_at ?? now;
        await trx('users').where({ id: userRow.id }).update({
          status: 'ACTIVE',
          email_verified_at: nextVerifiedAt,
          updated_at: now,
        });

        return {
          userId: userRow.id,
          status: 'ACTIVE',
          verifiedAt: toIsoOrNull(nextVerifiedAt),
        };
      });
    },

    async issueVerificationResendToken({ email, tokenHash, expiresAt, now = new Date() }) {
      return database.transaction(async (trx) => {
        const userRow = await trx('users')
          .whereRaw('lower(btrim(email)) = ?', [email])
          .forUpdate()
          .first('id', 'email', 'full_name', 'status');
        if (!userRow || userRow.status !== 'PENDING_VERIFICATION') {
          return null;
        }

        // Invalidate previous unused verification tokens when issuing a replacement.
        await trx('email_verification_tokens')
          .where({ user_id: userRow.id })
          .whereNull('used_at')
          .update({ used_at: now });

        const tokenId = randomUUID();
        await trx('email_verification_tokens').insert({
          id: tokenId,
          user_id: userRow.id,
          token_hash: tokenHash,
          expires_at: expiresAt,
          created_at: now,
        });

        return {
          userId: userRow.id,
          email: userRow.email,
          fullName: userRow.full_name,
          tokenId,
        };
      });
    },

    async findUserForLogin(email) {
      const userRow = await database('users')
        .whereRaw('lower(btrim(email)) = ?', [email])
        .first('id', 'email', 'password_hash', 'full_name', 'status', 'email_verified_at');
      if (!userRow) return null;
      const roles = await readUserRoles(database, userRow.id);
      return { userRow, roles };
    },

    async createRefreshSession({ userId, tokenHash, expiresAt, now = new Date() }) {
      return database.transaction(async (trx) => {
        const familyId = randomUUID();
        const tokenId = randomUUID();
        await trx('refresh_token_families').insert({
          id: familyId,
          user_id: userId,
          created_at: now,
        });
        await trx('refresh_tokens').insert({
          id: tokenId,
          family_id: familyId,
          token_hash: tokenHash,
          expires_at: expiresAt,
          created_at: now,
        });
        return { familyId, tokenId };
      });
    },

    async rotateRefreshSession({ tokenHash, nextTokenHash, nextExpiresAt, now = new Date() }) {
      return database.transaction(async (trx) => {
        const tokenRow = await trx('refresh_tokens')
          .where({ token_hash: tokenHash })
          .forUpdate()
          .first('*');
        if (!tokenRow) {
          return { outcome: 'INVALID' };
        }

        const familyRow = await trx('refresh_token_families')
          .where({ id: tokenRow.family_id })
          .forUpdate()
          .first('*');
        if (!familyRow) {
          return { outcome: 'INVALID' };
        }

        const userRow = await trx('users')
          .where({ id: familyRow.user_id })
          .forUpdate()
          .first('id', 'email', 'full_name', 'status');
        if (!userRow || userRow.status !== 'ACTIVE') {
          return { outcome: 'INVALID' };
        }

        if (tokenRow.used_at !== null) {
          // Reuse detected: revoke the entire family atomically and commit.
          await trx('refresh_token_families')
            .where({ id: familyRow.id })
            .update({
              revoked_at: familyRow.revoked_at ?? now,
              reuse_detected_at: familyRow.reuse_detected_at ?? now,
            });
          await trx('refresh_tokens')
            .where({ family_id: familyRow.id })
            .whereNull('revoked_at')
            .update({ revoked_at: now });
          return { outcome: 'REUSE_DETECTED' };
        }

        if (familyRow.revoked_at !== null || tokenRow.revoked_at !== null) {
          return { outcome: 'INVALID' };
        }

        if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
          return { outcome: 'INVALID' };
        }

        const nextTokenId = randomUUID();
        await trx('refresh_tokens').insert({
          id: nextTokenId,
          family_id: familyRow.id,
          token_hash: nextTokenHash,
          expires_at: nextExpiresAt,
          created_at: now,
        });

        await trx('refresh_tokens').where({ id: tokenRow.id }).update({
          used_at: now,
          replaced_by_id: nextTokenId,
        });

        const roles = await readUserRoles(trx, userRow.id);
        return {
          outcome: 'ROTATED',
          familyId: familyRow.id,
          user: formatUserSummary(userRow, roles),
        };
      });
    },

    async revokeSessionByTokenHash({ tokenHash, now = new Date() }) {
      if (!tokenHash) return false;
      return database.transaction(async (trx) => {
        const tokenRow = await trx('refresh_tokens')
          .where({ token_hash: tokenHash })
          .forUpdate()
          .first('family_id');
        if (!tokenRow) return false;
        await trx('refresh_token_families')
          .where({ id: tokenRow.family_id })
          .whereNull('revoked_at')
          .update({ revoked_at: now });
        await trx('refresh_tokens')
          .where({ family_id: tokenRow.family_id })
          .whereNull('revoked_at')
          .update({ revoked_at: now });
        return true;
      });
    },

    async issuePasswordResetToken({ email, tokenHash, expiresAt, now = new Date() }) {
      return database.transaction(async (trx) => {
        const userRow = await trx('users')
          .whereRaw('lower(btrim(email)) = ?', [email])
          .forUpdate()
          .first('id', 'email', 'full_name', 'status');
        if (!userRow || userRow.status !== 'ACTIVE') {
          return null;
        }
        await trx('password_reset_tokens')
          .where({ user_id: userRow.id })
          .whereNull('used_at')
          .update({ used_at: now });
        const tokenId = randomUUID();
        await trx('password_reset_tokens').insert({
          id: tokenId,
          user_id: userRow.id,
          token_hash: tokenHash,
          expires_at: expiresAt,
          created_at: now,
        });
        return {
          userId: userRow.id,
          email: userRow.email,
          fullName: userRow.full_name,
          tokenId,
        };
      });
    },

    async resetPasswordByTokenHash({ tokenHash, passwordHash, now = new Date() }) {
      return database.transaction(async (trx) => {
        const tokenRow = await trx('password_reset_tokens')
          .where({ token_hash: tokenHash })
          .forUpdate()
          .first('*');
        if (!tokenRow) {
          throw new AppError(400, 'INVALID_TOKEN', 'Password reset token is invalid');
        }
        if (tokenRow.used_at !== null) {
          throw new AppError(
            409,
            'TOKEN_ALREADY_USED',
            'Password reset token has already been used',
          );
        }
        if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
          throw new AppError(410, 'TOKEN_EXPIRED', 'Password reset token has expired');
        }

        const userRow = await trx('users')
          .where({ id: tokenRow.user_id })
          .forUpdate()
          .first('id', 'status');
        if (!userRow || userRow.status === 'LOCKED') {
          throw new AppError(403, 'ACCOUNT_LOCKED', 'Account is locked');
        }

        await trx('password_reset_tokens').where({ id: tokenRow.id }).update({ used_at: now });
        await trx('users')
          .where({ id: userRow.id })
          .update({ password_hash: passwordHash, updated_at: now });
        await revokeAllUserSessionsInTrx(trx, userRow.id, now);
        return { passwordChanged: true };
      });
    },

    async findPasswordHashById(userId) {
      return database('users').where({ id: userId }).first('id', 'password_hash', 'status');
    },

    async updatePasswordAndRevokeSessions({ userId, passwordHash, now = new Date() }) {
      return database.transaction(async (trx) => {
        await trx('users')
          .where({ id: userId })
          .update({ password_hash: passwordHash, updated_at: now });
        await revokeAllUserSessionsInTrx(trx, userId, now);
        return { passwordChanged: true };
      });
    },

    async getUserProfile(userId) {
      const row = await database('users')
        .where({ id: userId })
        .first(
          'id',
          'email',
          'full_name',
          'phone',
          'status',
          'email_verified_at',
          'created_at',
          'updated_at',
        );
      if (!row) return null;
      const roles = await readUserRoles(database, userId);
      return formatUserProfile(row, roles);
    },

    async updateUserProfile(userId, { fullName, phone, now = new Date() }) {
      return database.transaction(async (trx) => {
        const patch = { updated_at: now };
        if (fullName !== undefined) patch.full_name = fullName;
        if (phone !== undefined) patch.phone = phone;
        const [updated] = await trx('users')
          .where({ id: userId })
          .update(patch)
          .returning([
            'id',
            'email',
            'full_name',
            'phone',
            'status',
            'email_verified_at',
            'created_at',
            'updated_at',
          ]);
        if (!updated) return null;
        const roles = await readUserRoles(trx, userId);
        return formatUserProfile(updated, roles);
      });
    },

    async listUsers({ page, pageSize, q, status, sort = 'createdAt', order = 'desc' }) {
      const applyFilters = (qb) => {
        if (status) qb.where('users.status', status);
        if (q) {
          const escaped = escapeLikeLiteral(q.toLowerCase());
          qb.where((sub) => {
            sub
              .whereRaw("lower(users.email) LIKE ? ESCAPE '\\'", [`%${escaped}%`])
              .orWhereRaw("lower(users.full_name) LIKE ? ESCAPE '\\'", [`%${escaped}%`]);
          });
        }
      };

      const [{ total }] = await database('users').where(applyFilters).count({ total: '*' });
      const totalItems = Number(total);

      const sortColumn = sort === 'email' ? 'users.email' : 'users.created_at';
      const sortDirection = order === 'asc' ? 'asc' : 'desc';
      const rows = await database('users')
        .where(applyFilters)
        .select('id', 'email', 'full_name', 'status')
        .orderBy(sortColumn, sortDirection)
        .orderBy('users.id', 'asc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const userIds = rows.map((r) => r.id);
      const roleRows = userIds.length
        ? await database('user_roles')
            .join('roles', 'user_roles.role_id', 'roles.id')
            .whereIn('user_roles.user_id', userIds)
            .select('user_roles.user_id', 'roles.code')
            .orderBy('roles.code', 'asc')
        : [];
      const rolesByUser = new Map();
      for (const rr of roleRows) {
        if (!rolesByUser.has(rr.user_id)) rolesByUser.set(rr.user_id, []);
        rolesByUser.get(rr.user_id).push(rr.code);
      }

      return {
        items: rows.map((r) => formatUserSummary(r, rolesByUser.get(r.id) ?? [])),
        page,
        pageSize,
        totalItems,
      };
    },

    async getAdminUserDetail(userId) {
      const profile = await this.getUserProfile(userId);
      if (!profile) return null;
      const assignments = await database('user_cluster_assignments')
        .where({ user_id: userId })
        .select('cluster_id', 'assignment_role', 'active')
        .orderBy('cluster_id', 'asc')
        .orderBy('assignment_role', 'asc');
      return {
        ...profile,
        clusterAssignments: assignments.map((a) => ({
          clusterId: a.cluster_id,
          assignmentRole: a.assignment_role,
          active: a.active,
        })),
      };
    },

    async updateUserStatus({ userId, status, now = new Date() }) {
      return database.transaction(async (trx) => {
        if (status === 'LOCKED') {
          await lockAdminRoleGuard(trx);
        }
        const userRow = await trx('users').where({ id: userId }).forUpdate().first('*');
        if (!userRow) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
        }
        if (status === 'ACTIVE' && !userRow.email_verified_at) {
          throw new AppError(
            409,
            'EMAIL_NOT_VERIFIED',
            'Cannot activate an account whose email is not verified',
          );
        }
        const currentRoles = await readUserRoles(trx, userId);
        if (status === 'LOCKED' && userRow.status === 'ACTIVE' && currentRoles.includes('admin')) {
          await assertNotLastActiveAdmin(trx, userId);
        }
        const [updated] = await trx('users')
          .where({ id: userId })
          .update({ status, updated_at: now })
          .returning([
            'id',
            'email',
            'full_name',
            'phone',
            'status',
            'email_verified_at',
            'created_at',
            'updated_at',
          ]);
        if (status === 'LOCKED') {
          await revokeAllUserSessionsInTrx(trx, userId, now);
        }
        return formatUserProfile(updated, currentRoles);
      });
    },

    async replaceUserRoles({ userId, roles, now = new Date() }) {
      if (!Array.isArray(roles) || roles.length === 0 || new Set(roles).size !== roles.length) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Roles must be a non-empty list of unique roles',
        );
      }
      return database.transaction(async (trx) => {
        await lockAdminRoleGuard(trx);
        const userRow = await trx('users').where({ id: userId }).forUpdate().first('id', 'status');
        if (!userRow) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
        }

        const currentRoles = await readUserRoles(trx, userId);
        const removingAdmin = currentRoles.includes('admin') && !roles.includes('admin');
        if (removingAdmin && userRow.status === 'ACTIVE') {
          await assertNotLastActiveAdmin(trx, userId);
        }

        const roleCatalog = await trx('roles').whereIn('code', roles).select('id', 'code');
        const idByCode = new Map(roleCatalog.map((r) => [r.code, r.id]));
        if (idByCode.size !== roles.length) {
          throw new AppError(422, 'REFERENCE_INVALID', 'One or more role codes do not exist');
        }

        await trx('user_roles').where({ user_id: userId }).del();
        await trx('user_roles').insert(
          roles.map((code) => ({
            user_id: userId,
            role_id: idByCode.get(code),
          })),
        );
        await revokeAllUserSessionsInTrx(trx, userId, now);

        const nextRoles = await readUserRoles(trx, userId);
        return { userId, roles: nextRoles };
      });
    },

    async listUserClusterAssignments(userId) {
      const userExists = await database('users').where({ id: userId }).first('id');
      if (!userExists) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
      }
      const rows = await database('user_cluster_assignments')
        .where({ user_id: userId })
        .select('cluster_id', 'assignment_role', 'active')
        .orderBy('cluster_id', 'asc')
        .orderBy('assignment_role', 'asc');
      return {
        items: rows.map((r) => ({
          clusterId: r.cluster_id,
          assignmentRole: r.assignment_role,
          active: r.active,
        })),
      };
    },

    async replaceUserClusterAssignments({ userId, assignments, now = new Date() }) {
      if (!Array.isArray(assignments)) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Assignments must be an array');
      }
      const seenAssignmentKeys = new Set();
      for (const item of assignments) {
        const pairKey = `${item?.clusterId}:${item?.assignmentRole}`;
        if (seenAssignmentKeys.has(pairKey)) {
          throw new AppError(422, 'VALIDATION_ERROR', 'Duplicate cluster and role assignment');
        }
        seenAssignmentKeys.add(pairKey);
      }
      return database.transaction(async (trx) => {
        const userRow = await trx('users').where({ id: userId }).forUpdate().first('id');
        if (!userRow) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
        }

        const roles = await readUserRoles(trx, userId);
        for (const item of assignments) {
          if (!roles.includes(item.assignmentRole)) {
            throw new AppError(
              409,
              'ROLE_ASSIGNMENT_MISMATCH',
              'User does not hold the assigned cluster role',
            );
          }
        }

        const clusterIds = [...new Set(assignments.map((a) => a.clusterId))];
        if (clusterIds.length > 0) {
          const foundClusters = await trx('cinema_clusters').whereIn('id', clusterIds).select('id');
          if (foundClusters.length !== clusterIds.length) {
            throw new AppError(422, 'REFERENCE_INVALID', 'One or more clusters do not exist');
          }
        }

        // Deactivate existing assignments rather than hard DELETE so runtime operates within `RIU` (SELECT/INSERT/UPDATE) ACLs.
        await trx('user_cluster_assignments')
          .where({ user_id: userId, active: true })
          .update({ active: false });
        if (assignments.length > 0) {
          await trx('user_cluster_assignments')
            .insert(
              assignments.map((a) => ({
                id: randomUUID(),
                user_id: userId,
                cluster_id: a.clusterId,
                assignment_role: a.assignmentRole,
                active: a.active,
              })),
            )
            .onConflict(['user_id', 'cluster_id', 'assignment_role'])
            .merge(['active']);
        }
        await revokeAllUserSessionsInTrx(trx, userId, now);

        const nextRows = await trx('user_cluster_assignments')
          .where({ user_id: userId })
          .select('cluster_id', 'assignment_role', 'active')
          .orderBy('cluster_id', 'asc')
          .orderBy('assignment_role', 'asc');
        return {
          items: nextRows.map((r) => ({
            clusterId: r.cluster_id,
            assignmentRole: r.assignment_role,
            active: r.active,
          })),
        };
      });
    },
  });
}
