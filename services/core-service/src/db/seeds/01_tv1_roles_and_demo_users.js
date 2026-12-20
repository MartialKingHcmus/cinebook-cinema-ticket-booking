import { demoSeedPassword, ROLE_IDS, seedDemoUser } from '../fixtures/auth-demo.js';

const roleNames = {
  customer: 'Khách hàng',
  staff: 'Nhân viên',
  manager: 'Quản lý',
  admin: 'Quản trị viên',
};

export async function seed(knex) {
  const password = demoSeedPassword();
  await knex.transaction(async (trx) => {
    for (const [code, id] of Object.entries(ROLE_IDS)) {
      await trx('roles').insert({ id, code, name: roleNames[code] }).onConflict().ignore();
      const existing = await trx('roles').where({ code }).first('id');
      if (existing?.id !== id) throw new Error(`TV1 role fixture conflict for ${code}`);
    }
    if (password === null) return;
    await seedDemoUser(trx, 'admin', password);
    await seedDemoUser(trx, 'customer', password);
  });
}
