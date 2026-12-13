#!/usr/bin/env python3
"""Startet das Tool lokal mit den Headern, die die RAW-Dekodierung braucht.

Die eingebettete LibRaw-WASM rechnet mit mehreren Threads und braucht dafür SharedArrayBuffer.
Den gibt der Browser nur frei, wenn die Seite "cross-origin isolated" ausgeliefert wird
(Cross-Origin-Opener-Policy: same-origin, Cross-Origin-Embedder-Policy: require-corp).
Per Doppelklick (file://) geht das nicht; daher dieser kleine Server nur für 127.0.0.1.

Zusätzlich startet der Server auf Wunsch das Skript für die volle Auflösung (Knopf „Export (volle Auflösung)“ im Tool):
  GET  /api/voll/pruefen            Python-Version, fehlende Pakete (requirements.txt), Skript vorhanden
  POST /api/voll/start              {"json": {...Tool-JSON...}, "ordner": "RAW-Ordner", "aufloesung": "voll"|"halb"}
  GET  /api/voll/status?id=…        läuft?, Rückgabecode, letzte Logzeilen, fertige Dateien
  GET  /api/voll/datei?id=…&name=…  eine Ausgabedatei herunterladen
  POST /api/voll/stopp?id=…         Lauf abbrechen
Leistungsmessung (Schalter „Leistung messen“ im Tool, ab v2.24; braucht psutil, GPU über nvidia-smi):
  POST /api/leistung/start          {"konfiguration": {...}}  höchstens eine Messung gleichzeitig
  POST /api/leistung/marke          {"name": "…", "extra": {...}}  neue Phase (Text ≤ 200 Zeichen)
  POST /api/leistung/stopp          {"browser": [...], "konfiguration": {...}} → ergebnis/leistung/<Zeit>/leistung.json/.md
RAW nativ dekodieren (ab Tool 2.36, braucht rawpy): statt LibRaw-WASM im Browser liest der Server die Pixel mit rawpy
(dieselbe LibRaw, nativ und auf allen Kernen). Gleiche Optionen wie RAW_OPTS im Tool; das Tool vergleicht die erste Datei
jeder Sitzung bitweise mit der WASM-Dekodierung und schaltet bei der kleinsten Abweichung auf WASM zurück.
  GET  /api/raw/pruefen             {"ok": bool, "libraw": "0.22.2", "prozesse": n}
  GET  /api/raw/halb?ordner=…&name=…&groesse=…&zeit=…   liest die Datei selbst aus dem RAW-Ordner (wie beim Vollexport);
                                    nur der Dateiname zählt, Größe und Änderungszeit müssen zur Datei im Browser passen
                                    → uint16 RGB (Zeile für Zeile), Kopf X-Breite/X-Hoehe; 404, wenn die Datei nicht passt
  Kein Hochladen: 21 MB je Datei hochzuladen war im Test langsamer als die WASM-Dekodierung selbst.
Ausgabe nach <Repo>/ergebnis/<Zeitstempel>/. Nur 127.0.0.1. Alle /api-Anfragen brauchen den Host 127.0.0.1:<Port> oder
localhost:<Port> (gegen DNS-Rebinding: eine fremde Domain, die auf 127.0.0.1 zeigt, schickt ihren eigenen Host-Namen),
POST zusätzlich, falls vorhanden, eine Origin aus derselben Liste. So kann keine fremde Webseite im Browser Läufe starten. Das Skript läuft als eigener Prozess mit demselben Python wie der Server.

Aufruf:  python scripts/serve.py  [--port 8765]  [--kein-browser]
"""
import argparse
import functools
import http.server
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import threading
import time
import uuid
import urllib.parse
import webbrowser

ROOT = pathlib.Path(__file__).resolve().parent.parent
TOOL_DIR = ROOT / 'tool'
SKRIPT = ROOT / 'vollaufloesung' / 'finsternis_voll.py'
ERGEBNIS = ROOT / 'ergebnis'
PAKETE = ('numpy', 'numba', 'rawpy', 'tifffile', 'scipy')
LAEUFE = {}  # id → {'proc', 'dir', 'log'}
SPERRE = threading.Lock()
MESSUNG = {'m': None}  # laufende Leistungsmessung des Tools (höchstens eine)


