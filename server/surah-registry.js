const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WORDS_DIR = path.join(ROOT, 'data', 'words');
const SURAH_DIR = path.join(ROOT, 'data', 'surahs');
const LEGACY_FATIHA = path.join(ROOT, 'data', 'fatiha-words.json');

const MAX_CACHED_ENGINES = 4;
const engineCache = new Map();
const { buildMatcher } = require('../shared/matcher-core');

function pad3(n) {
  return String(n).padStart(3, '0');
}

function wordsPath(surah) {
  const id = pad3(surah);
  if (surah === 1 && fs.existsSync(LEGACY_FATIHA)) return LEGACY_FATIHA;
  const p = path.join(WORDS_DIR, `${id}.json`);
  if (fs.existsSync(p)) return p;
  return null;
}

function mushafPath(surah) {
  const p = path.join(SURAH_DIR, `${pad3(surah)}.json`);
  return fs.existsSync(p) ? p : null;
}

function loadWordData(surah) {
  const surahNum = Number(surah) || 1;
  const file = wordsPath(surahNum);
  if (!file) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadMushaf(surah) {
  const surahNum = Number(surah) || 1;
  const file = mushafPath(surahNum);
  if (!file) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function getEngineForSurah(surah) {
  const id = Number(surah) || 1;
  if (engineCache.has(id)) {
    const hit = engineCache.get(id);
    engineCache.delete(id);
    engineCache.set(id, hit);
    return hit;
  }
  const wordData = loadWordData(id);
  if (!wordData) return null;
  const engine = buildMatcher(wordData);
  engineCache.set(id, engine);
  while (engineCache.size > MAX_CACHED_ENGINES) {
    const first = engineCache.keys().next().value;
    engineCache.delete(first);
  }
  return engine;
}

function listCatalog() {
  const surahs = [];
  for (let i = 1; i <= 114; i++) {
    const wp = wordsPath(i);
    const mp = mushafPath(i);
    let wordCount = 0;
    let ayahCount = 0;
    let name = null;
    let nameArabic = null;
    if (wp) {
      try {
        const d = JSON.parse(fs.readFileSync(wp, 'utf8'));
        wordCount = d.spokenWordCount || d.words?.length || 0;
        ayahCount = d.ayahCount || 0;
        name = d.name || d.name_simple || null;
        nameArabic = d.name_arabic || null;
      } catch (_) {}
    }
    surahs.push({
      surah: i,
      name,
      name_arabic: nameArabic,
      hasWords: Boolean(wp),
      hasMushaf: Boolean(mp),
      wordCount,
      ayahCount,
      recitationReady: Boolean(wp),
    });
  }
  return surahs;
}

module.exports = {
  pad3,
  loadWordData,
  loadMushaf,
  getEngineForSurah,
  listCatalog,
  wordsPath,
  mushafPath,
};
