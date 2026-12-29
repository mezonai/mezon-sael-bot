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
import {
  GRADE_COMMAND_USAGE,
  parseGradeCommand,
  type GradeCommandTarget,
} from './command';
import { MediaMessageStore } from './mediaStore';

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
  references?: Array<{ message_ref_id?: string }>;
};

const whisper = new WhisperSttClient();
const mediaStore = new MediaMessageStore();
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

function formatUserGradingError(
  err: unknown,
  filename: string,
  mentionHandle: string,
  maxVideoMb: number
): string {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  const prefix = `⚠️ @${mentionHandle} ơi, bot chưa chấm được video **${filename}**`;

  if (
    lower.includes('exceeds size limit') ||
    lower.includes('attachment too large') ||
    lower.includes('attachment exceeds limit')
  ) {
    return `${prefix} vì dung lượng vượt quá giới hạn tối đa **${maxVideoMb} MB**. Bạn thử nén nhẹ hoặc quay ngắn hơn một chút rồi gửi lại nhé!`;
  }

  if (
    lower.includes('hls stream not available') ||
    lower.includes('cdn download failed') ||
    lower.includes('downloaded attachment is empty')
  ) {
    return `${prefix} do chưa tải được file từ Mezon (có thể quá trình tải lên bị gián đoạn hoặc chưa hoàn tất). Nếu trên Mezon vẫn xem được video này, bạn hãy **Reply \`!grade\`** vào video để bot chấm lại, hoặc gửi lại video nhé!`;
  }

  if (lower.includes('ffmpeg') || lower.includes('audio') || lower.includes('invalid data found')) {
    return `${prefix} vì không tách được âm thanh từ file (video có thể bị lỗi hoặc không có tiếng). Bạn kiểm tra lại rồi gửi lại video nhé!`;
  }

  if (lower.includes('whisper') || lower.includes('stt')) {
    return `${prefix} do hệ thống nhận diện giọng nói đang bận hoặc quá thời gian xử lý. Bạn hãy **Reply \`!grade\`** vào video để thử chấm lại sau ít phút nhé!`;
  }

  if (lower.includes('sael') || lower.includes('timeout') || lower.includes('aborted')) {
    return `${prefix} do hệ thống chấm điểm đang tạm thời quá tải hoặc phản hồi chậm. Bạn hãy **Reply \`!grade\`** vào video để thử chấm lại sau ít phút nhé!`;
  }

  return `${prefix} do có sự cố kỹ thuật tạm thời. Bạn hãy **Reply \`!grade\`** vào video để thử lại hoặc gửi lại video nhé!`;
}

