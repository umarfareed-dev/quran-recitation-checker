const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const { transcribeAudio, mergeTranscript, isConfigured } = require('./groq');
const deepgram = require('./deepgram-live');
const {
  createSession,
  applyTranscript,
  resetSession,
  rematchSession,
  ingestSessionChunk,
  previewSessionInterim,
  getSessionState,
  getWordData,
  recitedPrompt,
  setEngineResolver,
  setSessionSurah,
} = require('./matcher');
const surahRegistry = require('./surah-registry');

setEngineResolver((surah) => surahRegistry.getEngineForSurah(surah));

const GROQ_GAP_MS = 3200;
let lastGroqAt = 0;
let groqTail = Promise.resolve();

function queueGroq(fn) {
  const job = groqTail.then(async () => {
    const wait = GROQ_GAP_MS - (Date.now() - lastGroqAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastGroqAt = Date.now();
    return fn();
  });
  groqTail = job.then(() => {}, () => {});
  return job;
}
const PORT = process.env.PORT || 3001;
const ROOT = path.join(__dirname, '..');

const sessions = new Map();
let defaultSession = createSession({ surah: 1 });
sessions.set(defaultSession.id, defaultSession);

function getSession(id) {
  if (id && sessions.has(id)) return sessions.get(id);
  return defaultSession;
}

function getLocalIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function readBodyBuffer(req, max = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) reject(new Error('Body too large'));
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req) {
  return readBodyBuffer(req, 1e6).then((buf) => buf.toString('utf8'));
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function serveStatic(req, res) {
  let urlPath = req.url.split('?')[0];
  if (urlPath === '/') urlPath = '/web/index.html';
  if (urlPath.startsWith('/api')) return false;

  const filePath = path.join(ROOT, urlPath.replace(/^\//, ''));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return true;
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
  if (['.html', '.js', '.json'].includes(ext)) {
    headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
  }
  if (['.woff', '.woff2', '.ttf', '.otf', '.mp3', '.wav'].includes(ext)) {
    headers['Access-Control-Allow-Origin'] = '*';
    headers['Cache-Control'] = 'public, max-age=86400';
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
  return true;
}

const clients = new Set();

function broadcast(payload) {
  const msg = JSON.stringify(payload);
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (url.pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      service: 'tarteel-fatiha',
      ip: getLocalIp(),
      port: PORT,
      sessionId: defaultSession.id,
      groq: isConfigured(),
      deepgram: deepgram.isConfigured(),
      deepgramOk: deepgram.isVerified(),
      stt: deepgram.isConfigured() ? 'deepgram-live' : isConfigured() ? 'groq-whisper' : 'browser',
    });
    return;
  }

  if (url.pathname === '/api/catalog' && req.method === 'GET') {
    sendJson(res, 200, { surahs: surahRegistry.listCatalog() });
    return;
  }

  const surahMatch = url.pathname.match(/^\/api\/surah\/(\d{1,3})$/);
  if (surahMatch && req.method === 'GET') {
    const surah = Number(surahMatch[1]);
    const words = surahRegistry.loadWordData(surah);
    const mushaf = surahRegistry.loadMushaf(surah);
    if (!words && !mushaf) {
      sendJson(res, 404, { error: 'Surah data not built yet', surah });
      return;
    }
    sendJson(res, 200, {
      surah,
      mushaf,
      words,
      recitationReady: Boolean(words),
      sessionId: defaultSession.id,
    });
    return;
  }

  if (url.pathname === '/api/fatiha' && req.method === 'GET') {
    const surah = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data', 'surahs', '001.json'), 'utf8')
    );
    sendJson(res, 200, {
      surah,
      words: getWordData(defaultSession),
      sessionId: defaultSession.id,
    });
    return;
  }

  if (url.pathname === '/api/dataset' && req.method === 'GET') {
    sendJson(res, 200, getWordData(defaultSession));
    return;
  }

  if (url.pathname === '/api/session/start' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const surah = Number(body.surah) || 1;
    if (!surahRegistry.loadWordData(surah)) {
      sendJson(res, 404, { error: 'Surah dataset missing', surah });
      return;
    }
    const session = createSession({ surah });
    sessions.set(session.id, session);
    defaultSession = session;
    const result = resetSession(session);
    broadcast({ type: 'session', data: result });
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/session/reset' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const session = getSession(body.sessionId);
    session.groqTranscript = '';
    const result = resetSession(session);
    broadcast({ type: 'update', data: result });
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/transcribe' && req.method === 'POST') {
    if (!isConfigured()) {
      sendJson(res, 503, { error: 'Groq not configured — add GROQ_API_KEY to .env' });
      return;
    }
    const body = JSON.parse((await readBodyBuffer(req, 8 * 1024 * 1024)).toString('utf8') || '{}');
    const session = getSession(body.sessionId);
    const audioBuf = Buffer.from(body.audio || '', 'base64');
    if (!audioBuf.length) {
      sendJson(res, 400, { error: 'No audio data' });
      return;
    }
    try {
      const cursor = Number(body.cursor || 0);
      const prompt = recitedPrompt(Number.isFinite(cursor) ? cursor : 0, session);
      console.log(`[transcribe] in ${audioBuf.length}b mime=${body.mime || '?'} cursor=${cursor} session=${session.id}`);
      const chunkText = await queueGroq(() =>
        transcribeAudio(audioBuf, body.mime || 'audio/webm', prompt)
      );
      if (!chunkText) {
        console.log('[transcribe] groq empty');
        sendJson(res, 200, { sessionId: session.id, ...getSessionState(session), groqChunk: '', note: 'empty' });
        return;
      }
      session.groqTranscript = chunkText;
      const result = ingestSessionChunk(session, chunkText);
      result.groqChunk = chunkText;
      console.log(`[transcribe] groq="${chunkText}" correct=${result.progress?.correct} cursor=${result.progress?.cursor}`);
      broadcast({ type: 'update', data: result });
      sendJson(res, 200, result);
    } catch (err) {
      console.error('[transcribe] error', err.message);
      sendJson(res, 200, { sessionId: session.id, ...getSessionState(session), groqChunk: '', error: err.message });
    }
    return;
  }

  if (url.pathname === '/api/match' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const session = getSession(body.sessionId);
    const payload = body.finals
      ? { finals: body.finals, interim: body.interim || '' }
      : (body.transcript || '');
    const result = applyTranscript(session, payload);
    broadcast({ type: 'update', data: result });
    sendJson(res, 200, result);
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url.startsWith('/api')) {
      await handleApi(req, res);
      return;
    }
    serveStatic(req, res);
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err.message });
  }
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  if (u.pathname === '/ws/live') {
    const surah = Number(u.searchParams.get('surah')) || 0;
    const session = getSession(u.searchParams.get('sessionId'));
    if (!surah || !surahRegistry.loadWordData(surah)) {
      const msg = {
        type: 'update',
        data: {
          sessionId: session.id,
          error: `Surah ${surah || '?'} data missing on server`,
        },
      };
      ws.send(JSON.stringify(msg));
      ws.close();
      return;
    }
    session.surah = surah;
    setSessionSurah(session, surah);
    session.groqTranscript = '';
    resetSession(session);
    deepgram.attachLive(ws, session, { ingestSessionChunk, previewSessionInterim, getSessionState, broadcast });
    return;
  }
  clients.add(ws);
  ws.send(JSON.stringify({ type: 'update', data: getSessionState(defaultSession) }));
  ws.on('close', () => clients.delete(ws));
});

server.listen(PORT, '0.0.0.0', async () => {
  const ip = getLocalIp();
  await deepgram.probe();
  console.log('');
  console.log('  Tarteel Fatiha Server');
  console.log('  ---------------------');
  console.log(`  Web:     http://localhost:${PORT}`);
  console.log(`  API:     http://localhost:${PORT}/api/health`);
  console.log(`  Flutter: http://${ip}:${PORT}`);
  console.log(`  WS:      ws://${ip}:${PORT}/ws`);
  console.log(`  Live:    ws://${ip}:${PORT}/ws/live`);
  console.log(`  Groq:    ${isConfigured() ? 'ON ✓ Whisper' : 'OFF'}`);
  console.log(`  LiveSTT: ${deepgram.isConfigured() ? (deepgram.isVerified() ? 'ON ✓ Deepgram' : 'ON ✓ Deepgram (key set)') : 'OFF — Groq fallback'}`);
  console.log('');
  const flutterHint = path.join(
    os.homedir(),
    'Desktop',
    'tarteelaps',
    'assets',
    'data',
    'server.json'
  );
  try {
    fs.writeFileSync(flutterHint, JSON.stringify({ url: `http://${ip}:${PORT}` }, null, 2));
  } catch (_) {}
});
