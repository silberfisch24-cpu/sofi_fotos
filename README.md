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
| `tool/finsternis-fusion.html` | **Finsternis-Fusion v2.9**: interaktives Tool, eine einzige HTML-Datei ohne Internet-Abhängigkeit (gebaut). |
| `tool/src/` | Quellen des Tools: `app.js`, `head.html`, `vendor/` (pako, UTIF, LibRaw-WASM + Worker). |
| `scripts/build.py` | Baut die HTML aus `tool/src/` (`--check` prüft, ob sie aktuell ist). |
| `scripts/serve.py`, `start-tool.bat` | Startet das Tool lokal mit den Headern, die die RAW-Dekodierung braucht. |
| `tests/tool_regression.js` | Regressionstest mit den eingebauten Beispieldaten (Ausrichtung, Mond, Belichtung, CPU = GPU). |
| `vollaufloesung/` | **Skript für volle Auflösung**: wendet das exportierte JSON auf die Original-RAWs an ([Anleitung](vollaufloesung/README.md)). |
| `docs/code-review.md` | Review-Befunde und was davon erledigt ist. |
| `THIRD_PARTY_LICENSES.md` | Lizenzen der eingebetteten Bibliotheken. |
| `docs/bilder/` | Screenshot des Layouts. |

## Finsternis-Fusion (Browser-Tool)

**Start: `start-tool.bat` doppelklicken** (oder `python scripts/serve.py`). Das öffnet
`http://127.0.0.1:8765/finsternis-fusion.html` in Chrome oder Edge. Dann die RAW-Dateien einer
oder mehrerer Serien hineinziehen. Alles läuft lokal; LibRaw (WASM), UTIF und pako sind eingebettet.

