/* Stencilify-Kern: plant Entgitter-Stege (feine Schlitze) für jeden Buchstaben einer Schrift.
 *
 * Ablauf pro Buchstabe:
 *   1. Umriss holen (opentype.js), in Polygone umrechnen (Einheiten: 1 em = 10000).
 *   2. Flächen finden: Löcher (innere Konturen) und Buchten (konvexe Hülle minus Umriss).
 *   3. Kandidaten erzeugen: der Regel-Plan (Regeln aus stencil-regeln.md) und viele Varianten
 *      (andere Stellen, ein Schnitt weniger, schräge Schnitte).
 *   4. Jeder Kandidat bekommt Merkmale (Loch nicht gehalten, Strich zu dünn, Serife abgetrennt …).
 *      Kosten = Summe Gewicht × Merkmal. Der billigste Kandidat gewinnt.
 *   5. Bewertungen (welcher Kandidat ist der beste) verschieben die Gewichte (paarweises Lernen).
 *
 * Läuft im Browser (window.Stencil, braucht window.ClipperLib) und in Node (require('./stencil-core')).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('clipper-lib'));
  else root.Stencil = factory(root.ClipperLib);
})(typeof self !== 'undefined' ? self : this, function (CL) {
  'use strict';
  const VERSION = 1; // Version der Merkmale: ändert sich, wenn FEATURES sich ändern
  const EM = 10000;

  // ---------- Merkmale und Startgewichte ----------
  // Jedes Merkmal ist eine Zahl ≥ 0, größer = schlechter. Die Startgewichte bilden die abgestimmten Regeln nach.
  const FEATURES = [
    ['holeLoose', 20, 'Loch hängt nirgends am Gitter'],
    ['holeOneSide', 8, 'Loch nur oben oder nur unten gehalten'],
    ['thin', 3, 'Strich dünner als 3 Schlitzbreiten'],
    ['serifOff', 6, 'kleines Stück (Serife) abgetrennt'],
    ['inkCut', 1, 'durchschnittene Strichlänge'],
    ['cuts', 0.6, 'Anzahl Schnitte'],
    ['lines', 1, 'mehr als eine Flucht'],
    ['slant', 2.5, 'schräge Schnitte'],
    ['archOpen', 4, 'Bogen (n, m, u) ohne Schnitt'],
    ['tipOpen', 3, 'Spitze (V, W, A) ohne Schnitt'],
    ['sideOpen', 2, 'seitliche Bucht (E, C, S) ohne Schnitt'],
    ['flatCut', 3, 'Schnitt in flacher Bucht (H, A unten)'],
    ['stemUpper', 3, 'Großbuchstabe: Abstand vom Stamm'],
    ['centerUpper', 0.5, 'Großbuchstabe: Abstand von der Mitte der Fläche'],
    ['stemLower', 0.5, 'Klein/Ziffer: Abstand vom Stamm'],
    ['centerLower', 2, 'Klein/Ziffer: Abstand von der Mitte der Fläche'],
    ['offAxis', 0.5, 'Abstand von der Buchstabenmitte'],
    ['notRule', 3, 'weicht vom Regel-Plan ab'],
    // ab hier neu (8.12.2026); ältere Bewertungen haben diese Werte nicht und zählen dort mit 0
    ['radial', 1, 'Stege einzeln aus dem Innenteil (abstrahlend)'],
  ];
  const FIDX = Object.fromEntries(FEATURES.map((f, i) => [f[0], i]));
  const DEFAULT_WEIGHTS = FEATURES.map((f) => f[1]);

  // ---------- Geometrie-Grundlagen ----------
  const BB = new WeakMap();
  function bbox(q) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of q) { if (p.X < x0) x0 = p.X; if (p.X > x1) x1 = p.X; if (p.Y < y0) y0 = p.Y; if (p.Y > y1) y1 = p.Y; } return { x0, y0, x1, y1 }; }
  function bb(q) { let b = BB.get(q); if (!b) BB.set(q, b = bbox(q)); return b; }
  function bboxAll(polys) { return bbox([].concat(...polys)); }
  // Schnittpunkte einer Linie mit allen Kanten. axis 0: senkrechte Linie x = c (Werte = y); axis 1: waagrechte Linie y = c (Werte = x).
  function hits(polys, axis, c) {
    const out = [];
    for (const q of polys) { const b = bb(q); if (axis ? c < b.y0 || c > b.y1 : c < b.x0 || c > b.x1) continue;
      for (let i = 0, n = q.length; i < n; i++) {
        const a = q[i], d = q[(i + 1) % n];
        const ac = axis ? a.Y : a.X, dc = axis ? d.Y : d.X, av = axis ? a.X : a.Y, dv = axis ? d.X : d.Y;
        if ((ac <= c && dc > c) || (dc <= c && ac > c)) out.push(av + (c - ac) / (dc - ac) * (dv - av));
      } }
    return out.sort((p, q) => p - q);
  }
  const inPoly = (q, x, y) => CL.Clipper.PointInPolygon({ X: x, Y: y }, q) === 1;
  const depth = (polys, x, y) => { let d = 0; for (const q of polys) { const b = bb(q); if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) continue; if (CL.Clipper.PointInPolygon({ X: x, Y: y }, q) === 1) d++; } return d; };
  const area = (q) => Math.abs(CL.Clipper.Area(q));
  const segDist = (px, py, a, b) => { const dx = b.X - a.X, dy = b.Y - a.Y, L = dx * dx + dy * dy || 1; let t = ((px - a.X) * dx + (py - a.Y) * dy) / L; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - (a.X + t * dx), py - (a.Y + t * dy)); };
  function hull(pts) {
    const p = pts.map((q) => [q.X, q.Y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1)).map(([X, Y]) => ({ X, Y }));
  }
  const rotP = (q, c, s) => q.map((p) => ({ X: Math.round(p.X * c - p.Y * s), Y: Math.round(p.X * s + p.Y * c) }));

  // ---------- Umriss aus opentype.js ----------
  function flatten(cmds) {
    const out = []; let poly = null, x = 0, y = 0, sx = 0, sy = 0;
    const seg = (len) => Math.max(2, Math.min(24, Math.ceil(len / 12)));
    for (const c of cmds) {
      if (c.type === 'M') { if (poly && poly.length > 2) out.push(poly); poly = [[c.x, c.y]]; x = sx = c.x; y = sy = c.y; }
      else if (!poly) continue;
      else if (c.type === 'L') { poly.push([c.x, c.y]); x = c.x; y = c.y; }
      else if (c.type === 'Q') { const n = seg(Math.hypot(c.x1 - x, c.y1 - y) + Math.hypot(c.x - c.x1, c.y - c.y1)); for (let i = 1; i <= n; i++) { const t = i / n, u = 1 - t; poly.push([u * u * x + 2 * u * t * c.x1 + t * t * c.x, u * u * y + 2 * u * t * c.y1 + t * t * c.y]); } x = c.x; y = c.y; }
      else if (c.type === 'C') { const n = seg(Math.hypot(c.x1 - x, c.y1 - y) + Math.hypot(c.x2 - c.x1, c.y2 - c.y1) + Math.hypot(c.x - c.x2, c.y - c.y2)); for (let i = 1; i <= n; i++) { const t = i / n, u = 1 - t; poly.push([u * u * u * x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x, u * u * u * y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y]); } x = c.x; y = c.y; }
      else if (c.type === 'Z') { if (poly && poly.length > 2) out.push(poly); poly = null; x = sx; y = sy; }
    }
    if (poly && poly.length > 2) out.push(poly);
    return out;
  }
  // Polygone aus opentype-Pfadbefehlen (Pfad bei Schriftgröße 1000), vereinigt (nonzero) und bereinigt
  function polysFromCommands(cmds) {
    const paths = flatten(cmds).map((pl) => pl.map(([a, b]) => ({ X: Math.round(a * 10), Y: Math.round(b * 10) })));
    const cl = new CL.Clipper(); cl.AddPaths(paths, CL.PolyType.ptSubject, true);
    const sol = new CL.Paths();
    cl.Execute(CL.ClipType.ctUnion, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return CL.Clipper.CleanPolygons(sol, 1.5).filter((q) => q.length > 2);
  }
  // Höhe der Großbuchstaben in Polygon-Einheiten
  function capHeight(font) {
    const os2 = font.tables && font.tables.os2;
    let h = os2 && os2.sCapHeight > 0 ? os2.sCapHeight / font.unitsPerEm * EM : 0;
    if (!h) { const p = polysFromCommands(font.charToGlyph('H').getPath(0, 0, 1000).commands); if (p.length) { const b = bboxAll(p); h = b.y1 - b.y0; } }
    return h || 0.7 * EM;
  }
  // Schlitzbreite in Polygon-Einheiten: Schlitz (mm) im Verhältnis zur Höhe der Großbuchstaben (mm)
  function slitUnits(font, opts) { return (opts.slitMM || 0.4) / (opts.capMM || 25) * capHeight(font); }
  // Ein Buchstabe als Objekt für planGlyph/candidates. w = Schlitzbreite.
  function glyphOf(font, ch, w) {
    const polys = polysFromCommands(font.charToGlyph(ch).getPath(0, 0, 1000).commands);
    const g = makeGlyph(polys, ch, w), a = fontSlant(font);
    if (Math.abs(a) > 4) g.slant = Math.tan(a * Math.PI / 180);
    return g;
  }
  // Neigung einer Schreibschrift (Pacifico, Lobster …) in Grad, aus den langen, fast senkrechten Kanten einiger Buchstaben (gewichteter Median).
  // Jonathans Zeichnungen (9.12.2026): bei solchen Schriften laufen die Schnitte entlang der Schriftneigung.
  const SLANT = new WeakMap();
  function fontSlant(font) {
    if (SLANT.has(font)) return SLANT.get(font);
    const A = [];
    for (const ch of 'lIhdbkHEBDLPT') for (const q of polysFromCommands(font.charToGlyph(ch).getPath(0, 0, 1000).commands)) for (let i = 0; i < q.length; i++) {
      const a = q[i], c = q[(i + 1) % q.length], dx = c.X - a.X, dy = c.Y - a.Y, L = Math.hypot(dx, dy);
      if (L < 1 || Math.abs(dx) > 0.6 * Math.abs(dy)) continue;
      let ang = Math.atan2(dx, dy) * 180 / Math.PI; if (ang > 90) ang -= 180; if (ang < -90) ang += 180; A.push([ang, L]);
    }
    A.sort((p, q) => p[0] - q[0]);
    const tot = A.reduce((t, a) => t + a[1], 0); let acc = 0, r = 0;
    for (const a of A) { acc += a[1]; if (acc >= tot / 2) { r = a[0]; break; } }
    SLANT.set(font, r); return r;
  }
  // Geneigte Schrift: aufgerichtete Kopie (x' = x − y·t); Schnitte hin und zurück
  const shearSeg = (s, t) => [Math.round(s[0] - s[1] * t), s[1], Math.round(s[2] - s[3] * t), s[3]];
  function upright(g) {
    if (!g.up) { const t = g.slant; g.up = makeGlyph(g.polys.map((q) => q.map((p) => ({ X: Math.round(p.X - p.Y * t), Y: p.Y }))), g.ch, g.w); }
    return g.up;
  }
  function makeGlyph(polys, ch, w) {
    const g = { ch, polys, w };
    if (polys.length) { const b = bboxAll(polys); Object.assign(g, b, { h: b.y1 - b.y0, gw: b.x1 - b.x0 }); }
    return g;
  }

  // ---------- Schnitte verfolgen (aus dem Mat Filler, PR 9) ----------
  // Senkrechter Schnitt bei x durch eine Fläche (region) von G: nach oben und unten durch alle Striche bis außerhalb der Hülle.
  // side (Schnitt am Stamm): Serifen-Schutz, ein kurzes Strichende (Serife) beendet den Schnitt. Zu dünne Striche (< 3 w) sind hier erlaubt,
  // werden aber als Merkmal „thin“ bewertet; unter 1,2 w fällt der Schnitt weg.
  function cut(g, x, region, w, side, minArm) {
    const hq = hits([region], 0, x); if (hq.length < 2) return null;
    let y = null; for (let i = 0; i + 1 < hq.length; i += 2) { const m = (hq[i] + hq[i + 1]) / 2; if (depth(g.polys, x, m) % 2 === 0) { y = m; break; } }
    if (y === null) return null;
    const all = hits(g.polys, 0, x), ends = [];
    for (const s of [-1, 1]) {
      const h = all.map((t) => (t - y) * s).filter((t) => t > 0.5).sort((p, q) => p - q);
      let prev = 0, end = null, ink = 0, airW = 0;
      for (const t of h) {
        const m = y + s * (prev + t) / 2, d = depth(g.polys, x, m);
        if (d % 2) {
          const th = t - prev;
          if (side) {
            let over = 0;
            for (const f of [0.15, 0.3, 0.5, 0.7, 0.85]) { const yy = y + s * (prev + f * th), hx = hits(g.polys, 1, yy);
              for (let i = 0; i + 1 < hx.length; i += 2) if (hx[i] <= x && hx[i + 1] >= x) over = Math.max(over, side > 0 ? hx[i + 1] - x : x - hx[i]); }
            const ext = side > 0 ? g.x1 - x : x - g.x0;
            if (over < Math.max(minArm || 1.5 * th, 0.4 * airW, 0.5 * ext)) { end = prev; break; }
          }
          if (th < 1.2 * w || th > 0.5 * EM) return null;
          ink += th;
        } else {
          if (prev > 0 && !inPoly(g.H, x, m)) { end = prev; break; }
          if (side) {
            const hx = hits(g.polys, 1, m).concat(hits([g.H], 1, m)).filter((v) => (v - x) * side > 0).map((v) => (v - x) * side);
            airW = hx.length ? Math.min(...hx) : 0;
          }
        }
        prev = t;
      }
      ends.push({ end: end === null ? prev : end, ink });
    }
    if (!ends[0].ink && !ends[1].ink) return null;
    return { x, top: y - ends[0].end, bot: y + ends[1].end, both: ends[0].ink > 0 && ends[1].ink > 0 };
  }
  function cutW(g, x, region, w, side, minArm) {
    const c = cut(g, x, region, w, side, minArm); if (!c) return null;
    const t0 = c.top, b0 = c.bot;
    for (const o of [-w / 2, w / 2]) { const e = cut(g, x + o, region, w, side, minArm); if (!e) return null; c.top = Math.max(Math.min(c.top, e.top), t0 - 3 * w); c.bot = Math.min(Math.max(c.bot, e.bot), b0 + 3 * w); c.both = c.both && e.both; }
    return c;
  }
  function near(g, x, region, w, both) {
    for (const d of [0, 1, -1, 2, -2, 3, -3, 5, -5]) { const c = cutW(g, x + d * 0.012 * EM, region, w); if (c && (!both || c.both)) return c; }
    return null;
  }
  function stem(q, H, mouth, dep, g) {
    const b = bbox(q), hgt = b.y1 - b.y0; let best = null;
    for (let i = 0; i < q.length; i++) {
      const a = q[i], c = q[(i + 1) % q.length], L = Math.abs(c.Y - a.Y);
      if (Math.abs(c.X - a.X) > 0.03 * L || L < Math.max(0.2 * hgt, 0.06 * EM)) continue;
      const x = (a.X + c.X) / 2, my = (a.Y + c.Y) / 2;
      if (H && H.some((h, k) => segDist(x, my, h, H[(k + 1) % H.length]) < 3)) continue;
      const k = mouth ? Math.max(segDist(a.X, a.Y, mouth[0], mouth[1]), segDist(c.X, c.Y, mouth[0], mouth[1])) : L;
      if (mouth && k < 0.85 * dep) continue;
      const d = 0.02 * EM, side = inPoly(q, x + d, my) ? 1 : inPoly(q, x - d, my) ? -1 : 0;
      if (side && g) {
        const xs = x - side * 0.015 * EM, h = hits(g.polys, 0, xs); let run = 0;
        for (let i = 0; i + 1 < h.length; i++) if (h[i] <= my && h[i + 1] >= my && depth(g.polys, xs, (h[i] + h[i + 1]) / 2) % 2) run = h[i + 1] - h[i];
        if (run < 0.4 * g.h) continue;
      }
      if (side && (!best || k > best.k)) best = { x, side, k, my };
    }
    return best;
  }
  // bündig: Schlitzkante liegt genau an der Stammkante (Mitte eine halbe Schlitzbreite daneben, plus winzige Zugabe)
  const atStem = (st, w) => st.x + st.side * (w / 2 + 4);

  // Buchten: Hülle minus Außenkontur, mit Mündung, Tiefe und Form
  function bays(o) {
    const c = new CL.Clipper(); c.AddPath(o.H, CL.PolyType.ptSubject, true); c.AddPath(o.q, CL.PolyType.ptClip, true);
    const pk = new CL.Paths(); c.Execute(CL.ClipType.ctDifference, pk, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    const out = [];
    for (const P of pk) {
      if (area(P) < (0.06 * EM) ** 2) continue;
      let mouth = null, mL = 0;
      const onH = (p) => o.H.some((h, k) => segDist(p.X, p.Y, h, o.H[(k + 1) % o.H.length]) < 3);
      for (let i = 0; i < P.length; i++) {
        const a = P[i], b = P[(i + 1) % P.length], L = Math.hypot(b.X - a.X, b.Y - a.Y);
        if (L > mL && onH(a) && onH(b) && onH({ X: (a.X + b.X) / 2, Y: (a.Y + b.Y) / 2 })) { mL = L; mouth = [a, b]; }
      }
      if (!mouth) continue;
      let dep = 0; P.forEach((p) => { dep = Math.max(dep, segDist(p.X, p.Y, mouth[0], mouth[1])); });
      if (dep < 0.12 * EM) continue;
      const deep = P.filter((p) => segDist(p.X, p.Y, mouth[0], mouth[1]) >= 0.88 * dep);
      const ux = (mouth[1].X - mouth[0].X) / mL, uy = (mouth[1].Y - mouth[0].Y) / mL, pr = deep.map((p) => p.X * ux + p.Y * uy);
      const spread = Math.max(...pr) - Math.min(...pr);
      const ord = deep.map((p, i) => [pr[i], p]).sort((a, b) => a[0] - b[0]), groups = [[ord[0]]];
      for (let i = 1; i < ord.length; i++) { if (ord[i][0] - ord[i - 1][0] > 0.25 * mL) groups.push([]); groups[groups.length - 1].push(ord[i]); }
      let tips = null;
      if (groups.length > 1) {
        const cs = groups.map((gr) => gr.reduce((s, e) => s + e[0], 0) / gr.length), sep = cs.slice(1).every((c, i) =>
          P.some((p) => { const t = p.X * ux + p.Y * uy; return t > cs[i] && t < c && segDist(p.X, p.Y, mouth[0], mouth[1]) < 0.6 * dep; }));
        if (sep) tips = groups.map((gr) => gr.reduce((s, e) => s + e[1].X, 0) / gr.length);
      }
      let flat = false; const horiz = Math.abs(uy) < 0.35 * Math.abs(ux);
      if (horiz) for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; if (Math.abs(b.Y - a.Y) < 0.03 * Math.abs(b.X - a.X) && Math.abs(b.X - a.X) >= 0.4 * mL && segDist(a.X, a.Y, mouth[0], mouth[1]) >= 0.85 * dep) flat = true; }
      const tipX = deep.reduce((s, p) => s + p.X, 0) / deep.length;
      const pbx = bbox(P), horizEdge = P.some((p, i) => { const n = P[(i + 1) % P.length]; return Math.abs(n.Y - p.Y) < 0.03 * Math.abs(n.X - p.X) && Math.abs(n.X - p.X) >= 0.4 * (pbx.x1 - pbx.x0) && !(onH(p) && onH(n)); });
      out.push({ P, H: o.H, mouth, mL, dep, horiz, tips, tip: spread < 0.25 * mL, acute: spread < 0.25 * mL && !horizEdge, flat, tipX, midX: (mouth[0].X + mouth[1].X) / 2 });
    }
    return out;
  }
  // Art einer Bucht für die Merkmale
  const bayKind = (B) => (B.horiz && B.flat ? 'flat' : B.tips || B.acute || (B.tip && !B.horiz) ? 'tip' : B.horiz ? 'arch' : 'side');

  // Alle Flächen eines Buchstabens (Löcher und Buchten) mit Stamm, Mitte usw.
  function analyze(g) {
    if (g._an) return g._an;
    const polys = g.polys, w = g.w;
    const outers = polys.filter((q) => CL.Clipper.Orientation(q)).map((q) => ({ q, H: hull(q), A: area(q) }));
    const upper = !!(g.ch && g.ch !== g.ch.toLowerCase());
    const gx = (g.x0 + g.x1) / 2;
    const holes = polys.filter((q) => !CL.Clipper.Orientation(q) && area(q) >= (0.05 * EM) ** 2).sort((p, q) => area(q) - area(p));
    const regions = [];
    for (const q of holes) {
      const o = outers.filter((u) => CL.Clipper.PointInPolygon(q[0], u.q) !== 0).sort((a, b) => a.A - b.A)[0]; if (!o) continue;
      const G = { polys, H: o.H, h: g.h, x0: g.x0, x1: g.x1 }, b = bbox(q);
      let x0 = b.x0, x1 = b.x1;
      for (const r of holes) { const c = bbox(r); if (r !== q && c.x0 < x1 && c.x1 > x0 && Math.min(x1, c.x1) - Math.max(x0, c.x0) > 4 * w) { x0 = Math.max(x0, c.x0); x1 = Math.min(x1, c.x1); } }
      regions.push({ type: 'hole', kind: 'hole', P: q, G, b, center: (x0 + x1) / 2, st: stem(q, null, null, 0, G) });
    }
    for (const o of outers) for (const B of bays(o)) {
      const G = { polys, H: o.H, h: g.h, x0: g.x0, x1: g.x1 }, b = bbox(B.P), kind = bayKind(B);
      const center = kind === 'arch' ? B.midX : kind === 'tip' ? B.tipX : (gx > b.x0 + 2 * w && gx < b.x1 - 2 * w ? gx : (b.x0 + b.x1) / 2);
      regions.push({ type: 'bay', kind, B, P: B.P, G, b, center, st: stem(B.P, o.H, B.mouth, B.dep, G), dep: B.dep });
    }
    return (g._an = { outers, upper, gx, regions });
  }

  // ---------- Regel-Plan (mit Jonathan abgestimmt, 4.12.2026; siehe stencil-regeln.md) ----------
  function rulePlan(g) {
    const w = g.w, out = [];
    if (!g.polys.length) return out;
    const base = (g.ch || '').normalize('NFD')[0] || '', ROUND = 'CcGSs'.includes(base), POINTED = 'AVWXYZvwxyzkKMN'.includes(base);
    const polys = g.polys, upper = !!(g.ch && g.ch !== g.ch.toLowerCase());
    const outers = analyze(g).outers;
    const covered = (q) => out.some((s) => { const h = hits([q], 0, s.x); for (let i = 0; i + 1 < h.length; i += 2) if (h[i] < s.bot + 0.02 * EM && h[i + 1] > s.top - 0.02 * EM) return true; return false; });
    const add = (c) => { if (c) out.push(c); return !!c; };
    if ('HTI'.includes(base) && base) return out;
    const gx = (g.x0 + g.x1) / 2, gh = g.h;
    const holes = polys.filter((q) => !CL.Clipper.Orientation(q) && area(q) >= (0.05 * EM) ** 2).sort((p, q) => area(q) - area(p));
    for (const q of holes) {
      if (covered(q)) continue;
      const o = outers.filter((u) => CL.Clipper.PointInPolygon(q[0], u.q) !== 0).sort((a, b) => a.A - b.A)[0]; if (!o) continue;
      const G = { polys, H: o.H, h: gh, x0: g.x0, x1: g.x1 }, b = bbox(q);
      const st = upper ? stem(q, null, null, 0, G) : null;
      if (st && add(cutW(G, atStem(st, w), q, w, st.side, 0.4 * (b.x1 - b.x0)))) continue;
      let x0 = b.x0, x1 = b.x1;
      for (const r of holes) { const c = bbox(r); if (r !== q && c.x0 < x1 && c.x1 > x0 && Math.min(x1, c.x1) - Math.max(x0, c.x0) > 4 * w) { x0 = Math.max(x0, c.x0); x1 = Math.min(x1, c.x1); } }
      add(near(G, (x0 + x1) / 2, q, w)) || add(near(G, (b.x0 + b.x1) / 2, q, w));
    }
    function corner(G, B, st) {
      const hy = hits(G.polys, 1, st.my), xi = st.x - st.side * 10;
      const hh = hits([G.H], 1, st.my), hb = hits([B.P], 1, st.my), bw = hb.length > 1 ? hb[hb.length - 1] - hb[0] : 0;
      for (let i = 0; i + 1 < hy.length; i += 2) if (hy[i] <= xi && hy[i + 1] >= xi && hh.length > 1) {
        const air = st.side > 0 ? hy[i] - hh[0] : hh[hh.length - 1] - hy[i + 1]; if (air > 0.5 * bw) return null; }
      const pb = bbox(B.P), x = atStem(st, w), c = cutW(G, x, B.P, w, st.side, 0.4 * (pb.x1 - pb.x0));
      const yb = hits([B.P], 0, x);
      return c && yb.length > 1 && c.bot > yb[1] + 3 * w ? c : null;
    }
    const all = []; for (const o of outers) for (const B of bays(o)) all.push([o, B]);
    all.sort((a, b) => b[1].horiz - a[1].horiz);
    for (const [o, B] of all) {
      const G = { polys, H: o.H, h: gh, x0: g.x0, x1: g.x1 };
      if (B.horiz && B.flat) continue;
      if (B.tips && POINTED) { for (const tx of B.tips) if (!out.some((c) => Math.abs(c.x - tx) < 0.1 * EM)) add(near(G, tx + ((bbox(B.P).x0 + bbox(B.P).x1) / 2 >= tx ? 1 : -1) * w, B.P, w)); continue; }
      if (covered(B.P)) continue;
      if (out.length && B.dep < 0.35 * gh) continue;
      if (B.horiz && !POINTED) { if (B.dep >= 0.35 * gh) add(near(G, B.midX, B.P, w)); continue; }
      if (B.horiz && POINTED && !B.acute) { add(near(G, B.tipX, B.P, w)); continue; }
      const st = stem(B.P, o.H, B.mouth, B.dep, G);
      if (B.acute && (out.some((c) => Math.abs(c.x - B.tipX) < 0.15 * EM) || (!B.horiz && out.length))) continue;
      if (B.acute) {
        if (st && Math.abs(st.x - B.tipX) < 0.08 * EM) {
          if (!B.horiz) { add(corner(G, B, st)); continue; }
          const pb = bbox(B.P); if (add(cutW(G, atStem(st, w), B.P, w, st.side, 0.4 * (pb.x1 - pb.x0)))) continue;
        }
        const pb = bbox(B.P), dir = (pb.x0 + pb.x1) / 2 >= B.tipX ? 1 : -1;
        add(cutW(G, B.tipX + dir * w, B.P, w)) || add(cutW(G, B.tipX + dir * 2 * w, B.P, w)); continue;
      }
      if (st && !ROUND) { if (!out.length) add(corner(G, B, st)); continue; }
      if (B.horiz || out.length) continue;
      const pb = bbox(B.P), x = gx > pb.x0 + 2 * w && gx < pb.x1 - 2 * w ? gx : (pb.x0 + pb.x1) / 2;
      add(near(G, x, B.P, w, true)) || add(near(G, (pb.x0 + pb.x1) / 2, B.P, w, true));
    }
    return out.map(toSeg);
  }

  // Ein Schnitt ist eine Strecke [x1, y1, x2, y2] (Mittellinie des Schlitzes). Senkrechte Schnitte: x1 = x2.
  const toSeg = (c) => [Math.round(c.x), Math.round(c.top), Math.round(c.x), Math.round(c.bot)];
  const isSlant = (s) => Math.abs(s[2] - s[0]) > 0.02 * Math.abs(s[3] - s[1]) + 2;

  // ---------- Kandidaten erzeugen ----------
  // Schräger Schnitt: Buchstabe um den Winkel drehen, dort senkrecht schneiden, zurückdrehen.
  function slantOption(g, R, deg) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const polys = g.polys.map((q) => rotP(q, c, s)), H = rotP(R.G.H, c, s), P = rotP(R.P, c, s);
    const b = bboxAll(polys), G = { polys, H, h: b.y1 - b.y0, x0: b.x0, x1: b.x1 };
    const pb = bbox(P), k = near(G, (pb.x0 + pb.x1) / 2, P, g.w, R.type === 'hole');
    if (!k) return null;
    // zurückdrehen (um -a)
    const back = (x, y) => [Math.round(x * c + y * s), Math.round(-x * s + y * c)];
    return [...back(k.x, k.top), ...back(k.x, k.bot)];
  }
  function regionOptions(g, R) {
    const w = g.w, opts = [], b = R.b, G = R.G;
    const push = (c, tag) => { if (c) opts.push({ seg: toSeg(c), tag }); };
    if (R.st) { const pb = b; push(cutW(G, atStem(R.st, w), R.P, w, R.st.side, 0.4 * (pb.x1 - pb.x0)), 'stem'); }
    push(near(G, R.center, R.P, w, R.type === 'hole'), 'center');
    if (R.kind === 'tip' && R.B) { const dir = (b.x0 + b.x1) / 2 >= R.B.tipX ? 1 : -1; push(cutW(G, R.B.tipX + dir * w, R.P, w), 'tip'); }
    for (const f of [0.25, 0.75]) push(near(G, b.x0 + f * (b.x1 - b.x0), R.P, w, R.type === 'hole'), 'f' + f);
    if (R.type === 'bay' || R.type === 'hole') push(near(G, (g.x0 + g.x1) / 2, R.P, w, R.type === 'hole'), 'axis');
    for (const deg of [-22, 22]) { const s = slantOption(g, R, deg); if (s) opts.push({ seg: s, tag: 'slant' }); }
    // doppelte entfernen
    const uniq = [];
    for (const o of opts) if (!uniq.some((u) => sameSeg(u.seg, o.seg))) uniq.push(o);
    return uniq;
  }
  const sameSeg = (a, b) => Math.abs(a[0] - b[0]) < 0.012 * EM && Math.abs(a[2] - b[2]) < 0.012 * EM && Math.abs(a[1] - b[1]) < 0.05 * EM && Math.abs(a[3] - b[3]) < 0.05 * EM;
  const samePlan = (A, B) => A.length === B.length && A.every((a) => B.some((b) => sameSeg(a, b)));

  // ---------- Strecke durch den Buchstaben verfolgen ----------
  // Liefert die Abschnitte entlang der Strecke: Schrift (ink) oder Luft (Loch-Index, Bucht-Index oder draußen).
  function trace(g, seg) {
    // um eine Schlitzbreite verlängert (wie der Schlitz selbst), damit die Enden sicher draußen liegen
    const an = analyze(g), L0 = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]) || 1, ex0 = (seg[2] - seg[0]) / L0 * g.w, ey0 = (seg[3] - seg[1]) / L0 * g.w;
    const ax = seg[0] - ex0, ay = seg[1] - ey0, bx = seg[2] + ex0, by = seg[3] + ey0, dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
    const ts = [0, 1];
    for (const q of g.polys) for (let i = 0, n = q.length; i < n; i++) {
      const p = q[i], r = q[(i + 1) % n], ex = r.X - p.X, ey = r.Y - p.Y, den = dx * ey - dy * ex;
      if (!den) continue;
      const t = ((p.X - ax) * ey - (p.Y - ay) * ex) / den, u = ((p.X - ax) * dy - (p.Y - ay) * dx) / den;
      if (t > 0 && t < 1 && u >= 0 && u < 1) ts.push(t);
    }
    ts.sort((a, b) => a - b);
    const parts = [];
    for (let i = 0; i + 1 < ts.length; i++) {
      const t0 = ts[i], t1 = ts[i + 1]; if (t1 - t0 < 1e-6) continue;
      const tm = (t0 + t1) / 2, x = ax + dx * tm, y = ay + dy * tm, d = depth(g.polys, x, y);
      const p = { t0, t1, len: (t1 - t0) * L, ink: d % 2 === 1, hole: -1, bay: -1, ym: y };
      if (!p.ink) {
        an.regions.forEach((R, k) => { if (p.hole < 0 && p.bay < 0 && inPoly(R.P, x, y)) { if (R.type === 'hole') p.hole = k; else p.bay = k; } });
      }
      const last = parts[parts.length - 1];
      if (last && last.ink === p.ink && last.hole === p.hole && last.bay === p.bay) { last.t1 = t1; last.len += p.len; } else parts.push(p);
    }
    return parts;
  }

  // ---------- Schnitte anwenden ----------
  function slitPoly(s, w) {
    const [ax, ay, bx, by] = s, L = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / L, uy = (by - ay) / L, nx = -uy * w / 2, ny = ux * w / 2, e = 0.6 * w;
    const p0 = [ax - ux * e, ay - uy * e], p1 = [bx + ux * e, by + uy * e];
    return [[p0[0] + nx, p0[1] + ny], [p1[0] + nx, p1[1] + ny], [p1[0] - nx, p1[1] - ny], [p0[0] - nx, p0[1] - ny]].map(([X, Y]) => ({ X: Math.round(X), Y: Math.round(Y) }));
  }
  function applyCuts(polys, cuts, w) {
    if (!cuts.length) return polys;
    const c = new CL.Clipper(); c.AddPaths(polys, CL.PolyType.ptSubject, true); c.AddPaths(cuts.map((s) => slitPoly(s, w)), CL.PolyType.ptClip, true);
    const out = new CL.Paths(); c.Execute(CL.ClipType.ctDifference, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return CL.Clipper.CleanPolygons(out, 1.5).filter((q) => q.length > 2);
  }
  // Außenkonturen (Stücke) mit Fläche
  function pieces(polys) { return polys.filter((q) => CL.Clipper.Orientation(q)).map(area); }

  // ---------- Merkmale eines Plans ----------
  function features(g, cuts) {
    if (g.slant) return features(upright(g), cuts.map((c) => shearSeg(c, g.slant)));
    const f = new Array(FEATURES.length).fill(0);
    if (!g.polys.length) return f;
    const an = analyze(g), w = g.w, gh = g.h || EM, gw = g.gw || EM;
    const traces = cuts.map((s) => trace(g, s));
    // Löcher: Graph Loch ↔ Loch/draußen über Stege
    const holeIdx = an.regions.map((R, k) => (R.type === 'hole' ? k : -1)).filter((k) => k >= 0);
    const adj = new Map(holeIdx.map((k) => [k, []])), dirs = new Map(holeIdx.map((k) => [k, new Set()]));
    traces.forEach((parts, ci) => {
      const s = cuts[ci], down = s[3] >= s[1];
      const air = parts.filter((p) => !p.ink);
      for (let i = 0; i + 1 < air.length; i++) {
        const A = air[i], B = air[i + 1];
        const between = parts.filter((p) => p.ink && p.t0 >= A.t1 - 1e-9 && p.t1 <= B.t0 + 1e-9);
        if (!between.length) continue;
        const na = A.hole >= 0 ? A.hole : 'out', nb = B.hole >= 0 ? B.hole : 'out';
        if (na === nb) continue;
        // A liegt vor B entlang der Strecke. Ist die Strecke nach unten gerichtet, geht es von A aus nach unten.
        if (na !== 'out') { adj.get(na).push(nb); dirs.get(na).add(down ? 'd' : 'u'); }
        if (nb !== 'out') { adj.get(nb).push(na); dirs.get(nb).add(down ? 'u' : 'd'); }
      }
    });
    for (const k of holeIdx) {
      const seen = new Set([k]), st = [k]; let ok = false;
      while (st.length) { const n = st.pop(); for (const m of adj.get(n)) { if (m === 'out') ok = true; else if (!seen.has(m)) { seen.add(m); st.push(m); } } }
      if (!ok) f[FIDX.holeLoose]++; else if (dirs.get(k).size < 2) f[FIDX.holeOneSide]++;
    }
    // Striche
    let inkLen = 0;
    for (const parts of traces) for (const p of parts) if (p.ink) { inkLen += p.len; if (p.len < 3 * w) f[FIDX.thin] += 3 * w / p.len - 1; }
    f[FIDX.inkCut] = inkLen / gh;
    f[FIDX.cuts] = cuts.length;
    // Fluchten: Schnitte auf einer Linie zählen einmal
    const lines = [];
    for (const s of cuts) { const xm = (s[0] + s[2]) / 2, sl = (s[2] - s[0]) / ((s[3] - s[1]) || 1); if (!lines.some((l) => Math.abs(l[0] - xm) < 0.02 * EM && Math.abs(l[1] - sl) < 0.05)) lines.push([xm, sl]); }
    f[FIDX.lines] = Math.max(0, lines.length - 1);
    for (const s of cuts) if (isSlant(s)) f[FIDX.slant] += 1 + Math.abs(Math.atan2(s[2] - s[0], s[3] - s[1])) * 180 / Math.PI / 30;
    // Serife abgetrennt: neue kleine Stücke
    if (cuts.length) {
      const before = pieces(g.polys), tot = before.reduce((a, b) => a + b, 0) || 1, after = pieces(applyCuts(g.polys, cuts, w));
      const small = (arr) => arr.filter((a) => a < 0.04 * tot).length;
      f[FIDX.serifOff] = Math.max(0, small(after) - small(before));
    }
    // Buchten und Lage der Schnitte
    const servesHole = traces.map((parts) => parts.some((p) => p.hole >= 0));
    an.regions.forEach((R, k) => {
      let hit = null;
      traces.forEach((parts, ci) => {
        if (R.kind === 'flat' && servesHole[ci]) return; // Schnitt für ein Loch (R, P) endet in der flachen Bucht: kein Fehler
        parts.forEach((p, i) => { if (!p.ink && (p.bay === k || p.hole === k) && ((parts[i - 1] && parts[i - 1].ink) || (parts[i + 1] && parts[i + 1].ink))) { const s = cuts[ci], x = s[0] + (s[2] - s[0]) * ((p.t0 + p.t1) / 2); if (!hit || Math.abs(x - R.center) < Math.abs(hit - R.center)) hit = x; } });
      });
      if (R.type === 'bay') {
        if (hit === null) {
          const big = Math.min(1, (R.dep || 0) / (0.35 * gh));
          if (R.kind === 'arch') f[FIDX.archOpen] += big; else if (R.kind === 'tip') f[FIDX.tipOpen] += big; else if (R.kind === 'side') f[FIDX.sideOpen] += big;
        } else if (R.kind === 'flat') f[FIDX.flatCut]++;
      }
      if (hit !== null && R.kind !== 'flat') {
        const rw = Math.max(R.b.x1 - R.b.x0, 4 * w);
        if (R.st) f[an.upper ? FIDX.stemUpper : FIDX.stemLower] += Math.min(1, Math.max(0, Math.abs(hit - atStem(R.st, w)) - w) / rw);
        f[an.upper ? FIDX.centerUpper : FIDX.centerLower] += Math.min(1, Math.abs(hit - R.center) / rw);
      }
    });
    for (const s of cuts) f[FIDX.offAxis] += Math.abs((s[0] + s[2]) / 2 - an.gx) / gw;
    return f;
  }
  const cost = (f, W) => W.reduce((s, w, i) => s + (f[i] || 0) * w, 0);

  // ---------- Zusätzliche Varianten (Jonathans Zeichnungen, 8.12.2026) ----------
  // Schnitt auf die Strecke kürzen, die wirklich Schrift durchtrennt (plus Rand), damit er nicht durch Luft läuft
  function trimSeg(g, seg) {
    const parts = trace(g, seg), ink = parts.filter((p) => p.ink); if (!ink.length) return seg;
    const L0 = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]) || 1, ux = (seg[2] - seg[0]) / L0, uy = (seg[3] - seg[1]) / L0;
    const ax = seg[0] - ux * g.w, ay = seg[1] - uy * g.w, L = L0 + 2 * g.w, m = 2 * g.w;
    const t0 = Math.max(0, ink[0].t0 * L - m), t1 = Math.min(L, ink[ink.length - 1].t1 * L + m);
    return [ax + ux * t0, ay + uy * t0, ax + ux * t1, ay + uy * t1].map(Math.round);
  }
  // Spitze Bucht (N, M, V …): Schnitt bündig an der Stammkante neben der Spitze, durch das Ende der Diagonale
  // Eine Bucht kann mehrere Spitzen haben (M unten: links und rechts) – je Spitze mit Stammkante ein Schnitt.
  function tipStemCuts(g, R) {
    if (R.type !== 'bay' || R.kind !== 'tip') return [];
    const P = R.P, m = R.B.mouth, dep = R.B.dep, md = (p) => segDist(p.X, p.Y, m[0], m[1]);
    const my0 = (m[0].Y + m[1].Y) / 2, out = [];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], c = P[(i + 1) % P.length], L = Math.abs(c.Y - a.Y);
      if (Math.abs(c.X - a.X) > 0.04 * L || L < 0.08 * g.h) continue;
      const far = md(a) > md(c) ? a : c; if (md(far) < 0.8 * dep) continue; // Kante reicht bis in die Spitze
      const x = (a.X + c.X) / 2, my = (a.Y + c.Y) / 2, side = inPoly(P, x + 0.02 * EM, my) ? 1 : inPoly(P, x - 0.02 * EM, my) ? -1 : 0;
      if (!side) continue;
      const up = my0 > far.Y ? -1 : 1; // vom Mund weg, zur Spitze hin
      // von innen aus der Bucht zur Spitze hin durch den ersten Strich, dann Schluss
      const xx = Math.round(x + side * (g.w / 2 + 4)), y0 = Math.round(far.Y - up * 0.05 * EM);
      const seg = [xx, y0, xx, y0 + up * 2 * EM], parts = trace(g, seg), i0 = parts.findIndex((p) => p.ink);
      if (i0 < 0 || !parts[i0 + 1] || parts[i0].len < 1.2 * g.w || parts[i0].len > 0.5 * EM) continue;
      const Lt = 2 * EM + 2 * g.w, ya = y0 - up * g.w, t0 = parts[i0].t0 * Lt - 2 * g.w, t1 = parts[i0].t1 * Lt + 2 * g.w;
      const s1 = Math.round(ya + up * t0), s2 = Math.round(ya + up * t1), cutS = [xx, Math.min(s1, s2), xx, Math.max(s1, s2)];
      if (!out.some((o) => Math.abs(o[0] - xx) < 0.03 * EM)) out.push(cutS);
    }
    return out;
  }
  // Loch: zwei einzelne Stege, einer nach oben, einer nach unten, jeder an der dünnsten Stelle (abstrahlend)
  function radialCuts(g, R, vertical) {
    const b = R.b, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, hw = b.x1 - b.x0, out = [];
    for (const dir of [-1, 1]) {
      let best = null;
      const xs = [-0.25, -0.12, 0, 0.12, 0.25].map((f) => cx + f * hw), angs = vertical ? [0] : [-35, -25, -15, -5, 0, 5, 15, 25, 35];
      for (const ox of xs) for (const deg of angs) {
        if (!vertical && ox !== cx) continue; // schräge nur aus der Mitte
        const a = deg * Math.PI / 180, dx = Math.sin(a), dy = dir * Math.cos(a);
        const seg = [ox, cy, ox + dx * EM, cy + dy * EM].map(Math.round), parts = trace(g, seg);
        // erst Luft im Loch, dann ein Strich, dann Luft (draußen oder anderes Loch)
        const i0 = parts.findIndex((p) => p.ink); if (i0 < 1 || !parts[i0 + 1] || parts[i0 + 1].ink) continue;
        if (parts[i0 - 1].hole < 0) continue;
        const ink = parts[i0]; if (ink.len < 1.2 * g.w) continue;
        const score = ink.len * (1 + 0.006 * Math.abs(deg)) + 0.3 * Math.abs(ox - cx);
        if (!best || score < best.score) {
          const L = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]) + 2 * g.w, ux = dx, uy = dy, ax = seg[0] - ux * g.w, ay = seg[1] - uy * g.w;
          const t0 = ink.t0 * L - 2 * g.w, t1 = ink.t1 * L + 2 * g.w;
          let s2 = [ax + ux * t0, ay + uy * t0, ax + ux * t1, ay + uy * t1].map(Math.round);
          if (s2[1] > s2[3]) s2 = [s2[2], s2[3], s2[0], s2[1]];
          best = { score, seg: s2 };
        }
      }
      if (best) out.push(best.seg);
    }
    return out.length === 2 ? out : null;
  }

  // Schnitt bündig an einer geraden Kante eines Lochs oder einer Bucht, in beide Richtungen durch den nächsten Strich
  // (A: entlang der rechten Innenkante durch Spitze und Querstrich; B, R, E: am Stamm). Jonathans Zeichnungen, 8.12.2026.
  function edgeCuts(g, R) {
    const P = R.P, w = g.w, out = [];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], c = P[(i + 1) % P.length], dx = c.X - a.X, dy = c.Y - a.Y, L = Math.hypot(dx, dy);
      if (L < 0.15 * g.h || Math.abs(dy) < Math.cos(35 * Math.PI / 180) * L) continue;
      if (R.type === 'bay' && Math.abs(dx) > 0.04 * L) continue;
      if (R.type === 'bay' && R.B && Math.min(segDist(a.X, a.Y, R.B.mouth[0], R.B.mouth[1]), segDist(c.X, c.Y, R.B.mouth[0], R.B.mouth[1])) < 0.8 * R.B.dep) continue; // nur der Grund der Bucht (Stamm)
      const ux = dx / L, uy = dy / L, mx = (a.X + c.X) / 2, my = (a.Y + c.Y) / 2;
      // Normale zur Fläche hin; auf der anderen Seite muss Schrift liegen (sonst ist es die Mündung einer Bucht)
      let nx = -uy, ny = ux; if (!inPoly(P, mx + nx * 0.02 * EM, my + ny * 0.02 * EM)) { nx = -nx; ny = -ny; }
      if (!inPoly(P, mx + nx * 0.02 * EM, my + ny * 0.02 * EM) || depth(g.polys, mx - nx * 0.01 * EM, my - ny * 0.01 * EM) % 2 !== 1) continue;
      const o = w / 2 + 4, px = mx + nx * o, py = my + ny * o, S = 2 * EM;
      const seg = [px - ux * S, py - uy * S, px + ux * S, py + uy * S], parts = trace(g, seg), Lt = 2 * S + 2 * w;
      const im = parts.findIndex((p) => p.t0 <= 0.5 && p.t1 >= 0.5); if (im < 0 || parts[im].ink) continue;
      let t0 = null, t1 = null;
      const okInk = (p, nb) => p && p.ink && nb && !nb.ink && p.len >= 0.8 * w && p.len <= 0.5 * EM;
      if (okInk(parts[im - 1], parts[im - 2])) t0 = parts[im - 1].t0 * Lt - 2 * w;
      if (okInk(parts[im + 1], parts[im + 2])) t1 = parts[im + 1].t1 * Lt + 2 * w;
      if (R.type === 'hole' ? t0 === null || t1 === null : t0 === null && t1 === null) continue;
      // eine Seite ohne Strich: nicht weiter als die Kante selbst (sonst läuft der Schnitt durch die Luft davon)
      if (t0 === null) t0 = Math.max(parts[im].t0 * Lt, S + w - L / 2); if (t1 === null) t1 = Math.min(parts[im].t1 * Lt, S + w + L / 2);
      const ax = seg[0] - ux * w, ay = seg[1] - uy * w;
      let s2 = [ax + ux * t0, ay + uy * t0, ax + ux * t1, ay + uy * t1].map(Math.round);
      if (s2[1] > s2[3]) s2 = [s2[2], s2[3], s2[0], s2[1]];
      out.push(s2);
    }
    return out;
  }
  // Schnitte auf einer Linie (gleiche Lage, überlappend) zu einem zusammenfassen
  function mergeLine(cuts) {
    const out = [];
    for (const s of cuts.slice().sort((p, q) => p[1] - q[1])) {
      const l = out.find((o) => isSlant(o) === isSlant(s) && Math.abs(o[0] - s[0]) < 0.012 * EM && Math.abs(o[2] - s[2]) < 0.012 * EM && s[1] <= o[3] + 0.02 * EM);
      if (l) { if (s[3] > l[3]) { l[2] = s[2]; l[3] = s[3]; } } else out.push(s.slice());
    }
    return out;
  }

  // ---------- Kandidaten ----------
  // Liefert alle Pläne eines Buchstabens, mit Merkmalen, sortiert nach Kosten.
  function candidates(g, W) {
    W = W || DEFAULT_WEIGHTS;
    if (g._cand) return rescore(g._cand, W);
    if (g.slant) {
      g._cand = candidates(upright(g), W).map((p) => Object.assign({}, p, { cuts: p.cuts.map((c) => shearSeg(c, -g.slant)) }));
      return rescore(g._cand, W);
    }
    const an = analyze(g), rule = rulePlan(g), plans = [];
    const addPlan = (cuts, src) => { const e = plans.find((p) => samePlan(p.cuts, cuts)); if (!e) plans.push({ cuts, src }); else if (src === 'kante' && e.src !== 'regel') e.src = src; };
    addPlan(rule, 'regel');
    addPlan([], 'leer');
    const opts = an.regions.map((R) => regionOptions(g, R));
    // Flächen, die verbunden werden sollen: alle Löcher und die Buchten, die der Regel-Plan schneidet
    const ruleF = rule.map((s) => trace(g, s));
    const need = an.regions.map((R, k) => R.type === 'hole' || ruleF.some((parts) => parts.some((p) => p.bay === k)));
    // auch tiefe Spitzen und Bögen, wenn der Regel-Plan sie auslässt (z. B. Serifen-N)
    const needAll = an.regions.map((R, k) => need[k] || (R.type === 'bay' && R.kind !== 'flat' && R.kind !== 'side' && R.dep >= 0.35 * g.h));
    const covers = (cuts, k) => cuts.some((s) => trace(g, s).some((p) => !p.ink && (p.hole === k || p.bay === k)));
    const complete = (cuts, vertOnly) => {
      const out = cuts.slice();
      an.regions.forEach((R, k) => { if (!need[k] || covers(out, k)) return; const o = opts[k].find((o) => !vertOnly || o.tag !== 'slant'); if (o) out.push(o.seg); });
      return out;
    };
    // Regel-Plan mit je einem Schnitt weniger
    rule.forEach((_, i) => addPlan(rule.filter((__, j) => j !== i), 'weniger'));
    // jede Option einer Fläche, Rest ergänzt
    opts.forEach((list, k) => list.forEach((o) => {
      const base = rule.filter((s) => !trace(g, s).some((p) => !p.ink && (p.hole === k || p.bay === k)));
      addPlan(complete(base.concat([o.seg]), true), o.tag);
      addPlan(complete([o.seg], true), o.tag);
    }));
    // Spitzen bündig am Stamm (N, M): alle spitzen Buchten so, Rest ergänzt
    const tsCuts = [].concat(...an.regions.map((R) => tipStemCuts(g, R))).filter((c, i, a) => !a.slice(0, i).some((o) => Math.abs(o[0] - c[0]) < 0.03 * EM && o[1] < c[3] && c[1] < o[3]));
    if (tsCuts.length) {
      addPlan(tsCuts.slice(), 'stamm-spitze');
      let c = tsCuts.slice();
      an.regions.forEach((R, k) => { if (!needAll[k] || covers(c, k)) return; const o = opts[k].find((o) => o.tag !== 'slant'); if (o) c.push(o.seg); });
      addPlan(c, 'stamm-spitze');
      addPlan(complete(tsCuts, true), 'stamm-spitze');
    }
    // Löcher mit zwei einzelnen Stegen (abstrahlend), frei geneigt und senkrecht
    for (const vertical of [false, true]) {
      let c = [];
      an.regions.forEach((R) => { if (R.type !== 'hole' || covers(c, an.regions.indexOf(R))) return; const r = radialCuts(g, R, vertical); if (r) c = c.concat(r); });
      if (c.length) addPlan(complete(c, true), vertical ? 'strahl-senkrecht' : 'strahl');
    }
    // bündig an geraden Kanten (Löcher und Buchten): jeder Schnitt einzeln, und alle auf derselben Linie zusammen
    const eCuts = []; an.regions.forEach((R) => { for (const s of edgeCuts(g, R)) eCuts.push(s); });
    eCuts.sort((a, b) => (b[2] - b[0] > 0) - (a[2] - a[0] > 0)); // nach rechts unten zuerst (wie Jonathans A)
    for (const s of eCuts) {
      const same = eCuts.filter((o) => Math.abs(o[0] - s[0] - (o[1] - s[1]) * (s[2] - s[0]) / ((s[3] - s[1]) || 1)) < 0.012 * EM && isSlant(o) === isSlant(s));
      addPlan(complete(mergeLine(same), true), 'kante');
      if (same.length > 1 && eCuts.indexOf(s) >= 0 && an.regions.some((R) => R.type === 'hole' && edgeCuts(g, R).some((o) => o === s || (o[0] === s[0] && o[1] === s[1])))) { addPlan(complete([s], true), 'kante'); addPlan([s], 'kante'); }
    }
    // nur Löcher, ohne Buchten
    addPlan(complete([], true).filter((s) => trace(g, s).some((p) => p.hole >= 0)), 'nur-loecher');
    for (const p of plans) {
      p.f = features(g, p.cuts); if (!samePlan(p.cuts, rule)) p.f[FIDX.notRule] = 1; p.slanted = p.cuts.some(isSlant);
      if (p.src.startsWith('strahl')) { p.f[FIDX.radial] = 1 + 0.5 * p.f[FIDX.slant]; p.f[FIDX.slant] = 0; }
    }
    g._cand = plans;
    return rescore(plans, W);
  }
  function rescore(plans, W) { plans.forEach((p, i) => { p.cost = cost(p.f, W); p.ord = i; }); return plans.slice().sort((a, b) => Math.abs(a.cost - b.cost) < 0.05 ? a.ord - b.ord : a.cost - b.cost); }
  // Bis zu n Kandidaten zum Bewerten: deutlich verschieden, höchstens maxSlant schräge.
  // Der letzte Platz geht an den besten schrägen Kandidaten, falls noch keiner dabei ist (zum Lernen).
  const midX = (s) => (s[0] + s[2]) / 2;
  const nearPlan = (A, B) => A.length === B.length && A.every((a) => B.some((b) => Math.abs(midX(a) - midX(b)) < 0.035 * EM && isSlant(a) === isSlant(b) && Math.abs(a[1] - b[1]) < 0.1 * EM && Math.abs(a[3] - b[3]) < 0.1 * EM));
  const FAMILIES = ['kante', 'strahl', 'stamm-spitze'];
  function pick(plans, n = 4, maxSlant = 2) {
    const out = []; let sl = 0;
    const ok = (p) => !out.includes(p) && !(p.slanted && sl >= maxSlant) && !out.some((q) => nearPlan(q.cuts, p.cuts));
    const take = (p) => { out.push(p); if (p.slanted) sl++; };
    for (const p of plans) { if (out.length >= 2) break; if (ok(p)) take(p); }
    // je Familie (abstrahlende Stege, Stamm an der Spitze) der beste Vertreter, falls noch keiner dabei
    for (const fam of FAMILIES) { if (out.length >= n || out.some((q) => q.src.startsWith(fam))) continue; const p = plans.find((q) => q.src.startsWith(fam) && ok(q)); if (p) take(p); }
    if (!sl && out.length < n) { const p = plans.find((q) => q.slanted && ok(q)); if (p) take(p); }
    for (const p of plans) { if (out.length >= n) break; if (ok(p)) take(p); }
    for (const p of plans) { if (out.length >= n) break; if (!out.includes(p) && !out.some((q) => samePlan(q.cuts, p.cuts)) && !(p.slanted && sl >= maxSlant)) take(p); }
    return out;
  }
  const best = (g, W) => candidates(g, W)[0];

  // ---------- Lernen ----------
  // Paarweise: der gewählte Plan soll billiger sein als jeder andere gezeigte. Gewichte bleiben ≥ 0.
  function learnStep(W, chosenF, otherFs, lr = 0.25, margin = 1) {
    const out = W.slice();
    for (const of of otherFs) {
      const d = cost(of, out) - cost(chosenF, out);
      if (d < margin) for (let i = 0; i < out.length; i++) out[i] = Math.max(0, out[i] + lr * ((of[i] || 0) - (chosenF[i] || 0)));
    }
    return out;
  }
  // Alle Bewertungen der Reihe nach anwenden (nur passende Version der Merkmale)
  function learn(votes, W0) {
    let W = (W0 || DEFAULT_WEIGHTS).slice();
    for (const v of votes) {
      if (v.v !== VERSION || !v.chosen || !v.shown) continue;
      W = learnStep(W, v.chosen.f, v.shown.filter((s) => !samePlan(s.cuts, v.chosen.cuts)).map((s) => s.f));
    }
    return W;
  }

  // ---------- Text setzen und ausgeben ----------
  // Ergebnis: Polygone in mm (y nach unten), Breite/Höhe in mm
  function stencilText(font, text, opts, W, cache) {
    opts = Object.assign({ capMM: 25, slitMM: 0.4, lineGap: 1.25 }, opts || {});
    cache = cache || new Map();
    const w = slitUnits(font, opts), capH = capHeight(font), mm = opts.capMM / capH;
    let all = [], cuts = [], y = 0;
    const lines = String(text).split('\n');
    for (const line of lines) {
      const glyphs = font.stringToGlyphs(line); let x = 0;
      glyphs.forEach((gl, i) => {
        const key = gl.index + '|' + Math.round(w);
        let e = cache.get(key);
        if (!e) { const polys = polysFromCommands(gl.getPath(0, 0, 1000).commands); const g = makeGlyph(polys, gl.unicode ? String.fromCodePoint(gl.unicode) : '', w); e = { g }; cache.set(key, e); }
        const own = opts.override && e.g.ch ? opts.override(e.g.ch) : null; // eigene Korrektur hat Vorrang
        if (own) e.plan = { cuts: own }, e.W = null;
        else if (!e.plan || e.W !== W) { e.plan = e.g.polys.length ? best(e.g, W) : { cuts: [] }; e.W = W; }
        const dx = Math.round(x), dy = Math.round(y);
        all = all.concat(e.g.polys.map((q) => q.map((p) => ({ X: p.X + dx, Y: p.Y + dy }))));
        cuts = cuts.concat(e.plan.cuts.map((s) => [s[0] + dx, s[1] + dy, s[2] + dx, s[3] + dy]));
        x += (gl.advanceWidth || 0) / font.unitsPerEm * EM;
        if (i + 1 < glyphs.length && font.getKerningValue) x += font.getKerningValue(gl, glyphs[i + 1]) / font.unitsPerEm * EM;
      });
      y += opts.lineGap * (font.ascender - font.descender) / font.unitsPerEm * EM;
    }
    if (!all.length) return { polys: [], width: 0, height: 0 };
    const cl = new CL.Clipper(); cl.AddPaths(all, CL.PolyType.ptSubject, true);
    const un = new CL.Paths(); cl.Execute(CL.ClipType.ctUnion, un, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    const res = applyCuts(un, cuts, w), b = bboxAll(res);
    const polys = res.map((q) => q.map((p) => [(p.X - b.x0) * mm, (p.Y - b.y0) * mm]));
    return { polys, width: (b.x1 - b.x0) * mm, height: (b.y1 - b.y0) * mm };
  }
  const f3 = (v) => (Math.round(v * 1000) / 1000).toString();
  function toSVG(r) {
    const d = r.polys.map((q) => 'M' + q.map((p) => f3(p[0]) + ' ' + f3(p[1])).join('L') + 'Z').join('');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${f3(r.width)}mm" height="${f3(r.height)}mm" viewBox="0 0 ${f3(r.width)} ${f3(r.height)}"><path fill="#000" fill-rule="evenodd" d="${d}"/></svg>\n`;
  }
  // DXF (R12, Einheiten mm, y nach oben), je Kontur eine geschlossene POLYLINE
  function toDXF(r) {
    const L = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
    for (const q of r.polys) {
      L.push('0', 'POLYLINE', '8', 'STENCIL', '66', '1', '70', '1');
      for (const p of q) L.push('0', 'VERTEX', '8', 'STENCIL', '10', f3(p[0]), '20', f3(r.height - p[1]));
      L.push('0', 'SEQEND');
    }
    L.push('0', 'ENDSEC', '0', 'EOF');
    return L.join('\n') + '\n';
  }

  // Schnitt seitlich an die nächste senkrechte Strichkante schieben, so dass die Schlitzkante bündig anliegt.
  // Gesucht wird in der Nähe (bis 0,1 em) nach einer Kante, die über viele Höhen entlang des Schnitts gleich liegt.
  function snapToEdge(g, seg) {
    const w = g.w, xm = (seg[0] + seg[2]) / 2, votes = new Map();
    for (let i = 1; i < 30; i++) {
      const t = i / 30, y = seg[1] + (seg[3] - seg[1]) * t, x = seg[0] + (seg[2] - seg[0]) * t;
      for (const hx of hits(g.polys, 1, y)) if (Math.abs(hx - x) < 0.1 * EM) { const k = Math.round((hx - x + xm) / 8); votes.set(k, (votes.get(k) || 0) + 1); }
    }
    let best = null, bn = 0;
    for (const [k, n] of votes) { const m = n + (votes.get(k - 1) || 0) + (votes.get(k + 1) || 0); if (m > bn || (m === bn && Math.abs(k * 8 - xm) < Math.abs(best * 8 - xm))) { bn = m; best = k; } }
    if (best === null) return seg;
    const ex = best * 8, ym = (seg[1] + seg[3]) / 2, inkLeft = depth(g.polys, ex - 20, ym) % 2 === 1 || depth(g.polys, ex + 20, ym) % 2 === 0;
    const nx = ex + (inkLeft ? 1 : -1) * (w / 2 + 4), d = Math.round(nx - xm);
    return [seg[0] + d, seg[1], seg[2] + d, seg[3]];
  }

  return { snapToEdge, VERSION, EM, FEATURES, DEFAULT_WEIGHTS, polysFromCommands, capHeight, slitUnits, glyphOf, makeGlyph, rulePlan, candidates, pick, best, features, cost, applyCuts, slitPoly, isSlant, samePlan, learn, learnStep, stencilText, toSVG, toDXF };
});
