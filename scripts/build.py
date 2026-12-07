#!/usr/bin/env python3
"""Baut tool/finsternis-fusion.html aus den Quellen in tool/src/.

Aufbau der fertigen Datei (eine HTML-Datei ohne Netzabhängigkeit):
  head.html                     HTML und CSS bis zum ersten <script>
  <script> vendor/pako_inflate.js
  <script> vendor/utif.js
  <script> 'use strict'; WASM_B64 = base64(vendor/libraw.wasm); WORKER_B64 = base64(vendor/libraw-worker.js); app.js
  </body></html>

Aufruf:  python scripts/build.py            (schreibt tool/finsternis-fusion.html)
         python scripts/build.py --check    (prüft nur, ob die eingecheckte HTML aktuell ist)
"""
import base64
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / 'tool' / 'src'
OUT = ROOT / 'tool' / 'finsternis-fusion.html'


def build() -> str:
    rd = lambda p: (SRC / p).read_text(encoding='utf-8')
    b64 = lambda p: base64.b64encode((SRC / p).read_bytes()).decode('ascii')
    return (rd('head.html')
            + '<script>' + rd('vendor/pako_inflate.js') + '</script>\n'
            + '<script>' + rd('vendor/utif.js') + '</script>\n'
            + "<script>\n'use strict';\nconst WASM_B64=\"" + b64('vendor/libraw.wasm') + '";\n'
            + 'const WORKER_B64="' + b64('vendor/libraw-worker.js') + '";\n'
            + rd('app.js')
            + '</script>\n</body>\n</html>\n')


if __name__ == '__main__':
    html = build()
    if '--check' in sys.argv:
        ok = OUT.exists() and OUT.read_text(encoding='utf-8') == html
        print('aktuell' if ok else 'VERALTET: python scripts/build.py ausführen')
        sys.exit(0 if ok else 1)
    OUT.write_text(html, encoding='utf-8', newline='\n')
    print(f'{OUT.relative_to(ROOT)}: {len(html.encode("utf-8")):,} Bytes')
