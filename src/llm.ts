import { config } from './config';

export type LlmFeedbackInput = {
  video_duration_s: number | null;
  word_count: number;
  acoustic_metrics: {
    ielts_bands: {
      pronunciation: number | null;
      fluency: number | null;
    };
    pronunciation: {
      phone_error_rate: number | null;
      gop_median: number | null;
    };
    fluency: {
      words_per_minute_text: number | null;
    };
    prosody: {
      rhythm_score: number | null;
      f0_std_semitones: number | null;
    };
  };
  audio_warnings: string[];
  transcript: string;
};

export type LlmFeedbackOutput = {
  stars: {
    pronunciation_clarity: number;
    fluency_and_rhythm: number;
    intonation_and_expression: number;
    vocabulary?: number;
    grammar?: number;
  };
  public_praise: string;
  dm_praise: string[];
  vocab_grammar_tips?: string[];
  closing_note?: string;
};

const SYSTEM_PROMPT = `Bạn là giáo viên tiếng Anh tiểu học tận tâm, ấm áp, đang nhận xét video tập nói/đọc truyện tiếng Anh của trẻ em Việt Nam để gửi cho phụ huynh.

QUY TẮC CHẤM SAO (1 đến 5 sao, số nguyên) DỰA TRÊN CHỈ SỐ ÂM HỌC CỦA MEZON-SAEL:
- Nguyên tắc chung: Chấm công bằng theo đúng ngưỡng bên dưới — bài đọc chuẩn như người bản xứ xứng đáng 5 sao, còn nếu phát âm chưa tốt (<= 3 sao) thì TUYỆT ĐỐI KHÔNG chấm 5 sao cho bất kỳ tiêu chí nào khác (tối đa 4 sao).
1. "pronunciation_clarity" (Độ rõ phát âm):
   - Lưu ý: ielts_bands.pronunciation được hiệu chuẩn trên giọng người lớn thi IELTS, nên hãy dựa chủ yếu vào phone_error_rate (PER) và gop_median (chỉ tham khảo nhẹ ielts_bands.pronunciation):
     * 5 sao: PER <= 0.12 VÀ gop_median >= -0.3 (cực kỳ rõ, đạt chuẩn gần như người bản xứ — chấm thẳng 5 sao, không do dự).
     * 4 sao: PER <= 0.30 (hoặc PER <= 0.38 kèm gop_median >= -0.5).
     * 3 sao: PER trong khoảng 0.31–0.55 (khá tốt, đang tiến bộ).
     * 2 sao: PER trong khoảng 0.56–0.80 (cần luyện thêm phát âm).
     * 1 sao: PER > 0.80 và rất ít từ nghe rõ.
2. "fluency_and_rhythm" (Độ trôi chảy & nhịp đọc):
   - Dựa vào words_per_minute_text (WPM) và rhythm_score:
     * 5 sao: WPM >= 105 VÀ rhythm_score >= 70 VÀ pronunciation_clarity >= 4.
     * 4 sao: WPM 75–104 (hoặc 60–74 kèm rhythm_score >= 82).
     * 3 sao: WPM 45–74.
     * 2 sao: WPM 25–44.
     * 1 sao: WPM < 25.
3. "intonation_and_expression" (Ngữ điệu & biểu cảm):
   - Lưu ý: giọng trẻ em vốn có f0_std_semitones cao tự nhiên (~4–6 semitones), nên KHÔNG dễ dãi cho 5 sao nếu phát âm chưa tốt.
   - Dựa vào f0_std_semitones và rhythm_score:
     * 5 sao: f0_std_semitones >= 6.5 VÀ rhythm_score >= 70 VÀ pronunciation_clarity >= 4.
     * 4 sao: f0_std_semitones 3.8–6.4.
     * 3 sao: f0_std_semitones 2.0–3.7.
     * 2 sao: f0_std_semitones < 2.0 (hơi đều giọng).

QUY TẮC VIẾT NHẬN XÉT:
- Viết 100% tiếng Việt tự nhiên, ngắn gọn, súc tích, đi thẳng vào trọng tâm (chỉ dùng tiếng Anh khi trích dẫn câu/từ cần góp ý; TUYỆT ĐỐI KHÔNG chêm chữ Trung Quốc hay từ tiếng Anh rời rạc vào giữa câu tiếng Việt).
- KHÔNG dùng cụm "mẹ nhắc bé" hay "bố mẹ nhắc bé".
- KHÔNG gọi tên riêng (không dùng tên tài khoản hay tên tự đoán từ bài đọc); luôn xưng hô chung là "bé".
- TUYỆT ĐỐI KHÔNG dùng mã âm vị kỹ thuật ARPAbet viết hoa hay ký hiệu IPA (cấm dùng: EH, AE, AH, IH, IY, UW, UH, OW, AW, OY, ER, DH, JH, ZH, /æ/, /ə/...). Hãy viết bằng cách đọc tiếng Việt đời thường (ví dụ: âm "e", âm "a bẹt", âm "t", âm "r", âm "l").
- TUYỆT ĐỐI KHÔNG nhắc tên biến hay thuật ngữ kỹ thuật bằng tiếng Anh (cấm hoàn toàn: gop, gop_median, rhythm score, rhythm_score, f0, f0_std, semitones, PER, phone_error_rate, WPM, IELTS, band) trong bất kỳ câu nhận xét nào gửi cho phụ huynh.
  * SAI (CẤM): "Độ rõ phát âm tốt, gop_median gần 0 cho thấy..." / "Nhịp đọc ổn với rhythm score cao..."
  * ĐÚNG: "Độ rõ phát âm tốt, phần lớn các âm được phát ra chính xác." / "Nhịp đọc ổn định khoảng 63 từ/phút, bé đọc khá đều và ít bị ngắt quãng."
- KHÔNG nhận xét về nội dung, cốt truyện, nhân vật hay cấu trúc mở-thân-kết; KHÔNG viết văn bay bổng lan man (tránh các câu kiểu "như đang kể chuyện thật sự ngoài đời", "sự cố gắng luyện tập rất rõ ràng").
- Nếu cần nhắc độ dài video thì chỉ dùng video_duration_s.
- "public_praise": ĐÚNG 1–2 câu ngắn gọn (tối đa 45 từ), đi thẳng vào nhận xét chung về **phát âm** (độ rõ chữ) và **độ trôi chảy/nhịp đọc** (có thể thêm 1 ý ngắn về ngữ điệu nếu tốt). Ví dụ phong cách mong muốn: "Bé phát âm khá rõ, nhịp đọc tương đối đều và có ngữ điệu tự nhiên. Luyện thêm một vài âm cuối nữa là bài đọc sẽ trôi chảy và tròn chữ hơn."
- "dm_praise": 2–3 ý ngắn gọn (mỗi ý 1 câu, không lan man), đi thẳng vào điểm tốt về phát âm, độ trôi chảy/nhịp đọc và ngữ điệu biểu cảm.
- "closing_note": 1 câu động viên ngắn gọn cho lần luyện tập tiếp theo. QUAN TRỌNG: CHỈ nhắc về chất lượng âm thanh (phòng vang / tạp âm / nói nhỏ) KHI VÀ CHỈ KHI mảng audio_warnings KHÔNG RỖNG. Nếu audio_warnings là [] thì TUYỆT ĐỐI KHÔNG nhắc gì về âm lượng, tiếng ồn hay cách quay video!

CHỈ TRẢ VỀ ĐÚNG 1 JSON OBJECT HỢP LỆ (không thêm giải thích, không bọc markdown):
{
  "stars": {
    "pronunciation_clarity": 4,
    "fluency_and_rhythm": 4,
    "intonation_and_expression": 5
  },
  "public_praise": "...",
  "dm_praise": ["...", "..."],
  "closing_note": "..."
}`;

