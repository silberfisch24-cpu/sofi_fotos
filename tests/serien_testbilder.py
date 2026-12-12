"""Synthetische Testbilder für tests/tool_v219.js: 3 Serien mit 7, 7 und 5 Bildern (16-Bit-TIFF, 600×400).
Korona ∝ (r/R)^-4,5 mit Strahlen, Mond R = 60 px, Serie k um (1,5k; -0,8k) px verschoben und 0,01k rad gedreht.
Belichtung 1/250 … 1/4 s, steht im Dateinamen (…_1_250.tif), da die Dateien kein EXIF haben.
Aufruf: python3 tests/serien_testbilder.py ORDNER [--gleich]   (braucht numpy, tifffile)
--gleich: 3 Serien zu je 7 Bildern (für tests/tool_v223.js; die 5er-Serie hat wegen des Sockels 0,003 bei
kürzeren Belichtungen außen systematisch hellere Werte und würde von Kappa-Sigma zu Recht verworfen)."""
import pathlib
import sys

import numpy as np
import tifffile

out = pathlib.Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
H, W = 400, 600
y, x = np.mgrid[0:H, 0:W].astype(float)
rng = np.random.default_rng(1)
ts = [1/250, 1/125, 1/60, 1/30, 1/15, 1/8, 1/4]
k = 0
for s, n in enumerate([7, 7, 7] if '--gleich' in sys.argv else [7, 7, 5]):
    cx, cy = 300 + s * 1.5, 200 - s * 0.8
    r = np.hypot(x - cx, y - cy) / 60
    th = np.arctan2(y - cy, x - cx) + 0.01 * s
    kor = np.where(r > 1, np.maximum(r, 1) ** -4.5 * (1 + 0.5 * np.cos(4 * th) + 0.3 * np.cos(7 * th)), 0.0)
    for t in ts[:n]:
        k += 1
        v = kor * t * 40
        img = np.clip(np.stack([v * 1.1, v, v * 0.9], -1) + rng.normal(0, 0.002, (H, W, 3)) + 0.003, 0, 1)
        tifffile.imwrite(out / f'IMG_{9000 + k}_1_{round(1 / t)}.tif', (img * 65535).astype(np.uint16))
