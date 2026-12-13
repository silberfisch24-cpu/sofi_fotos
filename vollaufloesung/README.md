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
| `<name>_linear32.tif` | lineares HDR, 32 Bit float, vor Korona-Filter und Entwicklung (für eigene Weiterverarbeitung) |
| `<name>_vorschau.png` | kleine Vorschau |
| `<name>_protokoll.json` | alle gemessenen Werte: Versätze, Belichtungsfaktoren, Mondfit, Serien-Registrierung, ausgelassene Serien, Laufzeiten |

## Optionen

| Option | Bedeutung |
|--------|-----------|
| `--aufloesung voll\|halb` | `halb` = LibRaw half_size, etwa 4× schneller (zum Probieren) |
| `--demosaik AHD` | Demosaik-Verfahren in voller Auflösung (AHD, DCB, DHT, AAHD, VNG, PPG, LINEAR) |
| `--serien json\|alle\|keine` | Serien wie im Tool gewählt, alle im Ordner gefundenen Serien, oder nur die bearbeitete Serie |
| `--mittelung json\|mittel\|median\|kappa` | Mittelung der Korona (Zone B) über die Serien (kappa ab 1.9, siehe unten) |
| `--leistung` | Laufzeit, Speicher (echte Spitze), CPU- und GPU-Last je Phase messen → `<name>_leistung.json/.md` (ab 1.10; braucht psutil, GPU über nvidia-smi). Ändert nichts am Bild |
| `--kappa` | κ für `--mittelung kappa` (Standard: `parameter.serienKappa` aus dem JSON, sonst 3) |
| `--neu-ausrichten` | Versätze nicht aus dem JSON übernehmen, sondern ganz neu suchen |
| `--objektiv auto\|lcp\|lensfun\|aus` | Vignettierung und Farbquerfehler aus dem Objektivprofil (siehe unten), Standard `auto` |
| `--lcp DATEI` / `--lensfun DATEI` | bestimmtes Adobe-LCP- bzw. Lensfun-XML statt automatischer Wahl |
| `--filter json\|aus\|nrgf\|fnrgf\|hochpass` | Korona-Filter vor der Entwicklung (Standard: wie im Tool gewählt); das lineare TIFF bleibt ungefiltert |
| `--filter-staerke S` | Stärke des Filters 0…1 (Standard: wie im Tool) |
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


**Für alle Serien gleich** (Schalter `parameter.farbvEinheitlich`, Tool „für alle Serien gleich“, Standard aus): Nur die
bearbeitete Serie wird gemessen, die weiteren Serien übernehmen ihren Wert (Protokoll `uebernommen: true`). Die
Dispersion ändert sich in den 57 s der Totalität nur um ≈ 2 % (Höhe −0,14° bei z ≈ 84°: ≈ 0,09″ ≈ 0,04 px), eine
Einzelmessung je Serie streut 0,12–0,3 px; bei weiteren Serien wirkt der Farbversatz nur in der Korona (Zone B).
Das Skript spart die Probe-Dekodierung in voller Auflösung, gemessen ≈ 6 s je Serie (halb; 5 Serien 196 → 115 s).
## Korona-Filter (ab 1.3)

Wahlweise ein Strukturfilter auf der linearen Fusion, vor der Entwicklung (`korona_filter.py`, im Tool dieselbe
Rechnung). Alle drei arbeiten auf L = ln(Y) und ändern die Farbe nicht (RGB · exp(L′ − L)). Längen sind in
Mondradien R angegeben, damit Tool und Skript bei verschiedener Auflösung dasselbe tun. Ringe liegen um die
Sonnenmitte, die Mondscheibe bleibt. Ab Skript 1.6 blendet der Filter zwischen 0,98 R und R ein (vorher R bis 1,01 R:
der hellste Ring direkt am Rand blieb ungefiltert und stand als gelber Saum vor der abgedunkelten Korona).
Ab Skript 1.7 (Tool v2.20) bekommen Ringe, die der Mond nur teilweise anschneidet (Abplattung, Versatz Mond/Sonne),
bei NRGF und FNRGF keine eigene Statistik mehr; Mittel und Streuung des ersten voll abgedeckten Rings gelten nach innen
weiter. Vorher stand dort die Streuung des ganzen Rings (mit der Winkelabhängigkeit, an 9380–9386 etwa 8-mal zu groß),
der Filter halbierte bis ≈ 1,03 R die Feinstruktur, und am Mondrand lag ein strukturloses Band mit scharfer Kante.

