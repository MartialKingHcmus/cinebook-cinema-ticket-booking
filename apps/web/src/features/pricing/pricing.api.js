import { apiRequest } from '../../lib/api-client.js';
import { getAuthCacheScope } from '../cinemas/cinemas.api.js';

export const pricingQueryKeys = {
  all: ['tv2-pricing'],
  rules: (params = {}, accessToken) => [
    'tv2-pricing',
    getAuthCacheScope(accessToken),
    'rules',
    params,
  ],
};

export function listPricingRules(params = {}, accessToken) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/admin/pricing-rules${suffix}`, { accessToken });
}

export function createPricingRule(body, accessToken) {
  return apiRequest('/admin/pricing-rules', { method: 'POST', body, accessToken });
}

export function updatePricingRule(ruleId, body, accessToken) {
  return apiRequest(`/admin/pricing-rules/${ruleId}`, { method: 'PATCH', body, accessToken });
}

export function quoteSeatPrices(body, accessToken) {
  return apiRequest('/pricing/quote', { method: 'POST', body, accessToken });
}
