function buildMatcher(wordData) {
  const HARAKAT_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
  const MAX_MISS = 2;
  const MAX_AYAH_JUMP = 8;
  const MAX_LIVE_LOOKAHEAD = 10;

  const wordToLine = {};
  for (const g of wordData.glyphMap) {
    for (const id of g.wordIds) wordToLine[id] = g.line;
  }

  const lineWordIds = {};
  for (const [id, line] of Object.entries(wordToLine)) {
    if (!lineWordIds[line]) lineWordIds[line] = [];
    lineWordIds[line].push(Number(id));
  }
  for (const line of Object.keys(lineWordIds)) {
    lineWordIds[line].sort((a, b) => a - b);
  }

  function stripTashkeel(text) {
    if (!text) return '';
    return text
      .replace(HARAKAT_RE, '')
      .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
      .replace(/\u0629/g, '\u0647')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0640/g, '')
      .replace(/[^\u0621-\u064A\s]/g, '')
      .trim();
  }

  function mostlyArabicToken(token) {
    const s = String(token || '');
    let letters = 0;
    let arabic = 0;
    for (const ch of s) {
      if (ch === ' ') continue;
      letters++;
      const c = ch.codePointAt(0);
      if (c >= 0x0600 && c <= 0x06ff) arabic++;
    }
    return letters > 0 && arabic / letters >= 0.85;
  }

  const duplicateBares = new Set();
  {
    const counts = {};
    for (const w of wordData.words) {
      const b = stripTashkeel(w.bare);
      if (!b) continue;
      counts[b] = (counts[b] || 0) + 1;
    }
    for (const [b, n] of Object.entries(counts)) {
      if (n > 1) duplicateBares.add(b);
    }
  }

  function isDuplicateBare(bare) {
    return duplicateBares.has(bare);
  }

  function hasHarakat(text) {
    return /[\u064B-\u065F\u0670\u06D6-\u06ED]/.test(text || '');
  }

  function harakatSignature(text) {
    if (!text) return '';
    const marks = text.match(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g);
    return marks ? marks.join('') : '';
  }

  function isHarakatChar(c) {
    const code = c.charCodeAt(0);
    return (code >= 0x064B && code <= 0x065F) || code === 0x0670 || (code >= 0x06D6 && code <= 0x06ED);
  }

  function vowelClass(mark) {
    if (mark === '\u064E' || mark === '\u064B') return 'a';
    if (mark === '\u064F' || mark === '\u064C') return 'u';
    if (mark === '\u0650' || mark === '\u064D') return 'i';
    return null;
  }

  function letterVowels(text) {
    const out = [];
    if (!text) return out;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (isHarakatChar(c) || c === '\u0640') continue;
      if (c < '\u0621' || c > '\u064A') continue;
      let vowel = null;
      let j = i + 1;
      while (j < text.length && isHarakatChar(text[j])) {
        const cls = vowelClass(text[j]);
        if (cls) vowel = cls;
        j++;
      }
      out.push(vowel);
    }
    return out;
  }

  function vowelsClash(spoken, expected) {
    const a = letterVowels(spoken);
    const b = letterVowels(expected);
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (a[i] && b[i] && a[i] !== b[i]) return true;
    }
    return false;
  }

  function tokenizeRaw(text) {
    if (!text) return [];
    return text.trim().split(/\s+/).filter(Boolean);
  }

  function tokenVariants(bare) {
    const out = new Set([bare]);
    if (bare.length >= 4 && (bare.endsWith('\u064A') || bare.endsWith('\u0649'))) {
      out.add(bare.slice(0, -1));
    }
    return [...out];
  }

  function isOtherLexiconWord(bare, currentId) {
    if (!bare) return false;
    return wordData.words.some((w) => {
      if (w.id === currentId) return false;
      return stripTashkeel(w.bare) === bare || stripTashkeel(w.arabic) === bare;
    });
  }

  function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  function bareForms(wordDef) {
    const forms = [
      wordDef.arabic,
      wordDef.bare,
      ...(wordDef.aliases || []),
      ...(wordDef.whisper || []),
    ].map(stripTashkeel).filter(Boolean);
    return [...new Set(forms)];
  }

  function wordMatchesStrict(token, wordDef) {
    for (const bare of tokenVariants(stripTashkeel(token))) {
      if (bare && bareForms(wordDef).includes(bare)) return true;
    }
    return false;
  }

  function wordMatchesFuzzy(token, wordDef) {
    if (wordMatchesStrict(token, wordDef)) return true;
    for (const bare of tokenVariants(stripTashkeel(token))) {
      if (!bare || bare.length < 4) continue;
      if (isOtherLexiconWord(bare, wordDef.id)) continue;
      const ok = bareForms(wordDef).some((f) => {
        if (!f || f.length < 4) return false;
        if (Math.abs(f.length - bare.length) > 1) return false;
        if (f.startsWith(bare) && bare.length < f.length) return false;
        return levenshtein(bare, f) <= 1;
      });
      if (ok) return true;
    }
    return false;
  }

  function classifyToken(token, wordDef) {
    const bare = stripTashkeel(token);
    const expectedBare = stripTashkeel(wordDef.arabic);
    if (!bare) return { type: 'no_match' };

    if (expectedBare.startsWith(bare) && bare.length < expectedBare.length) {
      const ratio = expectedBare.length ? bare.length / expectedBare.length : 0;
      if (bare.length >= 4 || (bare.length >= 3 && ratio >= 0.75)) {
        return { type: 'partial' };
      }
    }

    const wrongForms = (wordDef.wrongAliases || []).map(stripTashkeel);
    if (wrongForms.includes(bare) && !bareForms(wordDef).includes(bare)) {
      return { type: 'wrong_word', error: 'wrong_word' };
    }

    let lettersMatch = wordMatchesStrict(token, wordDef);
    if (!lettersMatch) {
      lettersMatch = wordMatchesFuzzy(token, wordDef);
    }

    if (!lettersMatch) return { type: 'no_match' };

    if (hasHarakat(token)) {
      if (vowelsClash(token, wordDef.arabic)) {
        return { type: 'tashkeel_wrong', error: 'tashkeel' };
      }
      const spokenSig = harakatSignature(token);
      const expectedSig = harakatSignature(wordDef.arabic);
      for (const wt of wordDef.wrongTashkeel || []) {
        const wtSig = harakatSignature(wt);
        if (spokenSig && wtSig && spokenSig === wtSig && spokenSig !== expectedSig) {
          return { type: 'tashkeel_wrong', error: 'tashkeel' };
        }
      }
      return { type: 'exact', error: null };
    }

    return { type: 'letters_ok', error: null };
  }

  function isHit(result) {
    return result && (
      result.type === 'exact' ||
      result.type === 'letters_ok' ||
      result.type === 'tashkeel_wrong' ||
      result.type === 'wrong_word'
    );
  }

  function isAyahStart(w) {
    if (w <= 0) return true;
    const cur = wordData.words[w];
    const prev = wordData.words[w - 1];
    if (cur?.ayah != null && prev?.ayah != null) return cur.ayah !== prev.ayah;
    return wordToLine[w] !== wordToLine[w - 1];
  }

  function findMatchForToken(token, wStart, opts = {}) {
    if (wStart >= wordData.words.length) return null;
    const ayahJump = opts.ayahJump !== false;

    const here = classifyToken(token, wordData.words[wStart]);
    if (here.type === 'partial') {
      const bare = stripTashkeel(token);
      const expected = stripTashkeel(wordData.words[wStart].arabic);
      const ratio = expected ? bare.length / expected.length : 0;
      if (bare.length >= 4 || (bare.length >= 3 && ratio >= 0.75)) {
        return { wordIndex: wStart, offset: 0, result: { type: 'letters_ok', error: null } };
      }
      return null;
    }
    if (isHit(here)) return { wordIndex: wStart, offset: 0, result: here };

    const bareTok = stripTashkeel(token);
    const dup = isDuplicateBare(bareTok);
    const startAyah = wordData.words[wStart]?.ayah;
    const missLimit = dup ? 1 : MAX_MISS;
    for (let offset = 1; offset <= missLimit; offset++) {
      const w = wStart + offset;
      if (w >= wordData.words.length) break;
      const wAyah = wordData.words[w]?.ayah;
      if (dup) {
        if (startAyah != null && wAyah != null && wAyah !== startAyah) continue;
      } else if (opts.sameAyah && wAyah !== startAyah) break;
      const result = classifyToken(token, wordData.words[w]);
      if (isHit(result)) return { wordIndex: w, offset, result };
    }

    if (!ayahJump || dup) return null;
    for (let offset = MAX_MISS + 1; offset <= MAX_AYAH_JUMP; offset++) {
      const w = wStart + offset;
      if (w >= wordData.words.length) break;
      if (!isAyahStart(w)) continue;
      const result = classifyToken(token, wordData.words[w]);
      if (result.type === 'exact' || result.type === 'letters_ok') {
        return { wordIndex: w, offset, result };
      }
    }
    return null;
  }

  function findLiveMatch(token, wStart) {
    if (wStart >= wordData.words.length) return null;

    const here = classifyToken(token, wordData.words[wStart]);
    if (here.type === 'partial') {
      const bare = stripTashkeel(token);
      const expected = stripTashkeel(wordData.words[wStart].arabic);
      const ratio = expected ? bare.length / expected.length : 0;
      if (bare.length >= 4 || (bare.length >= 3 && ratio >= 0.75)) {
        return { wordIndex: wStart, offset: 0, result: { type: 'letters_ok', error: null } };
      }
      return null;
    }
    if (isHit(here)) return { wordIndex: wStart, offset: 0, result: here };

    const bareTok = stripTashkeel(token);
    const dup = isDuplicateBare(bareTok);
    // Repeated words (e.g. الناس in Nas): next word only, same ayah — no jump to later ayah.
    const maxAhead = dup ? 1 : MAX_LIVE_LOOKAHEAD;
    const startAyah = wordData.words[wStart]?.ayah;
    for (let offset = 1; offset <= maxAhead; offset++) {
      const w = wStart + offset;
      if (w >= wordData.words.length) break;
      const wAyah = wordData.words[w]?.ayah;
      if (dup) {
        if (startAyah != null && wAyah != null && wAyah !== startAyah) continue;
      } else if (startAyah != null && wAyah != null && wAyah > startAyah + 1) break;

      const result = classifyToken(token, wordData.words[w]);
      if (isHit(result)) return { wordIndex: w, offset, result };
    }
    return null;
  }

  function expectedPrompt(cursor) {
    const start = Math.max(0, Number(cursor) || 0);
    return wordData.words.slice(start, start + 8).map((w) => w.arabic).join(' ');
  }

  function recitedPrompt(cursor) {
    const c = Math.max(0, Number(cursor) || 0);
    const window = wordData.words.slice(Math.max(0, c - 2), c + 6).map((w) => stripTashkeel(w.arabic)).join(' ');
    return window;
  }

  function markWord(state, status, error) {
    if (state.status === 'correct') return;
    state.status = status;
    state.error = error || null;
  }

  function markLineSkipped(wordStates, lineNum) {
    for (const id of lineWordIds[lineNum] || []) {
      const st = wordStates[id].status;
      if (st === 'pending' || st === 'current' || st === 'listening') {
        markWord(wordStates[id], 'wrong', 'line_skipped');
      }
    }
  }

  function applyLineSkipRules(wordStates, matchedWordIndex) {
    const matchedLine = wordToLine[matchedWordIndex];
    if (matchedLine === undefined) return;
    for (let line = 0; line < matchedLine; line++) {
      const ids = lineWordIds[line] || [];
      const hasPending = ids.some((id) => {
        const st = wordStates[id].status;
        return st === 'pending' || st === 'current' || st === 'listening';
      });
      if (hasPending) markLineSkipped(wordStates, line);
    }
  }

  function createInitialStates() {
    return wordData.words.map((w) => ({
      id: w.id,
      arabic: w.arabic,
      line: wordToLine[w.id],
      status: 'pending',
      error: null,
    }));
  }

  function defaultScope() {
    return { mode: 'full', line: null };
  }

  function isInScope(wordIndex, scope) {
    if (!scope || scope.mode !== 'ayah' || scope.line === null) return true;
    return wordToLine[wordIndex] === scope.line;
  }

  function firstScopeIndex(scope) {
    if (!scope || scope.mode !== 'ayah' || scope.line === null) return 0;
    const idx = wordData.words.findIndex((w) => w.line === scope.line);
    return idx >= 0 ? idx : 0;
  }

  function lastScopeIndex(scope) {
    if (!scope || scope.mode !== 'ayah' || scope.line === null) return wordData.words.length - 1;
    let last = -1;
    for (let i = 0; i < wordData.words.length; i++) {
      if (wordData.words[i].line === scope.line) last = i;
    }
    return last >= 0 ? last : wordData.words.length - 1;
  }

  function applyScope(wordStates, scope) {
    const s = scope || defaultScope();
    if (s.mode !== 'ayah' || s.line === null) {
      return 0;
    }
    let first = -1;
    for (let i = 0; i < wordStates.length; i++) {
      if (wordStates[i].line !== s.line) {
        wordStates[i].status = 'inactive';
        wordStates[i].error = null;
      } else if (first === -1) {
        first = i;
      }
    }
    if (first >= 0) wordStates[first].status = 'current';
    return first >= 0 ? first : 0;
  }

  function skipInactive(wordStates, from) {
    let w = from;
    while (w < wordStates.length && wordStates[w].status === 'inactive') w++;
    return w;
  }

  function clearTransient(wordStates) {
    for (const s of wordStates) {
      if (s.status === 'inactive') continue;
      if (s.status === 'listening' || s.status === 'current') {
        if (s.status !== 'correct') {
          s.status = 'pending';
          s.error = null;
        }
      }
    }
  }

  function setCurrent(wordStates, cursor) {
    clearTransient(wordStates);
    const w = skipInactive(wordStates, cursor);
    if (w < wordStates.length && wordStates[w].status === 'pending') {
      wordStates[w].status = 'current';
    }
  }

  function computeLineStates(wordStates) {
    const lineStates = {};
    for (const [line, ids] of Object.entries(lineWordIds)) {
      const statuses = ids.map((id) => wordStates[id]?.status || 'pending');
      if (statuses.some((s) => s === 'wrong')) lineStates[line] = 'wrong';
      else if (statuses.every((s) => s === 'correct')) lineStates[line] = 'correct';
      else if (statuses.some((s) => ['correct', 'listening', 'current'].includes(s))) {
        lineStates[line] = 'partial';
      } else lineStates[line] = 'pending';
    }
    return lineStates;
  }

  function glyphStatuses(wordStates, lineStates) {
    return wordData.glyphMap.map((g, index) => {
      if (g.marker) {
        const prevWords = wordData.glyphMap.slice(0, index).flatMap((x) => x.wordIds);
        const allPrevDone = prevWords.every((id) => wordStates[id]?.status === 'correct');
        return {
          index, line: g.line, glyph: g.glyph,
          status: allPrevDone ? 'correct' : 'pending',
          marker: true,
        };
      }
      if (!g.wordIds.length) {
        return {
          index, line: g.line, glyph: g.glyph,
          status: 'pending',
          marker: false,
        };
      }
      const statuses = g.wordIds.map((id) => wordStates[id]?.status || 'pending');
      const errors = g.wordIds.map((id) => wordStates[id]?.error).filter(Boolean);
      let status = 'pending';
      if (statuses.every((s) => s === 'inactive')) status = 'inactive';
      else if (statuses.some((s) => s === 'wrong')) status = 'wrong';
      else if (statuses.some((s) => s === 'listening')) status = 'listening';
      else if (statuses.some((s) => s === 'current')) status = 'current';
      else if (statuses.every((s) => s === 'correct')) status = 'correct';
      else if (statuses.some((s) => s === 'correct')) status = 'partial';
      return {
        index, line: g.line, glyph: g.glyph, status, marker: false,
        wordIds: g.wordIds, error: errors[0] || null,
      };
    });
  }

  function buildResult(wordStates, cursor, transcript, scope) {
    const s = scope || defaultScope();
    const lineStates = computeLineStates(wordStates);
    const inScope = (w) => isInScope(w.id, s);
    const scopeList = wordStates.filter(inScope);
    const correct = scopeList.filter((x) => x.status === 'correct').length;
    const wrong = scopeList.filter((x) => x.status === 'wrong').length;
    const total = scopeList.length || wordStates.length;
    return {
      words: wordStates.map((w) => ({ ...w })),
      glyphs: glyphStatuses(wordStates, lineStates),
      lines: Object.entries(lineStates).map(([line, status]) => ({ line: Number(line), status })),
      progress: {
        correct,
        wrong,
        missed: wordStates.filter((x) => x.error === 'missed').length,
        tashkilErrors: wordStates.filter((x) => x.error === 'tashkeel').length,
        linesSkipped: Object.values(lineStates).filter((st) => st === 'wrong').length,
        total,
      cursor,
      percent: total ? Math.round((correct / total) * 100) : 0,
      scope: s,
      expected: wordData.words[cursor]
        ? {
            id: wordData.words[cursor].id,
            arabic: wordData.words[cursor].arabic,
            next: (wordData.words[cursor].next || []).map((n) => n.arabic || n),
          }
        : null,
    },
      transcript: transcript || '',
    };
  }

  function processFinalToken(live, token) {
    const words = wordData.words;
    const scope = live.scope || defaultScope();
    const last = lastScopeIndex(scope);
    let w = skipInactive(live.wordStates, live.cursor);

    if (w > last) return;

    for (const t of tokenizeRaw(token)) {
      if (w > last) break;

      const bareTok = stripTashkeel(t);
      if (bareTok.length <= 1) continue;

      const match = findMatchForToken(t, w);
      if (!match || !isInScope(match.wordIndex, scope)) {
        if (bareTok.length <= 2) continue;
        if (live.wordStates[w].status !== 'correct' && live.wordStates[w].status !== 'inactive') {
          markWord(live.wordStates[w], 'wrong', 'wrong_word');
        }
        w = skipInactive(live.wordStates, w + 1);
        live.cursor = w;
        continue;
      }

      if (match.offset > 0) {
        for (let skip = w; skip < match.wordIndex; skip++) {
          if (!isInScope(skip, scope)) continue;
          if (live.wordStates[skip].status !== 'correct') {
            markWord(live.wordStates[skip], 'wrong', 'missed');
          }
        }
      }

      if (scope.mode !== 'ayah') {
        applyLineSkipRules(live.wordStates, match.wordIndex);
      }

      const { result } = match;
      if (result.type === 'tashkeel_wrong' || result.type === 'wrong_word') {
        markWord(live.wordStates[match.wordIndex], 'wrong', result.error || 'wrong_word');
      } else {
        live.wordStates[match.wordIndex].status = 'correct';
        live.wordStates[match.wordIndex].error = null;
      }

      w = skipInactive(live.wordStates, match.wordIndex + 1);
      live.cursor = w;
    }
  }

  function applyInterim(live, interim) {
    clearTransient(live.wordStates);
    const scope = live.scope || defaultScope();
    const last = lastScopeIndex(scope);
    let w = skipInactive(live.wordStates, live.cursor);
    if (w > last) return;

    if (!interim || !interim.trim()) {
      setCurrent(live.wordStates, w);
      return;
    }

    const tokens = tokenizeRaw(interim);
    const lastTok = tokens[tokens.length - 1];
    const cls = classifyToken(lastTok, wordData.words[w]);
    if (cls.type === 'partial' || cls.type === 'exact' || cls.type === 'letters_ok') {
      live.wordStates[w].status = 'listening';
      live.wordStates[w].error = null;
      return;
    }
    const near = findMatchForToken(lastTok, w);
    if (near && near.offset === 0) {
      live.wordStates[w].status = 'listening';
      live.wordStates[w].error = null;
      return;
    }
    setCurrent(live.wordStates, w);
  }

  function isReplayEcho(live, tokens, cursor) {
    if (!tokens || tokens.length < 2) return false;
    let j = 0;
    for (const tok of tokens) {
      while (j < cursor && live.wordStates[j].status !== 'correct') j++;
      if (j >= cursor) return false;
      if (!wordMatchesStrict(tok, wordData.words[j]) && !wordMatchesFuzzy(tok, wordData.words[j])) {
        return false;
      }
      j++;
    }
    return true;
  }

  function isAlreadyCorrectEcho(live, token, cursor, chunkTokens) {
    const bare = stripTashkeel(token);
    if (!bare) return false;

    if (cursor < wordData.words.length) {
      const cls = classifyToken(token, wordData.words[cursor]);
      if (isHit(cls) || cls.type === 'partial') return false;
    }

    if (isReplayEcho(live, chunkTokens, cursor)) {
      for (let i = 0; i < cursor; i++) {
        if (live.wordStates[i].status !== 'correct') continue;
        if (wordMatchesStrict(token, wordData.words[i])) return true;
      }
    }

    for (let i = 0; i < cursor; i++) {
      if (live.wordStates[i].status !== 'correct') continue;
      if (wordMatchesStrict(token, wordData.words[i])) {
        let pendingSameAhead = false;
        for (let j = cursor; j < wordData.words.length; j++) {
          if (live.wordStates[j].status === 'inactive') continue;
          if (!wordMatchesStrict(token, wordData.words[j]) && !wordMatchesFuzzy(token, wordData.words[j])) continue;
          if (live.wordStates[j].status !== 'correct') pendingSameAhead = true;
        }
        if (!pendingSameAhead) return true;
      }
    }
    return false;
  }

  function splitGluedToken(token, start) {
    if (start >= wordData.words.length) return [token];
    const bare = stripTashkeel(token);
    if (bare.length < 6) return [token];
    for (let n = 3; n >= 2; n--) {
      if (start + n > wordData.words.length) continue;
      const parts = [];
      let concat = '';
      for (let i = 0; i < n; i++) {
        const b = stripTashkeel(wordData.words[start + i].bare);
        if (b.length < 2) {
          concat = '';
          break;
        }
        parts.push(b);
        concat += b;
      }
      if (concat && bare === concat) return parts;
    }
    const w0 = stripTashkeel(wordData.words[start].bare);
    if (w0.length >= 3 && bare.startsWith(w0) && bare.length - w0.length >= 3) {
      return [w0, bare.slice(w0.length)];
    }
    return [token];
  }

  function explodeChunkTokens(chunkText, cursor) {
    const out = [];
    let idx = Math.max(0, Number(cursor) || 0);
    for (const t of tokenizeRaw(chunkText)) {
      const parts = splitGluedToken(t, idx);
      out.push(...parts);
      idx += parts.length;
    }
    return out;
  }

  function ingestLiveChunk(live, chunkText) {
    const MAX_ACCEPT = wordData.words.length;
    let accepted = 0;
    const scope = live.scope || defaultScope();
    const last = lastScopeIndex(scope);
    const heard = [];

    const tokens = explodeChunkTokens(chunkText, live.cursor);

    for (const t of tokens) {
      if (accepted >= MAX_ACCEPT) break;
      let w = skipInactive(live.wordStates, live.cursor);
      if (w > last) break;

      const bare = stripTashkeel(t);
      if (bare.length <= 1) continue;
      if (!mostlyArabicToken(t)) continue;
      if (isAlreadyCorrectEcho(live, t, w, tokens)) {
        if (hasHarakat(t)) {
          for (let i = w - 1; i >= 0; i--) {
            if (!wordMatchesStrict(t, wordData.words[i])) continue;
            if (vowelsClash(t, wordData.words[i].arabic)) {
              live.wordStates[i].status = 'wrong';
              live.wordStates[i].error = 'tashkeel';
            }
            break;
          }
        }
        continue;
      }

      const found = findLiveMatch(t, w);
      if (!found || found.wordIndex > last || !isInScope(found.wordIndex, scope)) continue;

      if (found.offset > 0) {
        for (let skip = w; skip < found.wordIndex; skip++) {
          if (!isInScope(skip, scope)) continue;
          if (live.wordStates[skip].status !== 'correct') {
            markWord(live.wordStates[skip], 'wrong', 'missed');
          }
        }
      }
      if (scope.mode !== 'ayah') {
        applyLineSkipRules(live.wordStates, found.wordIndex);
      }

      const here = found.result;
      if (here.type === 'tashkeel_wrong' || here.type === 'wrong_word') {
        markWord(live.wordStates[found.wordIndex], 'wrong', here.error || 'wrong_word');
      } else {
        live.wordStates[found.wordIndex].status = 'correct';
        live.wordStates[found.wordIndex].error = null;
      }
      live.cursor = skipInactive(live.wordStates, found.wordIndex + 1);
      live.finals.push(t);
      heard.push(t);
      accepted += 1;
    }

    setCurrent(live.wordStates, live.cursor);
    live.processedFinalCount = live.finals.length;
    const transcript = live.finals.filter(Boolean).join(' ');
    const result = buildResult(live.wordStates, live.cursor, transcript, live.scope);
    result.heardChunk = heard.join(' ');
    return result;
  }

  function createLiveState(scope) {
    const s = scope || defaultScope();
    const wordStates = createInitialStates();
    const cursor = applyScope(wordStates, s);
    if (s.mode !== 'ayah' && wordStates.length) {
      wordStates[0].status = 'current';
    }
    return {
      wordStates,
      cursor: s.mode === 'ayah' ? cursor : 0,
      processedFinalCount: 0,
      finals: [],
      scope: { mode: s.mode, line: s.line },
    };
  }

  function applyLive(live, input) {
    const finals = Array.isArray(input?.finals) ? input.finals.slice() : [];
    const interim = input?.interim || '';

    while (live.processedFinalCount < finals.length) {
      const chunk = finals[live.processedFinalCount];
      live.finals.push(chunk);
      processFinalToken(live, chunk);
      live.processedFinalCount += 1;
    }

    applyInterim(live, interim);

    const transcript = [...live.finals, interim].filter(Boolean).join(' ');
    return buildResult(live.wordStates, live.cursor, transcript, live.scope);
  }

  function resetLive(live) {
    const fresh = createLiveState(live.scope || defaultScope());
    live.wordStates = fresh.wordStates;
    live.cursor = fresh.cursor;
    live.processedFinalCount = 0;
    live.finals = [];
    live.scope = fresh.scope;
    return buildResult(live.wordStates, live.cursor, '', live.scope);
  }

  function matchTranscript(transcript, scope) {
    const live = createLiveState(scope);
    const tokens = tokenizeRaw(transcript);
    if (!tokens.length) {
      return buildResult(live.wordStates, live.cursor, '', live.scope);
    }
    for (const t of tokens) {
      processFinalToken(live, t);
      live.finals.push(t);
      live.processedFinalCount += 1;
    }
    setCurrent(live.wordStates, live.cursor);
    return buildResult(live.wordStates, live.cursor, transcript, live.scope);
  }

  function reset(scope) {
    const live = createLiveState(scope);
    return buildResult(live.wordStates, live.cursor, '', live.scope);
  }

  function snapshotLive(live) {
    const transcript = (live.finals || []).filter(Boolean).join(' ');
    return buildResult(live.wordStates, live.cursor, transcript, live.scope);
  }

  return {
    matchTranscript,
    reset,
    createLiveState,
    applyLive,
    resetLive,
    ingestLiveChunk,
    previewInterim: applyInterim,
    snapshotLive,
    expectedPrompt,
    recitedPrompt,
    wordData,
  };
}

