#!/usr/bin/env python3
"""Korona-Filter: Tool gegen Skript und Eigenschaften der Filter.

1. Eigenschaften (nur Skript, synthetisch): Ein rein radiales Profil mit Rauschen wird von NRGF flach (Ringmittel
   = m̄, Ringstreuung = s̄); FNRGF entfernt zusätzlich eine Winkelabhängigkeit cos 2θ; der Hochpass ändert ein Bild ohne
   Hochpass gleicht den Kontrast eines schwachen und eines starken feinen Strahls an (örtliche Normierung); der
   schwache bleibt sichtbar. (Ist ein Strahl die einzige Struktur, wird auch er auf das Umfeld normiert und schwächer.)
   Mondscheibe und Farbe bleiben unverändert.
2. Tool gegen Skript (wenn ein Ordner von tests/tool_korona.js angegeben ist): gleiche Eingabe, gleiches Ergebnis.
   Grenzen: |ln(Tool/Skript)| Median < 1e-4, 99 % < 1e-3 (Gleitkomma float32 gegen float64, Ringgrenzen).

Aufruf:  python tests/korona_vergleich.py [Ordner von tool_korona.js]
"""
import json
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import korona_filter as KF  # noqa: E402

ok_all = True


def check(name, ok, info):
    global ok_all
    ok_all &= bool(ok)
    print(('OK    ' if ok else 'FEHLER'), name + ':', info)


# ---------------------------------------------------------------- 1. Eigenschaften
H, W, R = 600, 800, 80.0
moon = {'cx': 400.3, 'cy': 300.6, 'r': R, 'q': 1.0, 'phi': 0.0}
sun = (402.0, 299.0)
ys, xs = np.mgrid[0:H, 0:W]
r = np.hypot(xs - sun[0], ys - sun[1])
th = np.arctan2(ys - sun[1], xs - sun[0])
rng = np.random.default_rng(1)
Lr = -4 * np.log(np.maximum(r, R) / R)                         # radialer Abfall ∝ r⁻⁴
noise = rng.normal(0, 0.05, (H, W))


def bild(L):
    Y = np.exp(L)
    out = np.stack([Y * 1.1, Y, Y * 0.8], -1).astype(np.float32)
    md = np.hypot(xs - moon['cx'], ys - moon['cy'])
    out[md < R] = 1e-6
    return out, md


img, md = bild(Lr + noise)
o = KF.korona_filter(img, moon, sun, {'art': 'nrgf'})
L = np.log(0.2126 * o[..., 0] + 0.7152 * o[..., 1] + 0.0722 * o[..., 2])
sel = (md > 1.1 * R) & (r < 3.5 * R)
prof = [L[sel & (np.abs(r - rr) < 2)].mean() for rr in np.arange(1.2 * R, 3.4 * R, 10)]
check('NRGF macht ein radiales Profil flach', np.ptp(prof) < 0.02, f'Ringmittel schwanken um {np.ptp(prof):.4f} (vorher {4 * math.log(3.4 / 1.2):.2f})')
check('Mondscheibe unverändert', np.array_equal(o[md < 0.98 * R], img[md < 0.98 * R]), 'innen bis 0,98 R identisch')

# Kein heller Saum am Mondrand (v2.16 / Skript 1.6): steiler Abfall r⁻¹⁰ wie an der echten inneren Korona.
# Bis Skript 1.5 blendete der Filter erst ab R ein, der Ring R … 1,01 R blieb ungefiltert und lag weit über dem nächsten.
img10, md = bild(-10 * np.log(np.maximum(r, R) / R))
o10 = KF.korona_filter(img10, moon, sun, {'art': 'nrgf'})
lum = lambda a: np.log(0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2])
ring_a = (md >= R) & (md < 1.01 * R)
ring_b = (md >= 1.02 * R) & (md < 1.04 * R)
stufe0 = lum(img10)[ring_a].mean() - lum(img10)[ring_b].mean()
stufe1 = lum(o10)[ring_a].mean() - lum(o10)[ring_b].mean()
check('Kein heller Saum am Rand', stufe1 <= stufe0 + 0.05, f'Stufe ln Y zwischen R…1,01 R und 1,02…1,04 R: vorher {stufe0:.2f}, gefiltert {stufe1:.2f}')

