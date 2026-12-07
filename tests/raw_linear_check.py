#!/usr/bin/env python3
"""Prüft, ob das Tool RAW-Dateien linear und genau wie LibRaw/rawpy dekodiert (halbe Größe, ohne WB, Gamma 1).

Hintergrund: Bis v2.7 übergab das Tool gamm:[1,1]; der WASM-Wrapper verlangt sechs Werte und wandte
stillschweigend die BT.709-Kurve an. Dieser Test hätte das sofort gezeigt.

Aufruf:  python tests/raw_linear_check.py <RAW-Datei>
Startet einen lokalen Server (COOP/COEP), dekodiert die Datei im Tool (Node + Playwright) und mit rawpy
und vergleicht 200 Stichprobenpixel. Erfolg: maximale Abweichung ≤ 1 Digit (16 Bit).
"""
import functools
import http.server
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading

import numpy as np
import rawpy

ROOT = pathlib.Path(__file__).resolve().parent.parent


class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        super().end_headers()

    def log_message(self, *a):
        pass


def main(raw):
    with tempfile.TemporaryDirectory() as d:
        shutil.copy(ROOT / 'tool' / 'finsternis-fusion.html', d)
        ext = pathlib.Path(raw).suffix
        shutil.copy(raw, os.path.join(d, 'probe' + ext))
        srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(H, directory=d))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{srv.server_address[1]}/'
        out = subprocess.run(['node', str(ROOT / 'tests' / 'raw_dekodierung.js'), base + 'finsternis-fusion.html', base + 'probe' + ext],
                             capture_output=True, text=True, check=True).stdout
        srv.shutdown()
    t = json.loads(out)
    with rawpy.imread(raw) as r:
        img = r.postprocess(half_size=True, output_bps=16, gamma=(1, 1), no_auto_bright=True, use_camera_wb=False,
                            use_auto_wb=False, user_wb=[1, 1, 1, 1], output_color=rawpy.ColorSpace.raw,
                            adjust_maximum_thr=0.0, highlight_mode=rawpy.HighlightMode.Clip)
    assert img.shape[:2] == (t['H'], t['W']), (img.shape, t['W'], t['H'])
    p = np.array(t['pts'])
    ref = img[p[:, 1], p[:, 0]].astype(int)
    diff = np.abs(p[:, 2:] - ref).max()
    print(f'{t["W"]}×{t["H"]}, max. Abweichung Tool gegen rawpy: {diff} Digit')
    print('OK' if diff <= 1 else 'FEHLER: Tool dekodiert nicht wie LibRaw linear')
    return 0 if diff <= 1 else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
