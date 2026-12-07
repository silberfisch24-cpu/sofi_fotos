# Fremdkomponenten und Lizenzen

`tool/finsternis-fusion.html` bettet die folgenden Bibliotheken unverändert ein. Die Originaldateien
liegen getrennt unter `tool/src/vendor/`; `scripts/build.py` setzt daraus die HTML zusammen.

| Komponente | Version | Datei | Lizenz | Quelle |
|------------|---------|-------|--------|--------|
| pako (nur inflate) | 2.1.0 | `tool/src/vendor/pako_inflate.js` | MIT und Zlib | <https://github.com/nodeca/pako> |
| UTIF.js | 3.1.0 | `tool/src/vendor/utif.js` | MIT | <https://github.com/photopea/UTIF.js> |
| LibRaw (als WebAssembly) | im WASM-Build enthalten, Version nicht im Binary vermerkt (CR3-Decoder `crxLoadRaw` vorhanden, also ≥ 0.20) | `tool/src/vendor/libraw.wasm` | LGPL 2.1 **oder** CDDL 1.0 (wahlweise) | <https://www.libraw.org/>, <https://github.com/LibRaw/LibRaw> |
| Little CMS 2 (von LibRaw mitgelinkt) | im WASM-Build | `tool/src/vendor/libraw.wasm` | MIT | <https://github.com/mm2/Little-CMS> |
| libraw-wasm (Emscripten-Wrapper und Worker) | npm-Paket `libraw-wasm` | `tool/src/vendor/libraw-worker.js`, `libraw.wasm` | siehe Repository des Pakets | <https://github.com/ybouane/LibRaw-Wasm> |

Das Vollauflösungs-Skript (`vollaufloesung/`) bettet nichts ein; es nutzt zur Laufzeit die per `pip`
installierten Pakete numpy (BSD-3), numba (BSD-2), rawpy (MIT, enthält LibRaw unter LGPL 2.1/CDDL 1.0),
tifffile (BSD-3) und scipy (BSD-3).

Objektivdaten: `vollaufloesung/objektive/lensfun_auszug.xml` ist ein unveränderter Auszug aus der
Lensfun-Datenbank (Einträge für Canon EF 70-300mm f/4-5.6L IS USM), Lizenz **CC BY-SA 3.0**,
Urheber: Lensfun-Projekt und Beitragende, <https://github.com/lensfun/lensfun> (`data/db/slr-canon.xml`).
Dieselben Werte stehen als Tabelle `LENSFUN` in `tool/src/app.js` (umgerechnet, sonst unverändert; gleiche Lizenz).
Die Formeln in `vollaufloesung/objektiv.py` und `tool/src/app.js` sind nach der Lensfun-Dokumentation (modifier.cpp) und dem
Adobe Camera Model (wie in RawTherapee `rtengine/lcp.cc` umgesetzt) selbst geschrieben, kein Code übernommen.
Adobe-LCP-Profile werden nur gelesen, wenn sie lokal installiert sind (Lightroom/Camera Raw), und nicht mitgeliefert.

## Hinweise zur LGPL (LibRaw)

- LibRaw wird unter der LGPL 2.1 genutzt. Die Bibliothek ist nicht verändert.
- Die LibRaw-WASM ist eine eigene, austauschbare Datei (`tool/src/vendor/libraw.wasm`). Wer eine
  andere oder selbst gebaute LibRaw verwenden will, ersetzt diese Datei (und bei Bedarf den Worker)
  und baut die HTML mit `python scripts/build.py` neu. Das erfüllt die Austauschbarkeit nach § 6 LGPL 2.1.
- Quellcode von LibRaw: <https://github.com/LibRaw/LibRaw>; Lizenztexte:
  LGPL 2.1 <https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html>,
  CDDL 1.0 <https://opensource.org/license/cddl-1-0>.

## Lizenztexte (Kurzfassung)

**MIT** (pako, UTIF.js, Little CMS): Die Software darf frei genutzt, kopiert, verändert und weitergegeben
werden, sofern der Urheberrechtshinweis und der Lizenztext erhalten bleiben; ohne Gewährleistung.
Volltexte: <https://github.com/nodeca/pako/blob/master/LICENSE>,
<https://github.com/photopea/UTIF.js/blob/master/LICENSE>,
<https://github.com/mm2/Little-CMS/blob/master/LICENSE>.

**Zlib** (Teile von pako): <https://zlib.net/zlib_license.html>.
