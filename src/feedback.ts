import type { SaelGradeResponse, SaelIncorrectItem } from './sael';

const ISSUE_LABELS_FOR_PARENTS: Record<string, string> = {
  no_speech: 'Chưa nghe rõ giọng bé trong video',
  too_short: 'Đoạn bé nói hơi ngắn (dưới 1.5 giây)',
  too_quiet: 'Âm lượng hơi nhỏ — mẹ thử để điện thoại gần bé hơn một chút nhé',
  clipping: 'Âm thanh hơi bị rè/vỡ — mẹ để điện thoại cách miệng bé khoảng 20–30 cm nhé',
  high_noise: 'Xung quanh hơi có nhiều tạp âm nền',
  high_reverb: 'Phòng hơi vang một chút',
  low_bandwidth: 'Âm thanh hơi nghẹt (có thể do tai nghe Bluetooth hoặc mic bị che)',
  low_freq_rumble: 'Có tiếng ù trầm hoặc tiếng gió nhẹ ở nền',
};

/**
 * Full 39-phoneme ARPAbet guide written in plain, parent-friendly Vietnamese.
 */
const PHONEME_PARENT_TIPS: Record<string, { label: string; tip: string }> = {
  // Consonants (24)
  P: { label: 'âm "p"', tip: 'mím hai môi rồi bật nhẹ hơi ra (không rung cổ họng)' },
  B: { label: 'âm "b"', tip: 'mím hai môi rõ rồi bật ra có tiếng vang' },
  T: { label: 'âm "t"', tip: 'bật nhẹ đầu lưỡi ra sau răng trên, nhất là ở cuối từ' },
  D: { label: 'âm "d"', tip: 'đọc rõ âm "đ/d" ở đầu và cuối từ' },
  K: { label: 'âm "k"', tip: 'bật nhẹ hơi từ cuống họng cho dứt khoát, nhất là âm cuối' },
  G: { label: 'âm "g"', tip: 'đọc rõ âm "g" có rung nhẹ cổ họng' },
  CH: { label: 'âm "ch"', tip: 'chu môi nhẹ rồi bật gọn âm "ch" (như trong "chair")' },
  JH: { label: 'âm "j/dg"', tip: 'chu môi nhẹ và đọc rõ âm "dờ-chờ" có rung giọng (như trong "jump")' },
  F: { label: 'âm "f"', tip: 'chạm nhẹ răng trên vào môi dưới rồi thổi hơi nhẹ' },
  V: { label: 'âm "v"', tip: 'chạm nhẹ răng trên vào môi dưới và rung giọng' },
  TH: { label: 'âm "th" (vô thanh)', tip: 'đặt nhẹ đầu lưỡi giữa hai hàm răng rồi thổi hơi nhẹ (như "think")' },
  DH: { label: 'âm "th" (hữu thanh)', tip: 'đặt nhẹ đầu lưỡi giữa hai hàm răng và rung nhẹ giọng (như "this")' },
  S: { label: 'âm "s"', tip: 'kéo nhẹ hơi xì qua kẽ răng cho rõ, đặc biệt ở cuối từ' },
  Z: { label: 'âm "z"', tip: 'đọc âm "z" có rung nhẹ cổ họng (như tiếng ong kêu)' },
  SH: { label: 'âm "sh"', tip: 'chu môi nhẹ rồi thổi hơi "sờ" nặng (như "she", "shoe")' },
  ZH: { label: 'âm "zh"', tip: 'chu môi nhẹ và rung giọng (như âm giữa trong "treasure")' },
  HH: { label: 'âm "h"', tip: 'thở nhẹ một luồng hơi rõ ở đầu từ (như "hat", "hello")' },
  M: { label: 'âm "m"', tip: 'khép kín hai môi khi kết thúc âm "m"' },
  N: { label: 'âm "n"', tip: 'đưa đầu lưỡi chạm nhẹ vòm miệng sau răng trên cho rõ âm "n"' },
  NG: { label: 'âm "ng"', tip: 'đọc rõ âm mũi "ng" ở cuối từ (như "sing", "going")' },
  L: { label: 'âm "l"', tip: 'đưa đầu lưỡi chạm nhẹ chân răng trên khi đọc âm "l"' },
  R: { label: 'âm "r"', tip: 'cong nhẹ đầu lưỡi lên (không chạm vòm miệng) và hơi tròn môi' },
  W: { label: 'âm "w"', tip: 'tròn môi nhỏ như huýt sáo rồi mở miệng đọc âm "w"' },
  Y: { label: 'âm "y"', tip: 'đọc rõ âm "dờ/y" nhẹ ở đầu từ (như "yes", "you")' },

  // Vowels (15)
  IY: { label: 'âm "i dài"', tip: 'hơi cười nhẹ và kéo dài âm "i" thêm một chút (như "see", "tree")' },
  IH: { label: 'âm "i ngắn"', tip: 'đọc gọn, thả lỏng môi (như "sit", "big", không kéo dài quá)' },
  EY: { label: 'âm "ây"', tip: 'đọc rõ âm "ây" liền mạch (như "day", "train", không rút thành "e")' },
  EH: { label: 'âm "e"', tip: 'mở miệng vừa phải, đọc rõ âm "e" (như "bed", "red", "everyone")' },
  AE: { label: 'âm "a bẹt"', tip: 'mở miệng rộng hơn một chút giữa "a" và "e" (như "cat", "hat")' },
  AA: { label: 'âm "a mở"', tip: 'mở miệng rộng và hạ hàm xuống một chút (như "hot", "father")' },
  AO: { label: 'âm "o mở"', tip: 'tròn môi vừa phải, đọc rõ âm "o" sâu hơn một chút (như "door", "ball")' },
  OW: { label: 'âm "âu"', tip: 'tròn môi dần về cuối âm "âu" (như "go", "home")' },
  UH: { label: 'âm "u ngắn"', tip: 'đọc gọn âm "u/ư" nhẹ, không chu môi quá chặt (như "book", "good")' },
  UW: { label: 'âm "u dài"', tip: 'chu môi tròn rõ và kéo dài âm "u" một chút (như "room", "blue")' },
  AH: { label: 'âm "ơ/ă" ngắn', tip: 'thả lỏng miệng, đọc ngắn và nhẹ (như "cup", "bus")' },
  ER: { label: 'âm "ơ" cong lưỡi', tip: 'hơi cong nhẹ đầu lưỡi khi đọc âm "ơ" (như "bird", "nurse", "her")' },
  AY: { label: 'âm "ai"', tip: 'mở miệng rõ từ "a" chuyển sang "i" (như "my", "night", "like")' },
  AW: { label: 'âm "ao"', tip: 'mở miệng từ "a" rồi tròn môi sang "u" (như "house", "down")' },
  OY: { label: 'âm "oi"', tip: 'tròn môi "o" rồi chuyển rõ sang "i" (như "boy", "toy")' },
};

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

