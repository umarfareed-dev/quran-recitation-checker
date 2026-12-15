const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DB_PATH = process.env.TARTEEL_DB || path.join(__dirname, '..', 'db', 'tarteel-api.sqlite');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'client',
  daily_limit INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  last_used_at TEXT,
  note TEXT
);
CREATE TABLE IF NOT EXISTS usage_daily (
  key_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day, kind)
);
`);

// Additive: existing keys keep full access when scope is NULL or 'all'.
const keyCols = db.prepare('PRAGMA table_info(api_keys)').all().map((c) => c.name);
if (!keyCols.includes('scope')) db.exec('ALTER TABLE api_keys ADD COLUMN scope TEXT');

function hashKey(k) { return crypto.createHash('sha256').update(String(k)).digest('hex'); }

function normalizeScope(scope) {
  if (scope == null || scope === '') return null;
  const s = String(scope).toLowerCase().trim();
  if (!['all', 'quran', 'recitation'].includes(s)) {
    const e = new Error("scope must be 'all', 'quran', or 'recitation'");
    e.code = 'INVALID_SCOPE';
    throw e;
  }
  return s;
}

function scopeAllows(row, needed) {
  const s = row && row.scope ? String(row.scope).toLowerCase() : 'all';
  if (!s || s === 'all') return true;
  return s === String(needed || '').toLowerCase();
}

function createKey(name, { role = 'client', dailyLimit = 0, note = null, scope = null } = {}) {
  const key = 'trt_' + crypto.randomBytes(24).toString('base64url');
  const sc = normalizeScope(scope);
  const info = db.prepare('INSERT INTO api_keys (name, key_hash, key_prefix, role, daily_limit, note, scope) VALUES (?,?,?,?,?,?,?)')
    .run(name, hashKey(key), key.slice(0, 10), role, dailyLimit, note, sc);
  return { id: info.lastInsertRowid, key, scope: sc };
}

const stmtFind = db.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND active = 1');
const stmtTouch = db.prepare("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?");
const stmtUsage = db.prepare(`INSERT INTO usage_daily (key_id, day, kind, count, seconds) VALUES (?, date('now'), ?, 1, ?)
  ON CONFLICT(key_id, day, kind) DO UPDATE SET count = count + 1, seconds = seconds + excluded.seconds`);
const stmtToday = db.prepare("SELECT COALESCE(SUM(count),0) AS n FROM usage_daily WHERE key_id = ? AND day = date('now')");

const cache = new Map();
function verifyKey(k) {
  if (!k) return null;
  const h = hashKey(k);
  const hit = cache.get(h);
  if (hit && Date.now() - hit.at < 30000) return hit.row;
  const row = stmtFind.get(h) || null;
  cache.set(h, { row, at: Date.now() });
  return row;
}
function recordUsage(keyId, kind, seconds = 0) {
  try { stmtUsage.run(keyId, kind, Math.round(seconds)); stmtTouch.run(keyId); } catch (_) {}
}
function overLimit(row) {
  if (!row || !row.daily_limit) return false;
  return stmtToday.get(row.id).n >= row.daily_limit;
}
function listKeys() {
  return db.prepare(`SELECT k.id, k.name, k.key_prefix, k.role, k.scope, k.daily_limit, k.active, k.created_at, k.revoked_at, k.last_used_at,
    (SELECT COALESCE(SUM(count),0) FROM usage_daily u WHERE u.key_id = k.id) AS total_requests,
    (SELECT COALESCE(SUM(count),0) FROM usage_daily u WHERE u.key_id = k.id AND day = date('now')) AS today_requests
    FROM api_keys k ORDER BY k.id`).all();
}
function revokeKey(idOrPrefix) {
  const r = db.prepare("UPDATE api_keys SET active = 0, revoked_at = datetime('now') WHERE (id = ? OR key_prefix = ?) AND active = 1")
    .run(Number(idOrPrefix) || -1, String(idOrPrefix));
  cache.clear();
  return r.changes;
}
function usage(keyId) {
  return db.prepare('SELECT day, kind, count, seconds FROM usage_daily WHERE key_id = ? ORDER BY day DESC, kind LIMIT 200').all(keyId);
}

module.exports = { db, createKey, verifyKey, recordUsage, overLimit, listKeys, revokeKey, usage, hashKey, scopeAllows, normalizeScope };