def _flach(d, n_max=24):
    """Nur einfache Werte aus der Anfrage übernehmen (Schlüssel ≤ 40, Text ≤ 200 Zeichen, höchstens n_max Felder)."""
    out = {}
    if not isinstance(d, dict):
        return out
    for k, v in list(d.items())[:n_max]:
        if isinstance(v, bool) or v is None or isinstance(v, (int, float)):
            out[str(k)[:40]] = v
        elif isinstance(v, str):
            out[str(k)[:40]] = v[:200]
    return out


def leistung(aktion, body):
    sys.path.insert(0, str(ROOT / 'scripts'))
    import leistung as L
    with SPERRE:
        m = MESSUNG['m']
        if aktion == 'start':
            if m is not None:
                return 409, {'fehler': 'Es läuft schon eine Messung.'}
            m = L.Messung('browser').start()
            m.konfiguration = _flach(body.get('konfiguration'))
            MESSUNG['m'] = m
            return 200, {'ok': True, 'psutil': L.psutil is not None, 'nvidiaSmi': m.nvsmi is not None, 'hinweise': m.hinweise}
        if m is None:
            return 409, {'fehler': 'Keine Messung aktiv.'}
        if aktion == 'marke':
            m.marke(str(body.get('name') or '?')[:200], _flach(body.get('extra')) or None)
            return 200, {'ok': True}
        # stopp
        MESSUNG['m'] = None
    m.stopp()
    m.konfiguration.update(_flach(body.get('konfiguration')))
    br = body.get('browser') if isinstance(body.get('browser'), list) else []
    m.browser = [{**_flach(e, 12), 'extra': _flach(e.get('extra'))} for e in br[:2000] if isinstance(e, dict)]
    d = ERGEBNIS / 'leistung' / (time.strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:4])  # Pfad nur vom Server, nie aus der Anfrage
    pj, pm = m.schreiben(str(d), 'leistung')
    return 200, {'ok': True, 'ordner': str(d), 'dateien': [pathlib.Path(pj).name, pathlib.Path(pm).name]}


def pruefen():
    fehlt = [p for p in PAKETE if importlib.util.find_spec(p) is None]
    return {'python': sys.version.split()[0], 'fehlt': fehlt, 'skript': SKRIPT.exists(),
            'installieren': f'"{sys.executable}" -m pip install -r "{ROOT / "vollaufloesung" / "requirements.txt"}"'}


def starten(body):
    ordner = pathlib.Path(str(body.get('ordner') or '')).expanduser()
    if not ordner.is_dir():
        return 400, {'fehler': f'RAW-Ordner nicht gefunden: {ordner}'}
    j = body.get('json')
    if not isinstance(j, dict) or 'parameter' not in j:
        return 400, {'fehler': 'Kein Tool-JSON übergeben.'}
    lid = time.strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:6]  # eindeutig auch bei zwei Starts je Sekunde
    d = ERGEBNIS / lid
    d.mkdir(parents=True, exist_ok=True)
    (d / 'parameter.json').write_text(json.dumps(j, ensure_ascii=False, indent=1), encoding='utf-8')
    aufl = 'halb' if body.get('aufloesung') == 'halb' else 'voll'
    cmd = [sys.executable, '-u', str(SKRIPT), str(d / 'parameter.json'), '--ordner', str(ordner), '--ausgabe', str(d),
           '--name', 'finsternis', '--aufloesung', aufl]
    if body.get('leistung') is True:
        cmd.append('--leistung')
    log = open(d / 'log.txt', 'w', encoding='utf-8')
    # Windows schreibt umgeleitete Ausgabe sonst in cp1252 und bricht an Zeichen wie ≈ ab → Kind auf UTF-8 zwingen
    env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUTF8='1')
    proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, cwd=str(SKRIPT.parent), env=env)
    with SPERRE:
        LAEUFE[lid] = {'proc': proc, 'dir': d, 'log': log}
    return 200, {'id': lid, 'ordner': str(d)}