# Protuberanzen-Schutz: magenta Fleck (R/G = 15) bei 1,05 R bleibt unverändert, die Korona daneben wird gefiltert.
imgp, md = bild(Lr + noise)
fl = (np.hypot(xs - (moon['cx'] + 1.06 * R), ys - moon['cy']) < 4) & (md >= 1.01 * R)
imgp[fl] = imgp[fl] * np.array([15 / 1.1, 1, 1.5 / 0.8], np.float32)
an = KF.korona_filter(imgp, moon, sun, {'art': 'nrgf', 'protSchutz': True})
aus = KF.korona_filter(imgp, moon, sun, {'art': 'nrgf', 'protSchutz': False})
d_an = np.abs(np.log(an[fl][:, 1] / imgp[fl][:, 1])).max()
d_aus = np.abs(np.log(aus[fl][:, 1] / imgp[fl][:, 1])).max()
nb = (md > 1.06 * R) & (md < 1.2 * R) & ~fl
d_kor = np.abs(np.log(an[nb][:, 1] / aus[nb][:, 1])).max()
check('Protuberanz geschützt', d_an < 1e-5 and d_aus > 0.1 and d_kor < 1e-5,
      f'Änderung im Fleck mit Schutz {d_an:.1e}, ohne {d_aus:.2f}; Korona daneben gleich wie ohne Schutz ({d_kor:.1e})')
cr = o[..., 0] / o[..., 1]
check('Farbe bleibt', np.allclose(cr[sel], 1.1, rtol=1e-5), f'R/G {cr[sel].min():.6f}…{cr[sel].max():.6f}')

img2, _ = bild(Lr + 0.5 * np.cos(2 * th) + noise)
o1 = KF.korona_filter(img2, moon, sun, {'art': 'nrgf'})
o2 = KF.korona_filter(img2, moon, sun, {'art': 'fnrgf', 'ordnung': 4})
amp = lambda o: abs(np.mean((np.log(o[..., 1])[sel] - np.log(o[..., 1])[sel].mean()) * np.cos(2 * th[sel]))) * 2
a1, a2 = amp(o1), amp(o2)
check('FNRGF entfernt Winkelabhängigkeit', a2 < 0.15 * a1, f'Amplitude cos 2θ nach NRGF {a1:.3f}, nach FNRGF {a2:.3f}')

# FNRGF am Bildrand (Skript 1.17 / Tool v2.39): Geometrie wie 20261213-120832 (Sonne rechts unten, rechter Rand bei 6,5 R),
# rechte Seite heller (cos θ). Bis 1.16 fiel ein Ring unter 60 % Abdeckung auf den Mittelwert der vorhandenen Sektoren
# zurück, m sprang, und links oben stand ein Kreisbogen (hier +0,14 in ln Y). Geprüft: Sprung links oben über die Grenze
# höchstens so groß wie der normale Anstieg von Ring zu Ring.
F4 = 8
W4, H4, sx4, sy4, R4 = 6984 // F4, 4660 // F4, 4172.5 / F4, 3190.6 / F4, 431.9 / F4
ys4, xs4 = np.mgrid[0:H4, 0:W4].astype(np.float64)
r4, t4 = np.hypot(xs4 - sx4, ys4 - sy4) / R4, np.arctan2(ys4 - sy4, xs4 - sx4)
Y4 = np.exp(-4 * np.log(np.maximum(r4, 1)) + 0.5 * np.cos(t4) + 0.3 * np.cos(2 * t4) + rng.normal(0, 0.03, r4.shape))
Y4[r4 < 1] = 0
o4 = KF.korona_filter(np.repeat(Y4[..., None], 3, 2).astype(np.float32), {'cx': sx4, 'cy': sy4, 'r': R4, 'q': 1, 'phi': 0},
                      [sx4, sy4], {'art': 'fnrgf', 'staerke': 0.55, 'ordnung': 16}, log=lambda *x: None)[..., 1]
lo4 = np.log(np.maximum(o4, 1e-12)) + 4 * np.log(np.maximum(r4, 1))
lu4 = (t4 > -2.6) & (t4 < -2.0)
pr4 = np.array([lo4[lu4 & (r4 >= a) & (r4 < a + 0.1)].mean() for a in np.arange(6.2, 7.3, 0.1)])
st4 = np.diff(pr4)
check('FNRGF ohne Kreisbogen am Bildrand', st4.max() < 2 * np.median(st4) + 0.02,
      f'größter Schritt links oben 6,2–7,3 R {st4.max():.3f} (Median {np.median(st4):.3f}; bis 1.16: 0,147)')

