import { EMarkdownType, type ChannelMessageContent } from 'mezon-sdk';
import type { LlmFeedbackInput, LlmFeedbackOutput } from './llm';
import type { SaelGradeResponse, SaelIncorrectItem } from './sael';
import type { TranscriptSegment, TranscriptWord } from './stt';

const ISSUE_LABELS_FOR_PARENTS: Record<string, string> = {
  no_speech: 'Chưa nghe rõ giọng bé trong video',
  too_short: 'Đoạn bé nói hơi ngắn (dưới 1.5 giây)',
  too_quiet: 'Âm lượng hơi nhỏ — nên để điện thoại gần bé hơn một chút',
  clipping: 'Âm thanh hơi bị rè/vỡ — nên để điện thoại cách miệng bé khoảng 20–30 cm',
  high_noise: 'Xung quanh hơi có nhiều tạp âm nền',
  high_reverb: 'Phòng hơi vang một chút',
  low_bandwidth: 'Âm thanh hơi nghẹt (có thể do tai nghe Bluetooth hoặc mic bị che)',
  low_freq_rumble: 'Có tiếng ù trầm hoặc tiếng gió nhẹ ở nền',
};

/**
 * Full 39-phoneme ARPAbet guide written in plain, direct Vietnamese (no "mẹ nhắc bé").
 */
const PHONEME_GUIDE: Record<string, { label: string; tip: string }> = {
  // Consonants (24)
  P: { label: 'Âm "p"', tip: 'mím hai môi rồi bật nhẹ hơi ra (không rung cổ họng)' },
  B: { label: 'Âm "b"', tip: 'mím hai môi rõ rồi bật ra có tiếng vang' },
  T: { label: 'Âm "t"', tip: 'bật nhẹ đầu lưỡi ra sau răng trên, nhất là ở cuối từ' },
  D: { label: 'Âm "d"', tip: 'đọc rõ âm "đ/d" ở đầu và cuối từ' },
  K: { label: 'Âm "k"', tip: 'bật nhẹ hơi từ cuống họng cho dứt khoát, nhất là âm cuối' },
  G: { label: 'Âm "g"', tip: 'đọc rõ âm "g" có rung nhẹ cổ họng' },
  CH: { label: 'Âm "ch"', tip: 'chu môi nhẹ rồi bật gọn âm "ch" (như trong "chair")' },
  JH: { label: 'Âm "j/dg"', tip: 'chu môi nhẹ và đọc rõ âm "dờ-chờ" có rung giọng (như trong "jump")' },
  F: { label: 'Âm "f"', tip: 'chạm nhẹ răng trên vào môi dưới rồi thổi hơi nhẹ' },
  V: { label: 'Âm "v"', tip: 'chạm nhẹ răng trên vào môi dưới và rung giọng' },
  TH: { label: 'Âm "th" (vô thanh)', tip: 'đặt nhẹ đầu lưỡi giữa hai hàm răng rồi thổi hơi nhẹ (như "think")' },
  DH: { label: 'Âm "th" (hữu thanh)', tip: 'đặt nhẹ đầu lưỡi giữa hai hàm răng và rung nhẹ giọng (như "this")' },
  S: { label: 'Âm "s"', tip: 'kéo nhẹ hơi xì qua kẽ răng cho rõ, đặc biệt ở cuối từ' },
  Z: { label: 'Âm "z"', tip: 'đọc âm "z" có rung nhẹ cổ họng (như tiếng ong kêu)' },
  SH: { label: 'Âm "sh"', tip: 'chu môi nhẹ rồi thổi hơi "sờ" nặng (như "she", "shoe")' },
  ZH: { label: 'Âm "zh"', tip: 'chu môi nhẹ và rung giọng (như âm giữa trong "treasure")' },
  HH: { label: 'Âm "h"', tip: 'thở nhẹ một luồng hơi rõ ở đầu từ (như "hat", "hello")' },
  M: { label: 'Âm "m"', tip: 'khép kín hai môi khi kết thúc âm "m"' },
  N: { label: 'Âm "n"', tip: 'đưa đầu lưỡi chạm nhẹ vòm miệng sau răng trên cho rõ âm "n"' },
  NG: { label: 'Âm "ng"', tip: 'đọc rõ âm mũi "ng" ở cuối từ (như "sing", "going")' },
  L: { label: 'Âm "l"', tip: 'đưa đầu lưỡi chạm nhẹ chân răng trên khi đọc âm "l"' },
  R: { label: 'Âm "r"', tip: 'cong nhẹ đầu lưỡi lên (không chạm vòm miệng) và hơi tròn môi' },
  W: { label: 'Âm "w"', tip: 'tròn môi nhỏ như huýt sáo rồi mở miệng đọc âm "w"' },
  Y: { label: 'Âm "y"', tip: 'đọc rõ âm "dờ/y" nhẹ ở đầu từ (như "yes", "you")' },

  // Vowels (15)
  IY: { label: 'Âm "i dài"', tip: 'hơi cười nhẹ và kéo dài âm "i" thêm một chút (như "see", "tree")' },
  IH: { label: 'Âm "i ngắn"', tip: 'đọc gọn, thả lỏng môi (như "sit", "big", không kéo dài quá)' },
  EY: { label: 'Âm "ây"', tip: 'đọc rõ âm "ây" liền mạch (như "day", "train", không rút thành "e")' },
  EH: { label: 'Âm "e"', tip: 'mở miệng vừa phải, đọc rõ âm "e" (như "bed", "red", "everyone")' },
  AE: { label: 'Âm "a bẹt"', tip: 'mở miệng rộng hơn một chút giữa "a" và "e" (như "cat", "hat")' },
  AA: { label: 'Âm "a mở"', tip: 'mở miệng rộng và hạ hàm xuống một chút (như "hot", "father")' },
  AO: { label: 'Âm "o mở"', tip: 'tròn môi vừa phải, đọc rõ âm "o" sâu hơn một chút (như "door", "ball")' },
  OW: { label: 'Âm "âu"', tip: 'tròn môi dần về cuối âm "âu" (như "go", "home")' },
  UH: { label: 'Âm "u ngắn"', tip: 'đọc gọn âm "u/ư" nhẹ, không chu môi quá chặt (như "book", "good")' },
  UW: { label: 'Âm "u dài"', tip: 'chu môi tròn rõ và kéo dài âm "u" một chút (như "room", "blue")' },
  AH: { label: 'Âm "ơ/ă" ngắn', tip: 'thả lỏng miệng, đọc ngắn và nhẹ (như "cup", "bus")' },
  ER: { label: 'Âm "ơ" cong lưỡi', tip: 'hơi cong nhẹ đầu lưỡi khi đọc âm "ơ" (như "bird", "nurse", "her")' },
  AY: { label: 'Âm "ai"', tip: 'mở miệng rõ từ "a" chuyển sang "i" (như "my", "night", "like")' },
  AW: { label: 'Âm "ao"', tip: 'mở miệng từ "a" rồi tròn môi sang "u" (như "house", "down")' },
  OY: { label: 'Âm "oi"', tip: 'tròn môi "o" rồi chuyển rõ sang "i" (như "boy", "toy")' },
};

