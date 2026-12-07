#!/usr/bin/env python3
"""Vergleich Browser-Tool gegen Skript auf denselben RAWs (Pflicht-Test für Skript-PRs).

Eingaben: das lineare HDR des Tools (32-Bit-TIFF „finsternis-fusion-linear.tif“ aus dem Tool-Export
oder rohe float32-Datei <B>x<H>) und das lineare 32-Bit-TIFF des Skripts. Das Skript-Ergebnis wird
per Flächenmittelung auf die Arbeitsauflösung des Tools verkleinert (wie resampleTo im Tool) und
dann in Ringen um den Mond verglichen. Ausgabe: Median und 90-%-Quantil von |log(Skript/Tool)| der
Luminanz, dazu der Median-Versatz der Farbe als log(R/G) und log(B/G) (Skript minus Tool). Der zeigt
Unterschiede bei Weißabgleich, Farbmatrix oder Demosaicing, die in der Luminanz kaum auffallen.

Aufruf: python vergleich_tool.py <tool_hdr> <skript_linear32.tif> <parameter.json> [--faktor F]
"""
import argparse
import json
import math
import re

import numpy as np
import tifffile


def area_matrix(n_src, n_dst):
    """Gewichte für Flächenmittelung n_src → n_dst (Zeilen summieren auf 1)."""
    s = n_src / n_dst
    M = np.zeros((n_dst, n_src))
    for i in range(n_dst):
        a, b = i * s, (i + 1) * s
        for j in range(int(math.floor(a)), min(n_src, int(math.ceil(b)))):
            w = min(b, j + 1) - max(a, j)
            if w > 0:
                M[i, j] = w
        M[i] /= M[i].sum()
    return M


def load_tool(path):
    m = re.search(r'(\d+)x(\d+)\.f32$', path)
    if m:
        w, h = int(m.group(1)), int(m.group(2))
        return np.fromfile(path, np.float32).reshape(h, w, 3)
    return tifffile.imread(path).astype(np.float32)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('tool')
    ap.add_argument('skript')
    ap.add_argument('parameter')
    a = ap.parse_args()
    J = json.load(open(a.parameter, encoding='utf-8'))
    T = load_tool(a.tool)
    S = tifffile.imread(a.skript).astype(np.float64)
    h, w = T.shape[:2]
    My, Mx = area_matrix(S.shape[0], h), area_matrix(S.shape[1], w)
    Sd = np.einsum('ij,jkc->ikc', My, np.einsum('lk,jkc->jlc', Mx, S))
    m = J['mond']
    yy, xx = np.mgrid[0:h, 0:w]
    d = np.hypot(xx - m['cx'], yy - m['cy']) / m['r']
    yt = T @ np.array([0.2126, 0.7152, 0.0722])
    ys = Sd @ np.array([0.2126, 0.7152, 0.0722])
    ok = (yt > 1e-6) & (ys > 1e-6)
    print(f'Tool {w}×{h}, Skript {S.shape[1]}×{S.shape[0]} → verkleinert')
    res = {}
    for lo, hi, name in ((1.0, 1.08, 'Rand (Zone A)'), (1.08, 1.5, 'innere Korona'), (1.5, 3, 'mittlere Korona'), (3, 6, 'äußere Korona')):
        sel = ok & (d >= lo) & (d < hi)
        r = np.abs(np.log(ys[sel] / yt[sel]))
        bias = float(np.median(np.log(ys[sel] / yt[sel])))
        res[name] = (float(np.median(r)), float(np.quantile(r, 0.9)), bias, int(sel.sum()))
        cs = sel & (T[..., 0] > 1e-6) & (T[..., 1] > 1e-6) & (T[..., 2] > 1e-6) & (Sd[..., 0] > 1e-6) & (Sd[..., 1] > 1e-6) & (Sd[..., 2] > 1e-6)
        rg = float(np.median(np.log(Sd[cs, 0] / Sd[cs, 1]) - np.log(T[cs, 0] / T[cs, 1])))
        bg = float(np.median(np.log(Sd[cs, 2] / Sd[cs, 1]) - np.log(T[cs, 2] / T[cs, 1])))
        res[name] += (rg, bg)
        print(f'  {name:16s} |log| Median {res[name][0]:.4f}, 90 % {res[name][1]:.4f}, Versatz {bias:+.4f}, '
              f'Farbe log(R/G) {rg:+.4f}, log(B/G) {bg:+.4f}  (n={res[name][3]})')
    return res


if __name__ == '__main__':
    main()
