import { validateTestDatabase } from '../services/core-service/tests/support/postgres-test-database.js';

const databases = [
  {
    envName: 'CORE_TEST_DATABASE_URL',
    expectedDatabase: 'cinebook_core_test',
    requiredExtension: 'btree_gist',
  },
  {
    envName: 'PAYMENT_TEST_DATABASE_URL',
    expectedDatabase: 'cinebook_payment_test',
  },
  {
    envName: 'NOTIFICATION_TEST_DATABASE_URL',
    expectedDatabase: 'cinebook_notification_test',
  },
];

for (const database of databases) {
  const result = await validateTestDatabase(database);
  console.info(
    database.envName +
      ': ' +
      result.database +
      ', PostgreSQL ' +
      result.majorVersion +
      ', isolated target verified',
  );
}
