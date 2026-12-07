#!/usr/bin/env python3
"""Tests der Objektiv- und Farbversatz-Korrektur (objektiv.py, kerne.cfa_plane_warp, messe_dispersion).

1. Lensfun-Profil gegen Referenzwerte, die mit lensfunpy 1.18 (Lensfun 0.3.4) für dieselbe Kalibrierung
   berechnet wurden (Canon EF 70-300mm f/4-5.6L IS USM an EOS 90D, 6984×4660, 300 mm, f/8, Cropfaktor 1,613):
   Entvignettierungsfaktor 1/V und Quellkoordinaten Rot/Blau des Farbquerfehlers.
2. Adobe-LCP-Leser mit einer kleinen, selbst geschriebenen LCP-Datei (Format wie Adobe Lens Profile Creator).
3. Bayer-Mosaik einer synthetischen Mondscheibe, Rot und Blau bekannt verschoben: cfa_plane_warp mit dem
   gemessenen Versatz muss die Kanäle wieder auf Grün legen (Vorzeichen, Blockmitte bei half_size).
   Grenze 0,2 px volle Auflösung = 0,1 Halbpixel (Messung im Halbbild, Rand 1,5 px weich; echte Messungen
   haben ±0,11 px Standardfehler).

Aufruf: python tests/objektiv_test.py
"""
import math
import os
import sys
import tempfile

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import objektiv as O  # noqa: E402

fail = []


def check(name, ok, info):
    print(f'{"OK    " if ok else "FEHLER"} {name}: {info}')
    if not ok:
        fail.append(name)


