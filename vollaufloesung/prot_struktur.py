"""Protuberanzen-Struktur (Skript 1.13 / Tool 2.28, gleiche Rechnung wie strukturKarte in tool/src/app.js).

Setzt das Lichter-Knie voraus (Skript 1.11): Das Knie legt die Protuberanz als glatte, farbtonrichtige Basis knapp unter
Weiß. Ihre Innenstruktur (in den Rohdaten ≈ 3 EV Umfang) bringt diese Ebene zurück, und zwar nur als Helligkeit:

    S       = ln m_lin − G_σ(ln m_lin)        m_lin = hellster Kanal der linearen Daten nach dem Himmel, vor der
                                              Verstärkung (dieselben Daten, die die Tonkurve bekommt), Boden 1e-9
    P       = G_rg(R)/G_rg(G) > 3,25          ungefiltertes Bild, Tageslicht-WB (≙ smoothstep(2,5; 4) > 0,5, wie
              ∧ R < Mondabstand < 1,5 R       der Protuberanzen-Schutz); Korona ≈ 1,7, Protuberanzen 13–27
    P'      = Erosion(P, e)                   Rand e weggeschnitten: Kreuz-Erosion, e Schritte (Rautenradius e)
    m       = clip(G_f(P'), 0, 1) · [P' ∨ G_e(P') > 0,01] · [Mondabstand > R]
    Faktor  = exp(m · (a · S − h))            gleicher Faktor für R, G, B → Farbton bleibt; danach, wenn max > 1,
                                              alle Kanäle durch max (farbtonerhaltend statt Kanal-Clip)

Warum so (Labor 13.12., Christians Vollexport): Lokale Verfahren auf Y (K6) zeigten die Struktur, erzeugten aber einen
dunklen Umriss; der Rand der Rotmaske trägt diesen Umriss, darum wird er weggeschnitten (e) und weich ausgeblendet (f).
„Luft“ h dunkelt den Kern leicht ab; ohne h liegt die Basis am Weiß und die Struktur könnte nur abdunkeln.

Längen in Mondradien R (QA: auflösungsfest, ungerundet): σ = 3 px, e = f = 6 px, G_rg = 2 px bei R = 431,9 px
(volle Auflösung der 90D mit 300 mm). In 1400 px Arbeitsauflösung ist σ ≈ 0,6 px: die Struktur ist dort kaum messbar
(Tool zeigt einen Hinweis), aussagekräftig erst ab RAW halbe Größe.

Gerechnet wird nur im Kasten Mondmitte ± 1,6 R (Maske endet bei 1,5 R, Feder und Gauß reichen < 0,05 R weit):
in voller Auflösung ≈ 2 Mpx statt 32 Mpx.
"""
import math

import numpy as np

from korona_filter import gauss

SIGMA_R = 3 / 431.9      # σ der Strukturebene  (0,006946 R)
RG_R = 2 / 431.9         # Glättung für R/G     (0,004631 R)
RAND_R = 6 / 431.9       # Rand e               (0,013893 R)
FEDER_R = 6 / 431.9      # Feder f              (0,013893 R)
RG_SCHWELLE = 3.25       # smoothstep(2,5; 4; R/G) > 0,5
RMAX = 1.5               # Maske nur bis 1,5 R
KASTEN = 1.6             # Rechenkasten ± 1,6 R
BODEN = 1e-9             # Boden für ln (Mondscheibe, Werte ≤ Himmel)
A_MAX = 2.0              # QA: a beim Laden ≤ 2
LUFT_MAX = 1.2           # h 0 … 1,2 (Tool ab v2.33; bis v2.32: 0,6)


def struktur_parameter(p, log=print):
    """Schalter „struktur“, Stärke „strukturA“, Luft „strukturLuft“ aus dem Tool-JSON. JSON ohne „struktur“ = aus
    (ältere Exporte rechnen wie bisher). a auf 0 … 2 und h auf 0 … 1,2 begrenzt, mit Meldung."""
    an = bool(p.get('struktur', False))
    a = float(p.get('strukturA', 1.0)); h = float(p.get('strukturLuft', 0.4))
    a2 = min(max(a, 0.0), A_MAX); h2 = min(max(h, 0.0), LUFT_MAX)
    if an and (a2 != a or h2 != h):
        log(f'  Protuberanzen-Struktur: Werte begrenzt (Stärke {a:g} → {a2:g}, Luft {h:g} → {h2:g}).')
    return an, a2, h2


def _erode(p, n):
    """n Schritte Kreuz-Erosion (4 Nachbarn), außerhalb 0 – wie scipy.ndimage.binary_erosion(iterations=n)."""
    if n <= 0:
        return p
    from scipy.ndimage import binary_erosion
    return binary_erosion(p, iterations=n, border_value=0)


def struktur_karte(dev, lin, sky, cx, cy, R, c, s, iq):
    """Karte m und S im Kasten um den Mond. dev = Daten der Tonkurve (gefiltert), sky = dort abgezogener Himmel je
    Kanal, lin = ungefilterte Fusion (für die Farbe). Gibt (x0, y0, m, S) zurück, m und S float32 (h, w)."""
    H, W = dev.shape[:2]
    x0 = max(0, int(math.floor(cx - KASTEN * R))); x1 = min(W, int(math.ceil(cx + KASTEN * R)) + 1)
    y0 = max(0, int(math.floor(cy - KASTEN * R))); y1 = min(H, int(math.ceil(cy + KASTEN * R)) + 1)
    d = dev[y0:y1, x0:x1].astype(np.float32)
    mlin = np.max(d - np.asarray(sky, np.float32), axis=-1)
    lm = np.log(np.maximum(mlin, BODEN)).astype(np.float32)
    S = (lm - gauss(lm, SIGMA_R * R)).astype(np.float32)
    lc = lin[y0:y1, x0:x1]
    rg = gauss(lc[..., 0].astype(np.float32), RG_R * R) / np.maximum(gauss(lc[..., 1].astype(np.float32), RG_R * R), BODEN)
    ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float64)
    dx = xs - cx; dy = ys - cy
    md = np.sqrt((dx * c + dy * s) ** 2 + ((-dx * s + dy * c) * iq) ** 2)
    P = (rg > RG_SCHWELLE) & (md > R) & (md < RMAX * R)
    Pe = _erode(P, int(round(RAND_R * R))).astype(np.float32)
    m = np.clip(gauss(Pe, FEDER_R * R), 0, 1) * ((Pe > 0) | (gauss(Pe, RAND_R * R) > 0.01)) * (md > R)
    return x0, y0, m.astype(np.float32), S


def log_faktor(m, S, a, h):
    """ln des Faktors: m · (a·S − h), außerhalb der Maske exakt 0."""
    return np.where(m > 0, m * (a * S - h), 0).astype(np.float32)
