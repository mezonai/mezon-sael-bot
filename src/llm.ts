import { config } from './config';

export type LlmPhonemeSummary = {
  phoneme: string;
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
1. "pronunciation_clarity" (Độ rõ phát âm):
   - Lưu ý QUAN TRỌNG: ielts_bands.pronunciation được hiệu chuẩn trên giọng người lớn thi IELTS, nên giọng trẻ em cao hơn thường chỉ đạt 1.5–4.0 dù bé đọc khá rõ! KHÔNG chấm khắt khe theo thang IELTS người lớn.
   - Hãy kết hợp chủ yếu phone_error_rate (PER), gop_median, và độ rõ của transcript (kết hợp tham khảo nhẹ ielts_bands.pronunciation):
     * 5 sao: PER <= 0.25 (hoặc PER <= 0.42 kèm gop_median >= -0.5, người bản xứ / bé đọc cực kỳ rõ).
     * 4 sao: PER trong khoảng 0.26–0.48 hoặc gop_median >= -2.0.
     * 3 sao: PER trong khoảng 0.49–0.75 (khá tốt, đang tiến bộ — giữ tối thiểu 3 sao nếu bé đọc được >= 20 từ rõ nghĩa để động viên).
     * 2 sao: PER > 0.75 và ít từ rõ nghĩa.
2. "fluency_and_rhythm" (Độ trôi chảy & nhịp đọc):
   - Trẻ em đọc sách tranh thường đọc ở tốc độ 45–95 từ/phút (WPM), chậm hơn người lớn (114 WPM).
   - Kết hợp words_per_minute_text (WPM) và rhythm_score:
     * 5 sao: WPM >= 85 (nhịp đều, tự nhiên).
     * 4 sao: WPM 55–84 (hoặc 45–54 kèm rhythm_score >= 85).
     * 3 sao: WPM 30–54.
     * 2 sao: WPM < 30.
3. "intonation_and_expression" (Ngữ điệu & biểu cảm):
   - Dựa vào f0_std_semitones và rhythm_score:
     * 5 sao: f0_std_semitones >= 4.5 (lên xuống giọng sinh động).
     * 4 sao: f0_std_semitones 2.8–4.4.
     * 3 sao: f0_std_semitones 1.5–2.7.
     * 2 sao: f0_std_semitones < 1.5 (hơi đều giọng).

QUY TẮC VIẾT NHẬN XÉT:
- Viết 100% tiếng Việt tự nhiên, ngắn gọn, súc tích, đi thẳng vào trọng tâm (chỉ dùng tiếng Anh khi trích dẫn từ/câu cần luyện phát âm; KHÔNG chêm từ tiếng Anh rời rạc vào giữa câu tiếng Việt).
- KHÔNG dùng cụm "mẹ nhắc bé" hay "bố mẹ nhắc bé".
- KHÔNG gọi tên riêng (không dùng tên tài khoản hay tên tự đoán từ bài đọc); luôn xưng hô chung là "bé".
- TUYỆT ĐỐI KHÔNG dùng mã âm vị kỹ thuật ARPAbet viết hoa hay ký hiệu IPA (cấm dùng: EH, AE, AH, IH, IY, UW, UH, OW, AW, OY, ER, DH, JH, ZH, /æ/, /ə/...). Hãy viết bằng cách đọc tiếng Việt đời thường (ví dụ: âm "e", âm "a bẹt", âm "u dài", âm "t", âm "r", âm "l").
- TUYỆT ĐỐI KHÔNG nhắc tên biến kỹ thuật (f0_std, semitones, PER, gop_median, rhythm_score, WPM) trong câu nhận xét.
- KHÔNG nhận xét về nội dung, cốt truyện, nhân vật hay cấu trúc mở-thân-kết; KHÔNG viết văn bay bổng lan man (tránh các câu kiểu "như đang kể chuyện thật sự ngoài đời", "sự cố gắng luyện tập rất rõ ràng").
- KHÔNG nhắc con số speech_duration_s (thời lượng thực nói sau khi trừ khoảng lặng) vì dễ khiến phụ huynh hiểu nhầm với tổng độ dài video (video_duration_s). Nếu cần nhắc độ dài video thì chỉ dùng video_duration_s.
- Không bịa thêm lỗi phát âm ngoài danh sách top_phoneme_issues.
- Nếu transcript có từ vô nghĩa do Whisper nghe nhầm (ví dụ "Summer Earl", "toilet train", "slick snow nights"...), HÃY BỎ QUA những từ đó, không đưa vào practice_sentences hay pronunciation_tips.
- "public_praise": ĐÚNG 1–2 câu ngắn gọn (tối đa 45 từ), đi thẳng vào nhận xét chung về **phát âm** (độ rõ chữ) và **độ trôi chảy/nhịp đọc** (có thể thêm 1 ý ngắn về ngữ điệu nếu tốt). Ví dụ phong cách mong muốn: "Bé phát âm khá rõ, nhịp đọc tương đối đều và có ngữ điệu tự nhiên. Luyện thêm một vài âm cuối nữa là bài đọc sẽ trôi chảy và tròn chữ hơn."
- "dm_praise": 2–3 ý ngắn gọn (mỗi ý 1 câu, không lan man), đi thẳng vào điểm tốt về phát âm, độ trôi chảy/nhịp đọc và ngữ điệu biểu cảm.
- "practice_sentences": trích tối đa 6 câu có nghĩa từ transcript có chứa các từ cần chỉnh trong top_phoneme_issues. BẮT BUỘC bọc đúng các từ cần chỉnh bằng **từ** (ví dụ: "I **play** with my toy **car**."). Nếu pronunciation_clarity == 5 và hầu như không có lỗi đáng kể thì trả mảng rỗng [].
- "pronunciation_tips": tối đa 5 gợi ý chỉnh phát âm ngắn gọn, tự nhiên bằng tiếng Việt, bám đúng các từ đã bôi đậm (phân biệt rõ âm đầu hay âm cuối của từng từ, ví dụ: 'Âm "t" cuối từ (trong "left", "what"): bật nhẹ đầu lưỡi ra khỏi lợi trên ở cuối từ.'). Nếu pronunciation_clarity == 5 và không có lỗi đáng kể thì trả mảng rỗng [].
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

function cleanStringList(val: unknown, maxItems: number): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((x) => (typeof x === 'string' ? x.trim().replace(/^[•\-]\s+/, '') : ''))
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
      typeof parsed.public_praise === 'string' ? parsed.public_praise.trim() : '';
    const dmPraise = cleanStringList(parsed.dm_praise, 4);

    if (!publicPraise && dmPraise.length === 0) {
      console.warn('[LLM] Empty praise in parsed output, falling back to template');
      return null;
    }

    const output: LlmFeedbackOutput = {
      stars: {
        pronunciation_clarity: clampStar(starsRaw.pronunciation_clarity, 3),
        fluency_and_rhythm: clampStar(starsRaw.fluency_and_rhythm, 4),
        intonation_and_expression: clampStar(starsRaw.intonation_and_expression, 4),
      },
      public_praise: publicPraise,
      dm_praise: dmPraise,
      practice_sentences: cleanStringList(parsed.practice_sentences, 6),
      pronunciation_tips: cleanStringList(parsed.pronunciation_tips, 5),
      closing_note:
        typeof parsed.closing_note === 'string' && parsed.closing_note.trim()
          ? parsed.closing_note.trim()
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