// Common weak-form function words that even native speakers reduce in natural speech
const FUNCTION_WORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'up', 'out',
  'and', 'or', 'but', 'so', 'not', 'as', 'if', 'is', 'am', 'are', 'was', 'were', 'be', 'been',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'can', 'could', 'should',
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
  'my', 'your', 'his', 'its', 'our', 'their', 'this', 'that', 'these', 'those', 'how', 'who',
  "i'm", "it's", "that's", "don't", "can't", "won't", "we're", "you're", "they're",
]);

function normalizeWord(w: string): string {
  return w.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
}

function stars(count: number): string {
  const n = Math.max(1, Math.min(5, Math.round(count)));
  return '⭐'.repeat(n) + '☆'.repeat(5 - n);
}

function starLabel(count: number): string {
  if (count >= 5) return 'Xuất sắc!';
  if (count === 4) return 'Rất tốt';
  if (count === 3) return 'Khá tốt — đang tiến bộ';
  return 'Cần luyện thêm một chút';
}

function formatDurationVi(seconds: number): string {
  const total = Math.round(seconds);
  if (total < 60) return `${total} giây`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return secs > 0 ? `${mins} phút ${secs} giây` : `${mins} phút`;
}

function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function computeKidRatings(sael: SaelGradeResponse) {
  const prComp = sael.components?.pronunciation;
  const flComp = sael.components?.fluency;
  const proComp = sael.components?.prosody;

  const per = prComp?.phone_error_rate;
  const gopMed = prComp?.gop_median;
  const adultPr = sael.bands?.pronunciation;
  let clarityStars = 3;
  if (typeof per === 'number') {
    const strongGop = typeof gopMed === 'number' && gopMed >= -0.5;
    if (per <= 0.12 && (typeof gopMed !== 'number' || gopMed >= -0.3)) clarityStars = 5;
    else if (per <= 0.3 || (per <= 0.38 && strongGop)) clarityStars = 4;
    else if (per <= 0.55) clarityStars = 3;
    else if (per <= 0.8) clarityStars = 2;
    else clarityStars = 1;
  } else if (typeof adultPr === 'number') {
    if (adultPr >= 6.5) clarityStars = 5;
    else if (adultPr >= 4.5) clarityStars = 4;
    else if (adultPr >= 3.0) clarityStars = 3;
    else clarityStars = 2;
  }

  const wpm = flComp?.words_per_minute_text;
  const rhythm = proComp?.rhythm_score;
  let fluencyStars = 3;
  if (typeof wpm === 'number' && wpm > 0) {
    const effectiveWpm = wpm > 170 ? 90 : wpm;
    if (effectiveWpm >= 105 && (typeof rhythm !== 'number' || rhythm >= 70)) fluencyStars = 5;
    else if (effectiveWpm >= 75 || (effectiveWpm >= 60 && typeof rhythm === 'number' && rhythm >= 82)) {
      fluencyStars = 4;
    } else if (effectiveWpm >= 45) fluencyStars = 3;
    else if (effectiveWpm >= 25) fluencyStars = 2;
    else fluencyStars = 1;
  }

  const f0Std = proComp?.f0_std_semitones;
  let intonationStars = 3;
  if (typeof f0Std === 'number') {
    if (f0Std >= 6.5 && (typeof rhythm !== 'number' || rhythm >= 70)) intonationStars = 5;
    else if (f0Std >= 3.8) intonationStars = 4;
    else if (f0Std >= 2.0) intonationStars = 3;
    else intonationStars = 2;
  }

  // Cross-criterion caps
  if (clarityStars <= 1 || fluencyStars <= 1) {
    intonationStars = Math.min(intonationStars, 2);
  } else if (clarityStars <= 2 || fluencyStars <= 2) {
    intonationStars = Math.min(intonationStars, 3);
  }
  if (clarityStars <= 3) {
    fluencyStars = Math.min(fluencyStars, 4);
    intonationStars = Math.min(intonationStars, 4);
  }

  return { clarityStars, fluencyStars, intonationStars };
}