/**
 * Kid-friendly 1–5 star scores adapted for children reading stories or practicing English
 * (instead of harsh adult IELTS band calibration).
 */
function computeKidRatings(sael: SaelGradeResponse, wordCount: number) {
  const prComp = sael.components?.pronunciation;
  const flComp = sael.components?.fluency;
  const proComp = sael.components?.prosody;

  const per = prComp?.phone_error_rate;
  const gopMed = prComp?.gop_median;
  const adultPr = sael.bands?.pronunciation;
  let clarityStars = 3;
  if (typeof per === 'number') {
    if (per <= 0.25) clarityStars = 5;
    else if (per <= 0.45) clarityStars = 4;
    else if (per <= 0.7) clarityStars = 3;
    else clarityStars = 2;
  } else if (typeof adultPr === 'number') {
    if (adultPr >= 5.0) clarityStars = 5;
    else if (adultPr >= 3.5) clarityStars = 4;
    else clarityStars = 3;
  }
  if (typeof gopMed === 'number' && gopMed >= -1.5 && clarityStars < 5) {
    clarityStars += 1;
  }
  if (wordCount >= 20 && clarityStars < 3) {
    clarityStars = 3;
  }

  const wpm = flComp?.words_per_minute_text;
  const rhythm = proComp?.rhythm_score;
  let fluencyStars = 3;
  if (typeof wpm === 'number' && wpm > 0) {
    const effectiveWpm = wpm > 170 ? 90 : wpm;
    if (effectiveWpm >= 85) fluencyStars = 5;
    else if (effectiveWpm >= 55) fluencyStars = 4;
    else if (effectiveWpm >= 35) fluencyStars = 3;
    else fluencyStars = 2;
  }
  if (typeof rhythm === 'number' && rhythm >= 85 && fluencyStars < 4) {
    fluencyStars = 4;
  }

  const f0Std = proComp?.f0_std_semitones;
  let intonationStars = 4;
  if (typeof f0Std === 'number') {
    if (f0Std >= 4.5) intonationStars = 5;
    else if (f0Std >= 2.8) intonationStars = 4;
    else if (f0Std >= 1.5) intonationStars = 3;
    else intonationStars = 2;
  }

  return { clarityStars, fluencyStars, intonationStars };
}

