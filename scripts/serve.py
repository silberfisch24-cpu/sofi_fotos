#!/usr/bin/env python3
"""Startet das Tool lokal mit den Headern, die die RAW-Dekodierung braucht.

Die eingebettete LibRaw-WASM rechnet mit mehreren Threads und braucht dafür SharedArrayBuffer.
Den gibt der Browser nur frei, wenn die Seite "cross-origin isolated" ausgeliefert wird
(Cross-Origin-Opener-Policy: same-origin, Cross-Origin-Embedder-Policy: require-corp).
Per Doppelklick (file://) geht das nicht; daher dieser kleine Server nur für 127.0.0.1.

Aufruf:  python scripts/serve.py  [--port 8765]  [--kein-browser]
"""
import argparse
import functools
import http.server
import pathlib
import webbrowser

TOOL_DIR = pathlib.Path(__file__).resolve().parent.parent / 'tool'


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *args):
        pass


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--kein-browser', action='store_true', help='Browser nicht automatisch öffnen')
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), functools.partial(Handler, directory=str(TOOL_DIR)))
    url = f'http://127.0.0.1:{a.port}/finsternis-fusion.html'
    print(f'Finsternis-Fusion läuft auf {url}  (Beenden mit Strg+C)')
    if not a.kein_browser:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
