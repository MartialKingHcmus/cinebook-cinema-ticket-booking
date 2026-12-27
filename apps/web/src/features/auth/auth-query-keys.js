export const authQueryKeys = {
  profile: (sessionScope) => ['auth', sessionScope, 'profile'],
  adminUsers: (sessionScope, filters) => ['auth', sessionScope, 'admin-users', filters],
  adminUser: (sessionScope, userId) => ['auth', sessionScope, 'admin-user', userId],
  adminUserClusters: (sessionScope, userId) => [
    'auth',
    sessionScope,
    'admin-user-clusters',
    userId,
  ],
};
