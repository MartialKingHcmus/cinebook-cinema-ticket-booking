import { apiRequest } from '../../lib/api-client.js';

function dataOf(response) {
  if (!response || typeof response !== 'object' || !('data' in response)) {
    throw new TypeError('Auth API returned an invalid success envelope.');
  }
  return response.data;
}

function parseResponse(schema, value, endpoint) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new TypeError(`Auth endpoint ${endpoint} returned an invalid DTO.`);
  return parsed.data;
}

function request(path, method = 'GET', { body, accessToken, signal, query } = {}) {
  return apiRequest(path, {
    method,
    ...(body === undefined ? {} : { body }),
    ...(accessToken ? { accessToken } : {}),
    ...(signal ? { signal } : {}),
    ...(query ? { query } : {}),
    credentials: 'include',
    cache: 'no-store',
  });
}

export const authApi = {
  async register(body, options) {
    const response = await request('/auth/register', 'POST', { body, ...options });
    const { registerResponseSchema } = await import('./auth.schemas.js');
    return parseResponse(registerResponseSchema, dataOf(response), '/auth/register');
  },
  async verifyEmail(body, options) {
    return dataOf(await request('/auth/verify-email', 'POST', { body, ...options }));
  },
  async resendVerification(body, options) {
    return dataOf(await request('/auth/resend-verification', 'POST', { body, ...options }));
  },
  async login(body, options) {
    const response = await request('/auth/login', 'POST', { body, ...options });
    const { authResponseSchema } = await import('./auth.schemas.js');
    return parseResponse(authResponseSchema, dataOf(response), '/auth/login');
  },
  async refresh(options) {
    const response = await request('/auth/refresh', 'POST', { ...options });
    const { authResponseSchema } = await import('./auth.schemas.js');
    return parseResponse(authResponseSchema, dataOf(response), '/auth/refresh');
  },
  async restoreSession(options) {
    const response = await request('/auth/session', 'POST', options);
    if (response.status === 204) return null;
    const { authResponseSchema } = await import('./auth.schemas.js');
    return parseResponse(authResponseSchema, dataOf(response), '/auth/session');
  },
  async logout(options) {
    await request('/auth/logout', 'POST', { ...options });
  },
  async forgotPassword(body, options) {
    return dataOf(await request('/auth/forgot-password', 'POST', { body, ...options }));
  },
  async resetPassword(body, options) {
    return dataOf(await request('/auth/reset-password', 'POST', { body, ...options }));
  },
  async changePassword(body, accessToken, options) {
    return dataOf(
      await request('/auth/change-password', 'POST', { body, accessToken, ...options }),
    );
  },
  async getMe(accessToken, options) {
    return dataOf(await request('/users/me', 'GET', { accessToken, ...options }));
  },
  async updateMe(body, accessToken, options) {
    return dataOf(await request('/users/me', 'PATCH', { body, accessToken, ...options }));
  },
  async listAdminUsers(query, accessToken, options) {
    return await request('/admin/users', 'GET', { query, accessToken, ...options });
  },
  async getAdminUser(userId, accessToken, options) {
    return dataOf(
      await request(`/admin/users/${encodeURIComponent(userId)}`, 'GET', {
        accessToken,
        ...options,
      }),
    );
  },
  async updateAdminUserStatus(userId, body, accessToken, options) {
    return dataOf(
      await request(`/admin/users/${encodeURIComponent(userId)}/status`, 'PATCH', {
        body,
        accessToken,
        ...options,
      }),
    );
  },
  async updateAdminUserRoles(userId, body, accessToken, options) {
    return dataOf(
      await request(`/admin/users/${encodeURIComponent(userId)}/roles`, 'PUT', {
        body,
        accessToken,
        ...options,
      }),
    );
  },
  async getAdminUserClusters(userId, accessToken, options) {
    return dataOf(
      await request(`/admin/users/${encodeURIComponent(userId)}/clusters`, 'GET', {
        accessToken,
        ...options,
      }),
    );
  },
  async updateAdminUserClusters(userId, body, accessToken, options) {
    return dataOf(
      await request(`/admin/users/${encodeURIComponent(userId)}/clusters`, 'PUT', {
        body,
        accessToken,
        ...options,
      }),
    );
  },
};
