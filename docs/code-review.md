# Code-Review Finsternis-Fusion

Review vom 07.12.2026, ausführlicher Bericht als Claude-Dokument:
<https://claude.ai/artifact/7PRikuvmMrnmak6nM8WVaP>

Diese Datei fasst die Befunde zusammen und hält fest, was davon in der
eingecheckten Version 2.6 (`tool/finsternis-fusion.html`) erledigt ist.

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
| **CR3 der 90D ungetestet** | **Offen.** Nur NEF/ARW getestet. LibRaw kann CR3 seit 0.20; ein Test mit einer echten Datei steht aus. |

## Offene Punkte (Stand 07.12.2026)

- CR3 mit echten Dateien der 90D prüfen (Dekodierung, Belichtungszeit/ISO/Blende aus den Metadaten).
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
