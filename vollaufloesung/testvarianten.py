#!/usr/bin/env python3
"""Testvarianten: rechnet eine Liste von Varianten mit finsternis_voll.py und vergleicht sie.

Zweck: Nach jeder Änderung an Tool/Skript prüfen, dass nichts kaputtgeht, was vorher gut war.
Für jede Variante aus dem Katalog (Standard: tests/varianten.json) wird das Basis-JSON abgewandelt
(Parameter setzen oder verschieben, Kommandozeilen-Optionen, anderes JSON) und finsternis_voll.py
auf denselben RAWs gerechnet. Danach:

- Vergleich jeder Variante mit der Basis-Variante desselben Laufs (Erwartung „gleich“ oder „anders“).
  So lässt sich belegen, dass eine neue Funktion im Aus-Zustand pixelgleich bleibt.
- Vergleich jeder Variante mit dem eingefrorenen Referenzlauf (--einfrieren), Erwartung „gleich“,
  außer die Änderung ist gewollt (--aenderung-erwartet).
- Kennzahlen je Ring um den Mond (in Mondradien R): Median und 99-%-Wert der Helligkeit,
  Clipping-Anteil, Schwarzanteil, Rauschschätzung.
- Ausschnitte (Mondrand, Protuberanz, innere/äußere Korona, Gesamtbild) je Variante und als
  Kontaktbogen, Differenzbilder zur Basis, Bericht als Markdown (bericht.md) und JSON (kennzahlen.json).

Alle Vergleiche laufen auf dem entwickelten 16-Bit-Bild (dem, was man sieht). Mit --linear zusätzlich
auf dem linearen 32-Bit-HDR (vor Korona-Filter und Entwicklung).

Aufruf (Beispiel, halbe Auflösung zum schnellen Prüfen):
    python vollaufloesung/testvarianten.py einstellungen/2026-12-12_christian_v2.18.json --ordner C:\\...\\SoFi_raw
    python vollaufloesung/testvarianten.py ... --einfrieren          (diesen Lauf als Referenz festhalten)

Ausgabe: ergebnis/tests/<Datum_Uhrzeit>/ im Repo (änderbar mit --ausgabe).
Rückgabewert 0 = alle Erwartungen erfüllt, 1 = mindestens eine Abweichung, 2 = Variante abgebrochen.
"""
import argparse
import copy
import datetime
import hashlib
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import time
import zlib

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
VOLL = os.path.join(HERE, 'finsternis_voll.py')
VERSION = '1.3'

# Ringe um die Mondmitte in Mondradien R für die Kennzahlen.
# 1,00–1,05: Chromosphäre/Protuberanzen und innerster Rand, 1,05–1,3: innere Korona (dort wirken
# Protuberanzen-Schutz und Filtereinlauf), 1,3–2 / 2–3 / 3–4: mittlere bis äußere Korona.
RINGE = [(0.0, 0.98), (1.0, 1.05), (1.05, 1.3), (1.3, 2.0), (2.0, 3.0), (3.0, 4.0)]
WEISS = 65535
CLIP16 = 65280          # ≥ 99,6 % Vollaussteuerung gilt als übersteuert (8-Bit-Anzeige: 255)
SCHWARZ16 = 257         # < 1/255: in 8 Bit schwarz
DIFF_SCHWELLE = 0       # „gleich“ heißt pixelgleich: kein 16-Bit-Wert darf sich ändern
BLOCK = 256             # Zeilen je Block (Speicher bei voller Auflösung)


def log(msg):
    print(msg, flush=True)


# ---------------------------------------------------------------- PNG ohne Zusatzpakete
def png_schreiben(path, rgb8):
    h, w, _ = rgb8.shape
    raw = b''.join(b'\0' + rgb8[y].tobytes() for y in range(h))

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))


