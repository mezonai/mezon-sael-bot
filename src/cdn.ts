import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MezonClient } from 'mezon-sdk';

const LIFETIME_MS = 5 * 60 * 60 * 1000;
const RENEW_BEFORE_MS = 10 * 60 * 1000;
const DEFAULT_MAX_WAIT_MS = 300_000;
const DEFAULT_STALL_TIMEOUT_MS = 100_000;
const ABSOLUTE_STREAM_CAP_MS = 15 * 60 * 1000;
const INITIAL_BACKOFF_MS = [1_500, 2_500, 4_000, 6_000, 8_000, 10_000, 15_000];
const STREAM_POLL_MS = 2_000;
const SEGMENT_BATCH_CONCURRENCY = 4;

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
  | { kind: 'file'; filePath: string; cleanup: () => Promise<void> };

type DirectAttemptResult =
  | { ok: true; res: Response; status: number }
  | { ok: false; res: Response | null; status: number | null; error?: string };

type ParsedMediaPlaylist = {
  mapUri: string | null;
  segments: string[];
  hasEndList: boolean;
};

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
 * Returns the HLS directory base URL (without trailing slash) for a Mezon attachment URL:
 *   https://cdn.mezon.ai/<channel_hex>/<file>  ->  https://cdn.mezon.ai/hls/<channel_hex>/<file>
 */
export function buildMezonHlsBaseUrl(attachmentUrl: string): string | null {
  try {
    const u = new URL(attachmentUrl);
    if (!u.hostname.includes('mezon') && !u.pathname.startsWith('/hls/')) return null;
    const cleanPath = u.pathname.replace(/\/$/, '');
    if (cleanPath.startsWith('/hls/')) {
      if (cleanPath.endsWith('.m3u8')) {
        return `${u.origin}${cleanPath.slice(0, cleanPath.lastIndexOf('/'))}`;
      }
      return `${u.origin}${cleanPath}`;
    }
    return `${u.origin}/hls${cleanPath}`;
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

function parseMediaPlaylist(playlistUrl: string, body: string): ParsedMediaPlaylist {
  let mapUri: string | null = null;
  const segments: string[] = [];
  let hasEndList = false;

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === '#EXT-X-ENDLIST') {
      hasEndList = true;
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = /URI="([^"]+)"/.exec(line);
      if (m?.[1]) {
        try {
          mapUri = new URL(m[1], playlistUrl).toString();
        } catch {
          // ignore malformed URI
        }
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    try {
      segments.push(new URL(line, playlistUrl).toString());
    } catch {
      // ignore malformed URI
    }
  }

  return { mapUri, segments, hasEndList };
}

function formatSegmentName(index: number): string {
  return `seg${String(index).padStart(5, '0')}.m4s`;
}