# ---------------------------------------------------------------- 1. Lensfun gegen lensfunpy
W, H = 6984, 4660
pix = math.hypot(36, 24) / 1.613 / math.hypot(W, H)          # Pixelabstand wie Lensfun aus dem Cropfaktor
ex = {'objektiv': 'EF70-300mm f/4-5.6L IS USM', 'brennweite': 300.0, 'blende': 8.0, 'pixel_mm': pix}
pr = O.profil(ex, W, H, False, quelle='lensfun')
vm = O.vign_map(pr['vign'], W, H)
ref_v = {(0, 0): 1.100551, (0, W // 2): 1.0248312, (H // 2, 0): 1.0629306, (H // 2, W // 2): 0.9999982}
dv = max(abs(1 / vm[k] / v - 1) for k, v in ref_v.items())
check('Vignettierung = lensfun', dv < 5e-4, f'max. relative Abweichung {dv:.2e} (Ecke 1/V = {1 / vm[0, 0]:.5f}, lensfun 1.100551)')
# Farbquerfehler: Quellkoordinate Rot/Blau an zwei Pixeln, lensfun-Ausgabe [R, G, B] je (x, y)
ref_t = {(0, 0): [(0.8469002, 0.56497306), (6.8205154e-05, 0.0), (0.49963212, 0.33318207)],
         (H - 1, W - 1): [(6982.029, 4658.3926), (6982.8755, 4658.9575), (6982.376, 4658.6245)]}
t = pr['tca']
dt = 0.0
for (y, x), (r, g, b) in ref_t.items():
    u = math.hypot((x - t['x0']) / t['fx'], (y - t['y0']) / t['fy'])
    for c, key in ((r, 'rot'), (b, 'blau')):
        s = O.tca_scale(t[key], u)
        sx, sy = t['x0'] + (x - t['x0']) * s, t['y0'] + (y - t['y0']) * s
        # lensfun 0.3.4 legt auch Grün um bis zu 0,12 px daneben (Pixelmitten-Konvention); verglichen wird R−G bzw. B−G
        dt = max(dt, abs((sx - x) - (c[0] - g[0])), abs((sy - y) - (c[1] - g[1])))
check('Farbquerfehler = lensfun', dt < 0.02, f'max. Abweichung R−G/B−G {dt:.4f} px')

# ---------------------------------------------------------------- 2. LCP-Leser
lcp = '''<?xml version="1.0" encoding="UTF-8"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:stCamera="http://ns.adobe.com/photoshop/1.0/camera-profile">
   <photoshop:CameraProfiles><rdf:Seq>
    <rdf:li rdf:parseType="Resource">
     <stCamera:Author>Test</stCamera:Author><stCamera:Make>Canon</stCamera:Make><stCamera:Model>Canon EOS 90D</stCamera:Model>
     <stCamera:Lens>EF70-300mm f/4-5.6L IS USM</stCamera:Lens><stCamera:CameraRawProfile>True</stCamera:CameraRawProfile>
     <stCamera:SensorFormatFactor>1.613</stCamera:SensorFormatFactor>
     <stCamera:FocalLength>300</stCamera:FocalLength><stCamera:FocusDistance>10000</stCamera:FocusDistance>
     <stCamera:ApertureValue>6.0</stCamera:ApertureValue>
     <stCamera:PerspectiveModel rdf:parseType="Resource">
      <stCamera:Version>2</stCamera:Version>
      <stCamera:FocalLengthX>13.4234</stCamera:FocalLengthX><stCamera:FocalLengthY>13.4234</stCamera:FocalLengthY>
      <stCamera:ImageXCenter>0.5</stCamera:ImageXCenter><stCamera:ImageYCenter>0.5</stCamera:ImageYCenter>
      <stCamera:RadialDistortParam1>0.1</stCamera:RadialDistortParam1>
      <stCamera:VignetteModel rdf:parseType="Resource">
       <stCamera:VignetteModelParam1>-12.0</stCamera:VignetteModelParam1>
       <stCamera:VignetteModelParam2>30.0</stCamera:VignetteModelParam2>
       <stCamera:VignetteModelParam3>0</stCamera:VignetteModelParam3>
      </stCamera:VignetteModel>
      <stCamera:ChromaticRedGreenModel rdf:parseType="Resource">
       <stCamera:ScaleFactor>0.99985</stCamera:ScaleFactor><stCamera:RadialDistortParam1>-2.0</stCamera:RadialDistortParam1>
      </stCamera:ChromaticRedGreenModel>
      <stCamera:ChromaticBlueGreenModel rdf:parseType="Resource">
       <stCamera:ScaleFactor>1.0001</stCamera:ScaleFactor>
      </stCamera:ChromaticBlueGreenModel>
     </stCamera:PerspectiveModel>
    </rdf:li>
   </rdf:Seq></photoshop:CameraProfiles>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
'''
with tempfile.TemporaryDirectory() as td:
    path = os.path.join(td, 'Canon EF70-300mm f4-5.6L IS USM.lcp')
    with open(path, 'w', encoding='utf-8') as f:
        f.write(lcp)
    pl = O.profil(dict(ex, pixel_mm=None) | {'pixel_mm': pix}, W, H, False, lcp=path, quelle='lcp')
    fx_soll = 13.4234 * W                      # FocalLengthX · max(B, H), gleicher Sensor
    ok = (pl and pl['quelle'].startswith('Adobe') and abs(pl['vign']['fx'] / fx_soll - 1) < 2e-3
          and pl['vign']['k'] == [-12.0, 30.0, 0.0] and abs(pl['tca']['rot'][0] - 0.99985) < 1e-12
          and abs(pl['tca']['rot'][2] - 0.99985 * -2.0) < 1e-12 and abs(pl['tca']['blau'][0] - 1.0001) < 1e-12)
    check('LCP lesen', bool(ok), f'fx {pl["vign"]["fx"]:.1f} px (soll {fx_soll:.1f}), k {pl["vign"]["k"]}, Rot a0/a2 {pl["tca"]["rot"][0]}/{pl["tca"]["rot"][2]}')
    # Optische Mitte außerhalb der Bildmitte: x0 = ImageXCenter·B, y0 = ImageYCenter·H (nicht ·Dmax)
    path2 = os.path.join(td, 'mitte.lcp')
    with open(path2, 'w', encoding='utf-8') as f:
        f.write(lcp.replace('<stCamera:ImageXCenter>0.5<', '<stCamera:ImageXCenter>0.53<')
                   .replace('<stCamera:ImageYCenter>0.5<', '<stCamera:ImageYCenter>0.46<'))
    pm = O.profil(dict(ex, pixel_mm=pix), W, H, False, lcp=path2, quelle='lcp')
    x0s, y0s = (W - 1) / 2 + 0.03 * W, (H - 1) / 2 - 0.04 * H
    dm = max(abs(pm[k][q] - v) for k in ('vign', 'tca') for q, v in (('x0', x0s), ('y0', y0s)))
    check('LCP optische Mitte (B bzw. H)', dm < 0.02 * 1e-2 * W, f'x0 {pm["vign"]["x0"]:.2f} (soll {x0s:.2f}), '
          f'y0 {pm["vign"]["y0"]:.2f} (soll {y0s:.2f}, mit Dmax wäre es {(H - 1) / 2 - 0.04 * W:.2f})')
    # Hochformat (LibRaw flip 6): Ausgabe H×W, Sensor-Versatz (+0,03 B, −0,04 H) wird zu (+0,04 H, +0,03 B)
    p6 = O.profil(dict(ex, pixel_mm=pix), H, W, False, lcp=path2, quelle='lcp', flip=6)
    x6, y6 = (H - 1) / 2 + 0.04 * H, (W - 1) / 2 + 0.03 * W
    check('LCP optische Mitte im Hochformat', abs(p6['vign']['x0'] - x6) < 2 and abs(p6['vign']['y0'] - y6) < 2,
          f'x0 {p6["vign"]["x0"]:.1f} (soll {x6:.1f}), y0 {p6["vign"]["y0"]:.1f} (soll {y6:.1f})')

# ---------------------------------------------------------------- 3. Bayer-Mosaik mit verschobenem Rot/Blau
import kerne as K  # noqa: E402
sys.argv = ['x']
import finsternis_voll as FV  # noqa: E402

Hs, Ws = 1200, 1600
cx, cy, R = 805.3, 597.8, 300.0
shift = {'R': (0.4, 1.1), 'B': (-0.3, -1.3)}       # Rot/Blau erscheinen um diesen Betrag verschoben


def scene(x, y, d):
    r = np.hypot(x - cx - d[0], y - cy - d[1])
    # glatter Rand (Seeing ≈ 1,5 px), Korona fällt nach außen ab; Mondscheibe ≈ 2 % Restlicht
    return (0.6 * np.exp(-np.maximum(r - R, 0) / 60.0) + 0.05) * (0.98 / (1 + np.exp(-(r - R) / 1.5)) + 0.02)


yy, xx = np.mgrid[0:Hs, 0:Ws].astype(np.float64)
pat = np.array([[0, 1], [3, 2]])                    # R G / G B wie die 90D
mosaic = np.empty((Hs, Ws), np.float64)
for oy in (0, 1):
    for ox in (0, 1):
        c = pat[oy, ox]
        d = shift['R'] if c == 0 else (shift['B'] if c == 2 else (0, 0))
        mosaic[oy::2, ox::2] = scene(xx[oy::2, ox::2], yy[oy::2, ox::2], d)
white = 16383.0
rawm = np.round(mosaic * (white - 512) + 512).astype(np.uint16)


def half_image(raw):
    """LibRaw half_size nachgebaut: R, Mittel der beiden G, B je 2×2-Block, Schwarzwert abgezogen, 0…1."""
    r = raw.astype(np.float64) - 512
    return np.stack([r[0::2, 0::2], (r[0::2, 1::2] + r[1::2, 0::2]) / 2, r[1::2, 1::2]], 2).astype(np.float32) / (white - 512)


def measure(raw):
    img = half_image(raw)
    h, w, _ = img.shape
    one = np.empty((1, h, w, 5), np.float32)
    mx = img.max(2)
    K.warp_frame(img, np.zeros((h, w), np.uint8), mx, 0.0, 0.0, one[0])
    m = FV.fit_moon(one, [1.0], 0.97, 1.0, {'cx': cx / 2 - 0.25, 'cy': cy / 2 - 0.25, 'r': R / 2, 'q': 1, 'phi': 0}, False)
    d = FV.messe_dispersion(one[0], m, np.eye(3), 1.0, 0.97)
    return {'R': (2 * d['dR'][0], 2 * d['dR'][1]), 'B': (2 * d['dB'][0], 2 * d['dB'][1])}


one5 = np.array([1.0, 0, 0, 0, 0])
# a) nur Blockmitte (keine Verschiebung): Messung = eingebauter Versatz
r1 = rawm.copy()
for col in (0, 2):
    oy, ox = [int(q[0]) for q in np.nonzero(pat == col)]
    K.cfa_plane_warp(r1, oy, ox, True, (Ws - 1) / 2, (Hs - 1) / 2, 1.0, 1.0, one5, 0.0, 0.0, white)
m1 = measure(r1)
e1 = max(abs(m1[c][k] - shift[c][k]) for c in 'RB' for k in (0, 1))
check('Versatz messen (Halbbild, Blockmitte)', e1 < 0.2, f'gemessen R {m1["R"][0]:+.2f},{m1["R"][1]:+.2f}  B {m1["B"][0]:+.2f},{m1["B"][1]:+.2f}; '
      f'wahr R {shift["R"]}, B {shift["B"]}; Fehler max {e1:.3f} px')
# b) mit gemessenem Versatz korrigieren: Rest ≈ 0
r2 = rawm.copy()
for col, key in ((0, 'R'), (2, 'B')):
    oy, ox = [int(q[0]) for q in np.nonzero(pat == col)]
    K.cfa_plane_warp(r2, oy, ox, True, (Ws - 1) / 2, (Hs - 1) / 2, 1.0, 1.0, one5, m1[key][0], m1[key][1], white)
m2 = measure(r2)
e2 = max(abs(m2[c][k]) for c in 'RB' for k in (0, 1))
check('Versatz korrigieren', e2 < 0.2, f'Rest R {m2["R"][0]:+.3f},{m2["R"][1]:+.3f}  B {m2["B"][0]:+.3f},{m2["B"][1]:+.3f} px')
# c) ohne Blockmitte (wie LibRaw roh): R/B tragen zusätzlich ∓0,5 px Photosite-Lage
m0 = measure(rawm)
soll = {'R': (shift['R'][0] + 0.5, shift['R'][1] + 0.5), 'B': (shift['B'][0] - 0.5, shift['B'][1] - 0.5)}
e0 = max(abs(m0[c][k] - soll[c][k]) for c in 'RB' for k in (0, 1))
check('Photosite-Lage bei half_size', e0 < 0.2, f'ohne Blockmitte R {m0["R"][0]:+.2f},{m0["R"][1]:+.2f} B {m0["B"][0]:+.2f},{m0["B"][1]:+.2f} '
      f'(erwartet R {soll["R"]}, B {soll["B"]})')

print('FEHLER: ' + ', '.join(fail) if fail else 'OK')
sys.exit(1 if fail else 0)
