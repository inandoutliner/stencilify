#!/usr/bin/env node
// Kontaktbogen als SVG: pro Schrift eine Zeile, pro Buchstabe die besten Kandidaten (rot = Schlitz).
// Aufruf: node tools/preview.js [schrift-id,…|alle] [Buchstaben] [Kandidaten] > bogen.svg
const fs = require('fs'), path = require('path'), opentype = require('opentype.js');
const S = require('../stencil-core.js');
const root = path.join(__dirname, '..');
const list = JSON.parse(fs.readFileSync(path.join(root, 'fonts/fonts.json'), 'utf8')).fonts;
const ids = !process.argv[2] || process.argv[2] === 'alle' ? list.map((f) => f.id) : process.argv[2].split(',');
const chars = [...(process.argv[3] || 'BREKMNAkaegmrs8')];
const n = +(process.argv[4] || 1);
const C = 110, out = [];
let row = 0;
for (const id of ids) {
  const meta = list.find((f) => f.id === id); if (!meta) continue;
  const font = opentype.loadSync(path.join(root, meta.file)), w = S.slitUnits(font, { capMM: 25, slitMM: 0.4 });
  out.push(`<text x="4" y="${row * C * 1 + 14}" font-size="12" font-family="sans-serif">${meta.name}</text>`);
  chars.forEach((ch, ci) => {
    const g = S.glyphOf(font, ch, w); if (!g.polys.length) return;
    const ps = S.pick(S.candidates(g), n);
    ps.forEach((p, k) => {
      const X = 120 + (ci * n + k) * C, Y = row * C, pad = 0.12 * Math.max(g.gw, g.h), sz = Math.max(g.gw, g.h) + 2 * pad;
      const res = S.applyCuts(g.polys, p.cuts, w);
      const d = res.map((q) => 'M' + q.map((pt) => pt.X + ' ' + pt.Y).join('L') + 'Z').join('');
      const sl = p.cuts.map((s) => S.slitPoly(s, w)).map((q) => 'M' + q.map((pt) => pt.X + ' ' + pt.Y).join('L') + 'Z').join('');
      out.push(`<svg x="${X}" y="${Y + 18}" width="${C - 8}" height="${C - 24}" viewBox="${g.x0 + g.gw / 2 - sz / 2} ${g.y0 + g.h / 2 - sz / 2} ${sz} ${sz}"><rect x="${g.x0 + g.gw / 2 - sz / 2}" y="${g.y0 + g.h / 2 - sz / 2}" width="${sz}" height="${sz}" fill="#fff" stroke="#ccc" stroke-width="${sz / 100}"/><path d="${d}" fill="#111" fill-rule="evenodd"/><path d="${sl}" fill="#e33" opacity=".85"/></svg>`);
      out.push(`<text x="${X + 2}" y="${Y + C - 2}" font-size="9" font-family="sans-serif">${p.src} ${p.cost.toFixed(1)}</text>`);
    });
  });
  row++;
}
const W = 120 + chars.length * n * C;
process.stdout.write(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${row * C + 10}"><rect width="100%" height="100%" fill="#f4f4f0"/>${out.join('')}</svg>`);