function summarizeIssuesForParents(issues: string[] | undefined): string[] {
  if (!issues || issues.length === 0) return [];
  return issues.map((code) => ISSUE_LABELS_FOR_PARENTS[code] || code);
}

type PhonemeSelection = {
  highlightedSentences: string[];
  tipLines: string[];
};

function isSeverePhonemeError(item: SaelIncorrectItem): boolean {
  if (item.color) return item.color.toLowerCase() === 'red';
  if (item.decision) return item.decision.toLowerCase() === 'error';
  if (typeof item.score === 'number') return item.score < 50;
  // Backward-compatible fallback if an item lacks severity metadata
  return true;
}

/**
 * Deterministically builds 1-to-1 synced pronunciation practice sentences and Vietnamese phoneme tips
 * directly from Mezon-SAEL severe phoneme errors (`color === "red"` / `score < 50`) + `PHONEME_GUIDE`.
 *
 * Guarantees:
 * - Shows ONLY severely mispronounced words (drops mild `yellow`/`warning` items)
 * - Ranks words per phoneme by lowest SAEL score first (worst errors first, not just earliest words)
 * - 100% 1-to-1 consistency: every bolded word in `highlightedSentences` is explained in `tipLines` and vice versa
 * - 100% reproducible across repeated grading runs
 */