function summarizeIssuesForParents(issues: string[] | undefined): string[] {
  if (!issues || issues.length === 0) return [];
  return issues.map((code) => ISSUE_LABELS_FOR_PARENTS[code] || code);
}

// Common weak-form function words that even native speakers reduce in natural speech
const FUNCTION_WORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'up', 'out',
  'and', 'or', 'but', 'so', 'not', 'as', 'if', 'is', 'am', 'are', 'was', 'were', 'be', 'been',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'can', 'could', 'should',
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
  'my', 'your', 'his', 'its', 'our', 'their', 'this', 'that', 'these', 'those', 'how', 'who',
  "i'm", "it's", "that's", "don't", "can't", "won't", "we're", "you're", "they're",
]);

/**
 * Groups mispronounced phonemes from `sael.incorrectness` on meaningful content words,
 * filtering out single-occurrence noise so native/very clear speakers are not over-flagged.
 */
function buildFocusedPhonemeTips(
  items: SaelIncorrectItem[] | undefined,
  clarityStars: number
): string[] {
  if (!items || items.length === 0) return [];

  const grouped = new Map<string, { count: number; words: string[]; wordSet: Set<string> }>();

  for (const item of items) {
    const phoneme = (item.phoneme || '').replace(/[0-9]/g, '').toUpperCase().trim();
    if (!phoneme) continue;

    const rawWord = (item.word || '').trim();
    const normWord = rawWord.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
    if (!normWord || normWord.length <= 2 || FUNCTION_WORDS.has(normWord)) continue;

    let bucket = grouped.get(phoneme);
    if (!bucket) {
      bucket = { count: 0, words: [], wordSet: new Set<string>() };
      grouped.set(phoneme, bucket);
    }
    bucket.count += 1;

    if (!bucket.wordSet.has(normWord)) {
      bucket.wordSet.add(normWord);
      bucket.words.push(rawWord);
    }
  }

  const allSorted = Array.from(grouped.entries()).sort((a, b) => b[1].count - a[1].count);

  // For 5-star (very clear/native) speech: only mention sounds that clearly recur (>= 3 times), max 2 items
  // For other levels: focus on recurring sounds (>= 2 times), up to 6 key sounds (fallback to top 3 if all are 1x)
  let selected: Array<[string, { count: number; words: string[]; wordSet: Set<string> }]>;
  if (clarityStars >= 5) {
    selected = allSorted.filter(([, info]) => info.count >= 3).slice(0, 2);
  } else {
    const recurring = allSorted.filter(([, info]) => info.count >= 2);
    selected = (recurring.length > 0 ? recurring : allSorted.slice(0, 3)).slice(0, 6);
  }

  const lines: string[] = [];
  for (const [phoneme, info] of selected) {
    const guide = PHONEME_PARENT_TIPS[phoneme];
    const label = guide ? guide.label : `âm "${phoneme.toLowerCase()}"`;
    const tip = guide ? guide.tip : `đọc chậm và rõ hơn một chút`;

    const maxWords = 5;
    const shownWords = info.words.slice(0, maxWords).map((w) => `"${w}"`).join(', ');
    const more = info.words.length > maxWords ? ` (+${info.words.length - maxWords} từ khác)` : '';
    const wordsPart = shownWords ? ` (trong các từ: ${shownWords}${more})` : '';

    lines.push(`• ${label}${wordsPart} — mẹ nhắc bé ${tip}.`);
  }

  return lines;
}

