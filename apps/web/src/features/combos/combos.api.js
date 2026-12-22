import { apiRequest } from '../../lib/api-client.js';
import { getAuthCacheScope } from '../cinemas/cinemas.api.js';

export const comboQueryKeys = {
  all: ['tv2-combos'],
  list: (params = {}, accessToken) => [
    'tv2-combos',
    getAuthCacheScope(accessToken),
    'list',
    params,
  ],
};

export function listCombos(params = {}, accessToken) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/combos${suffix}`, { accessToken });
}

export function createCombo(body, accessToken) {
  return apiRequest('/admin/combos', { method: 'POST', body, accessToken });
}

export function updateCombo(comboId, body, accessToken) {
  return apiRequest(`/admin/combos/${comboId}`, { method: 'PATCH', body, accessToken });
}