function buildSyncedPronunciationGuidance(
  transcript: string,
  items: SaelIncorrectItem[] | undefined,
  clarityStars: number,
  per: number | null | undefined
): PhonemeSelection {
  if (!items || items.length === 0 || (clarityStars >= 5 && typeof per === 'number' && per <= 0.1)) {
    return { highlightedSentences: [], tipLines: [] };
  }

  type WordSeverity = { raw: string; minScore: number };
  type PhonemeBucket = { count: number; minScore: number; words: Map<string, WordSeverity> };
  const grouped = new Map<string, PhonemeBucket>();

  for (const item of items) {
    if (!isSeverePhonemeError(item)) continue;

    const phoneme = (item.phoneme || '').replace(/[0-9]/g, '').toUpperCase().trim();
    if (!phoneme) continue;

    const rawWord = (item.word || '').trim();
    const normWord = normalizeWord(rawWord);
    if (!normWord || normWord.length <= 2 || FUNCTION_WORDS.has(normWord)) continue;

    const score = typeof item.score === 'number' ? item.score : 50;

    let bucket = grouped.get(phoneme);
    if (!bucket) {
      bucket = { count: 0, minScore: score, words: new Map() };
      grouped.set(phoneme, bucket);
    }
    bucket.count += 1;
    if (score < bucket.minScore) bucket.minScore = score;

    const existing = bucket.words.get(normWord);
    if (!existing) {
      bucket.words.set(normWord, { raw: rawWord, minScore: score });
    } else if (score < existing.minScore) {
      existing.minScore = score;
    }
  }

  if (grouped.size === 0) {
    return { highlightedSentences: [], tipLines: [] };
  }

  // Prioritize phonemes with the most severe errors (tie-break by lowest minScore)
  const allSorted = Array.from(grouped.entries()).sort(
    (a, b) => b[1].count - a[1].count || a[1].minScore - b[1].minScore
  );

  let selected: Array<[string, PhonemeBucket]>;
  if (clarityStars >= 5) {
    selected = allSorted.filter(([, info]) => info.count >= 3).slice(0, 2);
  } else {
    const recurring = allSorted.filter(([, info]) => info.count >= 2);
    selected = (recurring.length > 0 ? recurring : allSorted.slice(0, 3)).slice(0, 5);
  }

  // Pick up to 4 WORST-SCORED words per phoneme so we highlight real mistakes, not mild early words
  const MAX_WORDS_PER_PHONEME = 4;
  const candidateTargets = new Set<string>();
  const phonemeCandidates = selected.map(([phoneme, info]) => {
    const worstWords = Array.from(info.words.values())
      .sort((a, b) => a.minScore - b.minScore)
      .slice(0, MAX_WORDS_PER_PHONEME)
      .map((w) => w.raw);
    for (const w of worstWords) candidateTargets.add(normalizeWord(w));
    return { phoneme, picked: worstWords };
  });

  const highlightedSentences = buildHighlightedSentences(transcript, candidateTargets, 6);

  // Collect the exact words that ended up bolded inside the chosen sentences
  const actuallyBolded = new Set<string>();
  for (const s of highlightedSentences) {
    for (const m of s.matchAll(/\*\*([^*]+)\*\*/g)) {
      actuallyBolded.add(normalizeWord(m[1]));
    }
  }

  const tipLines: string[] = [];
  for (const { phoneme, picked } of phonemeCandidates) {
    const guide = PHONEME_GUIDE[phoneme];
    const label = guide ? guide.label : `Âm "${phoneme.toLowerCase()}"`;
    const tip = guide ? guide.tip : 'đọc chậm và rõ hơn một chút';

    const matchedWords =
      actuallyBolded.size > 0
        ? picked.filter((w) => actuallyBolded.has(normalizeWord(w)))
        : picked;
    if (matchedWords.length === 0) continue;

    const wordsPart = ` (trong ${matchedWords.map((w) => `"${w}"`).join(', ')})`;
    tipLines.push(`• ${label}${wordsPart}: ${tip}.`);
  }

  return { highlightedSentences, tipLines };
}

/**
 * Extracts only the sentences from `transcript` that contain at least one word in `targetWords`,
 * wrapping those words with `**word**` markers so `toMezonMessageContent` can bold them via `mk`.
 */
function buildHighlightedSentences(
  transcript: string,
  targetWords: Set<string>,
  maxSentences = 8
): string[] {
  if (!transcript.trim() || targetWords.size === 0) return [];

  const rawSentences = transcript
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const matched: Array<{ text: string; hitCount: number; order: number }> = [];

  rawSentences.forEach((sentence, idx) => {
    let hitCount = 0;
    const highlighted = sentence.replace(/[A-Za-z][A-Za-z']*/g, (token) => {
      const norm = normalizeWord(token);
      if (targetWords.has(norm)) {
        hitCount += 1;
        return `**${token}**`;
      }
      return token;
    });
    if (hitCount > 0) {
      matched.push({ text: highlighted, hitCount, order: idx });
    }
  });

  if (matched.length <= maxSentences) {
    return matched.map((m) => `• ${m.text}`);
  }

  // Keep the sentences with the most target words, preserving their original order in the story
  const top = [...matched]
    .sort((a, b) => b.hitCount - a.hitCount || a.order - b.order)
    .slice(0, maxSentences)
    .sort((a, b) => a.order - b.order);

  return top.map((m) => `• ${m.text}`);
}

