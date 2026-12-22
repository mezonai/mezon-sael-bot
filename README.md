# Mezon-SAEL Video Grading Bot

Mezon bot that monitors a source clan/channel for student English speaking videos, extracts 16 kHz mono audio (supporting both Mezon HLS video streams and direct audio files via `ffmpeg-static`), transcribes speech with Whisper (Groq API `whisper-large-v3-turbo` or local Python fallback), grades pronunciation & fluency via the [Mezon-SAEL](https://github.com/mezonai/mezon-sael) API, and posts parent-friendly feedback to a target channel.

## Features

- **Mezon HLS & Direct Media Support:** Automatically resolves Mezon transcoded video streams (`/hls/.../master.m3u8`) as well as signed CDN audio/video files.
- **Fast Whisper STT:** Uses Groq free-tier `whisper-large-v3-turbo` (1–2s/video) or any OpenAI-compatible/self-hosted Whisper endpoint, with automatic fallback to local Python Whisper (`transcribe.py`).
- **Parent-Friendly Feedback:** Formats encouraging 1–5 star ratings (clarity, fluency/rhythm, intonation), focused Vietnamese pronunciation guidance across all 39 English phonemes, and audio quality tips.
- **Sequential Queue & Deduplication:** Safely queues concurrent video uploads and avoids duplicate grading on reconnects.

## Setup

1. Install Node.js (v20+) dependencies:

```bash
npm install
```

2. *(For local Whisper STT — no Groq API needed)* Create a lightweight Python `.venv` and install `faster-whisper` (CTranslate2 `int8`, no PyTorch required):

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

3. Create `.env` from `.env.example`:

```bash
cp .env.example .env
```

4. Fill in your credentials and channel IDs in `.env`:
   - `MEZON_BOT_ID` & `MEZON_BOT_TOKEN` (from [Mezon Developer Portal](https://mezon.ai/developers))
   - `SOURCE_CLAN_ID` & `SOURCE_CHANNEL_ID` (channel where videos are posted)
   - `TARGET_CLAN_ID` & `TARGET_CHANNEL_ID` (channel where feedback is posted)
   - `SAEL_API_URL` (e.g. `https://mezon-ai.nccsoft.vn` or `http://127.0.0.1:8008`)
   - Leave `GROQ_API_KEY` empty to run 100% local with `faster-whisper` (`WHISPER_MODEL=small.en`), or set `GROQ_API_KEY` to use Groq `whisper-large-v3-turbo` with local fallback.

5. Make sure the bot has been added to **both** the source and target clans/channels in Mezon.

## Verify & Run

Check Mezon login, clan/channel access, and SAEL API connectivity:

```bash
npm run check
```

Start the bot:

```bash
npm start
```

Development mode with auto-reload:

```bash
npm run dev
```

Typecheck:

```bash
npm run typecheck
```
