const baseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api/v1';

export async function apiRequest(path, { accessToken, body, ...options } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    credentials: 'include',
    ...options,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...options.headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok)
    throw Object.assign(new Error(payload?.error?.message || 'Yêu cầu thất bại'), {
      status: response.status,
      code: payload?.error?.code,
      requestId: payload?.error?.requestId,
    });
  return payload;
}