def status(lid):
    l = LAEUFE.get(lid)
    if not l:
        return 404, {'fehler': 'Unbekannter Lauf.'}
    code = l['proc'].poll()
    l['log'].flush()
    zeilen = (l['dir'] / 'log.txt').read_text(encoding='utf-8', errors='replace').splitlines()[-12:]
    dateien = sorted(p.name for p in l['dir'].iterdir() if p.suffix.lower() in ('.tif', '.png', '.md'))
    return 200, {'laeuft': code is None, 'code': code, 'zeilen': zeilen, 'dateien': dateien, 'ordner': str(l['dir'])}


# ---- RAW nativ (rawpy) ----
RAW_SEM = None


def _raw_halb(daten):
    """Wie RAW_OPTS im Tool: halbe Größe, 16 Bit, Gamma 1, kein Auto-Hell, kein WB (user_wb 1), Kamera-RGB,
    lineare Interpolation (user_qual 0), Lichter abschneiden (highlight 0), Weißpunkt fest (adjust_maximum_thr 0)."""
    import io
    import rawpy
    with rawpy.imread(io.BytesIO(daten)) as r:
        a = r.postprocess(half_size=True, output_bps=16, gamma=(1, 1), no_auto_bright=True, use_camera_wb=False,
                          use_auto_wb=False, user_wb=[1, 1, 1, 1], output_color=rawpy.ColorSpace.raw,
                          demosaic_algorithm=rawpy.DemosaicAlgorithm.LINEAR, highlight_mode=rawpy.HighlightMode.Clip,
                          adjust_maximum_thr=0.0)
    return a.shape[1], a.shape[0], a.astype('<u2', copy=False).tobytes()


def raw_pruefen():
    if importlib.util.find_spec('rawpy') is None:
        return {'ok': False, 'grund': 'rawpy fehlt (pip install rawpy)'}
    import rawpy
    return {'ok': True, 'libraw': '.'.join(map(str, rawpy.libraw_version)), 'prozesse': _raw_prozesse()}


def _raw_prozesse():
    return max(1, min(12, (os.cpu_count() or 4) - 2))


def raw_sem():
    """Höchstens so viele gleichzeitige Dekodierungen wie Kerne − 2. Jede Anfrage läuft im eigenen Thread des
    ThreadingHTTPServer; rawpy gibt beim Dekodieren das GIL frei (gemessen: 4 Threads ≈ 1,6× schneller als seriell auf
    4 Kernen). Prozesse wären nicht schneller: 21 MB hin und 49 MB zurück zu kopieren kostete je Datei ≈ 1 s."""
    global RAW_SEM
    if RAW_SEM is None:
        RAW_SEM = threading.BoundedSemaphore(_raw_prozesse())
    return RAW_SEM


RAWX = {'.cr3', '.cr2', '.crw', '.dng', '.arw', '.nef', '.nrw', '.orf', '.raf', '.rw2', '.pef', '.srw', '.3fr', '.iiq'}


def raw_datei(q):
    """Datei aus dem RAW-Ordner, wenn Name (ohne Pfad, RAW-Endung), Größe und Änderungszeit (± 2 s) passen, sonst None."""
    ordner = pathlib.Path(q.get('ordner', '')).expanduser()
    name = pathlib.Path(q.get('name', '')).name
    if not name or pathlib.Path(name).suffix.lower() not in RAWX or not ordner.is_dir():
        return None
    f = ordner / name
    try:
        st = f.stat()
        if st.st_size != int(q.get('groesse', -1)) or abs(st.st_mtime * 1000 - float(q.get('zeit', 0))) > 2000:
            return None
    except (OSError, ValueError):
        return None
    return f


