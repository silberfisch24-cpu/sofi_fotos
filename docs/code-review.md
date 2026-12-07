# Code-Review Finsternis-Fusion

Review vom 07.12.2026, ausführlicher Bericht als Claude-Dokument:
<https://claude.ai/artifact/7PRikuvmMrnmak6nM8WVaP>

Diese Datei fasst die Befunde zusammen und hält fest, was davon in der
eingecheckten Version (`tool/finsternis-fusion.html`, jetzt v2.9) erledigt ist.

## Hohe Priorität: Korrektheit

| # | Befund | Stand in v2.6 |
|---|--------|---------------|
| 1 | **TIFF-Pfad** kürzte 16-Bit-TIFFs über `UTIF.toRGBA8()` auf 8 Bit und linearisierte mit der sRGB-Kurve; UTIF kam vom CDN (ohne Internet kein TIFF). | Erledigt: 8/16/32-Bit-Float-TIFF direkt aus dem IFD gelesen, Kurve wählbar (linear, sRGB, Gamma 1,8/2,2), UTIF und pako eingebettet. |
| 2 | **Weißabgleich pro Bild** („wie aufgenommen“): bei Auto-WB Farbsprünge zwischen den Belichtungen. | Erledigt: RAW wird ohne WB dekodiert, ein gemeinsamer WB (Referenzbild oder Tageslicht) für alle Bilder. „Je Bild“ bleibt als Option, ist als nicht empfohlen markiert. |
| 3 | **Belichtungsverhältnisse nur aus EXIF**: schon 3–5 % Abweichung erzeugen Ringe an den Zonenübergängen. | Erledigt: Faktoren werden paarweise aus den Bilddaten gemessen (robuster Median, EXIF als Startwert und Plausibilitätsgrenze). |
| 4 | **Clipping-Erkennung erst nach WB und Farbmatrix**: Rotkanal verliert eine Blende, trifft gerade Protuberanzen. | Erledigt: Clipping pro Rohkanal vor WB/Matrix, WB und Matrix danach in Gleitkomma. |

## Mittlere Priorität

| Thema | Befund | Stand in v2.6 |
|-------|--------|---------------|
| Radiale Angleichung | Profil war auf die Mondmitte zentriert, die Korona ist um die Sonnenmitte symmetrisch. | Erledigt: eigene Sonnenmitte (Regler), Profil per Median. |
| PNG-Export | Exportierte die aktuelle Ansicht (Zonen, Einzelbild …). | Erledigt: Export rechnet immer `toneRGB` auf das Ergebnis. |
| Mondsuche | Größte dunkle Region, feste Schwelle, Radius +0,5 px. | Erledigt: Kandidaten nach Rundheit, Kante subpixelgenau über Gradientenmaximum auf radialen Strahlen, robuster Kreis-/Ellipsenfit (Refraktions-Abplattung ≈ 1,8 %). |
| Ablauf | Ausrichtung lief vor der Mondsuche, Modus „nur Mondrandring“ griff nie. | Erledigt: Mond → Ring-Ausrichtung → Mond erneut. |
| Kostenfunktion | `ssd` bevorzugte große Überlappung. | Erledigt: reine Varianz mit Mindestanzahl, Subpixel per Lucas-Kanade. |
| Interpolation | Bilinear, Bilder je nach Versatz unterschiedlich weich. | Erledigt: bikubisch (Catmull-Rom), auf Nachbarwerte begrenzt (kein Überschwingen am Mondrand). |
| JSON-Parameter | Ohne Quellgröße, Halbgrößen-Faktor, Referenzbild, Sonnenmitte, gemessene Belichtungen, Version. | Erledigt: JSON v2.6 mit allen Feldern, zusätzlich in TIFF-`ImageDescription` und PNG-`tEXt`. |
| TIFF-Export | Nur das tonwertgemappte Bild. | Erledigt: zusätzlich lineares 32-Bit-Float-TIFF. |

## Performance und Robustheit

