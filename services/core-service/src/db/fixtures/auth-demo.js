import bcrypt from 'bcrypt';

export const ROLE_IDS = Object.freeze({
  customer: '00000000-0000-4000-8000-000000000001',
  staff: '00000000-0000-4000-8000-000000000002',
  manager: '00000000-0000-4000-8000-000000000003',
  admin: '00000000-0000-4000-8000-000000000004',
});

export const DEMO_USERS = {
  admin: {
    id: '60000000-0000-4000-8000-000000000001',
    email: 'admin@example.test',
    full_name: 'Demo Admin',
  },
  customer: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'demo@example.test',
    full_name: 'Demo Customer',
  },
  manager: {
    id: '60000000-0000-4000-8000-000000000002',
    email: 'manager@example.test',
    full_name: 'Demo Manager',
  },
  staff: {
    id: '60000000-0000-4000-8000-000000000003',
    email: 'staff@example.test',
    full_name: 'Demo Staff',
  },
};

export function demoSeedPassword(env = process.env) {
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') return null;
  const password = env.CORE_SEED_DEMO_PASSWORD;
  if (!password || password.length < 12 || Buffer.byteLength(password) > 72) {
    throw new Error(
      'CORE_SEED_DEMO_PASSWORD must have at least 12 characters and at most 72 bytes',
    );
  }
  return password;
}

export async function seedDemoUser(trx, role, password) {
  const user = DEMO_USERS[role];
  const userRole = { user_id: user.id, role_id: ROLE_IDS[role] };
  const matches = await trx('users')
    .where({ id: user.id })
    .orWhereRaw('lower(btrim(email)) = ?', [user.email])
    .forUpdate();

  if (matches.length) {
    const [existing] = matches;
    const assignedRoles = await trx('user_roles')
      .join('roles', 'user_roles.role_id', 'roles.id')
      .where('user_roles.user_id', user.id)
      .select('roles.id', 'roles.code')
      .orderBy('roles.id');
    if (
      matches.length !== 1 ||
      existing.id !== user.id ||
      existing.email !== user.email ||
      existing.full_name !== user.full_name ||
      existing.status !== 'ACTIVE' ||
      !existing.email_verified_at ||
      assignedRoles.length !== 1 ||
      assignedRoles[0]?.id !== ROLE_IDS[role] ||
      assignedRoles[0]?.code !== role ||
      typeof existing.password_hash !== 'string' ||
      !(await bcrypt.compare(password, existing.password_hash))
    ) {
      throw new Error(`TV1 demo user fixture conflict for ${role}`);
    }
    return false;
  }

  // Match the Foundation password policy without adding an authentication module.
  await trx('users').insert({
    ...user,
    password_hash: await bcrypt.hash(password, 12),
    status: 'ACTIVE',
    email_verified_at: trx.fn.now(),
  });
  await trx('user_roles').insert(userRole);
  return true;
}