/**
 * Converts a string with `**bold**` markers into Mezon's `{ t, mk }` format
 * (strips `**` and adds `EMarkdownType.BOLD` ranges so Mezon renders actual bold text).
 */
export function toMezonMessageContent(markedText: string): ChannelMessageContent {
  let plain = '';
  const mk: Array<{ type: EMarkdownType; s: number; e: number }> = [];
  const regex = /\*\*([^*]+)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(markedText)) !== null) {
    plain += markedText.slice(lastIndex, match.index);
    const s = plain.length;
    plain += match[1];
    const e = plain.length;
    mk.push({ type: EMarkdownType.BOLD, s, e });
    lastIndex = regex.lastIndex;
  }
  plain += markedText.slice(lastIndex);

  return mk.length > 0 ? { t: plain, mk } : { t: plain };
}

function formatDateVi(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

export type FeedbackParams = {
  studentName: string;
  mentionHandle: string;
  filename: string;
  transcript: string;
  sael: SaelGradeResponse;
  date?: Date;
  llm?: LlmFeedbackOutput | null;
};

/**
 * Builds the compact JSON payload sent to Qwen LLM (including PER, gop_median,
 * WPM, rhythm_score, f0_std_semitones, adult IELTS bands, and transcript).
 * Returns null if the video was rejected by validation gates (no LLM call needed).
 */
export function buildLlmFeedbackInput(params: {
  transcript: string;
  sael: SaelGradeResponse;
}): LlmFeedbackInput | null {
  const { transcript, sael } = params;
  const status = sael.inference_status || sael.status || 'ok';
  const aq = sael.audio_quality;

  if (
    status === 'non_english' ||
    status === 'no_speech_detected' ||
    status === 'poor_audio_quality' ||
    aq?.status === 'rejected'
  ) {
    return null;
  }

  const prComp = sael.components?.pronunciation;
  const flComp = sael.components?.fluency;
  const proComp = sael.components?.prosody;

  // Cap transcript at 3000 chars so prompt stays well within max_model_len = 8192
  const clippedTranscript =
    transcript.length > 3000 ? `${transcript.slice(0, 2997)}...` : transcript;

  return {
    video_duration_s: aq?.metrics?.duration_s ?? null,
    word_count: countWords(transcript),
    acoustic_metrics: {
      ielts_bands: {
        pronunciation: sael.bands?.pronunciation ?? null,
        fluency: sael.bands?.fluency ?? null,
      },
      pronunciation: {
        phone_error_rate: prComp?.phone_error_rate ?? null,
        gop_median: prComp?.gop_median ?? null,
      },
      fluency: {
        words_per_minute_text: flComp?.words_per_minute_text ?? null,
      },
      prosody: {
        rhythm_score: proComp?.rhythm_score ?? null,
        f0_std_semitones: proComp?.f0_std_semitones ?? null,
      },
    },
    audio_warnings: aq?.status === 'warning' && aq.issues ? aq.issues : [],
    transcript: clippedTranscript,
  };
}

/**
 * Computes Mezon mention spans `[s, e)` for every occurrence of `@<mentionHandle>` in `plainText`.
 */
export function buildUserMentions(
  plainText: string,
  userId: string | undefined,
  mentionHandle: string
): Array<{ user_id: string; username: string; s: number; e: number }> {
  if (!userId || !mentionHandle) return [];
  const token = `@${mentionHandle}`;
  const mentions: Array<{ user_id: string; username: string; s: number; e: number }> = [];
  let idx = plainText.indexOf(token);
  while (idx >= 0) {
    mentions.push({
      user_id: userId,
      username: mentionHandle,
      s: idx,
      e: idx + token.length,
    });
    idx = plainText.indexOf(token, idx + token.length);
  }
  return mentions;
}

/**
 * Short, public summary posted in the shared channel.
 * Mentions the sender and lets them know detailed comments & pronunciation tips were sent via DM.
 */
export function formatPublicFeedbackSummary(
  params: FeedbackParams & { dmDelivered: boolean }
): string {
  const { mentionHandle, filename, transcript, sael, date, dmDelivered } = params;
  const status = sael.inference_status || sael.status || 'ok';
  const aq = sael.audio_quality;

  const lines: string[] = [];
  lines.push(`🌟 Nhận xét bài tập nói tiếng Anh của bé`);
  lines.push(`👶 @${mentionHandle} | 📅 ${formatDateVi(date)} | 🎬 Video: ${filename}`);

  const dmNotice = dmDelivered
    ? `📩 Nhận xét chi tiết các câu cần chỉnh và hướng dẫn sửa phát âm đã được gửi qua tin nhắn riêng (DM) cho @${mentionHandle} nhé!`
    : `⚠️ Hệ thống chưa gửi được tin nhắn riêng (DM) cho @${mentionHandle} — vui lòng kiểm tra cài đặt nhận tin nhắn từ bot nhé.`;

  if (
    status === 'non_english' ||
    status === 'no_speech_detected' ||
    status === 'poor_audio_quality' ||
    aq?.status === 'rejected'
  ) {
    lines.push('');
    lines.push(
      status === 'non_english'
        ? `💬 Video này hệ thống chưa nhận diện rõ tiếng Anh.`
        : `💬 Video này âm thanh chưa đủ rõ để chấm điểm.`
    );
    lines.push(dmNotice);
    return lines.join('\n');
  }

  const speechDur = aq?.metrics?.speech_duration_s;
  const wordCount = countWords(transcript);
  const fallbackRatings = computeKidRatings(sael);
  const clarityStars = params.llm?.stars.pronunciation_clarity ?? fallbackRatings.clarityStars;
  const fluencyStars = params.llm?.stars.fluency_and_rhythm ?? fallbackRatings.fluencyStars;
  const intonationStars = params.llm?.stars.intonation_and_expression ?? fallbackRatings.intonationStars;

  lines.push('');
  if (params.llm?.public_praise) {
    lines.push(`💖 ${params.llm.public_praise}`);
  } else if (speechDur !== undefined && speechDur >= 10) {
    lines.push(
      `💖 Bé đã hoàn thành tốt bài tập nói dài ${formatDurationVi(speechDur)}${wordCount >= 5 ? ` (~${wordCount} từ)` : ''}!`
    );
  } else {
    lines.push(`💖 Bé đã rất tự tin hoàn thành video thực hành nói tiếng Anh!`);
  }

  lines.push('');
  lines.push(`🎯 Đánh giá tổng quan (tham khảo cho bé):`);
  lines.push(`• Độ rõ phát âm: ${stars(clarityStars)} (${starLabel(clarityStars)})`);
  lines.push(`• Độ trôi chảy & nhịp đọc: ${stars(fluencyStars)} (${starLabel(fluencyStars)})`);
  lines.push(`• Ngữ điệu & biểu cảm: ${stars(intonationStars)} (${starLabel(intonationStars)})`);
  if (typeof params.llm?.stars.vocabulary === 'number') {
    lines.push(
      `• Từ vựng & diễn đạt: ${stars(params.llm.stars.vocabulary)} (${starLabel(params.llm.stars.vocabulary)})`
    );
  }
  if (typeof params.llm?.stars.grammar === 'number') {
    lines.push(
      `• Ngữ pháp & cấu trúc câu: ${stars(params.llm.stars.grammar)} (${starLabel(params.llm.stars.grammar)})`
    );
  }

  lines.push('');
  lines.push(dmNotice);
  return lines.join('\n');
}

/**
 * Full detailed feedback sent privately to the user via Mezon DM.
 */
function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function tokenizeWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z']+/g) || []).filter(Boolean);
}

