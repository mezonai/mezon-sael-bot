import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { config } from './config';

export type TranscriptSegment = {
  start: number;
  end: number;
  text: string;
};

export type TranscriptWord = {
  start: number;
  word: string;
};

export type TranscriptResult = {
  text: string;
  segments?: TranscriptSegment[];
  words?: TranscriptWord[];
  elapsed_ms: number;
  model: string;
  provider: 'api' | 'local';
};

type PendingRequest = {
  resolve: (res: TranscriptResult) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

async function transcribeWithRemoteApi(wavBytes: Buffer): Promise<TranscriptResult> {
  if (!config.whisperApiUrl) {
    throw new Error('WHISPER_API_URL is not configured');
  }
  const t0 = Date.now();
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(wavBytes)], { type: 'audio/wav' }), 'audio.wav');
  form.set('language', 'en');
  form.set('temperature', '0');
  form.set('response_format', 'json');
  if (!config.whisperApiUrl.endsWith('/inference') && config.whisperApiModel) {
    form.set('model', config.whisperApiModel);
  }

  const headers: Record<string, string> = {};
  if (config.whisperApiKey) {
    headers['Authorization'] = `Bearer ${config.whisperApiKey}`;
  }

  const res = await fetch(config.whisperApiUrl, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(config.sttTimeoutMs),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Whisper API HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  const data = (await res.json()) as { text?: string };
  return {
    text: (data.text || '').trim(),
    elapsed_ms: Date.now() - t0,
    model: config.whisperApiModel || 'remote-whisper',
    provider: 'api',
  };
}

function buildWhisperWorkerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    WHISPER_MODEL: config.whisperModel,
    WHISPER_DEVICE: config.whisperDevice,
    WHISPER_CPU_THREADS: config.whisperCpuThreads,
    WHISPER_COMPUTE_TYPE: config.whisperComputeType,
  };

  // When WHISPER_DEVICE=cuda, auto-expose pip-installed nvidia-cublas-cu12 / nvidia-cudnn-cu12 libs
  // inside the Python venv so CTranslate2 finds libcublas/libcudnn without manual LD_LIBRARY_PATH setup.
  if (config.whisperDevice === 'cuda') {
    const venvRoot = path.resolve(path.dirname(config.pythonBin), '..');
    const siteRoots =
      process.platform === 'win32'
        ? [path.join(venvRoot, 'Lib', 'site-packages', 'nvidia')]
        : (() => {
            const libDir = path.join(venvRoot, 'lib');
            if (!fs.existsSync(libDir)) return [];
            return fs
              .readdirSync(libDir)
              .filter((d) => d.startsWith('python'))
              .map((d) => path.join(libDir, d, 'site-packages', 'nvidia'));
          })();

    const libDirs: string[] = [];
    for (const nvidiaDir of siteRoots) {
      if (!fs.existsSync(nvidiaDir)) continue;
      for (const pkg of fs.readdirSync(nvidiaDir)) {
        const sub = path.join(nvidiaDir, pkg, process.platform === 'win32' ? 'bin' : 'lib');
        if (fs.existsSync(sub)) libDirs.push(sub);
      }
    }

    if (libDirs.length > 0) {
      if (process.platform === 'win32') {
        env.PATH = `${libDirs.join(path.delimiter)}${path.delimiter}${env.PATH || ''}`;
      } else {
        env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH
          ? `${libDirs.join(path.delimiter)}${path.delimiter}${env.LD_LIBRARY_PATH}`
          : libDirs.join(path.delimiter);
      }
    }
  }

  return env;
}

/**
 * Unified Whisper STT client:
 * - Uses fast remote Whisper API (e.g. Groq free `whisper-large-v3-turbo` or self-hosted server) when configured.
 * - Automatically falls back to the persistent local Python Whisper worker (`bot/transcribe.py`).
 */
