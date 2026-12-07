"""Objektivkorrektur ohne Flat: Vignettierung und Farbquerfehler (TCA) aus einem Objektivprofil.

Profilquellen, in dieser Reihenfolge:
1. Adobe-LCP (``--lcp DATEI`` oder automatisch aus den Lightroom/Camera-Raw-Profilordnern),
2. Lensfun-XML (``--lensfun DATEI`` oder die mitgelieferte Datei ``objektive/lensfun_auszug.xml``).

Beide Quellen werden auf ein gemeinsames Modell abgebildet (alle Längen in Ausgabepixeln):

    xn = (x − x0) / fx,  yn = (y − y0) / fy,  r² = xn² + yn²

- Vignettierung: beobachtet = ideal · V(r),  V = 1 + k1·r² + k2·r⁴ + k3·r⁶.  Korrektur: Bild / V.
- Farbquerfehler: Rot (bzw. Blau) ist gegenüber Grün radial skaliert. Das korrigierte Rot an der Stelle x
  wird im Originalbild an  x0 + (x − x0)·s(r)  gelesen, mit  s = a0 + a1·r + a2·r² + a3·r⁴ + a4·r⁶
  (r aus den Grün-Koordinaten). Grün bleibt, wie es ist.

Lensfun (libs/lensfun/modifier.cpp, mod-color.cpp, mod-subpix.cpp, Version 0.3.95):
- Vignettierung „pa“: r = 1 in der Bildecke des Kalibriersensors → Normierung = halbe Diagonale des
  Kalibriersensors in mm (43,27 mm / Cropfaktor_kal / 2), umgerechnet über unseren Pixelabstand.
- TCA „poly3“: r = 1 bei halber kurzer Seite des Kalibriersensors (Hugin-Konvention,
  43,27 / Crop_kal / hypot(Seitenverhältnis, 1) / 2 mm);  s = v + c·r + b·r².
- Mitte: Pixelmitte ((W−1)/2, (H−1)/2).
Adobe LCP (Adobe Camera Model; Umsetzung wie RawTherapee rtengine/lcp.cc):
- x0 = ImageXCenter · W,  fx = FocalLengthX · max(W, H)  (für Sensoren anderer Größe über mm umgerechnet),
- Vignettierung wie oben mit VignetteModelParam1…3,
- TCA: s = ScaleFactor · (1 + k1·r² + k2·r⁴ + k3·r⁶) aus ChromaticRedGreenModel / ChromaticBlueGreenModel.
- ApertureValue ist APEX (Av = 2·log2 Blende), FocusDistance in m.

Zwischen Profileinträgen wird linear interpoliert: Brennweite linear, Blende linear in Av,
bei der Entfernung gilt der größte Wert (Unendlich). Distortion wird bewusst nicht korrigiert: Sie
verschiebt alle Kanäle gleich und stört weder die Fusion noch die Registrierung der Serien.
"""
import math
import os
import re
import struct
import xml.etree.ElementTree as ET

import numpy as np

DIAG_KB = math.hypot(36.0, 24.0)          # Kleinbild-Diagonale in mm (Cropfaktor 1)
HIER = os.path.dirname(os.path.abspath(__file__))
LENSFUN_AUSZUG = os.path.join(HIER, 'objektive', 'lensfun_auszug.xml')


# ====================================================================== EXIF
def _tiff_ifd(d, base, off, le):
    """Ein IFD eines TIFF-Blocks lesen → {tag: (typ, anzahl, rohwert/offset-bytes)}."""
    E = '<' if le else '>'
    n = struct.unpack(E + 'H', d[base + off:base + off + 2])[0]
    out = {}
    for k in range(n):
        p = base + off + 2 + 12 * k
        tag, typ, cnt = struct.unpack(E + 'HHI', d[p:p + 8])
        out[tag] = (typ, cnt, d[p + 8:p + 12])
    return out


def _tiff_val(d, base, le, ent):
    E = '<' if le else '>'
    typ, cnt, raw = ent
    size = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}.get(typ, 1) * cnt
    buf = raw[:size] if size <= 4 else d[base + struct.unpack(E + 'I', raw)[0]:][:size]
    if typ == 2:
        return buf.split(b'\0')[0].decode('latin-1').strip()
    if typ in (5, 10):
        f = 'I' if typ == 5 else 'i'
        v = [a / b if b else 0.0 for a, b in zip(*[iter(struct.unpack(E + f * (2 * cnt), buf))] * 2)]
        return v[0] if cnt == 1 else v
    if typ == 3:
        v = struct.unpack(E + 'H' * cnt, buf)
        return v[0] if cnt == 1 else v
    if typ == 4:
        v = struct.unpack(E + 'I' * cnt, buf)
        return v[0] if cnt == 1 else v
    return buf


