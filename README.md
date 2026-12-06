# Stencilify

Macht aus jeder Schrift eine Stencil-Schrift: feine Schlitze („Stege“) durch die Striche, damit Innenteile beim Entgittern der Folie mit dem Restgitter abgehen.

Ziel: vollautomatisch, mit Korrektur per Klick als Rückfallebene. Später einbaubar in andere Werkzeuge (z. B. Mat Filler in `inandoutliner/fontcollector`).

## Aufbau

| Datei | Inhalt |
|---|---|
| `stencil-core.js` | Kernbibliothek (Browser und Node). Regel-Plan, Kandidaten, Merkmale, Lernen, Text als SVG/DXF |
| `index.html`, `app.js` | Bewertungsseite fürs Handy: Bewerten, Übersicht, Text, Daten |
| `fonts/` | 27 Testschriften von Google Fonts (`fonts/fonts.json`), dazu eigene per „+ Schrift“ |
| `vendor/` | opentype.js 1.3.4 (MIT) und clipper-lib 6.4.2 (Boost) |
| `tools/preview.js` | Kontaktbogen der Kandidaten als SVG |
| `tools/learn.js` | Gewichte aus exportierten Bewertungen neu berechnen |
| `stencil-regeln.md` | alle abgestimmten Regeln |

## So arbeitet der Kern

1. Umriss des Buchstabens holen, Löcher (innere Konturen) und Buchten (Hülle minus Umriss) finden.
2. Kandidaten erzeugen: der Regel-Plan aus `stencil-regeln.md` und Varianten (andere Stelle, Schnitt weniger, schräg ±22°).
3. Jeder Kandidat bekommt Merkmale, z. B. „Loch hängt nirgends“, „Strich dünner als 3 Schlitzbreiten“, „Serife abgetrennt“, „weicht vom Regel-Plan ab“. Kosten = Σ Gewicht × Merkmal.
4. Bewertungen verschieben die Gewichte (paarweise: der gewählte Kandidat soll billiger sein als die anderen gezeigten). So lernt das Werkzeug aus wenigen Buchstaben und überträgt es auf alle anderen und auf unbekannte Schriften.

```js
const g = Stencil.glyphOf(font, 'B', Stencil.slitUnits(font, { capMM: 25, slitMM: 0.4 }));
const plan = Stencil.best(g, weights);          // { cuts: [[x1,y1,x2,y2], …], f, cost }
const r = Stencil.stencilText(font, 'Hauke', { capMM: 25, slitMM: 0.4 }, weights);
Stencil.toSVG(r); Stencil.toDXF(r);             // mm
```

## Bewerten

Pro Schrift 15 Buchstaben (B R E K M N A k a e g m r s 8), je bis zu 4 Vorschläge, höchstens 2 schräg. Wenn keiner passt: selbst zeichnen. In der Übersicht stehen alle Buchstaben mit dem gelernten Stand; einen schlechten antippen, um ihn nachzuarbeiten.

Bewertungen landen in der Datenbank der Claude-Seite (falls vorhanden), sonst nur im Browser. Unter „Daten“ lassen sie sich als JSON kopieren.

## Lokal starten

```
npm install      # nur für die Node-Werkzeuge
python3 -m http.server 8000   # dann http://localhost:8000
```
