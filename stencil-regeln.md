# Stencil-Regeln (Entgitter-Stege)

Stand 4.12.2026. Im Mat Filler ausprobiert und wieder entfernt, weil es zu viele Ausnahmen gab. Diese Datei sammelt alles, was mit Jonathan abgestimmt wurde, als Grundlage für eine mögliche eigene Anwendung für „Stencil-fication“.

Den Code mit allen Regeln enthält [PR 9](https://github.com/inandoutliner/fontcollector/pull/9) (Branch `claude/project-thread-84kxdo`, nicht gemergt). Die Funktion `SL.planGlyph` in `index.html` plant die Schnitte für einen Buchstaben.

## Ziel

- Schnelles Entgittern: Innenteile (das Innere von o, a, e, die Flächen in E, m …) sollen beim Entgittern mit dem Restgitter abgehen und nicht einzeln herausgepult werden müssen.
- Dafür werden feine Schlitze („Stege“) durch die Striche geschnitten, die die Innenteile mit der Fläche außen verbinden.
- Hauptfall sind Blockschriften. Schreibschrift ist ein Randfall.

## Abgestimmte Regeln

1. **Jeder Schnitt ist senkrecht** und geht oben **und** unten bis nach draußen, ganz durch jeden Strich, den er kreuzt. Innenteile müssen oben und unten verbunden sein, also zwei Stege auf einer Flucht. Sonst reißen sie beim Entgittern aus.
2. **Löcher**
   - Großbuchstaben mit Stamm (B, D, P, R): Schnitt bündig direkt neben dem senkrechten Stamm.
   - Kleinbuchstaben b, d, p, q sowie a, o, e, g und Ziffern: Schnitt in der Mitte des Lochs.
   - Mehrere Löcher (g, 8, B): alle auf einer Linie, möglichst durch die Mitte der Überlappung.
3. **Bögen** (m, n, h, u, U): ein Schnitt pro Bogen, genau über der Mitte der Lücke unten. Das m bekommt 2 Schnitte. Bei Serifenschriften liegt der Schnitt immer genau über der Lücke zwischen den Füßen.
4. **Seitliche Buchten am Stamm** (E, F, L, K): Schnitt bündig rechts neben dem langen senkrechten Strich, nur durch echte Arme.
5. **Serifen werden nie allein abgetrennt.** Erkannt wird das an der Funktion im Buchstaben, nicht an festen Maßen:
   - Ein Strichende zählt als **Arm**, wenn es mindestens bis zur halben Restbreite des Buchstabens reicht und die Fläche davor zu mindestens 40 % abschließt (L-Fuß, E-Arme, Bauch unten bei B und D).
   - Alles Kürzere ist eine **Serife**. Dort hört der Schnitt auf (F unten, Fuß-Serife bei P und R, Kopf-Serife beim L).
6. **Spitze Buchstaben** (A, V, W, X, Y, Z, k, v, w, z, auch M und N): ein Schnitt in der Spitze jedes Dreiecks. K und R werden wie B und L behandelt (Schnitt am Stamm).
7. **C, c, G, S, s** bekommen immer einen Schnitt, möglichst mittig.
8. **H und T** bekommen keinen Schnitt, **U** bekommt einen. **Punkte** (i, j, ä …) bekommen keinen.
9. **Eine Flucht pro Buchstabe**, wo immer möglich: Läuft schon ein Schnitt durch eine Fläche, bekommt sie keinen zweiten. Kleine Nebenbuchten (Sporn am u, Kerbe oben am r) werden dann übersprungen.
10. **Strichstärke:** Ein Schnitt fällt weg, wenn er mehr als 1/3 eines Strichs wegnehmen würde, also wenn der Strich dünner als 3 Schlitzbreiten ist.

## Weitere Entscheidungen

- Die Schlitzbreite war einstellbar (0,2 bis 1,5 mm, Standard 0,4 mm ≈ 0,016″).
- Statt eines Diamanten dort, wo 4 Schilder zusammentreffen, gibt es eine **Ablöse-Ecke** (Folien-Dreieck in einer Rahmenecke). Die Zeilen haben unterschiedliche Höhen, deshalb treffen sich fast nie 4 Ecken. Die Ablöse-Ecke bleibt im Mat Filler.

## Offene Punkte und Grenzfälle (Test vom 4.12.2026)

- **Dünne Serifenschriften** (Christian, Henrik, Leon, Arthur im Test; auch DM Serif, Bodoni): Viele Stege fehlen wegen Regel 10, weil die Haarstriche dünner als 3 Schlitzbreiten sind.
  - Vorschlag, noch nicht entschieden: Statt wegzufallen, wird der Schlitz in dünnen Strichen automatisch schmaler, bis etwa 0,1 mm. Das ist praktisch ein einzelner Messerschnitt.
  - Alternative: die Grenze auf 1/2 Strichstärke anheben.
- **k in einer hochgeladenen Western-Schrift** („Hauke“): kein Steg. Die Ursache ist ungeklärt, weil die Schrift zum Testen fehlte.
- **Hochgeladene Schriften** (Western-Schrift für TORBEN/Hauke, Schrift für „Florian“, dünne Serifenschrift) waren nicht verfügbar. Eine neue Anwendung sollte mit genau diesen Schriften getestet werden.
- **N und M:** Sie standen nicht auf Jonathans Liste. Je nach Schrift bekommen sie 1 bis 3 Schnitte (an Spitzen oder am Stamm). Das sollte noch festgelegt werden.
- **r:** nicht festgelegt. Derzeit kein Schnitt.
- **Zierschriften** (Monoton, Rampart One, Rubik Glitch) und Schreibschrift: Randfall, keine eigenen Regeln.

## Wie der Algorithmus arbeitet (Kurzfassung)

- Pro Buchstabe (Glyphe) wird die konvexe Hülle berechnet. Hülle minus Umriss ergibt die **Buchten**, jede mit Mündung, Tiefe und Form:
  - waagrecht oder seitlich offen;
  - Spitze, Bogen oder flach;
  - mehrere Spitzen (W, M).
- **Löcher** sind die inneren Konturen.
- **Stamm:** eine lange, gerade, senkrechte Innenkante mit einem echten Strich dahinter (mindestens 40 % der Buchstabenhöhe). Bei E/L-Buchten muss der Stamm der „Rücken“ des Buchstabens sein. Beim T liegt hinter dem Stamm eine zweite Bucht, deshalb bekommt es keinen Schnitt.
- **Ein Schnitt** startet in der Fläche, läuft senkrecht nach oben und unten durch alle Striche und endet, sobald er die Hülle verlässt oder an eine Serife kommt. Geprüft wird an der Schlitzmitte und an beiden Schlitzkanten.
- Getestet wurde vor allem mit Archivo Black, Outfit, Young Serif, Syne, Bebas Neue, Tilt Warp, Bagel Fat One, Fraunces, Unbounded, Bungee, Anton, DM Serif Display, Instrument Serif, Bodoni Moda und Gloock.