export class WhisperSttClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private pending: PendingRequest | null = null;

  get usingRemoteApi(): boolean {
    return Boolean(config.whisperApiUrl);
  }

  private ensureLocalStarted(): Promise<void> {
    if (this.proc && this.readyPromise) {
      return this.readyPromise;
    }

    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      const child = spawn(config.pythonBin, [config.transcribeScript], {
        env: buildWhisperWorkerEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      this.proc = child;
      let isReady = false;

      child.stderr.on('data', (chunk: Buffer) => {
        const msg = chunk.toString().trim();
        if (msg) console.log(msg);
      });

      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          console.log('[whisper-worker]', trimmed);
          return;
        }

        if (!isReady && parsed.ready) {
          isReady = true;
          resolveReady();
          return;
        }

        if (this.pending) {
          const req = this.pending;
          this.pending = null;
          clearTimeout(req.timer);

          if (typeof parsed.error === 'string') {
            req.reject(new Error(`Whisper error: ${parsed.error}`));
          } else {
            const rawSegs = Array.isArray(parsed.segments) ? parsed.segments : undefined;
            const segments = rawSegs
              ?.filter(
                (s): s is TranscriptSegment =>
                  Boolean(s) &&
                  typeof (s as TranscriptSegment).start === 'number' &&
                  typeof (s as TranscriptSegment).text === 'string'
              )
              .map((s) => ({
                start: s.start,
                end: typeof s.end === 'number' ? s.end : s.start,
                text: s.text,
              }));
            const rawWords = Array.isArray(parsed.words) ? parsed.words : undefined;
            const words = rawWords
              ?.filter(
                (w): w is [number, string] =>
                  Array.isArray(w) && typeof w[0] === 'number' && typeof w[1] === 'string'
              )
              .map(([start, word]) => ({ start, word }));
            req.resolve({
              text: String(parsed.text || ''),
              segments,
              words,
              elapsed_ms: Number(parsed.elapsed_ms || 0),
              model: String(parsed.model || config.whisperModel),
              provider: 'local',
            });
          }
        }
      });

      child.on('exit', (code, signal) => {
        const reason = new Error(`Whisper worker exited (code=${code}, signal=${signal})`);
        this.proc = null;
        this.readyPromise = null;
        if (!isReady) rejectReady(reason);
        if (this.pending) {
          const req = this.pending;
          this.pending = null;
          clearTimeout(req.timer);
          req.reject(reason);
        }
      });

      child.on('error', (err) => {
        this.proc = null;
        this.readyPromise = null;
        if (!isReady) rejectReady(err);
      });
    });

    return this.readyPromise;
  }

  async warmUp(): Promise<void> {
    // Only pre-load local Python Whisper when no remote API is configured
    if (!this.usingRemoteApi) {
      await this.ensureLocalStarted();
    }
  }

  private async transcribeLocal(wavPath: string): Promise<TranscriptResult> {
    await this.ensureLocalStarted();
    if (!this.proc) {
      throw new Error('Whisper worker failed to start');
    }

    return new Promise<TranscriptResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        this.proc?.kill();
        reject(new Error(`Whisper transcription timed out after ${config.sttTimeoutMs}ms`));
      }, config.sttTimeoutMs);

      this.pending = { resolve, reject, timer };
      this.proc!.stdin.write(`${JSON.stringify({ wav_path: wavPath })}\n`);
    });
  }

  async transcribe(wavPath: string, wavBytes: Buffer): Promise<TranscriptResult> {
    if (this.usingRemoteApi) {
      try {
        return await transcribeWithRemoteApi(wavBytes);
      } catch (err) {
        console.warn(
          '[STT] Remote Whisper API failed, falling back to local Whisper:',
          err instanceof Error ? err.message : err
        );
      }
    }
    return this.transcribeLocal(wavPath);
  }

  dispose(): void {
    this.proc?.kill();
    this.proc = null;
    this.readyPromise = null;
  }
}