def beschriften(rgb8, text):
    """Name über das Bild schreiben, falls Pillow da ist (sonst unbeschriftet, Reihenfolge steht im Bericht)."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return rgb8
    im = Image.fromarray(rgb8)
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, min(im.width, 8 + 7 * len(text)), 16], fill=(0, 0, 0))
    d.text((4, 2), text, fill=(255, 255, 0))
    return np.asarray(im)


def zu8(img16):
    return (img16.astype(np.float32) / 257 + 0.5).clip(0, 255).astype(np.uint8)


def verkleinern(img, maxdim, modus='mittel'):
    H, W = img.shape[:2]
    s = max(1, int(math.ceil(max(H, W) / maxdim)))
    h, w = H // s, W // s
    b = img[:h * s, :w * s].reshape(h, s, w, s, *img.shape[2:])
    return b.max(axis=(1, 3)) if modus == 'max' else b.mean(axis=(1, 3))


# ---------------------------------------------------------------- Varianten
def pfad_setzen(J, pfad, wert, plus=False):
    teile = pfad.split('.')
    d = J
    for t in teile[:-1]:
        d = d[int(t)] if isinstance(d, list) else d.setdefault(t, {})
    k = int(teile[-1]) if isinstance(d, list) else teile[-1]
    if plus:
        if d[k] is None:
            raise ValueError(f'{pfad} ist im Basis-JSON nicht gesetzt, „plus“ geht nicht')
        d[k] = d[k] + wert
    else:
        d[k] = wert


def pfad_lesen(J, pfad):
    d = J
    for t in pfad.split('.'):
        try:
            d = d[int(t)] if isinstance(d, list) else d.get(t)
        except (ValueError, IndexError, AttributeError):
            return None
        if d is None:
            return None
    return d


def serien_verwendet(J):
    """Zahl der Serien, die das Skript mit „--serien json“ mittelt (bearbeitete + verwendete weitere)."""
    ser = J.get('serien') or []
    if not ser or not (J.get('ansicht') or {}).get('serienKombiniert'):
        return 1
    return sum(1 for s in ser if s.get('bearbeitet') or s.get('verwendet'))


def erwartung(v, basis):
    """„erwartung“ fest oder „gleichWenn“: Liste von Alternativen (ODER), jede eine Liste von Bedingungen (UND)
    über das Basis-JSON: {"pfad": "ansicht.serienModus", "wert": "mean", "standard": "mean"} oder {"serienHoechstens": 2}.
    „standard“ ist der Wert, mit dem das Skript rechnet, wenn ein älteres JSON den Pfad nicht enthält.
    Trifft eine Alternative zu: „gleich“, sonst „anders“. So passt der Katalog zu Basis-JSONs mit 2 oder 18 Serien."""
    if 'gleichWenn' not in v:
        return v.get('erwartung')
    def gilt(b):
        if 'pfad' in b:
            w = pfad_lesen(basis, b['pfad'])
            return (b.get('standard') if w is None else w) == b.get('wert')
        if 'serienHoechstens' in b:
            return serien_verwendet(basis) <= b['serienHoechstens']
        raise ValueError(f'unbekannte Bedingung {b}')
    return 'gleich' if any(all(gilt(b) for b in alt) for alt in v['gleichWenn']) else 'anders'


def variante_json(basis, v, katalog_dir):
    if v.get('parameterDatei'):
        p = v['parameterDatei']
        if not os.path.isabs(p):
            p = os.path.join(katalog_dir, p)
        with open(p, encoding='utf-8') as f:
            J = json.load(f)
    else:
        J = copy.deepcopy(basis)
    for k, w in (v.get('setzen') or {}).items():
        pfad_setzen(J, k, w)
    for k, w in (v.get('plus') or {}).items():
        pfad_setzen(J, k, w, plus=True)
    return J


def definition_hash(v, basis_hash):
    d = {k: v.get(k) for k in ('setzen', 'plus', 'argumente', 'parameterDatei')}
    d['basis'] = basis_hash if not v.get('parameterDatei') else None
    return hashlib.sha256(json.dumps(d, sort_keys=True).encode()).hexdigest()[:12]


def datei_hash(p):
    with open(p, 'rb') as f:
        return hashlib.sha256(f.read()).hexdigest()[:12]


def git_stand():
    try:
        c = subprocess.run(['git', '-C', REPO, 'rev-parse', '--short', 'HEAD'], capture_output=True, text=True, timeout=10).stdout.strip()
        s = subprocess.run(['git', '-C', REPO, 'status', '--porcelain', '--untracked-files=no'], capture_output=True, text=True, timeout=10).stdout.strip()
        return c + (' (mit lokalen Änderungen)' if s else '') if c else 'unbekannt'
    except (OSError, subprocess.SubprocessError):
        return 'unbekannt'


def lesen(path):
    import tifffile
    return tifffile.imread(path)


# ---------------------------------------------------------------- Kennzahlen und Vergleich
def radien(y0, y1, W, mond):
    """Abstand zur Mondmitte in R (Kreis; die Abplattung ≈ 2 % ist für Ringstatistik unerheblich)."""
    yy = np.arange(y0, y1, dtype=np.float32)[:, None] - mond['cy']
    xx = np.arange(W, dtype=np.float32)[None, :] - mond['cx']
    return np.sqrt(xx * xx + yy * yy) / mond['r']


def kennzahlen(img, mond):
    """Je Ring: Median/99 % der Helligkeit Y (0…1), Anteil übersteuert (irgendein Kanal), Anteil schwarz,
    Rauschen σ aus dem Laplace-Rest (robust über den Median, für weißes Rauschen auf σ normiert)."""
    H, W, _ = img.shape
    nb = len(RINGE)
    hy = np.zeros((nb, 65536), np.int64)
    hr = np.zeros((nb, 65536), np.int64)
    clip = np.zeros(nb, np.int64)
    schwarz = np.zeros(nb, np.int64)
    for y0 in range(0, H, BLOCK):
        y1 = min(H, y0 + BLOCK)
        a0, a1 = max(0, y0 - 1), min(H, y1 + 1)
        blk = img[a0:a1].astype(np.float32)
        Y = 0.2126 * blk[..., 0] + 0.7152 * blk[..., 1] + 0.0722 * blk[..., 2]
        r = radien(y0, y1, W, mond)
        Yi = Y[y0 - a0:y0 - a0 + (y1 - y0)]
        Yq = np.clip(Yi + 0.5, 0, WEISS).astype(np.int64)
        cl = (img[y0:y1].max(axis=2) >= CLIP16)
        # Laplace-Rest, nur innen (Randzeilen/-spalten des Bilds fallen weg)
        lap = np.full(Yi.shape, np.nan, np.float32)
        top, n = y0 - a0, y1 - y0
        j0 = 0 if top >= 1 else 1
        j1 = n if top + n < Y.shape[0] else n - 1
        c = Y[top + j0:top + j1]
        lap[j0:j1, 1:-1] = c[:, 1:-1] - 0.25 * (Y[top + j0 - 1:top + j1 - 1, 1:-1] + Y[top + j0 + 1:top + j1 + 1, 1:-1] + c[:, :-2] + c[:, 2:])
        lq = np.abs(lap)
        for i, (ra, rb) in enumerate(RINGE):
            m = (r >= ra) & (r < rb)
            if not m.any():
                continue
            hy[i] += np.bincount(Yq[m], minlength=65536)
            clip[i] += int(cl[m].sum())
            schwarz[i] += int((Yq[m] < SCHWARZ16).sum())
            l = lq[m]
            l = l[np.isfinite(l)]
            hr[i] += np.bincount(np.clip(l + 0.5, 0, 65535).astype(np.int64), minlength=65536)

    def quantil(h, q):
        n = h.sum()
        if n == 0:
            return None
        return int(np.searchsorted(np.cumsum(h), q * n))
    out = []
    for i, (ra, rb) in enumerate(RINGE):
        n = int(hy[i].sum())
        if n == 0:
            out.append({'ring': [ra, rb], 'pixel': 0})
            continue
        med_l = quantil(hr[i], 0.5)
        out.append({'ring': [ra, rb], 'pixel': n,
                    'median': quantil(hy[i], 0.5) / WEISS, 'p99': quantil(hy[i], 0.99) / WEISS,
                    'uebersteuert': clip[i] / n, 'schwarz': schwarz[i] / n,
                    # |d| mit d = Y − Mittel der 4 Nachbarn: σ_d = σ·√1,25, Median|d| = 0,6745 σ_d
                    'rauschen': (med_l / 0.6745 / math.sqrt(1.25) / WEISS) if med_l is not None else None})
    return out


def vergleich(a, b, mond, diff_png=None, maxdim=1600):
    """Pixelvergleich zweier 16-Bit-Bilder (bzw. float32): größte Abweichung, Anteil geänderter Pixel,
    mittlere Abweichung, je Ring. Optional Differenzbild (Maximum je Block, damit einzelne Pixel sichtbar bleiben)."""
    if a.shape != b.shape:
        return {'gleich': False, 'fehler': f'Bildgröße {a.shape} ≠ {b.shape}'}
    H, W = a.shape[:2]
    ganz = a.dtype.kind in 'ui'
    dmax = 0.0
    ngeaendert = 0
    summe = 0.0
    ring_n = np.zeros(len(RINGE), np.int64)
    ring_g = np.zeros(len(RINGE), np.int64)
    ring_s = np.zeros(len(RINGE))
    dbild = np.zeros((H, W), np.float32) if diff_png else None
    for y0 in range(0, H, BLOCK):
        y1 = min(H, y0 + BLOCK)
        if ganz:
            d = np.abs(a[y0:y1].astype(np.int32) - b[y0:y1].astype(np.int32)).max(axis=2).astype(np.float64)
        else:
            x, y = a[y0:y1].astype(np.float64), b[y0:y1].astype(np.float64)
            d = np.abs(x - y)
            d[np.isnan(x) != np.isnan(y)] = np.inf
            d[np.isnan(x) & np.isnan(y)] = 0
            d = d.max(axis=2)
        g = d > DIFF_SCHWELLE
        dmax = max(dmax, float(d.max()))
        ngeaendert += int(g.sum())
        summe += float(d[np.isfinite(d)].sum())
        r = radien(y0, y1, W, mond)
        for i, (ra, rb) in enumerate(RINGE):
            m = (r >= ra) & (r < rb)
            ring_n[i] += int(m.sum())
            ring_g[i] += int((g & m).sum())
            ring_s[i] += float(d[m & np.isfinite(d)].sum())
        if dbild is not None:
            dbild[y0:y1] = np.minimum(d, 1e30)
    n = H * W
    res = {'gleich': ngeaendert == 0, 'maxAbweichung': dmax, 'anteilGeaendert': ngeaendert / n, 'mittlereAbweichung': summe / n,
           'einheit': '16-Bit-Stufen (0…65535)' if ganz else 'linear (Weißpunkt = 1)',
           'ringe': [{'ring': list(RINGE[i]), 'anteilGeaendert': (ring_g[i] / ring_n[i]) if ring_n[i] else None,
                      'mittlereAbweichung': (ring_s[i] / ring_n[i]) if ring_n[i] else None} for i in range(len(RINGE))]}
    if dbild is not None and ganz:
        # 0 = schwarz; 1 Stufe = dunkelgrau 64, dann logarithmisch bis 255 bei 65535
        k = verkleinern(dbild, maxdim, 'max')
        v = np.where(k > 0, 64 + 191 * np.log2(np.maximum(k, 1)) / 16, 0).clip(0, 255).astype(np.uint8)
        png_schreiben(diff_png, np.repeat(v[..., None], 3, axis=2))
    return res


def ausschnitte(img, mond, defs, ziel, name, mindim=480):
    """Quadratische Ausschnitte relativ zum Mond: winkelGrad (0 = rechts, 90 = oben), abstandR, halbeBreiteR.
    Ohne Interpolation, ganzzahlig vergrößert (für die Pixelprüfung). Gibt {ausschnitt: 8-Bit-Bild} zurück."""
    H, W, _ = img.shape
    out = {}
    for a in defs:
        if a.get('gesamt'):
            k = zu8(verkleinern(img, a.get('maxPixel', 1200)).astype(np.float32))
        else:
            w = math.radians(a['winkelGrad'])
            cx = mond['cx'] + a['abstandR'] * mond['r'] * math.cos(w)
            cy = mond['cy'] - a['abstandR'] * mond['r'] * math.sin(w)
            h = max(4, int(round(a['halbeBreiteR'] * mond['r'])))
            x0, y0 = int(round(cx)) - h, int(round(cy)) - h
            k = np.zeros((2 * h, 2 * h, 3), np.uint16)
            xa, ya, xb, yb = max(0, x0), max(0, y0), min(W, x0 + 2 * h), min(H, y0 + 2 * h)
            if xb > xa and yb > ya:
                k[ya - y0:yb - y0, xa - x0:xb - x0] = img[ya:yb, xa:xb]
            f = max(1, int(math.ceil(mindim / (2 * h))))
            k = zu8(k)
            if f > 1:
                k = k.repeat(f, axis=0).repeat(f, axis=1)
        out[a['name']] = k
        png_schreiben(os.path.join(ziel, f'{name}__{a["name"]}.png'), k)
    return out


def kontaktbogen(bilder, path, spalten=4):
    """bilder: Liste (Name, 8-Bit-Bild gleicher Größe)."""
    if not bilder:
        return
    h = max(b.shape[0] for _, b in bilder)
    w = max(b.shape[1] for _, b in bilder)
    zeilen = int(math.ceil(len(bilder) / spalten))
    sp = min(spalten, len(bilder))
    bogen = np.full((zeilen * (h + 4), sp * (w + 4), 3), 40, np.uint8)
    for i, (n, b) in enumerate(bilder):
        z, s = divmod(i, sp)
        bogen[z * (h + 4):z * (h + 4) + b.shape[0], s * (w + 4):s * (w + 4) + b.shape[1]] = beschriften(np.ascontiguousarray(b), n)
    png_schreiben(path, bogen)


# ---------------------------------------------------------------- Hauptprogramm
def main():
    ap = argparse.ArgumentParser(description='Testvarianten rechnen und mit Basis und eingefrorener Referenz vergleichen.')
    ap.add_argument('parameter', help='Basis-JSON aus dem Tool (z. B. einstellungen/2026-12-12_christian_v2.18.json)')
    ap.add_argument('ordner_pos', nargs='?', metavar='ordner', help='Ordner mit den RAWs (alternativ zu --ordner)')
    ap.add_argument('--ordner', default=None, help='Ordner mit den RAWs (z. B. C:\\Users\\...\\SoFi_raw)')
    ap.add_argument('--katalog', default=os.path.join(HERE, 'tests', 'varianten.json'), help='Variantenkatalog (JSON)')
    ap.add_argument('--ausgabe', default=os.path.join(REPO, 'ergebnis', 'tests'), help='Wurzel für Testläufe (Standard: ergebnis/tests im Repo)')
    ap.add_argument('--aufloesung', choices=['halb', 'voll'], default='halb', help='halb (Standard, ≈4× schneller) oder voll')
    ap.add_argument('--nur', default=None, help='nur diese Varianten (Komma-Liste); die Basis wird immer mitgerechnet')
    ap.add_argument('--einfrieren', action='store_true', help='diesen Lauf als Referenz für diese Auflösung speichern (ersetzt die alte)')
    ap.add_argument('--aenderung-erwartet', default='', help='Varianten, bei denen eine Abweichung zur Referenz gewollt ist (Komma-Liste oder „alle“)')
    ap.add_argument('--linear', action='store_true', help='auch das lineare 32-Bit-HDR schreiben und vergleichen (langsamer, mehr Platz)')
    ap.add_argument('--threads', type=int, default=None, help='an finsternis_voll.py weitergeben')
    ap.add_argument('--leistung', action='store_true',
                    help='Laufzeit, Speicher, CPU-/GPU-Last je Variante messen (finsternis_voll.py --leistung; Tabelle im Bericht)')
    ap.add_argument('--behalten', action='store_true', help='16-Bit-TIFFs der Varianten im Testordner behalten (Standard: nur bei der Referenz)')
    a = ap.parse_args()
    if a.ordner and a.ordner_pos and os.path.abspath(a.ordner) != os.path.abspath(a.ordner_pos):
        ap.error('RAW-Ordner zweimal und verschieden angegeben')
    a.ordner = a.ordner or a.ordner_pos
    if not a.ordner:
        ap.error('RAW-Ordner fehlt (zweiter Parameter oder --ordner)')

    with open(a.katalog, encoding='utf-8') as f:
        kat = json.load(f)
    kat_dir = os.path.dirname(os.path.abspath(a.katalog))
    with open(a.parameter, encoding='utf-8') as f:
        basis = json.load(f)
    if 'parameter' not in basis:
        sys.exit('Das Basis-JSON hat keinen Abschnitt „parameter“ (TIFF/PNG mit eingebettetem JSON bitte vorher als JSON exportieren).')
    basis_hash = datei_hash(a.parameter)
    varianten = kat['varianten']
    namen = [v['name'] for v in varianten]
    if len(set(namen)) != len(namen):
        sys.exit('Variantennamen im Katalog sind nicht eindeutig.')
    if namen[0] != 'basis':
        sys.exit('Die erste Variante im Katalog muss „basis“ heißen.')
    if a.nur:
        wahl = {n.strip() for n in a.nur.split(',') if n.strip()}
        fehlt = wahl - set(namen)
        if fehlt:
            sys.exit(f'Unbekannte Varianten: {", ".join(sorted(fehlt))}')
        varianten = [v for v in varianten if v['name'] in wahl or v['name'] == 'basis']
    if a.einfrieren and a.nur:
        sys.exit('--einfrieren nur mit dem ganzen Katalog (ohne --nur).')
    erwartet = {n.strip() for n in a.aenderung_erwartet.split(',') if n.strip()}

    stamp = datetime.datetime.now().strftime('%Y-%m-%d_%H%M%S')
    lauf = os.path.join(a.ausgabe, f'{stamp}_{a.aufloesung}')
    ref_dir = os.path.join(a.ausgabe, 'referenz', a.aufloesung)
    os.makedirs(lauf)
    ref_info = None
    if os.path.isfile(os.path.join(ref_dir, 'referenz.json')):
        with open(os.path.join(ref_dir, 'referenz.json'), encoding='utf-8') as f:
            ref_info = json.load(f)
    stand = git_stand()
    log(f'testvarianten.py {VERSION}: {len(varianten)} Varianten, Auflösung {a.aufloesung}, Repo-Stand {stand}')
    log(f'Ausgabe: {lauf}')
    if ref_info:
        log(f'Referenz: {ref_dir} (vom {ref_info.get("datum")}, Stand {ref_info.get("stand")})')
    else:
        log('Noch keine Referenz für diese Auflösung (mit --einfrieren anlegen).')

    defs = kat.get('ausschnitte', [])
    ergebnisse = []
    bilder_basis = None
    mond = None
    bogen = {d['name']: [] for d in defs}
    abbruch = False
    for nr, v in enumerate(varianten):
        name = v['name']
        vdir = os.path.join(lauf, name)
        os.makedirs(vdir)
        log(f'\n[{nr + 1}/{len(varianten)}] {name}: {v.get("beschreibung", "")}')
        v = {**v, 'erwartung': erwartung(v, basis)}
        e = {'name': name, 'beschreibung': v.get('beschreibung', ''), 'erwartungBasis': v.get('erwartung'),
             'definition': definition_hash(v, basis_hash)}
        try:
            J = variante_json(basis, v, kat_dir)
        except (KeyError, IndexError, ValueError, OSError) as ex:
            e['fehler'] = f'Variante nicht anwendbar: {ex}'
            log('  ' + e['fehler'])
            ergebnisse.append(e)
            abbruch = True
            continue
        pj = os.path.join(vdir, 'parameter.json')
        with open(pj, 'w', encoding='utf-8') as f:
            json.dump(J, f, ensure_ascii=False, indent=1)
        cmd = [sys.executable, VOLL, pj, '--ordner', a.ordner, '--ausgabe', vdir, '--name', name, '--aufloesung', a.aufloesung,
               '--cache', os.path.join(lauf, '_cache')]
        if not a.linear:
            cmd.append('--kein-linear')
        if a.threads:
            cmd += ['--threads', str(a.threads)]
        cmd += [str(x) for x in v.get('argumente', [])]
        if a.leistung:
            cmd.append('--leistung')
        t0 = time.time()
        env = dict(os.environ, PYTHONIOENCODING='utf-8')
        with open(os.path.join(vdir, 'log.txt'), 'w', encoding='utf-8') as lf:
            rc = subprocess.run(cmd, stdout=lf, stderr=subprocess.STDOUT, env=env).returncode
        e['laufzeitSekunden'] = round(time.time() - t0, 1)
        lj = os.path.join(vdir, f'{name}_leistung.json')
        if a.leistung and os.path.isfile(lj):
            try:  # nur die Gesamtwerte übernehmen; Einzelheiten stehen in <variante>/<variante>_leistung.md
                with open(lj, encoding='utf-8') as f:
                    g = json.load(f)
                e['leistung'] = {**{k: g['gesamt'].get(k) for k in ('dauerS', 'spitzeProzessMB', 'rssMaxMB', 'prozessCpuMittel', 'cpuMittel', 'gpuMittel', 'gpuMax', 'gpuSpeicherMaxMB')},
                                 'logischeKerne': g['system'].get('logischeKerne')}
            except (OSError, ValueError, KeyError):
                pass
        tif = os.path.join(vdir, f'{name}_16bit.tif')
        if rc != 0 or not os.path.isfile(tif):
            e['fehler'] = f'finsternis_voll.py mit Code {rc} beendet, siehe {name}/log.txt'
            log('  ' + e['fehler'])
            ergebnisse.append(e)
            abbruch = True
            continue
        with open(os.path.join(vdir, f'{name}_protokoll.json'), encoding='utf-8') as f:
            prot = json.load(f)
        img = lesen(tif)
        m = prot['ergebnis']['mond']
        if mond is None:
            mond = {'cx': m['cx'], 'cy': m['cy'], 'r': m['r']}     # Ringe/Ausschnitte für alle Varianten gleich (von der Basis)
        e['mond'] = {k: m[k] for k in ('cx', 'cy', 'r')}
        if name == 'basis':     # Skript 1.12: Abweichung zur Tool-Vorschau und Plausibilitäts-Hinweise je Serie
            e['serienTool'] = [{'name': ps.get('name'), 'abweichungTool': ps.get('abweichungTool'), 'hinweis': ps.get('hinweis')}
                               for ps in prot.get('serien', []) if ps.get('abweichungTool') or ps.get('hinweis')]
        e['kennzahlen'] = kennzahlen(img, mond)
        aus = ausschnitte(img, mond, defs, lauf, name)
        for k, b in aus.items():
            bogen[k].append((name, b))
        if name == 'basis':
            bilder_basis = img
        else:
            e['vsBasis'] = vergleich(img, bilder_basis, mond, os.path.join(lauf, f'{name}__diff_basis.png')) if bilder_basis is not None else None
        # Referenz
        rt = os.path.join(ref_dir, f'{name}_16bit.tif')
        rv = (ref_info or {}).get('varianten', {}).get(name)
        if rv is None or not os.path.isfile(rt):
            e['vsReferenz'] = {'hinweis': 'keine Referenz für diese Variante'}
        elif rv.get('definition') != e['definition']:
            e['vsReferenz'] = {'hinweis': 'Variante oder Basis-JSON seit dem Einfrieren geändert, kein Vergleich'}
        else:
            e['vsReferenz'] = vergleich(img, lesen(rt), mond, os.path.join(lauf, f'{name}__diff_referenz.png'))
            if a.linear:
                rl = os.path.join(ref_dir, f'{name}_linear32.tif')
                ll = os.path.join(vdir, f'{name}_linear32.tif')
                if os.path.isfile(rl) and os.path.isfile(ll):
                    e['vsReferenzLinear'] = vergleich(lesen(ll), lesen(rl), mond)
        # Erwartungen prüfen
        pruef = []
        if name != 'basis' and v.get('erwartung') in ('gleich', 'anders') and e.get('vsBasis'):
            ok = e['vsBasis']['gleich'] == (v['erwartung'] == 'gleich')
            pruef.append(ok)
            e['okBasis'] = ok
        vr = e['vsReferenz']
        if 'gleich' in vr:
            gewollt = 'alle' in erwartet or name in erwartet
            e['okReferenz'] = vr['gleich'] or gewollt
            e['aenderungGewollt'] = gewollt and not vr['gleich']
            pruef.append(e['okReferenz'])
        e['ok'] = all(pruef) if pruef else None
        vb = e.get('vsBasis') or {}
        log(f'  {e["laufzeitSekunden"]:.0f} s; zur Basis: ' + (f'max {vb["maxAbweichung"]:g}, {100 * vb["anteilGeaendert"]:.3f} % geändert' if 'maxAbweichung' in vb else '–')
            + '; zur Referenz: ' + (f'max {vr["maxAbweichung"]:g}, {100 * vr["anteilGeaendert"]:.3f} % geändert' if 'maxAbweichung' in vr else vr.get('hinweis', vr.get('fehler', '–')))
            + ('' if e['ok'] is None else ('  → OK' if e['ok'] else '  → ABWEICHUNG')))
        ergebnisse.append(e)
        if not (a.behalten or a.einfrieren):
            os.remove(tif)
        del img

    shutil.rmtree(os.path.join(lauf, '_cache'), ignore_errors=True)
    for k, lst in bogen.items():
        kontaktbogen(lst, os.path.join(lauf, f'kontaktbogen__{k}.png'))

    if a.einfrieren and not abbruch:
        if os.path.isdir(ref_dir):
            shutil.rmtree(ref_dir)
        os.makedirs(ref_dir)
        info = {'datum': stamp, 'stand': stand, 'parameter': os.path.abspath(a.parameter), 'parameterHash': basis_hash,
                'ordner': os.path.abspath(a.ordner), 'katalog': os.path.abspath(a.katalog), 'lauf': lauf,
                'varianten': {e['name']: {'definition': e['definition']} for e in ergebnisse}}
        for e in ergebnisse:
            for suf in ('_16bit.tif', '_linear32.tif', '_protokoll.json'):
                q = os.path.join(lauf, e['name'], e['name'] + suf)
                if os.path.isfile(q):
                    if suf == '_protokoll.json':
                        shutil.copy2(q, ref_dir)
                    else:
                        shutil.move(q, os.path.join(ref_dir, e['name'] + suf))
        with open(os.path.join(ref_dir, 'referenz.json'), 'w', encoding='utf-8') as f:
            json.dump(info, f, ensure_ascii=False, indent=1)
        log(f'\nReferenz eingefroren: {ref_dir}')
    elif a.einfrieren:
        log('\nNicht eingefroren: mindestens eine Variante ist abgebrochen.')

    meta = {'testvarianten': VERSION, 'datum': stamp, 'stand': stand, 'aufloesung': a.aufloesung, 'parameter': os.path.abspath(a.parameter),
            'parameterHash': basis_hash, 'ordner': os.path.abspath(a.ordner), 'katalog': os.path.abspath(a.katalog),
            'referenz': ref_info and {k: ref_info.get(k) for k in ('datum', 'stand', 'parameterHash')}, 'mond': mond,
            'ringeR': RINGE, 'ausschnitte': defs, 'varianten': ergebnisse}
    with open(os.path.join(lauf, 'kennzahlen.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    bericht(meta, os.path.join(lauf, 'bericht.md'))
    fehl = [e['name'] for e in ergebnisse if e.get('ok') is False]
    log(f'\nFertig: {lauf}\\bericht.md' if os.name == 'nt' else f'\nFertig: {lauf}/bericht.md')
    if abbruch:
        log('Mindestens eine Variante ist abgebrochen (siehe Bericht).')
        sys.exit(2)
    if fehl:
        log('Abweichungen bei: ' + ', '.join(fehl))
        sys.exit(1)
    log('Alle Erwartungen erfüllt.')


def bericht(m, path):
    def pz(x, n=3):
        return '–' if x is None else f'{100 * x:.{n}f} %'

    def vg(d):
        if not d:
            return '–'
        if 'maxAbweichung' not in d:
            return d.get('hinweis') or d.get('fehler') or '–'
        return 'pixelgleich' if d['gleich'] else f'max {d["maxAbweichung"]:g}, {pz(d["anteilGeaendert"])} geändert'

    def ok(x):
        return '–' if x is None else ('✓' if x else '✗')
    L = [f'# Testvarianten {m["datum"]} ({m["aufloesung"]})', '',
         f'- Repo-Stand: {m["stand"]}, testvarianten.py {m["testvarianten"]}',
         f'- Basis-JSON: `{m["parameter"]}` (Hash {m["parameterHash"]})',
         f'- RAWs: `{m["ordner"]}`',
         '- Referenz: ' + (f'vom {m["referenz"]["datum"]}, Stand {m["referenz"]["stand"]}' if m['referenz'] else 'keine'),
         '- Mond (Basis, Ausgabepixel): ' + (f'cx {m["mond"]["cx"]:.1f}, cy {m["mond"]["cy"]:.1f}, R {m["mond"]["r"]:.1f}' if m['mond'] else '–'),
         '- „gleich“ heißt pixelgleich im 16-Bit-Bild (keine einzige Stufe Unterschied). Abweichungen in 16-Bit-Stufen (65535 = weiß).', '',
         '## Ergebnis', '', '| Variante | Beschreibung | Zeit | zur Basis | Erwartung | zur Referenz | OK |', '|---|---|---|---|---|---|---|']
    for e in m['varianten']:
        if e.get('fehler'):
            L.append(f'| {e["name"]} | {e["beschreibung"]} | – | **Fehler:** {e["fehler"]} | – | – | ✗ |')
            continue
        ref = vg(e.get('vsReferenz')) + (' (gewollt)' if e.get('aenderungGewollt') else '')
        L.append(f'| {e["name"]} | {e["beschreibung"]} | {e["laufzeitSekunden"]:.0f} s | {vg(e.get("vsBasis")) if e["name"] != "basis" else "–"} | '
                 f'{e.get("erwartungBasis") or "–"} {ok(e.get("okBasis")) if e.get("okBasis") is not None else ""} | {ref} | {ok(e.get("ok"))} |')
    if any(e.get('leistung') for e in m['varianten']):
        f0 = lambda x, fmt='{:.0f}': '–' if x is None else fmt.format(x)
        L += ['', '## Leistung (finsternis_voll.py --leistung)', '',
              'Prozess-CPU: 100 % = ein Thread voll. GPU systemweit (nvidia-smi). Einzelheiten je Phase: `<variante>/<variante>_leistung.md`.', '',
              '| Variante | Dauer s | RAM-Spitze MB | Prozess-CPU Ø % (Anteil Threads) | GPU Ø/max % | GPU-Speicher MB |', '|---|---:|---:|---:|---:|---:|']
        for e in m['varianten']:
            g = e.get('leistung')
            if not g:
                continue
            nk = g.get('logischeKerne') or 1
            L.append(f'| {e["name"]} | {f0(g["dauerS"], "{:.1f}")} | {f0(g.get("spitzeProzessMB") or g.get("rssMaxMB"))} | '
                     f'{f0(g["prozessCpuMittel"])} ({f0(g["prozessCpuMittel"] / nk if g["prozessCpuMittel"] is not None else None)} %) | '
                     f'{f0(g["gpuMittel"])}/{f0(g["gpuMax"])} | {f0(g["gpuSpeicherMaxMB"])} |')
    st = next((e.get('serienTool') for e in m['varianten'] if e['name'] == 'basis'), None)
    if st:
        L += ['', '## Vorschau (Tool) gegen Export, Basis', '',
              'Skript minus Tool-JSON je weiterer Serie. „weicht ab“ ab 0,05° oder 0,5 Arbeitspixeln; Hinweis = Plausibilitätsprüfung.', '',
              '| Serie | Drehung ° | Versatz Arbeitspx | Helligkeit % | Mond Arbeitspx (x, y, r) | Hinweis |', '|---|---:|---:|---:|---:|---|']
        for x in st:
            a = x.get('abweichungTool') or {}
            dv = a.get('versatzArbeitspx')
            mo = a.get('mondArbeitspx')
            L.append(f'| {x["name"]} | ' + (f'{a["drehungGrad"]:+.3f}' if 'drehungGrad' in a else '–')
                     + (' ⚠' if a.get('vorschauWeichtAb') else '') + ' | '
                     + (f'{dv[0]:+.2f}, {dv[1]:+.2f}' if dv else '–') + ' | '
                     + (f'{100 * a["helligkeitRel"]:+.2f}' if 'helligkeitRel' in a else '–') + ' | '
                     + (f'{mo[0]:+.2f}, {mo[1]:+.2f}, {mo[2]:+.2f}' if mo else '–') + ' | '
                     + (', '.join(x.get('hinweis') or []) or '–') + ' |')
    L += ['', '## Kennzahlen je Ring (R = Mondradius, Helligkeit Y 0…1 im entwickelten Bild)', '',
          'Rauschen = σ aus dem Laplace-Rest (Struktur zählt teilweise mit, also nur relativ zwischen Varianten vergleichen).', '']
    ringe = m['ringeR']
    for feld, titel, f in (('median', 'Median Y', lambda x: f'{x:.4f}'), ('p99', '99 % Y', lambda x: f'{x:.4f}'),
                           ('uebersteuert', 'übersteuert', lambda x: pz(x, 2)), ('schwarz', 'schwarz', lambda x: pz(x, 2)),
                           ('rauschen', 'Rauschen σ', lambda x: f'{x:.5f}')):
        L += [f'**{titel}**', '', '| Variante | ' + ' | '.join(f'{a:g}–{b:g} R' for a, b in ringe) + ' |', '|---' * (len(ringe) + 1) + '|']
        for e in m['varianten']:
            if not e.get('kennzahlen'):
                continue
            L.append(f'| {e["name"]} | ' + ' | '.join(f(k[feld]) if k.get(feld) is not None else '–' for k in e['kennzahlen']) + ' |')
        L.append('')
    L += ['## Bilder', '', '- `kontaktbogen__<ausschnitt>.png`: alle Varianten nebeneinander, in der Reihenfolge der Tabelle (zeilenweise).',
          '- `<variante>__<ausschnitt>.png`: Einzelausschnitte, ohne Interpolation ganzzahlig vergrößert.',
          '- `<variante>__diff_basis.png` / `__diff_referenz.png`: Abweichung je Pixel (Maximum je Block): schwarz = gleich, '
          'grau 64 = 1 Stufe, heller = logarithmisch mehr (weiß = 65535).', '',
          'Ausschnitte (Winkel 0° = rechts, 90° = oben; Abstand und halbe Breite in R):', '']
    for d in m['ausschnitte']:
        L.append(f'- {d["name"]}: ' + ('Gesamtbild verkleinert' if d.get('gesamt') else f'{d["winkelGrad"]:g}°, {d["abstandR"]:g} R, ±{d["halbeBreiteR"]:g} R')
                 + (f' – {d["beschreibung"]}' if d.get('beschreibung') else ''))
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(L) + '\n')


if __name__ == '__main__':
    for _s in (sys.stdout, sys.stderr):
        if hasattr(_s, 'reconfigure'):
            _s.reconfigure(encoding='utf-8', errors='replace')
    main()