class Handler(http.server.SimpleHTTPRequestHandler):
    def _raw_antwort(self, lesen):
        try:
            with raw_sem():  # Lesen der Datei mit im Semaphor (QA): höchstens Kerne − 2 Dateien gleichzeitig im Speicher
                w, h, b = _raw_halb(lesen())
        except Exception as e:  # noqa: BLE001 – Fehler an das Tool melden, das dann WASM nimmt
            return self._json(500, {'fehler': f'rawpy: {e}'})
        self.send_response(200)
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('X-Breite', str(w))
        self.send_header('X-Hoehe', str(h))
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        mv = memoryview(b)  # in 1-MB-Stücken wie beim Ausliefern von Dateien
        for i in range(0, len(mv), 1 << 20):
            self.wfile.write(mv[i:i + (1 << 20)])

    def _json(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _hosts(self):
        port = self.server.server_address[1]
        return {f'127.0.0.1:{port}', f'localhost:{port}'}

    def _fremd(self):
        """True für Anfragen, die nicht von der Tool-Seite selbst kommen. Host gegen DNS-Rebinding; Origin (falls mitgeschickt)
        und Sec-Fetch-Site (ab Tool 2.36 auch bei GET, QA PR 37): Eine fremde Seite kann GETs direkt an 127.0.0.1:<Port>
        schicken, dann stimmt der Host; lesen kann sie die Antwort nicht, aber sie könnte z. B. RAW-Dekodierungen auslösen."""
        hs = self._hosts()
        if self.headers.get('Host') not in hs:
            return True
        o = self.headers.get('Origin')
        if o is not None and o not in {'http://' + h for h in hs}:
            return True
        sfs = self.headers.get('Sec-Fetch-Site')
        return sfs is not None and sfs not in ('same-origin', 'none')

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        if u.path.startswith('/api/') and self._fremd():
            return self._json(403, {'fehler': 'Nur über 127.0.0.1 oder localhost erlaubt.'})
        if u.path == '/api/voll/pruefen':
            return self._json(200, pruefen())
        if u.path == '/api/raw/pruefen':
            return self._json(200, raw_pruefen())
        if u.path == '/api/raw/halb':
            f = raw_datei(q)
            if f is None:
                return self._json(404, {'fehler': 'Datei nicht im RAW-Ordner oder geändert.'})
            return self._raw_antwort(f.read_bytes)
        if u.path == '/api/voll/status':
            return self._json(*status(q.get('id', '')))
        if u.path == '/api/voll/datei':
            l = LAEUFE.get(q.get('id', ''))
            name = pathlib.Path(q.get('name', '')).name  # nur Dateinamen, keine Pfade
            f = l['dir'] / name if l else None
            if not f or not f.is_file():
                return self._json(404, {'fehler': 'Datei nicht gefunden.'})
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Disposition', f'attachment; filename="{name}"')
            self.send_header('Content-Length', str(f.stat().st_size))
            self.end_headers()
            with open(f, 'rb') as fh:
                while chunk := fh.read(1 << 20):
                    self.wfile.write(chunk)
            return
        return super().do_GET()

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        if self._fremd():
            return self._json(403, {'fehler': 'Nur von der Tool-Seite erlaubt.'})
        if u.path == '/api/voll/start':
            p = pruefen()
            if p['fehlt'] or not p['skript']:
                return self._json(409, {'fehler': 'Python-Pakete fehlen: ' + ', '.join(p['fehlt']) if p['fehlt'] else 'Skript fehlt.', **p})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
            except ValueError:
                return self._json(400, {'fehler': 'Ungültiges JSON.'})
            return self._json(*starten(body))
        if u.path in ('/api/leistung/start', '/api/leistung/marke', '/api/leistung/stopp'):
            try:
                body = json.loads(self.rfile.read(min(int(self.headers.get('Content-Length') or 0), 4 << 20)) or b'{}')
            except ValueError:
                return self._json(400, {'fehler': 'Ungültiges JSON.'})
            if not isinstance(body, dict):
                return self._json(400, {'fehler': 'Ungültiges JSON.'})
            return self._json(*leistung(u.path.rsplit('/', 1)[1], body))
        if u.path == '/api/voll/stopp':
            l = LAEUFE.get(dict(urllib.parse.parse_qsl(u.query)).get('id', ''))
            if l and l['proc'].poll() is None:
                l['proc'].terminate()
            return self._json(200, {'ok': True})
        return self._json(404, {'fehler': 'Unbekannt.'})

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
