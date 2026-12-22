import { MezonClient } from 'mezon-sdk';
import { config } from './config';
import { resolveAttachmentMedia } from './cdn';
import {
  extractAudioToWav,
  isSupportedMediaAttachment,
  isVideoAttachment,
  type MezonAttachment,
} from './media';
import { WhisperSttClient } from './stt';
import { gradeWithSael } from './sael';
import { formatFeedbackMessage, toMezonMessageContent } from './feedback';

type IncomingMessage = {
  sender_id?: string;
  channel_id?: string;
  clan_id?: string;
  username?: string;
  display_name?: string;
  message_id?: string;
  id?: string;
  content?: { t?: string } | string;
  attachments?: MezonAttachment[];
};

const whisper = new WhisperSttClient();
const processedKeys = new Set<string>();
let queue: Promise<void> = Promise.resolve();

function extractMessageText(content: IncomingMessage['content']): string {
  if (!content) return '';
  if (typeof content === 'string') return content.trim();
  return (content.t || '').trim();
}

function splitMessageContents(markedText: string, maxJsonBytes = 3600) {
  const contents: ReturnType<typeof toMezonMessageContent>[] = [];
  let current = '';

  const flush = () => {
    if (current) {
      contents.push(toMezonMessageContent(current));
      current = '';
    }
  };

  for (const line of markedText.split('\n')) {
    const candidate = current ? `${current}\n${line}` : line;
    const candidateJsonLen = JSON.stringify(toMezonMessageContent(candidate)).length;

    if (candidateJsonLen > maxJsonBytes && current.length > 0) {
      flush();
      current = line;
    } else {
      current = candidate;
    }

    // Safety guard: if a single very long line still exceeds the JSON limit, strip bold markers in that chunk
    if (JSON.stringify(toMezonMessageContent(current)).length > maxJsonBytes) {
      const plain = current.replace(/\*\*/g, '');
      for (let i = 0; i < plain.length; i += 3200) {
        contents.push({ t: plain.slice(i, i + 3200) });
      }
      current = '';
    }
  }
  flush();
  return contents;
}

async function resolveTargetChannel(client: MezonClient) {
  const cached = client.channels.get(config.targetChannelId);
  if (cached) return cached;

  const clan = client.clans.get(config.targetClanId);
  if (clan) {
    const ch = clan.channels.get(config.targetChannelId);
    if (ch) return ch;
    await clan.loadChannels().catch(() => {});
    const loaded = clan.channels.get(config.targetChannelId);
    if (loaded) return loaded;
  }

  return await client.channels.fetch(config.targetChannelId);
}

