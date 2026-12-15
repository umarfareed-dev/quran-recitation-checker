const FatihaMatcher = (() => {
  let engine = null;
  let live = null;
  let scope = { mode: 'full', line: null };

  async function load() {
    if (typeof FatihaMatcherCore === 'undefined') {
      throw new Error('FatihaMatcherCore missing — page refresh (Ctrl+Shift+R)');
    }
    const res = await fetch('/data/fatiha-words.json');
    if (!res.ok) throw new Error('Word data load fail — server check karo');
    const data = await res.json();
    engine = FatihaMatcherCore.initEngine(data);
    live = engine.createLiveState(scope);
    return data;
  }

  function setScope(newScope) {
    scope = {
      mode: newScope?.mode === 'ayah' ? 'ayah' : 'full',
      line: newScope?.mode === 'ayah' ? Number(newScope.line) : null,
    };
    if (engine) live = engine.createLiveState(scope);
  }

  function getScope() {
    return { ...scope };
  }

  function matchLive(finals, interim) {
    if (!engine || !live) throw new Error('Matcher not loaded');
    return engine.applyLive(live, { finals: finals || [], interim: interim || '' });
  }

  function match(transcript) {
    if (!engine) throw new Error('Matcher not loaded');
    return engine.matchTranscript(transcript, scope);
  }

  function reset() {
    if (!engine) throw new Error('Matcher not loaded');
    live = engine.createLiveState(scope);
    return engine.applyLive(live, { finals: [], interim: '' });
  }

  function hydrate(finals) {
    if (!engine) throw new Error('Matcher not loaded');
    live = engine.createLiveState(scope);
    const tokens = (finals || []).filter(Boolean);
    return engine.applyLive(live, { finals: tokens, interim: '' });
  }

  return { load, match, matchLive, reset, hydrate, setScope, getScope };
})();

if (typeof window !== 'undefined') window.FatihaMatcher = FatihaMatcher;
