import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

function required(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

function detectPythonBin(): string {
  const explicit = process.env.PYTHON_BIN?.trim();
  if (explicit) return explicit;

  const projectRoot = path.resolve(__dirname, '..');
  const siblingSaelRoot = path.resolve(projectRoot, '..', 'mezon-sael');
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
          path.join(siblingSaelRoot, '.venv', 'Scripts', 'python.exe'),
          'python',
        ]
      : [
          path.join(projectRoot, '.venv', 'bin', 'python'),
          path.join(siblingSaelRoot, '.venv', 'bin', 'python'),
          'python3',
        ];

  for (const candidate of candidates) {
    if (candidate === 'python' || candidate === 'python3' || fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function resolveWhisperApiUrl(endpointRaw: string, apiKey: string): string | null {
  let endpoint = endpointRaw.trim().replace(/\/$/, '');
  if (!endpoint) {
    if (apiKey.startsWith('gsk_')) endpoint = 'https://api.groq.com/openai/v1';
    else if (apiKey.startsWith('sk-')) endpoint = 'https://api.openai.com/v1';
  }
  if (!endpoint) return null;
  const lower = endpoint.toLowerCase();
  if (lower === 'groq') return 'https://api.groq.com/openai/v1/audio/transcriptions';
  if (lower === 'openai') return 'https://api.openai.com/v1/audio/transcriptions';
  if (endpoint.endsWith('/audio/transcriptions') || endpoint.endsWith('/inference')) return endpoint;
  if (lower.includes('groq.com')) {
    if (endpoint.endsWith('/openai/v1')) return `${endpoint}/audio/transcriptions`;
    if (endpoint.endsWith('/openai')) return `${endpoint}/v1/audio/transcriptions`;
    return `${endpoint}/openai/v1/audio/transcriptions`;
  }
  if (endpoint.endsWith('/v1')) return `${endpoint}/audio/transcriptions`;
  return `${endpoint}/v1/audio/transcriptions`;
}

function defaultWhisperApiModel(apiUrl: string): string {
  const lower = apiUrl.toLowerCase();
  if (lower.includes('groq.com')) return 'whisper-large-v3-turbo';
  if (lower.includes('openai.com')) return 'whisper-1';
  return 'Systran/faster-whisper-large-v3';
}

function parseChannelRoutes(): Map<string, string[]> {
  const routes = new Map<string, string[]>();
  const raw = process.env.CHANNEL_ROUTES?.trim();

  if (raw) {
    for (const entry of raw.split(',')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const [srcPart, tgtPart] = trimmed.split(':').map((s) => s.trim());
      if (!srcPart) continue;
      const targets = (tgtPart ? tgtPart.split('+') : [srcPart])
        .map((s) => s.trim())
        .filter(Boolean);
      const existing = routes.get(srcPart) || [];
      for (const t of targets) {
        if (!existing.includes(t)) existing.push(t);
      }
      routes.set(srcPart, existing);
    }
  }

  if (routes.size === 0) {
    const src = required('SOURCE_CHANNEL_ID');
    const tgt = process.env.TARGET_CHANNEL_ID?.trim() || src;
    routes.set(src, [tgt]);
  }

  return routes;
}

function parseIdSet(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

const channelRoutes = parseChannelRoutes();
const gradeCommandUserIds = parseIdSet(process.env.GRADE_COMMAND_USER_IDS);
const whisperDevice = (process.env.WHISPER_DEVICE || 'cpu').trim() || 'cpu';
const whisperComputeType =
  process.env.WHISPER_COMPUTE_TYPE?.trim() || (whisperDevice === 'cuda' ? 'int8_float16' : 'int8');
const clanIds = parseIdSet(process.env.CLAN_IDS);
if (process.env.SOURCE_CLAN_ID?.trim()) clanIds.add(process.env.SOURCE_CLAN_ID.trim());
if (process.env.TARGET_CLAN_ID?.trim()) clanIds.add(process.env.TARGET_CLAN_ID.trim());
const lexicalGrammarRaw = (process.env.LEXICAL_GRAMMAR_CHANNELS || '').trim();
const lexicalGrammarAll = lexicalGrammarRaw === '*' || lexicalGrammarRaw.toLowerCase() === 'all';
const lexicalGrammarDisabled =
  !lexicalGrammarRaw ||
  lexicalGrammarRaw.toLowerCase() === 'off' ||
  lexicalGrammarRaw.toLowerCase() === 'false' ||
  lexicalGrammarRaw.toLowerCase() === 'none';
const lexicalGrammarChannelIds =
  lexicalGrammarAll || lexicalGrammarDisabled ? new Set<string>() : parseIdSet(lexicalGrammarRaw);
const whisperApiKey = (process.env.WHISPER_API_KEY || process.env.GROQ_API_KEY || '').trim();
const whisperApiUrl = resolveWhisperApiUrl(process.env.WHISPER_API_URL || '', whisperApiKey);

export const config = {
  mezonBotId: required('MEZON_BOT_ID'),
  mezonBotToken: required('MEZON_BOT_TOKEN'),
  mezonHost: (process.env.MEZON_HOST || 'gw.mezon.ai').replace(/^https?:\/\//, '').replace(/\/$/, ''),
  mezonPort: process.env.MEZON_PORT || '443',
  mezonUseSSL: process.env.MEZON_USE_SSL ? process.env.MEZON_USE_SSL !== 'false' : true,

  /** Map of sourceChannelId -> targetChannelIds[] */
  channelRoutes,
  /** Optional explicit clan IDs to force-init & join on startup (workaround if Mezon ListClanDescs omits newly added clans) */
  clanIds,
  /** Optional allowlist of user IDs allowed to run `!grade` / `!cham` (empty = anyone) */
  gradeCommandUserIds,
  /** Channels enabled for 5-criteria scoring (+ Vocabulary & Grammar via Qwen). Empty/off = 3 acoustic criteria only; `*` = all channels. */
  lexicalGrammarAll,
  lexicalGrammarChannelIds,
  isLexicalGrammarEnabledForChannel(channelId?: string): boolean {
    if (lexicalGrammarAll) return true;
    if (!channelId) return false;
    return lexicalGrammarChannelIds.has(channelId);
  },
  sourceClanId: process.env.SOURCE_CLAN_ID?.trim() || '',
  targetClanId: process.env.TARGET_CLAN_ID?.trim() || '',

  saelApiUrl: (process.env.SAEL_API_URL || 'https://mezon-ai.nccsoft.vn').replace(/\/$/, ''),

  // Optional OpenAI-compatible LLM (e.g. local Qwen4-35B on RTX 5090) for richer parent-friendly feedback
  llmApiUrl: (process.env.LLM_API_URL || '').trim().replace(/\/$/, ''),
  llmModel: (process.env.LLM_MODEL || 'local-inference-lab/Qwen4-35B-A3B-NVFP4').trim(),
  llmApiKey: (process.env.LLM_API_KEY || '').trim(),
  llmTimeoutMs: Math.max(5_000, Number(process.env.LLM_TIMEOUT_SEC || 30) * 1000),

  // Remote Whisper API (Groq free tier / self-hosted faster-whisper / OpenAI)
  whisperApiUrl,
  whisperApiKey,
  whisperApiModel:
    process.env.WHISPER_API_MODEL?.trim() || (whisperApiUrl ? defaultWhisperApiModel(whisperApiUrl) : ''),

  // Local Python faster-whisper (CTranslate2) fallback/primary
  whisperModel: process.env.WHISPER_MODEL || 'small.en',
  whisperDevice,
  whisperCpuThreads: process.env.WHISPER_CPU_THREADS || '4',
  whisperComputeType,
  pythonBin: detectPythonBin(),
  transcribeScript: path.resolve(__dirname, '..', 'transcribe.py'),

  maxVideoBytes: Number(process.env.MAX_VIDEO_MB || 500) * 1024 * 1024,
  downloadTimeoutMs: 60_000,
  cdnMaxWaitMs: Math.max(0, Number(process.env.CDN_MAX_WAIT_SEC) || 300) * 1000,
  hlsStallTimeoutMs: Math.max(10, Number(process.env.HLS_STALL_TIMEOUT_SEC) || 100) * 1000,
  saelTimeoutMs: 120_000,
  sttTimeoutMs: 180_000,
};