Protuberanzen-Schutz (ab 1.6, im Tool „Protuberanzen schützen“, JSON `protSchutz`, Standard an): Wo das Verhältnis
R/G zwischen 3 und 6 liegt (Korona ≈ 1,6, Protuberanzen 13–27, gemessen an 9380–9386), wird die Filterwirkung weich
bis auf 0 zurückgenommen, nur bis 1,3 R. Die Maske wird nicht aufgeweitet: Sonst bleibt ungefilterte Korona als
heller Rand um die Protuberanz stehen.

Himmel vor dem Filter (ab 1.8 / Tool 2.22, im Tool „Himmel vor dem Filter“, JSON `himmelVorFilter`, Standard aus):
Ohne den Schalter wird der Himmel nach dem Filter am gefilterten Bild gemessen und abgezogen; der Filter normiert
außen dann vor allem Himmel und dessen Rauschen (bei 3 R ≈ 80 % des Signals). Mit dem Schalter wird der Himmel je
Kanal am ungefilterten Bild gemessen (gleiche Stelle: dunkelster Ring ab 2 R), mit „Himmel abziehen“ skaliert und
vor dem Filter abgezogen, mit weichem Boden je Kanal hs = ½·(x + √(x² + ε²)), ε = 2σ. σ ist das Pixelrauschen im
Himmelsring (Grün, Differenzen über 0,02 R, 1,4826·MAD/√2) in der Auflösung, die gefiltert wird. Ein harter Boden
max(x, ε) setzte ≈ 98 % der Himmelspixel auf genau ε (Ringstreuung 0 außen, Kante). Die Entwicklung zieht danach
nichts mehr ab; der Radialausgleich bleibt am abgezogenen Himmel begrenzt. Protokoll: `himmelVorFilter` mit
Himmel, σ, ε und σ umgerechnet auf R = 100 px. Hinweise: Derselbe Reglerwert zieht weniger ab, weil der Himmel vor dem
Filter 3–4× dunkler gemessen wird; der Hintergrund wird nicht von selbst schwarz (der Filter hebt auch den Rauschboden
an), schwarz über den Schwarzpunkt. Der Außenbereich hängt bei aktivem Filter von der Auflösung ab (s(r) ist dort
überwiegend Rauschen), die Tool-Vorschau zeigt außen also nicht genau das Ergebnis in voller Auflösung.

Lichter-Knie (ab 1.11 / Tool 2.25, im Tool „Lichter-Knie“ mit „Knie ab“ und „Knie Weißpunkt“, JSON `knie`, `knieK`,
`knieW`). **Standard in neuen Tool-Sitzungen: an; ältere JSON ohne den Schlüssel: aus** (gleiches Bild wie beim damaligen
Export; das Skript nimmt ohne Schlüssel ebenfalls aus). Ohne Knie endet die Tonkurve bei Y = 1: Protuberanzen
(bei Christians Look nach Verstärkung Y bis ≈ 13) sind darüber flach weiß, Rot wird einzeln abgeschnitten (flach pink,
heller Saum). Mit Knie wird die Kurve über Y = 1 fortgesetzt (über der LUT, Y > 8, direkt gerechnet) und danach der
hellste Kanal m oberhalb k mit f(m) = k + (m − k)/(1 + (m − k)/c), c = (1 − k)(W − k)/(W − 1), gestaucht; alle drei Kanäle
× f(m)/m, Farbton und Sättigung bleiben. f(k) = k, f'(k) = 1, f(W) = 1, streng monoton; W ist fest (nicht das
Bildmaximum), Vorschau = Export. Unter k (0,9) bleibt alles pixelgleich; bei Christians Look ändert das Knie außerhalb
der Protuberanzen nur einen schmalen Saum am Mondrand (1,00–1,06 R), wo heute geclippte rote Chromosphäre sichtbar wird.
Die Protuberanz liegt danach in den obersten Stufen (0,999…1): rot statt pink, aber noch ohne sichtbare Innenstruktur.
Im PNG (8 Bit) liegen 0,9…1 auf ≈ 25 Stufen (Bänder möglich); zur Weiterbearbeitung TIFF 16. Protokoll: `knie`.

