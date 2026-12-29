"""
Local faster-whisper (CTranslate2 int8) STT worker for mezon-sael-bot.

Fast, low-RAM local speech-to-text with built-in Silero VAD (`vad_filter=True`)
to strip long pauses (e.g. kids turning book pages) and avoid repetition loops.

Modes:
  1. Persistent stdio JSON-lines worker (default, no CLI args):
     Reads one JSON object per line from stdin:  {"wav_path": "..."}
     Writes one JSON object per line to stdout:  {"text": "...", "elapsed_ms": 1234, "model": "small.en"}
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
import wave

warnings.filterwarnings("ignore")

import numpy as np
from faster_whisper import WhisperModel


def _normalize_model_name(raw: str) -> str:
    """Map HuggingFace-style names like `openai/whisper-small.en` to faster-whisper names (`small.en`)."""
    name = raw.strip()
    if name.startswith("openai/whisper-"):
        return name.removeprefix("openai/whisper-")
    return name or "small.en"


MODEL_NAME = _normalize_model_name(os.environ.get("WHISPER_MODEL", "small.en"))
DEVICE = os.environ.get("WHISPER_DEVICE", "cpu").strip() or "cpu"
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8" if DEVICE == "cpu" else "float16").strip()
CPU_THREADS = int(os.environ.get("WHISPER_CPU_THREADS", "4"))


ACTIVE_DEVICE = DEVICE


def load_model(force_cpu: bool = False) -> WhisperModel:
    global ACTIVE_DEVICE
    t0 = time.perf_counter()
    device = "cpu" if force_cpu else DEVICE
    compute_type = "int8" if force_cpu else COMPUTE_TYPE
    try:
        model = WhisperModel(
            MODEL_NAME,
            device=device,
            compute_type=compute_type,
            cpu_threads=CPU_THREADS,
        )
    except Exception as exc:
        if device != "cpu":
            print(
                f"[whisper-worker] Failed to load '{MODEL_NAME}' on {device}/{compute_type} ({exc}); falling back to cpu/int8",
                file=sys.stderr,
                flush=True,
            )
            device = "cpu"
            compute_type = "int8"
            model = WhisperModel(
                MODEL_NAME,
                device=device,
                compute_type=compute_type,
                cpu_threads=CPU_THREADS,
            )
        else:
            raise
    ACTIVE_DEVICE = device
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    print(
        f"[whisper-worker] Loaded faster-whisper '{MODEL_NAME}' ({device}/{compute_type}, threads={CPU_THREADS}) in {elapsed_ms} ms",
        file=sys.stderr,
        flush=True,
    )
    return model


def _dedupe_loops(text: str) -> str:
    """Collapse accidental 3x consecutive identical sentences."""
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


def _read_pcm16_mono_wav(wav_path: str) -> np.ndarray:
    """
    Read a 16 kHz mono PCM16 WAV using stdlib `wave` + `numpy` so `faster-whisper`
    bypasses `av.open(..., metadata_errors=...)` (avoids PyAV version mismatch on Ubuntu).
    Gently normalizes peak amplitude so quiet child voices are not dropped by Silero VAD.
    """
    with wave.open(wav_path, "rb") as wf:
        if wf.getframerate() == 16000 and wf.getnchannels() == 1 and wf.getsampwidth() == 2:
            raw = wf.readframes(wf.getnframes())
            audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            peak = float(np.max(np.abs(audio))) if audio.size > 0 else 0.0
            if 0.005 < peak < 0.85:
                audio = audio * min(6.0, 0.9 / peak)
            return audio
    # Fallback to path string if non-standard WAV
    return wav_path  # type: ignore[return-value]


def transcribe_wav(model: WhisperModel, wav_path: str) -> dict:
    t0 = time.perf_counter()
    audio_input = _read_pcm16_mono_wav(wav_path)
    kwargs: dict = {
        "beam_size": 5,
        # Soft VAD threshold (0.2) + generous padding (400ms) so quiet child speech isn't clipped
        "vad_filter": True,
        "vad_parameters": {
            "threshold": 0.2,
            "min_silence_duration_ms": 1000,
            "speech_pad_ms": 400,
        },
        "condition_on_previous_text": False,
        "word_timestamps": True,
    }
    if not MODEL_NAME.endswith(".en"):
        kwargs["language"] = "en"

    segments, _info = model.transcribe(audio_input, **kwargs)
    seg_list = []
    word_list = []
    for seg in segments:
        seg_text = (seg.text or "").strip()
        if seg_text:
            seg_list.append(
                {
                    "start": round(float(seg.start), 1),
                    "end": round(float(seg.end), 1),
                    "text": seg_text,
                }
            )
        for w in getattr(seg, "words", None) or []:
            wt = (w.word or "").strip()
            if wt:
                word_list.append([round(float(w.start), 1), wt])
    raw_text = " ".join(s["text"] for s in seg_list)
    text = _dedupe_loops(raw_text)
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "text": text,
        "segments": seg_list,
        "words": word_list,
        "elapsed_ms": elapsed_ms,
        "model": f"faster-whisper/{MODEL_NAME}",
    }


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    if len(sys.argv) > 1:
        model = load_model()
        out = transcribe_wav(model, sys.argv[1])
        print(json.dumps(out), flush=True)
        return

    model = load_model()
    print(json.dumps({"ready": True, "model": f"faster-whisper/{MODEL_NAME}"}), flush=True)

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            wav_path = req["wav_path"]
            try:
                out = transcribe_wav(model, wav_path)
            except Exception as exc:
                err_lower = str(exc).lower()
                # CTranslate2 lazy-loads cublas/cudnn on first transcribe(); auto-fallback to CPU if missing
                if ACTIVE_DEVICE != "cpu" and any(k in err_lower for k in ("cublas", "cudnn", "cuda")):
                    print(
                        f"[whisper-worker] CUDA runtime error ({exc}); reloading '{MODEL_NAME}' on cpu/int8...",
                        file=sys.stderr,
                        flush=True,
                    )
                    model = load_model(force_cpu=True)
                    out = transcribe_wav(model, wav_path)
                else:
                    raise
            print(json.dumps(out), flush=True)
        except Exception as exc:
            print(json.dumps({"error": str(exc)}), flush=True)


if __name__ == "__main__":
    main()
