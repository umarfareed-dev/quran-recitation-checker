const fs = require('fs');
const path = require('path');
const { WebSocket } = require('ws');
const { getWordData } = require('./matcher');

let liveOk = false;

function isConfigured() {
  return hasKey();
}

function isVerified() {
  return liveOk;
}

function hasKey() {
  return Boolean(process.env.DEEPGRAM_API_KEY);
}

async function probeListen(key) {
  const ayah = path.join(__dirname, '..', 'data', 'audio', 'ayahs', '001.mp3');
  if (!fs.existsSync(ayah)) return false;
  const listen = await fetch(
    'https://api.deepgram.com/v1/listen?model=nova-3&language=ar&punctuate=false',
    {
      method: 'POST',
      headers: { Authorization: `Token ${key}`, 'Content-Type': 'audio/mpeg' },
      body: fs.readFileSync(ayah),
    }
  );
  liveOk = listen.ok;
  if (!liveOk) console.log(`[live] Deepgram listen ${listen.status} — check API key`);
  return liveOk;
}

async function probe() {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) {
    liveOk = false;
    return false;
  }
  try {
    const res = await fetch('https://api.deepgram.com/v1/projects', {
      headers: { Authorization: `Token ${key}` },
    });
    if (res.ok) {
      liveOk = true;
      return true;
    }
  } catch (_) {}
  try {
    return await probeListen(key);
  } catch (err) {
    liveOk = false;
    console.log(`[live] Deepgram probe failed (${err.message}) — Groq fallback`);
    return false;
  }
}

function listenUrl(session) {
  const params = new URLSearchParams({
    model: 'nova-3',
    language: 'ar',
    encoding: 'linear16',
    sample_rate: '16000',
    channels: '1',
    interim_results: 'true',
    punctuate: 'false',
    smart_format: 'false',
    endpointing: '150',
  });
  const seen = new Set();
  try {
    const words = getWordData(session).words || [];
    let start = 0;
    if (session?.live && Number.isFinite(session.live.cursor)) {
      start = Math.max(0, session.live.cursor);
    }
    const end = Math.min(words.length, start + 28);
    for (let i = start; i < end; i++) {
      const w = words[i];
      const term = String(w.bare || '').trim();
      if (term.length < 2 || seen.has(term)) continue;
      seen.add(term);
      params.append('keyterm', term);
    }
  } catch (_) {}
  return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
}

function transcriptFromMessage(msg) {
  const alt = msg.channel?.alternatives?.[0];
  if (!alt) return '';
  const direct = String(alt.transcript || '').trim();
  if (direct) return direct;
  const words = Array.isArray(alt.words) ? alt.words : [];
  if (words.length) {
    const kept = words
      .filter((w) => w.confidence == null || w.confidence >= 0.35)
      .map((w) => w.word)
      .filter(Boolean);
    if (kept.length) return kept.join(' ').trim();
  }
  return '';
}

function ingestDelta(prevText, nextText) {
  const p = (prevText || '').trim().split(/\s+/).filter(Boolean);
  const n = (nextText || '').trim().split(/\s+/).filter(Boolean);
  if (!n.length) return '';
  if (!p.length) return n.join(' ');
  if (n.length >= p.length && p.every((w, i) => w === n[i])) {
    return n.slice(p.length).join(' ');
  }
  let overlap = 0;
  const max = Math.min(p.length, n.length);
  for (let i = max; i > 0; i--) {
    if (p.slice(-i).join(' ') === n.slice(0, i).join(' ')) {
      overlap = i;
      break;
    }
  }
  if (overlap) return n.slice(overlap).join(' ');
  return n.join(' ');
}

function attachLive(clientWs, session, { ingestSessionChunk, previewSessionInterim, getSessionState, broadcast, decorate }) {
  const deco = (r) => (decorate ? decorate(r, session) : r);
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) {
    clientWs.send(JSON.stringify({ type: 'update', data: { error: 'Deepgram key nahi mili' } }));
    clientWs.close();
    return;
  }

  const dg = new WebSocket(listenUrl(session), {
    headers: { Authorization: `Token ${key}` },
  });

  let utteranceText = '';
  let lastEmitAt = 0;
  let keepAlive = null;
  const pending = [];

  function emit(result, chunk, isFinal) {
    result.groqChunk = chunk;
    result.live = true;
    result.final = Boolean(isFinal);
    console.log(`[live] ${isFinal ? 'final' : 'part'} "${chunk}" correct=${result.progress?.correct} cursor=${result.progress?.cursor}`);
    const payload = { type: 'update', data: deco(result) };
    if (clientWs.readyState === 1) clientWs.send(JSON.stringify(payload));
    if (broadcast) broadcast(payload);
  }

  function pushTranscript(text, isFinal) {
    const chunk = (text || '').trim();
    if (!chunk) return;

    const now = Date.now();
    const delta = ingestDelta(utteranceText, chunk);
    utteranceText = chunk;

    let result;
    if (delta) {
      result = ingestSessionChunk(session, delta);
    } else if (!isFinal && chunk && previewSessionInterim) {
      result = previewSessionInterim(session, chunk);
    } else {
      result = { sessionId: session.id, ...getSessionState(session) };
    }

    if (!delta && !isFinal && now - lastEmitAt < 35) return;
    lastEmitAt = now;
    emit(result, chunk, isFinal);

    if (isFinal) {
      utteranceText = '';
    }
  }

  dg.on('open', () => {
    keepAlive = setInterval(() => {
      if (dg.readyState === 1) dg.send(JSON.stringify({ type: 'KeepAlive' }));
    }, 4000);
    for (const buf of pending) dg.send(buf);
    pending.length = 0;
    if (clientWs.readyState === 1) {
      clientWs.send(JSON.stringify({ type: 'ready', data: deco(getSessionState(session)) }));
    }
    console.log('[live] Deepgram nova-3 ar connected');
  });

  dg.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.error) {
      console.error('[live] deepgram', msg.error);
      if (clientWs.readyState === 1) {
        clientWs.send(JSON.stringify({ type: 'update', data: { ...getSessionState(session), error: String(msg.error) } }));
      }
      return;
    }
    const transcript = transcriptFromMessage(msg);
    if (!transcript) return;
    pushTranscript(transcript, Boolean(msg.is_final || msg.speech_final));
  });

  dg.on('close', () => {
    if (keepAlive) clearInterval(keepAlive);
  });

  dg.on('error', (err) => {
    console.error('[live] socket', err.message);
    if (clientWs.readyState === 1) {
      clientWs.send(JSON.stringify({ type: 'update', data: { ...getSessionState(session), error: err.message } }));
    }
  });

  clientWs.on('message', (data, isBinary) => {
    if (isBinary === false || typeof data === 'string') {
      data = data.toString();
      try {
        const msg = JSON.parse(data);
        if (msg.type === 'CloseStream' && dg.readyState === 1) dg.send(JSON.stringify({ type: 'CloseStream' }));
      } catch (_) {}
      return;
    }
    if (dg.readyState === 1) {
      dg.send(data);
      return;
    }
    if (pending.length < 120) pending.push(data);
  });

  clientWs.on('close', () => {
    if (keepAlive) clearInterval(keepAlive);
    try {
      if (dg.readyState === 1) dg.send(JSON.stringify({ type: 'CloseStream' }));
    } catch (_) {}
    try { dg.close(); } catch (_) {}
  });
}

module.exports = { isConfigured, isVerified, hasKey, probe, attachLive };
