import { config } from './config';

export type SaelAudioQuality = {
  status: 'ok' | 'warning' | 'rejected';
  issues: string[];
  severities?: Record<string, string>;
  metrics?: {
    duration_s?: number;
    speech_duration_s?: number;
    speech_rms_db?: number | null;
    snr_db?: number | null;
    clipping_ratio?: number | null;
    reverb_tail_db?: number | null;
  };
};

export type SaelIncorrectItem = {
  word?: string;
  phoneme?: string;
  type?: string;
  score?: number;
  color?: string;
  decision?: string;
  diagnosis?: {
    feedback_message?: string;
    biomechanical_guidance?: string;
    recommended_drill?: string;
  };
};

export type SaelGradeResponse = {
  inference_status?: string;
  status?: string;
  bands?: {
    pronunciation?: number | null;
    fluency?: number | null;
  };
  grade?: {
    ielts_speaking_band?: number;
    overall_score?: number;
    cefr_level?: string;
  };
  audio_quality?: SaelAudioQuality;
  language_detection?: {
    detected_language?: string | null;
    detected_prob?: number | null;
    english_prob?: number | null;
    is_non_english?: boolean;
  };
  incorrectness?: SaelIncorrectItem[];
  components?: {
    pronunciation?: {
      gop_mean?: number | null;
      gop_median?: number | null;
      phone_error_rate?: number | null;
      word_error_rate?: number | null;
    };
    fluency?: {
      words_per_minute_text?: number | null;
      pause_ratio?: number | null;
      mean_length_of_run?: number | null;
    };
    prosody?: {
      f0_std_semitones?: number | null;
      rhythm_score?: number | null;
      lexical_stress_score?: number | null;
    };
    formula_scores?: {
      pronunciation?: number | null;
      fluency?: number | null;
      stress?: number | null;
      intonation?: number | null;
    };
  };
};

export async function gradeWithSael(
  wavBytes: Buffer,
  referenceText: string,
  filename = 'audio.wav'
): Promise<SaelGradeResponse> {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(wavBytes)], { type: 'audio/wav' });
  form.append('audio', blob, filename);
  if (referenceText.trim()) {
    form.append('reference_text', referenceText.trim());
  }

  const res = await fetch(`${config.saelApiUrl}/api/v1/grade`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(config.saelTimeoutMs),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`SAEL API returned HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  return (await res.json()) as SaelGradeResponse;
}