/**
 * Finds the exact `[M:SS]` timestamp in the video for a quoted sentence (e.g. from `vocab_grammar_tips`)
 * by matching its words against Whisper's word-level timestamps (with segment-level fallback).
 */
export function findQuoteTimestamp(
  tipText: string,
  segments?: TranscriptSegment[],
  words?: TranscriptWord[]
): string | null {
  // Prefer the first quoted snippet (the original sentence spoken by the child)
  const quoted = /["“]([^"”]{4,})["”]/.exec(tipText)?.[1];
  const queryWords = tokenizeWords(quoted || tipText);
  if (queryWords.length < 2) return null;

  // 1. Exact word-level sliding window (accurate to ~1 second even inside multi-sentence segments)
  if (words && words.length >= 2) {
    const normWords = words.map((w) => ({
      start: w.start,
      norm: tokenizeWords(w.word)[0] || '',
    }));
    const winLen = Math.min(normWords.length, Math.max(queryWords.length + 2, 4));
    const querySet = new Set(queryWords);
    let bestScore = 0;
    let bestStart: number | null = null;

    for (let i = 0; i < normWords.length; i++) {
      // Anchor preference: boost if window starts on one of the first 2 words of the quote
      const startsMatch =
        normWords[i].norm === queryWords[0] || normWords[i].norm === queryWords[1];
      const end = Math.min(normWords.length, i + winLen);
      const winSet = new Set<string>();
      for (let j = i; j < end; j++) {
        if (normWords[j].norm) winSet.add(normWords[j].norm);
      }
      let matches = 0;
      for (const qw of querySet) {
        if (winSet.has(qw)) matches += 1;
      }
      if (matches < 2) continue;
      const coverage = matches / querySet.size;
      const score = coverage + (startsMatch ? 0.15 : 0);
      if (score > bestScore && coverage >= 0.45) {
        bestScore = score;
        bestStart = normWords[i].start;
      }
    }

    if (bestStart !== null) {
      return formatTimestamp(bestStart);
    }
  }

  // 2. Fallback to segment-level matching when word timestamps are unavailable
  if (!segments || segments.length === 0) return null;

  const querySet = new Set(queryWords);
  let bestScore = 0;
  let bestStart: number | null = null;

  for (let i = 0; i < segments.length; i++) {
    const windows = [
      { start: segments[i].start, text: segments[i].text, bonus: 0.01 },
      ...(i + 1 < segments.length
        ? [{ start: segments[i].start, text: `${segments[i].text} ${segments[i + 1].text}`, bonus: 0 }]
        : []),
    ];

    for (const win of windows) {
      const segSet = new Set(tokenizeWords(win.text));
      let matches = 0;
      for (const w of querySet) {
        if (segSet.has(w)) matches += 1;
      }
      if (matches < 2) continue;
      const score = matches / querySet.size + win.bonus;
      if (score > bestScore) {
        bestScore = score;
        bestStart = win.start;
      }
    }
  }

  return bestStart !== null && bestScore >= 0.45 ? formatTimestamp(bestStart) : null;
}