Protuberanzen-Struktur (ab 1.13 / Tool 2.28, im Tool „Prot.-Struktur“ mit „Prot.-Struktur“ (Stärke a) und „Prot.-Luft“
(h), JSON `struktur`, `strukturA`, `strukturLuft`; `prot_struktur.py`). **Standard in neuen Tool-Sitzungen: an; ältere
JSON ohne den Schlüssel: aus.** Wirkt nur zusammen mit dem Lichter-Knie (ohne Knie übersprungen). Das Knie legt die Protuberanz glatt und farbtonrichtig knapp unter Weiß; ihre
Innenstruktur (in den Rohdaten ≈ 3 EV) holt diese Ebene als reine Helligkeit zurück: S = ln m − G_σ(ln m) auf dem hellsten
Kanal der linearen Daten nach dem Himmel, in der Rotmaske R/G > 3,25 (ungefiltert, R < Abstand < 1,5 R), um e verkleinert
und mit f weich ausgeblendet; Faktor exp(m·(a·S − h)) nach dem Knie für alle Kanäle, über 1 durch das Maximum geteilt.
Längen in R: σ = 0,006946 R, e = f = 0,013893 R, R/G-Glättung 0,004631 R (3, 6, 2 px bei R = 431,9 px voll). Gerechnet im
Kasten Mond ± 1,6 R (voll ≈ 2 Mpx, < 1 s). Am Vollexport 20261212 ändert die Ebene 2106 Pixel (bis 1,07 R) und gleicht dem
Labor (σ 3, weich) bis 6·10⁻⁴. Bekannt: Um den Kern bleibt ein heller Rand von ≈ e (dort entstünde sonst ein dunkler
Umriss); Protuberanzen schmaler als ≈ 2e bekommen nur das Knie; a > 1,5 wirkt fleckig. In 1400 px Arbeitsauflösung ist
σ < 1 Pixel: dort nur grob (Karte gegen voll: Korrelation 0,88), aussagekräftig ab RAW halbe Größe (Korrelation 0,996,
gleicher Umfang; Tool meldet das). Stärke beim Laden auf ≤ 2, Luft auf
0…1,2 begrenzt (mit Meldung; bis Skript 1.15: 0…0,6). Protokoll: `struktur`.

| Filter | Rechnung | Einstellungen |
|--------|----------|---------------|
| NRGF (Morgan, Habbal & Woo 2006) | je Ring (Breite R/100) Mittel m(r) und Streuung s(r) von L; L_f = m̄ + s̄·(L − m)/s, m̄ = m(1,25 R), s̄ = Median s(r) | Stärke (Mischung mit dem Original) |
| FNRGF (Druckmüllerová, Morgan & Habbal 2011) | wie NRGF, m und s zusätzlich als Fourier-Reihe im Positionswinkel (64 Sektoren, gewichtete kleinste Quadrate) | Stärke, Ordnung K (Standard 8) |
| Hochpass nach Druckmüller (vereinfacht) | Bänder D_k = B_(k−1) − B_k mit Gauß σ = R·(0,015; 0,04; 0,1; 0,25), jedes Band durch seinen örtlichen Effektivwert geteilt und mit dem typischen Wert wieder skaliert (untere Grenze 0,5 ×) | Stärke, Detail (Standard 2) |

Einzelheiten:
- FNRGF: Strafterm 10⁻³·k²·Σw je Ordnung, obere Hälfte der Ordnungen mit Kosinus gedämpft. In Ringen, die das Bild
  nur teilweise abdeckt (Ecken), wird die Winkelabhängigkeit zwischen 90 % und 60 % gültiger Sektoren ausgeblendet.
  Ohne das schwingt die Reihe auf dem Teilbogen auf; ein harter Wechsel war als Kreisbogen im Bild zu sehen.
  Unter 60 % (rechter Bildrand ab ≈ 6,5 R) übernimmt ein Ring die Form des letzten Rings mit Fit, nur die Ordnung 0
  wird an die vorhandenen Sektoren angepasst (ab 1.17). Bis 1.16 galt dort nur deren Mittelwert; ihm fehlte die
  abgeschnittene, hellere Seite, und m sprang (Kreisbogen ≈ 6,75 R).
