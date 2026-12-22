"""
Local Whisper STT worker for mezon-sael bot.

Uses `transformers` + `soundfile` directly (no system ffmpeg required inside Python,
because the Node bot already extracts a 16 kHz mono WAV before calling this script).

Modes:
  1. Persistent stdio JSON-lines worker (default, no CLI args):
     Reads one JSON object per line from stdin:  {"wav_path": "..."}
     Writes one JSON object per line to stdout:  {"text": "...", "elapsed_ms": 1234}
  2. One-shot CLI test:
     python transcribe.py path/to/audio.wav
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import warnings

warnings.filterwarnings("ignore")

import numpy as np
import soundfile as sf
import torch
from transformers import pipeline as hf_pipeline


MODEL_ID = os.environ.get("WHISPER_MODEL", "openai/whisper-base.en")


def load_asr():
    t0 = time.perf_counter()
    device = 0 if torch.cuda.is_available() else -1
    dtype = torch.float16 if torch.cuda.is_available() else torch.float32
    asr = hf_pipeline(
        "automatic-speech-recognition",
        model=MODEL_ID,
        device=device,
        dtype=dtype,
    )
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    print(f"[whisper-worker] Loaded {MODEL_ID} in {elapsed_ms} ms (device={'cuda' if device == 0 else 'cpu'})", file=sys.stderr, flush=True)
    return asr


def _compact_speech_for_whisper(audio: np.ndarray, sr: int) -> np.ndarray:
    """
    Strip long silences (e.g., kids pausing to turn book pages) and gently normalize
    each active speech stretch so Whisper hears quiet utterances without dropping chunks
    or hallucinating loops on long silent gaps.
    (Note: SAEL still grades the original untouched WAV.)
    """
    if len(audio) < sr * 2:
        return audio

    hop = int(0.02 * sr)
    win = int(0.04 * sr)
    n = max(1, (len(audio) - win) // hop + 1)
    if n < 10:
        return audio

    stride = audio.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        audio, shape=(n, win), strides=(hop * stride, stride)
    )
    rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)
    db = 20.0 * np.log10(rms + 1e-9)

    noise_floor = float(np.percentile(db, 20))
    thresh = min(-25.0, max(-48.0, noise_floor + 8.0))
    active = db >= thresh

    # Pad each active region by 0.35s on both sides so word starts/ends are never clipped
    pad = int(0.35 / 0.02)
    dilated = np.convolve(active.astype(np.int32), np.ones(2 * pad + 1, dtype=np.int32), mode="same") > 0

    chunks = []
    silence_pad = np.zeros(int(0.25 * sr), dtype=np.float32)
    i = 0
    while i < len(dilated):
        if dilated[i]:
            j = i
            while j < len(dilated) and dilated[j]:
                j += 1
            s0 = max(0, i * hop)
            s1 = min(len(audio), j * hop + win)
            seg = audio[s0:s1]
            seg_peak = float(np.max(np.abs(seg)) + 1e-9)
            if seg_peak > 0.01:
                seg = seg * min(6.0, 0.7 / seg_peak)
            chunks.append(seg)
            chunks.append(silence_pad)
            i = j
        else:
            i += 1

    if not chunks:
        return audio
    return np.concatenate(chunks).astype(np.float32)


def _dedupe_whisper_loops(text: str) -> str:
    """Collapse obvious Whisper hallucination loops (e.g. same sentence repeated 3+ times)."""
    parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+", text) if p.strip()]
    cleaned = []
    for p in parts:
        norm = re.sub(r"\W+", "", p.lower())
        if len(cleaned) >= 2:
            prev1 = re.sub(r"\W+", "", cleaned[-1].lower())
            prev2 = re.sub(r"\W+", "", cleaned[-2].lower())
            if norm and norm == prev1 and norm == prev2:
                continue
        cleaned.append(p)
    return " ".join(cleaned)


def transcribe_wav(asr, wav_path: str) -> dict:
    t0 = time.perf_counter()
    audio, sr = sf.read(wav_path, dtype="float32")
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)

    compact_audio = _compact_speech_for_whisper(audio, int(sr))

    kwargs: dict = {
        # Use Whisper's native long-form timestamped decoding instead of experimental chunk_length_s
        "return_timestamps": True,
    }
    if not MODEL_ID.endswith(".en"):
        kwargs["generate_kwargs"] = {"language": "english", "task": "transcribe"}

    result = asr({"array": compact_audio, "sampling_rate": int(sr)}, **kwargs)
    raw_text = (result.get("text") or "").strip() if isinstance(result, dict) else ""
    text = _dedupe_whisper_loops(raw_text)
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {"text": text, "elapsed_ms": elapsed_ms, "model": MODEL_ID}


def main() -> None:
    if len(sys.argv) > 1:
        asr = load_asr()
        out = transcribe_wav(asr, sys.argv[1])
        print(json.dumps(out, ensure_ascii=False), flush=True)
        return

    asr = load_asr()
    print(json.dumps({"ready": True, "model": MODEL_ID}), flush=True)

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            wav_path = req["wav_path"]
            out = transcribe_wav(asr, wav_path)
            print(json.dumps(out, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(json.dumps({"error": str(exc)}), flush=True)


if __name__ == "__main__":
    main()