def _tiff_tags(d, base):
    le = d[base:base + 2] == b'II'
    E = '<' if le else '>'
    off = struct.unpack(E + 'I', d[base + 4:base + 8])[0]
    ifd = _tiff_ifd(d, base, off, le)
    tags = {t: _tiff_val(d, base, le, e) for t, e in ifd.items() if e[0] in (2, 3, 4, 5, 10)}
    if 0x8769 in tags:  # Exif-IFD
        ex = _tiff_ifd(d, base, tags[0x8769], le)
        tags.update({t: _tiff_val(d, base, le, e) for t, e in ex.items() if e[0] in (2, 3, 4, 5, 10)})
    return tags


def lese_exif(path):
    """Objektiv, Brennweite, Blende und Pixelabstand aus CR3 (Boxen CMT1/CMT2) oder TIFF-basierten RAWs.

    Rückgabe: dict(kamera, objektiv, brennweite [mm], blende, pixel_mm) – fehlende Werte sind None."""
    with open(path, 'rb') as f:
        d = f.read(4 << 20)
    tags = {}
    if d[4:8] == b'ftyp':                       # CR3 (ISO-BMFF): CMT1 = IFD0, CMT2 = Exif-IFD
        for box in (b'CMT1', b'CMT2'):
            i = d.find(box)
            if i > 4 and d[i + 4:i + 6] in (b'II', b'MM'):
                try:
                    tags.update(_tiff_tags(d, i + 4))
                except Exception:
                    pass
    elif d[:2] in (b'II', b'MM'):
        try:
            tags = _tiff_tags(d, 0)
        except Exception:
            tags = {}
    res_x, unit = tags.get(0xA20E), tags.get(0xA210, 2)
    pix = None
    if isinstance(res_x, float) and res_x > 0:
        pix = {2: 25.4, 3: 10.0, 4: 1.0}.get(unit, 25.4) / res_x
    return {'kamera': tags.get(0x0110), 'objektiv': tags.get(0xA434), 'brennweite': tags.get(0x920A),
            'blende': tags.get(0x829D), 'pixel_mm': pix}


def _norm_name(s):
    s = (s or '').lower().replace('canon', '').replace('mm', '')
    return re.sub(r'[^0-9a-z./-]', '', s)


# ====================================================================== Lensfun
def lade_lensfun(path, objektiv):
    """Alle <lens>-Einträge, deren Modell zum EXIF-Namen passt. Rückgabe: Liste von Kalibrierungen
    dict(art='vign'|'tca', focal, aperture, distance, crop, aspect, werte)."""
    root = ET.parse(path).getroot()
    want = _norm_name(objektiv)
    out = []
    for lens in root.iter('lens'):
        names = [_norm_name(m.text) for m in lens.findall('model')]
        if not want or not any(n == want or n.endswith(want) or want.endswith(n) for n in names):
            continue
        crop = float(lens.findtext('cropfactor') or 1)
        asp = lens.findtext('aspect-ratio')
        aspect = 1.5
        if asp:
            a, _, b = asp.partition(':')
            aspect = float(a) / float(b) if b else float(a)
        cal = lens.find('calibration')
        if cal is None:
            continue
        for e in cal:
            m = e.get('model')
            if e.tag == 'vignetting' and m == 'pa':
                out.append(dict(art='vign', focal=float(e.get('focal')), aperture=float(e.get('aperture')),
                                distance=float(e.get('distance', 1000)), crop=crop, aspect=aspect,
                                werte=[float(e.get(k, 0)) for k in ('k1', 'k2', 'k3')]))
            elif e.tag == 'tca' and m in ('poly3', 'linear'):
                if m == 'linear':
                    w = [float(e.get('kr', 1)), 0, 0, float(e.get('kb', 1)), 0, 0]
                else:
                    w = [float(e.get(k, d)) for k, d in (('vr', 1), ('cr', 0), ('br', 0), ('vb', 1), ('cb', 0), ('bb', 0))]
                out.append(dict(art='tca', focal=float(e.get('focal')), crop=crop, aspect=aspect, werte=w))
    return out


# ====================================================================== Adobe LCP
_CAM = '{http://ns.adobe.com/photoshop/1.0/camera-profile}'
_RDF = '{http://www.w3.org/1999/02/22-rdf-syntax-ns#}'


def _feld(el, name, default=None):
    """Wert als Attribut (LCP-Varianten 2/3) oder als Kindelement (Variante 1)."""
    if el is None:
        return default
    v = el.get(_CAM + name)
    if v is None:
        c = el.find(_CAM + name)
        v = c.text if c is not None else None
    return default if v is None else v