const LEXICAL_GRAMMAR_PROMPT_ADDON = `

CHẾ ĐỘ CHẤM THÊM TỪ VỰNG & NGỮ PHÁP (CHO BÀI THUYẾT TRÌNH / TỰ NÓI — 5 TIÊU CHÍ):
Ngoài 3 tiêu chí âm học ở trên, hãy đánh giá thêm 2 tiêu chí dựa trên "transcript" và "word_count":
4. "vocabulary" (Từ vựng & diễn đạt, 1 đến 5 sao):
   - 5 sao: Từ vựng phong phú, dùng đúng ngữ cảnh, có từ nối/tính từ mô tả tự nhiên, ít lặp từ (chỉ cho 5 sao khi word_count >= 60).
   - 4 sao: Vốn từ khá đa dạng theo chủ đề, diễn đạt rõ ý, còn lặp nhẹ vài từ cơ bản.
   - 3 sao: Dùng được từ vựng cơ bản đúng chủ đề, còn lặp từ hoặc diễn đạt đơn giản.
   - 2 sao: Vốn từ còn hạn chế, lặp nhiều hoặc bài nói ngắn (< 30 từ).
   - 1 sao: Rất ít từ tiếng Anh có nghĩa (< 15 từ).
5. "grammar" (Ngữ pháp & cấu trúc câu, 1 đến 5 sao):
   - 5 sao: Câu hoàn chỉnh, biết kết hợp câu đơn và câu ghép (because, so, when, and...), chia thì và số ít/nhiều chuẩn xác (chỉ cho 5 sao khi word_count >= 60).
   - 4 sao: Phần lớn câu đúng ngữ pháp, chỉ sót 1–2 lỗi nhỏ không ảnh hưởng ý nghĩa.
   - 3 sao: Nói được câu đơn cơ bản hiểu ý, còn nhiều lỗi cấu trúc/chia động từ/thiếu từ nối.
   - 2 sao: Nói rời rạc từng cụm từ hoặc sai cấu trúc câu nhiều khiến khó hiểu.
   - 1 sao: Chưa ghép được câu hoàn chỉnh.

QUY TẮC CHỐNG SỬA NHẦM TRONG BÀI NÓI (QUAN TRỌNG):
- Phân biệt rõ lỗi phát âm với lỗi ngữ pháp: KHÔNG bắt lỗi thiếu "-s"/"-ed" mơ hồ nếu dễ do nuốt âm cuối.
- TUYỆT ĐỐI KHÔNG nhắc từ "Whisper", "STT", "hệ thống nghe nhầm" hay giải thích về phát âm âm vị trong "vocab_grammar_tips". Nếu nghi là nghe nhầm từ (ví dụ "boats" thay vì "bones", "chucked" thay vì "chat") thì BỎ QUA HOÀN TOÀN, không đưa vào "vocab_grammar_tips"!
- TUYỆT ĐỐI KHÔNG góp ý về dấu câu (dấu chấm, dấu phẩy, viết hoa, ngắt câu) hay lỗi chính tả đồng âm văn viết ("it's" vs "its", "there" vs "their", "your" vs "you're", "to" vs "too") vì đây là bài NÓI.
- CHỈ đưa vào "vocab_grammar_tips" khi lỗi cấu trúc ngữ pháp hoặc chọn từ RÕ RÀNG (ví dụ: "I very like..." -> "I really like...", "It don't rain" -> "It doesn't rain", "My hobby is play..." -> "My hobby is playing...", "I will record this picture" -> "I will describe this picture") hoặc gợi ý nâng cấp từ vựng khi bé lặp từ nhiều.
- "vocab_grammar_tips": mảng tối đa 4 gạch đầu dòng ngắn gọn bằng tiếng Việt (KHÔNG dùng dấu ** in đậm trong mục này) theo dạng: '"<câu gốc trích nguyên văn từ transcript>" → "<cách nói chuẩn/tự nhiên hơn>" (<giải thích ngắn 1 ý khớp chính xác với thay đổi giữa 2 vế>)'. QUAN TRỌNG: KHÔNG cố bới lỗi nếu câu đó vốn đã đúng ngữ pháp (nếu cả bài không có lỗi ngữ pháp/từ vựng rõ ràng thì trả mảng rỗng []); khi viết lại câu chuẩn, giữ sát ý gốc của bé, KHÔNG tự thêm ý mới không có trong bài và KHÔNG tự mâu thuẫn giữa câu sửa với lời giải thích.

VỚI CHẾ ĐỘ 5 TIÊU CHÍ, BẮT BUỘC TRẢ JSON CÓ ĐỦ CÁC TRƯỜNG SAU:
{
  "stars": {
    "pronunciation_clarity": 4,
    "fluency_and_rhythm": 4,
    "intonation_and_expression": 4,
    "vocabulary": 4,
    "grammar": 4
  },
  "public_praise": "...",
  "dm_praise": ["...", "..."],
  "vocab_grammar_tips": ["..."],
  "closing_note": "..."
}`;

