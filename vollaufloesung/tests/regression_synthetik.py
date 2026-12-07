#!/usr/bin/env python3
"""Regressionstest des Vollauflösungs-Skripts mit synthetischen Serien und bekannten Wahrheitswerten.

Erzeugt drei Serien à 7 linearen 16-Bit-TIFFs nach dem Modell von demoFrames() im Tool (Mondscheibe,
Korona mit Strahlen, Chromosphäre, Protuberanzen, Photonen- und Ausleserauschen, Belichtungs-Jitter
bis 5 %, Versatz zwischen den Bildern), aber in doppelter Auflösung. Serie 2 und 3 sind zusätzlich
verschoben und um 0,6° bzw. 1,2° gedreht, Serie 3 hat Streulicht am Rand (Diamantring).
Dazu ein Parameter-JSON wie aus dem Tool, dessen Startwerte absichtlich um bis zu ±0,5 Arbeitspixel
verfälscht sind. Dann läuft finsternis_voll.py und das Protokoll wird gegen die Wahrheit geprüft:

- Versatz der Bilder innerhalb jeder Serie       < 0,20 px (= 0,1 Arbeitspixel, Kriterium des Tool-Tests;
  begrenzt durch Lucas-Kanade mit verrauschten Gradienten, wie im Tool)
- Mondmitte < 0,15 px, Mondradius < 0,15 px (Serie 1)
- gemessene Belichtungsverhältnisse            < 1 %
- Serien-Registrierung (Abbildung im Ring 1,2…3 R) < 0,25 px (Serie 2; Serie 3 mit Streulicht wird nur
  auf Auslassen geprüft, ihre Registrierung ist absichtlich gestört). 0,25 px = 0,125 Arbeitspixel: Maximum
  über den ganzen Ring, bei 3 R wirkt schon ein Drehwinkelfehler von 0,015° mit ≈ 0,2 px; die Kostenfunktion
  stützt sich auf verrauschte Koronastruktur (σ = F geglättet), daher etwas lockerer als die Einzelbilder
- Serie 3 (Streulicht) wird bei --serien alle ausgelassen

Aufruf: python tests/regression_synthetik.py [Arbeitsordner]
"""
import json
import math
import os
import subprocess
import sys
import tempfile

import numpy as np
import tifffile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, '..', 'finsternis_voll.py')

SC = 2.0                     # Ausgabepixel je Arbeitspixel (Tool-Beispieldaten 760×520 → 1520×1040)
W, H = int(760 * SC), int(520 * SC)
TIMES = [1 / 4000, 1 / 1000, 1 / 250, 1 / 60, 1 / 15, 1 / 4, 1]
TNAME = ['1-4000', '1-1000', '1-250', '1-60', '1-15', '1-4', '1s']
JIT = [1.05, 0.96, 1.03, 1, 0.95, 1.04, 0.98]
DRX = np.array([-7.3, -4.6, -2.1, 0, 2.4, 4.9, 7.7]) * SC
DRY = np.array([-1.4, -0.9, -0.4, 0, 0.5, 1.0, 1.6]) * SC
SERIES = [dict(ox=0, oy=0, rot=0.0, glare=0), dict(ox=38, oy=-14, rot=0.6, glare=0), dict(ox=74, oy=-30, rot=1.2, glare=1)]
MX, MY, R = W * 0.5 + 6 * SC, H * 0.5 - 4 * SC, 120 * SC          # Mond im Modell
SX, SY = MX - 3 * SC, MY - 1.5 * SC                                  # Sonne im Modell (fest gegenüber dem Mond)
C0 = (W / 2, H / 2)


def frame_shift(s, i):
    return DRX[i] + SERIES[s]['ox'] * SC, DRY[i] + SERIES[s]['oy'] * SC


def model_to_img(s, i, u, v):
    """Modellkoordinaten (u, v) → Bildkoordinaten von Serie s, Bild i (Umkehrung der Erzeugung)."""
    th = SERIES[s]['rot'] * math.pi / 180
    cr, sr = math.cos(th), math.sin(th)
    px, py = frame_shift(s, i)
    du, dv = u - C0[0], v - C0[1]
    return cr * du - sr * dv + px + C0[0], sr * du + cr * dv + py + C0[1]


def img_to_model(s, i, x, y):
    th = SERIES[s]['rot'] * math.pi / 180
    cr, sr = math.cos(th), math.sin(th)
    px, py = frame_shift(s, i)
    x1, y1 = x - px - C0[0], y - py - C0[1]
    return cr * x1 + sr * y1 + C0[0], -sr * x1 + cr * y1 + C0[1]