def _desc(el):
    """<stCamera:XxxModel> trägt die Daten entweder selbst oder in einem <rdf:Description>."""
    if el is None:
        return None
    d = el.find(_RDF + 'Description')
    return d if d is not None else el


def lade_lcp(path):
    """Adobe-LCP lesen. Rückgabe: (info, Liste von Einträgen). Ein Eintrag: dict(focal, av, distance,
    persp=dict(x0n, y0n, fxn, fyn), vign=[a1,a2,a3] | None, rg/bg=dict(scale, k=[k1,k2,k3], persp) | None)."""
    root = ET.parse(path).getroot()
    entries = []
    info = {}
    for li in root.iter(_RDF + 'li'):
        e = _desc(li)
        if _feld(e, 'FocalLength') is None:
            continue
        pm = _desc(e.find(_CAM + 'PerspectiveModel'))
        if pm is None:
            continue

        def persp(m, base=None):
            b = base or {}
            return dict(x0n=float(_feld(m, 'ImageXCenter', b.get('x0n', 0.5))),
                        y0n=float(_feld(m, 'ImageYCenter', b.get('y0n', 0.5))),
                        fxn=float(_feld(m, 'FocalLengthX', b.get('fxn', -1))),
                        fyn=float(_feld(m, 'FocalLengthY', _feld(m, 'FocalLengthX', b.get('fyn', -1)))))
        P = persp(pm)
        ent = dict(focal=float(_feld(e, 'FocalLength')), av=float(_feld(e, 'ApertureValue', 'nan')),
                   distance=float(_feld(e, 'FocusDistance', 'nan')), persp=P, vign=None, rg=None, bg=None)
        vm = _desc(pm.find(_CAM + 'VignetteModel'))
        if vm is not None:
            ent['vign'] = [float(_feld(vm, f'VignetteModelParam{i}', 0)) for i in (1, 2, 3)]
            ent['vign_persp'] = persp(vm, P)
        for key, tag in (('rg', 'ChromaticRedGreenModel'), ('bg', 'ChromaticBlueGreenModel')):
            cm = _desc(pm.find(_CAM + tag))
            if cm is not None:
                ent[key] = dict(scale=float(_feld(cm, 'ScaleFactor', 1)),
                                k=[float(_feld(cm, f'RadialDistortParam{i}', 0)) for i in (1, 2, 3)],
                                persp=persp(cm, P))
        if not info:
            info = dict(objektiv=_feld(e, 'LensPrettyName') or _feld(e, 'Lens'), kamera=_feld(e, 'Model'),
                        crop=float(_feld(e, 'SensorFormatFactor', 'nan')),
                        raw=str(_feld(e, 'CameraRawProfile', 'True')).lower() != 'false')
        entries.append(ent)
    return info, entries


def finde_lcp(objektiv, extra_dirs=()):
    """LCP-Datei zum Objektivnamen in den üblichen Adobe-Profilordnern suchen (Windows/macOS)."""
    dirs = list(extra_dirs)
    for env in ('PROGRAMDATA', 'APPDATA'):
        if os.environ.get(env):
            dirs.append(os.path.join(os.environ[env], 'Adobe', 'CameraRaw', 'LensProfiles', '1.0'))
    dirs += ['/Library/Application Support/Adobe/CameraRaw/LensProfiles/1.0',
             os.path.expanduser('~/Library/Application Support/Adobe/CameraRaw/LensProfiles/1.0')]
    want = _norm_name(objektiv)
    if not want:
        return None
    best = None
    for d in dirs:
        if not os.path.isdir(d):
            continue
        for wurzel, _, dateien in os.walk(d):
            for n in dateien:
                if not n.lower().endswith('.lcp'):
                    continue
                stem = _norm_name(os.path.splitext(n)[0].split('(')[0])
                # Adobe schreibt „f4-5.6“ statt „f/4-5.6“
                if stem.replace('/', '') == want.replace('/', '') or want.replace('/', '') in stem.replace('/', ''):
                    p = os.path.join(wurzel, n)
                    raw = 'raw' in n.lower()
                    if best is None or (raw and not best[1]):
                        best = (p, raw)
    return best[0] if best else None


# ====================================================================== Interpolation
def _lerp_list(a, b, t):
    return [x + (y - x) * t for x, y in zip(a, b)]