async function notifyGradingFailure(
  client: MezonClient,
  event: IncomingMessage,
  targetChannelIds: string[],
  filename: string,
  err: unknown
): Promise<void> {
  const mentionHandle = event.username || event.display_name || event.sender_id || 'bạn';
  const maxVideoMb = Math.round(config.maxVideoBytes / (1024 * 1024));
  const notice = formatUserGradingError(err, filename, mentionHandle, maxVideoMb);
  const content = toMezonMessageContent(notice);
  const mentions = buildUserMentions(content.t || '', event.sender_id, mentionHandle);

  for (const targetChannelId of targetChannelIds) {
    try {
      const targetChannel = await resolveChannelById(client, targetChannelId);
      if (!targetChannel) continue;
      await targetChannel.send(content, mentions);
    } catch (sendErr) {
      console.error(`[Bot] Failed to send grading error notice to channel ${targetChannelId}:`, sendErr);
    }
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
    const includeLexicalGrammar = config.isLexicalGrammarEnabledForChannel(event.channel_id);
    const llm = llmInput
      ? await generateLlmFeedback(llmInput, { includeLexicalGrammar })
      : null;

    // 5. Send full detailed feedback privately via DM to the sender
    const gradedAt = new Date();
    const detailedFeedback = formatFeedbackMessage({
      studentName,
      filename,
      transcript: referenceText,
      segments: stt.segments,
      words: stt.words,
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
    await notifyGradingFailure(client, event, targetChannelIds, filename, err);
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
    // 0. Fast-fail before downloading if Mezon metadata already reports size > maxVideoBytes
    if (typeof att.size === 'number' && att.size > config.maxVideoBytes) {
      throw new Error(`Attachment too large (${(att.size / 1024 / 1024).toFixed(1)} MB)`);
    }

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
    await notifyGradingFailure(client, event, targetChannelIds, filename, err);
  }
}

async function replyToCommand(
  client: MezonClient,
  event: IncomingMessage,
  markedText: string
): Promise<void> {
  const content = toMezonMessageContent(markedText);
  try {
    if (event.channel_id) {
      const ch = await resolveChannelById(client, event.channel_id);
      if (ch) {
        const msgId = event.message_id || event.id;
        const cachedMsg = msgId ? ch.messages.get(msgId) : undefined;
        if (cachedMsg) {
          await cachedMsg.reply(content);
          return;
        }
        await ch.send(content);
        return;
      }
    }
    if (event.sender_id) {
      await sendDetailedDm(client, event.sender_id, markedText);
    }
  } catch (err) {
    console.error('[Bot] Failed to send command reply:', err);
  }
}

async function handleGradeCommand(
  client: MezonClient,
  event: IncomingMessage,
  target: GradeCommandTarget | null,
  parseError?: string
): Promise<void> {
  if (
    config.gradeCommandUserIds.size > 0 &&
    (!event.sender_id || !config.gradeCommandUserIds.has(event.sender_id))
  ) {
    console.warn(`[Bot] !grade denied for unauthorized user ${event.username || event.sender_id}`);
    await replyToCommand(client, event, '⛔ Bạn không có quyền sử dụng lệnh chấm lại video.');
    return;
  }

  if (!target) {
    if (parseError) {
      console.warn(`[Bot] !grade invalid arguments from ${event.username || event.sender_id}: ${parseError}`);
    }
    await replyToCommand(client, event, parseError || GRADE_COMMAND_USAGE);
    return;
  }

  console.log(
    `[Bot] Manual !grade (${target.source}) requested by ${event.username || event.sender_id} for channel=${target.channelId}, message=${target.messageId}`
  );

  let mediaAttachments: MezonAttachment[] = [];
  let rawAttachmentCount = 0;
  let lookupSource: 'mediaStore' | 'sdkCache' = 'sdkCache';
  let senderId: string | undefined;
  let senderUsername = '';
  let senderDisplayName = '';
  let targetClanId = target.clanId;
  let targetContent: IncomingMessage['content'];

  // 1. Check our dedicated mediaStore first (immune to Mezon's presign_finish update wiping attachments)
  const stored = mediaStore.get(target.channelId, target.messageId);
  if (stored) {
    lookupSource = 'mediaStore';
    rawAttachmentCount = stored.attachments.length;
    mediaAttachments = stored.attachments.filter(isSupportedMediaAttachment);
    senderId = stored.senderId;
    senderUsername = stored.username || '';
    senderDisplayName = stored.displayName || '';
    targetClanId = stored.clanId || targetClanId;
    targetContent = stored.caption ? { t: stored.caption } : undefined;
  } else {
    // 2. Fall back to mezon-sdk's channel message cache / SQLite DB
    let targetChannel: Awaited<ReturnType<typeof resolveChannelById>> | null = null;
    try {
      targetChannel = await resolveChannelById(client, target.channelId);
    } catch (err) {
      console.warn(`[Bot] !grade failed to resolve channel ${target.channelId}:`, err);
    }

    if (!targetChannel) {
      await replyToCommand(
        client,
        event,
        `⚠️ Không truy cập được channel \`${target.channelId}\`. Hãy chắc chắn bot đã được thêm vào channel đó.`
      );
      return;
    }

    let targetMsg: Awaited<ReturnType<typeof targetChannel.messages.fetch>>;
    try {
      targetMsg = await targetChannel.messages.fetch(target.messageId);
    } catch (err) {
      console.warn(
        `[Bot] !grade message ${target.messageId} not found in cache for channel ${target.channelId}:`,
        err
      );
      await replyToCommand(
        client,
        event,
        '⚠️ Không tìm thấy tin nhắn này trong bộ nhớ tạm của bot (có thể tin nhắn được gửi lúc bot đang tắt hoặc trước khi bot vào channel). Vui lòng gửi lại video để bot chấm nhé!'
      );
      return;
    }

    const rawAttachments = (targetMsg.attachments || []) as MezonAttachment[];
    rawAttachmentCount = rawAttachments.length;
    mediaAttachments = rawAttachments.filter(isSupportedMediaAttachment);
    senderId = targetMsg.sender_id;
    senderUsername = targetMsg.username || '';
    targetClanId = targetMsg.clan_id || targetClanId;
    targetContent = targetMsg.content as IncomingMessage['content'];
  }

  if (mediaAttachments.length === 0) {
    console.warn(
      `[Bot] !grade skipped: message ${target.messageId} in channel ${target.channelId} has no supported media attachments (source=${lookupSource}, rawAttachments=${rawAttachmentCount})`
    );
    await replyToCommand(client, event, '⚠️ Tin nhắn này không có file video hoặc audio hợp lệ để chấm.');
    return;
  }

  // Resolve display_name/username from client.users if not already stored
  if (senderId && (!senderUsername || !senderDisplayName)) {
    try {
      const u = client.users.get(senderId) || (await client.users.fetch(senderId));
      if (u) {
        senderUsername = senderUsername || u.username || '';
        senderDisplayName = senderDisplayName || u.clan_nick || u.display_name || u.username || '';
      }
    } catch {
      // Fall back to senderId if user lookup fails
    }
  }

  const targetChannelIds =
    config.channelRoutes.get(target.channelId) ??
    (event.channel_id ? config.channelRoutes.get(event.channel_id) : undefined) ?? [target.channelId];

  const filenames = mediaAttachments.map((a) => a.filename || 'video').join(', ');
  const senderLabel = senderDisplayName || senderUsername || senderId || 'học viên';
  await replyToCommand(
    client,
    event,
    `⏳ Đã nhận yêu cầu chấm lại ${mediaAttachments.length} video (**${filenames}**) của **${senderLabel}**. Kết quả sẽ được gửi ngay sau khi chấm xong...`
  );

  const syntheticEvent: IncomingMessage = {
    sender_id: senderId,
    channel_id: target.channelId,
    clan_id: targetClanId,
    username: senderUsername,
    display_name: senderDisplayName,
    message_id: target.messageId,
    content: targetContent,
    attachments: mediaAttachments,
  };

  for (const att of mediaAttachments) {
    void processAttachment(client, syntheticEvent, att, targetChannelIds);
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
    if (config.lexicalGrammarAll) {
      console.log('[Bot] Lexical & Grammar scoring (5 criteria): enabled for ALL channels');
    } else if (config.lexicalGrammarChannelIds.size > 0) {
      console.log(
        `[Bot] Lexical & Grammar scoring (5 criteria): enabled for [${Array.from(config.lexicalGrammarChannelIds).join(', ')}]`
      );
    } else {
      console.log('[Bot] Lexical & Grammar scoring: disabled (3 acoustic criteria only)');
    }
  } else {
    console.log(`[Bot] Feedback LLM: disabled (using built-in template)`);
  }
  if (config.whisperApiUrl) {
    console.log(`[Bot] Whisper STT: remote API (${config.whisperApiModel} @ ${config.whisperApiUrl})`);
  } else {
    console.log(
      `[Bot] Whisper STT: local (${config.whisperModel}, ${config.whisperDevice}/${config.whisperComputeType} via ${config.pythonBin})`
    );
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

    // 1. Manual re-grade command (`!grade <link>` / `!cham <link>` or reply `!grade`)
    const text = extractMessageText(event.content);
    if (text.startsWith('!')) {
      const parsed = parseGradeCommand({
        text,
        channelId: event.channel_id,
        references: event.references,
      });
      if (parsed.matched) {
        void handleGradeCommand(client, event, parsed.target, parsed.error);
        return;
      }
    }

    // 2. Persist incoming media attachments immediately (before Mezon's presign_finish update wipes them in mezon-sdk cache)
    const mediaAttachments = (event.attachments || []).filter(isSupportedMediaAttachment);
    const msgId = event.message_id || event.id;
    if (mediaAttachments.length > 0 && event.channel_id && msgId) {
      mediaStore.save({
        messageId: msgId,
        channelId: event.channel_id,
        clanId: event.clan_id,
        senderId: event.sender_id,
        username: event.username,
        displayName: event.display_name,
        caption: text,
        attachments: mediaAttachments,
      });
    }

    // 3. Automatic grading for videos posted in configured source channels
    const targetChannelIds = event.channel_id ? config.channelRoutes.get(event.channel_id) : undefined;
    if (!targetChannelIds || targetChannelIds.length === 0) return;

    if (mediaAttachments.length === 0) return;

    const dedupeMsgId = msgId || String(Date.now());
    for (const att of mediaAttachments) {
      const dedupeKey = `${dedupeMsgId}:${att.url}`;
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

  // Diagnostic + self-heal: verify every configured clan & source channel is initialized and joined
  // (works around Mezon ListClanDescs occasionally omitting newly added clans after a restart).
  const loadedClans = Array.from(client.clans.values())
    .map((c) => c.id)
    .filter((id) => id && id !== '0');
  console.log(`[Bot] Loaded clans (${loadedClans.length}): [${loadedClans.join(', ')}]`);

  const internalClient = client as unknown as {
    ensureValidSession?: () => Promise<{ token?: string }>;
    socketManager?: {
      ensureClanObjects?: (clans: Array<{ clan_id: string; clan_name: string }>, token: string) => void;
      initClanChannelsAndJoin?: (clan: { clan_id: string; clan_name?: string }) => Promise<boolean>;
      getSocket?: () => {
        joinClanChat?: (clanId: string) => Promise<unknown>;
        joinChat?: (
          clanId: string,
          channelId: string,
          channelType: number,
          isPublic: boolean
        ) => Promise<unknown>;
      };
    };
  };
  const socketMgr = internalClient.socketManager;
  const rawSocket = socketMgr?.getSocket?.();
  const joinedClans = new Set<string>(loadedClans);

  // Force-init any explicit CLAN_IDS that Mezon's ListClanDescs omitted
  const missingClanIds = Array.from(config.clanIds).filter((id) => id !== '0' && !joinedClans.has(id));
  if (missingClanIds.length > 0 && socketMgr?.ensureClanObjects && socketMgr?.initClanChannelsAndJoin) {
    try {
      const session = await internalClient.ensureValidSession?.();
      const token = session?.token || '';
      if (token) {
        const clanDescs = missingClanIds.map((clan_id) => ({ clan_id, clan_name: '' }));
        socketMgr.ensureClanObjects(clanDescs, token);
        for (const desc of clanDescs) {
          const ok = await socketMgr.initClanChannelsAndJoin(desc);
          if (ok) {
            joinedClans.add(desc.clan_id);
            console.log(`[Bot] Force-joined clan ${desc.clan_id} (via CLAN_IDS workaround)`);
          } else {
            console.warn(`[Bot] Force-join clan ${desc.clan_id} failed`);
          }
        }
      }
    } catch (err) {
      console.warn('[Bot] Failed to force-init CLAN_IDS:', err);
    }
  }

  for (const srcChannelId of config.channelRoutes.keys()) {
    try {
      const ch = await resolveChannelById(client, srcChannelId);
      if (!ch) {
        console.warn(`[Bot] Route channel ${srcChannelId} could not be resolved (bot may not be in it)`);
        continue;
      }
      const clanId = ch.clan?.id || '';
      const isPrivate = Boolean(ch.is_private);
      const chType = Number(ch.channel_type || 1);
      console.log(
        `[Bot] Route channel ready: id=${srcChannelId}, name="${ch.name || ''}", clan=${clanId || 'unknown'}, private=${isPrivate}, type=${chType}`
      );
      if (rawSocket && clanId && clanId !== '0') {
        if (!joinedClans.has(clanId) && rawSocket.joinClanChat) {
          await rawSocket.joinClanChat(clanId).catch((err) => {
            console.warn(`[Bot] Explicit joinClanChat(${clanId}) failed:`, err);
          });
          joinedClans.add(clanId);
        }
        if (rawSocket.joinChat) {
          await rawSocket.joinChat(clanId, srcChannelId, chType, !isPrivate).catch((err) => {
            console.warn(`[Bot] Explicit joinChat(${srcChannelId}) failed:`, err);
          });
        }
      }
    } catch (err) {
      console.warn(`[Bot] Failed to inspect/join route channel ${srcChannelId}:`, err);
    }
  }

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
