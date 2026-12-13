#!/usr/bin/env python3
"""Finsternis-Fusion in voller Auflösung.

Konventionen (wie im Tool, damit die JSON-Werte direkt passen):
- Pixelkoordinaten: Mitte des Pixels (x, y) liegt auf ganzen Zahlen, x nach rechts, y nach unten.
- Umrechnung Arbeitspixel (Tool) → Ausgabepixel: X = (x + 0,5)·F − 0,5, Längen und Versätze ×F.
  F = faktorZuQuelle aus dem JSON, ×2, wenn das Tool aus „RAW halbe Größe“ rechnete und hier voll gerechnet wird.
- Verschiebung d eines Bilds: ausgerichtet(x) = Bild(x + d); d ist relativ zum Referenzbild.
- Helligkeiten sind linear, normiert auf den Weißpunkt (0…1 je Rohkanal). Das fusionierte HDR ist in
  „Wert bei der längsten Belichtung der Serie“ angegeben: Bild_i · e_max / e_i.
- Belichtung e_i = t · (ISO/100) / Blende² (oder aus den Bilddaten gemessen), × 2^EV-Korrektur.

Wendet die im Browser-Tool (Finsternis-Fusion v2.6) exportierten Parameter auf die
Original-RAWs an: gleiche Verfahren wie im Tool, aber in voller Sensorauflösung.
Ausrichtung, Belichtungsmessung, Mondrand und Serien-Registrierung werden in voller
Auflösung nachgemessen (die Werte aus dem JSON dienen als Startwerte); Fusion,
Serien-Mittelung und Entwicklung übernehmen die Regler aus dem JSON.

Aufruf (Beispiel):
    python finsternis_voll.py finsternis-fusion-parameter.json --ordner "Y:\\Fotos\\2026\\08\\12" --ausgabe ergebnis
"""
import argparse
import json
import math
import os
import re
import struct
import sys
import time
import zlib
from concurrent.futures import ThreadPoolExecutor

import numpy as np

VERSION = '1.17'
CLIP = 0.985
RAWX = re.compile(r'\.(cr3|cr2|crw|dng|arw|nef|nrw|orf|raf|rw2|pef|srw|3fr|iiq)$', re.I)
TIFX = re.compile(r'\.tiff?$', re.I)
DEG = math.pi / 180

T0 = time.time()


def log(msg):
    print(f'[{time.time() - T0:7.1f} s] {msg}', flush=True)


# Leistungsmessung (--leistung, ab 1.10): reine Messung, ohne Schalter kein Import und kein Thread
LM = None


def marke(name, **extra):
    """Beginnt eine Messphase (nur mit --leistung). extra: z. B. mpx = verarbeitete Megapixel für den Durchsatz."""
    if LM is not None:
        LM.marke(name, extra or None)


def marke_extra(**extra):
    """Ergänzt die laufende Messphase (z. B. Megapixel, die erst nach dem Lesen bekannt sind)."""
    if LM is not None and LM.phasen:
        LM.phasen[-1]['extra'] = {**(LM.phasen[-1]['extra'] or {}), **extra}


# ====================================================================== Parameter lesen
def read_params(path):
    """JSON direkt oder aus TIFF-ImageDescription / PNG-tEXt „Description“ (Export des Tools)."""
    low = path.lower()
    if low.endswith('.json'):
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    if TIFX.search(low):
        import tifffile
        with tifffile.TiffFile(path) as t:
            return json.loads(t.pages[0].description)
    if low.endswith('.png'):
        data = open(path, 'rb').read()
        pos = 8
        while pos < len(data):
            n, typ = struct.unpack('>I4s', data[pos:pos + 8])
            body = data[pos + 8:pos + 8 + n]
            if typ == b'tEXt':
                k, _, v = body.partition(b'\0')
                if k == b'Description':
                    return json.loads(v.decode('latin-1'))
            pos += 12 + n
    raise SystemExit(f'Keine Parameter in {path} gefunden.')


def find_files(root, names):
    want = {n.lower(): n for n in names}
    found = {}
    for dp, _, fs in os.walk(root):
        for f in fs:
            k = f.lower()
            if k in want and want[k] not in found:
                found[want[k]] = os.path.join(dp, f)
    miss = [n for n in names if n not in found]
    if miss:
        raise SystemExit(f'Nicht gefunden unter {root}: {", ".join(miss)}')
    return [found[n] for n in names]


def t_from_name(n):
    m = re.search(r'(?:^|[_\s-])1[_/-](\d{1,5})(?=[_\s.\-s]|$)', n, re.I)
    if m:
        return 1 / float(m.group(1))
    m = re.search(r'(\d+(?:[.,]\d+)?)\s*s(?:ec)?(?=[_\s.\-]|$)', n, re.I)
    if m:
        return float(m.group(1).replace(',', '.'))
    return float('nan')


# ====================================================================== Dekodieren
def decode(path, half, demosaic, flat=None, korr=None, disp=None):
    """Liest eine RAW (oder lineares TIFF) linear, ohne Weißabgleich und ohne Farbmatrix (wie das Tool).

    Rückgabe: cam (H, W, 3) float32 in 0…1 (Rohkanäle nach Demosaicing, Weißpunkt = 1),
    mx = größter Rohkanal je Pixel (für die Sättigungsgewichte), clip = 255 wo mx ≥ CLIP.
    Clipping wird VOR Flat-Division, Weißabgleich und Matrix bestimmt (Rohsättigung), bei RAW zusätzlich
    aus den Photosites selbst (raw_clip_mask), damit interpolierte Nachbarn nicht als ungesättigt gelten.
    flat: optional (H, W, 3), auf 1 normiert; cam wird dadurch geteilt (Vignettierung).
    korr: optional ObjektivKorrektur. Vor dem Demosaicing werden die Rot- und Blau-Photosites neu abgetastet
    (Farbquerfehler aus dem Objektivprofil, Farbversatz disp, bei half zusätzlich Lage auf die Blockmitte),
    danach wird die Vignettierung aus dem Profil herausgerechnet (cam / V, nur ohne Flat).
    disp: dict(R=(dx, dy), B=(dx, dy)) in Ausgabepixeln voller Auflösung (gemessen mit probe_dispersion)."""
    name = os.path.basename(path)
    if RAWX.search(name):
        import rawpy
        with rawpy.imread(path) as r:
            sat = raw_saturated(r)  # vor postprocess lesen: half_size verkleinert die Rohdaten im Objekt
            hot_pixels(r)
            cfa_ok = korr is not None and korr.cfa(r, half, disp)
            img = r.postprocess(half_size=half, output_bps=16, gamma=(1, 1), no_auto_bright=True,
                                use_camera_wb=False, use_auto_wb=False, user_wb=[1, 1, 1, 1],
                                output_color=rawpy.ColorSpace.raw, highlight_mode=rawpy.HighlightMode.Clip,
                                adjust_maximum_thr=0.0,  # fester Weißpunkt (wie Tool v2.7), nicht pro Bild
                                demosaic_algorithm=getattr(rawpy.DemosaicAlgorithm, demosaic))
            flip = r.sizes.flip
            rawclip = raw_clip_mask(sat, flip, img.shape[:2], half, cfa_ok)
            cm = np.array(r.color_matrix, dtype=np.float64)[:3, :3]
            def norm(a):
                a = list(a)
                return [a[0] / a[1], 1.0, a[2] / a[1]] if len(a) >= 3 and a[1] > 0 and a[0] > 0 and a[2] > 0 else None
            color = {'cam': norm(r.camera_whitebalance), 'pre': norm(r.daylight_whitebalance),
                     'M': cm if np.isfinite(cm).all() and np.abs(cm).max() > 1e-6 else None}
            o = r.other if hasattr(r, 'other') else None
            ts = getattr(o, 'timestamp', 0) or 0
            meta = {'t': float(getattr(o, 'shutter_speed', 0) or getattr(o, 'shutter', 0) or 0), 'iso': float(getattr(o, 'iso_speed', 0) or 0),
                    'ap': float(getattr(o, 'aperture', 0) or 0), 'ts': ts.timestamp() if hasattr(ts, 'timestamp') else float(ts)}
        cam = img.astype(np.float32)
        cam *= 1 / 65535
        del img
    elif TIFX.search(name):
        import tifffile
        d = tifffile.imread(path)
        if d.ndim != 3 or d.shape[2] < 3:
            raise SystemExit(f'{name}: nur RGB-TIFF wird unterstützt.')
        d = d[:, :, :3]
        if d.dtype == np.uint16:
            cam = d.astype(np.float32) / 65535
        elif d.dtype == np.uint8:
            x = d.astype(np.float32) / 255
            cam = np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4).astype(np.float32)
        else:
            cam = np.maximum(d.astype(np.float32), 0)
        color = None
        rawclip = None
        meta = {'t': t_from_name(name), 'iso': 0.0, 'ap': 0.0, 'ts': 0.0}
    else:
        raise SystemExit(f'{name}: Format nicht unterstützt (RAW oder TIFF).')
    mx = cam.max(axis=2)
    if rawclip is not None:
        # Nachbarn gesättigter Photosites gelten auch als gesättigt (mx = 1 → hi-Rampe gibt Gewicht 0)
        np.maximum(mx, rawclip.astype(np.float32), out=mx)
    clip = np.where(mx >= CLIP, 255, 0).astype(np.uint8)
    if flat is not None:
        if flat.shape != cam.shape:
            raise SystemExit(f'{name}: Flat hat eine andere Größe ({flat.shape[1]}×{flat.shape[0]}) als das Bild.')
        cam /= flat
    if korr is not None and RAWX.search(name):
        korr.vignettierung(cam, flat is not None, flip)
    return {'name': name, 'cam': cam, 'mx': mx, 'clip': clip, 'color': color, 'meta': meta}


HOT_K, HOT_KO, HOT_ABS = 2.0, 1.5, 0.002


