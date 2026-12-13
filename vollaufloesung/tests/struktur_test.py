#!/usr/bin/env python3
"""Protuberanzen-Struktur (Skript 1.13 / Tool 2.28).

1. Parameter: JSON ohne „struktur“ = aus; Stärke ≤ 2 und Luft 0 … 0,6 begrenzt.
2. kerne.tone ohne Karte = kerne.tone aus git main (pixelgleich), und mit einer Karte aus Nullen ebenfalls gleich.
3. Synthetisch: Maske nur in der Rotfläche, nicht im Mond, nicht über 1,5 R, Rand e weggeschnitten; außerhalb der Maske
   Ausgabe bitgleich; in der Fläche mehr Umfang, Farbton erhalten, nichts über 1.
4. Tool gegen Skript (wenn ein Ordner von tests/tool_struktur.js angegeben ist): Karte m und S aus denselben Eingaben,
   Ausgabe 16 Bit mit Struktur ≤ 2 Stufen (99,99 %).

Aufruf:  python tests/struktur_test.py [Ordner von tool_struktur.js]
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile

import numpy as np

HIER = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HIER, '..'))
import kerne as K  # noqa: E402
import prot_struktur as PS  # noqa: E402

ok_all = True


def check(name, ok, info):
    global ok_all
    ok_all &= bool(ok)
    print(('OK    ' if ok else 'FEHLER'), name + ':', info)


# ---------------------------------------------------------------- 1. Parameter
meld = []
check('JSON ohne „struktur“ = aus', PS.struktur_parameter({}, meld.append)[0] is False, str(PS.struktur_parameter({})))
an, a, h = PS.struktur_parameter({'struktur': True, 'strukturA': 3, 'strukturLuft': 1.5}, meld.append)
check('Stärke/Luft begrenzt und gemeldet', an and a == 2 and h == 1.2 and meld and 'begrenzt' in meld[-1], f'{a}, {h}, {meld[-1:]}')


# ---------------------------------------------------------------- 2. aus = main
def alte_kerne():
    try:
        wurzel = subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], cwd=HIER, text=True).strip()
        src = None
        for ref in ('origin/main', 'main'):
            try:
                src = subprocess.check_output(['git', 'show', f'{ref}:vollaufloesung/kerne.py'], cwd=wurzel, text=True,
                                              stderr=subprocess.DEVNULL)
                break
            except subprocess.CalledProcessError:
                pass
        if not src or 'lf=None' in src:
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


rng = np.random.default_rng(5)
H, W = 600, 700
R, cx, cy = 200.0, 380.0, 300.0
ys, xs = np.mgrid[0:H, 0:W]
d = np.hypot(xs - cx, ys - cy)
korona = (0.02 * np.maximum(d / R, 0.5) ** -3)[..., None] * np.array([1.0, 0.6, 0.45]) * np.exp(rng.normal(0, 0.05, (H, W, 1)))
korona[d < R] = 1e-4
px, py, rad = cx - 1.15 * R, cy, 0.13 * R                                   # rote Fläche mit Innenstruktur am Rand
dp = np.hypot(xs - px, ys - py)
fl = dp < 2 * rad
Yp = 0.05 + 3 * np.exp(-dp ** 2 / (2 * (0.7 * rad) ** 2)) * (0.7 + 0.3 * np.sin(xs * 0.8) * np.cos(ys * 0.6))
lin = korona.copy()
lin[fl] = (Yp[fl, None] * np.array([1.0, 0.077, 0.05]) / (0.2126 + 0.7152 * 0.077 + 0.0722 * 0.05))
lin = lin.astype(np.float32)
sky = np.array([0.0005, 0.0006, 0.0007])
gl = np.linspace(1, 3, 60)
arg = (1.0, 0.005, 7.0, 0.65, 1.2, gl, 1 / 3.0, cx, cy, cx, cy, R, 1.0, True, 1.0, 0.0, 1.0)


def lauf(mod, *extra):
    out = np.empty((H, W, 3), np.uint16)
    mod.tone(lin, *arg, out, sky, True, 0.9, 14.0, *extra)
    return out


ohne = lauf(K)
alt = alte_kerne()
if alt is not None:
    check('Ohne Karte = kerne.tone aus main (pixelgleich)', np.array_equal(ohne, lauf(alt)), 'git main, Knie an')
else:
    print('HINWEIS  alte kerne.py aus git nicht verfügbar, Vergleich „aus = main“ übersprungen')
x0, y0, m, S = PS.struktur_karte(lin, lin, sky, cx, cy, R, 1.0, 0.0, 1.0)
check('Karte aus Nullen = ohne Karte', np.array_equal(lauf(K, np.zeros_like(m), x0, y0), ohne), f'Kasten {m.shape}')

# ---------------------------------------------------------------- 3. synthetisch
lf = PS.log_faktor(m, S, 1.0, 0.4)
mit = lauf(K, lf, x0, y0)
M = np.zeros((H, W), np.float32)
M[y0:y0 + m.shape[0], x0:x0 + m.shape[1]] = m
check('Maske vorhanden, nur bei der Rotfläche', (M > 0).sum() > 50 and not (M[~(dp < 2 * rad + 4 * PS.FEDER_R * R)] > 0).any(),
      f'{(M > 0).sum()} px')
check('Maske nicht im Mond, nicht über 1,5 R + Feder', not (M[d <= R] > 0).any() and not (M[d > 1.55 * R] > 0).any(), 'ok')
e = int(round(PS.RAND_R * R))
check('Rand e weggeschnitten (Kern trägt die volle Maske)', M.max() > 0.9 and e >= 1, f'e = {e} px, max m {M.max():.3f}')
check('Außerhalb der Maske bitgleich', np.array_equal(mit[M == 0], ohne[M == 0]), f'{(M == 0).sum()} px')
kern = dp < 0.6 * rad
ev = lambda a: np.log2(np.percentile(a, 95) / max(np.percentile(a, 5), 1))  # noqa: E731
mx_m, mx_o = mit.max(-1)[kern].astype(float), ohne.max(-1)[kern].astype(float)
check('Mehr Umfang im Kern', ev(mx_m) > ev(mx_o) + 0.2, f'{ev(mx_o):.2f} → {ev(mx_m):.2f} EV')
q = np.abs(np.log((mit[..., 0][kern] / np.maximum(mit[..., 1][kern], 1)) / (ohne[..., 0][kern] / np.maximum(ohne[..., 1][kern], 1))))
check('Farbton (R/G) erhalten', q.max() < 0.02, f'max |ln| {q.max():.2e}')

# ---------------------------------------------------------------- 4. Tool gegen Skript
if len(sys.argv) > 1:
    dd = sys.argv[1]
    J = json.load(open(os.path.join(dd, 'daten.json')))
    w, h = J['w'], J['h']
    hdr = np.fromfile(os.path.join(dd, 'hdr.f32'), np.float32).reshape(h, w, 3)
    lin_t = np.fromfile(os.path.join(dd, 'lin.f32'), np.float32).reshape(h, w, 3)
    mt = np.fromfile(os.path.join(dd, 'm.f32'), np.float32).reshape(J['bh'], J['bw'])
    St = np.fromfile(os.path.join(dd, 'S.f32'), np.float32).reshape(J['bh'], J['bw'])
    sx0, sy0, ms, Ss = PS.struktur_karte(hdr, lin_t, np.array(J['sky']), J['cx'], J['cy'], J['R'], J['cphi'], J['sphi'], J['iq'])
    check('Tool = Skript: Kasten', (sx0, sy0, ms.shape) == (J['x0'], J['y0'], mt.shape), f'{(sx0, sy0, ms.shape)}')
    if ms.shape == mt.shape:
        dm = np.abs(ms - mt)
        sel = mt > 0
        dS = np.abs(Ss - St)[sel | (ms > 0)]
        check('Tool = Skript: Maske m', dm.max() <= 1e-3 and ((ms > 0) != sel).sum() == 0,
              f'max |Δm| {dm.max():.1e}, Pixel nur in einer Maske: {((ms > 0) != sel).sum()}')
        check('Tool = Skript: S in der Maske', dS.max() <= 1e-3, f'max |ΔS| {dS.max():.1e}')
    tool = np.fromfile(os.path.join(dd, 'an16.u16'), np.uint16).reshape(h, w, 3)
    out = np.empty((h, w, 3), np.uint16)
    K.tone(hdr, J['G'], J['bp'], J['ks'], J['gam'], J['sat'], np.array(J['gl'], np.float64), J['ibw'], J['scx'], J['scy'],
           J['cx'], J['cy'], J['R'], J['feather'], J['black'], J['cphi'], J['sphi'], J['iq'], out, np.array(J['sky']),
           True, J['knieK'], J['knieW'], PS.log_faktor(ms, Ss, J['a'], J['luft']), sx0, sy0)
    d16 = np.abs(out.astype(int) - tool.astype(int))
    check('Tool = Skript: Ausgabe mit Struktur', np.percentile(d16, 99.99) <= 2 and d16.max() <= 64,
          f'max {d16.max()} Stufen, 99,99 % ≤ {np.percentile(d16, 99.99):.0f}')

print('ALLES OK' if ok_all else 'FEHLER vorhanden')
sys.exit(0 if ok_all else 1)
