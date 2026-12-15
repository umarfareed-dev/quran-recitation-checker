const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MODEL = 'whisper-large-v3-turbo';
const FATIHA_HINT = 'بسم الله الرحمن الرحيم الحمد لله رب العالمين الرحمن الرحيم مالك يوم الدين إياك نعبد وإياك نستعين اهدنا الصراط المستقيم صراط الذين أنعمت عليهم غير المغضوب عليهم ولا الضالين';

function getApiKey() {
  return process.env.GROQ_API_KEY || '';
}

function isConfigured() {
  return Boolean(getApiKey());
}

function extFromMime(mimeType = '') {
  const m = mimeType.toLowerCase();
  if (m.includes('wav')) return 'wav';
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('ogg')) return 'ogg';
  return 'webm';
}

async function transcribeAudio(buffer, mimeType = 'audio/webm', prompt = '') {
  const key = getApiKey();
  if (!key) throw new Error('GROQ_API_KEY not set in .env');
  if (!buffer || buffer.length < 2000) {
    throw new Error('Audio too short — thora aur boliye');
  }

  const ext = extFromMime(mimeType);
  const blobType = mimeType || (ext === 'wav' ? 'audio/wav' : ext === 'm4a' ? 'audio/mp4' : ext === 'mp3' ? 'audio/mpeg' : 'audio/webm');
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: blobType }), `audio.${ext}`);
  form.append('model', MODEL);
  form.append('language', 'ar');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  const extra = String(prompt || '').replace(/اكتب[\s\S]*/g, '').trim();
  form.append('prompt', extra ? `${FATIHA_HINT} ${extra}` : FATIHA_HINT);

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Groq error ${res.status}`);
  }
  return (data.text || '').trim();
}

function mergeTranscript(prev, chunk) {
  const c = (chunk || '').trim();
  if (!c) return (prev || '').trim();
  const p = (prev || '').trim();
  if (!p) return c;

  const prevWords = p.split(/\s+/);
  const chunkWords = c.split(/\s+/);
  let overlap = 0;
  const max = Math.min(prevWords.length, chunkWords.length);
  for (let i = max; i > 0; i--) {
    const tail = prevWords.slice(-i).join(' ');
    const head = chunkWords.slice(0, i).join(' ');
    if (tail === head) {
      overlap = i;
      break;
    }
  }
  const newWords = chunkWords.slice(overlap);
  if (!newWords.length) return p;
  return `${p} ${newWords.join(' ')}`.trim();
}

module.exports = { transcribeAudio, mergeTranscript, isConfigured, getApiKey };