export function formatFeedbackMessage(params: {
  studentName: string;
  filename: string;
  transcript: string;
  sael: SaelGradeResponse;
  totalElapsedMs: number;
}): string {
  const { studentName, filename, transcript, sael, totalElapsedMs } = params;
  const status = sael.inference_status || sael.status || 'ok';
  const aq = sael.audio_quality;

  const lines: string[] = [];
  lines.push(`🌟 Nhận xét bài tập nói tiếng Anh của bé`);
  lines.push(`👶 Bé / Tài khoản: ${studentName} | 🎬 Video: ${filename}`);

  // Case 1: Rejected by validation gates
  if (status === 'non_english') {
    lines.push('');
    lines.push(`💬 Hệ thống chưa nhận diện được tiếng Anh trong video này`);
    lines.push(`• Có thể bé nói hơi nhỏ hoặc trong video chủ yếu là tiếng Việt.`);
    lines.push(`• Mẹ hãy giúp bé quay lại một đoạn ngắn nói tiếng Anh rõ hơn để hệ thống gửi nhận xét nhé! 💖`);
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
    lines.push(`• Mẹ chọn góc yên tĩnh và đặt điện thoại gần bé hơn một chút rồi gửi lại nhé! 💖`);
    return lines.join('\n');
  }

  // Case 2: Scored normally
  const speechDur = aq?.metrics?.speech_duration_s;
  const wpm = sael.components?.fluency?.words_per_minute_text;
  const f0Std = sael.components?.prosody?.f0_std_semitones;
  const rhythm = sael.components?.prosody?.rhythm_score;
  const wordCount = countWords(transcript);

  const { clarityStars, fluencyStars, intonationStars } = computeKidRatings(sael, wordCount);

  const praises: string[] = [];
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
    praises.push(`• Bé rất tự tin khi quay video thực hành nói tiếng Anh — mẹ nhớ khen động viên bé nhé!`);
  }

  lines.push('');
  lines.push(`💖 Điểm khen ngợi:`);
  lines.push(...praises);

  lines.push('');
  lines.push(`🎯 Đánh giá tổng quan (tham khảo cho bé):`);
  lines.push(`• Độ rõ phát âm: ${stars(clarityStars)} (${starLabel(clarityStars)})`);
  lines.push(`• Độ trôi chảy & nhịp đọc: ${stars(fluencyStars)} (${starLabel(fluencyStars)})`);
  lines.push(`• Ngữ điệu & biểu cảm: ${stars(intonationStars)} (${starLabel(intonationStars)})`);

  const phonemeTips = buildFocusedPhonemeTips(sael.incorrectness, clarityStars);
  if (phonemeTips.length > 0) {
    lines.push('');
    lines.push(
      clarityStars >= 5
        ? `💡 Phát âm đã rất rõ và tự nhiên! Chỉ lưu ý nhẹ thêm:`
        : `💡 Các âm trọng tâm mẹ có thể cùng bé luyện thêm:`
    );
    lines.push(...phonemeTips);
  } else if (clarityStars >= 5) {
    lines.push('');
    lines.push(`💡 Phát âm của bé đã rất rõ ràng và tự nhiên, hầu như không có lỗi đáng kể!`);
  }

  if (transcript) {
    lines.push('');
    lines.push(`📝 Nội dung hệ thống nghe được từ bé:`);
    lines.push(transcript);
  }

  if (aq?.status === 'warning' && aq.issues?.length) {
    lines.push('');
    lines.push(`🔊 Góp ý nhỏ cho mẹ khi quay video lần sau:`);
    for (const r of summarizeIssuesForParents(aq.issues)) {
      lines.push(`• ${r}`);
    }
  }

  lines.push('');
  lines.push(`⏱️ Xử lý trong ${(totalElapsedMs / 1000).toFixed(1)}s`);
  return lines.join('\n');
}
