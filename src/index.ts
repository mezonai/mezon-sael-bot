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
import { generateLlmFeedback } from './llm';
import {
  buildLlmFeedbackInput,
  buildUserMentions,
  formatFeedbackMessage,
  formatPublicFeedbackSummary,
  toMezonMessageContent,
} from './feedback';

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
let gradingQueue: Promise<void> = Promise.resolve();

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

async function resolveChannelById(client: MezonClient, channelId: string) {
  const cached = client.channels.get(channelId);
  if (cached) return cached;

  for (const clan of client.clans.values()) {
    const ch = clan.channels.get(channelId);
    if (ch) return ch;
  }

  return await client.channels.fetch(channelId);
}

async function sendDetailedDm(
  client: MezonClient,
  userId: string | undefined,
  markedFeedback: string
): Promise<boolean> {
  if (!userId) return false;
  try {
    const user = client.users.get(userId) || (await client.users.fetch(userId));
    if (!user) {
      console.warn(`[Bot] DM skipped: user ${userId} not found`);
      return false;
    }

    const contents = splitMessageContents(markedFeedback);
    for (let i = 0; i < contents.length; i++) {
      try {
        await user.sendDM(contents[i]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Mezon may return 403 "Must join channel" on a stale cached dmChannelId after reconnect
        if (msg.toLowerCase().includes('must join channel')) {
          (user as unknown as { dmChannelId?: string }).dmChannelId = '';
          await new Promise((r) => setTimeout(r, 500));
          await user.sendDM(contents[i]);
        } else {
          throw err;
        }
      }
      if (i < contents.length - 1) {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    console.log(`[Bot] Sent detailed DM (${contents.length} chunk(s)) to user ${userId}`);
    return true;
  } catch (err) {
    console.error(`[Bot] Failed to send DM to user ${userId}:`, err);
    return false;
  }
}

async function gradeResolvedAttachment(
  client: MezonClient,
  event: IncomingMessage,
  att: MezonAttachment,
  targetChannelIds: string[],
  mediaSource: Awaited<ReturnType<typeof resolveAttachmentMedia>>,
  t0: number
): Promise<void> {
  const studentName = event.display_name || event.username || event.sender_id || 'Unknown Student';
  const mentionHandle = event.username || event.display_name || event.sender_id || 'bạn';
  const filename = att.filename || 'video.mp4';

  let cleanup: (() => Promise<void>) | undefined;
  try {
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

    // 4b. Optionally enrich feedback & 1–5 star ratings via local Qwen LLM (graceful fallback on failure)
    const llmInput = buildLlmFeedbackInput({
      transcript: referenceText,
      sael,
    });
    const llm = llmInput ? await generateLlmFeedback(llmInput) : null;

    // 5. Send full detailed feedback privately via DM to the sender
    const gradedAt = new Date();
    const detailedFeedback = formatFeedbackMessage({
      studentName,
      filename,
      transcript: referenceText,
      sael,
      date: gradedAt,
      llm,
    });
    const dmDelivered = await sendDetailedDm(client, event.sender_id, detailedFeedback);

    // 6. Post short overall summary in target channel(s) with @mention noting details were DM'd
    const publicSummary = formatPublicFeedbackSummary({
      studentName,
      mentionHandle,
      filename,
      transcript: referenceText,
      sael,
      date: gradedAt,
      dmDelivered,
      llm,
    });
    const publicContent = toMezonMessageContent(publicSummary);
    const mentions = buildUserMentions(publicContent.t || '', event.sender_id, mentionHandle);

    for (const targetChannelId of targetChannelIds) {
      const targetChannel = await resolveChannelById(client, targetChannelId);
      if (!targetChannel) {
        console.error(
          `[Bot] Cannot resolve target channel ${targetChannelId}. Make sure the bot is added to that clan/channel.`
        );
        continue;
      }
      await targetChannel.send(publicContent, mentions);
      console.log(`[Bot] Sent public overall summary to target channel ${targetChannelId}`);
    }
  } catch (err) {
    console.error(`[Bot] Failed to grade "${filename}" from ${studentName}:`, err);
  } finally {
    if (cleanup) await cleanup();
  }
}

async function processAttachment(
  client: MezonClient,
  event: IncomingMessage,
  att: MezonAttachment,
  targetChannelIds: string[]
): Promise<void> {
  const t0 = Date.now();
  const studentName = event.display_name || event.username || event.sender_id || 'Unknown Student';
  const filename = att.filename || 'video.mp4';
  const url = att.url!;

  console.log(`[Bot] Grading "${filename}" from ${studentName} (channel ${event.channel_id})...`);
  console.log(`[Bot] Attachment metadata:`, JSON.stringify(att));

  try {
    // 1. Resolve & progressively stream video (fMP4 HLS segments) or audio concurrently
    //    so waiting/streaming during upload does not block other students' grading jobs.
    const mediaSource = await resolveAttachmentMedia(
      client,
      event.channel_id!,
      url,
      isVideoAttachment(att),
      config.maxVideoBytes,
      config.downloadTimeoutMs,
      config.cdnMaxWaitMs,
      config.hlsStallTimeoutMs
    );

    // 2. Serialize heavy processing (ffmpeg + Whisper + SAEL) through gradingQueue
    const job = gradingQueue.then(async () => {
      try {
        await gradeResolvedAttachment(client, event, att, targetChannelIds, mediaSource, t0);
      } finally {
        if (mediaSource.kind === 'file') {
          await mediaSource.cleanup();
        }
      }
    });
    gradingQueue = job.catch(() => {});
    await job;
  } catch (err) {
    console.error(`[Bot] Failed to grade "${filename}" from ${studentName}:`, err);
  }
}

async function main() {
  console.log('[Bot] Starting Mezon-SAEL Video Grading Bot...');
  for (const [srcId, tgtIds] of config.channelRoutes.entries()) {
    console.log(`[Bot] Route: source=${srcId} -> targets=[${tgtIds.join(', ')}]`);
  }
  console.log(`[Bot] SAEL API: ${config.saelApiUrl}`);
  if (config.llmApiUrl) {
    console.log(`[Bot] Feedback LLM: ${config.llmModel} @ ${config.llmApiUrl}`);
  } else {
    console.log(`[Bot] Feedback LLM: disabled (using built-in template)`);
  }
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
    const targetChannelIds = event.channel_id ? config.channelRoutes.get(event.channel_id) : undefined;
    if (!targetChannelIds || targetChannelIds.length === 0) return;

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

      // Run CDN resolution concurrently; heavy grading is serialized via gradingQueue
      void processAttachment(client, event, att, targetChannelIds);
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
