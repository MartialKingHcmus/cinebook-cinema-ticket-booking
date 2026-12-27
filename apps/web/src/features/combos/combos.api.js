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

function buildComboSearchParams(params) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
  }
  return qs.toString() ? `?${qs.toString()}` : '';
}

export function listAdminCombos(params = {}, accessToken) {
  return apiRequest(`/admin/combos${buildComboSearchParams(params)}`, { accessToken });
}

export function listCombos(params = {}, accessToken) {
  return apiRequest(`/combos${buildComboSearchParams(params)}`, { accessToken });
}

export function createCombo(body, accessToken) {
  return apiRequest('/admin/combos', { method: 'POST', body, accessToken });
}

export function updateCombo(comboId, body, accessToken) {
  return apiRequest(`/admin/combos/${comboId}`, { method: 'PATCH', body, accessToken });
}
