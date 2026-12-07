#!/usr/bin/env python3
"""Misst Linearität und Weißpunkt der rawpy-Dekodierung, wie finsternis_voll.py sie nutzt.

Vergleicht die Ausgabe von decode() mit den Rohdaten des Sensors (raw_image_visible):
- volle Auflösung: an jedem Bayer-Pixel muss der eigene Farbkanal (AHD behält die gemessenen Werte)
  gleich (roh − Schwarz) / (Weiß − Schwarz) sein, über den ganzen Bereich bis in die Sättigung;
- halbe Größe: R, B und das Mittel der zwei G eines 2×2-Quads, gleiche Formel;
- Weißpunkt: Rohwert = Weißwert → 1,0 (und als geclippt markiert), fester Wert für alle Bilder
  (adjust_maximum_thr = 0), kein Gamma (Steigung 1, Achsenabschnitt 0).

Aufruf: python tests/rawpy_linear_check.py <RAW> [<RAW> …]   → OK oder FEHLER je Datei
"""
import os
import sys

import numpy as np
import rawpy

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import finsternis_voll as V  # noqa: E402


def check(path):
    with rawpy.imread(path) as r:
        raw = r.raw_image_visible.astype(np.float64)
        col = r.raw_colors_visible            # 0=R, 1=G, 2=B, 3=G2
        black = np.array(r.black_level_per_channel, np.float64)
        white = float(r.white_level)
        if r.sizes.flip != 0:
            print(f'{os.path.basename(path)}: Bild ist gedreht (flip {r.sizes.flip}), Vergleich übersprungen')
            return True
    bl = black[col]
    ref = (raw - bl) / (white - bl)            # erwarteter linearer Wert je Bayer-Pixel
    ok = True
    # ---- volle Auflösung
    f = V.decode(path, False, 'AHD')
    cam = f['cam']
    ch = np.where(col == 3, 1, col)
    got = np.take_along_axis(cam, ch[..., None], 2)[..., 0].astype(np.float64)
    rng = np.random.default_rng(0)
    idx = rng.choice(raw.size, 400000, replace=False)
    g, e = got.ravel()[idx], np.clip(ref.ravel()[idx], 0, 1)
    d = np.abs(g - e)
    hi = e > 0.5
    A = np.vstack([e, np.ones_like(e)]).T
    slope, icpt = np.linalg.lstsq(A, g, rcond=None)[0]
    sat = raw >= white
    print(f'{os.path.basename(path)} voll: max |Δ| {d.max() * 65535:.1f} Digit, über 50 % Weiß {d[hi].max() * 65535 if hi.any() else 0:.1f} Digit '
          f'(n={int(hi.sum())}), Steigung {slope:.6f}, Achsenabschnitt {icpt * 65535:+.2f} Digit, '
          f'gesättigte Rohpixel {int(sat.sum())}, davon als geclippt erkannt {int((f["clip"][sat] == 255).mean() * 100) if sat.any() else 100} %')
    # Toleranz: Ausgabe ist auf 16 Bit gerundet (±1 Digit); Steigung nur prüfbar, wenn der Wertebereich groß ist
    ok &= d.max() * 65535 <= 1.0 and abs(icpt * 65535) <= 1.0 and (e.max() < 0.3 or abs(slope - 1) < 1e-4)
    if sat.any():
        ok &= bool((f['clip'][sat] == 255).all())
    # ---- halbe Größe
    h = V.decode(path, True, 'AHD')['cam'].astype(np.float64)
    H2, W2 = h.shape[:2]
    q = ref[:2 * H2, :2 * W2].reshape(H2, 2, W2, 2)
    c = col[:2 * H2, :2 * W2].reshape(H2, 2, W2, 2)
    exp = np.zeros((H2, W2, 3))
    for k, chs in ((0, (0,)), (1, (1, 3)), (2, (2,))):
        m = np.isin(c, chs)
        exp[..., k] = (np.clip(q, 0, 1) * m).sum(axis=(1, 3)) / m.sum(axis=(1, 3))
    dh = np.abs(h - exp)
    print(f'{os.path.basename(path)} halb: max |Δ| {dh.max() * 65535:.1f} Digit')
    ok &= dh.max() * 65535 <= 1.5  # G = gerundetes Mittel zweier Grünpixel
    print('OK' if ok else 'FEHLER')
    return ok


if __name__ == '__main__':
    sys.exit(0 if all([check(p) for p in sys.argv[1:]]) else 1)
