# Finsternis-Fusion in voller Auflösung (`finsternis_voll.py`)

Wendet die im Browser-Tool eingestellten Parameter (exportiertes JSON, oder ein exportiertes
TIFF/PNG, in dem das JSON steckt) auf die Original-RAWs an, in voller Sensorauflösung
(Canon 90D: 6984 × 4660 px). Es rechnet dieselben Verfahren wie das Tool
(`tool/src/app.js`), nur nicht in der Arbeitsauflösung.

## Installation (Windows)

1. Python 3.11 oder neuer von python.org installieren, mit dem Haken bei „Add python.exe to PATH“.
2. Einmal `python -m pip install -r vollaufloesung\requirements.txt` ausführen. Die Pakete sind
   numpy, numba, rawpy (LibRaw), tifffile und scipy.

`finsternis-voll.bat` prüft beides. Fehlende Pakete installiert es selbst.

## Ablauf

1. Das Tool mit `start-tool.bat` starten (ab v2.8: RAW linear dekodiert). Serien laden und einstellen,
   dann **JSON exportieren** (oder TIFF/PNG, dort steckt das JSON mit drin).
2. Dann das Skript aufrufen:

   ```bat
   vollaufloesung\finsternis-voll.bat finsternis-fusion-parameter.json "Y:\Fotos Festplatte D (2020-08-01)\Fotos\2026\08\12"
   ```

   oder direkt:

   ```bat
   python vollaufloesung\finsternis_voll.py parameter.json --ordner "Y:\...\12" --ausgabe ergebnis
   ```

   Den Ordner durchsucht es rekursiv. Die Dateien findet es über die Namen im JSON.
3. Im Ausgabeordner liegen dann:

| Datei | Inhalt |
|------|--------|
| `<name>_16bit.tif` | entwickeltes Bild, 16 Bit RGB, JSON in `ImageDescription` |
| `<name>_linear32.tif` | lineares HDR, 32 Bit float, vor der Entwicklung (für eigene Weiterverarbeitung) |
| `<name>_vorschau.png` | kleine Vorschau |
| `<name>_protokoll.json` | alle gemessenen Werte: Versätze, Belichtungsfaktoren, Mondfit, Serien-Registrierung, ausgelassene Serien, Laufzeiten |

## Optionen

| Option | Bedeutung |
|--------|-----------|
| `--aufloesung voll\|halb` | `halb` = LibRaw half_size, etwa 4× schneller (zum Probieren) |
| `--demosaik AHD` | Demosaik-Verfahren in voller Auflösung (AHD, DCB, DHT, AAHD, VNG, PPG, LINEAR) |
| `--serien json\|alle\|keine` | Serien wie im Tool gewählt, alle im Ordner gefundenen Serien, oder nur die bearbeitete Serie |
| `--mittelung json\|mittel\|median` | Mittelung der Korona (Zone B) über die Serien |
| `--neu-ausrichten` | Versätze nicht aus dem JSON übernehmen, sondern ganz neu suchen |
| `--flat F1.CR3 …` / `--flat-dark D1.CR3 …` | Flat-Korrektur (siehe unten) |
| `--mondkante 1.5` | weiche Kante der schwarzen Mondscheibe in Pixeln |
| `--threads N`, `--cache ORDNER` | Rechenkerne, Ordner für Zwischenergebnisse (wird am Ende gelöscht) |
| `--kein-linear` | kein 32-Bit-TIFF schreiben |
| `--reg-robust 0.3` | Serien-Registrierung mit abgeschnittenen Quadraten (experimentell, Standard aus) |

Zeitbedarf: 2 Serien à 7 CR3 in voller Auflösung brauchen etwa 1 min auf 4 Kernen. Die ausgerichteten
Bilder einer Serie haben 5 Kanäle (RGB, Sättigung, Clip), also 7 × 6984 × 4660 × 5 × 4 Byte ≈ 4,6 GB;
beim Dekodieren kommen kurzzeitig die Kamera-Rohbilder dazu. Fertige Serien liegen als Memmap im
Cache-Ordner, darum reichen 32 GB RAM auch für alle Serien.

## Was in voller Auflösung neu gemessen wird

Die Werte aus dem JSON sind nur Startwerte. In voller Auflösung misst das Skript neu:

- **Ausrichtung innerhalb der Serie.** Startwert ist der JSON-Versatz × F. Danach folgen eine kleine
  ganzzahlige Suche und Lucas-Kanade auf den zwei feinsten Pyramidenstufen, wie im Tool.