- Hochpass: Die Normierung gleicht Kontraste an. Schwache Strahlen werden relativ zu starken deutlicher, eine einzelne
  starke Struktur wird dagegen auf ihr Umfeld heruntergeregelt. Den großräumigen Abfall behält er; den gleicht wie
  bisher der Radialausgleich der Entwicklung aus.
- Gauß als drei Boxfilter (Kovesi), Null-Rand, normierte Faltung; Änderung je Pixel höchstens ±ln(10⁴).
- NRGF und FNRGF heben den Himmel auf die Helligkeit der inneren Korona: Bei Stärke 1 ist der Hintergrund hell. Mit
  der Stärke (z. B. 0,5–0,8) bleibt ein Teil des natürlichen Abfalls.
- Laufzeit in voller Auflösung (6984 × 4660): NRGF ≈ 5 s, FNRGF ≈ 20 s, Hochpass ≈ 20 s.

## Serien per Kappa-Sigma mitteln (ab 1.9, Tool v2.23)

Standard bleibt der Mittelwert. Kappa-Sigma ist für viele Serien (bis 18 à 7 Bilder) gedacht und entfernt
einzelne Ausreißer, die der Mittelwert mitschleppt (kosmische Treffer, Reste von Heißpixeln, Registrierfehler an
Kanten), ohne den Rauschnachteil des Medians.

| Schritt | Rechnung |
|---|---|
| Werte je Pixel | wie beim Mittelwert: Zone-B-Wert der bearbeiteten Serie + jede weitere Serie mit Abdeckung außerhalb ihres Mondkreises `r·(1+d0)` |
| Entscheidung | auf der Luminanz Y (Rec. 709); verworfen wird immer das ganze RGB-Tripel (keine Farbsprünge) |
| Serien-Versatz | o_s = Median(Y_s − Y_ref) im Ring 2,5–4 R; der Himmel ändert sich zwischen den Serien (an C2/C3 stark). Nur für die Entscheidung abgezogen, nicht im Ergebnis |
| σ-Karte | je Pixel s = c(n)·MAD (n Werte), c(n) aus einer Monte-Carlo-Tabelle (n = 3…32); dann Kastenmittel ±4 Arbeitspixel (Skript ±4·F) über gültige Pixel. Bei n = 18 streut die Schätzung ≈ 6 % |
| Verwerfen | 2 Runden: Zentrum = Median, dann Mittel der Überlebenden; raus, wenn \|Y − o − Zentrum\| > κ·σ. Bleiben weniger als die Hälfte, zählen alle |
| Ergebnis | Mittel der Original-RGB der Überlebenden. Wird nichts verworfen oder hat ein Pixel nur 2 Werte, ist es exakt der Mittelwert |

Simulation (Gauß, σ eines Bildes = 1, 18 Serien): Mittel 0,236, Median 0,284 (+20 %), Kappa-Sigma κ 3 ≈ 0,24
(+1…4 %), Fehlwürfe bei reinem Rauschen 0,3 %. Flächiges Streulicht von 1–3 σ je Pixel kann kein
pixelweises Verfahren entfernen; das macht die Streulicht-Prüfung über 24 Sektoren. Den großen Gewinn bringen
mehr Serien (18 statt 2: Rauschen ×0,33) und eine Schwarzschwelle `lo` von 0,1 % statt 0,4 %
(14–21 % weniger Rauschen bei 2–4 R, gemessen; wirkt auch auf Zone A, darum nicht Standard).
Das Protokoll (`kappa`) nennt je Serie Versatz und Anteil verworfener Werte; über 5 % wird markiert.
Im Tool rechnet Kappa-Sigma auf der CPU (die GPU-Fusion übernimmt nur Mittelwert/Median bis 8 Serien).

