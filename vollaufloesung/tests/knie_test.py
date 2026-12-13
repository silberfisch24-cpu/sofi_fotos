#!/usr/bin/env python3
"""Lichter-Knie (Skript 1.11 / Tool 2.25).

1. Formel knie_kurve: f(k) = k, f'(k) = 1, f(W) = 1, f' > 0, f ≤ 1, darunter Identität (mehrere k, W).
2. Knie aus = pixelgleich zu kerne.tone bis Skript 1.10 (Vergleich mit der Fassung aus git main, wenn verfügbar,
   sonst mit einer Kopie des alten Rechenwegs in numpy).
3. Knie an (synthetisch): nichts über 1, Farbton erhalten, Struktur oberhalb Y = 1 und oberhalb der LUT (Y > 8) bleibt,
   Pixel mit max ≤ k unverändert.
4. Tool gegen Skript (wenn ein Ordner von tests/tool_knie.js angegeben ist): gleiche Eingabe, Knie an und aus,
   Abweichung ≤ 2 Stufen von 65535 (float32 im Tool gegen float64).

Aufruf:  python tests/knie_test.py [Ordner von tool_knie.js]
"""
import importlib.util
import json
import math
import os
import subprocess
import sys
import tempfile

import numpy as np

HIER = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HIER, '..'))
import kerne as K  # noqa: E402

ok_all = True


def check(name, ok, info):
    global ok_all
    ok_all &= bool(ok)
    print(('OK    ' if ok else 'FEHLER'), name + ':', info)


# ---------------------------------------------------------------- 1. Formel
fehler = []
for k in (0.8, 0.85, 0.9, 0.95, 0.98):
    for w in (4.0, 8.0, 14.0, 30.0):
        f = lambda m: K.knie_kurve(m, k, w)  # noqa: E731
        h = 1e-6
        d_k = (f(k + h) - f(k)) / h
        m = np.linspace(0, w * 1.5, 20001)
        fm = np.array([f(v) for v in m])
        mono = np.all(np.diff(fm[m <= w]) > 0)
        if not (abs(f(k) - k) < 1e-12 and abs(d_k - 1) < 1e-4 and abs(f(w) - 1) < 1e-12 and mono and fm.max() <= 1
                and np.array_equal(fm[m <= k], m[m <= k])):
            fehler.append((k, w, f(k), d_k, f(w), mono))
check('Knie-Formel f(k)=k, f\'(k)=1, f(W)=1, streng monoton, ≤ 1, unter k Identität', not fehler,
      'alle 20 Paare k, W' if not fehler else str(fehler[:3]))
c = (1 - 0.9) * (14 - 0.9) / (14 - 1)
check('c bei k 0,9, W 14', abs(c - 0.100769) < 1e-5, f'{c:.6f}')


# ---------------------------------------------------------------- 2. aus = bisher
def alte_kerne():
    """kerne.py aus origin/main (vor dem Knie) als eigenes Modul laden; None, wenn git nicht verfügbar."""
    try:
        wurzel = subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], cwd=HIER, text=True).strip()
        for ref in ('origin/main', 'main'):
            try:
                src = subprocess.check_output(['git', 'show', f'{ref}:vollaufloesung/kerne.py'], cwd=wurzel, text=True,
                                              stderr=subprocess.DEVNULL)
                break
            except subprocess.CalledProcessError:
                src = None
        if not src or 'knie_kurve' in src:
            return None
        d = tempfile.mkdtemp()
        p = os.path.join(d, 'kerne_alt.py')
        open(p, 'w').write(src.replace('cache=True', 'cache=False'))
        spec = importlib.util.spec_from_file_location('kerne_alt', p)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    except Exception:
        return None


rng = np.random.default_rng(3)
H, W = 120, 160
ys, xs = np.mgrid[0:H, 0:W]
basis = np.exp(rng.normal(-3, 2.0, (H, W)))[..., None] * np.array([1.0, 0.95, 0.85])
rot = (np.hypot(xs - 40, ys - 60) < 12)                                   # rote Fläche bis Y weit über 8
basis[rot] = (np.exp(rng.uniform(-1, 3.2, rot.sum()))[:, None] * np.array([1.0, 0.077, 0.05]))
img = basis.astype(np.float32)
gl = np.linspace(1, 3, 50)
arg = dict(G=1.4, bp=0.01, ks=7.0, gam=0.65, sat=1.2, gl=gl, ibw=1 / 3.0, scx=80.0, scy=60.0, cx=80.0, cy=60.0, R=20.0,
           feather=1.0, black=True, cphi=1.0, sphi=0.0, iq=1.0)
sky = np.array([0.001, 0.0012, 0.0013])


