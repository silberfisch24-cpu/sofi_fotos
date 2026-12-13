"""Korona-Filter auf der linearen HDR-Fusion (vor der Entwicklung), gleiche Mathematik wie im Tool (koronaFilter in app.js).

Alle Filter arbeiten auf der Log-Helligkeit L = ln(Y), Y = 0,2126 R + 0,7152 G + 0,0722 B, und ändern die Farbe nicht:
RGB' = RGB · exp(L' − L). Längen sind in Einheiten des Mondradius R angegeben, damit Tool (Arbeitsauflösung) und
Skript (volle Auflösung) dasselbe rechnen. Die Mondscheibe bleibt unverändert (sie wird in der Entwicklung
schwarz maskiert). Der Filter blendet schon zwischen 0,98 R und R ein (Ellipsen-Metrik wie die Mondsuche): Blendete er erst
außerhalb von R ein, bliebe der hellste Ring direkt am Rand ungefiltert und stünde als heller Saum vor der abgedunkelten
Korona (bis v2.15 / Skript 1.5). Die Statistik der Ringe nutzt weiterhin nur Pixel ab 1,01 R.

Protuberanzen-Schutz (Schalter, Standard an): Protuberanzen leuchten in H-alpha und H-beta (magenta), die Korona ist
weiß-gelb. Gemessen an 9380–9386 (linear, 1,01–1,12 R): Korona R/G ≈ 1,6, Protuberanz R/G 13–27. Gewicht
p = smoothstep((R/G − 3)/3), ohne Aufweitung (aufgeweitet blieb ungefilterte Korona als heller Rand um die
Protuberanz stehen), nur bis 1,3 R (weich ab 1,25 R),
nur wo G > 0. Die Filterwirkung wird dort mit (1 − p) multipliziert, die Protuberanzen bleiben wie in der Fusion. Mittelpunkt der Ringe ist die Sonnenmitte (Mond + Sonnenversatz).

NRGF (Morgan, Habbal & Woo 2006, Solar Phys. 236, 263): je Ring (Breite R/100) Mittelwert m(r) und
Standardabweichung s(r) von L; z = (L − m)/s; Ergebnis L_f = m̄ + s̄·z mit m̄ = m(1,25 R) (Helligkeit der inneren
Korona bleibt) und s̄ = Median von s(r). L' = L + Stärke·(L_f − L).

FNRGF (Druckmüllerová, Morgan & Habbal 2011, Solar Phys. 270, 525): wie NRGF, aber m und s hängen auch vom
Positionswinkel ab: je Ring 64 Sektoren, Sektor-Mittel und -Streuung, darauf eine Fourier-Reihe bis zur Ordnung K
(gewichtete kleinste Quadrate, Gewicht = Pixelzahl, Strafterm 10⁻³·k²·Σw je Ordnung k), Koeffizienten der
Ordnung k anschließend gedämpft (k ≤ K/2 voll, darüber Kosinus-Abfall 0,5·(1 + cos(π(k − K/2)/(K/2 + 1)))). In Ringen, die das Bild nur teilweise abdeckt (Bildecken), wird
die Winkelabhängigkeit ausgeblendet: unter 60 % gültiger Sektoren nur der Mittelwert (Ordnung 0), zwischen 60 und
90 % werden die Ordnungen ≥ 1 linear eingeblendet. Eine Fourier-Reihe auf einem Teilbogen schwingt sonst außerhalb
der Daten auf, und ein harter Wechsel der Ordnung wäre als Kreisbogen im Bild zu sehen. Ringe unter 60 % außerhalb des
letzten Rings mit Fit (rechter Bildrand ab ≈ 6,5 R) übernehmen dessen Form, nur die Ordnung 0 wird an die vorhandenen
Sektoren angepasst (siehe _aussen, ab Skript 1.17 / Tool v2.39), damit m dort stetig weiterläuft.
Das gilt nur für Ringe außerhalb des ersten voll abgedeckten Rings. Ringe innerhalb davon (vom Mond angeschnitten) bekommen
keine eigenen Werte, m und s werden vom ersten vollen Ring nach innen fortgesetzt (siehe _innen, ab Skript 1.7 / Tool v2.20).

Hochpass nach Druckmüller (vereinfacht, adaptive Mehrskalen-Normierung im Sinne von Druckmüller 2009, ApJ 706, 1605):
L wird in Bänder zerlegt, B_0 = L, B_k = Gauß_σk(L) (normierte Faltung, Mond ausgeblendet), σ = R·(0,015; 0,04;
0,1; 0,25), D_k = B_(k−1) − B_k. Jedes Band wird durch seinen lokalen Effektivwert N_k (Gauß über 2 σ_k) geteilt
und mit dem typischen Wert N̄_k (Median zwischen 1,1 R und 3 R) wieder skaliert, nach unten begrenzt auf 0,5 N̄_k
(gegen Rauschverstärkung): D'_k = D_k · N̄_k / max(N_k, 0,5 N̄_k). L' = L + Stärke·Σ (Detail·D'_k − D_k).
Der großräumige Rest bleibt; den radialen Abfall gleicht wie bisher die radiale Angleichung der Entwicklung aus.

Gauß wird in Tool und Skript gleich durch drei Boxfilter angenähert (Kovesi 2010), mit Null-Rand und normierter
Faltung. Die Änderung je Pixel ist auf ±ln(10⁴) begrenzt.
"""
import math

