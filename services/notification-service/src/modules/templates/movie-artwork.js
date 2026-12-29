import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_ROOT = path.resolve(__dirname, '../../../../../../apps/web/public');

export const ALLOWED_ARTWORK_HOSTS = Object.freeze(new Set(['cdn.moveek.com', 'image.tmdb.org']));
export const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;
export const MAX_ARTWORK_PIXELS = 4096 * 4096;
export const DEFAULT_ARTWORK_TIMEOUT_MS = 4000;

function hasControlCharacters(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function isSafeLocalAssetPath(rawPath) {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (trimmed.includes('\\') || trimmed.includes('?') || trimmed.includes('#')) return false;
  if (/\s/.test(trimmed) || hasControlCharacters(trimmed)) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return false;
  }
  if (decoded.includes('..') || decoded.includes('\\') || hasControlCharacters(decoded)) {
    return false;
  }
  return true;
}

export function normalizeSafeOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string') return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || /\s/.test(trimmed) || hasControlCharacters(trimmed) || trimmed.includes('\\')) {
    return null;
  }
  if (!URL.canParse(trimmed)) return null;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  return parsed.origin;
}

export function normalizeEmailArtworkUrl(rawUrl, { webOrigin } = {}) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed) || hasControlCharacters(trimmed) || trimmed.includes('\\')) {
    return null;
  }
  if (isSafeLocalAssetPath(trimmed)) {
    const origin = normalizeSafeOrigin(webOrigin);
    return origin ? `${origin}${trimmed}` : null;
  }
  if (!URL.canParse(trimmed)) return null;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (!ALLOWED_ARTWORK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  return parsed.toString();
}

export function resolveEmailQrImageUrl(qrImagePath, emailQrOrigin) {
  if (typeof qrImagePath !== 'string') return null;
  const trimmed = qrImagePath.trim();
  if (!/^\/api\/v1\/tickets\/email-qr\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{32,128}$/i.test(trimmed)) {
    return null;
  }
  const origin = normalizeSafeOrigin(emailQrOrigin);
  if (!origin) return null;
  return `${origin}${trimmed}`;
}

async function readBoundedResponseBuffer(response, maxBytes = MAX_ARTWORK_BYTES) {
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('Artwork exceeds maximum byte limit');
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > maxBytes) {
      throw new Error('Artwork exceeds maximum byte limit');
    }
    return Buffer.from(arrayBuffer);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Artwork exceeds maximum byte limit');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function buildCombinedAbortSignal(timeoutMs, externalSignal) {
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (externalSignal) signals.push(externalSignal);
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any(signals);
  }
  return signals[0];
}

async function fetchArtworkRawBuffer(
  rawUrl,
  {
    webOrigin,
    publicRoot = DEFAULT_PUBLIC_ROOT,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_ARTWORK_TIMEOUT_MS,
    signal,
    maxBytes = MAX_ARTWORK_BYTES,
  } = {},
) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  if (/\s/.test(trimmed) || hasControlCharacters(trimmed) || trimmed.includes('\\')) return null;

  if (isSafeLocalAssetPath(trimmed)) {
    const rootResolved = path.resolve(publicRoot);
    const relativeTarget = trimmed.replace(/^\/+/, '');
    const resolved = path.resolve(rootResolved, relativeTarget);
    if (resolved.startsWith(rootResolved + path.sep)) {
      try {
        const localBuf = await readFile(resolved);
        if (localBuf.byteLength > 0 && localBuf.byteLength <= maxBytes) {
          return localBuf;
        }
      } catch {
        // Fall through to HTTP fetch if configured with webOrigin
      }
    }
    const origin = normalizeSafeOrigin(webOrigin);
    if (!origin) return null;
    const localHttpUrl = `${origin}${trimmed}`;
    try {
      const res = await fetchImpl(localHttpUrl, {
        method: 'GET',
        redirect: 'error',
        signal: buildCombinedAbortSignal(timeoutMs, signal),
      });
      if (!res?.ok) {
        await res?.body?.cancel?.().catch(() => {});
        return null;
      }
      return await readBoundedResponseBuffer(res, maxBytes);
    } catch {
      return null;
    }
  }

  const safeRemoteUrl = normalizeEmailArtworkUrl(trimmed);
  if (!safeRemoteUrl) return null;
  try {
    const res = await fetchImpl(safeRemoteUrl, {
      method: 'GET',
      redirect: 'error',
      signal: buildCombinedAbortSignal(timeoutMs, signal),
    });
    if (!res?.ok) {
      await res?.body?.cancel?.().catch(() => {});
      return null;
    }
    return await readBoundedResponseBuffer(res, maxBytes);
  } catch {
    return null;
  }
}

async function processPosterBuffer(rawBuf) {
  if (!rawBuf) return null;
  try {
    return await sharp(rawBuf, { limitInputPixels: MAX_ARTWORK_PIXELS })
      .resize(240, 360, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer();
  } catch {
    return null;
  }
}

async function processBackdropBuffer(rawBuf, { blurFallback = false } = {}) {
  if (!rawBuf) return null;
  try {
    let pipeline = sharp(rawBuf, { limitInputPixels: MAX_ARTWORK_PIXELS }).resize(864, 500, {
      fit: 'cover',
      position: 'center',
    });
    if (blurFallback) {
      pipeline = pipeline.blur(20).modulate({ brightness: 0.55, saturation: 0.85 });
    } else {
      pipeline = pipeline.modulate({ brightness: 0.72 });
    }
    return await pipeline.jpeg({ quality: 78, mozjpeg: true }).toBuffer();
  } catch {
    return null;
  }
}

export async function loadBookingArtworkBuffers({
  posterUrl,
  backdropUrl,
  webOrigin,
  publicRoot = DEFAULT_PUBLIC_ROOT,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_ARTWORK_TIMEOUT_MS,
  signal,
  maxBytes = MAX_ARTWORK_BYTES,
} = {}) {
  const options = { webOrigin, publicRoot, fetchImpl, timeoutMs, signal, maxBytes };
  const [rawPoster, rawBackdrop] = await Promise.all([
    posterUrl ? fetchArtworkRawBuffer(posterUrl, options) : Promise.resolve(null),
    backdropUrl ? fetchArtworkRawBuffer(backdropUrl, options) : Promise.resolve(null),
  ]);

  const [posterBuffer, directBackdropBuffer] = await Promise.all([
    processPosterBuffer(rawPoster),
    processBackdropBuffer(rawBackdrop, { blurFallback: false }),
  ]);

  const backdropBuffer =
    directBackdropBuffer ??
    (rawPoster ? await processBackdropBuffer(rawPoster, { blurFallback: true }) : null);

  return {
    posterBuffer,
    backdropBuffer,
    usedBlurredPosterFallback: Boolean(!directBackdropBuffer && backdropBuffer),
  };
}