def _bracket(vals, v):
    """Nachbarn in einer sortierten Liste und Gewicht für lineare Interpolation (außerhalb: Randwert)."""
    vals = sorted(set(vals))
    if v <= vals[0]:
        return vals[0], vals[0], 0.0
    if v >= vals[-1]:
        return vals[-1], vals[-1], 0.0
    for a, b in zip(vals, vals[1:]):
        if a <= v <= b:
            return a, b, (v - a) / (b - a) if b > a else 0.0
    return vals[-1], vals[-1], 0.0


def _interp(items, focal, av=None):
    """items: Liste (focal, av|None, werte). Erst je Brennweite in Av, dann in der Brennweite linear."""
    f0, f1, tf = _bracket([i[0] for i in items], focal)

    def at_focal(f):
        sel = [i for i in items if i[0] == f]
        if av is None or sel[0][1] is None:
            return sel[0][2]
        a0, a1, ta = _bracket([i[1] for i in sel], av)
        w0 = next(i[2] for i in sel if i[1] == a0)
        w1 = next(i[2] for i in sel if i[1] == a1)
        return _lerp_list(w0, w1, ta)
    return _lerp_list(at_focal(f0), at_focal(f1), tf), (f0, f1)


# ====================================================================== Modell aufbauen
def profil(exif, W, H, half, lcp=None, lensfun=None, quelle='auto', flip=0):
    """Korrekturmodell für ein Bild der Größe W×H (Ausgabepixel; half = LibRaw-Halbgröße).

    Rückgabe: dict(quelle, objektiv, vign=dict(x0,y0,fx,fy,k) | None, tca=dict(x0,y0,fx,fy,rot,blau) | None,
    hinweis) oder None, wenn kein passendes Profil da ist. rot/blau: Koeffizienten a0…a4 von s(r)."""
    focal, N = exif.get('brennweite'), exif.get('blende')
    if not (focal and N):
        return None
    av = 2 * math.log2(N)
    # Pixelabstand in mm, bezogen auf die Ausgabepixel (Halbgröße: doppelt so groß)
    pix = exif.get('pixel_mm')
    if not pix:
        return None
    pix *= 2 if half else 1
    cx, cy = (W - 1) / 2, (H - 1) / 2
    out = dict(quelle=None, objektiv=exif.get('objektiv'), brennweite=focal, blende=N, vign=None, tca=None, hinweis=[])

    if quelle in ('auto', 'lcp'):
        path = lcp or (finde_lcp(exif.get('objektiv')) if quelle == 'auto' else None)
        if path and os.path.isfile(path):
            info, ents = lade_lcp(path)
            if ents:
                out['quelle'] = 'Adobe LCP: ' + os.path.basename(path)
                # Normierung: FocalLengthX ist in Einheiten von max(B, H) des Kalibrierbilds. Kalibriersensor-
                # größe aus SensorFormatFactor; fehlt er, wird unser Sensor angenommen (Profil für diese Kamera).
                crop_k = info.get('crop')
                our_long = max(W, H) * pix
                long_k = our_long if not (crop_k and crop_k > 0) else DIAG_KB / crop_k * 3 / math.hypot(3, 2)
                if crop_k and crop_k > 0 and abs(long_k / our_long - 1) > 0.02:
                    out['hinweis'].append(f'LCP für Cropfaktor {crop_k:g}, auf diesen Sensor umgerechnet')

                def geo(P):
                    # Adobe-Modell (wie RawTherapee lcp.cc, prepareParams): Brennweite in Einheiten von
                    # Dmax = max(B, H), die optische Mitte aber getrennt auf Breite bzw. Höhe bezogen:
                    # x0 = ImageXCenter·B, y0 = ImageYCenter·H. Das Kalibrierbild hat dasselbe
                    # Seitenverhältnis wie unser Bild (Profil für diesen Sensortyp bzw. dieses Format).
                    # Die Werte gelten für den Sensor im Querformat; bei flip 3/5/6 (LibRaw flip_index:
                    # 4 = Zeile/Spalte tauschen, 2 = Zeile spiegeln, 1 = Spalte spiegeln) mitdrehen.
                    fxn = P['fxn'] if P['fxn'] > 0 else focal / long_k
                    fyn = P['fyn'] if P['fyn'] > 0 else fxn
                    s = long_k / pix                     # Dmax des Kalibrierbilds in unseren Pixeln
                    Ws, Hs = (H, W) if flip in (5, 6) else (W, H)
                    ox, oy = (P['x0n'] - 0.5) * s * Ws / max(W, H), (P['y0n'] - 0.5) * s * Hs / max(W, H)
                    fx, fy = fxn * s, fyn * s
                    ox, oy, fx, fy = {3: (-ox, -oy, fx, fy), 6: (-oy, ox, fy, fx), 5: (oy, -ox, fy, fx)}.get(flip, (ox, oy, fx, fy))
                    return dict(x0=cx + ox, y0=cy + oy, fx=fx, fy=fy)
                vs = [e for e in ents if e['vign'] is not None and not math.isnan(e['av'])]
                if vs:
                    dmax = {}
                    for e in vs:
                        k = (e['focal'], e['av'])
                        if k not in dmax or (e['distance'] if not math.isnan(e['distance']) else 1e9) > dmax[k][0]:
                            dmax[k] = ((e['distance'] if not math.isnan(e['distance']) else 1e9), e)
                    items = [(f, a, e['vign'] + [geo(e['vign_persp'])[q] for q in ('fx', 'fy', 'x0', 'y0')])
                             for (f, a), (_, e) in dmax.items()]
                    w, fs = _interp(items, focal, av)
                    out['vign'] = dict(k=w[:3], fx=w[3], fy=w[4], x0=w[5], y0=w[6])
                cs = [e for e in ents if e['rg'] is not None and e['bg'] is not None]
                if cs:
                    best = {}
                    for e in cs:   # je Brennweite: größte Entfernung, Blende nahe 8 (wie lensfun-convert-lcp)
                        dist = e['distance'] if not math.isnan(e['distance']) else 1e9
                        key = (dist, -abs((e['av'] if not math.isnan(e['av']) else 6) - av))
                        if e['focal'] not in best or key > best[e['focal']][0]:
                            best[e['focal']] = (key, e)
                    items = []
                    for f, (_, e) in best.items():
                        g = geo(e['rg']['persp'])
                        r, b = e['rg'], e['bg']
                        items.append((f, None, [r['scale'], 0, r['scale'] * r['k'][0], r['scale'] * r['k'][1], r['scale'] * r['k'][2],
                                                b['scale'], 0, b['scale'] * b['k'][0], b['scale'] * b['k'][1], b['scale'] * b['k'][2],
                                                g['fx'], g['fy'], g['x0'], g['y0']]))
                    w, fs = _interp(items, focal)
                    out['tca'] = dict(rot=w[0:5], blau=w[5:10], fx=w[10], fy=w[11], x0=w[12], y0=w[13])
                if out['vign'] or out['tca']:
                    return out

    if quelle in ('auto', 'lensfun'):
        path = lensfun or LENSFUN_AUSZUG
        if os.path.isfile(path):
            cal = lade_lensfun(path, exif.get('objektiv'))
            if cal:
                out['quelle'] = 'Lensfun: ' + os.path.basename(path)
                vs = [c for c in cal if c['art'] == 'vign']
                if vs:
                    # größte Entfernung je (Brennweite, Blende); Normierung r = 1 in der Ecke des Kalibriersensors
                    dmax = {}
                    for c in vs:
                        k = (c['focal'], 2 * math.log2(c['aperture']))
                        if k not in dmax or c['distance'] > dmax[k]['distance']:
                            dmax[k] = c
                    items = [(f, a, c['werte'] + [DIAG_KB / c['crop'] / 2]) for (f, a), c in dmax.items()]
                    w, fs = _interp(items, focal, av)
                    rn = w[3] / pix
                    out['vign'] = dict(k=w[:3], fx=rn, fy=rn, x0=cx, y0=cy)
                ts = [c for c in cal if c['art'] == 'tca']
                if ts:
                    items = [(c['focal'], None, c['werte'] + [DIAG_KB / c['crop'] / math.hypot(c['aspect'], 1) / 2]) for c in ts]
                    w, fs = _interp(items, focal)
                    rn = w[6] / pix
                    out['tca'] = dict(rot=[w[0], w[1], w[2], 0, 0], blau=[w[3], w[4], w[5], 0, 0], fx=rn, fy=rn, x0=cx, y0=cy)
                if out['vign'] or out['tca']:
                    return out
    return None


def vign_map(v, W, H):
    """V(x, y) als float32-Array (H, W)."""
    xn = ((np.arange(W, dtype=np.float64) - v['x0']) / v['fx'])[None, :]
    yn = ((np.arange(H, dtype=np.float64) - v['y0']) / v['fy'])[:, None]
    r2 = xn * xn + yn * yn
    k1, k2, k3 = v['k']
    return (1 + r2 * (k1 + r2 * (k2 + r2 * k3))).astype(np.float32)


def tca_scale(c, r):
    """s(r) = a0 + a1·r + a2·r² + a3·r⁴ + a4·r⁶."""
    r2 = r * r
    return c[0] + c[1] * r + c[2] * r2 + c[3] * r2 * r2 + c[4] * r2 * r2 * r2
