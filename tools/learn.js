#!/usr/bin/env node
// Gewichte aus exportierten Bewertungen neu berechnen.
// Aufruf: node tools/learn.js stencilify-bewertungen.json
const fs = require('fs'), S = require('../stencil-core.js');
const j = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const votes = (j.votes || j).slice().sort((a, b) => a.t - b.t);
let W = S.DEFAULT_WEIGHTS.slice();
for (let pass = 0; pass < 5; pass++) W = S.learn(votes, W); // mehrere Durchgänge
let ok = 0, n = 0; // wie oft wäre die Wahl jetzt der billigste gezeigte Kandidat?
for (const v of votes) { if (v.v !== S.VERSION || !v.chosen) continue; n++; const c = S.cost(v.chosen.f, W); if (v.shown.every((s) => S.samePlan(s.cuts, v.chosen.cuts) || S.cost(s.f, W) >= c)) ok++; }
console.log(`${votes.length} Bewertungen, ${ok}/${n} passen zu den neuen Gewichten`);
S.FEATURES.forEach((f, i) => console.log(f[0].padEnd(12), String(f[1]).padStart(5), W[i].toFixed(2).padStart(7), ' ', f[2]));