Warum der kleine Server: Die LibRaw-WASM rechnet mit Threads und braucht dafür geteilten Speicher
(`SharedArrayBuffer`). Den gibt der Browser nur frei, wenn die Seite mit den Headern
`Cross-Origin-Opener-Policy: same-origin` und `Cross-Origin-Embedder-Policy: require-corp`
kommt. Per Doppelklick auf die HTML (file://) fehlen sie; RAW-Dateien werden dann mit einer
Fehlermeldung abgelehnt (bis v2.6 blieb die Dekodierung stumm hängen). TIFF, JPEG und PNG gehen auch so.

Getestet mit CR3 der EOS 90D (zwei Serien à 7 Bilder, 1/250–1/4 s): Dekodierung,
Belichtungsdaten, Ausrichtung, Mondfit (Abplattung 1,7 %) und Serien-Kombination laufen.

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
   und Versatz auf die bearbeitete Serie registriert und in Zone B gemittelt (Mittel, Median oder
   Kappa-Sigma ab v2.23, siehe vollaufloesung/README.md).
   Serien mit Streulicht am Rand (Diamantring) werden automatisch ausgelassen.
7. **Entwicklung**: Belichtung, Himmel abziehen, Schwarzpunkt, asinh-Kompression, Gamma, Sättigung,
   radiale Angleichung um die Sonnenmitte (Stärke `alpha`), optional schwarze Mondscheibe.
8. **Export**: PNG, 16-Bit-TIFF, 32-Bit-Float-TIFF (linear) und JSON mit allen Parametern. Ein JSON lässt sich wieder öffnen (ab v2.18). Ab v2.19 bleiben die Regler beim Laden von Bildern unverändert; ein vorher geöffnetes JSON gilt auch für danach geladene Bilder (Zonen, Versatz, Referenz, Serien), und mehrere Serien werden erkannt und auf Wunsch automatisch gerechnet und kombiniert. **Export (volle Auflösung)** startet `vollaufloesung/finsternis_voll.py` über `scripts/serve.py` (Ergebnis in `ergebnis/<Zeit>/`, Python-Pakete aus `vollaufloesung/requirements.txt` nötig).
   Das JSON steckt auch im TIFF-Tag `ImageDescription` bzw. im PNG-`tEXt` „Description“.

Fusion und Entwicklung laufen per WebGPU auf der Grafikkarte (sonst auf dem Prozessor),
RAW-Dekodierung und Verschieben parallel in Web Workern. Gerechnet wird in einer
Arbeitsauflösung (bis „RAW halbe Größe“).

**Volle Auflösung**: Im Browser wäre die volle Sensorauflösung zu langsam. Dafür gibt es das Skript
`vollaufloesung/finsternis_voll.py`. Es nimmt das exportierte JSON (oder ein exportiertes TIFF/PNG)
und rechnet dieselben Schritte mit den Original-CR3s in 6984 × 4660 px. Die Anleitung steht in
[vollaufloesung/README.md](vollaufloesung/README.md). Ab Skript 1.2 korrigiert es ohne Flat die Vignettierung und
den Farbquerfehler aus dem Objektivprofil (Lensfun oder Adobe-LCP). Den Farbversatz durch die Atmosphäre
(die Sonne stand 6° hoch) misst es am Mondrand, beides vor dem Demosaicing.

**Neu in v2.11**: Korona-Filter im Bereich Entwicklung: NRGF, FNRGF und ein Hochpass nach Druckmüller. Sie wirken auf
die lineare Fusion vor der Entwicklung, in Ringen um die Sonnenmitte; die Mondscheibe bleibt unverändert. Das Skript
rechnet dieselben Filter (`vollaufloesung/korona_filter.py`, Einstellung aus dem JSON). Der Export „TIFF 32 lin.“
bleibt ungefiltert. Beschreibung der Mathematik: [vollaufloesung/README.md](vollaufloesung/README.md#korona-filter-ab-13).

**Neu in v2.10**: Objektivprofil und Farbversatz auch im Tool (Schalter „Objektivprofil“ und „Farbversatz“ im
Bedienfeld Mond, beide an). Das Objektiv steht in den RAW-Daten; die Vignettierung und der Farbquerfehler kommen
aus dem eingebauten Lensfun-Auszug (EF 70-300mm f/4-5.6L IS USM) oder aus einer Adobe-LCP-Datei, die man zusammen
mit den Bildern ins Fenster zieht (Lightroom: `C:\ProgramData\Adobe\CameraRaw\LensProfiles\1.0`). Rot und Blau
werden auf die Mitte der Bayer-Blöcke gelegt, und der Versatz durch die Atmosphäre wird am Mondrand gemessen.
Gerechnet wird wie im Skript, nur in der Arbeitsauflösung: In „RAW halbe Größe“ stimmt der gemessene Versatz an
beiden Testserien auf ≤ 0,06 px mit dem Skript überein, bei 1400 px Arbeitsbreite nur auf 0,2–0,5 px (ein
Arbeitspixel sind dort 5 Sensorpixel). Das Skript misst den Versatz ohnehin selbst. Ohne Haken bei beiden
Schaltern rechnet das Tool wie v2.9. Rot/Blau auf die Blockmitte legen geschieht, sobald einer an ist.

**Neu in v2.9**: Tageslicht ist jetzt der Standard-Weißabgleich. Die radiale Verstärkung wird zwischen den
Profilstützstellen linear interpoliert; vorher war sie stufig, was in voller Auflösung Ringe ergab.

## Entwicklung

- Quellen in `tool/src/` ändern, dann `python scripts/build.py`; die gebaute HTML mit einchecken.
- Test: `python scripts/serve.py --kein-browser` starten, dann `node tests/tool_regression.js`
  (braucht Node und `npm i playwright`; ohne GPU rechnet Chromium per SwiftShader).
  Geprüft werden Ausrichtung < 0,1 px, Mond < 0,1 px, Belichtungsfaktoren < 1 %, CPU = GPU
  und der Fallback bei überbelichteten Pixeln.
- Korona-Filter: `node tests/tool_korona.js [URL] [Ordner]`, dann `python vollaufloesung/tests/korona_vergleich.py [Ordner]`
  (Eigenschaften der Filter, Tool = Skript bei gleicher Eingabe).
- Objektivkorrektur: `node tests/tool_objektiv.js` (Server wie oben). Profil gleich `objektiv.py` (Lensfun, LCP mit
  versetzter optischer Mitte), Photosite-Lage aus LibRaw `filters`/`flip`, synthetische Mondkante mit verschobenem
  Rot/Blau: gemessen und korrigiert auf ≤ 0,08 Arbeitspixel.
- Kappa-Sigma (v2.23): `python tests/serien_testbilder.py ORDNER --gleich`, dann `node tests/tool_v223.js ORDNER`
  (Mittelwert-Prüfsumme gleich v2.21/v2.22, κ 100 = Mittelwert, eingefügter Ausreißer entfernt, GPU-Pfad aus).
- Leistung messen (v2.24): `python scripts/leistung.py --selbsttest [Ordner]` (Messmodul) und
  `node tests/tool_v224.js ORDNER` (Testbilder `--gleich`; Prüfsumme unverändert, ergebnis/leistung/<Zeit>/ geschrieben).
- Lichter-Knie (v2.25): `node tests/tool_knie.js [URL] [Ordner]`, dann `python vollaufloesung/tests/knie_test.py [Ordner]`
- Protuberanzen-Struktur (v2.28): `node tests/tool_struktur.js [URL] [Ordner]`, dann `python vollaufloesung/tests/struktur_test.py [Ordner]`
  (neue Sitzung an, altes JSON aus und gleiches Bild, Begrenzung beim Laden, GPU = CPU, Tool = Skript).
- Serien-Registrierung (v2.26): `node tests/tool_v226.js` (synthetische Korona mit 2 % und 5 % Rauschen,
  Drehung 0°/0,15°/0,6°; die Log-Bilder werden vor der Suche mit σ 1 Arbeitspixel geglättet wie im Skript, das behebt
  Nebenminima der Drehung, z. B. −0,145° statt ≈ 0° bei Serie 5 und 7 im 18-Serien-Lauf).
- Serien-Hinweise (v2.27/Skript 1.12): `node tests/tool_v227.js` (Plausibilität je Serie: Drehung > 0,1°, Helligkeit
  außerhalb 0,75–1,33, Kappa-Sigma > 20 % verworfen). Das Skript schreibt je Serie `abweichungTool` (Skript minus
  Tool-JSON: Drehung, Versatz und Mond in Arbeitspixeln, Helligkeit) und `hinweis` ins Protokoll; testvarianten
  zeigt beides im Bericht („Vorschau gegen Export“).
- Farbversatz für alle Serien gleich (v2.29/Skript 1.14, Schalter `farbvEinheitlich`, Standard aus):
  `node tests/tool_farbv.js RAWORDNER` (zwei CR3-Serien; aus misst je Serie, an übernimmt den Wert der bearbeiteten
  Serie, aus → an → aus bitgleich). Varianten `farbv_einheitlich_aus/_an` im Katalog.
- Kappa im Export wie Vorschau (v2.30/Skript 1.15, Schalter `kappaArbeitspixel`, Standard aus): nur Vollexport;
  Test `python vollaufloesung/tests/kappa_test.py` (Fälle 7–8), Varianten `kappa_arbeitspixel_aus/_an`.
- Historien-Vorschau (v2.31): Vorschau beim Überfahren in voller Arbeitsauflösung, deckungsgleich mit dem Hauptbild auch
  im Zoom; Speicherbudget 768 MB (RAW halb ≈ 23 Vorschauen à 32 MB, sonst 30), ältere Schritte kursiv ohne Vorschau.
  Test `node tests/tool_historie.js [tool/finsternis-fusion.html] [ALTE_HTML]` (mit alter HTML zusätzlich bitgleich-Prüfung).
- Historie nach Import (v2.32): verzögerte Einträge aus der Zeit vor einem neuen Import (z. B. Beispieldaten beim Start)
  verfallen; Test `node tests/tool_historie_import.js [tool/finsternis-fusion.html] [ALTE_HTML]`.
- Reglerbereiche (v2.33/Skript 1.16): Christians Werte vom 13.12. liegen etwa im mittleren Drittel. Schwarzschwelle
  0,01–1 % (logarithmisch), Sättigungsgrenze 80–100 %, Übergang ab 0–0,09 R, bis 0,02–0,4 R, Schwarzpunkt 0–0,15,
  FNRGF-Ordnung 1–28, Prot.-Luft 0–1,2; beim Einstellen bleibt d1 ≥ d0 + 0,005 R. Ältere JSON mit Werten außerhalb
  laden unverändert (Meldung), Rechnung gleich. Test `node tests/tool_v233.js [tool/finsternis-fusion.html] [ALTE_HTML]`;
  Korona Tool = Skript mit Ordnung 28: `node tests/tool_korona.js URL ORDNER 28`.
- Tempo RAW halb, Schritt A (v2.34, Ergebnis bitgleich): Mondsuche löscht/durchsucht nur das Rechteck der Flutfüllung,
  Farbversatz-Abtastung ohne Allokation je Pixel. Test `node tests/tool_tempo.js RAWORDNER` (eine CR3-Serie; vergleicht die
  alten Fassungen v2.33 mit den neuen bitweise und misst die Zeiten). Plan: `plaene/beschleunigung_raw_halb.md` (Projektordner).
- Tempo Schritt B (v2.35, bitgleich): Hot-Pixel, Verkleinern, Vignettierung und die Farbversatz-Abtastung laufen im
  Worker-Pool parallel (Pool = Threads − 2, höchstens 12). tool_tempo.js prüft Pool gegen Hauptthread bitweise.
- Tempo Schritt C (v2.36, bitgleich): RAW-Pixel nativ über serve.py (rawpy, dieselbe LibRaw), wenn beim Vollexport ein
  RAW-Ordner eingetragen ist; der Server liest die Dateien selbst (Name, Größe, Änderungszeit müssen passen), Metadaten
  weiter aus LibRaw-WASM. Die erste Datei je Sitzung wird mit WASM bitweise verglichen, bei Abweichung gilt WASM.
  Ohne rawpy, ohne Ordner oder per Doppelklick geöffnet: wie bisher WASM. tool_tempo.js vergleicht alle Dateien.
- Tempo Schritt D (v2.37, bitgleich): Fusion (auch Mittelwert/Median mit > 8 Serien) und Kappa-Sigma rechnen zeilenweise im
  Worker-Pool; ausgerichtete Bilder und Serienergebnisse liegen dafür in SharedArrayBuffer. Kastenmittel der σ-Karte zeilen-
  bzw. spaltenweise in derselben Summenreihenfolge. Test `node tests/tool_fusion_pool.js ORDNER` (3 Testserien aus
  `serien_testbilder.py --gleich` oder CR3): Pool gegen Hauptthread bitweise, je Modus. Sicherheit serve.py:
  `python tests/serve_sicherheit.py`.
- Tempo Schritt E (v2.38, bitgleich): Korona-Filter NRGF/FNRGF: die Ring-Statistik bleibt im Hauptthread (Summen in fester
  Reihenfolge), m und s je Pixel (2K Winkelfunktionen je Pixel) rechnet der Pool bandweise. Hochpass unverändert.
  tool_fusion_pool.js prüft NRGF, FNRGF 12 und 28 gegen den Hauptthread.
- FNRGF am Bildrand (v2.39/Skript 1.17): Ringe unter 60 % Sektor-Abdeckung außerhalb des letzten Rings mit Fourier-Fit
  übernehmen dessen Form, nur die Ordnung 0 wird an die vorhandenen Sektoren angepasst. Vorher galt dort der Mittelwert
  der vorhandenen Sektoren, m sprang (Kreisbogen ≈ 6,75 R, 0,26/255, mit Tiefenkurve sichtbar). Innerhalb davon bitgleich
  (s̄ weiter aus der alten Ganz-Ring-Streuung). Prüfung: `tests/tool_korona.js` + `korona_vergleich.py`.
- RAW-Dekodierung gegen LibRaw/rawpy: `python tests/raw_linear_check.py <RAW-Datei>` (braucht
  `pip install rawpy numpy` und Node mit Playwright). Erlaubt ist höchstens 1 Digit Abweichung.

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
| `parameter.serienKappa` | κ für `ansicht.serienModus` = `kappa` (2…5, Standard 3; ab v2.23). Fehlt der Wert, gilt 3. |
| `parameter.himmel` | Himmel abziehen (0…1,5; Tool-Standard 1 ab v2.12). Himmel = Median je Kanal im dunkelsten Profilring ab 2 R, vor dem Radialausgleich abgezogen. Fehlt der Wert (JSON vor v2.12), zieht das Skript nichts ab. |
| `bilder[]` | je Bild: `datei`, `t`, `evc`, `belichtungGemessen`, `zoneA`, `zoneB`, `dx`, `dy` |
| `serien[]` | je Serie: `dateien`, `verwendet`, `drehungGrad`, `versatz`, `helligkeit`, `mond`, `farbversatz` |
| `parameter.filterArt` … | Korona-Filter: `filterArt` (`aus`, `nrgf`, `fnrgf`, `hochpass`), `filterStaerke`, `filterOrdnung` (FNRGF), `filterDetail` (Hochpass) |
| `objektiv` | `an`, `objektiv`, `brennweite`, `blende`, `pixelMm`, `quelle` (Lensfun/LCP), `vignettierung`, `farbquerfehler`, `blockmitte`, `farbversatz` (bearbeitete Serie) |
| `…farbversatz` | `R`, `B` = Versatz Rot bzw. Blau gegen Grün in Pixeln voller Auflösung, `sR`, `sB` Standardfehler, `angewandt`, `richtungGrad`, `kleineAchseGrad`, `abweichungGrad` |