| Befund | Stand in v2.6 |
|--------|---------------|
| Neuer LibRaw-Worker pro Datei | Bis 6 Worker parallel, je Worker mehrere Dateien. |
| Hauptthread blockiert | Fusion und Entwicklung auf der GPU (WebGPU, CPU-Fallback), Verschieben im Worker-Pool. Ausrichtung und Mondsuche laufen noch im Hauptthread. |
| Keine Sperre bei laufender Arbeit | Erledigt (`setBusy`). |
| Objekt-URLs nicht freigegeben | Erledigt. |
| Volle Auflösung im Browser nicht machbar (≈ 3,6 GB für 7 Bilder) | Bleibt so: dafür das Skript in `vollaufloesung/`. |
| CR3 der 90D ungetestet | Erledigt (v2.7): mit 14 echten CR3 getestet. Dabei gefunden: per Doppelklick (file://) blieb die RAW-Dekodierung stumm hängen, weil die LibRaw-WASM geteilten Speicher braucht. Jetzt klare Meldung und `start-tool.bat` / `scripts/serve.py`. |

## QA-Review zu PR 1 (07.12.2026), erledigt in v2.7

| Punkt | Änderung |
|-------|----------|
| Fallback bei Überbelichtung: hatte kein Bild Gewicht, nahm `grp` immer die längste Belichtung, auch wenn das Pixel übersteuert war (Faktor e_lang/e_kurz zu dunkel). | CPU und WGSL: übersteuert (m ≥ hi − 0,15) → kürzeste Belichtung, sonst längste. Regressionstest prüft beide Wege. |
| LibRaw passte den Weißpunkt pro Bild an (`adjust_maximum_thr` Standard 0,75). | `adjustMaximumThr: 0` in `RAW_OPTS`. |
| Quellen fehlten im Repo. | `tool/src/` + `scripts/build.py`; die gebaute HTML ist byte-genau reproduzierbar. |
| Lizenzhinweise fehlten. | `THIRD_PARTY_LICENSES.md`. |
| `computeSeries`: Fehler vor dem `try` sperrten die Oberfläche dauerhaft. | Verschieben und Referenz-Fusion liegen jetzt im `try`. |
| (beim CR3-Test gefunden) Info-Feld zeigte nach „Serien berechnen“ den Mond der letzten Serie. | `moonInfo` wird mit gesichert und wiederhergestellt. |

## Fehler in v2.0–v2.7: RAW nicht linear (behoben in v2.8)

Beim Vergleich Tool gegen rawpy mit echten CR3 aufgefallen: `RAW_OPTS.gamm` war `[1,1]`. Der
WASM-Wrapper erwartet wie LibRaw `params.gamm[6]` sechs Werte und übergeht ein kürzeres Feld
**stillschweigend**; LibRaw wendet dann die Standardkurve BT.709 (Exponent 0,45, Steigung 4,5) an.
Alle RAW-Daten im Tool waren dadurch gammakodiert statt linear. Folgen: HDR-Fusion und
Belichtungsverhältnisse falsch (die gemessenen Faktoren fingen nur einen Teil auf), Korona zu hell
und zu flach, Clip-Grenze effektiv bei einem anderen Rohwert. Fix: `gamm:[1,1,0,0,0,0]`; seitdem
stimmen die dekodierten Pixel exakt (0 Digit) mit rawpy überein. Test: `tests/raw_linear_check.py`.
Einstellungen aus v2.7 (Belichtung, Kompression, Radialausgleich) passen deshalb nicht mehr 1:1.

## v2.9 und Skript für volle Auflösung (PR 3)

- **Radiale Verstärkung stufig**: Die Gain-Tabelle wurde bisher pro Bin konstant angewandt. In der
  Arbeitsauflösung fiel das kaum auf, in voller Auflösung ergab es sichtbare konzentrische Ringe. Jetzt
  wird zwischen den Bin-Mitten linear interpoliert, im Tool (CPU und WGSL) und im Skript gleich.
- **Weißabgleich**: Tageslicht ist jetzt der Standard. Das Referenzbild einer Finsternis hat kein
  neutrales Motiv, und Tageslicht-WB entspricht der Farbe der Korona als gestreutem Sonnenlicht.
- **Flat-Korrektur** (nur Skript, `--flat`/`--flat-dark`): Ohne Flat bleibt die Vignettierung im Bild.
  Sie ist auf die Bildmitte zentriert, die radiale Angleichung aber auf die Sonne, deshalb verfälscht sie
  das Koronaprofil.
- **Serien-Registrierung in voller Auflösung**: vorher mit σ = F glätten, sonst wird die
  Varianz-Kosten an Halbpixel-Lagen verfälscht (synthetisch 1,1 px statt ≤ 0,21 px Fehler).
- QA-Hinweise zu PR 3, erledigt in Skript 1.1 / Tool 2.9.1: Sättigungsmaske aus den Photosites (+2 px),
  Farbvergleich Tool gegen Skript, Speicherangabe, `autoEV` mit interpolierter Gain-Tabelle,
  Kopfkommentar in `tests/raw_dekodierung.js`.
- Messwerte und Tests stehen in [vollaufloesung/README.md](../vollaufloesung/README.md).

## Skript 1.2: Objektivprofil und atmosphärische Dispersion (PR 5)

- Kein Flat vorhanden. Vignettierung und Farbquerfehler kommen aus dem Objektivprofil: Adobe-LCP, falls
  Lightroom installiert ist, sonst der Lensfun-Auszug für das EF 70-300mm f/4-5.6L IS USM. Abgeglichen mit
  lensfunpy.
- Am Mondrand gemessen: Rot und Blau sind gegen Grün um ≈ 0,9 px versetzt, senkrecht und in Gegenrichtung.
  Das ist atmosphärische Dispersion bei 6° Sonnenhöhe (≈ 3,9″, Abschätzung ≈ 4,6″), nicht das Objektiv
  (dort nur ≈ 0,2 px am Mondort).
- Wichtig für die Methode: Nach AHD-Demosaicing ist der Versatz kaum noch messbar, weil AHD die Rot- und
  Blau-Kanten an Grün angleicht. Gemessen wird deshalb auf den Bayer-Ebenen (Halbbild mit Blockmitten-Lage),
  korrigiert wird vor dem Demosaicing (`cfa_plane_warp`).

## Tool 2.10: Objektivprofil und Farbversatz (PR 6)

- Dieselben Modelle wie `vollaufloesung/objektiv.py`, in JavaScript (`lensProfile`, `parseLCP`, `readExif`).
  Lensfun-Auszug als Tabelle im Tool; eine Adobe-LCP-Datei kann man mit den Bildern hineinziehen.
- Vignettierung direkt nach dem Verkleinern auf `f.cam`. Rot und Blau werden einmal neu abgetastet:
  Farbquerfehler, Photosite-Lage in der halben Größe (±0,5 Sensorpixel, aus LibRaw `filters` und `flip`) und
  Dispersion zusammen (`chromaWarp`). Danach Farbe neu anwenden, neu ausrichten, Mond neu suchen.
- Dispersion wird auf einer Kopie gemessen, in der Querfarbfehler und Photosite-Lage schon korrigiert sind.
  Den Modell-Versatz nur rechnerisch abzuziehen ergab in Blau bis 0,3 px Fehler, weil die Randsuche je nach
  Subpixel-Lage zum Raster leicht verschoben misst und die Kanäle dann verschiedene Lagen haben.
- Geprüft an den Testserien: Profil gleich dem Skript (Ecke ×1,101, R −1,02 px, B −0,60 px), Pixelabstand aus
  EXIF 3,2005 µm. Farbversatz in „RAW halbe Größe“ Serie 1 R (−0,30, +0,83), B (+0,21, −0,80) gegen Skript
  R (−0,29, +0,85), B (+0,21, −0,86); Serie 2 R (−0,43, +0,94), B (+0,40, −0,64) gegen R (−0,44, +0,95),
  B (+0,35, −0,65). Bei 1400 px Arbeitsbreite 0,2–0,5 px daneben. Rest nach der Korrektur ≤ 0,15 px. Tool gegen Skript (beide mit
  Korrektur): äußere Korona Versatz −0,2 % (vorher +1,5 % ohne Vignettierung im Tool).

## Tool 2.11 / Skript 1.3: Korona-Filter (PR 7)

- NRGF, FNRGF und Hochpass nach Druckmüller (vereinfacht) in `vollaufloesung/korona_filter.py` und `koronaFilter`
  in `app.js`, gleiche Rechnung. Gleiche Eingabe ergibt im Tool und im Skript dasselbe bis auf Gleitkomma
  (|ln| ≤ 2·10⁻⁶). Wichtig dafür: gleicher (oberer) Median, Geometrie in doppelter Genauigkeit.
- Tool: `S.hdrLin` ist die lineare Fusion, `S.hdr` das gefilterte Bild. Neuer Auftrag `filter` zwischen `merge`
  und `tone`, damit die Regler nicht neu fusionieren. „TIFF 32 lin.“ exportiert `S.hdrLin`.
- QA-Folgepunkte aus PR 6: Bedienfeld im README korrigiert (Mond, nicht Fusion). LCP-Mitte und -Brennweite werden
  bei flip 3/5/6 mitgedreht (Tool und Skript, getestet). Noch offen: Randsuche synthetisch ≈ 8 % zu klein,
  `clip`/`mx` für R/B nicht verschoben (beides vernachlässigbar, siehe Review zu PR 6).

## Offene Punkte (Stand 07.12.2026)

- Streulicht-Halo um den Mond.
- Richtungsabweichung Farbversatz gegen kleine Ellipsenachse (17–30°) mit Christians LCP-Profil erneut ansehen.
- Kopfkommentare in `mergeFrames`, `warpFrame`, `registerSeries`, `toneRGB`, `paramsJSON`.
- sRGB-Kennzeichnung in PNG/TIFF16.

- Echte GPU-Zeiten auf Christians PC (RTX 5070) stehen aus.
- Ausrichtung und Mondsuche laufen single-thread.
- Downloads im Artefakt-Rahmen werden je nach Umgebung blockiert; die lokal geöffnete HTML-Datei hat das Problem nicht.

## Aufnahmebedingungen, die das Verfahren prägen

- 300 mm an der 90D: ≈ 2,2″ pro Pixel in voller Auflösung.
- Feste Montierung ohne Nachführung: Drift ≈ 15″/s, also ≈ 7 px/s in voller Auflösung.
  Eine 1-s-Belichtung ist dadurch um ≈ 7 px verschmiert (nicht korrigierbar).
- Bildfelddrehung ≈ 0,05°/min: innerhalb einer Serie vernachlässigbar, zwischen
  Serien nötig (Ausrichtung mit Drehung im Serien-Modus).
- Mond gegenüber Sonne ≈ 0,5″/s: beim Kombinieren mehrerer Serien liegt der
  Mondrand jeweils woanders. Deshalb Zone A (Rand, Protuberanzen) aus einer Serie,
  Zone B (Korona) gemittelt.
- Sonnenhöhe ≈ 6°: Refraktions-Abplattung ≈ 1,8 % (gemessen 1,9 %), daher Ellipsenfit.