function createSession(opts = {}) {
  const surah = Number(opts.surah) || 1;
  return {
    id: `s_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    surah,
    lastTranscript: '',
    live: null,
  };
}

let _engine = null;
let _engineSurah = 1;
let _resolveEngine = null;

function setEngineResolver(fn) {
  _resolveEngine = fn;
}

function loadDefaultEngine() {
  if (typeof require !== 'undefined') {
    const fs = require('fs');
    const path = require('path');
    const wordData = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'data', 'fatiha-words.json'), 'utf8')
    );
    _engine = buildMatcher(wordData);
    _engineSurah = 1;
    return _engine;
  }
  throw new Error('Matcher engine not initialized');
}

function getEngineForSurah(surah) {
  const id = Number(surah) || 1;
  if (_engine && _engineSurah === id) return _engine;
  if (_resolveEngine) {
    const eng = _resolveEngine(id);
    if (eng) {
      _engine = eng;
      _engineSurah = id;
      return eng;
    }
  }
  if (id === 1 && !_engine) return loadDefaultEngine();
  if (_engine && id === 1) return _engine;
  throw new Error(`No word dataset for surah ${id}`);
}

function getEngine(session) {
  if (session && session.surah) return getEngineForSurah(session.surah);
  if (_engine) return _engine;
  if (typeof window !== 'undefined' && window.__fatihaWordData) {
    _engine = buildMatcher(window.__fatihaWordData);
    _engineSurah = 1;
    return _engine;
  }
  return loadDefaultEngine();
}

function initEngine(wordData, surah = 1) {
  _engine = buildMatcher(wordData);
  _engineSurah = surah;
  if (typeof window !== 'undefined') window.__fatihaWordData = wordData;
  return _engine;
}

function ensureLive(session) {
  const engine = getEngine(session);
  if (!session.live || session._liveSurah !== session.surah) {
    session.live = engine.createLiveState();
    session._liveSurah = session.surah;
  }
  return session.live;
}

function applyTranscript(session, payload) {
  const engine = getEngine(session);
  const live = ensureLive(session);

  if (typeof payload === 'string') {
    session.lastTranscript = payload;
    engine.resetLive(live);
    const tokens = tokenizePayload(payload);
    return { sessionId: session.id, ...engine.applyLive(live, { finals: tokens, interim: '' }) };
  }

  session.lastTranscript = [...(payload.finals || []), payload.interim || ''].filter(Boolean).join(' ');
  return { sessionId: session.id, ...engine.applyLive(live, payload) };
}

function tokenizePayload(text) {
  return text.trim().split(/\s+/).filter(Boolean);
}

function resetSession(session) {
  session.lastTranscript = '';
  const engine = getEngine(session);
  session.live = engine.createLiveState();
  session._liveSurah = session.surah;
  return { sessionId: session.id, surah: session.surah, ...engine.snapshotLive(session.live) };
}

function getSessionState(session) {
  const live = ensureLive(session);
  return {
    sessionId: session.id,
    surah: session.surah,
    ...getEngine(session).snapshotLive(live),
  };
}

function ingestSessionChunk(session, chunkText) {
  const engine = getEngine(session);
  const live = ensureLive(session);
  const result = engine.ingestLiveChunk(live, chunkText || '');
  session.lastTranscript = result.transcript || '';
  return { sessionId: session.id, ...result };
}

function previewSessionInterim(session, chunkText) {
  const engine = getEngine(session);
  const live = ensureLive(session);
  engine.previewInterim(live, chunkText || '');
  const result = engine.snapshotLive(live);
  result.groqChunk = (chunkText || '').trim();
  result.live = true;
  result.final = false;
  return { sessionId: session.id, ...result };
}

function rematchSession(session, transcript) {
  const engine = getEngine(session);
  const scope = session.live?.scope;
  session.live = engine.createLiveState(scope);
  session.lastTranscript = transcript || '';
  const tokens = tokenizePayload(transcript || '');
  return { sessionId: session.id, ...engine.applyLive(session.live, { finals: tokens, interim: '' }) };
}

function getWordData(session) {
  if (session && session.surah) return getEngine(session).wordData;
  return getEngine().wordData;
}

function setSessionSurah(session, surah) {
  const id = Number(surah) || 1;
  if (session.surah === id) return;
  session.surah = id;
  session.live = null;
  session._liveSurah = null;
}

const api = {
  buildMatcher,
  initEngine,
  setEngineResolver,
  getEngineForSurah,
  setSessionSurah,
  createSession,
  applyTranscript,
  resetSession,
  rematchSession,
  ingestSessionChunk,
  previewSessionInterim,
  getSessionState,
  getWordData,
  expectedPrompt: (cursor, session) => getEngine(session).expectedPrompt(cursor),
  recitedPrompt: (cursor, session) => getEngine(session).recitedPrompt(cursor),
  matchTranscript: (t, scope, session) => getEngine(session).matchTranscript(t, scope),
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}

if (typeof window !== 'undefined') {
  window.FatihaMatcherCore = api;
}
