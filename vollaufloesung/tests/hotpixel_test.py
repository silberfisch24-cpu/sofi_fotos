"""Test für hot_pixels (Skript 1.5) auf einer künstlichen Bayer-Aufnahme: eine defekte Rot-Photosite wird ersetzt,
ein Stern (Gauß σ = 0,5…1,6 Photosites, mittig und halb versetzt, alle Farben) bleibt unverändert. Aufruf: python3 vollaufloesung/tests/hotpixel_test.py"""
import os, sys, types
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from finsternis_voll import hot_pixels

H, W = 120, 160
y, x = np.mgrid[:H, :W]
cols = np.array([[0, 1], [3, 2]])  # RGGB
ok = True
for sg in (0.5, 0.7, 1.0, 1.2, 1.4, 1.6):
    for ox, oy in ((0, 0), (0.5, 0), (0.5, 0.5)):
        a = (2048 + 600 + 5 * x + (x * 7 + y * 13) % 11).astype(np.float64)  # Schwarzwert 2048, schwacher Verlauf
        a += 18000 * np.exp(-((x - 100 - ox) ** 2 + (y - 60 - oy) ** 2) / (2 * sg ** 2))
        a = a.astype(np.uint16)
        a[40, 40] = 30000  # Rot-Photosite (gerade Zeile, gerade Spalte)
        ref = a.copy()
        r = types.SimpleNamespace(raw_image_visible=a, raw_colors_visible=np.tile(cols, (H // 2, W // 2)),
                                  black_level_per_channel=[2048] * 4, white_level=16383)
        n = hot_pixels(r)
        st = np.array_equal(a[50:70, 90:110], ref[50:70, 90:110])
        good = n == 1 and a[40, 40] < 2048 + 900 and st
        ok &= good
        if not good:
            print(f'σ={sg} Versatz {ox}/{oy}: ersetzt {n}, Hot-Pixel danach {a[40, 40]}, Stern unverändert {st}')
print('OK' if ok else 'FEHLER'); sys.exit(0 if ok else 1)
