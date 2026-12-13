#!/usr/bin/env python3
"""Prüft die Herkunftsprüfung von serve.py für /api (ab Tool 2.36, QA PR 37).

Aufruf:  python scripts/serve.py --kein-browser &   dann   python tests/serve_sicherheit.py [PORT]
Erwartet 403 für fremden Host, fremden Origin und Sec-Fetch-Site cross-site/same-site (GET und POST),
und keine 403 für Anfragen ohne diese Köpfe bzw. mit same-origin. Ändert nichts und liest keine Dateien.
"""
import sys
import urllib.error
import urllib.request

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
B = f'http://127.0.0.1:{PORT}'


def code(pfad, kopf=None, post=False):
    r = urllib.request.Request(B + pfad, data=b'{}' if post else None, headers=kopf or {}, method='POST' if post else 'GET')
    try:
        with urllib.request.urlopen(r) as a:
            return a.status
    except urllib.error.HTTPError as e:
        return e.code


FREMD = [{'Host': f'evil.example:{PORT}'}, {'Origin': 'http://evil.example'}, {'Sec-Fetch-Site': 'cross-site'},
         {'Sec-Fetch-Site': 'same-site'}]
EIGEN = [{}, {'Sec-Fetch-Site': 'same-origin'}, {'Sec-Fetch-Site': 'none'}, {'Origin': f'http://127.0.0.1:{PORT}'}]
fehler = []
for pfad, post in [('/api/raw/pruefen', False), ('/api/voll/pruefen', False), ('/api/raw/halb?name=x.CR3', False),
                   ('/api/leistung/marke', True)]:
    for k in FREMD:
        c = code(pfad, k, post)
        print(f'{pfad} {k} → {c}')
        if c != 403:
            fehler.append(f'{pfad} {k}: {c} statt 403')
    for k in EIGEN:
        c = code(pfad, k, post)
        print(f'{pfad} {k} → {c}')
        if c == 403:
            fehler.append(f'{pfad} {k}: 403')
print('FEHLER: ' + '; '.join(fehler) if fehler else 'alles OK')
sys.exit(1 if fehler else 0)
