# Sonnenfinsternis 12.08.2026 – Belichtungsreihen fusionieren

Werkzeuge, um die Belichtungsreihen der totalen Sonnenfinsternis vom 12.08.2026
(Standort 2 km östlich Leciñena, Spanien, Sonne ≈ 6° hoch) zu einem Bild zu
verrechnen: sauberer Mondrand mit Protuberanzen und Chromosphäre, maximale
Dynamik, Korona über viele Blendenstufen.

Aufnahme: Canon EOS 90D (CR3), 300 mm, feste Montierung ohne Nachführung,
mehrere Serien à 7 Belichtungen über die Totalität.

## Inhalt

| Pfad | Was |
|------|-----|
| `tool/finsternis-fusion.html` | **Finsternis-Fusion v2.6**: interaktives Tool, eine einzige HTML-Datei ohne Internet-Abhängigkeit. |
| `docs/code-review.md` | Review-Befunde und was davon erledigt ist. |
| `docs/bilder/` | Screenshot des Layouts. |

## Finsternis-Fusion (Browser-Tool)

`tool/finsternis-fusion.html` lokal in Chrome oder Edge öffnen (Doppelklick genügt)
und die RAW-Dateien einer oder mehrerer Serien hineinziehen. Alles läuft lokal im
Browser; LibRaw (WASM), UTIF und pako sind eingebettet.

![Layout](docs/bilder/layout-v2.3.png)

**Ablauf**

1. **Laden**: Dateien werden nach Namen sortiert und in Serien à 7 (einstellbar) geteilt.
   RAW wird linear, ohne Weißabgleich und ohne Farbmatrix dekodiert (LibRaw halbe Größe);
   Clipping wird pro Rohkanal erkannt, danach gemeinsamer Weißabgleich und Farbmatrix.
2. **Ausrichten**: benachbarte Belichtungen paarweise im Log-Raum (belichtungsunabhängig),
   Bildpyramide + Lucas-Kanade-Subpixel; Verschieben bikubisch (Catmull-Rom, ohne Überschwingen).
3. **Belichtung messen**: Verhältnisse benachbarter Bilder aus den Bilddaten (Median), EXIF als Startwert.
4. **Mond finden**: dunkle runde Region, dann Randkante subpixelgenau auf radialen Strahlen,
   robuster Kreis- bzw. Ellipsenfit (Refraktions-Abplattung).
5. **Fusion in Zonen**: Zone A (Mondrand, Protuberanzen) aus den kurzen Belichtungen,
   Zone B (Korona) aus allen; weicher Übergang zwischen `d0` und `d1` (in Mondradien).
   HDR-Gewicht ∝ Belichtung^k mit weichen Schwellen `lo`/`hi`.
6. **Serien-Modus**: jede weitere Serie wird einzeln fusioniert, an der Korona mit Drehung
   und Versatz auf die bearbeitete Serie registriert und in Zone B gemittelt (Mittel oder Median).
   Serien mit Streulicht am Rand (Diamantring) werden automatisch ausgelassen.
7. **Entwicklung**: Belichtung, Schwarzpunkt, asinh-Kompression, Gamma, Sättigung,
   radiale Angleichung um die Sonnenmitte (Stärke `alpha`), optional schwarze Mondscheibe.
8. **Export**: PNG, 16-Bit-TIFF, 32-Bit-Float-TIFF (linear) und JSON mit allen Parametern.
   Das JSON steckt auch im TIFF-Tag `ImageDescription` bzw. im PNG-`tEXt` „Description“.

Fusion und Entwicklung laufen per WebGPU auf der Grafikkarte (sonst auf dem Prozessor),
RAW-Dekodierung und Verschieben parallel in Web Workern. Gerechnet wird in einer
Arbeitsauflösung (bis „RAW halbe Größe“).

**Grenzen**: CR3 ist noch nicht mit echten Dateien getestet. Die volle Sensorauflösung
ist im Browser nicht machbar; dafür ist ein Skript geplant, das die exportierten
JSON-Parameter auf die Original-CR3s anwendet.

## JSON-Parameter (Kurzreferenz)

| Feld | Bedeutung |
|------|-----------|
| `version` | Tool-Version |
| `arbeitsaufloesung` | `[B, H]` der Rechenauflösung im Tool |
| `quelle` | Quellgröße, `halbeGroesse` (LibRaw half_size), `faktorZuQuelle` (Quellpixel je Arbeitspixel) |
| `farbe` | `weissabgleich` (R, G, B relativ zu G), `matrix` (Kamera → sRGB linear) |
| `mond` | `cx`, `cy`, `r` (Arbeitspixel), `abplattung`, `grosseAchseGrad` |
| `sonnenmitte` | Versatz der Sonnen- zur Mondmitte (Arbeitspixel) |
| `referenzbild` | Index des Referenzbilds (nach Belichtung sortiert) |
| `parameter` | `lo`, `hi`, `k`, `d0`, `d1`, `ev`, `bp`, `ks`, `gam`, `alpha`, `sat` … |
| `bilder[]` | je Bild: `datei`, `t`, `evc`, `belichtungGemessen`, `zoneA`, `zoneB`, `dx`, `dy` |
| `serien[]` | je Serie: `dateien`, `verwendet`, `drehungGrad`, `versatz`, `helligkeit`, `mond` |