def hot_pixels(r):
    """Hot-Pixel vor dem Mitteln, gleiches Kriterium wie hotPixels im Tool, hier direkt auf den vier Bayer-Ebenen
    (in-place in r.raw_image_visible, also vor Farbquerfehler-Korrektur und Demosaicing): Eine Photosite ist defekt,
    wenn sie > 2 × Maximum ihrer 8 gleichfarbigen Nachbarn + 0,2 % des Weißpunkts liegt und keine der drei anderen
    Photosites ihres 2×2-Blocks herausgehoben ist (> 1,5 × Median ihrer 8 Nachbarn + 0,2 %). Ein Stern (Airy-Scheibe
    bei f/8 ≈ 3,4 Photosites) hebt alle Farben an und bleibt. Median statt Maximum (seit 1.5, QA PR 8): Bei einem
    scharfen Stern (σ ≤ 1,2 Photosites) sind die Nachbarn auf der anderen Seite des Sterns so hell wie die
    Block-Photosite selbst, gegen das Maximum wäre sie nicht herausgehoben und die Sternspitze würde ersetzt. Ersatz: Median der 8 Nachbarn. Rückgabe: Anzahl.
    Unterschied zum Tool: Dort ist G der Mittelwert beider G-Photosites, hier wird jede G-Ebene einzeln geprüft."""
    a = r.raw_image_visible
    H, W = a.shape[0] & ~1, a.shape[1] & ~1
    blk = np.array(r.black_level_per_channel, np.float64)
    cols = r.raw_colors_visible[:2, :2]
    white = float(r.white_level)
    planes, nmax, nbs = [], [], []
    for (i, j) in ((0, 0), (0, 1), (1, 0), (1, 1)):
        pl = np.maximum(a[i:H:2, j:W:2].astype(np.float32) - blk[cols[i, j]], 0)
        pd = np.pad(pl, 1, mode='edge')
        h, w = pl.shape
        nb = np.stack([pd[1 + dy:1 + dy + h, 1 + dx:1 + dx + w] for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx])
        planes.append(pl); nmax.append(nb.max(0)); nbs.append(pd)
    ab = HOT_ABS * (white - blk.mean())
    n = 0
    for k in range(4):
        hot = (planes[k] > HOT_K * nmax[k] + ab)
        hot[0, :] = hot[-1, :] = False; hot[:, 0] = hot[:, -1] = False  # Rand wie im Tool nicht prüfen
        ys, xs = np.nonzero(hot)
        if not len(ys):
            continue
        keep = np.ones(len(ys), bool)  # nur die (seltenen) Kandidaten gegen den Nachbar-Median der anderen Farben prüfen
        for k2 in range(4):
            if k2 != k:
                pd = nbs[k2]
                med = np.median(np.stack([pd[1 + ys + dy, 1 + xs + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx]), 0)
                keep &= ~(planes[k2][ys, xs] > HOT_KO * med + ab)
        ys, xs = ys[keep], xs[keep]
        if not len(ys):
            continue
        pl = planes[k]
        nbv = np.stack([pl[ys + dy, xs + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx])
        i, j = ((0, 0), (0, 1), (1, 0), (1, 1))[k]
        a[i + 2 * ys, j + 2 * xs] = np.round(np.median(nbv, 0) + blk[cols[i, j]]).astype(a.dtype)
        n += len(ys)
    return n


def raw_saturated(r):
    """Gesättigte Photosites: (roh − Schwarz) ≥ CLIP·(Weiß − Schwarz), gleiches Kriterium wie mx ≥ CLIP."""
    v = r.raw_image_visible
    bl = np.asarray(r.black_level_per_channel, dtype=np.float32)
    if np.all(bl == bl[0]):
        black = bl[0]
    else:  # Bayer-Muster kacheln (raw_colors_visible liefert bei CR3 teils Indizes > 3)
        pat = np.asarray(r.raw_pattern)
        black = bl[np.clip(np.tile(pat, (v.shape[0] // pat.shape[0] + 1, v.shape[1] // pat.shape[1] + 1))[:v.shape[0], :v.shape[1]], 0, 3)]
    return (v.astype(np.float32) - black) >= CLIP * (float(r.white_level) - black)


def raw_clip_mask(sat, flip, shape, half, cfa_neu=False):
    """Sättigungsmaske direkt aus den Rohdaten (QA-Hinweis zu PR 3).

    Beim Demosaicing (AHD) werden Nachbarn gesättigter Photosites aus geclippten Werten interpoliert:
    Sie liegen dann zu niedrig, aber unter CLIP, und würden nicht als gesättigt erkannt. Deshalb Maske aus raw_saturated:
    Volle Auflösung: Maske um 2 px dilatiert (Stützweite des Demosaicings). Halbe Größe: LibRaw fasst
    jeden 2×2-Block ohne Interpolation zusammen, die Maske ist dann das Maximum des Blocks (cfa_neu: Rot/Blau
    wurden vorher neu abgetastet, dann zusätzlich um 1 Block dilatiert).
    Rückgabe: bool-Array in Ausgabegröße oder None, wenn die Geometrie nicht passt (dann gilt nur mx)."""
    from scipy import ndimage
    if half:
        h2, w2 = sat.shape[0] // 2, sat.shape[1] // 2
        sat = sat[:h2 * 2, :w2 * 2].reshape(h2, 2, w2, 2).any(axis=(1, 3))
        if cfa_neu:  # Rot/Blau vor half_size neu abgetastet: Nachbarblöcke können geclippte Werte enthalten
            sat = ndimage.binary_dilation(sat, structure=np.ones((3, 3), bool))
    else:
        sat = ndimage.binary_dilation(sat, structure=np.ones((5, 5), bool))
    if flip == 3:
        sat = sat[::-1, ::-1]
    elif flip == 5:
        sat = np.rot90(sat, 1)
    elif flip == 6:
        sat = np.rot90(sat, -1)
    if sat.shape != tuple(shape):
        log(f'Rohdaten-Sättigungsmaske passt nicht ({sat.shape} statt {tuple(shape)}), nur mx-Kriterium.')
        return None
    return np.ascontiguousarray(sat)


class ObjektivKorrektur:
    """Objektivprofil (objektiv.py) und Farbkorrektur vor dem Demosaicing für alle Bilder.

    Geometrie des Profils je Bildgröße einmal berechnet: für die Bayer-Ebenen in Sensorpixeln (voll),
    für die Vignettierungskarte in Ausgabepixeln (voll oder halb)."""

    def __init__(self, exif, half, quelle, lcp, lensfun, profil_an=True):
        import threading
        self.exif, self.half, self.quelle, self.lcp, self.lensfun = exif, half, quelle, lcp, lensfun
        self.profil_an = profil_an
        self.cache = {}
        self.lock = threading.Lock()
        self.info = None

    def modell(self, W, H, half, flip=0):
        """flip: LibRaw-Drehung des Bildes W×H (0 für Sensorkoordinaten der Bayer-Ebenen)."""
        import objektiv as O
        with self.lock:
            key = (W, H, half, flip)
            if key not in self.cache:
                pr = O.profil(self.exif, W, H, half, self.lcp, self.lensfun, self.quelle, flip) if self.profil_an else None
                vm = O.vign_map(pr['vign'], W, H) if pr and pr['vign'] else None
                self.cache[key] = (pr, vm)
                if self.info is None and self.profil_an:
                    self.info = pr or {}
                    if pr:
                        txt = []
                        if pr['vign']:
                            txt.append(f'Vignettierung (Ecke ×{1 / float(vm[0, 0]):.3f})')
                        if pr['tca']:
                            t = pr['tca']
                            rr = math.hypot(W - 1 - t['x0'], H - 1 - t['y0'])
                            u = rr / t['fx']
                            txt.append(f'Farbquerfehler (Ecke R {rr * (O.tca_scale(t["rot"], u) - 1):+.2f} px, '
                                       f'B {rr * (O.tca_scale(t["blau"], u) - 1):+.2f} px)')
                        log(f'Objektivprofil {pr["quelle"]} für {pr["objektiv"]}, {pr["brennweite"]:g} mm, f/{pr["blende"]:g}: '
                            + ', '.join(txt) + ''.join('; ' + h for h in pr['hinweis']))
                    else:
                        log(f'Kein Objektivprofil für {self.exif.get("objektiv")} gefunden: keine Vignettierungs-/Farbquerfehler-Korrektur.')
            return self.cache[key]

    def cfa(self, r, half, disp):
        """Rot- und Blau-Photosites in r.raw_image_visible neu abtasten (vor postprocess). True, wenn geändert."""
        import kerne as K
        pat = np.asarray(r.raw_pattern)
        if pat.shape != (2, 2) or sorted(pat.ravel().tolist()) != [0, 1, 2, 3]:
            return False          # kein klassisches Bayer-Muster (z. B. X-Trans): nichts tun
        v = r.raw_image_visible
        Hs, Ws = v.shape
        pr, _ = self.modell(Ws, Hs, False)
        t = pr['tca'] if pr else None
        flip = r.sizes.flip
        changed = False
        for col, key, d_key in ((0, 'rot', 'R'), (2, 'blau', 'B')):
            oy, ox = [int(q[0]) for q in np.nonzero(pat == col)]
            d = (disp or {}).get(d_key, (0.0, 0.0))
            # Versatz von Ausgabe- in Sensorkoordinaten (LibRaw dreht nach flip)
            dx, dy = {3: (-d[0], -d[1]), 5: (-d[1], d[0]), 6: (d[1], -d[0])}.get(flip, (d[0], d[1]))
            if t is None and not half and dx == 0 and dy == 0:
                continue
            cs = np.array(t[key] if t else [1.0, 0, 0, 0, 0], np.float64)
            x0, y0, fx, fy = (t['x0'], t['y0'], t['fx'], t['fy']) if t else ((Ws - 1) / 2, (Hs - 1) / 2, 1.0, 1.0)
            K.cfa_plane_warp(v, oy, ox, half, x0, y0, fx, fy, cs, float(dx), float(dy), float(r.white_level))
            changed = True
        return changed

    def vignettierung(self, cam, hat_flat, flip=0):
        H, W, _ = cam.shape
        pr, vm = self.modell(W, H, self.half, flip)
        if vm is not None and not hat_flat:
            cam /= vm[:, :, None]


def probe_dispersion(K, files, korr, p, F_out, half, demosaic, threads, ellipse, label):
    """Farbversatz einer Serie vor dem eigentlichen Dekodieren messen.

    Alle Bilder werden schnell in halber Größe dekodiert, mit Farbquerfehler-Korrektur und Blockmitten-Lage
    (dann liegen R, G, B jeder Halbpixel-Zelle am selben Ort), ohne Weißabgleich. Im kürzesten Bild mit
    sauberem Mondrand wird der Rand je Kanal vermessen (messe_dispersion). Ergebnis in Pixeln voller
    Auflösung: dict(R=(dx, dy), B=(dx, dy), …) oder None."""
    Fp = F_out / 2 if not half else F_out          # Faktor Arbeitspixel → Halbpixel
    with ThreadPoolExecutor(max_workers=max(1, min(len(files), threads, 7))) as ex_:
        fr = list(ex_.map(lambda f: decode(f, True, demosaic, None, korr, None), files))
    fr.sort(key=lambda f: f['meta']['t'] or 0)
    for f in fr:
        H, W, _ = f['cam'].shape
        one = np.empty((1, H, W, 5), np.float32)
        K.warp_frame(f['cam'], f['clip'], f['mx'], 0.0, 0.0, one[0])
        moon = fit_moon(one, [1.0], p['hi'], Fp, None, ellipse)
        if moon is None or 'rays' not in moon:
            continue
        d = messe_dispersion(one[0], moon, np.eye(3), Fp, p['hi'])
        if d is None:
            continue
        res = {'R': (2 * d['dR'][0], 2 * d['dR'][1]), 'B': (2 * d['dB'][0], 2 * d['dB'][1]),
               'sR': 2 * d['sR'], 'sB': 2 * d['sB'], 'n': d['n'], 'N': d['N'], 'bild': f['name']}
        res.update(richtung_dispersion(res, moon))
        log(f'{label}: Farbversatz am Mondrand ({f["name"]}, {d["n"]}/{d["N"]} Strahlen): Rot ({res["R"][0]:+.2f}, {res["R"][1]:+.2f}) '
            f'±{res["sR"]:.2f} px, Blau ({res["B"][0]:+.2f}, {res["B"][1]:+.2f}) ±{res["sB"]:.2f} px gegen Grün (volle Auflösung)'
            + (f'; Richtung Blau→Rot {res["richtung_grad"]:.0f}°, kleine Ellipsenachse {res["kleine_achse_grad"]:.0f}° '
               f'(Abweichung {res["abweichung_grad"]:.0f}°)' if res.get('kleine_achse_grad') is not None else ''))
        return res
    log(f'{label}: Farbversatz nicht messbar (kein Bild mit sauberem Mondrand)')
    return None


def richtung_dispersion(d, moon):
    """Plausibilität: Atmosphärische Dispersion und Refraktions-Abplattung wirken beide entlang der Senkrechten.
    Die Richtung Blau→Rot sollte daher (bis auf das Vorzeichen) mit der kleinen Achse der Mondellipse
    übereinstimmen. Winkel in Bildkoordinaten (x nach rechts, y nach unten), modulo 180°."""
    vx, vy = d['R'][0] - d['B'][0], d['R'][1] - d['B'][1]
    out = {'richtung_grad': math.degrees(math.atan2(vy, vx)) % 180, 'kleine_achse_grad': None, 'abweichung_grad': None}
    q = moon.get('q') or 1.0
    if q < 0.998:      # erst ab 0,2 % Abplattung ist die Achse sinnvoll bestimmt
        ka = ((moon.get('phi') or 0) + 90) % 180
        dw = abs(out['richtung_grad'] - ka) % 180
        out.update(kleine_achse_grad=ka, abweichung_grad=min(dw, 180 - dw))
    return out


def messe_dispersion(al_i, moon, A_inv, F, hi):
    """Farbversatz Rot/Blau gegen Grün am Mondrand (atmosphärische Dispersion + Rest-Querfarbfehler).

    Der Mondrand wird je Rohkanal (Bild mit A⁻¹ in den Kamera-Rohraum zurückgerechnet) auf denselben
    radialen Strahlen gesucht wie in refine_limb (steilster Anstieg, 0,25-px-Schritte, Parabel-Feinlage),
    dann je Kanal ein robuster Kreisfit. Rückgabe: dict(dR=(dx, dy), dB=(dx, dy), n, sR, sB) in Pixeln:
    Mittelpunkt Rot bzw. Blau minus Mittelpunkt Grün, s = Standardfehler. None, wenn zu wenige Strahlen."""
    H, W = al_i.shape[:2]
    cx, cy, R = moon['cx'], moon['cy'], moon['r']
    q = moon.get('q') or 1.0
    ph = (moon.get('phi') or 0) * DEG
    span = max(6 * F, 0.04 * R)
    x0 = max(0, int(cx - R - span - 4)); x1 = min(W, int(cx + R + span + 5))
    y0 = max(0, int(cy - R - span - 4)); y1 = min(H, int(cy + R + span + 5))
    crop = al_i[y0:y1, x0:x1]
    raw = crop[..., :3].astype(np.float64) @ np.asarray(A_inv, np.float64).T
    N = int(round(np.clip(2 * math.pi * R / 1.2, 90, 3600)))
    st = 0.25
    Kn = int(round(2 * span / st))
    th = np.arange(N) / N * 2 * math.pi
    # Ellipse: Radius je Richtung (große Halbachse R, kleine q·R, gedreht um phi)
    ca, sa = np.cos(th - ph), np.sin(th - ph)
    rth = R * q / np.sqrt((q * ca) ** 2 + sa ** 2)
    rr = rth[:, None] - span + np.arange(Kn + 1)[None, :] * st
    X = cx + rr * np.cos(th)[:, None] - x0
    Y = cy + rr * np.sin(th)[:, None] - y0
    v = bilin(np.concatenate([raw, crop[..., 3:5].astype(np.float64)], axis=2), X, Y)
    ok = np.all(v[..., 3] > 0.5, axis=1) & np.all(v[..., 4] < hi * 0.98, axis=1) & np.all(np.isfinite(v[..., 0]), axis=1)
    kern = np.array([1, 2, 3, 2, 1], float)
    den = np.convolve(np.ones(Kn + 1), kern, 'same')
    pts = [[], [], []]
    for a in np.nonzero(ok)[0]:
        rad = []
        for c in range(3):
            sm = np.convolve(v[a, :, c], kern, 'same') / den
            d = sm[3:Kn] - sm[1:Kn - 2]
            bj = int(np.argmax(d)) + 2
            bd = d[bj - 2]
            if not (bd > 0) or bj < 3 or bj > Kn - 3 or not (sm[Kn - 1] > 3 * max(sm[1], 1e-6)):
                break
            dm = sm[bj] - sm[bj - 2]
            dp = sm[bj + 2] - sm[bj]
            dd = dm - 2 * bd + dp
            off = float(np.clip(0.5 * (dm - dp) / dd, -0.5, 0.5)) if abs(dd) > 1e-12 else 0.0
            rad.append(rth[a] - span + (bj + off) * st)
        if len(rad) == 3 and abs(rad[0] - rad[1]) < 3 * F + 2 and abs(rad[2] - rad[1]) < 3 * F + 2:
            for c in range(3):
                pts[c].append((cx + rad[c] * math.cos(th[a]), cy + rad[c] * math.sin(th[a])))
    n = len(pts[1])
    if n < max(24, 0.25 * N):
        return None
    fits = [fit_circle_robust(np.array(pp)) for pp in pts]
    if not all(fits):
        return None
    g = fits[1]
    se = lambda f: f['rms'] * math.sqrt(2.0 / max(f['n'], 1))
    return {'dR': (fits[0]['cx'] - g['cx'], fits[0]['cy'] - g['cy']), 'dB': (fits[2]['cx'] - g['cx'], fits[2]['cy'] - g['cy']),
            'rR': fits[0]['r'] - g['r'], 'rB': fits[2]['r'] - g['r'], 'n': n, 'N': N,
            'sR': math.hypot(se(fits[0]), se(g)), 'sB': math.hypot(se(fits[2]), se(g))}


def build_flat(files, dark_files, half, demosaic, threads):
    """Master-Flat: Mittel der Flats minus Mittel der Flat-Darks/Bias, je Kanal auf den Median der
    Bildmitte normiert und leicht geglättet (σ = 4 px gegen Rauschen; Vignettierung ist großräumig)."""
    from scipy import ndimage

    def mean_of(fs):
        with ThreadPoolExecutor(max_workers=max(1, min(len(fs), threads, 4))) as ex_:
            acc = None
            for f in ex_.map(lambda p: decode(p, half, demosaic)['cam'], fs):
                acc = f.astype(np.float64) if acc is None else acc + f
        return acc / len(fs)

    fl = mean_of(files)
    if dark_files:
        fl -= mean_of(dark_files)
    H, W, _ = fl.shape
    c = fl[H // 2 - H // 8:H // 2 + H // 8, W // 2 - W // 8:W // 2 + W // 8]
    for k in range(3):
        fl[..., k] = ndimage.gaussian_filter(fl[..., k], 4) / np.median(c[..., k])
    fl = np.clip(fl, 0.05, None).astype(np.float32)
    log(f'Flat aus {len(files)} Bild(ern){f" minus {len(dark_files)} Dark/Bias" if dark_files else ""}: '
        f'Rand/Mitte {float(np.median(fl[:H // 10, :W // 10])):.3f} (Ecke oben links)')
    return fl


def exif_exps(fr):
    use_ia = len(fr) > 0 and all(f['iso'] > 0 and f['ap'] > 0 for f in fr)
    return [max(1e-9, f['t']) * ((f['iso'] / 100) / (f['ap'] ** 2) if use_ia else 1) for f in fr]


# ====================================================================== Ausrichtung in einer Serie
def build_pyr(K, f, e, lo, hi, levels):
    H, W = f['mx'].shape
    ly = np.empty((H, W), np.float32)
    v = np.empty((H, W), np.uint8)
    K.pyr_level0(f['cam'], f['mx'], f['clip'], e, lo, hi, ly, v)
    out = [(ly, v)]
    for _ in range(levels):
        a, av = out[-1]
        h2, w2 = a.shape[0] >> 1, a.shape[1] >> 1
        l2 = np.empty((h2, w2), np.float32)
        v2 = np.empty((h2, w2), np.uint8)
        K.pyr_down(a, av, l2, v2)
        out.append((l2, v2))
    return out


def lk_refine(K, A, B, dx, dy):
    al, av = A
    bl, bv = B
    dummy = np.zeros((1, 1), np.uint8)
    for _ in range(8):
        ix, iy = math.floor(dx), math.floor(dy)
        h00, h01, h02, h11, h12, h22, g0, g1, g2, n = K.lk_accum(al, av, bl, bv, ix, iy, dx - ix, dy - iy, dummy, False)
        if n < 50:
            return None
        M = np.array([[h00, h01, -h02], [h01, h11, -h12], [-h02, -h12, h22]])
        rhs = np.array([g0, g1, -g2])
        try:
            sol = np.linalg.solve(M, rhs)
        except np.linalg.LinAlgError:
            return None
        ddx, ddy = sol[0], sol[1]
        if not (np.isfinite(ddx) and np.isfinite(ddy)):
            return None
        dx += float(np.clip(ddx, -0.5, 0.5))
        dy += float(np.clip(ddy, -0.5, 0.5))
        if abs(ddx) < 0.002 and abs(ddy) < 0.002:
            break
    return dx, dy


def int_search(K, A, B, cx0, cy0, r):
    al, av = A
    bl, bv = B
    nv = min(int(av.sum(dtype=np.int64)), int(bv.sum(dtype=np.int64)))
    minc = max(25, round(0.3 * nv))
    dummy = np.zeros((1, 1), np.uint8)
    be, nx, ny = np.inf, cx0, cy0
    for dy in range(cy0 - r, cy0 + r + 1):
        for dx in range(cx0 - r, cx0 + r + 1):
            e = K.ssd(al, av, bl, bv, dx, dy, dummy, False, minc)
            if e < be:
                be, nx, ny = e, dx, dy
    return (nx, ny) if np.isfinite(be) else None


def align_pair(K, pa, pb, search_full, init=None):
    """Wie alignPair im Tool, aber über eine tiefere Pyramide: ganzzahlige Suche grob → fein,
    Lucas-Kanade-Subpixel auf Stufe 1 und 0."""
    Lc = len(pa) - 1
    if init is None:
        r = math.ceil(search_full / 2 ** Lc) + 1
        best = int_search(K, pa[Lc], pb[Lc], 0, 0, r)
        start = Lc - 1
    else:
        L = min(2, Lc)
        best = int_search(K, pa[L], pb[L], round(init[0] / 2 ** L), round(init[1] / 2 ** L), 3)
        start = L - 1
    if best is None:
        return None
    bx, by = best
    for lv in range(start, 0, -1):
        b = int_search(K, pa[lv], pb[lv], bx * 2, by * 2, 2)
        if b is None:
            return None
        bx, by = b
    lk = lk_refine(K, pa[1], pb[1], float(bx), float(by))
    fx, fy = (lk if lk and abs(lk[0] - bx) <= 1.5 and abs(lk[1] - by) <= 1.5 else (bx, by))
    fx, fy = fx * 2, fy * 2
    lk0 = lk_refine(K, pa[0], pb[0], fx, fy)
    if lk0 and abs(lk0[0] - fx) <= 1.5 and abs(lk0[1] - fy) <= 1.5:
        return lk0
    return fx, fy


def auto_align(K, fr, ex, ref, p, F, init=None):
    n = len(fr)
    order = sorted(range(n), key=lambda i: ex[i])
    ref_pos = order.index(ref)
    search_full = p.get('search', 24) * F
    levels = max(2, int(round(math.log2(max(1.0, F)))) + 2)
    log(f'  Pyramiden ({levels + 1} Stufen) …')
    pyr = [build_pyr(K, fr[i], ex[i], p['lo'], p['hi'], levels) for i in order]
    sh = [None] * n
    sh[ref] = (0.0, 0.0)
    bad = []

    def step(pos, npos):
        i, k = order[pos], order[npos]
        ini = None
        if init is not None:
            ini = (init[i][0] - init[k][0], init[i][1] - init[k][1])
        r = align_pair(K, pyr[pos], pyr[npos], search_full, ini)
        if r is None:
            bad.append(fr[i]['name'])
            r = ini if ini is not None else (0.0, 0.0)
        sh[i] = (sh[k][0] + r[0], sh[k][1] + r[1])

    for q in range(ref_pos + 1, n):
        step(q, q - 1)
    for q in range(ref_pos - 1, -1, -1):
        step(q, q + 1)
    return sh, bad


# ====================================================================== Belichtung messen
def calibrate(K, al, ex, ref, p):
    n = len(ex)
    if n < 2:
        return list(ex), []
    order = sorted(range(n), key=lambda i: ex[i])
    lim = p['hi'] * 0.85
    floor = max(0.02, p['lo'] * 5)
    rs = []
    for q in range(n - 1):
        i, k = order[q], order[q + 1]
        vals = K.calib_pair(al[i], al[k], lim, floor, 7)
        exif_r = math.log(ex[k] / ex[i])
        r = float('nan')
        if len(vals) >= 200:
            r = float(np.median(vals))
            if abs(r - exif_r) > math.log(2):
                r = float('nan')
        rs.append({'r': r, 'exifR': exif_r, 'n': int(len(vals))})
    em = [0.0] * n
    rp = order.index(ref)
    em[ref] = ex[ref]
    for q in range(rp, n - 1):
        x = rs[q]
        em[order[q + 1]] = em[order[q]] * math.exp(x['r'] if math.isfinite(x['r']) else x['exifR'])
    for q in range(rp - 1, -1, -1):
        x = rs[q]
        em[order[q]] = em[order[q + 1]] / math.exp(x['r'] if math.isfinite(x['r']) else x['exifR'])
    return em, rs


# ====================================================================== Mond
def fit_circle(pts):
    use = pts
    for it in range(3):
        n = len(use)
        if n < 6:
            return None
        m = use.mean(axis=0)
        x = use[:, 0] - m[0]
        y = use[:, 1] - m[1]
        z = x * x + y * y
        A = np.array([[np.sum(x * x), np.sum(x * y), np.sum(x)], [np.sum(x * y), np.sum(y * y), np.sum(y)], [np.sum(x), np.sum(y), n]])
        b = -np.array([np.sum(x * z), np.sum(y * z), np.sum(z)])
        try:
            D, E, Fc = np.linalg.solve(A, b)
        except np.linalg.LinAlgError:
            return None
        cx, cy = -D / 2, -E / 2
        r = math.sqrt(max(0.0, cx * cx + cy * cy - Fc))
        e = np.abs(np.hypot(x - cx, y - cy) - r)
        if it == 2:
            return {'cx': cx + m[0], 'cy': cy + m[1], 'r': r, 'rms': float(np.sqrt(np.mean(e * e))), 'n': n}
        keep = np.argsort(e)[:int(len(e) * 0.93)]
        use = use[keep]


def fit_circle_robust(pts):
    c = fit_circle(pts)
    if not c:
        return None
    use = pts
    for _ in range(4):
        d = np.abs(np.hypot(pts[:, 0] - c['cx'], pts[:, 1] - c['cy']) - c['r'])
        lim = max(0.5, 3 * np.sort(d)[len(d) >> 1])
        k = pts[d < lim]
        if len(k) < 12:
            break
        use = k
        c2 = fit_circle(use)
        if not c2:
            break
        c = c2
    e = np.hypot(use[:, 0] - c['cx'], use[:, 1] - c['cy']) - c['r']
    c['rms'] = float(np.sqrt(np.mean(e * e)))
    c['n'] = len(use)
    return c


def fit_ellipse_rays(c):
    """r(θ) = R + a·cos2θ + b·sin2θ + e·cosθ + f·sinθ (wie fitEllipseRays im Tool)."""
    P = c['pts']
    cx, cy = c['cx'], c['cy']
    keep = None
    out = None
    for _ in range(4):
        dx = P[:, 0] - cx
        dy = P[:, 1] - cy
        r = np.hypot(dx, dy)
        t = np.arctan2(dy, dx)
        A = np.stack([np.ones_like(t), np.cos(2 * t), np.sin(2 * t), np.cos(t), np.sin(t)], 1)
        sel = keep if keep is not None else np.ones(len(r), bool)
        try:
            x, *_ = np.linalg.lstsq(A[sel], r[sel], rcond=None)
        except np.linalg.LinAlgError:
            return None
        resid = np.abs(r - A @ x)
        sd = np.sort(resid[sel])
        lim = max(0.5, 3 * sd[len(sd) >> 1])
        keep = resid < lim
        m = int(keep.sum())
        cx += x[3]
        cy += x[4]
        amp = math.hypot(x[1], x[2])
        out = {'R': x[0], 'amp': amp, 'phi': 0.5 * math.atan2(x[2], x[1]) / DEG, 'rms': float(np.sqrt(np.mean(resid[keep] ** 2))), 'm': m}
    se = out['rms'] * math.sqrt(2 / out['m'])
    if not (out['amp'] > 0.25 and out['amp'] > 5 * se and out['amp'] < 0.03 * out['R']):
        return None
    return {'cx': cx, 'cy': cy, 'a': out['R'] + out['amp'], 'q': (out['R'] - out['amp']) / (out['R'] + out['amp']), 'phi': out['phi'], 'rms': out['rms']}


def bilin(img, x, y):
    H, W = img.shape[:2]
    x0 = np.floor(x).astype(np.int64)
    y0 = np.floor(y).astype(np.int64)
    ok = (x0 >= 0) & (y0 >= 0) & (x0 < W - 1) & (y0 < H - 1)
    x0c = np.clip(x0, 0, W - 2)
    y0c = np.clip(y0, 0, H - 2)
    fx = (x - x0c)
    fy = (y - y0c)
    if img.ndim == 3:
        fx = fx[..., None]
        fy = fy[..., None]
    v = (img[y0c, x0c] * (1 - fx) + img[y0c, x0c + 1] * fx) * (1 - fy) + (img[y0c + 1, x0c] * (1 - fx) + img[y0c + 1, x0c + 1] * fx) * fy
    if img.ndim == 3:
        v[~ok] = np.nan
    else:
        v = np.where(ok, v, np.nan)
    return v


def samp_al(a, x, y):
    """Bilinear: (lum, w, m) eines ausgerichteten Bilds an (x, y)."""
    v = bilin(a, x, y)
    lum = 0.2126 * v[..., 0] + 0.7152 * v[..., 1] + 0.0722 * v[..., 2]
    return lum, v[..., 3], v[..., 4]


def refine_limb(al, order, c0, hi, F, spanF=0.15, lenient=False):
    """Mondrand subpixelgenau: steilster Helligkeitsanstieg auf radialen Strahlen (refineLimb im Tool)."""
    pick = fb = -1
    fb_med = -1
    t = np.arange(72) / 72 * 2 * math.pi
    for i in order:
        xs = np.concatenate([c0['cx'] + rr * c0['r'] * np.cos(t) for rr in (1.03, 1.06)])
        ys = np.concatenate([c0['cy'] + rr * c0['r'] * np.sin(t) for rr in (1.03, 1.06)])
        lum, w, m = samp_al(al[i], xs, ys)
        bad = ~(w > 0.5) | (m > hi)
        good = lum[~bad]
        med = float(np.sort(good)[len(good) >> 1]) if len(good) else 0.0
        fc = bad.sum() / 144
        if fc < 0.1 and med > 0.03:
            pick = i
            break
        if fc < 0.35 and med > fb_med:
            fb, fb_med = i, med
    if pick < 0:
        pick = fb
    if pick < 0:
        return None
    N = int(round(np.clip(2 * math.pi * c0['r'] / 1.2, 90, 3600)))
    span = max(5 * F, spanF * c0['r'])
    st = 0.25
    Kn = int(round(2 * span / st))
    th = np.arange(N) / N * 2 * math.pi
    rr = c0['r'] - span + np.arange(Kn + 1) * st
    X = c0['cx'] + rr[None, :] * np.cos(th)[:, None]
    Y = c0['cy'] + rr[None, :] * np.sin(th)[:, None]
    lum, w, m = samp_al(al[pick], X, Y)
    ok = np.all(w > 0.5, axis=1)
    if not lenient:
        ok &= np.all(m < hi * 0.98, axis=1)
    kern = np.array([1, 2, 3, 2, 1], float)
    pts = []
    for a in np.nonzero(ok)[0]:
        prof = lum[a]
        num = np.convolve(prof, kern, 'same')
        den = np.convolve(np.ones_like(prof), kern, 'same')
        sm = num / den
        d = sm[3:Kn] - sm[1:Kn - 2]           # sm[j+1]-sm[j-1] für j = 2 … K-2
        bj = int(np.argmax(d)) + 2
        bd = d[bj - 2]
        if not (bd > 0) or bj < 3 or bj > Kn - 3:
            continue
        inside, outside = sm[1], sm[Kn - 1]
        if not (outside > 3 * max(inside, 1e-4) + 0.0015):
            continue
        dm = sm[bj] - sm[bj - 2]
        dp = sm[bj + 2] - sm[bj]
        dd = dm - 2 * bd + dp
        off = float(np.clip(0.5 * (dm - dp) / dd, -0.5, 0.5)) if abs(dd) > 1e-12 else 0.0
        r = c0['r'] - span + (bj + off) * st
        pts.append((c0['cx'] + r * math.cos(th[a]), c0['cy'] + r * math.sin(th[a])))
    if len(pts) < N * 0.25:
        return None if lenient else refine_limb(al, order, c0, hi, F, spanF, True)
    pts = np.array(pts)
    c = fit_circle_robust(pts)
    if not c or abs(c['r'] - c0['r']) > max(spanF * c0['r'], span):
        return None
    c.update(lenient=lenient, pts=pts, frame=pick, rays=len(pts), N=N)
    return c


def moon_candidates(al, order, F):
    """Grobe Mondsuche auf verkleinertem Bild (wie moonCandidates im Tool, Zusammenhangskomponenten)."""
    from scipy import ndimage
    b = max(1, int(round(F)))
    n, H, W, _ = al.shape
    h, w = H // b, W // b
    cands = []
    for i in order:
        a = al[i, :h * b, :w * b]
        lum = (0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2]).reshape(h, b, w, b).mean(axis=(1, 3))
        wt = a[..., 3].reshape(h, b, w, b).mean(axis=(1, 3))
        for thr in (0.015, 0.004, 0.001, 0.0003):
            dark = (wt > 0) & (lum < thr)
            lab, nl = ndimage.label(dark)
            if nl == 0:
                continue
            border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])))
            cnt = np.bincount(lab.ravel())
            for L in range(1, nl + 1):
                if L in border or cnt[L] < 400 or cnt[L] > 0.6 * h * w:
                    continue
                m = lab == L
                er = ndimage.binary_erosion(m)
                ys, xs = np.nonzero(m & ~er)
                c = fit_circle(np.stack([xs, ys], 1).astype(float))
                if not c or c['r'] < 10:
                    continue
                fill = cnt[L] / (math.pi * c['r'] ** 2)
                score = c['rms'] / c['r'] + abs(1 - fill) * 0.5
                cands.append({'cx': (c['cx'] + 0.5) * b - 0.5, 'cy': (c['cy'] + 0.5) * b - 0.5, 'r': c['r'] * b, 'score': score, 'i': i})
    return sorted(cands, key=lambda c: c['score'])


def fit_moon(al, ex, hi, F, init=None, ellipse=True):
    order = sorted(range(len(ex)), key=lambda i: ex[i])
    starts = []
    if init:
        starts.append(dict(init))
    if not starts:
        c = moon_candidates(al, order, F)
        if not c:
            return None
        starts.append(c[0])
    c0 = starts[0]
    ref = None
    if init:
        ref = refine_limb(al, order, c0, hi, F, 0.04)
    if ref is None:
        ref = refine_limb(al, order, c0, hi, F, 0.15)
        if ref:
            r2 = refine_limb(al, order, ref, hi, F, 0.04)
            if r2:
                ref = r2
    if ref is None:
        res = {'cx': c0['cx'], 'cy': c0['cy'], 'r': c0['r'], 'q': init.get('q', 1) if init else 1,
               'phi': init.get('phi', 0) if init else 0, 'src': 'JSON' if init else 'Schwelle'}
        return res
    ell = fit_ellipse_rays(ref) if ellipse else None
    res = {'cx': ref['cx'], 'cy': ref['cy'], 'r': ref['r'], 'q': 1.0, 'phi': 0.0, 'src': 'Randkante',
           'frame': ref['frame'], 'rays': ref['rays'], 'N': ref['N'], 'rms': ref['rms'], 'lenient': ref['lenient']}
    if ell:
        res.update(cx=ell['cx'], cy=ell['cy'], r=ell['a'], q=ell['q'], phi=ell['phi'], rms=ell['rms'])
    return res


def moon_args(m):
    ph = (m.get('phi') or 0) * DEG
    q = m.get('q') or 1
    return m['cx'], m['cy'], m['r'], math.cos(ph), math.sin(ph), 1 / q


# ====================================================================== eine Serie
def process_series(K, files, p, color, F, half, demosaic, threads, tpl=None, ref=None, init_shift=None,
                   init_moon=None, ellipse=True, t_override=None, label='', flat=None, korr=None, farbversatz='auto', disp_fest=None):
    """Eine Serie wie im Tool: dekodieren → nach Belichtung sortieren → gemeinsamer WB + Matrix →
    ausrichten (Kette benachbarter Belichtungen, Lucas-Kanade) → verschieben → Belichtung messen → Mondrand.
    init_shift: Versätze aus dem JSON (Ausgabepixel) als Startwerte; init_moon: Mond aus dem JSON.
    disp_fest: ('fest', disp der bearbeiteten Serie oder None) bei farbvEinheitlich (Skript 1.14): nicht messen, übernehmen."""
    disp = None
    raw_in = all(RAWX.search(f) for f in files)
    if raw_in and korr is not None and farbversatz != 'aus' and disp_fest is not None:
        disp = dict(disp_fest[1], uebernommen=True) if disp_fest[1] else None
        log(f'{label}: Farbversatz der bearbeiteten Serie übernommen' + ('' if disp else ' (dort nicht gemessen: keine Korrektur)'))
    elif raw_in and korr is not None and farbversatz != 'aus':
        disp = probe_dispersion(K, files, korr, p, F, half, demosaic, threads, ellipse, label)
        if disp is not None:
            big = max(math.hypot(*disp['R']), math.hypot(*disp['B']))
            sig = big > max(0.1, 3 * max(disp['sR'], disp['sB']))
            disp['angewandt'] = farbversatz == 'auto' and sig and big <= 8
            if big > 8:
                log('  Farbversatz unplausibel groß (> 8 px), keine Korrektur')
            elif not sig:
                log('  Farbversatz nicht signifikant (< 0,1 px bzw. < 3 σ), keine Korrektur')
    log(f'{label}: {len(files)} Dateien dekodieren …')
    dk = disp if disp and disp.get('angewandt') else None
    with ThreadPoolExecutor(max_workers=max(1, min(len(files), threads, 7))) as ex_:
        fr = list(ex_.map(lambda f: decode(f, half, demosaic, flat, korr, dk), files))
    shp = fr[0]['cam'].shape
    for f in fr:
        if f['cam'].shape != shp:
            raise SystemExit(f'{f["name"]} hat eine andere Bildgröße als {fr[0]["name"]}.')
        f.update(f.pop('meta'))
        if t_override and f['name'] in t_override:
            f['t'] = t_override[f['name']]
        if not (f['t'] > 0):
            f['t'] = 1.0
    ex0 = exif_exps(fr)
    order = sorted(range(len(fr)), key=lambda i: ex0[i])
    fr = [fr[i] for i in order]
    n = len(fr)
    for i, f in enumerate(fr):
        if tpl and len(tpl) == n:
            f['zoneA'], f['zoneB'], f['evc'] = tpl[i]['zoneA'], tpl[i]['zoneB'], tpl[i].get('evc', 0) or 0
        else:
            f['zoneA'], f['zoneB'], f['evc'] = i < math.ceil(n / 2), True, 0
    if ref is None:
        ref = (n - 1) // 2
    # Farbe
    mul = np.array(color['mul'], np.float64)
    M = np.array(color['M'], np.float64) if color.get('M') is not None else np.eye(3)
    for f in fr:
        if f['color'] is None:
            K.apply_color(f['cam'], np.ones(3), np.eye(3), False, f['cam'])
        else:
            K.apply_color(f['cam'], mul, M, color.get('M') is not None, f['cam'])
    ex = exif_exps(fr)
    H, W = fr[0]['mx'].shape
    log(f'{label}: ausrichten ({W}×{H}) …')
    sh, bad = auto_align(K, fr, ex, ref, p, F, init_shift)
    if bad:
        log(f'  Achtung: kein ausreichender Überlapp bei {", ".join(bad)}')
    al = np.empty((n, H, W, 5), np.float32)
    for i, f in enumerate(fr):
        K.warp_frame(f['cam'], f['clip'], f['mx'], sh[i][0], sh[i][1], al[i])
        f['cam'] = f['mx'] = f['clip'] = None
    log(f'{label}: Belichtung messen …')
    em, rs = calibrate(K, al, ex, ref, p)
    eff = [((em[i] if p.get('meas', True) and em[i] > 0 else ex[i]) * 2 ** (fr[i]['evc'] or 0)) for i in range(n)]
    log(f'{label}: Mondrand …')
    moon = fit_moon(al, eff, p['hi'], F, init_moon, ellipse)
    if moon is None:
        raise RuntimeError('Mond nicht gefunden')
    log(f'  Mond ({moon["cx"]:.2f}, {moon["cy"]:.2f}) r {moon["r"]:.2f} px, Abplattung {(1 - moon["q"]) * 100:.2f} %, {moon["src"]}'
        + (f', {moon["rays"]}/{moon["N"]} Strahlen, ±{moon["rms"]:.2f} px' if 'rays' in moon else ''))
    # Farbversatz bei TIFF-Eingabe (schon entwickelt, kein Demosaicing mehr): am Mondrand messen und
    # Rot/Blau im ausgerichteten Bild auf Grün schieben. RAW wird vorher auf den Bayer-Ebenen korrigiert.
    if farbversatz != 'aus' and 'frame' in moon and not raw_in:
        A = np.eye(3)
        A_inv = A
        disp = messe_dispersion(al[moon['frame']], moon, A_inv, F, p['hi'])
        if disp is None:
            log('  Farbversatz: zu wenige saubere Randstrahlen, keine Korrektur')
        else:
            dR, dB = disp['dR'], disp['dB']
            log(f'  Farbversatz am Mondrand ({disp["n"]}/{disp["N"]} Strahlen): Rot ({dR[0]:+.2f}, {dR[1]:+.2f}) ±{disp["sR"]:.2f} px, '
                f'Blau ({dB[0]:+.2f}, {dB[1]:+.2f}) ±{disp["sB"]:.2f} px gegen Grün')
            big = max(math.hypot(*dR), math.hypot(*dB))
            if big > 6 * F + 2:
                log('  Farbversatz unplausibel groß, keine Korrektur')
                disp['angewandt'] = False
            elif big <= max(0.1, 3 * max(disp['sR'], disp['sB'])):
                log('  Farbversatz nicht signifikant (< 0,1 px bzw. < 3 σ), keine Korrektur')
                disp['angewandt'] = False
            elif farbversatz == 'auto':
                one = np.array([1.0, 0, 0, 0, 0])
                for i in range(n):
                    K.chroma_warp(al[i], A_inv, A, True, 0.0, 0.0, 1.0, 1.0, one, one, np.array(dR, np.float64), np.array(dB, np.float64))
                disp['angewandt'] = True
                # Rot/Blau liegen jetzt auf Grün: Mondrand der (leicht verschobenen) Luminanz neu anpassen
                m2 = fit_moon(al, eff, p['hi'], F, moon, ellipse)
                if m2 is not None and 'rays' in m2:
                    log(f'  Mond nach Farbkorrektur ({m2["cx"]:.2f}, {m2["cy"]:.2f}) r {m2["r"]:.2f} px')
                    moon = m2
            else:
                disp['angewandt'] = False
    return {'al': al, 'frames': [{k: f[k] for k in ('name', 't', 'iso', 'ap', 'ts', 'zoneA', 'zoneB', 'evc')} for f in fr],
            'shifts': sh, 'exif': ex, 'em': em, 'calib': rs, 'ex': eff, 'moon': moon, 'ref': ref, 'W': W, 'H': H, 'farbversatz': disp}


def merge_series(K, s, p, want_b):
    """Zonen-Fusion (mergeFrames im Tool). Ergebnis in „Wert bei längster Belichtung“; outB = Zone-B-Wert."""
    al, ex = s['al'], np.array(s['ex'], np.float64)
    fr = s['frames']
    idxA = [i for i, f in enumerate(fr) if f['zoneA']]
    idxB = [i for i, f in enumerate(fr) if f['zoneB']]
    if not idxA:
        idxA = idxB[:]
    if not idxB:
        idxB = idxA[:]
    if not idxA:
        idxA = idxB = list(range(len(fr)))
    same = idxA == idxB
    H, W = s['H'], s['W']
    out = np.empty((H, W, 3), np.float32)
    outB = np.empty((H, W, 3), np.float32) if want_b else np.empty((1, 1, 3), np.float32)
    cx, cy, R, c, sn, iq = moon_args(s['moon'])
    K.merge(al, ex, np.array(idxA, np.int64), np.array(idxB, np.int64), same, p['lo'], p['hi'], p['k'], p['d0'], p['d1'],
            cx, cy, R, c, sn, iq, out, outB, want_b)
    return out, (outB if want_b else None), float(ex.max())


# ====================================================================== Serien registrieren
REG_D0, REG_D1 = 1.25, 2.5  # nur innere Korona, beide Monde bis 1,25 R ausgeblendet (wie REG im Tool ab v2.12)


# Plausibilität einer weiteren Serie (nur Hinweis, nichts wird abgewählt; Tool: plausiSerie/PLAUSI).
# Bildfelddrehung Δt · 2,87°/h, über die 57 s der Totalität also ≈ 0,045°; die Korona ist in 57 s konstant, ein Helligkeitsfaktor
# außerhalb 0,75…1,33 kommt von Durchsicht oder Streulicht (18-Serien-Lauf 13.12.: Serie 18 −0,29°, ×0,51, 60 % verworfen).
PLAUSI = {'dreh': 0.1, 'k0': 0.75, 'k1': 1.33, 'kappa': 0.2}
# Abweichung zur Tool-Vorschau, ab der das Protokoll „Vorschau weicht ab“ meldet (Drehung in Grad, Versatz in Arbeitspixeln)
TOOL_TOL = {'dreh': 0.05, 'versatz': 0.5}


def plausi_serie(dreh_grad=None, k=None, verworfen=None):
    g = []
    if dreh_grad is not None and abs(dreh_grad) > PLAUSI['dreh']:
        g.append(f'Drehung {dreh_grad:.2f}°')
    if k is not None and not (PLAUSI['k0'] <= k <= PLAUSI['k1']):
        g.append(f'Helligkeit ×{k:.2f}')
    if verworfen is not None and verworfen > PLAUSI['kappa']:
        g.append(f'Kappa-Sigma {100 * verworfen:.0f} % verworfen')
    return g


def abweichung_tool(s, reg, mm, F, to_full):
    """Registrierung und Mond des Skripts gegen die Tool-Werte im JSON (Versätze in Arbeitspixeln)."""
    if s.get('drehungGrad') is None or not s.get('versatz'):
        return None
    a = {'drehungGrad': reg['th'] / DEG - s['drehungGrad'],
         'versatzArbeitspx': [reg['tx'] / F - s['versatz'][0], reg['ty'] / F - s['versatz'][1]]}
    if s.get('helligkeit'):
        a['helligkeitRel'] = reg['k'] / s['helligkeit'] - 1
    jm = s.get('mond')
    if jm:
        a['mondArbeitspx'] = [(mm['cx'] - to_full(jm['cx'])) / F, (mm['cy'] - to_full(jm['cy'])) / F, mm['r'] / F - jm['r']]
    a['vorschauWeichtAb'] = bool(abs(a['drehungGrad']) > TOOL_TOL['dreh'] or math.hypot(*a['versatzArbeitspx']) > TOOL_TOL['versatz'])
    return a


def register_series(K, refL, ref_moon, Lb, mov_moon, F, init=None, npts=(20000, 200000), trunc=0.0):
    """Serie an der Korona auf die Referenz legen (registerSeries im Tool):
    q = Rot(θ)·(p − c) + c + t mit c = Mondmitte der Referenz; Kosten = Varianz der Log-Differenz im Ring
    REG_D0…REG_D1 (1,25…2,5 R; bis 1.3: 1,15…4 R, Mond der Serie ab 1,12 R ausgeblendet; die Mondkante zog die Lösung
    um ≈ 1 px mit, Tool-Test mit Beispielserie 2: Fehler 1,05 px alt, 0,025 px neu). Suchraster aus dem Tool, Versätze in Ausgabepixeln (×F).

    Bewusste Abweichung vom Tool, nötig erst in voller Auflösung: refL und Lb werden vorher mit σ = F
    geglättet (smooth_for_registration, entspricht etwa der Flächenmittelung auf Arbeitsauflösung im Tool).
    Ungeglättet bevorzugt die Varianz Lagen, an denen die bikubische Interpolation das Rauschen am stärksten
    mittelt (Halbpixel). Regressionstest, Serie mit 0,6° Drehung: Fehler 1,1 px ungeglättet, ≤ 0,21 px geglättet (Maximum im Ring bis 3 R);
    echte CR3: innere Korona weicht dann 0,35 % (Median) vom Tool ab statt 4,5 %.
    trunc > 0 (Option --reg-robust): abgeschnittene Quadrate statt Varianz. Hilft bei synthetischem Streulicht,
    verschlechterte aber die echten CR3-Serien (Drehung 0,75° statt ≈ 0°); daher standardmäßig aus."""
    H, W = refL.shape
    cx, cy, R = ref_moon['cx'], ref_moon['cy'], ref_moon['r']
    ys, xs = np.mgrid[2:H - 2:2, 2:W - 2:2]
    d = np.hypot(xs - cx, ys - cy) / R
    l = refL[ys, xs]
    sel = (d >= REG_D0) & (d <= REG_D1) & np.isfinite(l)
    allp = np.stack([xs[sel], ys[sel], l[sel]], 1).astype(np.float64)
    if len(allp) < 500:
        return None

    def pick(k):
        st = max(1, len(allp) // k)
        return np.ascontiguousarray(allp[::st])

    coarse, fine = pick(npts[0]), pick(npts[1])
    Rm = mov_moon['r'] * REG_D0
    mcx, mcy = mov_moon['cx'], mov_moon['cy']
    cost = lambda pts, th, tx, ty: K.reg_cost(pts, Lb, th, tx, ty, cx, cy, mcx, mcy, Rm, trunc)
    g = (mcx - cx, mcy - cy)
    if init is None:
        e, th, tx, ty = K.reg_grid(coarse, Lb, np.arange(-3, 3.001, 0.25) * DEG, g[0] + np.arange(-12, 12.01, 2) * F,
                                   g[1] + np.arange(-12, 12.01, 2) * F, cx, cy, mcx, mcy, Rm, trunc)
        if not np.isfinite(e):
            return None
    else:
        th, tx, ty = init
    e, th, tx, ty = K.reg_grid(coarse, Lb, th + np.arange(-0.375, 0.3751, 0.0625) * DEG, tx + np.arange(-1.5, 1.51, 0.5) * F,
                               ty + np.arange(-1.5, 1.51, 0.5) * F, cx, cy, mcx, mcy, Rm, trunc)
    if not np.isfinite(e):
        return None
    be = cost(fine, th, tx, ty)
    sth, st = 0.04 * DEG, 0.3 * F
    while st > 0.02:
        imp = False
        for a, b, c in ((sth, 0, 0), (-sth, 0, 0), (0, st, 0), (0, -st, 0), (0, 0, st), (0, 0, -st)):
            e2 = cost(fine, th + a, tx + b, ty + c)
            if e2 < be:
                be, th, tx, ty, imp = e2, th + a, tx + b, ty + c, True
        if not imp:
            sth /= 2
            st /= 2
    ct, sn = math.cos(th), math.sin(th)
    u = fine[:, 0] - cx
    v = fine[:, 1] - cy
    qx = ct * u - sn * v + cx + tx
    qy = sn * u + ct * v + cy + ty
    keep = np.hypot(qx - mcx, qy - mcy) >= Rm
    lb = bilin(Lb, qx[keep], qy[keep])
    dl = fine[keep, 2] - lb
    dl = dl[np.isfinite(dl)]
    k = math.exp(float(np.median(dl)))
    return {'th': th, 'tx': tx, 'ty': ty, 'k': k, 'e': be, 'c': (cx, cy)}


def smooth_for_registration(rgb, sigma):
    """Gauß-geglättete Luminanz-Logarithmen für die Serien-Registrierung (σ in Ausgabepixeln)."""
    from scipy import ndimage
    Y = rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    Y = ndimage.gaussian_filter(Y, sigma)
    with np.errstate(divide='ignore', invalid='ignore'):
        return np.where(Y > 1e-7, np.log(np.maximum(Y, 1e-30)), np.nan).astype(np.float32)


def sector_log(rgb, moon, cov, step):
    H, W, _ = rgb.shape
    ys, xs = np.mgrid[0:H:step, 0:W:step]
    dx, dy = xs - moon['cx'], ys - moon['cy']
    d = np.hypot(dx, dy) / moon['r']
    sel = (d >= 1.08) & (d <= 1.8)
    if cov is not None:
        sel &= cov[ys, xs] > 0
    v = rgb[ys[sel], xs[sel]]
    Y = 0.2126 * v[:, 0] + 0.7152 * v[:, 1] + 0.0722 * v[:, 2]
    k = (np.floor((np.arctan2(dy[sel], dx[sel]) + math.pi) / (2 * math.pi) * 24).astype(int)) % 24
    out = np.full(24, np.nan)
    for s in range(24):
        y = Y[(k == s) & (Y > 0)]
        if len(y) >= 20:
            out[s] = np.median(np.log(y))
    return out


# ====================================================================== Entwicklung
def compute_profile(hdr, moon, sun, bw, step):
    """Radialprofil um die Sonnenmitte: Median von ln(Y) je Ring der Breite bw (Mond ausgeblendet),
    Lücken linear gefüllt, über 5 Ringe geglättet (computeProfile im Tool)."""
    H, W, _ = hdr.shape
    cx, cy, R, c, sn, iq = moon_args(moon)
    ys, xs = np.mgrid[0:H:step, 0:W:step]
    dx, dy = xs - cx, ys - cy
    md = np.sqrt((dx * c + dy * sn) ** 2 + ((-dx * sn + dy * c) * iq) ** 2)
    v = hdr[ys, xs]
    Y = 0.2126 * v[..., 0] + 0.7152 * v[..., 1] + 0.0722 * v[..., 2]
    sel = (md >= R * 1.03) & (Y > 1e-12)
    r = np.hypot(xs[sel] - sun[0], ys[sel] - sun[1])
    b = (r / bw).astype(np.int64)
    lY = np.log(Y[sel])
    nb = int(math.ceil(math.hypot(W, H) / bw)) + 2
    o = np.lexsort((lY, b))
    b, lY = b[o], lY[o]
    starts = np.searchsorted(b, np.arange(nb))
    ends = np.searchsorted(b, np.arange(nb), 'right')
    vals = np.full(nb, np.nan)
    for i in range(nb):
        cnt = ends[i] - starts[i]
        if cnt >= 12:
            vals[i] = lY[starts[i] + (cnt >> 1)]
    ok = np.nonzero(np.isfinite(vals))[0]
    if not len(ok):
        return np.zeros(nb)
    vals = np.interp(np.arange(nb), ok, vals[ok])
    sm = np.convolve(vals, np.ones(5), 'same') / np.convolve(np.ones(nb), np.ones(5), 'same')
    return sm


def sky_rgb(hdr, moon, sun, prof, bw, step, oberer_median=False):
    """Himmel je Kanal (wie computeProfile im Tool ab v2.13): Ring mit dem niedrigsten Wert des geglätteten
    Radialprofils ab 2 R, dort Median von R, G, B über ± 2 Ringe (Mond bis 1,03 R ausgeblendet).
    oberer_median: bei gerader Anzahl der obere der beiden mittleren Werte wie im Tool (a[n >> 1]); für „Himmel vor dem
    Filter“, wo der Wert vor dem ln-Filter wirkt (Mittel der beiden wich im Test 4e-4 relativ ab). Standard wie bis 1.7."""
    R = moon['r']
    b2 = min(len(prof) - 1, round(2 * R / bw))
    bm = b2 + int(np.argmin(prof[b2:]))
    H, W, _ = hdr.shape
    cx, cy, _, c, sn, iq = moon_args(moon)
    ys, xs = np.mgrid[0:H:step, 0:W:step]
    dx, dy = xs - cx, ys - cy
    md = np.sqrt((dx * c + dy * sn) ** 2 + ((-dx * sn + dy * c) * iq) ** 2)
    b = (np.hypot(xs - sun[0], ys - sun[1]) / bw).astype(np.int64)
    sel = (md >= R * 1.03) & (np.abs(b - bm) <= 2)
    if not sel.any():
        return np.zeros(3)
    if oberer_median:
        return np.sort(hdr[ys[sel], xs[sel]], 0)[int(sel.sum()) >> 1].astype(np.float64)
    return np.median(hdr[ys[sel], xs[sel]], 0).astype(np.float64)


def himmel_sigma(hdr, moon, sun, prof, bw, step):
    """Rauschen σ (Grün) im Himmelsring von sky_rgb: Differenzen G(x+d) − G(x), d = max(1, round(0,02 R)) (≈ 8 px bei
    voller Auflösung, darüber kaum Korrelation durch Demosaik, Korona-Struktur auf 0,02 R dort vernachlässigbar),
    σ = 1,4826 · MAD / √2. Wie profilUndHimmel(hd, true) im Tool. 0, wenn zu wenige Paare."""
    R = moon['r']
    b2 = min(len(prof) - 1, round(2 * R / bw))
    bm = b2 + int(np.argmin(prof[b2:]))
    H, W, _ = hdr.shape
    cx, cy, _, c, sn, iq = moon_args(moon)
    d = max(1, int(round(0.02 * R)))

    def ring(xs, ys):
        dx, dy = xs - cx, ys - cy
        md = np.sqrt((dx * c + dy * sn) ** 2 + ((-dx * sn + dy * c) * iq) ** 2)
        b = (np.hypot(xs - sun[0], ys - sun[1]) / bw).astype(np.int64)
        return (md >= R * 1.03) & (np.abs(b - bm) <= 2)
    ys, xs = np.mgrid[0:H:step, 0:W:step]
    sel = ring(xs, ys) & (xs + d < W)
    sel[sel] = ring(xs[sel] + d, ys[sel])
    if sel.sum() < 50:
        return 0.0
    D = hdr[ys[sel], xs[sel] + d, 1].astype(np.float64) - hdr[ys[sel], xs[sel], 1]
    return float(1.4826 * np.median(np.abs(D - np.median(D))) / math.sqrt(2))


def himmel_vor_filter(hdr, moon, sun, himmel, bw, step):
    """Himmel vor dem Korona-Filter (Skript 1.8 / Tool 2.22, Schalter himmelVorFilter, Standard aus): Himmel je Kanal
    am UNGEFILTERTEN hdr messen (sky_rgb), mit dem Regler skalieren und abziehen, weicher Boden je Kanal
    hs = ½·(x + √(x² + ε²)), ε = 2σ (σ aus himmel_sigma in dieser Auflösung). Glatt und monoton: ≈ x für x ≫ ε, ε/2 bei
    x = 0; ein harter Boden max(x, ε) setzte ≈ 98 % der Himmelspixel auf genau ε (s ≈ 0 außen, Kante im Filter auf ln Y).
    Gleicher Boden je Kanal → neutral, Protuberanzen-Schutz (R/G) unberührt.
    Gibt (hs, sky, eps, sigma) zurück; (hdr, 0, 0, 0), wenn kein Rauschen messbar ist."""
    prof = compute_profile(hdr, moon, sun, bw, step)
    sky = himmel * sky_rgb(hdr, moon, sun, prof, bw, step, oberer_median=True)
    sig = himmel_sigma(hdr, moon, sun, prof, bw, step)
    if not sig > 0:
        return hdr, np.zeros(3), 0.0, 0.0
    eps = 2.0 * sig
    hs = np.empty_like(hdr, dtype=np.float32)
    for ch in range(3):
        x = hdr[..., ch].astype(np.float64) - sky[ch]
        hs[..., ch] = 0.5 * (x + np.sqrt(x * x + eps * eps))
    return hs, sky, eps, sig


def knie_parameter(p, log=print):
    """Lichter-Knie (Skript 1.11 / Tool 2.25): Schalter „knie“, Einsatz „knieK“, Weißpunkt „knieW“ aus dem Tool-JSON.
    Fehlt der Schalter (JSON vor Tool 2.25), ist das Knie aus -> gleiches Bild wie beim damaligen Export. Werte außerhalb
    der Reglerbereiche (0,8–0,98 bzw. 4–30) werden wie im Tool begrenzt und gemeldet."""
    an = bool(p.get('knie', False))
    k = float(p.get('knieK', 0.9)); w = float(p.get('knieW', 14.0))
    k2 = min(max(k, 0.8), 0.98); w2 = min(max(w, 4.0), 30.0)
    if an and (k2 != k or w2 != w):
        log(f'  Lichter-Knie: Werte begrenzt (ab {k:g} -> {k2:g}, Weißpunkt {w:g} -> {w2:g})')
    return an, k2, w2


def gain_lut(prof, alpha, R, bw, sky=0.0, boden=None):
    """Radialausgleich: Verstärkung exp(α·(C(1,25 R) − C(r))), C = ln max(e^P − Himmel, Boden), begrenzt auf ×/÷ 300
    (gainLUT im Tool). Boden = Himmel (Standard) bzw. der schon vor dem Filter abgezogene Himmel (himmelVorFilter, dann
    sky = 0): Wo die Korona schwächer als der Himmel ist, wächst die Verstärkung nicht weiter. Ohne Himmelsabzug
    (sky = 0, boden None) wie bis Skript 1.3."""
    n = len(prof)
    rn = min(n - 1, round(R * 1.25 / bw))
    cap = math.log(300)
    lc = np.log(np.maximum(np.maximum(np.exp(prof) - sky, sky if boden is None else boden), 1e-30))
    return np.exp(np.clip(alpha * (lc[rn] - lc), -cap, cap)).astype(np.float64)


def write_tiff(path, data, desc):
    import tifffile
    tifffile.imwrite(path, data, photometric='rgb', description=desc, software=f'finsternis_voll.py {VERSION}', metadata=None)


def write_preview(path, img16, maxdim=2400):
    H, W, _ = img16.shape
    s = max(1, int(math.ceil(max(H, W) / maxdim)))
    h, w = H // s, W // s
    small = img16[:h * s, :w * s].reshape(h, s, w, s, 3).mean(axis=(1, 3)) / 257
    small = np.clip(small + 0.5, 0, 255).astype(np.uint8)
    raw = b''.join(b'\0' + small[y].tobytes() for y in range(h))
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b'')
    open(path, 'wb').write(png)


# ====================================================================== Kappa-Sigma (v1.9)
KAPPA_BOX = 4  # Radius des Kastens für die σ-Karte in Arbeitspixeln des Tools (Skript: ×F)
KAPPA_VERSATZ = (1.5, 3.0)  # Ring für den additiven Serien-Versatz: (md − R)/R, also 2,5–4 R vom Mondmittelpunkt


def kappa_offsets(ref_B, done, moon, step):
    """Additiver Versatz je Serie gegen die bearbeitete Serie (Luminanz, Median von Y_s − Y_ref im Ring 2,5–4 R).
    Der Himmel ändert sich zwischen den Serien (an C2/C3 stark); ohne Bereinigung würde κσ in der äußeren Korona
    ganze Serien verwerfen. Der Versatz geht nur in die Entscheidung ein, nicht in den Mittelwert."""
    H, W, _ = ref_B.shape
    cx, cy, R, c, sn, iq = moon_args(moon)
    ys, xs = np.mgrid[0:H:step, 0:W:step]
    dx, dy = xs - cx, ys - cy
    u, v = dx * c + dy * sn, (-dx * sn + dy * c) * iq
    d = (np.sqrt(u * u + v * v) - R) / R
    sel = (d >= KAPPA_VERSATZ[0]) & (d <= KAPPA_VERSATZ[1])
    wY = np.array([0.2126, 0.7152, 0.0722], np.float32)
    yr = ref_B[ys[sel], xs[sel]] @ wY
    out = [0.0]
    for dd in done:
        ok = dd['cov'][ys[sel], xs[sel]] > 0
        ys_ = dd['rgb'][ys[sel][ok], xs[sel][ok]] @ wY
        out.append(float(np.median(ys_ - yr[ok])) if ok.sum() >= 100 else 0.0)
    return np.array(out, np.float64)


def box_mean_valid(a, r):
    """Kastenmittel (2r+1)² über die endlichen Werte von a; Rand wie außerhalb = ungültig (gleich im Tool)."""
    from scipy import ndimage
    ok = np.isfinite(a)
    num = ndimage.uniform_filter(np.where(ok, a, 0).astype(np.float64), 2 * r + 1, mode='constant', cval=0.0)
    den = ndimage.uniform_filter(ok.astype(np.float64), 2 * r + 1, mode='constant', cval=0.0)
    with np.errstate(divide='ignore', invalid='ignore'):
        return np.where(den > 1e-9, num / den, np.nan).astype(np.float32)


def kappa_yd(ref_B, done, y0, y1, k):
    """Entscheidungs-Luminanz im Arbeitspixel-Maßstab (kappaArbeitspixel): Y je Quelle (0 = bearbeitete Serie) mit
    einem k×k-Kasten nur über abgedeckte Pixel gemittelt, Zeilen y0…y1 (mit Rand k//2 gelesen). NaN ohne Abdeckung."""
    from scipy import ndimage
    H = ref_B.shape[0]
    h = k // 2
    a, b = max(0, y0 - h), min(H, y1 + h)
    lw = np.array([0.2126, 0.7152, 0.0722], np.float32)
    out = np.empty((len(done) + 1, y1 - y0, ref_B.shape[1]), np.float32)
    for i, src in enumerate([None] + done):
        Y = ((np.asarray(ref_B[a:b]) if src is None else np.asarray(src['rgb'][a:b])) @ lw).astype(np.float64)
        m = np.ones(Y.shape) if src is None else (np.asarray(src['cov'][a:b]) > 0).astype(np.float64)
        num = ndimage.uniform_filter(Y * m, k, mode='nearest')
        den = ndimage.uniform_filter(m, k, mode='nearest')
        with np.errstate(invalid='ignore', divide='ignore'):
            out[i] = np.where(den > 0.5 / (k * k), num / den, np.nan)[y0 - a:y1 - a]   # NaN: Kern entscheidet je Pixel
    return out


def kappa_combine(K, hdr, ref_B, done, moon, p, mcx, mcy, mcr, bh, kap, F):
    """Serien in Zone B per Kappa-Sigma mitteln (blockweise, Serien bleiben im Memmap-Cache). Gibt Protokolldaten zurück.
    kappaArbeitspixel (Skript 1.15, Standard aus): Entscheidung und σ (MAD) auf k×k-Kastenmitteln von Y, k = 2·round(F/2)+1
    ≈ ein Arbeitspixel des Tools. Blockweise aus den Memmaps (Rand k//2), nie für alle Serien in voller Größe.
    Einschränkung: Ein einzelner Ausreißerpixel wird im Kasten auf ≈ 1/k² verdünnt und nicht mehr verworfen; das fängt
    der Hot-Pixel-Filter je Bild (kosmische Treffer sind bei ≤ 1/4 s selten). Je Ausgabepixel streut das Rauschen ≈ F-mal stärker als in der Vorschau, flächiges
    Streulicht nicht; ohne Kasten verwirft der Export darum weniger davon als die Vorschau zeigt (Simulation an
    9380/87/9401/15/78: Serie 18 37 % je Pixel, 74 % mit Kasten, Tool 73 %; Streulicht-Rest p95 2,4 → 0,9 %)."""
    H, W, _ = hdr.shape
    t0 = time.time()
    cx, cy, R, c, sn, iq = moon_args(moon)
    offs = kappa_offsets(ref_B, done, moon, max(2, int(round(F))))
    use_yd = bool(p.get('kappaArbeitspixel', False))
    kk = 2 * int(round(F / 2)) + 1
    yd0 = np.zeros((1, 1, 1), np.float32)
    sraw = np.full((H, W), np.nan, np.float32)
    for y0 in range(0, H, bh):
        y1 = min(H, y0 + bh)
        ser = np.stack([d['rgb'][y0:y1] for d in done])
        cov = np.stack([d['cov'][y0:y1] for d in done])
        yd = kappa_yd(ref_B, done, y0, y1, kk) if use_yd else yd0
        K.kappa_mad_block(sraw[y0:y1], ref_B[y0:y1], ser, cov, mcx, mcy, mcr, y0, p['d0'], p['d1'], cx, cy, R, c, sn, iq, offs, K.KAPPA_CN, yd, use_yd)
    rbox = max(1, int(round(KAPPA_BOX * F)))
    sig = box_mean_valid(sraw, rbox)
    del sraw
    ns = len(done) + 1
    rej = np.zeros(ns, np.int64)
    tot = np.zeros(ns, np.int64)
    for y0 in range(0, H, bh):
        y1 = min(H, y0 + bh)
        ser = np.stack([d['rgb'][y0:y1] for d in done])
        cov = np.stack([d['cov'][y0:y1] for d in done])
        rj = np.zeros((y1 - y0, ns), np.int64)
        tt = np.zeros((y1 - y0, ns), np.int64)
        yd = kappa_yd(ref_B, done, y0, y1, kk) if use_yd else yd0
        K.kappa_block(hdr[y0:y1], ref_B[y0:y1], ser, cov, mcx, mcy, mcr, y0, p['d0'], p['d1'], cx, cy, R, c, sn, iq, offs, sig[y0:y1], kap, rj, tt, yd, use_yd)
        rej += rj.sum(0)
        tot += tt.sum(0)
    names = ['bearbeitete Serie'] + [d['name'] for d in done]
    frac = [float(rej[i] / tot[i]) if tot[i] else 0.0 for i in range(ns)]
    for i in range(ns):
        hinweis = '  ← auffällig viele' if frac[i] > 0.05 else ''
        log(f'  {names[i]}: Versatz {offs[i]:+.6f}, verworfen {100 * frac[i]:.2f} %{hinweis}')
    log(f'  Kappa-Sigma κ = {kap:g}, σ-Kasten ±{rbox} px' + (f', Entscheidung auf {kk}×{kk}-Kastenmitteln (Arbeitspixel)' if use_yd else '')
        + f': {time.time() - t0:.1f} s')
    zb = np.isfinite(sig)
    return {'kappa': kap, 'kastenRadiusPx': rbox, 'entscheidungKasten': kk if use_yd else 1, 'faktorF': F,
            'sigmaMedian': float(np.median(sig[zb])) if zb.any() else None, 'serien': [{'name': names[i], 'versatzY': float(offs[i]), 'verworfenAnteil': frac[i]} for i in range(ns)]}


# ====================================================================== Hauptprogramm
def main():
    ap = argparse.ArgumentParser(description='Finsternis-Fusion in voller Auflösung (Parameter aus dem Browser-Tool).')
    ap.add_argument('parameter', help='JSON aus dem Tool (oder ein exportiertes TIFF/PNG, das das JSON enthält)')
    ap.add_argument('--ordner', required=True, help='Ordner mit den Original-RAWs (wird rekursiv durchsucht)')
    ap.add_argument('--ausgabe', default='ergebnis', help='Ausgabeordner (Standard: ergebnis)')
    ap.add_argument('--name', default='finsternis', help='Namensanfang der Ausgabedateien')
    ap.add_argument('--aufloesung', choices=['voll', 'halb'], default='voll', help='voll = ganze Sensorauflösung, halb = LibRaw half_size (4× schneller)')
    ap.add_argument('--demosaik', default='AHD', choices=['AHD', 'DCB', 'DHT', 'AAHD', 'VNG', 'PPG', 'LINEAR'], help='Demosaik-Verfahren (nur volle Auflösung)')
    ap.add_argument('--serien', choices=['json', 'alle', 'keine'], default='json',
                    help='json = wie im Tool gewählt, alle = alle Serien (Streulicht-Serien fliegen raus), keine = nur die bearbeitete Serie')
    ap.add_argument('--mittelung', choices=['json', 'mittel', 'median', 'kappa'], default='json',
                    help='Kombination der Serien in Zone B: mittel, median oder kappa (Kappa-Sigma, ab 3 Werten je Pixel)')
    ap.add_argument('--leistung', action='store_true',
                    help='Laufzeit, Speicher, CPU- und GPU-Last je Phase messen → <name>_leistung.json/.md (braucht psutil; GPU über nvidia-smi)')
    ap.add_argument('--kappa', type=float, default=None, help='κ für --mittelung kappa (Standard: JSON parameter.serienKappa, sonst 3)')
    ap.add_argument('--mondkante', type=float, default=1.5, help='Weiche Kante der schwarzen Mondscheibe in Pixeln (Standard 1,5)')
    ap.add_argument('--neu-ausrichten', action='store_true', help='Versätze nicht aus dem JSON übernehmen, sondern neu suchen')
    ap.add_argument('--threads', type=int, default=os.cpu_count() or 4)
    ap.add_argument('--cache', default=None, help='Ordner für Zwischenergebnisse der Serien (Standard: <ausgabe>/cache)')
    ap.add_argument('--kein-linear', action='store_true', help='kein 32-Bit-Float-TIFF schreiben')
    ap.add_argument('--reg-robust', type=float, default=0.0,
                    help='Serien-Registrierung mit abgeschnittenen Quadraten (Grenze in ln-Einheiten, z. B. 0,3); 0 = Varianz wie im Tool')
    ap.add_argument('--flat', nargs='+', default=None, help='Flat-Aufnahme(n), gleiche Optik und Fokussierung (RAW)')
    ap.add_argument('--flat-dark', nargs='+', default=None, help='Darks oder Bias zu den Flats (optional)')
    ap.add_argument('--objektiv', choices=['auto', 'lcp', 'lensfun', 'aus'], default='auto',
                    help='Objektivprofil für Vignettierung und Farbquerfehler: auto = Adobe-LCP (Lightroom-Ordner), sonst Lensfun')
    ap.add_argument('--lcp', default=None, help='Adobe-LCP-Datei des Objektivs (statt automatischer Suche)')
    ap.add_argument('--lensfun', default=None, help='Lensfun-XML (statt des mitgelieferten Auszugs)')
    ap.add_argument('--farbversatz', choices=['auto', 'messen', 'aus'], default='auto',
                    help='Farbversatz Rot/Blau gegen Grün (atmosphärische Dispersion) am Mondrand messen und korrigieren')
    ap.add_argument('--filter', choices=['json', 'aus', 'nrgf', 'fnrgf', 'hochpass'], default='json',
                    help='Korona-Filter vor der Entwicklung (json = wie im Tool gewählt); das lineare 32-Bit-TIFF bleibt ungefiltert')
    ap.add_argument('--filter-staerke', type=float, default=None, help='Stärke des Korona-Filters (0…1, Standard wie im Tool)')
    a = ap.parse_args()
    global LM
    if a.leistung:
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'scripts'))
        import leistung
        LM = leistung.Messung('selbst').start()
        marke('Start, Kerne kompilieren')

    import numba
    numba.set_num_threads(max(1, min(a.threads, numba.config.NUMBA_NUM_THREADS)))
    log(f'finsternis_voll.py {VERSION}, {numba.get_num_threads()} Threads, Kerne kompilieren (beim ersten Mal ≈ 1 min) …')
    import kerne as K

    J = read_params(a.parameter)
    p = dict(J['parameter'])
    q = J.get('quelle', {})
    half = a.aufloesung == 'halb'
    fs = float(q.get('faktorZuQuelle') or 1)
    raw_src = bool(q.get('raw'))
    F = fs * (2 if (raw_src and q.get('halbeGroesse') and not half) else 1)
    if raw_src and not q.get('halbeGroesse') and half:
        F = fs / 2
    log(f'Tool-Version {J.get("version")}, Arbeitsauflösung {J.get("arbeitsaufloesung")}, Faktor Arbeitspixel → Ausgabepixel {F:.4f}')
    # Tool ab 2.33 hält beim Einstellen d1 ≥ d0 + 0,005 R; ältere/handbearbeitete JSON werden unverändert gerechnet
    if p.get('d1', 1) < p.get('d0', 0) + 0.005:
        log(f'  Hinweis: Übergang bis {p["d1"]:g} R ≤ ab {p["d0"]:g} R + 0,005: harter Übergang bei d0 (unverändert gerechnet).')
    to_full = lambda v: (v + 0.5) * F - 0.5
    ansicht = J.get('ansicht', {})
    ellipse = ansicht.get('abplattungErlaubt', True)
    black = ansicht.get('schwarzeMondscheibe', True)
    comb_mode = a.mittelung if a.mittelung != 'json' else ansicht.get('serienModus', 'mean')
    comb_mode = {'mittel': 'mean'}.get(comb_mode, comb_mode)
    if comb_mode not in ('mean', 'median', 'kappa'):
        comb_mode = 'mean'

    # Dateien der bearbeiteten Serie und der übrigen Serien
    bilder = J['bilder']
    serien = J.get('serien') or []
    cur = next((i for i, s in enumerate(serien) if s.get('bearbeitet')), None)
    ed_names = [b['datei'] for b in bilder]
    ed_files = find_files(a.ordner, ed_names)
    others = []
    if serien and a.serien != 'keine':
        use_json = a.serien == 'json'
        for i, s in enumerate(serien):
            if i == cur:
                continue
            if use_json and not (ansicht.get('serienKombiniert') and s.get('verwendet')):
                continue
            if not s.get('dateien'):
                continue
            others.append((i, s))
        if use_json and not ansicht.get('serienKombiniert'):
            log('Im Tool waren die Serien nicht kombiniert: nur die bearbeitete Serie (mit --serien alle alle Serien).')
    color = J.get('farbe') or {'weissabgleich': [1, 1, 1], 'matrix': None}
    color = {'mul': color.get('weissabgleich') or [1, 1, 1], 'M': color.get('matrix')}

    out_dir = a.ausgabe
    os.makedirs(out_dir, exist_ok=True)
    cache = a.cache or os.path.join(out_dir, 'cache')
    flat = None
    korr = None
    if (a.objektiv != 'aus' or a.farbversatz != 'aus') and ed_files and RAWX.search(ed_files[0]):
        import objektiv as O
        korr = ObjektivKorrektur(O.lese_exif(ed_files[0]), half, a.objektiv, a.lcp, a.lensfun, profil_an=a.objektiv != 'aus')
    if a.flat:
        flat = build_flat(a.flat, a.flat_dark, half, a.demosaik, a.threads)
        if korr is not None and a.objektiv != 'aus':
            log('Flat vorhanden: Vignettierung kommt aus dem Flat, aus dem Objektivprofil nur der Farbquerfehler.')
    elif a.objektiv == 'aus':
        log('Ohne Flat und Objektivprofil: Vignettierung bleibt im Bild (zur Bildmitte zentriert, nicht zur Sonne).')
    prot = {'skript': VERSION, 'flat': a.flat or None, 'parameterDatei': os.path.abspath(a.parameter), 'aufloesung': a.aufloesung, 'faktor': F, 'serien': []}

    # ---------------- bearbeitete Serie
    tpl = [{'zoneA': b['zoneA'], 'zoneB': b['zoneB'], 'evc': b.get('evc', 0)} for b in bilder]
    init_shift = None if a.neu_ausrichten else [(b['dx'] * F, b['dy'] * F) for b in bilder]
    jm = J['mond']
    init_moon = {'cx': to_full(jm['cx']), 'cy': to_full(jm['cy']), 'r': jm['r'] * F, 'q': 1 - (jm.get('abplattung') or 0), 'phi': jm.get('grosseAchseGrad') or 0}
    t_over = {b['datei']: b['t'] for b in bilder if b.get('t')}
    # Reihenfolge wie im JSON (nach Belichtung sortiert): Dateiliste in dieser Reihenfolge übergeben
    marke(f'{serien[cur]["name"] if cur is not None else "Serie"}: lesen, ausrichten (bearbeitet)', bilder=len(ed_files))
    s0 = process_series(K, ed_files, p, color, F, half, a.demosaik, a.threads, tpl=tpl, ref=J.get('referenzbild'),
                        init_shift=init_shift, init_moon=init_moon, ellipse=ellipse, t_override=t_over,
                        label=serien[cur]['name'] if cur is not None else 'Serie', flat=flat, korr=korr, farbversatz=a.farbversatz)
    if [f['name'] for f in s0['frames']] != ed_names:
        log('  Hinweis: Reihenfolge nach Belichtung weicht vom JSON ab, Zonen nach Position übernommen.')
    for i, b in enumerate(bilder):
        if init_shift and i < len(s0['shifts']):
            d = math.hypot(s0['shifts'][i][0] - init_shift[i][0], s0['shifts'][i][1] - init_shift[i][1])
            log(f'  {s0["frames"][i]["name"]}: Versatz ({s0["shifts"][i][0]:8.2f}, {s0["shifts"][i][1]:8.2f}) px, Abweichung zum Tool {d:.2f} px')
    marke_extra(mpx=round(s0['H'] * s0['W'] * len(ed_files) / 1e6, 2))
    log('Fusion der bearbeiteten Serie …')
    marke('Fusion bearbeitete Serie', mpx=round(s0['H'] * s0['W'] * len(ed_files) / 1e6, 2))
    ref_out, ref_B, ref_E = merge_series(K, s0, p, want_b=bool(others))
    moon = s0['moon']
    H, W = s0['H'], s0['W']
    prot['serien'].append({'name': serien[cur]['name'] if cur is not None else 'Serie', 'bearbeitet': True,
                           'bilder': [dict(f, dx=s0['shifts'][i][0], dy=s0['shifts'][i][1], belichtungExif=s0['exif'][i], belichtungGemessen=s0['em'][i])
                                      for i, f in enumerate(s0['frames'])], 'mond': moon, 'farbversatz': s0['farbversatz']})
    del s0['al']

    # ---------------- weitere Serien
    done = []
    # Farbversatz einheitlich (Schalter farbvEinheitlich, Standard aus): weitere Serien übernehmen die Messung der
    # bearbeiteten Serie. Die Dispersion ändert sich in den 57 s um ≈ 2 % (≈ 0,04 px), die Einzelmessung streut 0,12–0,3 px;
    # weitere Serien wirken nur in Zone B. Spart die Probe-Dekodierung in voller Auflösung (≈ 6 s je Serie bei halb).
    farbv_einheitlich = bool(p.get('farbvEinheitlich', False))
    s0_disp = s0['farbversatz']
    if others:
        os.makedirs(cache, exist_ok=True)
        sig = max(1.0, F)
        refL = smooth_for_registration(ref_out, sig)
        for (i, s) in others:
            name = s.get('name', f'Serie {i + 1}')
            try:
                files = find_files(a.ordner, s['dateien'])
                jm2 = s.get('mond')
                im = {'cx': to_full(jm2['cx']), 'cy': to_full(jm2['cy']), 'r': jm2['r'] * F, 'q': jm2.get('q', 1), 'phi': jm2.get('phi', 0)} if jm2 else None
                marke(f'{name}: lesen, ausrichten, fusionieren', bilder=len(files), mpx=round(H * W * len(files) / 1e6, 2))
                si = process_series(K, files, p, color, F, half, a.demosaik, a.threads, tpl=tpl, init_moon=im, ellipse=ellipse, label=name,
                                    flat=flat, korr=korr, farbversatz=a.farbversatz,
                                    disp_fest=('fest', s0_disp) if farbv_einheitlich else None)
                hd, _, emax = merge_series(K, si, p, False)
                hd *= emax / ref_E
                del si['al']
                log(f'{name}: an der Korona registrieren …')
                marke(f'{name}: registrieren, verschieben', mpx=round(H * W / 1e6, 2))
                Lb = smooth_for_registration(hd, sig)
                ini = None
                if s.get('drehungGrad') is not None and s.get('versatz') and not a.neu_ausrichten:
                    ini = (s['drehungGrad'] * DEG, s['versatz'][0] * F, s['versatz'][1] * F)
                reg = register_series(K, refL, moon, Lb, si['moon'], F, ini, trunc=a.reg_robust)
                del Lb
                if reg is None:
                    log(f'  {name}: Registrierung fehlgeschlagen, wird ausgelassen')
                    continue
                log(f'  Drehung {reg["th"] / DEG:.4f}°, Versatz ({reg["tx"]:.2f}, {reg["ty"]:.2f}) px, Helligkeit ×{reg["k"]:.4f}')
                ab = abweichung_tool(s, reg, si['moon'], F, to_full)
                if ab:
                    log(f'  Abweichung zum Tool: Drehung {ab["drehungGrad"]:+.3f}°, Versatz ({ab["versatzArbeitspx"][0]:+.2f}, '
                        f'{ab["versatzArbeitspx"][1]:+.2f}) Arbeitspx' + (', Helligkeit %+.2f %%' % (100 * ab['helligkeitRel']) if 'helligkeitRel' in ab else '')
                        + ('  ← Vorschau weicht ab' if ab['vorschauWeichtAb'] else ''))
                pl = plausi_serie(reg['th'] / DEG, reg['k'])
                if pl:
                    log(f'  {name}: auffällig ({", ".join(pl)}), besser abwählen')
                rgbm = np.lib.format.open_memmap(os.path.join(cache, f'serie{i + 1}_rgb.npy'), 'w+', np.float32, (H, W, 3))
                covm = np.lib.format.open_memmap(os.path.join(cache, f'serie{i + 1}_cov.npy'), 'w+', np.uint8, (H, W))
                cx, cy = reg['c']
                K.warp_series(hd, reg['th'], reg['tx'], reg['ty'], reg['k'], cx, cy, rgbm, covm)
                del hd
                mm = si['moon']
                u, v = mm['cx'] - cx - reg['tx'], mm['cy'] - cy - reg['ty']
                ct, sn = math.cos(reg['th']), math.sin(reg['th'])
                mc = {'cx': ct * u + sn * v + cx, 'cy': -sn * u + ct * v + cy, 'r': mm['r']}
                done.append({'i': i, 'name': name, 'rgb': rgbm, 'cov': covm, 'mc': mc, 'json': s})
                prot['serien'].append({'name': name, 'bilder': [dict(f, dx=si['shifts'][j][0], dy=si['shifts'][j][1], belichtungGemessen=si['em'][j])
                                                                 for j, f in enumerate(si['frames'])], 'mond': mm, 'farbversatz': si['farbversatz'],
                                       'drehungGrad': reg['th'] / DEG, 'versatz': [reg['tx'], reg['ty']], 'helligkeit': reg['k'],
                                       'abweichungTool': ab, 'hinweis': pl})
            except (RuntimeError, SystemExit) as e:
                log(f'  {name}: {e} – wird ausgelassen')
        # Streulicht-Prüfung
        marke('Streulicht-Prüfung')
        if done:
            stp = max(2, int(round(F)))
            L = [sector_log(ref_out, moon, None, stp)] + [sector_log(d['rgb'], moon, d['cov'], stp) for d in done]
            med = np.nanmedian(np.array(L), axis=0)
            keep = []
            for j, d in enumerate(done):
                dev = L[j + 1] - med
                dev = dev[np.isfinite(dev)]
                gl = float(np.max(dev - np.median(dev))) if len(dev) >= 8 else 0.0
                d['glare'] = gl
                if gl > 0.35:
                    if a.serien == 'alle':
                        log(f'  {d["name"]}: Streulicht am Rand (Diamantring?), wird nicht gemittelt')
                        continue
                    log(f'  {d["name"]}: Streulicht am Rand (Diamantring?) – im Tool gewählt, bleibt drin')
                keep.append(d)
            done = keep

    # ---------------- Serien mitteln
    hdr = ref_out
    if done:
        marke(f'Serien mitteln ({comb_mode})', serien=len(done) + 1, mpx=round(H * W * (len(done) + 1) / 1e6, 2))
        mname = {'median': 'Median', 'kappa': 'Kappa-Sigma'}.get(comb_mode, 'Mittelwert')
        log(f'{len(done)} weitere Serie(n) in Zone B mitteln ({mname}) …')
        cx, cy, R, c, sn, iq = moon_args(moon)
        mcx = np.array([d['mc']['cx'] for d in done])
        mcy = np.array([d['mc']['cy'] for d in done])
        mcr = np.array([d['mc']['r'] for d in done])
        bh = max(64, int(2e8 // (W * 3 * 4 * (len(done) + 2))))
        if comb_mode == 'kappa':
            kap = float(a.kappa if a.kappa is not None else (p.get('serienKappa') or 3.0))
            prot['kappa'] = kappa_combine(K, hdr, ref_B, done, moon, p, mcx, mcy, mcr, bh, kap, F)
            for ks in prot['kappa']['serien'][1:]:
                pl = plausi_serie(verworfen=ks['verworfenAnteil'])
                if pl:
                    log(f'  {ks["name"]}: auffällig ({", ".join(pl)}), besser abwählen')
                    for ps in prot['serien']:
                        if ps['name'] == ks['name']:
                            ps['hinweis'] = (ps.get('hinweis') or []) + pl
        else:
            for y0 in range(0, H, bh):
                y1 = min(H, y0 + bh)
                ser = np.stack([d['rgb'][y0:y1] for d in done])
                cov = np.stack([d['cov'][y0:y1] for d in done])
                K.combine_block(hdr[y0:y1], ref_B[y0:y1], ser, cov, mcx, mcy, mcr, y0, p['d0'], p['d1'], cx, cy, R, c, sn, iq, comb_mode == 'median')
    ref_B = None

    # ---------------- Entwicklung
    log('Entwicklung …')
    marke('Entwicklung (Himmel, Filter, Tonwerte)', mpx=round(H * W / 1e6, 2))
    sd = J.get('sonnenmitte') or {'dx': 0, 'dy': 0}
    sun = (moon['cx'] + sd['dx'] * F, moon['cy'] + sd['dy'] * F)
    bw = 1.5 * F
    import korona_filter as KF
    import prot_struktur as PS
    # Im Tool-JSON flach unter parameter: filterArt, filterStaerke, filterOrdnung, filterDetail
    filt = dict(KF.STANDARD)
    for k, j in (('art', 'filterArt'), ('staerke', 'filterStaerke'), ('ordnung', 'filterOrdnung'), ('detail', 'filterDetail'), ('protSchutz', 'protSchutz')):
        if p.get(j) is not None:
            filt[k] = p[j]
    filt['mondSchwarz'] = bool(black)
    if a.filter != 'json':
        filt['art'] = a.filter
    if a.filter_staerke is not None:
        filt['staerke'] = a.filter_staerke
    dev = hdr
    step = max(1, int(round(F / 2)))
    vor = None  # Himmel vor dem Filter: nur mit aktivem Filter und Regler > 0, sonst Weg wie bis 1.7 (pixelgleich)
    if bool(p.get('himmelVorFilter', False)) and filt['art'] in ('nrgf', 'fnrgf', 'hochpass') and filt['staerke'] > 0 and p.get('himmel', 0.0) > 0:
        hs, sky_v, eps, sig = himmel_vor_filter(hdr, moon, sun, p['himmel'], bw, step)
        if sig > 0:
            dev, vor = hs, {'himmel': [float(v) for v in sky_v], 'sigma': sig, 'eps': eps, 'sigmaR100': sig * moon['r'] / 100}
            log(f'  Himmel vor dem Filter: {np.round(sky_v, 6)}, σ {sig:.3g}, ε {eps:.3g}')
        else:
            log('  Himmel vor dem Filter: Rauschen nicht messbar, Abzug nach dem Filter wie bisher.')
    if filt['art'] != 'aus':
        t_f = time.time()
        dev = KF.korona_filter(dev, moon, sun, filt, log)
        hs = None  # Kopie mit Himmelsabzug nicht länger halten (≈ 12 Byte je Pixel)
        log(f'  Korona-Filter {filt["art"].upper()} (Stärke {filt["staerke"]:g}'
            + (f', Ordnung {filt["ordnung"]}' if filt['art'] == 'fnrgf' else '')
            + (f', Detail {filt["detail"]:g}' if filt['art'] == 'hochpass' else '') + (', Protuberanzen geschützt' if filt.get('protSchutz', True) else '') + f'): {time.time() - t_f:.1f} s')
    prot['koronaFilter'] = filt
    prof = compute_profile(dev, moon, sun, bw, step)
    Yh = lambda v: float(0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2])
    if vor is None:
        sky = p.get('himmel', 0.0) * sky_rgb(dev, moon, sun, prof, bw, step)  # ältere JSON ohne „himmel“: kein Abzug
        gl = gain_lut(prof, p['alpha'], moon['r'], bw, Yh(sky))
    else:
        sky = np.zeros(3)  # schon vor dem Filter abgezogen
        gl = gain_lut(prof, p['alpha'], moon['r'], bw, 0.0, Yh(vor['himmel']))
        prot['himmelVorFilter'] = vor
    out16 = np.empty((H, W, 3), np.uint16)
    cx, cy, R, c, sn, iq = moon_args(moon)
    knie, knie_k, knie_w = knie_parameter(p, log)
    st_an, st_a, st_h = PS.struktur_parameter(p, log)
    if st_an and not knie:
        log('  Protuberanzen-Struktur: wirkt nur mit Lichter-Knie (knie aus), übersprungen.')
    if st_an and knie and moon.get('r'):
        t_s = time.time()
        lx0, ly0, st_m, st_S = PS.struktur_karte(dev, hdr, sky, cx, cy, R, c, sn, iq)
        lf = PS.log_faktor(st_m, st_S, st_a, st_h)
        n_m = int((st_m > 0).sum())
        log(f'  Protuberanzen-Struktur: Stärke {st_a:g}, Luft {st_h:g}, Maske {n_m} px, {time.time() - t_s:.1f} s')
        K.tone(dev, 2.0 ** p['ev'], p['bp'], p['ks'], p['gam'], p['sat'], gl, 1 / bw, sun[0], sun[1], cx, cy, R, a.mondkante,
               black, c, sn, iq, out16, sky, knie, knie_k, knie_w, lf, lx0, ly0)
        prot['struktur'] = {'an': True, 'staerke': st_a, 'luft': st_h, 'maskePixel': n_m,
                            'sigmaR': PS.SIGMA_R, 'randR': PS.RAND_R, 'federR': PS.FEDER_R, 'kasten': [lx0, ly0] + list(st_m.shape[::-1])}
        lf = st_m = st_S = None
    else:
        K.tone(dev, 2.0 ** p['ev'], p['bp'], p['ks'], p['gam'], p['sat'], gl, 1 / bw, sun[0], sun[1], cx, cy, R, a.mondkante,
               black, c, sn, iq, out16, sky, knie, knie_k, knie_w)
        prot['struktur'] = {'an': False}
    prot['knie'] = {'an': knie, 'k': knie_k, 'weiss': knie_w}
    prot['himmel'] = [float(v) for v in sky]

    info = {'skript': f'finsternis_voll.py {VERSION}', 'aufloesung': [W, H], 'faktor': F, 'mond': {k: moon[k] for k in ('cx', 'cy', 'r', 'q', 'phi')},
            'sonnenmitte': sun, 'serienGemittelt': [d['name'] for d in done], 'mittelung': comb_mode, 'koronaFilter': filt, 'tool': {k: J.get(k) for k in ('version', 'parameter', 'farbe')}}
    desc = json.dumps(info, ensure_ascii=True)
    base = os.path.join(out_dir, a.name)
    log(f'Schreibe {base}_16bit.tif …')
    marke('Dateien schreiben')
    write_tiff(base + '_16bit.tif', out16, desc)
    write_preview(base + '_vorschau.png', out16)
    dev = None
    if not a.kein_linear:
        log(f'Schreibe {base}_linear32.tif …')
        write_tiff(base + '_linear32.tif', hdr, desc)
    if korr is not None and korr.info:
        prot['objektivprofil'] = korr.info
    prot['ergebnis'] = info
    prot['laufzeitSekunden'] = round(time.time() - T0, 1)
    with open(base + '_protokoll.json', 'w', encoding='utf-8') as f:
        json.dump(prot, f, ensure_ascii=False, indent=1, default=lambda o: o.tolist() if hasattr(o, 'tolist') else str(o))
    for d in done:
        for k in ('rgb', 'cov'):
            fn = d[k].filename
            d[k] = None
            try:
                os.remove(fn)
            except OSError:
                pass
    if LM is not None:
        LM.konfiguration = {'aufloesung': f'{W}×{H}', 'modus': a.aufloesung, 'serien': len(done) + 1, 'mittelung': comb_mode,
                            'bilderJeSerie': len(ed_files), 'threads': a.threads, 'skript': VERSION}
        LM.stopp()
        pj, pm = LM.schreiben(out_dir, a.name)
        log(f'Leistung: {os.path.basename(pm)}')
    log(f'Fertig in {time.time() - T0:.0f} s.')


if __name__ == '__main__':
    # Ausgabe enthält ≈, σ, ° usw.; unter Windows (cp1252, v. a. bei Umleitung in eine Datei) sonst UnicodeEncodeError
    for _s in (sys.stdout, sys.stderr):
        if hasattr(_s, 'reconfigure'):
            _s.reconfigure(encoding='utf-8', errors='replace')
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
