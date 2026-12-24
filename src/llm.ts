import { config } from './config';

export type LlmPhonemeSummary = {
  phoneme: string;
  guide_label?: string;
  guide_tip?: string;
  count: number;
  words: string[];
};

export type LlmFeedbackInput = {
  video_duration_s: number | null;
  speech_duration_s: number | null;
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
  top_phoneme_issues: LlmPhonemeSummary[];
};

export type LlmFeedbackOutput = {
  stars: {
    pronunciation_clarity: number;
    fluency_and_rhythm: number;
    intonation_and_expression: number;
  };
  public_praise: string;
  dm_praise: string[];
  practice_sentences: string[];
  pronunciation_tips: string[];
  closing_note?: string;
};

const SYSTEM_PROMPT = `Bạn là giáo viên tiếng Anh tiểu học tận tâm, ấm áp, đang nhận xét video tập nói/đọc truyện tiếng Anh của trẻ em Việt Nam để gửi cho phụ huynh.

QUY TẮC CHẤM SAO (1 đến 5 sao, số nguyên) DỰA TRÊN CHỈ SỐ ÂM HỌC CỦA MEZON-SAEL:
- Nguyên tắc chung: Chấm công bằng theo đúng ngưỡng bên dưới — bài đọc chuẩn như người bản xứ xứng đáng 5 sao, còn nếu phát âm chưa tốt (<= 3 sao) thì TUYỆT ĐỐI KHÔNG chấm 5 sao cho bất kỳ tiêu chí nào khác (tối đa 4 sao).
1. "pronunciation_clarity" (Độ rõ phát âm):
   - Lưu ý: ielts_bands.pronunciation được hiệu chuẩn trên giọng người lớn thi IELTS, nên hãy dựa chủ yếu vào phone_error_rate (PER) và gop_median (chỉ tham khảo nhẹ ielts_bands.pronunciation):
     * 5 sao: PER <= 0.12 VÀ gop_median >= -0.3 (cực kỳ rõ, đạt chuẩn gần như người bản xứ — chấm thẳng 5 sao, không do dự).
     * 4 sao: PER trong khoảng 0.13–0.30.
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
- Viết 100% tiếng Việt tự nhiên, ngắn gọn, súc tích, đi thẳng vào trọng tâm (chỉ dùng tiếng Anh khi trích dẫn từ/câu cần luyện phát âm; KHÔNG chêm từ tiếng Anh rời rạc vào giữa câu tiếng Việt).
- KHÔNG dùng cụm "mẹ nhắc bé" hay "bố mẹ nhắc bé".
- KHÔNG gọi tên riêng (không dùng tên tài khoản hay tên tự đoán từ bài đọc); luôn xưng hô chung là "bé".
- TUYỆT ĐỐI KHÔNG dùng mã âm vị kỹ thuật ARPAbet viết hoa hay ký hiệu IPA (cấm dùng: EH, AE, AH, IH, IY, UW, UH, OW, AW, OY, ER, DH, JH, ZH, /æ/, /ə/...). Hãy viết bằng cách đọc tiếng Việt đời thường (ví dụ: âm "e", âm "a bẹt", âm "u dài", âm "t", âm "r", âm "l").
- TUYỆT ĐỐI KHÔNG nhắc tên biến hay thuật ngữ kỹ thuật bằng tiếng Anh (cấm hoàn toàn: gop, gop_median, rhythm score, rhythm_score, f0, f0_std, semitones, PER, phone_error_rate, WPM, IELTS, band) trong bất kỳ câu nhận xét nào gửi cho phụ huynh.
  * SAI (CẤM): "Độ rõ phát âm tốt, gop_median gần 0 cho thấy..." / "Nhịp đọc ổn với rhythm score cao..."
  * ĐÚNG: "Độ rõ phát âm tốt, phần lớn các âm được phát ra chính xác." / "Nhịp đọc ổn định khoảng 63 từ/phút, bé đọc khá đều và ít bị ngắt quãng."
- KHÔNG nhận xét về nội dung, cốt truyện, nhân vật hay cấu trúc mở-thân-kết; KHÔNG viết văn bay bổng lan man (tránh các câu kiểu "như đang kể chuyện thật sự ngoài đời", "sự cố gắng luyện tập rất rõ ràng").
- KHÔNG nhắc con số speech_duration_s (thời lượng thực nói sau khi trừ khoảng lặng) vì dễ khiến phụ huynh hiểu nhầm với tổng độ dài video (video_duration_s). Nếu cần nhắc độ dài video thì chỉ dùng video_duration_s.
- Không bịa thêm lỗi phát âm ngoài danh sách top_phoneme_issues.
- Nếu transcript có từ vô nghĩa do Whisper nghe nhầm (ví dụ "Summer Earl", "toilet train", "slick snow nights"...), HÃY BỎ QUA những từ đó, không đưa vào practice_sentences hay pronunciation_tips.
- "public_praise": ĐÚNG 1–2 câu ngắn gọn (tối đa 45 từ), đi thẳng vào nhận xét chung về **phát âm** (độ rõ chữ) và **độ trôi chảy/nhịp đọc** (có thể thêm 1 ý ngắn về ngữ điệu nếu tốt). Ví dụ phong cách mong muốn: "Bé phát âm khá rõ, nhịp đọc tương đối đều và có ngữ điệu tự nhiên. Luyện thêm một vài âm cuối nữa là bài đọc sẽ trôi chảy và tròn chữ hơn."
- "dm_praise": 2–3 ý ngắn gọn (mỗi ý 1 câu, không lan man), đi thẳng vào điểm tốt về phát âm, độ trôi chảy/nhịp đọc và ngữ điệu biểu cảm.
- "practice_sentences": trích tối đa 6 câu có nghĩa từ transcript có chứa các từ cần chỉnh trong top_phoneme_issues. BẮT BUỘC bọc **NGUYÊN TỪ** bằng **từ** (ví dụ: "I **play** with my toy **car**.", CẤM bôi đậm nửa từ kiểu "wago**n**" hay "fla**g**"). QUAN TRỌNG: CHỈ bôi đậm đúng các từ sẽ được giải thích trong "pronunciation_tips" để 2 phần khớp nhau 100%. Nếu pronunciation_clarity == 5 hoặc PER <= 0.10 thì bài đọc đã chuẩn, HÃY TRẢ MẢNG RỖNG [] (không bới lỗi vặt).
- "pronunciation_tips": tối đa 5 gợi ý chỉnh phát âm ngắn gọn, tự nhiên bằng tiếng Việt, bám sát theo trường guide_label và guide_tip đã cung cấp trong top_phoneme_issues (KHÔNG tự bịa mô tả khẩu hình lạ hay phản cảm). BẮT BUỘC: mọi từ ví dụ trong ngoặc kép (ví dụ "little", "late") PHẢI là các từ có thật trong "practice_sentences" ở trên, và mọi từ đã in đậm ở "practice_sentences" đều phải được nhắc tới trong "pronunciation_tips". Nếu pronunciation_clarity == 5 hoặc PER <= 0.10 thì HÃY TRẢ MẢNG RỖNG [].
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
  "practice_sentences": ["... **word** ..."],
  "pronunciation_tips": ["..."],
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
    if (per <= 0.12 && (typeof gop !== 'number' || gop >= -0.3)) {
      clarity = 5;
    } else if (per > 0.8) {
      clarity = Math.min(clarity, 1);
    } else if (per > 0.55) {
      clarity = Math.min(clarity, 2);
    } else if (per > 0.3) {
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

  // Cross-criterion rule: never award 5 stars on fluency/intonation if pronunciation is <= 3 stars
  if (clarity <= 3) {
    fluency = Math.min(fluency, 4);
    intonation = Math.min(intonation, 4);
  }

  return {
    pronunciation_clarity: clarity,
    fluency_and_rhythm: fluency,
    intonation_and_expression: intonation,
  };
}

function sanitizeParentText(text: string): string {
  return text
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
  input: LlmFeedbackInput
): Promise<LlmFeedbackOutput | null> {
  if (!config.llmApiUrl) return null;

  const url = resolveChatCompletionsUrl(config.llmApiUrl);
  const t0 = Date.now();

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.llmApiKey) {
      headers['Authorization'] = `Bearer ${config.llmApiKey}`;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.llmModel,
        temperature: 0.3,
        max_tokens: 1600,
        response_format: { type: 'json_object' },
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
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
      },
      input
    );
    const isNearPerfectPron =
      calibratedStars.pronunciation_clarity === 5 &&
      typeof input.acoustic_metrics.pronunciation.phone_error_rate === 'number' &&
      input.acoustic_metrics.pronunciation.phone_error_rate <= 0.1;

    const output: LlmFeedbackOutput = {
      stars: calibratedStars,
      public_praise: publicPraise,
      dm_praise: dmPraise,
      practice_sentences: isNearPerfectPron ? [] : cleanStringList(parsed.practice_sentences, 6),
      pronunciation_tips: isNearPerfectPron ? [] : cleanStringList(parsed.pronunciation_tips, 5),
      closing_note:
        typeof parsed.closing_note === 'string' && parsed.closing_note.trim()
          ? sanitizeParentText(parsed.closing_note.trim())
          : undefined,
    };

    console.log(
      `[LLM] Generated feedback via ${config.llmModel} in ${Date.now() - t0} ms (stars=${output.stars.pronunciation_clarity}/${output.stars.fluency_and_rhythm}/${output.stars.intonation_and_expression}, sentences=${output.practice_sentences.length}, tips=${output.pronunciation_tips.length})`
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