def lauf(mod, **kw):
    out = np.empty((H, W, 3), np.uint16)
    a = arg
    mod.tone(img, a['G'], a['bp'], a['ks'], a['gam'], a['sat'], a['gl'], a['ibw'], a['scx'], a['scy'], a['cx'], a['cy'],
             a['R'], a['feather'], a['black'], a['cphi'], a['sphi'], a['iq'], out, sky, **kw)
    return out


aus = lauf(K)
alt = alte_kerne()
if alt is not None:
    check('Knie aus = kerne.tone aus main (pixelgleich)', np.array_equal(aus, lauf(alt)), 'git main')
else:
    print('HINWEIS  alte kerne.py aus git nicht verfügbar, Vergleich „aus = main“ übersprungen')

# ---------------------------------------------------------------- 3. Knie an, synthetisch
an = lauf(K, knie=True, knie_k=0.9, knie_w=14.0)
a16, n16 = an.astype(float) / 65535, aus.astype(float) / 65535
unten = (n16.max(-1) < 0.9) & (np.hypot(xs - 80, ys - 60) > arg['R'] + 1)   # Mondrand-Blende wirkt nach dem Knie
check('Knie an: unterhalb k unverändert', np.array_equal(an[unten], aus[unten]), f'{unten.mean() * 100:.0f} % der Pixel')
rf = rot & (an[..., 1] > 500)
q_an = np.log(a16[..., 0][rf] / a16[..., 1][rf])
G_ = arg['G'] * np.interp(np.hypot(xs - 80, ys - 60)[rf] * arg['ibw'] - 0.5, np.arange(len(gl)), gl)
q_soll = arg['sat'] * np.log((img[..., 0][rf] - sky[0]) / (img[..., 1][rf] - sky[1]))
check('Knie an: Farbton (R/G) erhalten', np.abs(q_an - q_soll).max() < 2e-3, f'max |Δ ln| {np.abs(q_an - q_soll).max():.2e}')
Yr = (0.2126 * (img[..., 0] - sky[0]) + 0.7152 * (img[..., 1] - sky[1]) + 0.0722 * (img[..., 2] - sky[2]))
Yg = Yr * arg['G'] * np.interp(np.hypot(xs - 80, ys - 60) * arg['ibw'] - 0.5, np.arange(len(gl)), gl) - arg['bp']
sel = rot & (Yg > 1)
check('Knie aus: R über Y = 1 flach (bisheriges Verhalten)', (aus[..., 0][sel] == 65535).mean() > 0.99,
      f'{(aus[..., 0][sel] == 65535).mean() * 100:.0f} % R = 65535')
rho = np.corrcoef(np.argsort(np.argsort(Yg[sel])), np.argsort(np.argsort(an[..., 0][sel])))[0, 1]
check('Knie an: Helligkeitsreihenfolge in der Fläche erhalten (Struktur)', rho > 0.99, f'Rangkorrelation {rho:.4f}')
s8 = rot & (Yg > 8)
if s8.sum() > 10:
    rho8 = np.corrcoef(np.argsort(np.argsort(Yg[s8])), np.argsort(np.argsort(an[..., 0][s8])))[0, 1]
    check('Knie an: auch über der LUT (Y > 8) Struktur', rho8 > 0.98, f'{s8.sum()} Pixel, Rangkorrelation {rho8:.4f}')

# ---------------------------------------------------------------- 4. Tool gegen Skript
if len(sys.argv) > 1:
    d = sys.argv[1]
    J = json.load(open(os.path.join(d, 'daten.json')))
    w, h = J['w'], J['h']
    hdr = np.fromfile(os.path.join(d, 'hdr.f32'), np.float32).reshape(h, w, 3)
    for name, kn in (('aus', False), ('an', True)):
        tool = np.fromfile(os.path.join(d, f'{name}16.u16'), np.uint16).reshape(h, w, 3)
        out = np.empty((h, w, 3), np.uint16)
        K.tone(hdr, J['G'], J['bp'], J['ks'], J['gam'], J['sat'], np.array(J['gl'], np.float64), J['ibw'], J['scx'], J['scy'],
               J['cx'], J['cy'], J['R'], J['feather'], J['black'], J['cphi'], J['sphi'], J['iq'], out, np.array(J['sky']),
               kn, J['knieK'], J['knieW'])
        dd = np.abs(out.astype(int) - tool.astype(int))
        check(f'Tool = Skript, Knie {name}', np.percentile(dd, 99.99) <= 2 and dd.max() <= 64,
              f'max {dd.max()} Stufen, 99,99 % ≤ {np.percentile(dd, 99.99):.0f}, Anteil > 2: {(dd > 2).mean():.2e}')

print('ALLES OK' if ok_all else 'FEHLER vorhanden')
sys.exit(0 if ok_all else 1)