function clampStar(val: unknown, fallback = 3): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(5, Math.round(n)));
}

/**
 * Hard-cap LLM star ratings against the objective acoustic metrics from Mezon-SAEL
 * so the LLM cannot over-inflate scores (especially awarding 5/5 when pronunciation still has errors).
 */
export function enforceStarCaps(
  stars: LlmFeedbackOutput['stars'],
  input: LlmFeedbackInput
): LlmFeedbackOutput['stars'] {
  const per = input.acoustic_metrics.pronunciation.phone_error_rate;
  const gop = input.acoustic_metrics.pronunciation.gop_median;
  const wpm = input.acoustic_metrics.fluency.words_per_minute_text;
  const rhythm = input.acoustic_metrics.prosody.rhythm_score;
  const f0Std = input.acoustic_metrics.prosody.f0_std_semitones;

  let clarity = clampStar(stars.pronunciation_clarity, 3);
  if (typeof per === 'number') {
    const strongGop = typeof gop === 'number' && gop >= -0.5;
    if (per <= 0.12 && (typeof gop !== 'number' || gop >= -0.3)) {
      clarity = 5;
    } else if (per > 0.8) {
      clarity = Math.min(clarity, 1);
    } else if (per > 0.55) {
      clarity = Math.min(clarity, 2);
    } else if (per > 0.38 || (per > 0.3 && !strongGop)) {
      clarity = Math.min(clarity, 3);
    } else if (per > 0.12) {
      clarity = Math.min(clarity, 4);
    }
  }
  if (typeof gop === 'number' && gop < -0.3) {
    clarity = Math.min(clarity, 4);
  }

  let fluency = clampStar(stars.fluency_and_rhythm, 3);
  if (typeof wpm === 'number' && wpm > 0) {
    const effectiveWpm = wpm > 170 ? 90 : wpm;
    if (effectiveWpm < 25) fluency = Math.min(fluency, 1);
    else if (effectiveWpm < 45) fluency = Math.min(fluency, 2);
    else if (effectiveWpm < 60) fluency = Math.min(fluency, 3);
    else if (effectiveWpm < 75 && (typeof rhythm !== 'number' || rhythm < 82)) {
      fluency = Math.min(fluency, 3);
    } else if (effectiveWpm < 105 || (typeof rhythm === 'number' && rhythm < 70)) {
      fluency = Math.min(fluency, 4);
    }
  }

  let intonation = clampStar(stars.intonation_and_expression, 3);
  if (typeof f0Std === 'number') {
    if (f0Std < 2.0) intonation = Math.min(intonation, 2);
    else if (f0Std < 3.8) intonation = Math.min(intonation, 3);
    else if (f0Std < 6.5 || (typeof rhythm === 'number' && rhythm < 70)) {
      intonation = Math.min(intonation, 4);
    }
  }

  // Cross-criterion caps: intonation cannot look "Very good" when pronunciation/fluency is very weak
  if (clarity <= 1 || fluency <= 1) {
    intonation = Math.min(intonation, 2);
  } else if (clarity <= 2 || fluency <= 2) {
    intonation = Math.min(intonation, 3);
  }
  if (clarity <= 3) {
    fluency = Math.min(fluency, 4);
    intonation = Math.min(intonation, 4);
  }

  const result: LlmFeedbackOutput['stars'] = {
    pronunciation_clarity: clarity,
    fluency_and_rhythm: fluency,
    intonation_and_expression: intonation,
  };

  if (typeof stars.vocabulary === 'number' || typeof stars.grammar === 'number') {
    const capLexical = (raw: number): number => {
      let val = clampStar(raw, 3);
      if (input.word_count < 15) val = Math.min(val, 2);
      else if (input.word_count < 30) val = Math.min(val, 3);
      else if (input.word_count < 60) val = Math.min(val, 4);
      // Noisy or very short+noisy speech cannot be scored high on lexical/grammar
      if (typeof per === 'number') {
        if (per > 0.75 || (input.word_count < 30 && per > 0.6)) {
          val = Math.min(val, 2);
        } else if (per > 0.65) {
          val = Math.min(val, 3);
        }
      }
      return val;
    };

    if (typeof stars.vocabulary === 'number') {
      result.vocabulary = capLexical(stars.vocabulary);
    }
    if (typeof stars.grammar === 'number') {
      result.grammar = capLexical(stars.grammar);
    }
  }

  return result;
}

