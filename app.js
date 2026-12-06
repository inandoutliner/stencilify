/* Stencilify: Bewertungsseite. Nutzt stencil-core.js (window.Stencil). */
{
  const S = window.Stencil;
  const RATE = [...'BREKMNAkaegmrs8'];
  const ALL = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'];
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS = { get(k, d) { try { const v = localStorage.getItem('stencilify.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('stencilify.' + k, JSON.stringify(v)); } catch (e) {} } };

  const st = {
    fonts: [], font: null, loaded: new Map(), glyphs: new Map(), votes: [], W: S.DEFAULT_WEIGHTS.slice(),
    cap: LS.get('cap', 25), slit: LS.get('slit', 0.4), db: null, cur: null, shown: [], from: 'queue', view: 'rate', lastView: 'rate',
  };
  function toast(t) { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), 2200); }

  // ---------- Speicher: Claude-Datenbank des Artefakts, sonst nur dieses Gerät ----------
  async function initStore() {
    st.votes = LS.get('votes', []);
    let db = null;
    try { if (window.claude && window.claude.use) db = await window.claude.use('db'); } catch (e) { db = null; }
    if (!db) { setMode(); return; }
    try {
      const snap = await db.collection('votes').orderBy('t').limit(1000).get();
      let docs = snap.docs.map((d) => d.data()).filter(Boolean);
      while (docs.length && docs.length % 1000 === 0) { // weitere Seiten
        const more = await db.collection('votes').where('t', '>', docs[docs.length - 1].t).orderBy('t').limit(1000).get();
        if (!more.size) break; docs = docs.concat(more.docs.map((d) => d.data()));
      }
      st.db = db;
      // Bewertungen, die nur auf dem Gerät liegen (z. B. vor dem Verbinden), nachtragen
      const have = new Set(docs.map((v) => v.id)), local = st.votes.filter((v) => !have.has(v.id));
      for (const v of local) { try { await db.collection('votes').doc(v.id).set(v); docs.push(v); } catch (e) {} }
      st.votes = docs.sort((a, b) => a.t - b.t);
      LS.set('votes', st.votes);
    } catch (e) { st.db = null; }
    setMode();
    relearn(); if (st.from === 'queue' && st.view === 'rate') nextGlyph(); fillSelect(); render();
  }
  function setMode() {
    $('s-mode').textContent = st.db
      ? `Bewertungen werden in der Datenbank dieser Seite gespeichert (${st.votes.length}). Claude kann sie direkt lesen.`
      : `Bewertungen liegen nur auf diesem Gerät (${st.votes.length}). Bitte ab und zu unten „Bewertungen kopieren“ und an Claude schicken.`;
  }
  async function saveVote(v) {
    st.votes.push(v); LS.set('votes', st.votes);
    if (st.db) { try { await st.db.collection('votes').doc(v.id).set(v); } catch (e) { toast('Nicht in der Datenbank gespeichert, nur auf dem Gerät'); } }
    setMode();
  }
  async function dropVote(v) {
    st.votes = st.votes.filter((x) => x !== v); LS.set('votes', st.votes);
    if (st.db) { try { await st.db.collection('votes').doc(v.id).delete(); } catch (e) {} }
    setMode();
  }
  const relearn = () => { st.W = S.learn(st.votes); };

  // ---------- Schriften ----------
  async function loadFonts() {
    const r = await fetch('fonts/fonts.json'); const j = await r.json();
    st.fonts = j.fonts.map((f) => Object.assign({}, f));
    for (const u of await idbAll()) st.fonts.push({ id: u.id, name: u.name, art: 'Eigene', buf: u.buf });
    fillSelect();
  }
  function fillSelect() {
    const sel = $('font'); sel.textContent = '';
    for (const f of st.fonts) {
      const o = document.createElement('option'); o.value = f.id;
      const n = st.votes.filter((v) => v.font === f.id && v.from !== 'overview').length;
      o.textContent = `${f.name} · ${f.art} · ${Math.min(n, RATE.length)}/${RATE.length}`; sel.appendChild(o);
    }
    if (st.font) sel.value = st.font.id;
  }
  async function getFont(meta) {
    if (st.loaded.has(meta.id)) return st.loaded.get(meta.id);
    const buf = meta.buf || await (await fetch(meta.file)).arrayBuffer();
    const font = opentype.parse(buf); st.loaded.set(meta.id, font); return font;
  }
  const wUnits = (font) => S.slitUnits(font, { capMM: st.cap, slitMM: st.slit });
  function glyph(meta, font, ch) {
    const w = wUnits(font), key = meta.id + '|' + ch + '|' + Math.round(w);
    if (!st.glyphs.has(key)) st.glyphs.set(key, S.glyphOf(font, ch, w));
    return st.glyphs.get(key);
  }
  async function setFont(id) {
    const meta = st.fonts.find((f) => f.id === id) || st.fonts[0];
    $('r-info').textContent = 'Lade ' + meta.name + ' …';
    const font = await getFont(meta);
    st.font = { id: meta.id, meta, font }; LS.set('font', meta.id); $('font').value = meta.id;
  }

  // Eigene Schriften im Browser behalten (IndexedDB)
  function idb() { return new Promise((res) => { try { const r = indexedDB.open('stencilify', 1); r.onupgradeneeded = () => r.result.createObjectStore('fonts', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); } }); }
  async function idbAll() { const d = await idb(); if (!d) return []; return new Promise((res) => { try { const q = d.transaction('fonts').objectStore('fonts').getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); } catch (e) { res([]); } }); }
  async function idbPut(o) { const d = await idb(); if (!d) return; try { d.transaction('fonts', 'readwrite').objectStore('fonts').put(o); } catch (e) {} }
  $('upload').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const buf = await file.arrayBuffer(), font = opentype.parse(buf);
      const name = (font.names.fullName && (font.names.fullName.en || Object.values(font.names.fullName)[0])) || file.name;
      const id = 'eigen-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const meta = { id, name, art: 'Eigene', buf };
      st.fonts = st.fonts.filter((f) => f.id !== id); st.fonts.push(meta); st.loaded.delete(id);
      await idbPut({ id, name, buf }); fillSelect(); await setFont(id); st.from = 'queue'; nextGlyph(); render();
      toast(name + ' hinzugefügt');
    } catch (err) { toast('Diese Datei kann ich nicht lesen'); }
    e.target.value = '';
  });

  // ---------- Zeichnen eines Buchstabens als SVG ----------
  function glyphSVG(g, cuts, opts = {}) {
    const w = g.w, pad = 0.1 * Math.max(g.gw, g.h), sz = Math.max(g.gw, g.h) + 2 * pad;
    const vb = `${g.x0 + g.gw / 2 - sz / 2} ${g.y0 + g.h / 2 - sz / 2} ${sz} ${sz}`;
    const res = S.applyCuts(g.polys, cuts, w);
    const P = (polys) => polys.map((q) => 'M' + q.map((p) => p.X + ' ' + p.Y).join('L') + 'Z').join('');
    // Schlitze etwas breiter zeigen, damit man sie auf dem Handy sieht
    const show = cuts.map((s) => S.slitPoly(s, Math.max(w, sz / 140)));
    return `<svg viewBox="${vb}" ${opts.id ? 'id="' + opts.id + '"' : ''} preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d="${P(res)}" fill="currentColor" fill-rule="evenodd"/><path d="${P(show)}" fill="var(--cut)"/>${opts.extra || ''}</svg>`;
  }

  // ---------- Bewerten ----------
  // Deine letzte Wahl für diesen Buchstaben (gilt in Übersicht und Text vor dem Automatik-Vorschlag)
  const ownCuts = (fid, ch) => { for (let i = st.votes.length - 1; i >= 0; i--) { const v = st.votes[i]; if (v.font === fid && v.ch === ch && v.chosen) return v.chosen.cuts; } return null; };
  const rated = (fid, ch) => st.votes.some((v) => v.font === fid && v.ch === ch);
  function nextGlyph() {
    // zuerst die aktuelle Schrift fertig, dann die nächste
    const order = [st.font.id].concat(st.fonts.map((f) => f.id).filter((id) => id !== st.font.id));
    for (const fid of order) { const ch = RATE.find((c) => !rated(fid, c)); if (ch) { st.cur = { fid, ch }; return; } }
    st.cur = null;
  }
  async function renderRate() {
    const box = $('r-cards');
    if (!st.cur) { box.innerHTML = '<p>Alle Buchstaben aller Schriften sind bewertet. Danke! Schau in die Übersicht.</p>'; $('r-ch').textContent = '✓'; return; }
    if (st.cur.fid !== st.font.id) await setFont(st.cur.fid);
    const { meta, font } = st.font, g = glyph(meta, font, st.cur.ch);
    const all = S.candidates(g, st.W); st.all = all;
    st.shown = S.pick(all, 4, 2);
    const n = RATE.filter((c) => rated(meta.id, c)).length, tot = st.fonts.length * RATE.length, done = st.votes.filter((v) => v.from !== 'overview').length;
    $('r-ch').textContent = st.cur.ch;
    $('r-info').textContent = `${meta.name}: ${n} von ${RATE.length} · gesamt ${done} von ${tot}` + (st.from === 'overview' ? ' · Nacharbeit' : '');
    $('r-bar').style.width = Math.min(100, 100 * done / tot) + '%';
    box.innerHTML = st.shown.map((p, i) => `<div class="card" role="button" tabindex="0" data-i="${i}" aria-label="Vorschlag ${'ABCD'[i]}">${glyphSVG(g, p.cuts)}<div class="lab"><span>${'ABCD'[i]}</span>${p.slanted ? '<span class="tag">schräg</span>' : ''}<span>${p.cuts.length} Schnitt${p.cuts.length === 1 ? '' : 'e'}</span></div></div>`).join('');
    $('r-undo').disabled = !st.votes.length;
  }
  const strip = (p) => ({ cuts: p.cuts, f: p.f.map((x) => Math.round(x * 1000) / 1000), src: p.src });
  async function vote(chosen, how) {
    const { meta } = st.font, g = glyph(meta, st.font.font, st.cur.ch);
    const v = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), t: Date.now(), v: S.VERSION, font: meta.id, ch: st.cur.ch, from: st.from, how,
      capMM: st.cap, slitMM: st.slit, w: Math.round(g.w), shown: st.shown.map(strip), chosen: strip(chosen) };
    st.W = S.learnStep(st.W, v.chosen.f, v.shown.filter((s) => !S.samePlan(s.cuts, v.chosen.cuts)).map((s) => s.f));
    await saveVote(v); fillSelect();
    if (st.from === 'overview') { st.from = 'queue'; show('over'); return; }
    nextGlyph(); renderRate();
  }
  $('r-cards').addEventListener('click', (e) => { const c = e.target.closest('.card'); if (!c) return; c.classList.add('picked'); const p = st.shown[+c.dataset.i]; setTimeout(() => vote(p, 'gewählt'), 120); });
  $('r-cards').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.card')) { e.preventDefault(); e.target.click(); } });
  $('r-none').addEventListener('click', () => { if (!st.cur) return; const p = st.all.find((q) => !q.cuts.length) || { cuts: [], f: S.features(glyph(st.font.meta, st.font.font, st.cur.ch), []), src: 'leer' }; vote(p, 'kein Schnitt'); });
  $('r-skip').addEventListener('click', () => {
    if (!st.cur) return;
    if (st.from === 'overview') { st.from = 'queue'; show('over'); return; }
    const i = RATE.indexOf(st.cur.ch), rest = RATE.slice(i + 1).concat(RATE.slice(0, i)).find((c) => !rated(st.cur.fid, c));
    if (rest && rest !== st.cur.ch) { st.cur = { fid: st.cur.fid, ch: rest }; renderRate(); }
  });
  $('r-undo').addEventListener('click', async () => {
    const v = st.votes[st.votes.length - 1]; if (!v) return;
    await dropVote(v); relearn(); st.from = 'queue';
    if (v.font !== st.font.id) await setFont(v.font);
    st.cur = { fid: v.font, ch: v.ch }; fillSelect(); renderRate(); toast('Zurückgenommen: ' + v.ch);
  });

  // ---------- Selbst zeichnen und fein verschieben ----------
  let lines = [], drag = null, sel = -1, zoom = false;
  const dGlyph = () => glyph(st.font.meta, st.font.font, st.cur.ch);
  const mmUnits = () => S.capHeight(st.font.font) / st.cap; // Polygon-Einheiten pro mm
  $('r-draw').addEventListener('click', () => { if (!st.cur) return; lines = (ownCuts(st.cur.fid, st.cur.ch) || []).map((c) => c.slice()); sel = lines.length - 1; zoom = false; show('drawing'); drawStart(); drawRender(); });
  function drawStart() {
    const box = $('d-start');
    box.innerHTML = '<span class="muted" style="align-self:center">Start:</span>' + st.shown.map((p, i) => `<button class="btn chip" data-i="${i}">${'ABCD'[i]}</button>`).join('') + '<button class="btn chip" data-i="-1">leer</button>';
  }
  $('d-start').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (!b) return; const i = +b.dataset.i; lines = i < 0 ? [] : st.shown[i].cuts.map((s) => s.slice()); sel = lines.length ? 0 : -1; drawRender(); });
  function drawRender() {
    const g = dGlyph(), svg = $('d-svg'), w = g.w;
    $('d-ch').textContent = st.cur.ch;
    const cuts = lines.concat(drag && drag.seg ? [drag.seg] : []);
    const res = S.applyCuts(g.polys, cuts, w);
    const P = (polys) => polys.map((q) => 'M' + q.map((p) => p.X + ' ' + p.Y).join('L') + 'Z').join('');
    let pad = 0.1 * Math.max(g.gw, g.h), sz = Math.max(g.gw, g.h) + 2 * pad, cx = g.x0 + g.gw / 2, cy = g.y0 + g.h / 2;
    if (zoom && lines[sel]) { const s = lines[sel]; cx = (s[0] + s[2]) / 2; cy = (s[1] + s[3]) / 2; sz = Math.max(Math.abs(s[3] - s[1]) * 0.6, 0.25 * S.EM, 14 * w); }
    svg.setAttribute('viewBox', `${cx - sz / 2} ${cy - sz / 2} ${sz} ${sz}`);
    const slits = cuts.map((s, i) => `<path d="${P([S.slitPoly(s, w)])}" fill="var(--cut)" ${i === sel ? 'stroke="var(--sel)" stroke-width="' + sz / 160 + '"' : 'opacity=".85"'}/>`).join('');
    svg.innerHTML = `<path d="${P(res)}" fill="currentColor" fill-rule="evenodd"/>${slits}`;
    $('d-pos').textContent = lines[sel] ? `Linie ${sel + 1} von ${lines.length} gewählt · Schritt 0,05 mm` : lines.length ? 'Linie antippen, um sie zu wählen' : '';
    $('d-save').disabled = !lines.length; $('d-undo').disabled = !lines.length;
    for (const b of document.querySelectorAll('.nudge .btn')) b.disabled = !lines[sel] && b.id !== 'd-zoom';
    $('d-zoom').setAttribute('aria-pressed', String(zoom)); $('d-zoom').textContent = zoom ? 'Ganzer Buchstabe' : 'Lupe';
  }
  function pt(e) { const svg = $('d-svg'), p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const r = p.matrixTransform(svg.getScreenCTM().inverse()); return [r.x, r.y]; }
  function nearest([x, y]) {
    let bi = -1, bd = Infinity;
    lines.forEach((s, i) => { const dx = s[2] - s[0], dy = s[3] - s[1], L = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / L)), d = Math.hypot(x - s[0] - t * dx, y - s[1] - t * dy); if (d < bd) { bd = d; bi = i; } });
    return bd < 0.06 * S.EM ? bi : -1;
  }
  $('d-svg').addEventListener('pointerdown', (e) => { e.preventDefault(); $('d-svg').setPointerCapture(e.pointerId); drag = { a: pt(e), seg: null }; });
  $('d-svg').addEventListener('pointermove', (e) => {
    if (!drag) return; let [x, y] = pt(e); const [ax, ay] = drag.a;
    if (Math.abs(x - ax) < 0.12 * Math.abs(y - ay)) x = ax; // fast senkrecht: senkrecht
    drag.seg = [ax, ay, x, y].map(Math.round); drawRender();
  });
  $('d-svg').addEventListener('pointerup', () => {
    if (drag && drag.seg && Math.hypot(drag.seg[2] - drag.seg[0], drag.seg[3] - drag.seg[1]) > 0.03 * S.EM) {
      const s = drag.seg; lines.push(s[1] <= s[3] ? s : [s[2], s[3], s[0], s[1]]); sel = lines.length - 1;
    } else if (drag) { const i = nearest(drag.a); if (i >= 0) sel = i; }
    drag = null; drawRender();
  });
  document.querySelector('.nudge').addEventListener('click', (e) => {
    const b = e.target.closest('[data-n]'); if (!b || !lines[sel]) return;
    const d = Math.round(+b.dataset.n * 0.05 * mmUnits()), s = lines[sel];
    lines[sel] = [s[0] + d, s[1], s[2] + d, s[3]]; drawRender();
  });
  $('d-snap').addEventListener('click', () => { if (!lines[sel]) return; lines[sel] = S.snapToEdge(dGlyph(), lines[sel]); drawRender(); toast('Schlitzkante an die Strichkante gelegt'); });
  $('d-zoom').addEventListener('click', () => { zoom = !zoom; drawRender(); });
  $('d-del').addEventListener('click', () => { if (!lines[sel]) return; lines.splice(sel, 1); sel = lines.length - 1; drawRender(); });
  $('d-undo').addEventListener('click', () => { lines.pop(); sel = lines.length - 1; drawRender(); });
  $('d-cancel').addEventListener('click', () => show('rate'));
  $('d-save').addEventListener('click', () => {
    const f = S.features(dGlyph(), lines);
    show('rate'); vote({ cuts: lines.slice(), f, src: 'gezeichnet' }, 'gezeichnet');
  });

  // ---------- Übersicht ----------
  let ovJob = 0;
  async function renderOver() {
    const job = ++ovJob, { meta, font } = st.font, box = $('o-grid');
    box.innerHTML = ALL.map((ch) => `<div class="card${rated(meta.id, ch) ? ' done' : ''}" role="button" tabindex="0" data-ch="${esc(ch)}" aria-label="${esc(ch)} nacharbeiten"><svg></svg></div>`).join('');
    for (let i = 0; i < ALL.length; i++) {
      if (job !== ovJob) return;
      const ch = ALL[i], g = glyph(meta, font, ch), el = box.children[i];
      if (!g.polys.length) { el.style.visibility = 'hidden'; continue; }
      el.innerHTML = glyphSVG(g, ownCuts(meta.id, ch) || S.best(g, st.W).cuts);
      if (i % 6 === 5) await new Promise((r) => setTimeout(r, 0));
    }
  }
  $('o-grid').addEventListener('click', (e) => { const c = e.target.closest('.card'); if (!c) return; st.cur = { fid: st.font.id, ch: c.dataset.ch }; st.from = 'overview'; show('rate'); });

  // ---------- Text und Export ----------
  let lastText = null;
  function makeText() {
    const font = st.font.font, cap = +$('t-cap').value || 25, slit = +$('t-slit').value || 0.4;
    const r = S.stencilText(font, $('t-text').value || ' ', { capMM: cap, slitMM: slit, override: (ch) => ownCuts(st.font.id, ch) }, st.W);
    lastText = r;
    $('t-info').textContent = r.polys.length ? `${r.width.toFixed(1)} × ${r.height.toFixed(1)} mm, Schrift ${st.font.meta.name}` : 'Kein Umriss';
    $('t-prev').innerHTML = r.polys.length ? S.toSVG(r).replace(/^<\?xml[^>]*>\s*/, '').replace(/width="[^"]*mm" height="[^"]*mm"/, '').replace('fill="#000"', 'fill="currentColor"') : '';
  }
  function dl(name, text, type) {
    try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); }
    catch (e) { toast('Herunterladen geht hier nicht, bitte kopieren'); }
  }
  async function copy(text, what) { try { await navigator.clipboard.writeText(text); toast(what + ' kopiert'); } catch (e) { toast('Kopieren nicht erlaubt'); } }
  const fname = (ext) => ($('t-text').value || 'stencil').replace(/[^\wäöüÄÖÜß-]+/g, '_').slice(0, 40) + '-' + st.font.meta.id + '.' + ext;
  $('t-go').addEventListener('click', makeText);
  $('t-svg').addEventListener('click', () => { makeText(); if (lastText && lastText.polys.length) dl(fname('svg'), S.toSVG(lastText), 'image/svg+xml'); });
  $('t-dxf').addEventListener('click', () => { makeText(); if (lastText && lastText.polys.length) dl(fname('dxf'), S.toDXF(lastText), 'application/dxf'); });
  $('t-copy').addEventListener('click', () => { makeText(); if (lastText && lastText.polys.length) copy(S.toSVG(lastText), 'SVG'); });

  // ---------- Daten ----------
  function renderData() {
    setMode(); $('s-cap').value = st.cap; $('s-slit').value = st.slit;
    $('s-w').innerHTML = S.FEATURES.map((f, i) => `<tr><td>${esc(f[2])}</td><td class="n">${f[1]}</td><td class="n">${st.W[i].toFixed(2)}</td></tr>`).join('');
  }
  const exportJSON = () => JSON.stringify({ app: 'stencilify', version: S.VERSION, features: S.FEATURES.map((f) => f[0]), weights: st.W, votes: st.votes });
  $('s-copy').addEventListener('click', () => copy(exportJSON(), 'Bewertungen'));
  $('s-dl').addEventListener('click', () => dl('stencilify-bewertungen.json', exportJSON(), 'application/json'));
  $('s-import').addEventListener('click', async () => {
    try {
      const j = JSON.parse($('s-in').value), have = new Set(st.votes.map((v) => v.id)); let n = 0;
      for (const v of j.votes || []) if (v && v.id && !have.has(v.id)) { await saveVote(v); n++; }
      st.votes.sort((a, b) => a.t - b.t); relearn(); renderData(); fillSelect(); toast(n + ' Bewertungen eingelesen');
    } catch (e) { toast('Das ist kein gültiges JSON'); }
  });
  const setSize = () => { st.cap = +$('s-cap').value || 25; st.slit = +$('s-slit').value || 0.4; LS.set('cap', st.cap); LS.set('slit', st.slit); };
  $('s-cap').addEventListener('change', setSize); $('s-slit').addEventListener('change', setSize);

  // ---------- Ansichten ----------
  function show(v) {
    st.lastView = st.view; st.view = v;
    if (st.lastView !== v) window.scrollTo(0, 0);
    for (const s of document.querySelectorAll('.view')) s.classList.toggle('on', s.id === 'v-' + v);
    for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', String(b.dataset.v === v || (v === 'drawing' && b.dataset.v === 'rate')));
    render();
  }
  function render() {
    if (!st.font) return;
    if (st.view === 'rate') renderRate(); else if (st.view === 'over') renderOver(); else if (st.view === 'data') renderData(); else if (st.view === 'text') makeText();
  }
  for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => { if (b.dataset.v === 'rate' && st.from === 'overview') st.from = 'queue'; if (b.dataset.v === 'rate' && !st.cur) nextGlyph(); show(b.dataset.v); });
  $('font').addEventListener('change', async (e) => { await setFont(e.target.value); st.from = 'queue'; nextGlyph(); render(); });

  (async () => {
    try {
      await loadFonts(); relearn();
      await setFont(LS.get('font', st.fonts[0].id));
      nextGlyph(); render();
      initStore();
    } catch (e) { $('r-info').textContent = 'Fehler beim Laden: ' + e.message; }
  })();
}