import numpy as np

SEKTOREN = 64
ABDECKUNG = (0.6, 0.9)   # FNRGF: Anteil gültiger Sektoren; darunter nur Ordnung 0, dazwischen Ordnungen ≥ 1 linear eingeblendet
RIDGE = 1e-3         # FNRGF: Strafterm RIDGE·k²·Σw auf Ordnung k (stabilisiert Ringe mit Lücken)
BAND_SIGMA = (0.015, 0.04, 0.1, 0.25)
LMAX = math.log(1e4)
STANDARD = {'art': 'aus', 'staerke': 1.0, 'ordnung': 8, 'detail': 2.0, 'protSchutz': True}
PROT_RG = (3.0, 6.0)   # R/G: darunter kein Schutz, darüber voller Schutz
PROT_DIL = 0.0         # keine Aufweitung: aufgeweitet blieb ungefilterte Korona als heller Rand um die Protuberanz
PROT_RMAX = (1.25, 1.3)  # Schutz nur innerhalb dieses Abstands (in R), weich ausgeblendet


def _smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def _maxfilter(a, rad):
    """Maximum über ein Quadrat (2 rad + 1)², getrennt in x und y (wie maxSep im Tool)."""
    if rad < 1:
        return a
    out = a
    for ax in (0, 1):
        n = out.shape[ax]
        pad = np.pad(out, [(rad, rad) if i == ax else (0, 0) for i in range(2)], constant_values=0)
        m = out.copy()
        for k in range(2 * rad + 1):
            m = np.maximum(m, np.take(pad, range(k, k + n), axis=ax))
        out = m
    return out


def prot_maske(hdr, md, R):
    """Schutzgewicht 0…1 für Protuberanzen (Farbe R/G), siehe Kopfkommentar."""
    G = hdr[..., 1]
    with np.errstate(invalid='ignore', divide='ignore'):
        q = np.where(G > 0, hdr[..., 0] / np.where(G > 0, G, 1), 0)
    p = _smooth((q - PROT_RG[0]) / (PROT_RG[1] - PROT_RG[0])).astype(np.float32)
    p = _maxfilter(p, int(round(PROT_DIL * R)))
    return (p * (1 - _smooth((md / R - PROT_RMAX[0]) / (PROT_RMAX[1] - PROT_RMAX[0])))).astype(np.float32)


def daempfung(k, K):
    """Dämpfung der Fourier-Ordnung k: untere Hälfte voll, obere Hälfte Kosinus-Abfall (gegen Überschwinger)."""
    h = K / 2
    return 1.0 if k <= h else 0.5 * (1 + math.cos(math.pi * (k - h) / (h + 1)))


def _box_breiten(sigma, n=3):
    """Breiten von n Boxfiltern, deren Hintereinanderausführung einen Gauß mit σ annähert (Kovesi)."""
    if sigma < 0.5:
        return []
    w_ideal = math.sqrt(12 * sigma * sigma / n + 1)
    wl = int(math.floor(w_ideal))
    if wl % 2 == 0:
        wl -= 1
    wu = wl + 2
    m = round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4))
    return [wl if i < m else wu for i in range(n)]


def _box1d(a, r, axis):
    """Mittelwert über 2r+1 Werte entlang axis, außerhalb des Bildes 0 (wie im Tool mit Präfixsummen)."""
    if r <= 0:
        return a
    from scipy.ndimage import uniform_filter1d
    return uniform_filter1d(a, 2 * r + 1, axis=axis, mode='constant', cval=0.0)


def gauss(a, sigma):
    for w in _box_breiten(sigma):
        r = (w - 1) // 2
        a = _box1d(_box1d(a, r, 0), r, 1)
    return a


