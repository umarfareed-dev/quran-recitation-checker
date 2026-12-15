// Scraping defences for tarteel-api. Paid keys (anything except public-demo) skip UA blocks
// and get higher per-IP caps. Flutter (Dart/..) and curl are not blocked.
const keys = require('./db');

const LIMITS = {
  public: { minute: 120, day: 5000 },   // no key, invalid key
  demo:   { minute: 60,  day: 2000 },   // public-demo and demo-* keys
  paid:   { minute: 600, day: 100000 }, // other valid keys (e.g. admin)
};

const BOT_UA = [
  /python-requests/i,
  /python-urllib/i,
  /aiohttp/i,
  /httpx/i,
  /scrapy/i,
  /wget/i,
  /apache-httpclient/i,
  /go-http-client/i,
  /\bhttpclient\b/i,
  /libwww-perl/i,
  /headlesschrome/i,
  /puppeteer/i,
  /phantomjs/i,
  /lighthouse/i,
];

// In-memory per-IP counters. Fine on a single Node process.
const buckets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, b] of buckets) {
    if (now - b.minStart > 10 * 60 * 1000 && b.day !== dayStamp()) buckets.delete(ip);
  }
}, 60 * 1000).unref();

function dayStamp(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function clientIp(req) {
  const raw = (req.socket && req.socket.remoteAddress) || '';
  return raw.replace(/^::ffff:/, '') || '0.0.0.0';
}

function lookupKey(req, url) {
  const k = (() => {
    const h = req.headers['x-api-key'];
    if (h) return String(h).trim();
    const a = req.headers.authorization;
    if (a && /^Bearer\s+/i.test(a)) return a.replace(/^Bearer\s+/i, '').trim();
    return url.searchParams.get('api_key') || url.searchParams.get('key') || '';
  })();
  if (!k) return null;
  return keys.verifyKey(k);
}

function isDemo(row) {
  if (!row) return false;
  const n = String(row.name || '').toLowerCase();
  return n === 'public-demo' || n.startsWith('demo-');
}

function isPaid(row) {
  return Boolean(row && !isDemo(row));
}

function isBlockedUa(req) {
  const ua = (req.headers['user-agent'] || '').trim();
  if (!ua) return true;
  // Real Flutter / Dart clients must always pass.
  if (/\bDart\/|\bFlutter\b|dart:io/i.test(ua)) return false;
  return BOT_UA.some((re) => re.test(ua));
}

function isFontPath(p) {
  return p.startsWith('/fonts/') || p.startsWith('/woff/') || p.startsWith('/woff-v4/');
}

function isPagePath(p) {
  return p === '/' || p === '' || p === '/login' || p === '/logout' || p === '/me' || p === '/index.html';
}

function isPublicAsset(p) {
  return p === '/logo.svg' || p === '/favicon.svg' || p === '/favicon.ico';
}

function isSensitivePath(p) {
  const lower = String(p || '').toLowerCase();
  if (lower.includes('..')) return true;
  if (/(^|\/)\./.test(lower) && lower !== '/robots.txt') return true;
  if (/\.(bak|sqlite|sql|env|log|pem|key)(\.[^/]+)?$/i.test(lower)) return true;
  if (lower.includes('.bak')) return true;
  if (/^\/(server|scripts|db|certs|node_modules|data|shared|\.env)(\/|$)/i.test(lower)) return true;
  return false;
}

function corsFor(req) {
  const host = req && req.headers && req.headers.host;
  const origin = req && req.headers && req.headers.origin;
  const base = {
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-api-key, Authorization',
  };
  if (!origin || !host) return base;
  const allowed = new Set([`http://${host}`, `https://${host}`]);
  if (allowed.has(origin)) {
    return { ...base, 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' };
  }
  return { ...base, 'Vary': 'Origin' };
}

function sameOrigin(req) {
  const host = req.headers.host;
  if (!host) return false;
  const allowed = new Set([`http://${host}`, `https://${host}`]);
  const origin = req.headers.origin;
  if (origin && allowed.has(origin)) return true;
  if (req.headers['sec-fetch-site'] === 'same-origin') return true;
  const ref = req.headers.referer || req.headers.referrer;
  if (ref) {
    try {
      if (allowed.has(new URL(ref).origin)) return true;
    } catch (_) {}
  }
  return false;
}

function takeToken(ip, limits) {
  const now = Date.now();
  const day = dayStamp(now);
  let b = buckets.get(ip);
  if (!b) {
    b = { minStart: now, minCount: 0, day, dayCount: 0 };
    buckets.set(ip, b);
  }
  if (now - b.minStart >= 60 * 1000) {
    b.minStart = now;
    b.minCount = 0;
  }
  if (b.day !== day) {
    b.day = day;
    b.dayCount = 0;
  }
  if (b.minCount >= limits.minute || b.dayCount >= limits.day) {
    const retry = b.minCount >= limits.minute ? Math.ceil((60 * 1000 - (now - b.minStart)) / 1000) : 60;
    return { ok: false, retry };
  }
  b.minCount += 1;
  b.dayCount += 1;
  return { ok: true };
}

function securityHeaders(extra = {}, { html = false } = {}) {
  const h = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, noarchive, nofollow, nosnippet',
    'Permissions-Policy': 'camera=(), geolocation=(), payment=(), usb=()',
    ...extra,
  };
  if (html) {
    h['Content-Security-Policy'] = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      "connect-src 'self'",
      "img-src 'self' data:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ');
  }
  return h;
}

function sendRobots(res) {
  res.writeHead(200, securityHeaders({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
  res.end('User-agent: *\nDisallow: /\n');
}

/**
 * Returns true if the request was already answered (blocked / robots / OPTIONS handled).
 * Otherwise returns { row } for the caller.
 */
function gate(req, res, url, { sendJson, cors }) {
  const p = url.pathname.replace(/\/+$/, '') || '/';

  if (isSensitivePath(p) || isSensitivePath(url.pathname)) {
    res.writeHead(404, securityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    res.end('Not found');
    return true;
  }

  if (p === '/robots.txt') {
    sendRobots(res);
    return true;
  }

  if (req.method === 'OPTIONS' && p.startsWith('/api')) {
    res.writeHead(204, securityHeaders(cors));
    res.end();
    return true;
  }

  const row = lookupKey(req, url);
  const paid = isPaid(row);
  const font = isFontPath(p);
  const api = p.startsWith('/api');
  const page = isPagePath(p);

  if ((api || font) && req.method !== 'OPTIONS') {
    const limits = paid ? LIMITS.paid : (isDemo(row) ? LIMITS.demo : LIMITS.public);
    const hitIp = takeToken('ip:' + clientIp(req), limits);
    const hitKey = row ? takeToken('key:' + row.id, limits) : { ok: true, retry: 0 };
    const hit = !hitIp.ok ? hitIp : hitKey;
    if (!hit.ok) {
      const headers = securityHeaders({
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(Math.max(1, hit.retry)),
        ...cors,
      });
      res.writeHead(429, headers);
      res.end(JSON.stringify({ error: 'Too many requests. Try again later.' }));
      return true;
    }
  }

  // UA blocks: page + fonts always (except paid key on fonts); API only when using the public-demo key.
  // No key on API → fall through so the handler can return 401.
  if (!paid && isBlockedUa(req)) {
    const blockPageOrFont = page || font;
    const blockDemoApi = api && isDemo(row);
    if (blockPageOrFont || blockDemoApi) {
      const headers = securityHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...cors });
      res.writeHead(403, headers);
      res.end(JSON.stringify({ error: 'Forbidden' }));
      return true;
    }
  }

  // Fonts: same-origin browser fetch, or any valid API key (Flutter passes the key).
  if (font && !row && !sameOrigin(req)) {
    res.writeHead(403, securityHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
    res.end(JSON.stringify({ error: 'Forbidden' }));
    return true;
  }

  return { row };
}

module.exports = {
  LIMITS,
  securityHeaders,
  gate,
  clientIp,
  lookupKey,
  isPaid,
  isDemo,
  isBlockedUa,
  isPagePath,
  isPublicAsset,
  isSensitivePath,
  corsFor,
};