async function processAttachment(
  client: MezonClient,
  event: IncomingMessage,
  att: MezonAttachment
): Promise<void> {
  const t0 = Date.now();
  const studentName = event.display_name || event.username || event.sender_id || 'Unknown Student';
  const filename = att.filename || 'video.mp4';
  const url = att.url!;

  console.log(`[Bot] Grading "${filename}" from ${studentName} (channel ${event.channel_id})...`);
  console.log(`[Bot] Attachment metadata:`, JSON.stringify(att));

  let cleanup: (() => Promise<void>) | undefined;
  try {
    // 1. Resolve video (HLS stream) or audio (direct buffer) from Mezon CDN
    const mediaSource = await resolveAttachmentMedia(
      client,
      event.channel_id!,
      url,
      isVideoAttachment(att),
      config.maxVideoBytes,
      config.downloadTimeoutMs
    );

    // 2. Extract 16 kHz mono WAV via ffmpeg
    const extracted = await extractAudioToWav(mediaSource, filename);
    cleanup = extracted.cleanup;
    console.log(`[Bot] Extracted WAV: ${(extracted.wavBytes.length / 1024).toFixed(0)} KB`);

    // 3. Whisper STT (remote Groq/API if configured, else local Python Whisper)
    const stt = await whisper.transcribe(extracted.wavPath, extracted.wavBytes);
    const caption = extractMessageText(event.content);
    const referenceText = stt.text || caption;
    console.log(
      `[Bot] Whisper [${stt.provider}:${stt.model}] (${stt.elapsed_ms} ms): "${referenceText.slice(0, 80)}${referenceText.length > 80 ? '...' : ''}"`
    );

    // 4. Grade with Mezon-SAEL API
    const sael = await gradeWithSael(extracted.wavBytes, referenceText, 'audio.wav');
    const totalElapsedMs = Date.now() - t0;
    console.log(
      `[Bot] SAEL done (${totalElapsedMs} ms): status=${sael.inference_status}, PR=${sael.bands?.pronunciation}, FC=${sael.bands?.fluency}`
    );

    // 5. Send formatted feedback to target channel (with Mezon native BOLD mk spans)
    const feedback = formatFeedbackMessage({
      studentName,
      filename,
      transcript: referenceText,
      sael,
    });

    const targetChannel = await resolveTargetChannel(client);
    if (!targetChannel) {
      throw new Error(
        `Cannot resolve target channel ${config.targetChannelId} in clan ${config.targetClanId}. Make sure the bot is added to both clans/channels.`
      );
    }

    const contents = splitMessageContents(feedback);
    for (let i = 0; i < contents.length; i++) {
      await targetChannel.send(contents[i]);
      if (i < contents.length - 1) {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    console.log(`[Bot] Sent feedback (${contents.length} chunk(s)) to target channel ${config.targetChannelId}`);
  } catch (err) {
    console.error(`[Bot] Failed to grade "${filename}" from ${studentName}:`, err);
  } finally {
    if (cleanup) await cleanup();
  }
}

async function main() {
  console.log('[Bot] Starting Mezon-SAEL Video Grading Bot...');
  console.log(`[Bot] Source: clan=${config.sourceClanId}, channel=${config.sourceChannelId}`);
  console.log(`[Bot] Target: clan=${config.targetClanId}, channel=${config.targetChannelId}`);
  console.log(`[Bot] SAEL API: ${config.saelApiUrl}`);
  if (config.whisperApiUrl) {
    console.log(`[Bot] Whisper STT: remote API (${config.whisperApiModel} @ ${config.whisperApiUrl})`);
  } else {
    console.log(`[Bot] Whisper STT: local (${config.whisperModel} via ${config.pythonBin})`);
  }

  const client = new MezonClient({
    botId: config.mezonBotId,
    token: config.mezonBotToken,
    host: config.mezonHost,
    port: config.mezonPort,
    useSSL: config.mezonUseSSL,
  });

  client.onChannelMessage(async (rawEvent: unknown) => {
    const event = rawEvent as IncomingMessage;
    if (!event || event.sender_id === client.clientId) return;
    if (event.channel_id !== config.sourceChannelId) return;

    const mediaAttachments = (event.attachments || []).filter(isSupportedMediaAttachment);
    if (mediaAttachments.length === 0) return;

    const msgId = event.message_id || event.id || String(Date.now());
    for (const att of mediaAttachments) {
      const dedupeKey = `${msgId}:${att.url}`;
      if (processedKeys.has(dedupeKey)) continue;
      processedKeys.add(dedupeKey);
      if (processedKeys.size > 500) {
        const first = processedKeys.values().next().value;
        if (first) processedKeys.delete(first);
      }

      queue = queue.then(() => processAttachment(client, event, att));
    }
  });

  await client.login();
  console.log(`[Bot] Logged in to Mezon as botId=${client.clientId}`);

  // Pre-warm Whisper worker in background so the first student video grades fast
  whisper.warmUp().catch((err) => {
    console.error('[Bot] Whisper warm-up failed (will retry on first video):', err);
  });

  const shutdown = () => {
    console.log('[Bot] Shutting down...');
    whisper.dispose();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[Bot] Fatal startup error:', err);
  process.exit(1);
});