- **Belichtungsverhältnisse** aus den Bilddaten (Median benachbarter Bilder).
- **Mondrand**: Gradienten-Strahlen (bis 3600) mit einem robusten Kreis- bzw. Ellipsenfit.
- **Serien-Registrierung**: Drehung und Versatz an der Korona (Ring 1,15…4 R) mit derselben Kostenfunktion
  wie im Tool. Dazu kommen die Streulicht-Erkennung und das Auslassen betroffener Serien.

Fusion (Zonen A/B, Gewichte, `lo`/`hi`, Fallback), Mittelung und Entwicklung übernehmen die Regler
aus dem JSON unverändert.

Umrechnung der Koordinaten: `X = (x + 0,5)·F − 0,5`. Dabei ist F = `faktorZuQuelle` aus dem JSON;
hat das Tool aus „RAW halbe Größe“ gerechnet, kommt noch ×2 dazu.

## Flat-Korrektur

Ohne Flat bleibt die Vignettierung im Bild. Sie ist zur Bildmitte zentriert, nicht zur Sonne, und
verfälscht deshalb die radiale Angleichung der Korona. Das Skript weist darauf hin.
Mit `--flat` (einige RAWs einer gleichmäßig hellen Fläche, gleiche Optik, Blende und Fokus) und
optional `--flat-dark` (Darks oder Bias mit gleicher Belichtung) wird jedes Bild vor der Fusion durch das Flat
geteilt. Das Flat wird mit σ = 4 px geglättet und pro Kanal auf den Median der Bildmitte normiert.
Clipping wird vor der Division erkannt, damit gesättigte Pixel sicher als gesättigt gelten.

## Sättigung

Gesättigt ist ein Pixel, wenn sein größter Rohkanal ≥ 98,5 % des Weißpunkts liegt. Seit Version 1.1 wird
das zusätzlich direkt an den Photosites geprüft (`raw_image_visible`). In voller Auflösung wird diese Maske
um 2 px erweitert, weil AHD die Nachbarn gesättigter Photosites aus geclippten Werten interpoliert. Die liegen dann
zu niedrig und würden sonst als gültig gelten. Bei IMG_9386 (1/4 s) steigt die Zahl der als gesättigt markierten
Pixel dadurch von 27 841 auf 36 868.

## Abweichungen vom Tool (bewusst)

- **Glättung vor der Serien-Registrierung (σ = F).** In voller Auflösung bevorzugt die Varianz-Kostenfunktion
  sonst Halbpixel-Lagen, an denen die Interpolation das Rauschen mittelt. Im synthetischen Test mit 0,6° Drehung
  lag der Fehler ohne Glättung bei 1,1 px, mit Glättung bei ≤ 0,21 px. Im Tool übernimmt die Arbeitsauflösung
  diese Glättung.
- **Radiale Verstärkung linear interpoliert.** Bis v2.8 war die Gain-Tabelle im Tool stufig. In voller Auflösung
  wurden daraus sichtbare Ringe. Skript und Tool v2.9 interpolieren deshalb jetzt zwischen den Bin-Mitten.
- **Profil-Medianwerte exakt.** Das Tool nimmt Stichproben; der Unterschied liegt unter 0,1 %.
- **Kein Erdlicht-Boost.** Die Mondscheibe bleibt schwarz.

## Tests

| Test | Aufruf | Ergebnis |
|------|--------|----------|
| rawpy-Pipeline linear, Weißpunkt | `python tests/rawpy_linear_check.py IMG_9380.CR3` | 90D: Abweichung ≤ 1 Digit (voll), ≤ 1,5 Digit (halb), Achsenabschnitt ≤ 1 Digit; alle 17544 gesättigten Rohpixel als Clip markiert |
| Synthetische Regression | `python tests/regression_synthetik.py [Arbeitsordner]` | 3 Serien, Drehung 0/0,6/1,2°, Streulicht in Serie 3; Versätze ≤ 0,18 px, Mond ≤ 0,04 px, Belichtung ≤ 0,7 %, Registrierung ≤ 0,21 px, Serie 3 ausgelassen |
| Tool gegen Skript | `python tests/vergleich_tool.py <tool-HDR> <skript_linear32.tif> <parameter.json>` | echte CR3 (2 Serien, Skript voll, Tool 1400 px), mediane Abweichung der Helligkeit: Rand 0,75 %, innere Korona 0,46 %, mittlere 0,58 %, äußere 0,95 %; Farbe log(R/G), log(B/G) je ≤ 0,16 % |
