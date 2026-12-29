import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
export async function loadSeededTemplates() {
  let inserted = [];
  const trx = () => ({
    insert: (rows) => {
      inserted = rows;
      return { onConflict: () => ({ ignore: async () => {} }) };
    },
    where: () => ({
      pluck: async () => inserted.map((row) => row.code),
    }),
  });
  await seed({ transaction: (callback) => callback(trx) });
  return Object.fromEntries(inserted.map((row) => [row.code, row]));
}
