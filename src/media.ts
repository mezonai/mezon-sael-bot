import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import type { ResolvedMediaSource } from './cdn';

const execFileAsync = promisify(execFile);

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi', '.3gp']);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.opus', '.flac', '.aac']);

export type MezonAttachment = {
  filename?: string;
  url?: string;
  filetype?: string;
  size?: number;
};

export function isVideoAttachment(att: MezonAttachment): boolean {
  const ft = (att.filetype || '').toLowerCase();
  if (ft.startsWith('video/')) return true;
  const name = (att.filename || att.url?.split('?')[0] || '').toLowerCase();
  return VIDEO_EXTS.has(path.extname(name));
}

export function isSupportedMediaAttachment(att: MezonAttachment): boolean {
  if (!att.url) return false;
  if (isVideoAttachment(att)) return true;
  const ft = (att.filetype || '').toLowerCase();
  if (ft.startsWith('audio/')) return true;

  const name = (att.filename || att.url.split('?')[0] || '').toLowerCase();
  return AUDIO_EXTS.has(path.extname(name));
}

let resolvedFfmpegPath: string | null = null;

/**
 * Prefer system `ffmpeg` (e.g. `/usr/bin/ffmpeg` on Ubuntu 24.04) over `ffmpeg-static`,
 * because the static Linux binary built on Debian 8 segfaults (SIGSEGV) on HTTPS DNS lookup
 * under Ubuntu 24.04 glibc. Falls back to `ffmpeg-static` on Windows/dev machines without system ffmpeg.
 */
function getFfmpegPath(): string {
  if (resolvedFfmpegPath) return resolvedFfmpegPath;

  const explicit = process.env.FFMPEG_PATH?.trim();
  if (explicit) {
    resolvedFfmpegPath = explicit;
    return resolvedFfmpegPath;
  }

  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3_000 });
    resolvedFfmpegPath = 'ffmpeg';
    return resolvedFfmpegPath;
  } catch {
    // System ffmpeg not on PATH; fall back to bundled ffmpeg-static
  }

  resolvedFfmpegPath = ffmpegStatic || 'ffmpeg';
  return resolvedFfmpegPath;
}

/**
 * Extracts a 16 kHz mono WAV from either a downloaded file Buffer or a Mezon HLS playlist URL.
 */
export async function extractAudioToWav(
  source: ResolvedMediaSource,
  originalFilename?: string
): Promise<{ wavPath: string; wavBytes: Buffer; cleanup: () => Promise<void> }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mezon-sael-bot-'));
  const wavPath = path.join(tmpDir, 'audio.wav');

  const cleanup = async () => {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    let ffmpegArgs: string[];

    if (source.kind === 'hls') {
      ffmpegArgs = [
        '-y',
        '-headers',
        'Origin: https://mezon.ai\r\nReferer: https://mezon.ai/\r\nCache-Control: no-cache\r\n',
        '-i',
        source.playlistUrl,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-acodec',
        'pcm_s16le',
        wavPath,
      ];
    } else {
      const ext = path.extname(originalFilename || '') || '.mp4';
      const inputPath = path.join(tmpDir, `input${ext}`);
      await fs.writeFile(inputPath, source.bytes);
      ffmpegArgs = [
        '-y',
        '-i',
        inputPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-acodec',
        'pcm_s16le',
        wavPath,
      ];
    }

    await execFileAsync(getFfmpegPath(), ffmpegArgs, {
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
    });

    const wavBytes = await fs.readFile(wavPath);
    if (wavBytes.length <= 44) {
      throw new Error('Extracted WAV has no audio track');
    }
    return { wavPath, wavBytes, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
