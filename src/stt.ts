import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { config } from './config';

export type TranscriptResult = {
  text: string;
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
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          WHISPER_MODEL: config.whisperModel,
          WHISPER_CPU_THREADS: config.whisperCpuThreads,
          WHISPER_COMPUTE_TYPE: config.whisperComputeType,
        },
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
            req.resolve({
              text: String(parsed.text || ''),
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
