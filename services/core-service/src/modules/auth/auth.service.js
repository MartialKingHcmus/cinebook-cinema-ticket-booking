import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import { SignJWT } from 'jose';
import { AppError } from '@cinebook/contracts/http-errors';

function sha256Hex(raw) {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function generateOpaqueToken() {
  return randomBytes(32).toString('base64url');
}

// Used to keep timing consistent when login email does not exist.
const DUMMY_BCRYPT_HASH = bcrypt.hashSync('cinebook-dummy-password-never-matches', 4);

export function createAuthService({
  repository,
  privateKey,
  keyId = 'auth-k1',
  issuer = 'cinebook-core',
  audience = 'cinebook-web',
  webOrigin,
  accessTtlSeconds = 900,
  refreshTtlSeconds = 7 * 24 * 60 * 60,
  emailVerificationTtlSeconds = 24 * 60 * 60,
  passwordResetTtlSeconds = 30 * 60,
  bcryptCost = 12,
  notificationClient = null,
  throwOnNotificationUnavailable = false,
  browserBindingPolicy = null,
  clock = () => new Date(),
  logger = null,
} = {}) {
  if (!repository) {
    throw new TypeError('createAuthService requires repository');
  }
  if (!privateKey || privateKey.type !== 'private' || privateKey.algorithm?.name !== 'Ed25519') {
    throw new TypeError('createAuthService requires an Ed25519 private CryptoKey');
  }
  if (typeof webOrigin !== 'string' || !webOrigin.trim()) {
    throw new TypeError('createAuthService requires canonical webOrigin');
  }

  async function mintAccessJwt({ user, familyId, now }) {
    const iat = Math.floor(now.getTime() / 1000);
    return new SignJWT({
      iss: issuer,
      aud: audience,
      sub: user.id,
      sid: familyId,
      jti: randomUUID(),
      roles: user.roles,
      iat,
      nbf: iat,
      exp: iat + accessTtlSeconds,
    })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: keyId })
      .sign(privateKey);
  }

  async function sendEmailSafe({
    templateCode,
    recipientEmail,
    recipientName,
    actionUrl,
    expiresAt,
    idempotencyKey,
  }) {
    if (!notificationClient || typeof notificationClient.sendEmail !== 'function') {
      return false;
    }
    try {
      await notificationClient.sendEmail(
        {
          templateCode,
          recipientEmail,
          recipientName,
          payload: {
            actionUrl,
            expiresAt: expiresAt.toISOString(),
          },
        },
        { idempotencyKey },
      );
      return true;
    } catch (error) {
      logger?.warn?.(
        { errorCode: error?.code ?? 'NOTIFICATION_UNAVAILABLE' },
        'auth notification dispatch failed',
      );
      if (throwOnNotificationUnavailable) {
        throw new AppError(503, 'NOTIFICATION_UNAVAILABLE', 'Notification service is unavailable');
      }
      return false;
    }
  }

  return Object.freeze({
    assertTrustedOrigin(originHeader) {
      if (typeof originHeader !== 'string' || originHeader.trim() !== webOrigin) {
        throw new AppError(403, 'INVALID_ORIGIN', 'Request origin is not permitted');
      }
    },

    async register({ email, password, fullName, phone }) {
      const now = clock();
      const passwordHash = await bcrypt.hash(password, bcryptCost);
      const rawToken = generateOpaqueToken();
      const expiresAt = new Date(now.getTime() + emailVerificationTtlSeconds * 1000);

      const created = await repository.registerCustomer({
        email,
        passwordHash,
        fullName,
        phone,
        verificationTokenHash: sha256Hex(rawToken),
        verificationExpiresAt: expiresAt,
      });

      let verificationEmailQueued = false;
      if (notificationClient) {
        verificationEmailQueued = await sendEmailSafe({
          templateCode: 'VERIFY_EMAIL',
          recipientEmail: created.email,
          recipientName: created.fullName,
          actionUrl: `${webOrigin}/verify-email?token=${encodeURIComponent(rawToken)}`,
          expiresAt,
          idempotencyKey: `notify:verify-email:${created.tokenId}`,
        });
      }

      return {
        userId: created.userId,
        email: created.email,
        status: created.status,
        verificationEmailQueued,
        // Returned strictly for controlled in-process tests if notificationClient is absent?
        // Never exposed on HTTP DTO — stripped cleanly by router.
        _devVerificationToken: notificationClient ? undefined : rawToken,
      };
    },

    async verifyEmail({ token }) {
      const now = clock();
      return repository.verifyEmailByTokenHash({
        tokenHash: sha256Hex(token),
        now,
      });
    },

    async resendVerification({ email }) {
      const now = clock();
      const rawToken = generateOpaqueToken();
      const expiresAt = new Date(now.getTime() + emailVerificationTtlSeconds * 1000);
      const issued = await repository.issueVerificationResendToken({
        email,
        tokenHash: sha256Hex(rawToken),
        expiresAt,
        now,
      });
      if (issued && notificationClient) {
        await sendEmailSafe({
          templateCode: 'VERIFY_EMAIL',
          recipientEmail: issued.email,
          recipientName: issued.fullName,
          actionUrl: `${webOrigin}/verify-email?token=${encodeURIComponent(rawToken)}`,
          expiresAt,
          idempotencyKey: `notify:verify-email:${issued.tokenId}`,
        }).catch(() => false);
      }
      return { accepted: true };
    },

    async login({
      email,
      password,
      browserBindingHash = null,
      candidateBrowserBindingHash = null,
      incomingRefreshToken = null,
    }) {
      const now = clock();
      const found = await repository.findUserForLogin(email);
      if (!found) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const { userRow, roles } = found;
      // M3 null-safe guard (D04): keep constant-cost dummy compare if password_hash is NULL.
      if (userRow.password_hash === null) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }
      const passwordOk = await bcrypt.compare(password, userRow.password_hash);
      if (!passwordOk) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }
      if (userRow.status === 'PENDING_VERIFICATION' || !userRow.email_verified_at) {
        throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Email address has not been verified');
      }
      if (userRow.status === 'LOCKED') {
        throw new AppError(403, 'ACCOUNT_LOCKED', 'Account is locked');
      }

      const rawRefreshToken = generateOpaqueToken();
      const refreshExpiresAt = new Date(now.getTime() + refreshTtlSeconds * 1000);
      const readPolicyEnabledInTrx =
        typeof browserBindingPolicy?.readEnabledInTrx === 'function'
          ? browserBindingPolicy.readEnabledInTrx
          : null;
      const session = await repository.createRefreshSession({
        userId: userRow.id,
        tokenHash: sha256Hex(rawRefreshToken),
        expiresAt: refreshExpiresAt,
        now,
        authMethod: 'PASSWORD',
        browserBindingHash,
        candidateBrowserBindingHash: readPolicyEnabledInTrx ? candidateBrowserBindingHash : null,
        incomingRefreshTokenHash:
          readPolicyEnabledInTrx &&
          typeof incomingRefreshToken === 'string' &&
          incomingRefreshToken.length >= 16
            ? sha256Hex(incomingRefreshToken)
            : null,
        readPolicyEnabledInTrx,
      });

      const user = {
        id: userRow.id,
        email: userRow.email,
        fullName: userRow.full_name,
        status: userRow.status,
        roles,
      };
      const accessToken = await mintAccessJwt({ user, familyId: session.familyId, now });

      return {
        accessToken,
        tokenType: 'Bearer',
        expiresIn: accessTtlSeconds,
        user,
        refreshToken: rawRefreshToken,
        shouldSetBrowserCookie: Boolean(session.shouldSetBrowserCookie),
      };
    },

    async refresh({ rawRefreshToken, browserBindingHash = null }) {
      if (typeof rawRefreshToken !== 'string' || rawRefreshToken.length < 16) {
        const err = new AppError(
          401,
          'INVALID_REFRESH_TOKEN',
          'Refresh token is missing or invalid',
        );
        err.clearRefreshCookie = false;
        throw err;
      }
      const now = clock();
      const nextRawRefreshToken = generateOpaqueToken();
      const nextExpiresAt = new Date(now.getTime() + refreshTtlSeconds * 1000);

      const rotated = await repository.rotateRefreshSession({
        tokenHash: sha256Hex(rawRefreshToken),
        nextTokenHash: sha256Hex(nextRawRefreshToken),
        nextExpiresAt,
        browserBindingHash,
        now,
      });

      if (rotated.outcome === 'REUSE_DETECTED') {
        const err = new AppError(401, 'REFRESH_REUSE_DETECTED', 'Refresh token reuse detected');
        err.clearRefreshCookie = Boolean(rotated.shouldClearCookie);
        throw err;
      }
      if (rotated.outcome !== 'ROTATED') {
        const err = new AppError(
          401,
          'INVALID_REFRESH_TOKEN',
          'Refresh token is invalid or expired',
        );
        // CR-03: never emit unconditional clear cookie for stale/wrong-epoch/missing-binding 401.
        err.clearRefreshCookie = false;
        throw err;
      }

      const accessToken = await mintAccessJwt({
        user: rotated.user,
        familyId: rotated.familyId,
        now,
      });

      return {
        accessToken,
        tokenType: 'Bearer',
        expiresIn: accessTtlSeconds,
        user: rotated.user,
        refreshToken: nextRawRefreshToken,
      };
    },

    async logout({ rawRefreshToken, browserBindingHash = null }) {
      if (typeof rawRefreshToken !== 'string' || rawRefreshToken.length < 16) {
        return { shouldClearCookie: false };
      }
      const result = await repository.revokeSessionByTokenHash({
        tokenHash: sha256Hex(rawRefreshToken),
        browserBindingHash,
        now: clock(),
      });
      if (typeof result === 'boolean') {
        return { shouldClearCookie: result };
      }
      return { shouldClearCookie: Boolean(result?.shouldClearCookie) };
    },

    async forgotPassword({ email }) {
      const now = clock();
      const rawToken = generateOpaqueToken();
      const expiresAt = new Date(now.getTime() + passwordResetTtlSeconds * 1000);
      const issued = await repository.issuePasswordResetToken({
        email,
        tokenHash: sha256Hex(rawToken),
        expiresAt,
        now,
      });
      if (issued && notificationClient) {
        await sendEmailSafe({
          templateCode: 'PASSWORD_RESET',
          recipientEmail: issued.email,
          recipientName: issued.fullName,
          actionUrl: `${webOrigin}/reset-password?token=${encodeURIComponent(rawToken)}`,
          expiresAt,
          idempotencyKey: `notify:password-reset:${issued.tokenId}`,
        }).catch(() => false);
      }
      return {
        accepted: true,
        _devResetToken: issued && !notificationClient ? rawToken : undefined,
      };
    },

    async resetPassword({ token, newPassword }) {
      const now = clock();
      const passwordHash = await bcrypt.hash(newPassword, bcryptCost);
      return repository.resetPasswordByTokenHash({
        tokenHash: sha256Hex(token),
        passwordHash,
        now,
      });
    },

    async changePassword({ userId, currentPassword, newPassword }) {
      const row = await repository.findPasswordHashById(userId);
      if (!row || row.status !== 'ACTIVE') {
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }
      if (row.password_hash === null) {
        throw new AppError(403, 'FORBIDDEN', 'Local password is not configured for this account');
      }
      const ok = await bcrypt.compare(currentPassword, row.password_hash);
      if (!ok) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
      }
      const passwordHash = await bcrypt.hash(newPassword, bcryptCost);
      return repository.updatePasswordAndRevokeSessions({
        userId,
        passwordHash,
        now: clock(),
      });
    },

    async getMe(userId) {
      const profile = await repository.getUserProfile(userId);
      if (!profile) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }
      return profile;
    },

    async updateMe(userId, input) {
      const updated = await repository.updateUserProfile(userId, {
        ...input,
        now: clock(),
      });
      if (!updated) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }
      return updated;
    },

    async listUsers(query) {
      return repository.listUsers(query);
    },

    async getAdminUser(userId) {
      const detail = await repository.getAdminUserDetail(userId);
      if (!detail) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
      }
      return detail;
    },

    async updateUserStatus(userId, { status }) {
      return repository.updateUserStatus({ userId, status, now: clock() });
    },

    async updateUserRoles(userId, { roles }) {
      return repository.replaceUserRoles({ userId, roles, now: clock() });
    },

    async listUserClusters(userId) {
      return repository.listUserClusterAssignments(userId);
    },

    async updateUserClusters(userId, { assignments }) {
      return repository.replaceUserClusterAssignments({
        userId,
        assignments,
        now: clock(),
      });
    },
  });
}
