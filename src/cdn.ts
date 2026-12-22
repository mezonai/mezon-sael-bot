import { randomUUID } from 'node:crypto';
import type { MezonClient } from 'mezon-sdk';

const LIFETIME_MS = 5 * 60 * 60 * 1000;
const RENEW_BEFORE_MS = 10 * 60 * 1000;
const NOT_READY_RETRY_MS = [3_000, 5_000, 10_000, 15_000];

const MEZON_HEADERS = {
  Origin: 'https://mezon.ai',
  Referer: 'https://mezon.ai/',
};

const sigCache = new Map<string, { signature: string; renewAt: number }>();

export type ResolvedMediaSource =
  | { kind: 'buffer'; bytes: Buffer }
  | { kind: 'hls'; playlistUrl: string };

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

async function checkHlsReady(masterUrl: string, timeoutMs: number): Promise<boolean> {
  try {
    const res = await fetch(masterUrl, {
      headers: MEZON_HEADERS,
      signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
    });
    if (!res.ok) return false;
    const body = await res.text();
    return body.includes('#EXTM3U');
  } catch {
    return false;
  }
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
  timeoutMs: number
): Promise<ResolvedMediaSource> {
  const fetchUrl = (u: string) => fetch(u, { signal: AbortSignal.timeout(timeoutMs) });
  const hlsUrl = buildMezonHlsUrl(url);
  console.log(`[CDN] Resolving ${safeUrlLabel(url)} (isVideo=${isVideo})`);

  // For video attachments on Mezon CDN, check HLS stream first
  if (isVideo && hlsUrl) {
    if (await checkHlsReady(hlsUrl, timeoutMs)) {
      console.log(`[CDN] Found HLS stream: ${hlsUrl}`);
      return { kind: 'hls', playlistUrl: hlsUrl };
    }
  }

  // Try direct signed download (audio files or non-HLS videos)
  const initialSig = url.includes('?') ? null : await getCdnSignature(client, channelId, false);
  let res = await fetchUrl(initialSig ? signedCdnUrl(url, initialSig) : url);
  console.log(`[CDN] Direct attempt (${initialSig ? 'signed' : 'raw'}): HTTP ${res.status}`);

  if (!res.ok && initialSig) {
    const rawRes = await fetchUrl(url);
    if (rawRes.ok) res = rawRes;
  }

  if (res.status === 401 || res.status === 403) {
    const freshSig = await getCdnSignature(client, channelId, true);
    if (freshSig) {
      res = await fetchUrl(signedCdnUrl(url, freshSig));
    }
  }

  // Retry while Mezon finishes uploading or HLS transcoding
  for (const waitMs of NOT_READY_RETRY_MS) {
    if (res.ok) break;
    if (hlsUrl && (await checkHlsReady(hlsUrl, timeoutMs))) {
      console.log(`[CDN] Found HLS stream: ${hlsUrl}`);
      return { kind: 'hls', playlistUrl: hlsUrl };
    }
    if (res.status !== 404) break;

    console.warn(`[CDN] Not ready yet (HTTP 404), retrying in ${waitMs}ms...`);
    await new Promise((r) => setTimeout(r, waitMs));

    if (hlsUrl && (await checkHlsReady(hlsUrl, timeoutMs))) {
      console.log(`[CDN] Found HLS stream after ${waitMs}ms: ${hlsUrl}`);
      return { kind: 'hls', playlistUrl: hlsUrl };
    }

    const freshSig = await getCdnSignature(client, channelId, true);
    const nextUrl = freshSig ? signedCdnUrl(url, freshSig) : uncachedUrl(url);
    res = await fetchUrl(nextUrl);
  }

  if (!res.ok) {
    throw new Error(`CDN download failed with HTTP ${res.status} for ${safeUrlLabel(url)}`);
  }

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
