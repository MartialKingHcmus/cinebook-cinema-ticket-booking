import { demoSeedPassword, DEMO_USERS, seedDemoUser } from '../fixtures/auth-demo.js';
import { CLUSTER_IDS } from './02_tv2_cinema_room_seat.js';

const assignmentIds = {
  manager: '61000000-0000-4000-8000-000000000001',
  staff: '61000000-0000-4000-8000-000000000002',
};

export async function seed(knex) {
  const password = demoSeedPassword();
  if (password === null) return;

  await knex.transaction(async (trx) => {
    const clusters = await trx('cinema_clusters')
      .whereIn('id', [CLUSTER_IDS.HCM_CENTRAL, CLUSTER_IDS.HN_CENTRAL])
      .select('id', 'code');
    if (
      !clusters.some(({ id, code }) => id === CLUSTER_IDS.HCM_CENTRAL && code === 'HCM-CENTRAL') ||
      !clusters.some(({ id, code }) => id === CLUSTER_IDS.HN_CENTRAL && code === 'HN-CENTRAL')
    ) {
      throw new Error('TV1 demo assignments require the HCM and HN clusters from Core seed 02');
    }

    for (const role of ['admin', 'customer']) {
      const existing = await trx('user_cluster_assignments')
        .where({ user_id: DEMO_USERS[role].id })
        .first();
      if (existing) {
        throw new Error('TV1 demo assignment fixture conflict for ' + role);
      }
    }

    for (const role of ['manager', 'staff']) {
      const created = await seedDemoUser(trx, role, password);
      const assignment = {
        id: assignmentIds[role],
        user_id: DEMO_USERS[role].id,
        cluster_id: CLUSTER_IDS.HCM_CENTRAL,
        assignment_role: role,
      };
      if (created) {
        await trx('user_cluster_assignments').insert(assignment);
      } else {
        const existing = await trx('user_cluster_assignments')
          .where({ user_id: DEMO_USERS[role].id })
          .select('id', 'cluster_id', 'assignment_role', 'active')
          .orderBy('id');
        if (
          existing.length !== 1 ||
          existing[0].id !== assignment.id ||
          existing[0].cluster_id !== assignment.cluster_id ||
          existing[0].assignment_role !== assignment.assignment_role ||
          existing[0].active !== true
        ) {
          throw new Error('TV1 demo assignment fixture conflict for ' + role);
        }
      }
    }
  });
}
