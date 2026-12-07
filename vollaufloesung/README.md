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
| `--objektiv auto\|lcp\|lensfun\|aus` | Vignettierung und Farbquerfehler aus dem Objektivprofil (siehe unten), Standard `auto` |
| `--lcp DATEI` / `--lensfun DATEI` | bestimmtes Adobe-LCP- bzw. Lensfun-XML statt automatischer Wahl |
| `--farbversatz auto\|messen\|aus` | Farbversatz Rot/Blau gegen Grün am Mondrand messen und vor dem Demosaicing korrigieren |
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

## Objektivkorrektur ohne Flat (ab Version 1.2)

Das Objektiv wird aus den EXIF-Daten gelesen (bei der 90D aus den CR3-Boxen `CMT1`/`CMT2`): Name, Brennweite,
Blende und Pixelabstand. Dazu sucht das Skript ein Profil:

1. **Adobe-LCP**, wenn Lightroom oder Camera Raw installiert ist (`%ProgramData%\Adobe\CameraRaw\LensProfiles\1.0`,
   `%AppData%\…`, unter macOS `/Library/Application Support/…`), oder mit `--lcp` angegeben.
2. Sonst **Lensfun**: Für das EF 70-300mm f/4-5.6L IS USM liegt der Auszug aus der Lensfun-Datenbank bei
   (`objektive/lensfun_auszug.xml`, CC BY-SA 3.0). Andere Objektive: ganze Lensfun-XML mit `--lensfun`.

Daraus wird korrigiert:

- **Vignettierung**: Bild / V(r) mit V = 1 + k1·r² + k2·r⁴ + k3·r⁶, auf den Rohkanälen vor der Fusion.
  Bei 300 mm und f/8 macht das in der Bildecke ×1,10 aus. Ein Flat (`--flat`) hat Vorrang.
- **Farbquerfehler des Objektivs**: Rot und Blau sind gegenüber Grün radial skaliert (300 mm: in der Ecke
  Rot −1,0 px, Blau −0,6 px). Korrigiert wird auf den Bayer-Rohdaten **vor** dem Demosaicing:
  Die Rot- und Blau-Photosites werden neu abgetastet (bikubisch in ihrer Teilebene), dann demosaikt LibRaw.
  Nach dem Demosaicing ginge das nicht mehr sauber, weil AHD die Kanten von Rot und Blau an Grün angleicht
  und dabei Farbsäume erzeugt.

Geprüft gegen lensfun selbst (lensfunpy): Vignettierung ≤ 0,005 %, Farbquerfehler ≤ 0,001 px Abweichung
(`tests/objektiv_test.py`).

## Farbversatz durch die Atmosphäre

Die Sonne stand nur ≈ 6° hoch. Die Luft bricht Blau dort stärker als Rot (atmosphärische Dispersion):
Am Mondrand liegen Blau und Rot einige Bogensekunden gegeneinander versetzt, entlang der Senkrechten.
Das ist ein nahezu gleichmäßiger Versatz über das ganze Bild (Grenzen siehe unten), keine radiale Skalierung, und es steht in keinem
Objektivprofil. Das Skript misst ihn deshalb **pro Serie am Mondrand**:

1. Alle Bilder der Serie schnell in halber Größe dekodieren, mit Objektivkorrektur und mit Rot/Blau auf die
   Mitte jedes 2×2-Bayer-Blocks gelegt (sonst stecken ±0,5 px Photosite-Lage in der Messung).
2. Im kürzesten Bild mit sauberem Rand den Rand je Kanal auf ≈ 1100 Strahlen suchen (wie die Mondsuche,
   aber ohne Weißabgleich, je Rohkanal) und je Kanal einen robusten Kreis anpassen.
3. Versatz = Kreismitte Rot bzw. Blau minus Kreismitte Grün. Korrigiert wird er nur, wenn er größer ist als
   0,1 px und als 3 Standardfehler.
4. Beim eigentlichen Dekodieren werden die Rot- und Blau-Photosites um diesen Versatz verschoben, also auch
   vor dem Demosaicing.

