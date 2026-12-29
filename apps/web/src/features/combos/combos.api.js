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
  adminList: (params = {}, accessToken) => [
    'tv2-combos',
    getAuthCacheScope(accessToken),
    'admin-list',
    params,
  ],
};

function buildSearchParams(params) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
  }
  const search = qs.toString();
  return search ? '?' + search : '';
}

export function listCombos(params = {}, accessToken) {
  return apiRequest('/combos' + buildSearchParams(params), { accessToken });
}

export function listAdminCombos(params = {}, accessToken, { signal } = {}) {
  return apiRequest('/admin/combos' + buildSearchParams(params), { accessToken, signal });
}

export function createCombo(body, accessToken) {
  return apiRequest('/admin/combos', { method: 'POST', body, accessToken });
}

const SAFE_LOCAL_COMBO_IMAGE_RE =
  /^\/images\/combos\/[a-z0-9][a-z0-9._-]*\.(?:svg|webp|png|jpe?g)$/i;

/**
 * Validates that a combo thumbnail URL is a canonical local combo artwork asset.
 * Explicitly rejects protocol-relative URLs (`//...`), path traversal (`..`),
 * unsafe schemes (`javascript:`, `data:`), and unapproved external origins (G3-01).
 */
export function isSafeComboImageUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.includes('..')) return false;
  return SAFE_LOCAL_COMBO_IMAGE_RE.test(trimmed);
}

export function updateCombo(comboId, body, accessToken) {
  return apiRequest(`/admin/combos/${comboId}`, { method: 'PATCH', body, accessToken });
}