async function getCdnSignature(
  client: MezonClient | null,
  channelId: string,
  fresh = false
): Promise<string | null> {
  if (!client) return null;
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

async function fetchTextNoCache(
  url: string,
  timeoutMs: number
): Promise<{ ok: boolean; status: number | null; body: string; error?: string }> {
  try {
    const res = await fetch(uncachedUrl(url), {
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

async function fetchBinaryNoCache(
  url: string,
  timeoutMs: number
): Promise<{ ok: boolean; status: number | null; bytes: Buffer | null; error?: string }> {
  try {
    const res = await fetch(uncachedUrl(url), {
      headers: NO_CACHE_HEADERS,
      signal: AbortSignal.timeout(Math.min(timeoutMs, 30_000)),
    });
    if (res.ok) {
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length === 0) {
        return { ok: false, status: res.status, bytes: null, error: 'empty segment' };
      }
      return { ok: true, status: res.status, bytes };
    }
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: res.status, bytes: null };
  } catch (err) {
    return {
      ok: false,
      status: null,
      bytes: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function fetchBinaryWithRetry(url: string, timeoutMs: number, retries = 2): Promise<Buffer> {
  let lastErr = 'unknown error';
  for (let i = 0; i <= retries; i++) {
    const res = await fetchBinaryNoCache(url, timeoutMs);
    if (res.ok && res.bytes) return res.bytes;
    lastErr = formatStatus(res.status, res.error);
    if (i < retries) {
      await new Promise((r) => setTimeout(r, 1_000 * (i + 1)));
    }
  }
  throw new Error(`Segment download failed (${lastErr}) for ${safeUrlLabel(url)}`);
}

/**
 * Progressively downloads a Mezon fMP4 HLS stream (`init.mp4` + `seg00000.m4s`, `seg00001.m4s`, ...)
 * into a local temp `.mp4` file AS IT IS BEING UPLOADED / TRANSCODED — without waiting for
 * `master.m3u8` to appear at the very end.
 *
 * Returns null if no HLS artifacts (`index.m3u8`, `master.m3u8`, or `init.mp4`) appear within
 * the initial wait window so callers can fall back to direct file download if needed.
 */
export async function streamHlsToTempFile(
  hlsBaseUrl: string,
  options: {
    maxBytes: number;
    timeoutMs: number;
    initialWaitMs?: number;
    stallTimeoutMs?: number;
    /** Optional fallback checked while waiting for HLS to appear (handles non-HLS direct video uploads) */
    tryDirect?: () => Promise<Buffer | null>;
  }
): Promise<
  | { kind: 'file'; filePath: string; totalBytes: number; segmentCount: number; cleanup: () => Promise<void> }
  | { kind: 'buffer'; bytes: Buffer }
  | null
> {
  const {
    maxBytes,
    timeoutMs,
    initialWaitMs = DEFAULT_MAX_WAIT_MS,
    stallTimeoutMs = DEFAULT_STALL_TIMEOUT_MS,
    tryDirect,
  } = options;

  const masterUrl = `${hlsBaseUrl}/master.m3u8`;
  let mediaPlaylistUrl = `${hlsBaseUrl}/index.m3u8`;
  const defaultInitUrl = `${hlsBaseUrl}/init.mp4`;

  const startedAt = Date.now();
  let lastProgressAt = startedAt;
  let startedStreaming = false;
  let initWritten = false;
  let totalBytes = 0;
  const downloadedSegUrls = new Set<string>();
  let nextBlindSeq = 0;

  let tmpDir: string | null = null;
  let streamPath: string | null = null;
  let fh: fs.FileHandle | null = null;

  const closeHandle = async () => {
    if (fh) {
      await fh.close().catch(() => {});
      fh = null;
    }
  };

  const cleanup = async () => {
    await closeHandle();
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      tmpDir = null;
    }
  };

  const ensureTempFile = async () => {
    if (fh && streamPath) return;
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mezon-sael-hls-'));
    streamPath = path.join(tmpDir, 'stream.mp4');
    fh = await fs.open(streamPath, 'w');
  };

  const appendBytes = async (buf: Buffer) => {
    if (totalBytes + buf.length > maxBytes) {
      throw new Error(
        `HLS stream exceeds size limit (${((totalBytes + buf.length) / 1024 / 1024).toFixed(1)} MB)`
      );
    }
    await ensureTempFile();
    await fh!.write(buf);
    totalBytes += buf.length;
    lastProgressAt = Date.now();
  };

  try {
    let initialAttempt = 0;
    let lastLoggedCount = 0;

    while (Date.now() - startedAt < ABSOLUTE_STREAM_CAP_MS) {
      // 1. Check media playlist (`index.m3u8`) first — works both during EVENT upload and after VOD completion
      let playlistRes = await fetchTextNoCache(mediaPlaylistUrl, timeoutMs);

      // If default `index.m3u8` isn't there yet, check `master.m3u8` in case Mezon uses a different variant path
      if (!playlistRes.ok || !playlistRes.body.includes('#EXTM3U')) {
        const masterRes = await fetchTextNoCache(masterUrl, timeoutMs);
        if (masterRes.ok && masterRes.body.includes('#EXTM3U')) {
          const variant = extractFirstVariantPlaylistUrl(masterUrl, masterRes.body);
          if (variant) {
            mediaPlaylistUrl = variant;
            playlistRes = await fetchTextNoCache(mediaPlaylistUrl, timeoutMs);
          }
        }
      }

      // Case A: Media playlist (`index.m3u8`) is available
      if (playlistRes.ok && playlistRes.body.includes('#EXTM3U')) {
        const parsed = parseMediaPlaylist(mediaPlaylistUrl, playlistRes.body);

        // Write fMP4 init segment once (if specified in #EXT-X-MAP)
        if (!initWritten && parsed.mapUri) {
          const initBytes = await fetchBinaryWithRetry(parsed.mapUri, timeoutMs);
          await appendBytes(initBytes);
          initWritten = true;
          startedStreaming = true;
        }

        // Download any segments listed in playlist that we haven't written yet (in batches while preserving order)
        const pending = parsed.segments.filter((u) => !downloadedSegUrls.has(u));
        for (let i = 0; i < pending.length; i += SEGMENT_BATCH_CONCURRENCY) {
          const batch = pending.slice(i, i + SEGMENT_BATCH_CONCURRENCY);
          const buffers = await Promise.all(batch.map((u) => fetchBinaryWithRetry(u, timeoutMs)));
          for (let j = 0; j < batch.length; j++) {
            await appendBytes(buffers[j]);
            downloadedSegUrls.add(batch[j]);
            startedStreaming = true;
          }
        }

        // Sync blind sequence counter past any playlist segments we've already downloaded
        while (downloadedSegUrls.has(`${hlsBaseUrl}/${formatSegmentName(nextBlindSeq)}`)) {
          nextBlindSeq += 1;
        }

        if (downloadedSegUrls.size - lastLoggedCount >= 10) {
          lastLoggedCount = downloadedSegUrls.size;
          console.log(
            `[HLS] Streamed ${downloadedSegUrls.size} segment(s) (${(totalBytes / 1024 / 1024).toFixed(1)} MB, endlist=${parsed.hasEndList})...`
          );
        }

        // Done when #EXT-X-ENDLIST is present and all segments are downloaded
        if (parsed.hasEndList && downloadedSegUrls.size > 0) {
          await closeHandle();
          const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(1);
          console.log(
            `[HLS] Completed stream: ${downloadedSegUrls.size} segment(s), ${(totalBytes / 1024 / 1024).toFixed(1)} MB in ${elapsedS}s`
          );
          return {
            kind: 'file',
            filePath: streamPath!,
            totalBytes,
            segmentCount: downloadedSegUrls.size,
            cleanup,
          };
        }
      } else {
        // Case B: Playlist is still 404 (Mezon is actively uploading/transcoding segments before writing master/index.m3u8!)
        // Stream `init.mp4` and `seg00000.m4s`, `seg00001.m4s`, ... directly as they land on S3!
        if (!initWritten) {
          const initRes = await fetchBinaryNoCache(defaultInitUrl, timeoutMs);
          if (initRes.ok && initRes.bytes) {
            await appendBytes(initRes.bytes);
            initWritten = true;
            startedStreaming = true;
            console.log(
              `[HLS] Detected live upload (init.mp4 ready after ${((Date.now() - startedAt) / 1000).toFixed(1)}s) — streaming segments...`
            );
          }
        }

        if (initWritten) {
          // Pull consecutive available segments `seg00000.m4s`, `seg00001.m4s`, ...
          while (true) {
            const segUrl = `${hlsBaseUrl}/${formatSegmentName(nextBlindSeq)}`;
            if (downloadedSegUrls.has(segUrl)) {
              nextBlindSeq += 1;
              continue;
            }
            const segRes = await fetchBinaryNoCache(segUrl, timeoutMs);
            if (!segRes.ok || !segRes.bytes) break;

            await appendBytes(segRes.bytes);
            downloadedSegUrls.add(segUrl);
            nextBlindSeq += 1;

            if (downloadedSegUrls.size - lastLoggedCount >= 10) {
              lastLoggedCount = downloadedSegUrls.size;
              console.log(
                `[HLS] Live-streamed ${downloadedSegUrls.size} segment(s) (${(totalBytes / 1024 / 1024).toFixed(1)} MB) while Mezon is still uploading...`
              );
            }
          }
        }
      }

      const now = Date.now();

      // Until the FIRST actual media segment (seg00000.m4s) arrives, wait up to `initialWaitMs`
      // (Mezon can upload `init.mp4` early and take >60s before `seg00000.m4s` lands on S3).
      if (downloadedSegUrls.size === 0) {
        // Some Mezon clients upload videos directly to S3 without creating an `/hls/` folder.
        // While HLS hasn't started yet, periodically re-check the signed direct URL as well.
        if (!startedStreaming && tryDirect && initialAttempt > 0) {
          const directBytes = await tryDirect();
          if (directBytes) {
            await cleanup();
            const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
            console.log(
              `[CDN] Direct video ready after ${elapsedSec}s (${(directBytes.length / 1024 / 1024).toFixed(1)} MB, no HLS)`
            );
            return { kind: 'buffer', bytes: directBytes };
          }
        }

        if (now - startedAt >= initialWaitMs) {
          await cleanup();
          return null;
        }
        if (startedStreaming) {
          await new Promise((r) => setTimeout(r, STREAM_POLL_MS));
          continue;
        }
        const waitMs =
          INITIAL_BACKOFF_MS[Math.min(initialAttempt, INITIAL_BACKOFF_MS.length - 1)];
        initialAttempt += 1;
        await new Promise((r) => setTimeout(r, Math.min(waitMs, initialWaitMs - (now - startedAt))));
        continue;
      }

      // Once segments ARE arriving, use `stallTimeoutMs` (resets on every new segment)
      if (now - lastProgressAt >= stallTimeoutMs) {
        if (streamPath) {
          console.warn(
            `[HLS] No new segments for ${(stallTimeoutMs / 1000).toFixed(0)}s after ${downloadedSegUrls.size} segment(s); proceeding with downloaded stream.`
          );
          await closeHandle();
          return {
            kind: 'file',
            filePath: streamPath,
            totalBytes,
            segmentCount: downloadedSegUrls.size,
            cleanup,
          };
        }
      }

      await new Promise((r) => setTimeout(r, STREAM_POLL_MS));
    }

    if (downloadedSegUrls.size > 0 && streamPath) {
      await closeHandle();
      return {
        kind: 'file',
        filePath: streamPath,
        totalBytes,
        segmentCount: downloadedSegUrls.size,
        cleanup,
      };
    }

    await cleanup();
    return null;
  } catch (err) {
    await cleanup();
    throw err;
  }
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

async function attemptDirectDownload(
  client: MezonClient,
  channelId: string,
  url: string,
  timeoutMs: number,
  noCache: boolean
): Promise<DirectAttemptResult> {
  const sig = url.includes('?') ? null : await getCdnSignature(client, channelId, false);
  // IMPORTANT: Never append `&nocache=` to a signed Mezon CDN URL — Mezon validates the raw
  // query string as the signature, so extra query params trigger HTTP 403. Use NO_CACHE_HEADERS instead.
  const targetUrl = sig ? signedCdnUrl(url, sig) : noCache ? uncachedUrl(url) : url;
  let result = await tryFetchDirect(targetUrl, timeoutMs, noCache);

  if (!result.ok && sig && !noCache) {
    const rawRes = await tryFetchDirect(url, timeoutMs, false);
    if (rawRes.ok) return rawRes;
  }

  if (result.status === 401 || result.status === 403) {
    const freshSig = await getCdnSignature(client, channelId, true);
    if (freshSig) {
      result = await tryFetchDirect(signedCdnUrl(url, freshSig), timeoutMs, true);
    }
  }

  return result;
}

/**
 * Resolves a Mezon attachment to either:
 * - a progressively streamed local fMP4 file (for Mezon HLS videos — works EVEN WHILE UPLOADING), or
 * - a downloaded Buffer (for audio files or direct non-HLS attachments).
 */
export async function resolveAttachmentMedia(
  client: MezonClient,
  channelId: string,
  url: string,
  isVideo: boolean,
  maxBytes: number,
  timeoutMs: number,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  stallTimeoutMs = DEFAULT_STALL_TIMEOUT_MS
): Promise<ResolvedMediaSource> {
  const startedAt = Date.now();
  const hlsBaseUrl = buildMezonHlsBaseUrl(url);
  console.log(`[CDN] Resolving ${safeUrlLabel(url)} (isVideo=${isVideo})`);

  // 1. For Mezon videos, stream HLS progressively (`init.mp4` + `seg*.m4s` + `index.m3u8`)
  //    right away — starts downloading segments within seconds instead of waiting for `master.m3u8`.
  if (isVideo && hlsBaseUrl) {
    // Quick check if direct file is already ready (e.g. non-transcoded small mp4)
    const quickDirect = await attemptDirectDownload(client, channelId, url, Math.min(timeoutMs, 10_000), false);
    if (quickDirect.ok) {
      const buf = await readValidatedBuffer(quickDirect.res, maxBytes);
      return { kind: 'buffer', bytes: buf };
    }

    let lastDirectStatus = formatStatus(quickDirect.status, quickDirect.error);
    const streamed = await streamHlsToTempFile(hlsBaseUrl, {
      maxBytes,
      timeoutMs,
      initialWaitMs: maxWaitMs,
      stallTimeoutMs,
      tryDirect: async () => {
        const res = await attemptDirectDownload(client, channelId, url, timeoutMs, true);
        if (!res.ok) {
          lastDirectStatus = formatStatus(res.status, res.error);
          return null;
        }
        lastDirectStatus = `HTTP ${res.status}`;
        return await readValidatedBuffer(res.res, maxBytes);
      },
    });
    if (streamed) {
      if (streamed.kind === 'buffer') {
        return { kind: 'buffer', bytes: streamed.bytes };
      }
      return { kind: 'file', filePath: streamed.filePath, cleanup: streamed.cleanup };
    }

    const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    throw new Error(
      `HLS stream not available after ${totalSec}s (direct=${lastDirectStatus}) for ${safeUrlLabel(url)}`
    );
  }

  // 2. For audio files / non-Mezon URLs: direct signed download with retry backoff
  let direct = await attemptDirectDownload(client, channelId, url, timeoutMs, false);
  let attempt = 0;

  while (!direct.ok) {
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= maxWaitMs || !isRetryableStatus(direct.status, false)) break;

    const backoff = INITIAL_BACKOFF_MS[Math.min(attempt, INITIAL_BACKOFF_MS.length - 1)];
    const waitMs = Math.min(backoff, maxWaitMs - elapsedMs);
    attempt += 1;
    console.warn(
      `[CDN] Direct not ready (${formatStatus(direct.status, direct.error)}), retrying in ${waitMs}ms (attempt ${attempt})...`
    );
    await new Promise((r) => setTimeout(r, waitMs));
    direct = await attemptDirectDownload(client, channelId, url, timeoutMs, true);
  }

  if (!direct.ok) {
    const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    throw new Error(
      `CDN download failed after ${totalSec}s (direct=${formatStatus(direct.status, direct.error)}) for ${safeUrlLabel(url)}`
    );
  }

  const buf = await readValidatedBuffer(direct.res, maxBytes);
  return { kind: 'buffer', bytes: buf };
}

async function readValidatedBuffer(res: Response, maxBytes: number): Promise<Buffer> {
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
  return buf;
}
