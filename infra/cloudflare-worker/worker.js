export const DEFAULT_CORE_SERVICE_ORIGIN = 'https://cinebook-core.onrender.com';

export const PROXY_PREFIXES = Object.freeze(['/api/', '/ws/', '/share/movies/', '/docs/']);
export const PROXY_EXACT_PATHS = Object.freeze(['/health', '/ready', '/docs', '/openapi.json']);

const UUID_REGEX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const BOOKING_CODE_REGEX = /\bCBK[A-Z0-9]{4,16}\b/gi;
const TICKET_CODE_REGEX = /\bTK[A-Z0-9]{4,16}\b/gi;
const OPAQUE_SEGMENT_REGEX = /[A-Za-z0-9_-]{24,}/g;

export function isProxyPath(pathname) {
  if (typeof pathname !== 'string' || pathname.length === 0) {
    return false;
  }
  return (
    PROXY_EXACT_PATHS.includes(pathname) ||
    PROXY_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

export function redactPathname(pathname) {
  if (typeof pathname !== 'string' || pathname.length === 0) {
    return '/';
  }
  return pathname
    .replace(UUID_REGEX, ':uuid')
    .replace(BOOKING_CODE_REGEX, ':bookingCode')
    .replace(TICKET_CODE_REGEX, ':ticketCode')
    .replace(OPAQUE_SEGMENT_REGEX, ':token');
}

export function resolveUpstreamOrigin(env) {
  const raw =
    typeof env?.CORE_SERVICE_ORIGIN === 'string' && env.CORE_SERVICE_ORIGIN.trim().length > 0
      ? env.CORE_SERVICE_ORIGIN.trim()
      : DEFAULT_CORE_SERVICE_ORIGIN;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TypeError('CORE_SERVICE_ORIGIN is not a valid URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new TypeError('CORE_SERVICE_ORIGIN must use https://');
  }
  if (parsed.username || parsed.password) {
    throw new TypeError('CORE_SERVICE_ORIGIN must not include credentials');
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new TypeError('CORE_SERVICE_ORIGIN must be an exact origin without path or query');
  }

  return parsed.origin;
}

export function buildUpstreamRequest(request, upstreamOrigin) {
  const url = new URL(request.url);
  const targetUrl = `${upstreamOrigin}${url.pathname}${url.search}`;
  const headers = new Headers(request.headers);

  headers.set('X-Forwarded-Host', url.host);
  headers.set('X-Forwarded-Proto', url.protocol.replace(':', ''));
  headers.delete('host');

  const isBodylessMethod = request.method === 'GET' || request.method === 'HEAD';
  const hasStreamBody = !isBodylessMethod && request.body !== null;

  return new Request(targetUrl, {
    method: request.method,
    headers,
    body: hasStreamBody ? request.body : undefined,
    ...(hasStreamBody ? { duplex: 'half' } : {}),
    redirect: 'manual',
  });
}

function createJsonErrorResponse(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);

  // Same-origin reverse proxy to Render core-service so HttpOnly + Secure + SameSite=Strict
  // refresh tokens, guest seat-hold cookies, WebSocket upgrades, SSR share pages, and Swagger UI share one origin.
  if (!isProxyPath(url.pathname)) {
    return env.ASSETS.fetch(request);
  }

  let upstreamOrigin;
  try {
    upstreamOrigin = resolveUpstreamOrigin(env);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'upstream_origin_invalid',
        pathname: redactPathname(url.pathname),
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }),
    );
    return createJsonErrorResponse(502, 'UPSTREAM_MISCONFIGURED', 'Upstream origin is invalid');
  }

  const upstreamRequest = buildUpstreamRequest(request, upstreamOrigin);
  try {
    return await fetchImpl(upstreamRequest);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'upstream_proxy_error',
        method: request.method,
        pathname: redactPathname(url.pathname),
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }),
    );
    return createJsonErrorResponse(502, 'BAD_GATEWAY', 'Upstream service unavailable');
  }
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};