Gemessen an den beiden Testserien (volle Auflösung): Rot (−0,29, +0,85) px und Blau (+0,21, −0,86) px in Serie 1,
Rot (−0,44, +0,95) px und Blau (+0,35, −0,65) px in Serie 2, jeweils ±0,11 px. Der Abstand Rot–Blau beträgt
≈ 1,8 px ≈ 3,9″. Die Abschätzung nach der Brechzahl der Luft (Ciddor) für 6° Höhe, ≈ 970 hPa und 30 °C
liefert für die Bandmitten 465 nm und 600 nm ≈ 4,6″. Nach der Korrektur bleibt im Halbbild ≤ 0,2 px übrig.
Plausibilitätsprüfung im Protokoll: Dispersion und Refraktions-Abplattung wirken beide entlang der Senkrechten,
die Richtung Blau→Rot muss also mit der kleinen Achse der Mondellipse übereinstimmen (`richtung_grad`,
`kleine_achse_grad`, `abweichung_grad` unter `farbversatz`). An den Testserien: Blau→Rot 106° bzw. 116°,
kleine Achse 83° bzw. 87°, also 23° bzw. 30° Abweichung. Das ist mehr als die Messunsicherheit der Richtung
(≈ 5°). Mögliche Ursachen: ein Rest-Querfarbfehler, den das Lensfun-Profil (mit einer anderen Kamera erstellt)
nicht abbildet und der radial von der Bildmitte zum Mond wirkt, oder ein systematischer Fehler der
Ellipsenachse (die Abplattung ist nur 1–2 % groß und schwankt zwischen den Serien). Die Korrektur selbst ist
davon nicht betroffen: Sie verschiebt um den gemessenen Vektor, unabhängig von seiner Ursache.

Grenzen der Korrektur:
- **Feldabhängigkeit:** Die Dispersion wächst mit der Refraktion, also zum Horizont hin. Über den Bereich der
  Korona (±0,5° um den Mond) ändert sich der Versatz bei 6° Sonnenhöhe um etwa ±8 %, bis zum oberen und
  unteren Bildrand (±1,4°) um etwa ±20 %. Gemessen wird am Mondrand; in der Korona bleibt ein Rest von
  ≲ 0,1 px gegen Grün.
- **Bandbreite:** Jeder Farbkanal ist breitbandig (≈ 80–100 nm). Innerhalb eines Kanals ist das Bild deshalb
  ebenfalls senkrecht verschmiert, geschätzt über die Kanalbreite etwa 1 px in Blau und 0,5 px in Rot (volle
  Auflösung). Eine Verschiebung je Kanal korrigiert nur
  die Lage der Kanäle zueinander, nicht diese Verschmierung.

Am Rand steht auch die rote Chromosphäre. Sie ist echt und liegt nur auf einer Seite, der robuste Kreisfit
gewichtet sie deshalb herunter.

## Flat-Korrektur

Ein Flat ist nicht nötig, wenn das Objektivprofil passt (siehe oben). Ohne Flat und ohne Profil bliebe die
Vignettierung im Bild. Sie ist zur Bildmitte zentriert, nicht zur Sonne, und verfälscht deshalb die radiale
Angleichung der Korona. Mit `--flat` (einige RAWs einer gleichmäßig hellen Fläche, gleiche Optik, Blende und Fokus) und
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

- **Objektivprofil und Farbversatz** hat das Tool ab 2.10 auch, aber in der Arbeitsauflösung und nach LibRaw
  half_size statt vor dem Demosaicing. Das Skript misst den Farbversatz selbst (`--farbversatz auto`) und übernimmt
  ihn nicht aus dem JSON. Für den Vergleich Tool gegen Skript beide mit Korrektur rechnen, oder das Tool mit beiden
  Schaltern aus und das Skript mit `--objektiv aus --farbversatz aus`.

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
| Objektiv und Farbversatz | `python tests/objektiv_test.py` | Vignettierung und Farbquerfehler gleich lensfun; LCP-Leser; synthetisches Bayer-Mosaik mit bekanntem Versatz: gemessen ≤ 0,08 px daneben, nach Korrektur ≤ 0,16 px Rest |
| Tool gegen Skript | `python tests/vergleich_tool.py <tool-HDR> <skript_linear32.tif> <parameter.json>` | echte CR3 (2 Serien, Skript voll, Tool 1400 px), mediane Abweichung der Helligkeit: Rand 0,75 %, innere Korona 0,46 %, mittlere 0,58 %, äußere 0,95 %; Farbe log(R/G), log(B/G) je ≤ 0,16 % |