export function formatFeedbackMessage(params: {
  studentName: string;
  filename: string;
  transcript: string;
  segments?: TranscriptSegment[];
  words?: TranscriptWord[];
  sael: SaelGradeResponse;
  date?: Date;
  llm?: LlmFeedbackOutput | null;
}): string {
  const { studentName, filename, transcript, segments, words, sael, date, llm } = params;
  const status = sael.inference_status || sael.status || 'ok';
  const aq = sael.audio_quality;

  const lines: string[] = [];
  lines.push(`🌟 Nhận xét bài tập nói tiếng Anh của bé`);
  lines.push(`👶 Bé / Tài khoản: ${studentName} | 📅 ${formatDateVi(date)} | 🎬 Video: ${filename}`);

  // Case 1: Rejected by validation gates
  if (status === 'non_english') {
    lines.push('');
    lines.push(`💬 Hệ thống chưa nhận diện được tiếng Anh trong video này`);
    lines.push(`• Có thể bé nói hơi nhỏ hoặc trong video chủ yếu là tiếng Việt.`);
    lines.push(`• Hãy giúp bé quay lại một đoạn ngắn nói tiếng Anh rõ hơn để hệ thống gửi nhận xét nhé! 💖`);
    return lines.join('\n');
  }

  if (status === 'no_speech_detected' || status === 'poor_audio_quality' || aq?.status === 'rejected') {
    const reasons = summarizeIssuesForParents(aq?.issues);
    lines.push('');
    lines.push(`💬 Video này âm thanh chưa đủ rõ để hệ thống nhận xét cho bé:`);
    if (reasons.length > 0) {
      for (const r of reasons) lines.push(`• ${r}`);
    } else {
      lines.push(`• Chưa nghe rõ giọng bé trong video.`);
    }
    lines.push(`• Chọn góc yên tĩnh và đặt điện thoại gần bé hơn một chút rồi gửi lại nhé! 💖`);
    return lines.join('\n');
  }

  // Case 2: Scored normally
  const speechDur = aq?.metrics?.speech_duration_s;
  const wpm = sael.components?.fluency?.words_per_minute_text;
  const f0Std = sael.components?.prosody?.f0_std_semitones;
  const rhythm = sael.components?.prosody?.rhythm_score;
  const wordCount = countWords(transcript);

  const fallbackRatings = computeKidRatings(sael);
  const clarityStars = llm?.stars.pronunciation_clarity ?? fallbackRatings.clarityStars;
  const fluencyStars = llm?.stars.fluency_and_rhythm ?? fallbackRatings.fluencyStars;
  const intonationStars = llm?.stars.intonation_and_expression ?? fallbackRatings.intonationStars;

  const praises: string[] = [];
  if (llm?.dm_praise && llm.dm_praise.length > 0) {
    for (const p of llm.dm_praise) praises.push(`• ${p}`);
  } else {
    if (speechDur !== undefined && speechDur >= 45) {
      praises.push(
        `• Bé rất chăm chỉ và kiên trì — đã nói/đọc liên tục khoảng ${formatDurationVi(speechDur)}${wordCount >= 10 ? ` (~${wordCount} từ)` : ''}!`
      );
    } else if (speechDur !== undefined && speechDur >= 10) {
      praises.push(
        `• Bé đã hoàn thành tốt bài tập nói dài ${formatDurationVi(speechDur)}${wordCount >= 5 ? ` (~${wordCount} từ)` : ''}!`
      );
    }

    if ((typeof f0Std === 'number' && f0Std >= 3.5) || (typeof rhythm === 'number' && rhythm >= 80)) {
      praises.push(`• Giọng bé có ngữ điệu và nhịp đọc rất sinh động, tự nhiên (không bị đọc đều đều).`);
    }

    if (typeof wpm === 'number' && wpm >= 45 && wpm <= 130) {
      praises.push(`• Tốc độ đọc vừa phải (~${Math.round(wpm)} từ/phút), rõ chữ và dễ nghe.`);
    }

    if (praises.length === 0) {
      praises.push(`• Bé rất tự tin khi quay video thực hành nói tiếng Anh!`);
    }
  }

  lines.push('');
  lines.push(`💖 Điểm khen ngợi:`);
  lines.push(...praises);

  lines.push('');
  lines.push(`🎯 Đánh giá tổng quan (tham khảo cho bé):`);
  lines.push(`• Độ rõ phát âm: ${stars(clarityStars)} (${starLabel(clarityStars)})`);
  lines.push(`• Độ trôi chảy & nhịp đọc: ${stars(fluencyStars)} (${starLabel(fluencyStars)})`);
  lines.push(`• Ngữ điệu & biểu cảm: ${stars(intonationStars)} (${starLabel(intonationStars)})`);
  if (typeof llm?.stars.vocabulary === 'number') {
    lines.push(
      `• Từ vựng & diễn đạt: ${stars(llm.stars.vocabulary)} (${starLabel(llm.stars.vocabulary)})`
    );
  }
  if (typeof llm?.stars.grammar === 'number') {
    lines.push(
      `• Ngữ pháp & cấu trúc câu: ${stars(llm.stars.grammar)} (${starLabel(llm.stars.grammar)})`
    );
  }

  const { highlightedSentences, tipLines } = buildSyncedPronunciationGuidance(
    transcript,
    sael.incorrectness,
    clarityStars,
    sael.components?.pronunciation?.phone_error_rate
  );

  if (highlightedSentences.length > 0) {
    lines.push('');
    lines.push(`📝 Các câu có từ cần chỉnh phát âm (từ in đậm):`);
    lines.push(...highlightedSentences);
  }

  if (tipLines.length > 0) {
    lines.push('');
    lines.push(
      clarityStars >= 5
        ? `💡 Phát âm đã rất rõ và tự nhiên! Chỉ lưu ý nhẹ thêm:`
        : `💡 Hướng dẫn chỉnh phát âm cho chuẩn:`
    );
    lines.push(...tipLines);
  } else if (clarityStars >= 5) {
    lines.push('');
    lines.push(`💡 Phát âm của bé đã rất rõ ràng và tự nhiên, hầu như không có lỗi đáng kể!`);
  }

  if (llm?.vocab_grammar_tips && llm.vocab_grammar_tips.length > 0) {
    lines.push('');
    lines.push(`📚 Góp ý từ vựng & ngữ pháp:`);
    for (const tip of llm.vocab_grammar_tips) {
      const ts = findQuoteTimestamp(tip, segments, words);
      lines.push(ts ? `• [${ts}] ${tip}` : `• ${tip}`);
    }
  }

  if (llm?.closing_note) {
    lines.push('');
    lines.push(`✨ ${llm.closing_note}`);
  } else if (aq?.status === 'warning' && aq.issues?.length) {
    lines.push('');
    lines.push(`🔊 Góp ý nhỏ khi quay video lần sau:`);
    for (const r of summarizeIssuesForParents(aq.issues)) {
      lines.push(`• ${r}`);
    }
  }

  return lines.join('\n');
}