**Entscheidung im Arbeitspixel-Maßstab** (Skript 1.15, Schalter `parameter.kappaArbeitspixel`, Tool „Kappa im Export
wie Vorschau“, Standard aus): Je Ausgabepixel rauscht jeder Serienwert ≈ F-mal stärker als in der Vorschau
(Flächenmittel auf Arbeitsauflösung), flächiges Streulicht aber nicht. Darum verwirft der Export ohne Schalter weniger
Streulicht als die Vorschau zeigt. Mit Schalter entscheidet das Skript auf k×k-Kastenmitteln von Y
(k = 2·round(F/2)+1: halb 3, voll 5, Mittel nur über abgedeckte Pixel, float64), σ = c(n)·MAD derselben Kastenwerte;
verworfen und gemittelt werden weiter die ungeglätteten RGB-Tripel je Pixel. Blockweise aus dem Memmap-Cache.
Simulation an CR3 (Serie 4 + 5, 7, 9, 18, halb): Serie 18 je Pixel 37 % verworfen, mit Kasten 74 %, Tool 73 %;
Streulicht-Rest (p95, gegen das Mittel ohne Serie 18) 2,4 → 0,9 % bei 1,5–2,5 R, Rauschen gleich.
Einschränkung: Ein einzelner Ausreißerpixel wird im Kasten auf ≈ 1/k² verdünnt und nicht mehr verworfen; das fängt
der Hot-Pixel-Filter je Bild (kosmische Treffer sind bei ≤ 1/4 s selten).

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
| Lichter-Knie | `python tests/knie_test.py [Ordner von tests/tool_knie.js]` | Formel f(k)=k, f'(k)=1, f(W)=1, monoton (20 Paare k, W); Knie aus = kerne.tone aus main pixelgleich; an: unter k unverändert, Farbton ≤ 2·10⁻³ ln, Struktur über Y = 1 und Y = 8 (Rangkorrelation ≥ 0,98); Tool = Skript an/aus ≤ 1 Stufe von 65535 |
| Protuberanzen-Struktur | `python tests/struktur_test.py [Ordner von tests/tool_struktur.js]` | JSON ohne Schlüssel = aus, Grenzen; ohne Karte = kerne.tone aus main pixelgleich; synthetisch: Maske nur an der Rotfläche, nicht im Mond, nicht über 1,5 R, außerhalb bitgleich, Kern mehr Umfang, Farbton ≤ 0,02 ln; Tool = Skript: Karte ≤ 10⁻³, Ausgabe ≤ 2 Stufen |
| Kappa-Sigma | `python tests/kappa_test.py` | Mittelwert unverändert; Kappa-Sigma = Mittelwert bei 2 Serien und bei κ 100; 18 Serien: Rauschen ×1,007 (Median ×1,20); Ausreißer 30 σ entfernt; Himmelsversatz 3 σ einer Serie: 0,3 % verworfen; kappaArbeitspixel aus bitgleich, flächiges Streulicht 1,2 σ: je Pixel 2 %, Kasten 40 % (von 50 %) verworfen |
| Synthetische Regression | `python tests/regression_synthetik.py [Arbeitsordner]` | 3 Serien, Drehung 0/0,6/1,2°, Streulicht in Serie 3; Versätze ≤ 0,18 px, Mond ≤ 0,04 px, Belichtung ≤ 0,7 %, Registrierung ≤ 0,21 px, Serie 3 ausgelassen |
| Korona-Filter | `python tests/korona_vergleich.py [Ordner von tests/tool_korona.js]` | NRGF macht ein radiales Profil flach (Ringmittel ±0,001), FNRGF entfernt cos 2θ (0,50 → 0,005), Hochpass gleicht Strahlkontraste an (8,8 → 3,2); Tool = Skript bei gleicher Eingabe: \|ln(Tool/Skript)\| ≤ 2·10⁻⁶; mit Himmel vor dem Filter (FNRGF) Himmel, σ, ε ≤ 10⁻³ relativ, Ergebnis 99 % ≤ 10⁻⁶ |
| Objektiv und Farbversatz | `python tests/objektiv_test.py` | Vignettierung und Farbquerfehler gleich lensfun; LCP-Leser (auch Hochformat); synthetisches Bayer-Mosaik mit bekanntem Versatz: gemessen ≤ 0,08 px daneben, nach Korrektur ≤ 0,16 px Rest |
| Tool gegen Skript | `python tests/vergleich_tool.py <tool-HDR> <skript_linear32.tif> <parameter.json>` | echte CR3 (2 Serien, Skript voll, Tool 1400 px), mediane Abweichung der Helligkeit: Rand 0,75 %, innere Korona 0,46 %, mittlere 0,58 %, äußere 0,95 %; Farbe log(R/G), log(B/G) je ≤ 0,16 % |

## Testvarianten (Regressionsprüfung, `testvarianten.py`)