def _median(a):
    """Oberer Median (Element n//2 der sortierten Werte) wie im Tool; np.median mittelt bei gerader Anzahl."""
    a = np.asarray(a).ravel()
    return float(np.partition(a, len(a) // 2)[len(a) // 2]) if len(a) else float('nan')


def _glaetten(v):
    """NaN linear füllen (Rand: konstant) und über 5 Ringe mitteln (wie compute_profile)."""
    nb = len(v)
    ok = np.nonzero(np.isfinite(v))[0]
    if not len(ok):
        return None
    v = np.interp(np.arange(nb), ok, v[ok])
    return np.convolve(v, np.ones(5), 'same') / np.convolve(np.ones(nb), np.ones(5), 'same')


def _geometrie(H, W, moon, sun):
    """md (Ellipsen-Abstand zum Mond, float64), r und θ um die Sonnenmitte (in float64 gerechnet, als float32
    gespeichert wie im Tool)."""
    ys, xs = np.mgrid[0:H, 0:W].astype(np.float64)
    cx, cy, R = moon['cx'], moon['cy'], moon['r']
    q = moon.get('q') or 1.0
    ph = (moon.get('phi') or 0) * math.pi / 180
    c, s = math.cos(ph), math.sin(ph)
    dx, dy = xs - cx, ys - cy
    md = np.sqrt((dx * c + dy * s) ** 2 + ((-dx * s + dy * c) / q) ** 2)
    r = np.hypot(xs - sun[0], ys - sun[1]).astype(np.float32)
    th = np.arctan2(ys - sun[1], xs - sun[0]).astype(np.float32)
    return md, r, th


def _innen(sn):
    """Index des ersten Rings mit voller Sektor-Abdeckung (≥ ABDECKUNG[1]). Ringe innerhalb davon schneidet der Mond nur
    teilweise an (Abplattung bzw. Versatz Mond/Sonne: Ringe sind Kreise um die Sonnenmitte, die Statistik beginnt bei
    1,01 R in der Ellipsen-Metrik). Sie bekommen keine eigenen Werte (NaN), m und s werden vom ersten vollen Ring nach
    innen konstant fortgesetzt. Bis v2.19 / Skript 1.6 fiel ein solcher Ring unter 60 % Abdeckung auf Ordnung 0 zurück:
    seine Streuung enthielt dann die ganze Winkelabhängigkeit (an 9380–9386 0,60 statt 0,07 je Sektor), die Glättung
    über 5 Ringe trug sie bis ≈ 1,03 R nach außen, und der Filter drückte dort die Feinstruktur auf etwa die Hälfte:
    strukturloses Band am Mondrand mit Kante bei ≈ 1,03–1,04 R."""
    voll = np.nonzero((sn >= 3).mean(axis=1) >= ABDECKUNG[1])[0]
    return int(voll[0]) if len(voll) else 0


def _aussen(c, dmp, Xo, w, y):
    """Koeffizienten eines Rings unter ABDECKUNG[0] außerhalb des letzten Rings mit Fourier-Fit (Bildrand schneidet ab).
    c sind die ungedämpften Koeffizienten jenes Rings, dmp seine Dämpfung. Die Ordnungen ≥ 1 werden unverändert
    fortgesetzt (gedämpft wie dort), die Ordnung 0 wird bei fester Form an die vorhandenen Sektoren angepasst:
    c0 = Σ w (y − Σ_k≥1 c_k X_k) / Σ w. Am letzten Ring mit Fit ist das genau dessen c0 (Normalgleichung der Ordnung 0,
    die keinen Strafterm hat), der Übergang ist also stetig. Bis v2.38 / Skript 1.16 galt hier nur der Mittelwert der
    vorhandenen Sektoren: ihm fehlte die (an 20261213-120832 hellere) abgeschnittene Seite, m sprang um den Anteil der
    Winkelabhängigkeit, der sonst über c0 extrapoliert war, und die Tiefenkurve zeigte einen Kreisbogen bei ≈ 6,75 R."""
    out = c * dmp
    out[0] = float(np.sum(w * (y - Xo[:, 1:] @ c[1:])) / np.sum(w))
    return out


def _nrgf(L, V, r, th, R, art, K):
    """m(r,θ), s(r,θ) als Felder und m̄, s̄ (siehe Modulkopf)."""
    dr = R / 100.0
    nb = int(r.max() / dr) + 2
    b = np.minimum(np.floor(r.astype(np.float64) / dr).astype(np.int64), nb - 1)
    bv, Lv = b[V], L[V].astype(np.float64)
    n = np.bincount(bv, minlength=nb).astype(np.float64)
    s1 = np.bincount(bv, Lv, nb)
    s2 = np.bincount(bv, Lv * Lv, nb)
    A = SEKTOREN
    j = np.minimum(np.floor((th[V].astype(np.float64) + math.pi) / (2 * math.pi) * A).astype(np.int64), A - 1)
    key = bv * A + j
    sn = np.bincount(key, minlength=nb * A).reshape(nb, A)
    innen = _innen(sn)
    with np.errstate(invalid='ignore', divide='ignore'):
        m0 = np.where(n >= 12, s1 / n, np.nan)
        sd0 = np.where(n >= 12, np.sqrt(np.maximum(s2 / n - m0 * m0, 0)), np.nan)
    m0[:innen] = np.nan
    sd0[:innen] = np.nan
    if not (K > 0 and art == 'fnrgf'):
        K = 0
    ncoef = 2 * K + 1
    CM = np.full((nb, ncoef), np.nan)
    CS = np.full((nb, ncoef), np.nan)
    CM[:, 0], CS[:, 0] = m0, sd0
    fort = np.zeros(nb, bool)   # Ringe, deren Koeffizienten _aussen fortsetzt
    if K:
        ss1 = np.bincount(key, Lv, nb * A).reshape(nb, A)
        ss2 = np.bincount(key, Lv * Lv, nb * A).reshape(nb, A)
        thj = -math.pi + (np.arange(A) + 0.5) * 2 * math.pi / A
        X = np.ones((A, ncoef))
        for k in range(1, K + 1):
            X[:, 2 * k - 1] = np.cos(k * thj)
            X[:, 2 * k] = np.sin(k * thj)
        damp = np.ones(ncoef)
        ridge = np.zeros(ncoef)
        for k in range(1, K + 1):
            damp[2 * k - 1:2 * k + 1] = daempfung(k, K)
            ridge[2 * k - 1:2 * k + 1] = RIDGE * k * k
        letzt = None   # (ungedämpfte Koeffizienten m, s; Dämpfung) des letzten Rings mit Fourier-Fit
        for i in range(innen, nb):
            ok = sn[i] >= 3
            cov = ok.sum() / A
            w = sn[i, ok]
            mu = ss1[i, ok] / w
            sg = np.sqrt(np.maximum(ss2[i, ok] / w - mu * mu, 0))
            Xo = X[ok]
            if cov < ABDECKUNG[0]:
                if letzt is not None and len(w):
                    # Außen (Bildrand): Form des letzten Rings mit Fit fortsetzen, nur Ordnung 0 neu (siehe _aussen)
                    CM[i] = _aussen(letzt[0], letzt[2], Xo, w, mu)
                    CS[i] = _aussen(letzt[1], letzt[2], Xo, w, sg)
                    fort[i] = True
                continue
            fac = min(1.0, (cov - ABDECKUNG[0]) / (ABDECKUNG[1] - ABDECKUNG[0]))
            Nm = (Xo * w[:, None]).T @ Xo + np.diag(ridge * w.sum())
            dmp = damp * np.where(np.arange(ncoef) > 0, fac, 1.0)
            cm = np.linalg.solve(Nm, (Xo * w[:, None]).T @ mu)
            cs = np.linalg.solve(Nm, (Xo * w[:, None]).T @ sg)
            CM[i], CS[i] = cm * dmp, cs * dmp
            letzt = (cm, cs, dmp)
        # Ringe ohne Fourier-Fit (unter 60 % ohne Ring mit Fit davor): nur Ordnung 0
        miss = ~np.isfinite(CM[:, 1]) & np.isfinite(m0)
        CM[miss, 1:] = 0
        CS[miss, 1:] = 0
    # s̄ wie bis Skript 1.16 aus der Ganz-Ring-Streuung der fortgesetzten Ringe, damit das Bild innerhalb des Bildrands
    # bitgleich bleibt (s̄ ist ein Median über alle Ringe ab 1,1 R und wirkt auf jedes Pixel)
    cs0 = _glaetten(np.where(fort, sd0, CS[:, 0]))
    for k in range(ncoef):
        cm, cs = _glaetten(CM[:, k]), _glaetten(CS[:, k])
        if cm is None:
            return None
        CM[:, k], CS[:, k] = cm, cs
    # Auswertung in float64 wie im Tool (dort doppelte Genauigkeit je Pixel)
    q = np.clip(r.astype(np.float64) / dr - 0.5, 0, nb - 1)
    i0 = q.astype(np.int64)
    i1 = np.minimum(i0 + 1, nb - 1)
    u = q - i0
    interp = lambda col: col[i0] * (1 - u) + col[i1] * u
    m = interp(CM[:, 0])
    s0 = interp(CS[:, 0])
    s = s0.copy()
    th64 = th.astype(np.float64)
    for k in range(1, K + 1):
        ck, sk = np.cos(k * th64), np.sin(k * th64)
        m += interp(CM[:, 2 * k - 1]) * ck + interp(CM[:, 2 * k]) * sk
        s += interp(CS[:, 2 * k - 1]) * ck + interp(CS[:, 2 * k]) * sk
    s = np.maximum(s, np.maximum(0.25 * s0, 1e-3))
    qa = min(nb - 1.0, max(0.0, 1.25 * R / dr - 0.5))
    a0 = int(qa)
    mbar = CM[a0, 0] * (1 - (qa - a0)) + CM[min(a0 + 1, nb - 1), 0] * (qa - a0)
    have = np.isfinite(sd0) & (np.arange(nb) * dr >= 1.1 * R)
    sbar = _median(cs0[have]) if have.any() else _median(cs0)
    return m, s, float(mbar), sbar


def _hochpass(L, V, r, R, detail):
    Vf = V.astype(np.float32)
    Lv = np.where(V, L, 0).astype(np.float32)
    ring = V & (r >= 1.1 * R) & (r <= 3 * R)
    prev = L
    acc = np.zeros_like(L)
    for sk in BAND_SIGMA:
        sg = sk * R
        den = gauss(Vf, sg)
        with np.errstate(invalid='ignore', divide='ignore'):
            Bk = np.where(den > 1e-3, gauss(Lv, sg) / den, L)
        D = (prev - Bk).astype(np.float32)
        D2 = np.where(V, D * D, 0).astype(np.float32)
        den2 = gauss(Vf, 2 * sg)
        with np.errstate(invalid='ignore', divide='ignore'):
            N = np.sqrt(np.where(den2 > 1e-3, gauss(D2, 2 * sg) / den2, 0)).astype(np.float32)
        Nbar = _median(N[ring]) if ring.any() else _median(N[V])
        Dn = D * (Nbar / np.maximum(N, 0.5 * Nbar + 1e-12))
        acc += detail * Dn - D
        prev = Bk
    return acc


def korona_filter(hdr, moon, sun, f, log=print):
    """Filter f = dict(art='nrgf'|'fnrgf'|'hochpass'|'aus', staerke, ordnung, detail) auf hdr (H, W, 3) anwenden.
    Gibt ein neues Array zurück (hdr bleibt unverändert) oder hdr selbst, wenn nichts zu tun ist."""
    f = {**STANDARD, **(f or {})}
    art = f['art']
    if art not in ('nrgf', 'fnrgf', 'hochpass') or not (f['staerke'] > 0):
        return hdr
    H, W, _ = hdr.shape
    R = float(moon['r'])
    Y = 0.2126 * hdr[..., 0] + 0.7152 * hdr[..., 1] + 0.0722 * hdr[..., 2]
    V0 = np.isfinite(Y) & (Y > 0)
    with np.errstate(invalid='ignore', divide='ignore'):
        L = np.where(V0, np.log(np.where(V0, Y, 1)), 0).astype(np.float32)
    md, r, th = _geometrie(H, W, moon, sun)
    V = V0 & (md >= 1.01 * R)
    # Mit schwarzer Mondscheibe ab 0,98 R einblenden, sonst erst ab R (sichtbarer Mond, kein heller Ring; wie koronaFilter im Tool)
    wm = (_smooth((md - 0.98 * R) / (0.02 * R)) if f.get('mondSchwarz', True) else _smooth((md - R) / (0.01 * R))).astype(np.float32)
    if f.get('protSchutz', True):
        wm *= 1 - prot_maske(hdr, md, R)
    if art in ('nrgf', 'fnrgf'):
        res = _nrgf(L, V, r, th, R, art, int(f['ordnung']))
        if res is None:
            log('Korona-Filter: keine gültigen Ringe, übersprungen.')
            return hdr
        m, s, mbar, sbar = res
        dL = (mbar + sbar * (L - m) / s - L).astype(np.float32)
        m = s = None
    else:
        dL = _hochpass(L, V, r, R, float(f['detail']))
    dL = np.clip(f['staerke'] * wm * dL, -LMAX, LMAX)
    dL[~V0] = 0
    return (hdr * np.exp(dL)[..., None]).astype(np.float32)
