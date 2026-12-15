#!/usr/bin/env python3
"""Build db/quran.sqlite from api.quran.com (verses, tajweed HTML, words with QCF v2/v4 glyph codes)."""
import json, sqlite3, sys, time, urllib.request, os
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'db', 'quran.sqlite')
B = 'https://api.quran.com/api/v4'
def get(u):
    for i in range(5):
        try:
            req = urllib.request.Request(u, headers={'User-Agent': 'tarteel-api-builder'})
            return json.load(urllib.request.urlopen(req, timeout=60))
        except Exception as e:
            print('retry', u, e); time.sleep(2 + i * 2)
    raise SystemExit('failed ' + u)
if os.path.exists(OUT): os.remove(OUT)
db = sqlite3.connect(OUT)
db.executescript('''
CREATE TABLE surahs (id INTEGER PRIMARY KEY, name_simple TEXT, name_arabic TEXT, name_complex TEXT, translated_name TEXT,
  revelation_place TEXT, revelation_order INTEGER, verses_count INTEGER, bismillah_pre INTEGER, page_start INTEGER, page_end INTEGER);
CREATE TABLE verses (verse_key TEXT PRIMARY KEY, surah INTEGER NOT NULL, ayah INTEGER NOT NULL, page INTEGER, juz INTEGER, hizb INTEGER,
  text_uthmani TEXT, text_uthmani_tajweed TEXT);
CREATE INDEX verses_surah ON verses(surah, ayah);
CREATE INDEX verses_page ON verses(page);
CREATE TABLE words (surah INTEGER NOT NULL, ayah INTEGER NOT NULL, position INTEGER NOT NULL, char_type TEXT, text_uthmani TEXT,
  code_v2 TEXT, page INTEGER, line INTEGER, translation_en TEXT, transliteration_en TEXT, audio_url TEXT, PRIMARY KEY (surah, ayah, position));
CREATE INDEX words_page ON words(page, line);
''')
chs = get(B + '/chapters')['chapters']
for c in chs:
    db.execute('INSERT INTO surahs VALUES (?,?,?,?,?,?,?,?,?,?,?)', (c['id'], c['name_simple'], c['name_arabic'], c['name_complex'],
        c['translated_name']['name'], c['revelation_place'], c['revelation_order'], c['verses_count'], int(c['bismillah_pre']), c['pages'][0], c['pages'][1]))
nv = nw = 0
for c in chs:
    n = c['id']
    d = get(f"{B}/verses/by_chapter/{n}?words=true&word_fields=code_v2,text_uthmani,page_number,line_number,position,char_type_name&fields=text_uthmani,text_uthmani_tajweed&per_page=300&page=1")
    assert d['pagination']['total_records'] == len(d['verses']), n
    for v in d['verses']:
        db.execute('INSERT INTO verses VALUES (?,?,?,?,?,?,?,?)', (v['verse_key'], n, v['verse_number'], v['page_number'], v['juz_number'], v['hizb_number'],
            (v.get('text_uthmani') or '').strip(), v.get('text_uthmani_tajweed')))
        nv += 1
        for w in v['words']:
            db.execute('INSERT INTO words VALUES (?,?,?,?,?,?,?,?,?,?,?)', (n, v['verse_number'], w['position'], w['char_type_name'], w.get('text_uthmani'),
                w.get('code_v2'), w.get('page_number'), w.get('line_number'), (w.get('translation') or {}).get('text'), (w.get('transliteration') or {}).get('text'), w.get('audio_url')))
            nw += 1
    print(n, len(d['verses']), flush=True)
    time.sleep(0.25)
db.commit()
print('verses', nv, 'words', nw)
