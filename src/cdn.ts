import { randomUUID } from 'node:crypto';
import type { MezonClient } from 'mezon-sdk';

const LIFETIME_MS = 5 * 60 * 60 * 1000;
const RENEW_BEFORE_MS = 10 * 60 * 1000;
const DEFAULT_MAX_WAIT_MS = 180_000;
const RETRY_BACKOFF_MS = [3_000, 5_000, 8_000, 12_000, 15_000, 20_000, 25_000, 30_000];

const MEZON_HEADERS = {
  Origin: 'https://mezon.ai',
  Referer: 'https://mezon.ai/',
};

const NO_CACHE_HEADERS = {
  ...MEZON_HEADERS,
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
};

const sigCache = new Map<string, { signature: string; renewAt: number }>();

export type ResolvedMediaSource =
  | { kind: 'buffer'; bytes: Buffer }
  | { kind: 'hls'; playlistUrl: string };

type HlsCheckResult =
  | { ready: true; playlistUrl: string; status: number }
  | { ready: false; status: number | null; error?: string };

type DirectAttemptResult =
  | { ok: true; res: Response; status: number }
  | { ok: false; res: Response | null; status: number | null; error?: string };

function signatureExpiresAt(signature: string): number | null {
  const seconds = /^(\d{9,})-/.exec(signature)?.[1];
  return seconds ? Number(seconds) * 1000 : null;
}

function signedCdnUrl(url: string, signature: string): string {
  let raw = signature;
  try {
    raw = decodeURIComponent(signature);
  } catch {
    // already raw
  }
  return `${url.split('?')[0]}?${encodeURIComponent(raw)}`;
}

function uncachedUrl(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}nocache=${randomUUID()}`;
}

function safeUrlLabel(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}${u.search ? '?<query>' : ''}`;
  } catch {
    return url.slice(0, 120);
  }
}

function formatStatus(status: number | null, error?: string): string {
  if (status !== null) return `HTTP ${status}`;
  return error ? `ERR(${error})` : 'ERR';
}

function isRetryableStatus(status: number | null, allowForbidden = false): boolean {
  if (status === null) return true;
  if (status === 404 || status === 408 || status === 429 || status >= 500) return true;
  if (allowForbidden && (status === 401 || status === 403)) return true;
  return false;
}

/**
 * Mezon transcodes uploaded videos into HLS streams at:
 *   https://cdn.mezon.ai/hls/<channel_hex>/<file>/master.m3u8
 */
export function buildMezonHlsUrl(attachmentUrl: string): string | null {
  try {
    const u = new URL(attachmentUrl);
    if (!u.hostname.includes('mezon')) return null;
    if (u.pathname.startsWith('/hls/')) {
      return u.pathname.endsWith('.m3u8')
        ? `${u.origin}${u.pathname}`
        : `${u.origin}${u.pathname.replace(/\/$/, '')}/master.m3u8`;
    }
    return `${u.origin}/hls${u.pathname}/master.m3u8`;
  } catch {
    return null;
  }
}