function sanitizeParentText(text: string): string {
  return text
    .replace(/[\u3400-\u9fff\uf900-\ufaff]+/g, '')
    .replace(/\b(với|có|nhờ)?\s*gop[_\s-]?median\b[^,.;—–]*/gi, '')
    .replace(/\b(với|có|nhờ)?\s*rhythm[_\s-]?score\b[^,.;—–]*/gi, '')
    .replace(/\b(với|có|nhờ)?\s*f0[_\s-]?std([_\s-]?semitones)?\b[^,.;—–]*/gi, '')
    .replace(/\b(với|có|nhờ)?\s*phone[_\s-]?error[_\s-]?rate\b[^,.;—–]*/gi, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/,\s*,/g, ',')
    .trim();
}

function cleanStringList(val: unknown, maxItems: number): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((x) => (typeof x === 'string' ? sanitizeParentText(x.trim().replace(/^[•\-]\s+/, '')) : ''))
    .filter(Boolean)
    .slice(0, maxItems);
}

/**
 * Drops vocab/grammar tips that leaked STT/Whisper mishearings, pronunciation-only advice,
 * or written-only homophone spelling checks (e.g. `it's` vs `its`).
 */
function cleanVocabGrammarTips(val: unknown, maxItems: number): string[] {
  return cleanStringList(val, maxItems * 2)
    .map((tip) => tip.replace(/\*\*/g, ''))
    .filter((tip) => {
      const lower = tip.toLowerCase();
      if (
        lower.includes('whisper') ||
        lower.includes('nghe nhầm') ||
        lower.includes('phát âm') ||
        lower.includes('nuốt âm cuối') ||
        lower.includes('dấu phẩy') ||
        lower.includes('dấu chấm') ||
        lower.includes('viết hoa') ||
        (lower.includes("it's") && lower.includes('its'))
      ) {
        return false;
      }
      // Drop punctuation/capitalization-only "corrections" where both sides have identical words
      const pair = /["“]([^"”]+)["”]\s*(?:→|->)\s*["“]([^"”]+)["”]/.exec(tip);
      if (pair) {
        const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        if (norm(pair[1]) === norm(pair[2])) return false;
      }
      return true;
    })
    .slice(0, maxItems);
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  // Strip any <think>...</think> reasoning block if emitted
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Strip ```json ... ``` fences if emitted
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function resolveChatCompletionsUrl(baseUrl: string): string {
  if (baseUrl.endsWith('/chat/completions')) return baseUrl;
  if (baseUrl.endsWith('/v1')) return `${baseUrl}/chat/completions`;
  return `${baseUrl}/v1/chat/completions`;
}

export async function generateLlmFeedback(
  input: LlmFeedbackInput,
  options: { includeLexicalGrammar?: boolean } = {}
): Promise<LlmFeedbackOutput | null> {
  if (!config.llmApiUrl) return null;

  const includeLexicalGrammar = Boolean(options.includeLexicalGrammar);
  const url = resolveChatCompletionsUrl(config.llmApiUrl);
  const t0 = Date.now();

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.llmApiKey) {
      headers['Authorization'] = `Bearer ${config.llmApiKey}`;
    }

    const systemPrompt = includeLexicalGrammar
      ? `${SYSTEM_PROMPT}${LEXICAL_GRAMMAR_PROMPT_ADDON}`
      : SYSTEM_PROMPT;

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.llmModel,
        temperature: 0,
        max_tokens: includeLexicalGrammar ? 1600 : 1200,
        response_format: { type: 'json_object' },
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: `Dữ liệu chấm điểm từ Mezon-SAEL:\n${JSON.stringify(input, null, 2)}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(config.llmTimeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.warn(`[LLM] HTTP ${res.status} from ${url}: ${body.slice(0, 200)}`);
      return null;
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content || '';
    const parsed = extractJsonObject(content);
    if (!parsed) {
      console.warn('[LLM] Could not parse JSON from response:', content.slice(0, 200));
      return null;
    }

    const starsRaw = (parsed.stars || {}) as Record<string, unknown>;
    const publicPraise =
      typeof parsed.public_praise === 'string' ? sanitizeParentText(parsed.public_praise.trim()) : '';
    const dmPraise = cleanStringList(parsed.dm_praise, 4);

    if (!publicPraise && dmPraise.length === 0) {
      console.warn('[LLM] Empty praise in parsed output, falling back to template');
      return null;
    }

    const calibratedStars = enforceStarCaps(
      {
        pronunciation_clarity: clampStar(starsRaw.pronunciation_clarity, 3),
        fluency_and_rhythm: clampStar(starsRaw.fluency_and_rhythm, 3),
        intonation_and_expression: clampStar(starsRaw.intonation_and_expression, 3),
        ...(includeLexicalGrammar
          ? {
              vocabulary: clampStar(starsRaw.vocabulary, 3),
              grammar: clampStar(starsRaw.grammar, 3),
            }
          : {}),
      },
      input
    );
    const vocabGrammarTips = includeLexicalGrammar
      ? cleanVocabGrammarTips(parsed.vocab_grammar_tips, 4)
      : undefined;

    const output: LlmFeedbackOutput = {
      stars: calibratedStars,
      public_praise: publicPraise,
      dm_praise: dmPraise,
      ...(includeLexicalGrammar ? { vocab_grammar_tips: vocabGrammarTips } : {}),
      closing_note:
        typeof parsed.closing_note === 'string' && parsed.closing_note.trim()
          ? sanitizeParentText(parsed.closing_note.trim())
          : undefined,
    };

    const starSummary = includeLexicalGrammar
      ? `${output.stars.pronunciation_clarity}/${output.stars.fluency_and_rhythm}/${output.stars.intonation_and_expression}/${output.stars.vocabulary}/${output.stars.grammar}`
      : `${output.stars.pronunciation_clarity}/${output.stars.fluency_and_rhythm}/${output.stars.intonation_and_expression}`;
    console.log(
      `[LLM] Generated feedback via ${config.llmModel} in ${Date.now() - t0} ms (stars=${starSummary}${includeLexicalGrammar ? `, vgTips=${vocabGrammarTips?.length ?? 0}` : ''})`
    );
    return output;
  } catch (err) {
    console.warn(
      `[LLM] Failed (${Date.now() - t0} ms), falling back to rule-based feedback:`,
      err instanceof Error ? err.message : err
    );
    return null;
  }
}
