#!/usr/bin/env node
// Tarteel API key admin.
//   node scripts/keys.js create "<name>" [--role admin|client] [--limit N] [--scope all|quran|recitation] [--note "..."]
//   node scripts/keys.js list
//   node scripts/keys.js revoke <id|prefix>
//   node scripts/keys.js usage <id>
const { createKey, listKeys, revokeKey, usage } = require('../server/db');
const [cmd, ...rest] = process.argv.slice(2);
function opt(name, def) { const i = rest.indexOf('--' + name); return i >= 0 ? rest[i + 1] : def; }
if (cmd === 'create') {
  const name = rest[0];
  if (!name || name.startsWith('--')) { console.error('Usage: keys.js create "<name>" [--role admin|client] [--limit N] [--scope all|quran|recitation]'); process.exit(1); }
  let r;
  try {
    r = createKey(name, { role: opt('role', 'client'), dailyLimit: Number(opt('limit', 0)) || 0, note: opt('note', null), scope: opt('scope', null) });
  } catch (e) {
    console.error(e.message || e);
    process.exit(1);
  }
  console.log(`Created key #${r.id} for "${name}" (scope: ${r.scope || 'all'}). Save it now, it is not stored in plain text:`);
  console.log(r.key);
} else if (cmd === 'list') {
  console.table(listKeys());
} else if (cmd === 'revoke') {
  const n = revokeKey(rest[0]);
  console.log(n ? `Revoked ${n} key(s).` : 'No active key matched.');
} else if (cmd === 'usage') {
  console.table(usage(Number(rest[0])));
} else {
  console.log('Commands: create "<name>" [--role admin|client] [--limit N] [--scope all|quran|recitation] | list | revoke <id|prefix> | usage <id>');
}