Mit `--leistung` misst jeder Lauf zusätzlich Laufzeit, RAM-Spitze, CPU- und GPU-Last; `bericht.md` bekommt eine Tabelle
„Leistung“, Einzelheiten je Phase stehen in `<variante>/<variante>_leistung.md`.

Rechnet eine feste Liste von Varianten (`tests/varianten.json`) mit diesem Skript auf denselben RAWs und vergleicht
sie, damit eine Änderung nichts kaputtmacht, was vorher gut war. Standard ist halbe Auflösung (≈ 4× schneller).

```bat
rem einmal vor einer Änderung: Referenz einfrieren
vollaufloesung\testvarianten.bat einstellungen\2026-12-12_christian_v2.18.json "C:\...\SoFi_raw" --einfrieren
rem nach jeder Änderung (git pull): gleicher Aufruf ohne --einfrieren
vollaufloesung\testvarianten.bat einstellungen\2026-12-12_christian_v2.18.json "C:\...\SoFi_raw"
```

Ergebnis in `ergebnis\tests\<Datum_Uhrzeit>_halb\`:

| Datei | Inhalt |
|------|--------|
| `bericht.md` | Tabelle: jede Variante gegen die Basis (Erwartung „gleich“/„anders“) und gegen die eingefrorene Referenz, Kennzahlen je Ring um den Mond |
| `kennzahlen.json` | dieselben Werte maschinenlesbar |
| `kontaktbogen__<ausschnitt>.png` | alle Varianten nebeneinander (Gesamtbild, Mondrand, Protuberanz, innere und äußere Korona) |
| `<variante>__<ausschnitt>.png` | Einzelausschnitte ohne Interpolation |
| `<variante>__diff_basis.png`, `__diff_referenz.png` | wo sich Pixel ändern (schwarz = gleich, grau = 1 Stufe, heller = mehr) |
| `<variante>\log.txt`, `parameter.json`, `_protokoll.json` | Lauf jeder Variante |

„Gleich“ heißt pixelgleich im 16-Bit-Bild. Die Referenz liegt in `ergebnis\tests\referenz\halb\`. Rückgabewert 0 = alles wie
erwartet, 1 = Abweichung, 2 = eine Variante ist abgebrochen.

| Option | Bedeutung |
|--------|-----------|
| `--einfrieren` | diesen Lauf als Referenz speichern (ersetzt die alte, nur mit dem ganzen Katalog) |
| `--aenderung-erwartet "a,b"` | bei diesen Varianten (oder `alle`) ist eine Abweichung zur Referenz gewollt, z. B. wenn ein PR bewusst einen Standard ändert |
| `--nur "a,b"` | nur diese Varianten (die Basis läuft immer mit) |
| `--aufloesung voll` | volle Auflösung |
| `--linear` | auch das lineare 32-Bit-HDR vergleichen |
| `--katalog DATEI` | anderer Variantenkatalog |
| `--behalten` | 16-Bit-TIFFs der Varianten behalten |

Listen mit Komma über die .bat in Anführungszeichen setzen (`--nur "a,b"`), sonst trennt Windows sie am Komma.

Neue Funktion einbauen: im Katalog eine Variante `X_aus` (Erwartung `gleich`: Aus-Zustand muss pixelgleich zur Basis sein)
und `X_an` (Erwartung `anders`) anhängen. Ein altes JSON prüft man mit `"parameterDatei": "pfad.json"`. Ändert sich eine
Variantendefinition oder das Basis-JSON, vergleicht das Skript diese Variante nicht mehr mit der Referenz, bis neu eingefroren wird.
Hängt die Erwartung von der Basis ab, steht statt `erwartung` ein `gleichWenn`: eine Liste von Bedingungsgruppen
(innen UND, außen ODER), z. B. `{"pfad": "ansicht.serienModus", "wert": "median"}` (Basis hat schon diesen Wert; `"standard"` gilt, wenn ein älteres JSON den Pfad nicht hat) oder
`{"serienHoechstens": 2}` (Basis nutzt höchstens 2 Serien, dann ist Median = Kappa = Mittel). Trifft eine Gruppe zu,
ist die Erwartung `gleich`, sonst `anders`.
Der Vergleich Tool ↔ Skript (Vorschau = Export) läuft weiter über `tests/vergleich_tool.py`.