function extractFirstVariantPlaylistUrl(masterUrl: string, body: string): string | null {
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.split('?')[0].endsWith('.m3u8')) {
      try {
        return new URL(line, masterUrl).toString();
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function getCdnSignature(
  client: MezonClient,
  channelId: string,
  fresh = false
): Promise<string | null> {
  const cached = sigCache.get(channelId);
  if (!fresh && cached && cached.renewAt > Date.now()) {
    return cached.signature;
  }
  try {
    const res = await client.generateCDNSignature({ channel_id: channelId });
    const signature = res?.signature;
    if (!signature) return null;
    const expiresAt = signatureExpiresAt(signature) ?? Date.now() + LIFETIME_MS;
    sigCache.set(channelId, { signature, renewAt: expiresAt - RENEW_BEFORE_MS });
    return signature;
  } catch (err) {
    console.warn('[CDN] Failed to generate signature:', err instanceof Error ? err.message : err);
    return null;
  }
}

async function fetchPlaylistText(
  url: string,
  timeoutMs: number
): Promise<{ ok: boolean; status: number | null; body: string; error?: string }> {
  try {
    const res = await fetch(url, {
      headers: NO_CACHE_HEADERS,
      signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
    });
    if (res.ok) {
      const body = await res.text();
      return { ok: true, status: res.status, body };
    }
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: res.status, body: '' };
  } catch (err) {
    return {
      ok: false,
      status: null,
      body: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Checks whether a Mezon HLS master playlist (and its first child playlist, if any) is ready.
 * Always probes with a unique cache-busting query string + Cache-Control: no-cache so we never
 * hit or poison nginx negative 404 caching on the bare master.m3u8 URL.
 */
async function checkHlsReady(
  client: MezonClient,
  channelId: string,
  masterUrl: string,
  timeoutMs: number
): Promise<HlsCheckResult> {
  let probeUrl = uncachedUrl(masterUrl);
  let usedSig: string | null = null;
  let result = await fetchPlaylistText(probeUrl, timeoutMs);

  // Fallback in case CDN rejects unexpected query params on /hls/
  if ((result.status === 400 || result.status === 403) && probeUrl !== masterUrl) {
    probeUrl = masterUrl;
    result = await fetchPlaylistText(probeUrl, timeoutMs);
  }

  // Fallback to signed HLS URL if channel/CDN requires authentication
  if (result.status === 401 || result.status === 403) {
    const sig = await getCdnSignature(client, channelId, true);
    if (sig) {
      usedSig = sig;
      probeUrl = signedCdnUrl(masterUrl, sig);
      result = await fetchPlaylistText(probeUrl, timeoutMs);
    }
  }

  if (!result.ok) {
    return { ready: false, status: result.status, error: result.error };
  }
  if (!result.body.includes('#EXTM3U')) {
    return { ready: false, status: result.status, error: 'missing #EXTM3U header' };
  }

  // If master.m3u8 references a variant playlist (e.g. index.m3u8), verify it is uploaded too
  const variantUrl = extractFirstVariantPlaylistUrl(probeUrl, result.body);
  if (variantUrl) {
    const variantProbeUrl = usedSig ? signedCdnUrl(variantUrl, usedSig) : uncachedUrl(variantUrl);
    const variantRes = await fetchPlaylistText(variantProbeUrl, timeoutMs);
    if (!variantRes.ok || !variantRes.body.includes('#EXTM3U')) {
      return {
        ready: false,
        status: variantRes.status,
        error: variantRes.error || 'variant playlist not ready',
      };
    }
  }

  return { ready: true, playlistUrl: probeUrl, status: result.status ?? 200 };
}

async function tryFetchDirect(
  url: string,
  timeoutMs: number,
  noCache = false
): Promise<DirectAttemptResult> {
  try {
    const res = await fetch(url, {
      headers: noCache ? NO_CACHE_HEADERS : MEZON_HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      return { ok: true, res, status: res.status };
    }
    await res.body?.cancel().catch(() => {});
    return { ok: false, res: null, status: res.status };
  } catch (err) {
    return {
      ok: false,
      res: null,
      status: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Resolves a Mezon attachment to either a downloaded Buffer (audio / direct file)
 * or an HLS master playlist URL (transcoded Mezon video).
 */
export async function resolveAttachmentMedia(
  client: MezonClient,
  channelId: string,
  url: string,
  isVideo: boolean,
  maxBytes: number,
  timeoutMs: number,
  maxWaitMs = DEFAULT_MAX_WAIT_MS
): Promise<ResolvedMediaSource> {
  const startedAt = Date.now();
  const effectiveMaxWaitMs =
    Number.isFinite(maxWaitMs) && maxWaitMs > 0 ? maxWaitMs : DEFAULT_MAX_WAIT_MS;
  const hlsUrl = isVideo ? buildMezonHlsUrl(url) : null;
  const hasExistingQuery = url.includes('?');
  console.log(`[CDN] Resolving ${safeUrlLabel(url)} (isVideo=${isVideo})`);

  let lastHls: HlsCheckResult | null = null;

  // 1. For video attachments on Mezon CDN, probe HLS stream first (cache-busted)
  if (hlsUrl) {
    lastHls = await checkHlsReady(client, channelId, hlsUrl, timeoutMs);
    if (lastHls.ready) {
      console.log(`[CDN] Found HLS stream: ${safeUrlLabel(lastHls.playlistUrl)}`);
      return { kind: 'hls', playlistUrl: lastHls.playlistUrl };
    }
    console.log(`[CDN] Initial HLS probe: ${formatStatus(lastHls.status, lastHls.error)}`);
  }

  // 2. Try direct download (audio files or non-HLS videos)
  const initialSig = hasExistingQuery ? null : await getCdnSignature(client, channelId, false);
  let direct = await tryFetchDirect(
    initialSig ? signedCdnUrl(url, initialSig) : url,
    timeoutMs,
    false
  );
  console.log(
    `[CDN] Direct attempt (${initialSig ? 'signed' : 'raw'}): ${formatStatus(direct.status, direct.ok ? undefined : direct.error)}`
  );

  if (!direct.ok && initialSig) {
    const rawAttempt = await tryFetchDirect(url, timeoutMs, false);
    if (rawAttempt.ok) direct = rawAttempt;
  }

  if (!direct.ok && !hasExistingQuery && (direct.status === 401 || direct.status === 403)) {
    const freshSig = await getCdnSignature(client, channelId, true);
    if (freshSig) {
      direct = await tryFetchDirect(signedCdnUrl(url, freshSig), timeoutMs, true);
    }
  }

  // 3. Retry with backoff while Mezon finishes uploading or HLS transcoding
  let attempt = 0;
  while (!direct.ok) {
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= effectiveMaxWaitMs) break;

    const canRetryHls = Boolean(hlsUrl && isRetryableStatus(lastHls?.status ?? null, true));
    const canRetryDirect = isRetryableStatus(direct.status, false);
    if (!canRetryHls && !canRetryDirect) break;

    const baseDelay = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)];
    const remainingMs = effectiveMaxWaitMs - elapsedMs;
    const waitMs = Math.min(baseDelay, remainingMs);
    attempt += 1;

    const statusSummary = hlsUrl
      ? `direct=${formatStatus(direct.status, direct.error)}, hls=${formatStatus(lastHls?.status ?? null, lastHls?.ready ? undefined : lastHls?.error)}`
      : `direct=${formatStatus(direct.status, direct.error)}`;
    console.warn(
      `[CDN] Not ready yet (${statusSummary}), retrying in ${waitMs}ms (attempt ${attempt}, elapsed ${(elapsedMs / 1000).toFixed(1)}s/${Math.round(effectiveMaxWaitMs / 1000)}s)...`
    );

    await new Promise((r) => setTimeout(r, waitMs));

    if (hlsUrl) {
      lastHls = await checkHlsReady(client, channelId, hlsUrl, timeoutMs);
      if (lastHls.ready) {
        const readyAfterSec = ((Date.now() - startedAt) / 1000).toFixed(1);
        console.log(
          `[CDN] Found HLS stream after ${readyAfterSec}s (attempt ${attempt}): ${safeUrlLabel(lastHls.playlistUrl)}`
        );
        return { kind: 'hls', playlistUrl: lastHls.playlistUrl };
      }
    }

    if (canRetryDirect || !hlsUrl) {
      if (hasExistingQuery) {
        direct = await tryFetchDirect(uncachedUrl(url), timeoutMs, true);
      } else {
        const freshSig = await getCdnSignature(client, channelId, true);
        const signedOrUncached = freshSig ? signedCdnUrl(url, freshSig) : uncachedUrl(url);
        direct = await tryFetchDirect(signedOrUncached, timeoutMs, true);
      }
    }
  }

  if (!direct.ok) {
    const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const details = hlsUrl
      ? `direct=${formatStatus(direct.status, direct.error)}, hls=${formatStatus(lastHls?.status ?? null, lastHls?.ready ? undefined : lastHls?.error)}`
      : `direct=${formatStatus(direct.status, direct.error)}`;
    throw new Error(
      `CDN download failed after ${totalSec}s (${details}) for ${safeUrlLabel(url)}`
    );
  }

  const res = direct.res;
  const declaredLength = Number(res.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) {
    throw new Error(`Attachment too large (${(declaredLength / 1024 / 1024).toFixed(1)} MB)`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) {
    throw new Error('Downloaded attachment is empty');
  }
  if (buf.length > maxBytes) {
    throw new Error(`Attachment exceeds limit (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
  }
  return { kind: 'buffer', bytes: buf };
}
