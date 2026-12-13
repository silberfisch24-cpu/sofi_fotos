"""Rechenkerne (numba, parallel) – 1:1-Portierung der Funktionen aus Finsternis-Fusion v2.6.

Konventionen wie im Tool:
- ausgerichtete Bilder: Array (n, H, W, 5) float32 mit R, G, B, Gewicht, Rohsättigung (max. Rohkanal)
- Koordinaten: Pixelmitten auf ganzen Zahlen, x nach rechts, y nach unten
"""
import math
import numpy as np
from numba import njit, prange

ST = 5


@njit(inline='always', cache=True)
def sstep(a, b, x):
    if x <= a:
        return 0.0
    if x >= b:
        return 1.0
    t = (x - a) / (b - a)
    return t * t * (3.0 - 2.0 * t)


@njit(inline='always', cache=True)
def crw(t):
    t2 = t * t
    t3 = t2 * t
    return ((-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2)


@njit(inline='always', cache=True)
def moon_dist(x, y, cx, cy, c, s, iq):
    dx = x - cx
    dy = y - cy
    u = dx * c + dy * s
    v = (-dx * s + dy * c) * iq
    return math.sqrt(u * u + v * v)


# ---------------------------------------------------------------- Farbe
@njit(parallel=True, cache=True)
def apply_color(cam, mul, M, has_m, out):
    """out = M · (mul ∘ cam), in place möglich (cam is out)."""
    H, W, _ = cam.shape
    a = M[0, 0] * mul[0]; b = M[0, 1] * mul[1]; c = M[0, 2] * mul[2]
    d = M[1, 0] * mul[0]; e = M[1, 1] * mul[1]; g = M[1, 2] * mul[2]
    h = M[2, 0] * mul[0]; i2 = M[2, 1] * mul[1]; j = M[2, 2] * mul[2]
    for y in prange(H):
        for x in range(W):
            R = cam[y, x, 0]; G = cam[y, x, 1]; B = cam[y, x, 2]
            if has_m:
                out[y, x, 0] = a * R + b * G + c * B
                out[y, x, 1] = d * R + e * G + g * B
                out[y, x, 2] = h * R + i2 * G + j * B
            else:
                out[y, x, 0] = R * mul[0]
                out[y, x, 1] = G * mul[1]
                out[y, x, 2] = B * mul[2]


# ---------------------------------------------------------------- Ausrichtung innerhalb einer Serie
@njit(parallel=True, cache=True)
def pyr_level0(rgb, mx, clip, e, lo, hi, ly, v):
    H, W, _ = rgb.shape
    for y in prange(H):
        for x in range(W):
            Y = 0.2126 * rgb[y, x, 0] + 0.7152 * rgb[y, x, 1] + 0.0722 * rgb[y, x, 2]
            if clip[y, x] < 64 and Y > lo * 1.5 and mx[y, x] < hi * 0.92:
                ly[y, x] = math.log(Y / e)
                v[y, x] = 1
            else:
                ly[y, x] = 0.0
                v[y, x] = 0


@njit(parallel=True, cache=True)
def pyr_down(ly, v, l2, v2):
    h2, w2 = l2.shape
    for y in prange(h2):
        for x in range(w2):
            y0 = 2 * y
            x0 = 2 * x
            nv = v[y0, x0] + v[y0, x0 + 1] + v[y0 + 1, x0] + v[y0 + 1, x0 + 1]
            if nv >= 2:
                s = (v[y0, x0] * ly[y0, x0] + v[y0, x0 + 1] * ly[y0, x0 + 1]
                     + v[y0 + 1, x0] * ly[y0 + 1, x0] + v[y0 + 1, x0 + 1] * ly[y0 + 1, x0 + 1])
                l2[y, x] = s / nv
                v2[y, x] = 1
            else:
                l2[y, x] = 0.0
                v2[y, x] = 0


@njit(parallel=True, cache=True)
def ssd(al, av, bl, bv, dx, dy, mask, use_mask, min_count):
    """Varianz der Log-Differenz A(x+d) − B(x) (wie ssd() im Tool)."""
    h, w = al.shape
    y0 = max(0, -dy); y1 = min(h, h - dy); x0 = max(0, -dx); x1 = min(w, w - dx)
    s = 0.0; s2 = 0.0; c = 0
    for y in prange(y0, y1):
        for x in range(x0, x1):
            if bv[y, x] == 0 or av[y + dy, x + dx] == 0:
                continue
            if use_mask and mask[y, x] == 0:
                continue
            d = al[y + dy, x + dx] - bl[y, x]
            s += d; s2 += d * d; c += 1
    if c < min_count:
        return np.inf
    return s2 / c - (s / c) * (s / c) + 1e-5


@njit(parallel=True, cache=True)
def lk_accum(al, av, bl, bv, ix, iy, fx, fy, mask, use_mask):
    h, w = al.shape
    h00 = 0.0; h01 = 0.0; h02 = 0.0; h11 = 0.0; h12 = 0.0; h22 = 0.0; g0 = 0.0; g1 = 0.0; g2 = 0.0; n = 0
    for y in prange(2, h - 2):
        ya = y + iy
        if ya < 1 or ya >= h - 2:
            continue
        for x in range(2, w - 2):
            if bv[y, x] == 0 or (use_mask and mask[y, x] == 0):
                continue
            xa = x + ix
            if xa < 1 or xa >= w - 2:
                continue
            if (av[ya, xa] == 0 or av[ya, xa + 1] == 0 or av[ya + 1, xa] == 0 or av[ya + 1, xa + 1] == 0
                    or av[ya, xa - 1] == 0 or av[ya, xa + 2] == 0 or av[ya - 1, xa] == 0 or av[ya + 2, xa] == 0):
                continue
            a00 = al[ya, xa]; a10 = al[ya, xa + 1]; a01 = al[ya + 1, xa]; a11 = al[ya + 1, xa + 1]
            val = (a00 * (1 - fx) + a10 * fx) * (1 - fy) + (a01 * (1 - fx) + a11 * fx) * fy
            gx = (((al[ya, xa + 1] - al[ya, xa - 1]) * (1 - fx) + (al[ya, xa + 2] - al[ya, xa]) * fx) * 0.5 * (1 - fy)
                  + ((al[ya + 1, xa + 1] - al[ya + 1, xa - 1]) * (1 - fx) + (al[ya + 1, xa + 2] - al[ya + 1, xa]) * fx) * 0.5 * fy)
            gy = (((al[ya + 1, xa] - al[ya - 1, xa]) * (1 - fy) + (al[ya + 2, xa] - al[ya, xa]) * fy) * 0.5 * (1 - fx)
                  + ((al[ya + 1, xa + 1] - al[ya - 1, xa + 1]) * (1 - fy) + (al[ya + 2, xa + 1] - al[ya, xa + 1]) * fy) * 0.5 * fx)
            r = bl[y, x] - val
            h00 += gx * gx; h01 += gx * gy; h02 += gx; h11 += gy * gy; h12 += gy; h22 += 1.0
            g0 += gx * r; g1 += gy * r; g2 += r; n += 1
    return h00, h01, h02, h11, h12, h22, g0, g1, g2, n


@njit(parallel=True, cache=True)
def warp_frame(rgb, clip, mx, dx, dy, out):
    """Verschieben um (dx, dy): bikubisch (Catmull-Rom), begrenzt auf die 4 Nachbarn; Gewicht = (1−Clipanteil)³."""
    H, W, _ = rgb.shape
    ix = int(math.floor(dx)); iy = int(math.floor(dy)); fx = dx - ix; fy = dy - iy
    wx = crw(fx); wy = crw(fy)
    w00 = (1 - fx) * (1 - fy); w01 = fx * (1 - fy); w10 = (1 - fx) * fy; w11 = fx * fy
    for y in prange(H):
        y0 = y + iy
        for x in range(W):
            x0 = x + ix
            if x0 < 0 or y0 < 0 or x0 >= W - 1 or y0 >= H - 1:
                for c in range(5):
                    out[y, x, c] = 0.0
                continue
            cub = x0 >= 1 and y0 >= 1 and x0 < W - 2 and y0 < H - 2
            for c in range(3):
                a = rgb[y0, x0, c]; b = rgb[y0, x0 + 1, c]; d = rgb[y0 + 1, x0, c]; e = rgb[y0 + 1, x0 + 1, c]
                if cub:
                    v = 0.0
                    for j in range(4):
                        yy = y0 + j - 1
                        v += wy[j] * (wx[0] * rgb[yy, x0 - 1, c] + wx[1] * rgb[yy, x0, c]
                                      + wx[2] * rgb[yy, x0 + 1, c] + wx[3] * rgb[yy, x0 + 2, c])
                    lo = min(a, b, d, e); hi = max(a, b, d, e)
                    v = lo if v < lo else (hi if v > hi else v)
                else:
                    v = a * w00 + b * w01 + d * w10 + e * w11
                out[y, x, c] = v
            cc = (clip[y0, x0] * w00 + clip[y0, x0 + 1] * w01 + clip[y0 + 1, x0] * w10 + clip[y0 + 1, x0 + 1] * w11) / 255.0
            vv = 1.0 - cc
            out[y, x, 3] = vv * vv * vv
            out[y, x, 4] = mx[y0, x0] * w00 + mx[y0, x0 + 1] * w01 + mx[y0 + 1, x0] * w10 + mx[y0 + 1, x0 + 1] * w11


@njit(cache=True)
def calib_pair(a, b, lim, floor, stride):
    H, W, _ = a.shape
    out = np.empty(((H * W) // stride + 1,), np.float64)
    n = 0
    p = 0
    while p < H * W:
        y = p // W; x = p - y * W
        if not (a[y, x, 3] < 0.98 or b[y, x, 3] < 0.98 or a[y, x, 4] > lim or b[y, x, 4] > lim):
            ya = 0.2126 * a[y, x, 0] + 0.7152 * a[y, x, 1] + 0.0722 * a[y, x, 2]
            yb = 0.2126 * b[y, x, 0] + 0.7152 * b[y, x, 1] + 0.0722 * b[y, x, 2]
            if ya > floor and yb > floor:
                out[n] = math.log(yb / ya); n += 1
        p += stride
    return out[:n]


# ---------------------------------------------------------------- Fusion
@njit(inline='always', cache=True)
def _grp(al, y, x, idx, ex, wk, invE, lo, lo3, hh, hi, res):
    # lv/sv: längste/kürzeste Belichtung mit Gewicht > 0; over: ein Bild war in diesem Pixel übersteuert
    sw = 0.0; sr = 0.0; sg = 0.0; sb = 0.0; lv = -1; sv = -1; over = False; short_all = idx[0]
    for q in range(idx.shape[0]):
        i = idx[q]
        if ex[i] < ex[short_all]:
            short_all = i
        wv = al[i, y, x, 3]
        if wv <= 0:
            continue
        if lv < 0 or ex[i] > ex[lv]:
            lv = i
        if sv < 0 or ex[i] < ex[sv]:
            sv = i
        r = al[i, y, x, 0]; g = al[i, y, x, 1]; b = al[i, y, x, 2]; m = al[i, y, x, 4]
        if m >= hh:
            over = True
        Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
        ww = sstep(lo, lo3, Y) * (1 - sstep(hh, hi, m)) * wv * wk[i]
        if ww > 0:
            sw += ww
            s = ww * invE[i]
            sr += s * r; sg += s * g; sb += s * b
    if sw > 1e-12:
        res[0] = sr / sw; res[1] = sg / sw; res[2] = sb / sw
    else:
        # kein Bild mit Gewicht: übersteuert → kürzeste, zu dunkel → längste Belichtung (wie Tool v2.7)
        if over:
            i = sv if sv >= 0 else short_all
        else:
            i = lv if lv >= 0 else short_all
        res[0] = al[i, y, x, 0] * invE[i]; res[1] = al[i, y, x, 1] * invE[i]; res[2] = al[i, y, x, 2] * invE[i]


@njit(parallel=True, cache=True)
def merge(al, ex, idxA, idxB, same, lo, hi, k, d0, d1, cx, cy, R, cphi, sphi, iq, out, outB, want_b):
    """mergeFrames(1, …) aus dem Tool. outB bekommt den Zone-B-Wert (für die Serien-Mittelung)."""
    n, H, W, _ = al.shape
    emax = ex.max()
    wk = np.empty(n); invE = np.empty(n)
    for i in range(n):
        wk[i] = (ex[i] / emax) ** k
        invE[i] = emax / ex[i]
    lo3 = lo * 3; hh = hi - 0.15
    for y in prange(H):
        rA = np.empty(3); rB = np.empty(3)
        for x in range(W):
            d = (moon_dist(x, y, cx, cy, cphi, sphi, iq) - R) / R
            beta = 1.0 if same else sstep(d0, d1, d)
            haveB = False
            if beta <= 0:
                _grp(al, y, x, idxA, ex, wk, invE, lo, lo3, hh, hi, rA)
                r = rA[0]; g = rA[1]; b = rA[2]
            elif beta >= 1:
                _grp(al, y, x, idxB, ex, wk, invE, lo, lo3, hh, hi, rB)
                haveB = True
                r = rB[0]; g = rB[1]; b = rB[2]
            else:
                _grp(al, y, x, idxA, ex, wk, invE, lo, lo3, hh, hi, rA)
                _grp(al, y, x, idxB, ex, wk, invE, lo, lo3, hh, hi, rB)
                haveB = True
                r = rA[0] * (1 - beta) + rB[0] * beta
                g = rA[1] * (1 - beta) + rB[1] * beta
                b = rA[2] * (1 - beta) + rB[2] * beta
            out[y, x, 0] = r; out[y, x, 1] = g; out[y, x, 2] = b
            if want_b:
                if sstep(d0, d1, d) > 0:
                    if not haveB:
                        _grp(al, y, x, idxB, ex, wk, invE, lo, lo3, hh, hi, rB)
                    outB[y, x, 0] = rB[0]; outB[y, x, 1] = rB[1]; outB[y, x, 2] = rB[2]
                else:
                    outB[y, x, 0] = 0.0; outB[y, x, 1] = 0.0; outB[y, x, 2] = 0.0


@njit(parallel=True, cache=True)
def combine_block(out, rB, ser, cov, mcx, mcy, mcr, y_off, d0, d1, cx, cy, R, cphi, sphi, iq, median):
    """Serien in Zone B mitteln (Mittel oder Median), wie in mergeFrames(…, combine=true)."""
    bh, W, _ = out.shape
    ns = ser.shape[0]
    for yy in prange(bh):
        y = yy + y_off
        vals = np.empty((ns + 1) * 3)
        tmp = np.empty(ns + 1)
        for x in range(W):
            d = (moon_dist(x, y, cx, cy, cphi, sphi, iq) - R) / R
            bc = sstep(d0, d1, d)
            if bc <= 0:
                continue
            cnt = 1
            vals[0] = rB[yy, x, 0]; vals[1] = rB[yy, x, 1]; vals[2] = rB[yy, x, 2]
            for s in range(ns):
                if cov[s, yy, x] == 0:
                    continue
                if math.hypot(x - mcx[s], y - mcy[s]) < mcr[s] * (1 + d0):
                    continue
                vals[cnt * 3] = ser[s, yy, x, 0]; vals[cnt * 3 + 1] = ser[s, yy, x, 1]; vals[cnt * 3 + 2] = ser[s, yy, x, 2]
                cnt += 1
            if cnt > 1:
                for c in range(3):
                    if median and cnt > 2:
                        for q in range(cnt):
                            tmp[q] = vals[q * 3 + c]
                        t = np.sort(tmp[:cnt])
                        m = t[cnt >> 1] if (cnt & 1) else (t[cnt // 2 - 1] + t[cnt // 2]) / 2
                    else:
                        m = 0.0
                        for q in range(cnt):
                            m += vals[q * 3 + c]
                        m /= cnt
                    out[yy, x, c] += bc * (m - rB[yy, x, c])


# ---------------------------------------------------------------- Serien: Kappa-Sigma (v1.9)
# c(n): Kehrwert des Erwartungswerts der MAD (um den Stichproben-Median, gerade n: Mittel der beiden mittleren)
# von n normalverteilten Werten mit σ = 1, für n = 3 … 32 (Monte-Carlo, 4·10⁶ Pixel je n). s = c(n)·MAD ist dann
# im Mittel σ; über n > 32 bleibt der letzte Wert (Grenzwert 1,4826 wird erst bei sehr großem n erreicht).
# Dieselbe Tabelle steht im Tool (app.js KAPPA_CN).
KAPPA_CN = np.array([2.204, 2.017, 1.804, 1.764, 1.687, 1.672, 1.633, 1.624, 1.601, 1.596, 1.581, 1.577, 1.566, 1.564,
                     1.556, 1.553, 1.547, 1.546, 1.540, 1.539, 1.535, 1.534, 1.531, 1.530, 1.527, 1.526, 1.524, 1.523,
                     1.521, 1.520])


@njit(inline='always', cache=True)
def _median_n(t, n):
    """Median der ersten n Werte (t wird sortiert), gerade n: Mittel der beiden mittleren (wie np.median)."""
    a = np.sort(t[:n])
    return a[n >> 1] if (n & 1) else 0.5 * (a[n // 2 - 1] + a[n // 2])


@njit(inline='always', cache=True)
def _gather(rB, ser, cov, mcx, mcy, mcr, yy, x, y, d0, offs, vals, Ys, ids, yd, use_yd):
    """Werte eines Pixels sammeln wie in combine_block: Referenz (Zone B) + Serien mit Abdeckung außerhalb ihres
    Mondkreises. Ys = Luminanz minus additiver Serien-Versatz (nur für die Entscheidung).
    use_yd (Skript 1.15, kappaArbeitspixel): Entscheidungs-Luminanz aus yd[Quelle, yy, x] (Kastenmittel im
    Arbeitspixel-Maßstab) statt aus dem Pixel; gemittelt werden weiter die ungeglätteten RGB."""
    vals[0] = rB[yy, x, 0]; vals[1] = rB[yy, x, 1]; vals[2] = rB[yy, x, 2]
    Ys[0] = 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2] - offs[0]
    if use_yd and math.isfinite(yd[0, yy, x]):     # ohne gültigen Kastenwert: Pixel wie bisher
        Ys[0] = yd[0, yy, x] - offs[0]
    ids[0] = 0
    cnt = 1
    for s in range(ser.shape[0]):
        if cov[s, yy, x] == 0:
            continue
        if math.hypot(x - mcx[s], y - mcy[s]) < mcr[s] * (1 + d0):
            continue
        r = ser[s, yy, x, 0]; g = ser[s, yy, x, 1]; b = ser[s, yy, x, 2]
        vals[cnt * 3] = r; vals[cnt * 3 + 1] = g; vals[cnt * 3 + 2] = b
        Ys[cnt] = 0.2126 * r + 0.7152 * g + 0.0722 * b - offs[s + 1]
        if use_yd and math.isfinite(yd[s + 1, yy, x]):
            Ys[cnt] = yd[s + 1, yy, x] - offs[s + 1]
        ids[cnt] = s + 1
        cnt += 1
    return cnt


@njit(parallel=True, cache=True)
def kappa_mad_block(sraw, rB, ser, cov, mcx, mcy, mcr, y_off, d0, d1, cx, cy, R, cphi, sphi, iq, offs, cn, yd, use_yd):
    """Pass 1: je Pixel in Zone B s = c(n)·MAD der versatzbereinigten Luminanzen; NaN, wenn n < 3 oder außerhalb."""
    bh, W, _ = rB.shape
    ns = ser.shape[0]
    for yy in prange(bh):
        y = yy + y_off
        vals = np.empty((ns + 1) * 3); Ys = np.empty(ns + 1); ids = np.empty(ns + 1, np.int64); dv = np.empty(ns + 1)
        for x in range(W):
            sraw[yy, x] = np.nan
            d = (moon_dist(x, y, cx, cy, cphi, sphi, iq) - R) / R
            if sstep(d0, d1, d) <= 0:
                continue
            n = _gather(rB, ser, cov, mcx, mcy, mcr, yy, x, y, d0, offs, vals, Ys, ids, yd, use_yd)
            if n < 3:
                continue
            m = _median_n(Ys.copy(), n)
            for q in range(n):
                dv[q] = abs(Ys[q] - m)
            sraw[yy, x] = cn[min(n, cn.shape[0] + 2) - 3] * _median_n(dv, n)


@njit(parallel=True, cache=True)
def kappa_block(out, rB, ser, cov, mcx, mcy, mcr, y_off, d0, d1, cx, cy, R, cphi, sphi, iq, offs, sig, kap, rej, tot, yd, use_yd):
    """Pass 2: Kappa-Sigma-Mittelung in Zone B. σ = gepoolte Karte sig (Kastenmittel von c(n)·MAD).
    Runde 1: Zentrum = Median, Runde 2: Zentrum = Mittel der Überlebenden aus Runde 1; verworfen wird, wer
    |Y − Versatz − Zentrum| > κ·σ. Bleiben weniger als ceil(n/2), zählen alle. Ergebnis = Mittel der Original-RGB
    der Überlebenden: Wird nichts verworfen, ist es exakt der Mittelwert wie in combine_block (n < 3 ebenso).
    rej/tot[yy, i]: Verwerfungen / Beiträge je Zeile und Quelle (0 = bearbeitete Serie, i = weitere Serie i−1)."""
    bh, W, _ = out.shape
    ns = ser.shape[0]
    for yy in prange(bh):
        y = yy + y_off
        vals = np.empty((ns + 1) * 3); Ys = np.empty(ns + 1); ids = np.empty(ns + 1, np.int64); keep = np.empty(ns + 1, np.bool_)
        for x in range(W):
            d = (moon_dist(x, y, cx, cy, cphi, sphi, iq) - R) / R
            bc = sstep(d0, d1, d)
            if bc <= 0:
                continue
            n = _gather(rB, ser, cov, mcx, mcy, mcr, yy, x, y, d0, offs, vals, Ys, ids, yd, use_yd)
            if n < 2:
                continue
            for q in range(n):
                keep[q] = True
            s = sig[yy, x]
            if n >= 3 and s > 0 and math.isfinite(s):
                lim = kap * s
                cen = _median_n(Ys.copy(), n)
                for _ in range(2):
                    k = 0
                    for q in range(n):
                        keep[q] = abs(Ys[q] - cen) <= lim
                        if keep[q]:
                            k += 1
                    if k < (n + 1) // 2:
                        for q in range(n):
                            keep[q] = True
                        break
                    cen = 0.0
                    for q in range(n):
                        if keep[q]:
                            cen += Ys[q]
                    cen /= k
            k = 0
            mr = 0.0; mg = 0.0; mb = 0.0
            for q in range(n):
                tot[yy, ids[q]] += 1
                if keep[q]:
                    k += 1
                    mr += vals[q * 3]; mg += vals[q * 3 + 1]; mb += vals[q * 3 + 2]
                else:
                    rej[yy, ids[q]] += 1
            out[yy, x, 0] += bc * (mr / k - rB[yy, x, 0])
            out[yy, x, 1] += bc * (mg / k - rB[yy, x, 1])
            out[yy, x, 2] += bc * (mb / k - rB[yy, x, 2])


# ---------------------------------------------------------------- Serien registrieren
@njit(parallel=True, cache=True)
def lum_log(rgb, L):
    H, W, _ = rgb.shape
    for y in prange(H):
        for x in range(W):
            Y = 0.2126 * rgb[y, x, 0] + 0.7152 * rgb[y, x, 1] + 0.0722 * rgb[y, x, 2]
            L[y, x] = math.log(Y) if Y > 1e-7 else np.nan


@njit(inline='always', cache=True)
def samp_l(L, x, y):
    H, W = L.shape
    x0 = int(math.floor(x)); y0 = int(math.floor(y))
    if x0 < 0 or y0 < 0 or x0 >= W - 1 or y0 >= H - 1:
        return np.nan
    fx = x - x0; fy = y - y0
    return (L[y0, x0] * (1 - fx) + L[y0, x0 + 1] * fx) * (1 - fy) + (L[y0 + 1, x0] * (1 - fx) + L[y0 + 1, x0 + 1] * fx) * fy


@njit(parallel=True, cache=True)
def reg_cost(pts, Lb, th, tx, ty, ccx, ccy, mcx, mcy, Rm, trunc):
    ct = math.cos(th); st = math.sin(th)
    m = pts.shape[0]
    s = 0.0; s2 = 0.0; n = 0
    for i in prange(m):
        u = pts[i, 0] - ccx; v = pts[i, 1] - ccy
        qx = ct * u - st * v + ccx + tx; qy = st * u + ct * v + ccy + ty
        ddx = qx - mcx; ddy = qy - mcy
        if ddx * ddx + ddy * ddy < Rm * Rm:
            continue
        l = samp_l(Lb, qx, qy)
        if not np.isfinite(l):
            continue
        d = pts[i, 2] - l
        s += d; s2 += d * d; n += 1
    if n < 0.4 * m:
        return np.inf
    var = s2 / n - (s / n) * (s / n)
    if trunc <= 0:
        return var
    # robust (abgeschnittene Quadrate, Tukey-artig): Streulicht oder Diamantring in einem Teil des Rings
    # verzerren sonst die Varianz; Mittelwert zuerst über die Punkte nahe am vorläufigen Mittel
    mu = s / n
    s = 0.0; n2 = 0
    for i in prange(m):
        u = pts[i, 0] - ccx; v = pts[i, 1] - ccy
        qx = ct * u - st * v + ccx + tx; qy = st * u + ct * v + ccy + ty
        ddx = qx - mcx; ddy = qy - mcy
        if ddx * ddx + ddy * ddy < Rm * Rm:
            continue
        l = samp_l(Lb, qx, qy)
        if not np.isfinite(l):
            continue
        d = pts[i, 2] - l - mu
        if d * d < trunc * trunc:
            s += d; n2 += 1
    if n2 > 0:
        mu += s / n2
    c2 = 0.0
    for i in prange(m):
        u = pts[i, 0] - ccx; v = pts[i, 1] - ccy
        qx = ct * u - st * v + ccx + tx; qy = st * u + ct * v + ccy + ty
        ddx = qx - mcx; ddy = qy - mcy
        if ddx * ddx + ddy * ddy < Rm * Rm:
            continue
        l = samp_l(Lb, qx, qy)
        if not np.isfinite(l):
            continue
        d = pts[i, 2] - l - mu
        c2 += min(d * d, trunc * trunc)
    return c2 / n


@njit(cache=True)
def reg_grid(pts, Lb, ths, txs, tys, ccx, ccy, mcx, mcy, Rm, trunc):
    be = np.inf; bth = 0.0; btx = 0.0; bty = 0.0
    for th in ths:
        for ty in tys:
            for tx in txs:
                e = reg_cost(pts, Lb, th, tx, ty, ccx, ccy, mcx, mcy, Rm, trunc)
                if e < be:
                    be = e; bth = th; btx = tx; bty = ty
    return be, bth, btx, bty


@njit(parallel=True, cache=True)
def warp_series(mov, th, tx, ty, k, ccx, ccy, out, cov):
    H, W, _ = mov.shape
    ct = math.cos(th); sn = math.sin(th)
    for y in prange(H):
        for x in range(W):
            u = x - ccx; v = y - ccy
            qx = ct * u - sn * v + ccx + tx; qy = sn * u + ct * v + ccy + ty
            x0 = int(math.floor(qx)); y0 = int(math.floor(qy))
            if x0 < 1 or y0 < 1 or x0 >= W - 2 or y0 >= H - 2:
                out[y, x, 0] = 0.0; out[y, x, 1] = 0.0; out[y, x, 2] = 0.0
                cov[y, x] = 0
                continue
            fx = qx - x0; fy = qy - y0
            wx = crw(fx); wy = crw(fy)
            for c in range(3):
                s = 0.0
                for j in range(4):
                    yy = y0 + j - 1
                    s += wy[j] * (wx[0] * mov[yy, x0 - 1, c] + wx[1] * mov[yy, x0, c] + wx[2] * mov[yy, x0 + 1, c] + wx[3] * mov[yy, x0 + 2, c])
                a = mov[y0, x0, c]; b = mov[y0, x0 + 1, c]; d = mov[y0 + 1, x0, c]; e = mov[y0 + 1, x0 + 1, c]
                lo = min(a, b, d, e); hi = max(a, b, d, e)
                s = lo if s < lo else (hi if s > hi else s)
                out[y, x, c] = s * k
            cov[y, x] = 1


# ---------------------------------------------------------------- Entwicklung
@njit(inline='always', cache=True)
def knie_kurve(m, k, w):
    """Lichter-Knie auf den hellsten Kanal m (nach Tonkurve und Sättigung): m ≤ k unverändert, darüber
    f = k + (m − k) / (1 + (m − k)/c) mit c = (1 − k)(w − k)/(w − 1). Damit f(k) = k, f'(k) = 1, f(w) = 1, f' > 0
    (streng monoton, stetig differenzierbar); w = Weißpunkt in Einheiten der fortgesetzten Kurve (fest, nicht das
    Bildmaximum -> unabhängig von Auflösung und Ausschnitt). Über w höchstens 1 (farbtonerhaltend begrenzt).
    Gleiche Formel wie kneeCurve im Tool."""
    if m <= k:
        return m
    c = (1.0 - k) * (w - k) / (w - 1.0)
    f = k + (m - k) / (1.0 + (m - k) / c)
    return f if f < 1.0 else 1.0


@njit(parallel=True, cache=True)
def tone(rgb, G, bp, ks, gam, sat, gl, ibw, scx, scy, cx, cy, R, feather, black, cphi, sphi, iq, out16, sky,
         knie=False, knie_k=0.9, knie_w=14.0, lf=None, lx0=0, ly0=0):
    # sky: Himmel je Kanal (linear, Länge 3) vor der Verstärkung abziehen, wie toneRGB im Tool ab v2.13
    # knie (Skript 1.11 / Tool 2.25, Standard aus): Tonkurve über Y = 1 hinaus fortsetzen (sonst flach weiß) und danach
    # alle drei Kanäle mit demselben Faktor knie_kurve(m)/m stauchen, m = max(R, G, B) -> Farbton und Sättigung bleiben,
    # unter knie_k unverändert. Aus: Rechenweg wie bis 1.10 (pixelgleich).
    # lf (Skript 1.13 / Tool 2.28, Protuberanzen-Struktur, prot_struktur.py): ln-Faktor im Kasten ab (lx0, ly0), nach dem
    # Knie auf alle Kanäle; über 1 farbtonerhaltend durch max geteilt. Nur wo lf != 0, sonst unverändert (pixelgleich).
    H, W, _ = rgb.shape
    NL = 4096; ymax = 8.0
    lut = np.empty(NL + 2)
    a_s = math.asinh(ks)
    ig = 1.0 / gam
    for i in range(NL + 1):
        t = i / NL
        yv = ymax * t * t
        f = math.asinh(ks * yv) / a_s if ks > 0.001 else yv
        f = max(f, 0.0) if knie else min(max(f, 0.0), 1.0)
        lut[i] = f ** ig
    lut[NL + 1] = lut[NL]
    glN = gl.shape[0] - 1
    m0 = R - feather; m1 = R
    for y in prange(H):
        sdy = y - scy; dy = y - cy
        for x in range(W):
            gain = G
            if glN > 0:
                # linear zwischen den Bin-Mitten interpolieren (in voller Auflösung sind die Bins mehrere Pixel breit,
                # eine Treppe gäbe sichtbare Ringe); wie toneRGB im Tool ab v2.9
                sdx = x - scx
                q = min(max(math.sqrt(sdx * sdx + sdy * sdy) * ibw - 0.5, 0.0), float(glN))
                b = int(q)
                u = q - b
                gain *= gl[b] * (1 - u) + gl[min(glN, b + 1)] * u
            r = (rgb[y, x, 0] - sky[0]) * gain; g = (rgb[y, x, 1] - sky[1]) * gain; bl = (rgb[y, x, 2] - sky[2]) * gain
            Yv = 0.2126 * r + 0.7152 * g + 0.0722 * bl - bp
            f = 0.0
            if Yv > 0:
                t = math.sqrt(Yv / ymax)
                if t >= 1:
                    if knie:   # über der LUT (Y > 8) direkt rechnen, wie toneTop im Tool
                        fv = math.asinh(ks * Yv) / a_s if ks > 0.001 else Yv
                        f = max(fv, 0.0) ** ig
                    else:
                        f = lut[NL]
                else:
                    q = t * NL; i = int(q); u = q - i
                    f = lut[i] * (1 - u) + lut[i + 1] * u
            Y0 = Yv + bp
            if Y0 > 1e-20:
                if sat == 1.0:
                    R2 = f * r / Y0; G2 = f * g / Y0; B2 = f * bl / Y0
                else:
                    R2 = f * (max(r, 0.0) / Y0) ** sat; G2 = f * (max(g, 0.0) / Y0) ** sat; B2 = f * (max(bl, 0.0) / Y0) ** sat
            else:
                R2 = f; G2 = f; B2 = f
            if knie:
                m = max(R2, G2, B2)
                if m > knie_k:
                    s_ = knie_kurve(m, knie_k, knie_w) / m
                    R2 *= s_; G2 *= s_; B2 *= s_
            if lf is not None:
                yy = y - ly0; xx = x - lx0
                if 0 <= yy < lf.shape[0] and 0 <= xx < lf.shape[1] and lf[yy, xx] != 0:
                    e = math.exp(lf[yy, xx])
                    R2 *= e; G2 *= e; B2 *= e
                    m = max(R2, G2, B2)
                    if m > 1.0:
                        R2 /= m; G2 /= m; B2 /= m
            dx = x - cx
            if black and abs(dx) < R + 3 + feather and abs(dy) < R + 3 + feather:
                m = sstep(m0, m1, moon_dist(x, y, cx, cy, cphi, sphi, iq))
                R2 *= m; G2 *= m; B2 *= m
            out16[y, x, 0] = int(min(max(R2, 0.0), 1.0) * 65535 + 0.5)
            out16[y, x, 1] = int(min(max(G2, 0.0), 1.0) * 65535 + 0.5)
            out16[y, x, 2] = int(min(max(B2, 0.0), 1.0) * 65535 + 0.5)


# ---------------------------------------------------------------- Farbquerfehler / Dispersion
@njit(inline='always', cache=True)
def _cr_sample(img, c, x, y, H, W):
    """Catmull-Rom an (x, y) in Kanal c, begrenzt auf die 4 Nachbarn (kein Überschwingen); Rand: nächster Pixel."""
    if x < 0.0:
        x = 0.0
    if y < 0.0:
        y = 0.0
    if x > W - 1.0:
        x = W - 1.0
    if y > H - 1.0:
        y = H - 1.0
    x0 = int(math.floor(x)); y0 = int(math.floor(y))
    if x0 > W - 2:
        x0 = W - 2
    if y0 > H - 2:
        y0 = H - 2
    fx = x - x0; fy = y - y0
    a = img[y0, x0, c]; b = img[y0, x0 + 1, c]; d = img[y0 + 1, x0, c]; e = img[y0 + 1, x0 + 1, c]
    if x0 >= 1 and y0 >= 1 and x0 < W - 2 and y0 < H - 2:
        wx = crw(fx); wy = crw(fy)
        v = 0.0
        for j in range(4):
            yy = y0 + j - 1
            v += wy[j] * (wx[0] * img[yy, x0 - 1, c] + wx[1] * img[yy, x0, c] + wx[2] * img[yy, x0 + 1, c] + wx[3] * img[yy, x0 + 2, c])
        lo = min(a, b, d, e); hi = max(a, b, d, e)
        return lo if v < lo else (hi if v > hi else v)
    return (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy


@njit(parallel=True, cache=True)
def chroma_warp(img, Ain, Aout, use_mat, x0, y0, fx, fy, cR, cB, dR, dB):
    """Rot und Blau gegenüber Grün neu abtasten (in place, Kanäle 0–2 von img).

    Optional erst in den Kamera-Rohraum zurück (src = Ain · img), dann zurück (img = Aout · Ergebnis);
    so wirkt die Korrektur auf die Rohkanäle, auch wenn img schon Weißabgleich und Matrix enthält.
    Quelle für Rot an (x, y):  x0 + (x − x0)·sR(r) + dR[0],  y0 + (y − y0)·sR(r) + dR[1]
    mit r² = ((x − x0)/fx)² + ((y − y0)/fy)²,  s(r) = c0 + c1·r + c2·r² + c3·r⁴ + c4·r⁶; Blau ebenso.
    Einheiten: Pixel. Ausgabe G = Eingabe G."""
    H, W, _ = img.shape
    src = np.empty((H, W, 3), np.float32)
    for y in prange(H):
        for x in range(W):
            R = img[y, x, 0]; G = img[y, x, 1]; B = img[y, x, 2]
            if use_mat:
                src[y, x, 0] = Ain[0, 0] * R + Ain[0, 1] * G + Ain[0, 2] * B
                src[y, x, 1] = Ain[1, 0] * R + Ain[1, 1] * G + Ain[1, 2] * B
                src[y, x, 2] = Ain[2, 0] * R + Ain[2, 1] * G + Ain[2, 2] * B
            else:
                src[y, x, 0] = R; src[y, x, 1] = G; src[y, x, 2] = B
    for y in prange(H):
        v = (y - y0) / fy
        for x in range(W):
            u = (x - x0) / fx
            r2 = u * u + v * v
            r = math.sqrt(r2)
            sR = cR[0] + cR[1] * r + cR[2] * r2 + cR[3] * r2 * r2 + cR[4] * r2 * r2 * r2
            sB = cB[0] + cB[1] * r + cB[2] * r2 + cB[3] * r2 * r2 + cB[4] * r2 * r2 * r2
            R = _cr_sample(src, 0, x0 + (x - x0) * sR + dR[0], y0 + (y - y0) * sR + dR[1], H, W)
            G = src[y, x, 1]
            B = _cr_sample(src, 2, x0 + (x - x0) * sB + dB[0], y0 + (y - y0) * sB + dB[1], H, W)
            if use_mat:
                img[y, x, 0] = Aout[0, 0] * R + Aout[0, 1] * G + Aout[0, 2] * B
                img[y, x, 1] = Aout[1, 0] * R + Aout[1, 1] * G + Aout[1, 2] * B
                img[y, x, 2] = Aout[2, 0] * R + Aout[2, 1] * G + Aout[2, 2] * B
            else:
                img[y, x, 0] = R; img[y, x, 1] = G; img[y, x, 2] = B


@njit(parallel=True, cache=True)
def cfa_plane_warp(raw, oy, ox, half, x0, y0, fx, fy, cs, dx, dy, white):
    """Eine Bayer-Teilebene (Photosites an (2b+ox, 2a+oy) in Sensor-Pixeln) vor dem Demosaicing neu abtasten.

    Ziel je Photosite: T = eigene Lage (voll) bzw. Mitte des 2×2-Blocks (2b+0,5, 2a+0,5) bei half (LibRaw
    half_size legt den Wert dorthin). Gelesen wird an  S = x0 + (T − x0)·s(r) + (dx, dy)  (Farbquerfehler
    des Objektivs, s wie in chroma_warp, und konstanter Versatz, z. B. atmosphärische Dispersion), in der
    Teilebene bikubisch (Catmull-Rom, begrenzt auf die 4 Nachbarn). raw: uint16 (H, W), in place."""
    H, W = raw.shape
    h = (H - oy + 1) // 2
    w = (W - ox + 1) // 2
    pl = np.empty((h, w, 1), np.float32)
    for a in prange(h):
        for b in range(w):
            pl[a, b, 0] = raw[2 * a + oy, 2 * b + ox]
    for a in prange(h):
        for b in range(w):
            if half:
                tx = 2.0 * b + 0.5; ty = 2.0 * a + 0.5
            else:
                tx = 2.0 * b + ox; ty = 2.0 * a + oy
            u = (tx - x0) / fx; v = (ty - y0) / fy
            r2 = u * u + v * v
            r = math.sqrt(r2)
            s = cs[0] + cs[1] * r + cs[2] * r2 + cs[3] * r2 * r2 + cs[4] * r2 * r2 * r2
            sx = x0 + (tx - x0) * s + dx
            sy = y0 + (ty - y0) * s + dy
            val = _cr_sample(pl, 0, (sx - ox) / 2.0, (sy - oy) / 2.0, h, w)
            if val < 0.0:
                val = 0.0
            if val > white:
                val = white
            raw[2 * a + oy, 2 * b + ox] = np.uint16(val + 0.5)