def generate(out):
    rng = np.random.default_rng(7)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    proms = [(MX + 1.04 * R * math.cos(a), MY + 1.04 * R * math.sin(a)) for a in (2.0, 3.6, 5.1)]
    names = []
    for s, pp in enumerate(SERIES):
        ser = []
        for i in range(7):
            acc = np.zeros((H, W, 3))
            for ax, ay in ((-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)):
                u, v = img_to_model(s, i, xx + ax, yy + ay)
                dm = np.hypot(u - MX, v - MY) / R
                ds = np.maximum(1, np.hypot(u - SX, v - SY) / R)
                th = np.arctan2(v - SY, u - SX)
                mod = 1 + 0.45 * np.sin(3 * th + 0.7) + 0.25 * np.sin(7 * th) + 0.15 * np.sin(13 * th + 1)
                C = 800 * mod / ds ** 3.5
                dsr = np.hypot(u - SX, v - SY) / R
                ang = np.exp(-np.arctan2(np.sin(th - 2.3), np.cos(th - 2.3)) ** 2 / (2 * 0.8 ** 2))
                ch = 1e5 * ang * np.exp(-np.maximum(0, dsr - 1) / 0.012) * (dsr < 1.06)
                pr = sum(2e4 * np.exp(-((u - p[0]) ** 2 + (v - p[1]) ** 2) / (2 * (5 * SC) ** 2)) for p in proms)
                gl = 0
                if pp['glare']:
                    gx, gy = MX + R * math.cos(-0.7), MY + R * math.sin(-0.7)
                    dg = np.hypot(u - gx, v - gy) + 3 * SC
                    gl = 3e6 * SC * SC / dg ** 2
                e = np.stack([C + ch + pr + gl, C * 0.97 + ch * 0.25 + pr * 0.3 + gl * 0.95, C * 0.9 + ch * 0.35 + pr * 0.4 + gl * 0.85], 2)
                e[dm < 1] = 0.02
                acc += e / 4
            L = acc * 0.01 * TIMES[i] * JIT[i]
            val = L + np.sqrt(np.maximum(L, 0) / 30000) * rng.standard_normal(L.shape) + 0.0008 * rng.standard_normal(L.shape)
            val = np.round(np.clip(val, 0, 1) * 16383) / 16383
            fn = f'S{s + 1}-B{i + 1}_{TNAME[i]}.tif'
            tifffile.imwrite(os.path.join(out, fn), np.round(val * 65535).astype(np.uint16), photometric='rgb')
            ser.append(fn)
        names.append(ser)
        print(f'Serie {s + 1} erzeugt', flush=True)
    return names


def make_json(names, path):
    rng = np.random.default_rng(3)
    to_w = lambda X: (X + 0.5) / SC - 0.5            # Ausgabepixel → Arbeitspixel
    noise = lambda: float(rng.uniform(-0.5, 0.5))
    mx, my = model_to_img(0, 3, MX, MY)
    bilder = []
    for i in range(7):
        px, py = frame_shift(0, i)
        bilder.append({'datei': names[0][i], 't': TIMES[i], 'evc': 0, 'iso': 0, 'blende': 0, 'zoneA': i < 4, 'zoneB': True,
                       'dx': (px - DRX[3]) / SC + noise(), 'dy': (py - DRY[3]) / SC + noise()})
    J = {'version': 'synthetisch', 'arbeitsaufloesung': [760, 520],
         'quelle': {'breite': W, 'hoehe': H, 'raw': False, 'halbeGroesse': False, 'faktorZuQuelle': SC},
         'farbe': None,
         'mond': {'cx': to_w(mx) + noise(), 'cy': to_w(my) + noise(), 'r': R / SC + noise(), 'abplattung': 0, 'grosseAchseGrad': 0},
         'sonnenmitte': {'dx': (SX - MX) / SC, 'dy': (SY - MY) / SC}, 'referenzbild': 3,
         'parameter': {'lo': 0.004, 'hi': 0.92, 'k': 1, 'd0': 0.08, 'd1': 0.35, 'ev': 0, 'bp': 0, 'ks': 10, 'gam': 1, 'alpha': 0.7,
                       'sat': 1, 'search': 24, 'alignMode': 'all', 'meas': True},
         'bilder': bilder,
         'serien': [{'name': f'Serie {s + 1}', 'dateien': names[s], 'bearbeitet': s == 0, 'verwendet': True,
                     'drehungGrad': None, 'versatz': None, 'mond': None} for s in range(3)],
         'ansicht': {'schwarzeMondscheibe': True, 'abplattungErlaubt': False, 'serienKombiniert': True, 'serienModus': 'mean'}}
    json.dump(J, open(path, 'w'), indent=1)


