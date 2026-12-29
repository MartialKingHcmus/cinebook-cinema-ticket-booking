import { describe, expect, it } from 'vitest';
import { createAuthRepository } from '../src/modules/auth/auth.repository.js';

function createMockDatabase({ adminRows, targetUser, targetRoles }) {
  const forUpdateCalls = [];
  let userRolesDeleted = false;
  let userRolesInserted = false;

  const makeChain = (table) => {
    let isJoined = false;
    let selectedCols = [];
    const rows =
      table === 'roles'
        ? targetRoles.map((code, idx) => ({ id: `role-${idx}`, code }))
        : table === 'users'
          ? [targetUser]
          : [];

    const resolveRows = () => {
      if (table === 'user_roles' && isJoined && selectedCols.includes('users.id')) {
        return adminRows;
      }
      if (table === 'user_roles' && isJoined) {
        return targetRoles.map((code) => ({ code }));
      }
      return rows;
    };

    const chain = {
      join: () => {
        isJoined = true;
        return chain;
      },
      where: () => chain,
      whereIn: () => chain,
      whereNull: () => chain,
      orderBy: () => chain,
      forUpdate: (...args) => {
        forUpdateCalls.push({ table, isJoined, args });
        return chain;
      },
      select: (...cols) => {
        selectedCols = cols;
        return chain;
      },
      first: async () => resolveRows()[0] ?? null,
      update: () => chain,
      returning: async () => [{ ...targetUser, status: 'LOCKED' }],
      del: async () => {
        if (table === 'user_roles') userRolesDeleted = true;
        return 1;
      },
      insert: async () => {
        if (table === 'user_roles') userRolesInserted = true;
        return [1];
      },
      then: (onFulfilled, onRejected) =>
        Promise.resolve(resolveRows()).then(onFulfilled, onRejected),
    };
    return chain;
  };

  const trx = (table) => makeChain(table);
  trx.raw = async () => ({ rows: [] });
  trx.fn = { now: () => new Date() };

  const database = {
    transaction: async (fn) => fn(trx),
  };

  return {
    database,
    forUpdateCalls,
    mutatedRoles: () => ({ userRolesDeleted, userRolesInserted }),
  };
}

describe('Auth governed ACL compatibility (assertNotLastActiveAdmin)', () => {
  it('locks only users via forUpdate("users") during updateUserStatus for sole active admin', async () => {
    const mock = createMockDatabase({
      adminRows: [{ id: 'admin-1' }],
      targetUser: { id: 'admin-1', status: 'ACTIVE', email: 'admin@example.test' },
      targetRoles: ['admin'],
    });
    const repo = createAuthRepository(mock.database);

    await expect(
      repo.updateUserStatus({ userId: 'admin-1', status: 'LOCKED' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'LAST_ADMIN_REQUIRED',
    });

    const joinedLocks = mock.forUpdateCalls.filter((c) => c.table === 'user_roles' && c.isJoined);
    expect(joinedLocks).toEqual([{ table: 'user_roles', isJoined: true, args: ['users'] }]);
  });

  it('locks only users via forUpdate("users") during replaceUserRoles for sole active admin', async () => {
    const mock = createMockDatabase({
      adminRows: [{ id: 'admin-1' }],
      targetUser: { id: 'admin-1', status: 'ACTIVE', email: 'admin@example.test' },
      targetRoles: ['admin'],
    });
    const repo = createAuthRepository(mock.database);

    await expect(
      repo.replaceUserRoles({ userId: 'admin-1', roles: ['customer'] }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'LAST_ADMIN_REQUIRED',
    });

    const joinedLocks = mock.forUpdateCalls.filter((c) => c.table === 'user_roles' && c.isJoined);
    expect(joinedLocks).toEqual([{ table: 'user_roles', isJoined: true, args: ['users'] }]);
    expect(mock.mutatedRoles()).toEqual({ userRolesDeleted: false, userRolesInserted: false });
  });
});
