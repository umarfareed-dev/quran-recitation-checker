# Quran Recitation Checker (Real Time)

A Node.js server and web client that listens to a reciter through the microphone, transcribes Arabic speech in real time and follows the recitation word by word against the Mushaf text, highlighting the current word and flagging skipped or wrong words.

Live product: [alifislam.cloud](https://alifislam.cloud) · Related API: [quranicapi.online](https://quranicapi.online)

## Features in this showcase

* **Live streaming over WebSocket** (`/ws/live`): browser audio is streamed to a speech to text provider (Deepgram live) and partial transcripts are merged into the recitation session as they arrive (`server/deepgram-live.js`).
* **Chunked transcription fallback** with Groq Whisper (`whisper-large-v3-turbo`), serialised through a small rate aware queue (`server/groq.js`, `server/index.js`).
* **Arabic word matcher** (`shared/matcher-core.js`): normalises tashkeel and letter variants, tolerates misses, limits ayah jumps and look ahead, and maps every word to its Mushaf line for highlighting. The same core runs on the server and in the browser.
* **Multi surah engine registry** (`server/surah-registry.js`) that lazily loads word data and Mushaf layout per surah.
* **API key system** with hashed keys, roles, scopes and daily limits on SQLite (`server/db.js`, `scripts/keys.js`).
* **Abuse protection** (`server/security.js`): per IP token bucket limits by tier, bot user agent blocking, CORS and security headers.
* **Flutter client example** (`web/flutter-example.dart`) showing how a mobile app calls the REST and WebSocket API.

## Tech stack

Node.js · WebSocket (`ws`) · better-sqlite3 · Deepgram Live STT · Groq Whisper · Vanilla JS · Flutter (client)

## Architecture

```
Browser / Flutter app ──audio──▶ /ws/live ──▶ Deepgram live STT
        ▲                           │
        │   word highlights,        ▼
        └──── session state ◀── matcher-core (Arabic normalisation + alignment)
REST: /api/health · /api/catalog · /api/session/start · /api/session/reset · /api/transcribe · /api/match
```

## Run locally

```bash
npm install
cp .env.example .env   # add your own keys
node server/index.js
```

Quran word data (`data/`) is not included in this repository; `scripts/build_quran_db.py` shows how it is built from public Quran.com data.

## Note

This repository is a curated showcase of selected modules from a production project. Datasets, deployment scripts, keys and some private modules are intentionally left out. Full source is available on request for hiring and technical review.

## Author

**Hafiz Umar Fareed** · Full Stack & Flutter Engineer · Jeddah, Saudi Arabia · [LinkedIn](https://www.linkedin.com/in/umar1214)
