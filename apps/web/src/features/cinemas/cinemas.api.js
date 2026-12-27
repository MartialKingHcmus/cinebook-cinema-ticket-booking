import { apiRequest } from '../../lib/api-client.js';

export function getAuthCacheScope(accessToken) {
  if (!accessToken || typeof accessToken !== 'string') {
    return 'public';
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < accessToken.length; i += 1) {
    hash ^= accessToken.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `auth:${(hash >>> 0).toString(16)}`;
}

export const cinemaQueryKeys = {
  all: ['tv2-cinemas'],
  clusters: (params = {}, accessToken) => [
    'tv2-cinemas',
    getAuthCacheScope(accessToken),
    'clusters',
    params,
  ],
  cinemas: (params = {}, accessToken) => [
    'tv2-cinemas',
    getAuthCacheScope(accessToken),
    'list',
    params,
  ],
  adminCinemas: (params = {}, accessToken) => [
    'tv2-cinemas',
    getAuthCacheScope(accessToken),
    'admin-list',
    params,
  ],
};

function buildSearchParams(params) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      qs.set(key, String(value));
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export function listAdminClusters(params = {}, accessToken) {
  return apiRequest(`/admin/cinema-clusters${buildSearchParams(params)}`, { accessToken });
}

export function createCluster(body, accessToken) {
  return apiRequest('/admin/cinema-clusters', { method: 'POST', body, accessToken });
}

export function updateCluster(clusterId, body, accessToken) {
  return apiRequest(`/admin/cinema-clusters/${clusterId}`, { method: 'PATCH', body, accessToken });
}

export function listCinemas(params = {}, accessToken) {
  return apiRequest('/cinemas' + buildSearchParams(params), { accessToken });
}

export function listAdminCinemas(params = {}, accessToken, { signal } = {}) {
  return apiRequest('/admin/cinemas' + buildSearchParams(params), { accessToken, signal });
}

export function createCinema(body, accessToken) {
  return apiRequest('/admin/cinemas', { method: 'POST', body, accessToken });
}

export function updateCinema(cinemaId, body, accessToken) {
  return apiRequest(`/admin/cinemas/${cinemaId}`, { method: 'PATCH', body, accessToken });
}