# Hochpass: zwei feine Strahlen, einer schwach (0,05) und einer stark (0,4), auf Rauschen 0,02.
# Die Normierung auf den örtlichen Kontrast soll den schwachen anheben und den Unterschied verkleinern.
ray = lambda t0, a: a * np.exp(-((np.angle(np.exp(1j * (th - t0)))) * r / 2.0) ** 2) * (r > R)
img3, _ = bild(Lr + rng.normal(0, 0.02, (H, W)))
img4, _ = bild(Lr + rng.normal(0, 0.02, (H, W)) * 0 + (np.log(img3[..., 1]) - Lr) * (r > 0) + ray(0.7, 0.05) + ray(2.5, 0.4))
h4 = KF.korona_filter(img4, moon, sun, {'art': 'hochpass', 'detail': 1.0})


def kontrast(img, t0):
    Lg = np.log(img[..., 1])
    band = sel & (r > 1.3 * R) & (r < 3 * R)
    on = band & (np.abs(np.angle(np.exp(1j * (th - t0)))) * r < 1.0)
    off = band & (np.abs(np.abs(np.angle(np.exp(1j * (th - t0)))) * r - 8) < 1.5)
    return Lg[on].mean() - Lg[off].mean()


k0 = (kontrast(img4, 0.7), kontrast(img4, 2.5))
k1 = (kontrast(h4, 0.7), kontrast(h4, 2.5))
check('Hochpass: schwacher Strahl bleibt sichtbar', k1[0] > 0.3 * k0[0], f'Kontrast schwacher Strahl {k0[0]:.3f} → {k1[0]:.3f}')
check('Hochpass gleicht Kontraste an', k1[1] / k1[0] < 0.6 * k0[1] / k0[0],
      f'Verhältnis stark/schwach {k0[1] / k0[0]:.1f} → {k1[1] / k1[0]:.1f}')

# ---------------------------------------------------------------- 2. Tool gegen Skript
if len(sys.argv) > 1:
    d = sys.argv[1]
    for art in ('nrgf', 'fnrgf', 'hochpass', 'fnrgf_himmelvor'):
        p = os.path.join(d, art + '.json')
        if not os.path.exists(p):
            check(f'Tool = Skript {art}', False, 'Datei fehlt: ' + p)
            continue
        J = json.load(open(p))
        w, h = J['w'], J['h']
        lin = np.fromfile(os.path.join(d, art + '_lin.f32'), np.float32).reshape(h, w, 3)
        tool = np.fromfile(os.path.join(d, art + '_tool.f32'), np.float32).reshape(h, w, 3)
        hv = J.get('himmelVor')
        if hv:  # Himmel vor dem Filter (Skript 1.8 / Tool 2.22): Himmel, σ, ε und Ergebnis ≤ 1e-3 relativ
            import finsternis_voll as FV
            lin, sky, eps, sig = FV.himmel_vor_filter(lin, J['moon'], J['sun'], hv['himmel'], hv['bw'], hv['step'])
            rel = lambda a, b: abs(a - b) / max(abs(b), 1e-30)
            dsky = max(rel(a, b) for a, b in zip(sky, hv['sky']))
            check('Himmel vor dem Filter: Himmel, σ, ε Tool = Skript', dsky < 1e-3 and rel(sig, hv['sig']) < 1e-3 and rel(eps, hv['eps']) < 1e-3,
                  f'Himmel {np.round(sky, 6)} (Tool {np.round(hv["sky"], 6)}), σ {sig:.4g} ({hv["sig"]:.4g}), ε {eps:.4g} ({hv["eps"]:.4g})')
        py = KF.korona_filter(lin, J['moon'], J['sun'], J['filter'])
        Yt, Yp = tool.mean(2), py.mean(2)
        m = (Yt > 0) & (Yp > 0)
        e = np.abs(np.log(Yt[m] / Yp[m]))
        med, p99 = float(np.median(e)), float(np.percentile(e, 99))
        check(f'Tool = Skript {art.upper()}', med < 1e-4 and p99 < 1e-3, f'|ln(Tool/Skript)| Median {med:.1e}, 99 % {p99:.1e}, max {e.max():.1e}')

print('OK' if ok_all else 'FEHLER')
sys.exit(0 if ok_all else 1)
