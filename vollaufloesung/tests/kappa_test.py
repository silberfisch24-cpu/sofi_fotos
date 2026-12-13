"""Kappa-Sigma-Mittelung der Serien (Skript 1.9): synthetische Prüfung der Kerne, ohne RAWs.

Aufruf (aus vollaufloesung/): python3 tests/kappa_test.py
Prüft:
 1. Mittelwert-Modus unverändert (combine_block, Referenz = direkte numpy-Rechnung).
 2. kappa bei 2 Serien je Pixel pixelgleich zu mean.
 3. kappa ohne Ausreißer und großem κ (nichts verworfen) pixelgleich zu mean.
 4. Rauschen bei 18 Serien: kappa (κ 3) höchstens 5 % über mean, Median ≈ 20 % darüber.
 5. Ausreißer (kosmische Treffer, 30 σ in 0,5 % der Werte) werden entfernt, mean bleibt verfälscht.
 6. Additiver Himmelsversatz einer Serie (3 σ) führt nicht zum Verwerfen dieser Serie.
 7. kappaArbeitspixel (Skript 1.15) ausdrücklich aus = ohne Feld (bitgleich); an mit 2 Serien = mean.
 8. Flächiges Streulicht (1,2 σ je Pixel) in einer Serie: je Pixel kaum verworfen, mit Kasten 3×3 (F 2,5) fast ganz.
"""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import kerne as K  # noqa: E402
import finsternis_voll as FV  # noqa: E402

H, W, R = 96, 96, 10.0
CX = CY = -200.0  # Mond weit außerhalb: alle Pixel liegen in Zone B (bc = 1)
MOON = {'cx': CX, 'cy': CY, 'r': R, 'q': 1, 'phi': 0}
P = {'d0': 0.08, 'd1': 0.35}


def run(ref, sers, covs, mode, kap=3.0, moon=MOON, p=P, F=1.0):
    """Wie finsternis_voll.main: ref = Zone-B-Wert der bearbeiteten Serie (zugleich Startwert hdr)."""
    hdr = ref.copy()
    cx, cy, r = moon['cx'], moon['cy'], moon['r']
    done = [{'rgb': s, 'cov': c, 'name': f'S{i + 2}', 'mc': {'cx': cx, 'cy': cy, 'r': r}} for i, (s, c) in enumerate(zip(sers, covs))]
    mcx = np.full(len(done), cx); mcy = np.full(len(done), cy); mcr = np.full(len(done), r)
    if mode == 'kappa':
        FV.log = lambda *a, **k: None
        info = FV.kappa_combine(K, hdr, ref, done, moon, p, mcx, mcy, mcr, H, kap, F)
        return hdr, info
    ser = np.stack(sers); cov = np.stack(covs)
    K.combine_block(hdr, ref, ser, cov, mcx, mcy, mcr, 0, P['d0'], P['d1'], cx, cy, r, 1.0, 0.0, 1.0, mode == 'median')
    return hdr, None


def make(n, rng, sigma=0.01, level=0.1):
    imgs = [(level + sigma * rng.standard_normal((H, W, 3))).astype(np.float32) for _ in range(n)]
    covs = [np.ones((H, W), np.uint8) for _ in range(n - 1)]
    return imgs[0], imgs[1:], covs