def main():
    work = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix='finsternis_test_')
    daten = os.path.join(work, 'daten')
    os.makedirs(daten, exist_ok=True)
    names = generate(daten)
    make_json(names, os.path.join(work, 'parameter.json'))
    out = os.path.join(work, 'ergebnis')
    subprocess.run([sys.executable, SCRIPT, os.path.join(work, 'parameter.json'), '--ordner', daten, '--ausgabe', out,
                    '--serien', 'alle', '--neu-ausrichten'], check=True)
    P = json.load(open(os.path.join(out, 'finsternis_protokoll.json'), encoding='utf-8'))
    fail = []
    # Versätze innerhalb der Serien
    for s, sp in enumerate(P['serien']):
        sidx = int(sp['name'].split()[-1]) - 1
        errs = []
        ref = next(i for i, b in enumerate(sp['bilder']) if abs(b['dx']) < 1e-12 and abs(b['dy']) < 1e-12)
        for i, b in enumerate(sp['bilder']):
            k = int(b['name'].split('-B')[1].split('_')[0]) - 1
            kr = int(sp['bilder'][ref]['name'].split('-B')[1].split('_')[0]) - 1
            px, py = frame_shift(sidx, k)
            rx, ry = frame_shift(sidx, kr)
            errs.append(math.hypot(b['dx'] - (px - rx), b['dy'] - (py - ry)))
        print(f'{sp["name"]}: Versatzfehler max {max(errs):.3f} px')
        if max(errs) > 0.20:
            fail.append(f'{sp["name"]} Versatz')
        # Belichtungen
        em = [b['belichtungGemessen'] for b in sp['bilder']]
        t = [TIMES[int(b['name'].split('-B')[1].split('_')[0]) - 1] * JIT[int(b['name'].split('-B')[1].split('_')[0]) - 1] for b in sp['bilder']]
        rel = [abs((em[i] / em[ref]) / (t[i] / t[ref]) - 1) for i in range(len(em))]
        print(f'{sp["name"]}: Belichtungsfehler max {max(rel) * 100:.2f} %')
        if max(rel) > 0.01:
            fail.append(f'{sp["name"]} Belichtung')
    # Mond Serie 1
    m = P['serien'][0]['mond']
    tx, ty = model_to_img(0, 3, MX, MY)
    dc, dr = math.hypot(m['cx'] - tx, m['cy'] - ty), abs(m['r'] - R)
    print(f'Mond: Mitte {dc:.3f} px, Radius {dr:.3f} px daneben')
    if dc > 0.15 or dr > 0.15:
        fail.append('Mond')
    # Registrierung der Serien: q = Rot(θ)(p − c) + c + t gegen die wahre Abbildung
    c = (m['cx'], m['cy'])
    used = [sp['name'] for sp in P['serien'][1:]]
    for sp in [x for x in P['serien'][1:] if x['name'] != 'Serie 3']:
        sidx = int(sp['name'].split()[-1]) - 1
        th = sp['drehungGrad'] * math.pi / 180
        tx_, ty_ = sp['versatz']
        e = []
        for a in np.linspace(0, 2 * math.pi, 36, endpoint=False):
            for rr in (1.2, 2.0, 3.0):
                px, py = c[0] + rr * R * math.cos(a), c[1] + rr * R * math.sin(a)
                u = px - c[0]
                v = py - c[1]
                qx, qy = math.cos(th) * u - math.sin(th) * v + c[0] + tx_, math.sin(th) * u + math.cos(th) * v + c[1] + ty_
                mu, mv = img_to_model(0, 3, px, py)
                wx, wy = model_to_img(sidx, 3, mu, mv)
                e.append(math.hypot(qx - wx, qy - wy))
        print(f'{sp["name"]}: Registrierung max {max(e):.3f} px (Drehung {sp["drehungGrad"]:.3f}°, wahr {SERIES[sidx]["rot"]:.3f}°)')
        if max(e) > 0.25:
            fail.append(f'{sp["name"]} Registrierung')
    gem = P['ergebnis']['serienGemittelt']
    print(f'gemittelt: {gem}')
    if 'Serie 3' in gem or 'Serie 2' not in gem:
        fail.append('Streulicht-Serie nicht ausgelassen' if 'Serie 3' in gem else 'Serie 2 fehlt')
    print('FEHLER: ' + ', '.join(fail) if fail else 'OK')
    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
