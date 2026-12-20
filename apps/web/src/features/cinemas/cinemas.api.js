import { apiRequest } from '../../lib/api-client.js';

export const cinemaQueryKeys = {
  all: ['tv2-cinemas'],
  clusters: (params = {}) => ['tv2-cinemas', 'clusters', params],
  cinemas: (params = {}) => ['tv2-cinemas', 'list', params],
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
  return apiRequest(`/cinemas${buildSearchParams(params)}`, { accessToken });
}

export function createCinema(body, accessToken) {
  return apiRequest('/admin/cinemas', { method: 'POST', body, accessToken });
}

export function updateCinema(cinemaId, body, accessToken) {
  return apiRequest(`/admin/cinemas/${cinemaId}`, { method: 'PATCH', body, accessToken });
}