def main():
    rng = np.random.default_rng(42)
    ok = True

    def check(name, cond, info=''):
        nonlocal ok
        print(f'{"OK  " if cond else "FEHL"} {name} {info}')
        ok &= bool(cond)

    # 1 mean unverändert
    ref, sers, covs = make(5, rng)
    m, _ = run(ref, sers, covs, 'mean')
    direct = np.mean(np.stack([ref] + sers).astype(np.float64), 0)
    check('1 mean = numpy-Mittel', np.max(np.abs(m - direct)) < 1e-6, f'max {np.max(np.abs(m - direct)):.2e}')

    # 2 zwei Serien
    ref, sers, covs = make(2, rng)
    a, _ = run(ref, sers, covs, 'mean')
    b, _ = run(ref, sers, covs, 'kappa')
    check('2 kappa = mean bei 2 Serien', np.array_equal(a, b))

    # 3 großes κ, nichts verworfen
    ref, sers, covs = make(9, rng)
    a, _ = run(ref, sers, covs, 'mean')
    b, inf = run(ref, sers, covs, 'kappa', kap=100.0)
    check('3 kappa(κ=100) = mean', np.array_equal(a, b), f'verworfen {sum(s["verworfenAnteil"] for s in inf["serien"]):.4f}')

    # 4 Rauschen n = 18
    ref, sers, covs = make(18, rng)
    sm = run(ref, sers, covs, 'mean')[0].std()
    sk, inf = run(ref, sers, covs, 'kappa')
    sk = sk.std()
    sd = run(ref, sers, covs, 'median')[0].std()
    fr = np.mean([s['verworfenAnteil'] for s in inf['serien']])
    check('4 Rauschen kappa/mean ≤ 1,05', sk / sm <= 1.05, f'kappa {sk / sm:.3f}, median {sd / sm:.3f}, verworfen {100 * fr:.2f} %')

    # 5 Ausreißer
    ref, sers, covs = make(18, rng)
    clean = np.mean(np.stack([ref] + sers).astype(np.float64), 0)
    hit = []
    for s in sers:
        h = rng.random((H, W)) < 0.005
        s[h] += 0.3  # 30 σ, alle Kanäle (kosmischer Treffer nach Demosaik/Farbmatrix)
        hit.append(h)
    a, _ = run(ref, sers, covs, 'mean')
    b, _ = run(ref, sers, covs, 'kappa')
    ea = np.abs(a - 0.1).max(); eb = np.abs(b - 0.1).max()
    check('5 Ausreißer entfernt', eb < 0.02 and ea > 0.015, f'max. Fehler mean {ea:.4f}, kappa {eb:.4f} (σ/√18 = {0.01 / math.sqrt(18):.4f})')

    # 6 Himmelsversatz einer Serie
    ref, sers, covs = make(18, rng)
    sers[3] += 0.03
    # Mond in der Bildmitte (R 12 px), damit der Versatz-Ring 2,5–4 R im Bild liegt
    b, inf = run(ref, sers, covs, 'kappa', moon={'cx': 47.5, 'cy': 47.5, 'r': 12.0, 'q': 1, 'phi': 0})
    fr = inf['serien'][4]['verworfenAnteil']
    check('6 Versatz 3σ: Serie bleibt drin', fr < 0.01, f'Versatz gemessen {inf["serien"][4]["versatzY"]:.4f}, verworfen {100 * fr:.2f} %')

    # 7 Schalter aus bitgleich, an bei 2 Serien = mean
    ref, sers, covs = make(9, rng)
    sers[2][10:20, 10:20] += 0.3
    a, _ = run(ref, sers, covs, 'kappa')
    b, _ = run(ref, sers, covs, 'kappa', p={**P, 'kappaArbeitspixel': False})
    check('7a kappaArbeitspixel aus = ohne Feld', np.array_equal(a, b))
    ref, sers, covs = make(2, rng)
    a, _ = run(ref, sers, covs, 'mean')
    b, _ = run(ref, sers, covs, 'kappa', p={**P, 'kappaArbeitspixel': True}, F=2.5)
    check('7b an, 2 Serien = mean', np.array_equal(a, b))

    # 8 flächiges Streulicht 1,2 σ (je Pixel) in Serie 3 links, F = 2,5 → Kasten 3×3 (Rauschen /3 → 3,6 σ)
    ref, sers, covs = make(8, rng)
    sers[2][:, :W // 2] += 0.012
    _, ip = run(ref, sers, covs, 'kappa', F=2.5)
    _, ib = run(ref, sers, covs, 'kappa', p={**P, 'kappaArbeitspixel': True}, F=2.5)
    fp, fb = ip['serien'][3]['verworfenAnteil'], ib['serien'][3]['verworfenAnteil']
    fo = max(x['verworfenAnteil'] for j, x in enumerate(ib['serien']) if j != 3)
    check('8 Streulicht: Kasten verwirft es, je Pixel kaum', fp < 0.15 and fb > 0.35 and fo < 0.02 and ib['entscheidungKasten'] == 3,
          f'je Pixel {100 * fp:.1f} %, Kasten {100 * fb:.1f} % (Hälfte des Bildes = 50 %), andere Serien max {100 * fo:.2f} %')

    print('alles OK' if ok else 'FEHLER')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
