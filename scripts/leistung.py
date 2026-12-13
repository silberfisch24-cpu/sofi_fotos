#!/usr/bin/env python3
"""Leistungsmessung (Laufzeit, Speicher, CPU- und GPU-Last) für Skript, testvarianten und Tool (über serve.py).

Reine Messung: liest nur Zeiten und Betriebssystem-Zähler, greift nicht in die Bildrechnung ein.

    m = Messung(prozesse='selbst')        # oder 'browser' (alle chrome/msedge/firefox-Prozesse)
    m.start()
    m.marke('Serie 2: lesen')             # beginnt eine Phase (die vorige endet)
    ...
    m.stopp()
    m.schreiben(ordner, 'finsternis')     # finsternis_leistung.json und finsternis_leistung.md

Je Probe (Takt 1 s): CPU % gesamt und je logischem Kern, CPU % und Speicher (RSS, unter Windows zusätzlich private
Bytes) des beobachteten Prozessbaums, belegter System-RAM, Platte MB/s; GPU über nvidia-smi (Auslastung,
Speicher, Leistung, Temperatur) in einem eigenen Thread, weil ein Aufruf 30–80 ms dauert.
psutil ist optional: fehlt es, gibt es nur Laufzeit und Phasen. Fehlt nvidia-smi, bleiben die GPU-Felder leer.
CPU % des Prozessbaums ist wie im Task-Manager „Details“ auf einen Kern bezogen (100 % = ein Kern voll); im Bericht
steht zusätzlich der Anteil an allen logischen Kernen.

Selbsttest:  python scripts/leistung.py --selbsttest [Ordner]
"""
import json
import os
import platform
import shutil
import subprocess
import sys
import threading
import time

try:
    import psutil
except ImportError:  # optional
    psutil = None

BROWSER = ('chrome', 'msedge', 'firefox', 'chromium', 'headless_shell')
MAX_PHASEN = 10000
NVSMI_FELDER = ('utilization.gpu', 'memory.used', 'memory.total', 'power.draw', 'temperature.gpu')


def _nvsmi():
    exe = shutil.which('nvidia-smi')
    if exe is None and os.name == 'nt':
        for p in (r'C:\Windows\System32\nvidia-smi.exe', r'C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe'):
            if os.path.isfile(p):
                exe = p
                break
    return exe


def _num(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


class Messung:
    def __init__(self, prozesse='selbst', takt=1.0):
        self.art = prozesse
        self.takt = float(takt)
        self.proben = []      # {'t', 'cpu', 'cpuMax', 'procCpu', 'rssMB', 'privMB', 'ramMB', 'ramFreiMB', 'leseMBs', 'schreibMBs', 'nProc'}
        self.gpu = []         # {'t', 'last', 'speicherMB', 'speicherGesamtMB', 'leistungW', 'tempC'}
        self.phasen = []      # {'name', 't0', 't1', 'extra'}
        self.browser = []     # vom Tool gemeldete Werte (performance.now, measureUserAgentSpecificMemory …)
        self.hinweise = []
        self._stop = threading.Event()
        self._threads = []
        self._procs = {}
        self.t0 = None
        self.t1 = None
        self.nvsmi = _nvsmi()

    # ------------------------------------------------------------ Steuerung
    def start(self):
        self.t0 = time.time()
        if psutil is None:
            self.hinweise.append('psutil fehlt (pip install psutil): nur Laufzeit und Phasen, keine CPU-/RAM-Werte.')
        else:
            psutil.cpu_percent(None, percpu=True)  # Bezugspunkt setzen
            self._threads.append(threading.Thread(target=self._lauf_cpu, daemon=True, name='leistung-cpu'))
        if self.nvsmi is None:
            self.hinweise.append('nvidia-smi nicht gefunden: keine GPU-Werte.')
        else:
            self._threads.append(threading.Thread(target=self._lauf_gpu, daemon=True, name='leistung-gpu'))
        for t in self._threads:
            t.start()
        return self

    def marke(self, name, extra=None, t=None):
        """Beginnt eine Phase; die laufende endet. t: eigene Zeit (time.time()), sonst jetzt."""
        t = time.time() if t is None else t
        if len(self.phasen) >= MAX_PHASEN:  # Obergrenze, damit eine lange Sitzung den Speicher nicht füllt
            return
        if self.phasen and self.phasen[-1]['t1'] is None:
            self.phasen[-1]['t1'] = t
        self.phasen.append({'name': str(name)[:200], 't0': t, 't1': None, 'extra': extra})

    def ende(self, t=None):
        t = time.time() if t is None else t
        if self.phasen and self.phasen[-1]['t1'] is None:
            self.phasen[-1]['t1'] = t

    def stopp(self):
        self.ende()
        self._stop.set()
        nv = getattr(self, '_nv', None)
        if nv is not None and nv.poll() is None:
            nv.terminate()  # beendet auch das blockierende Lesen im GPU-Thread
        # echte Spitze des Working Set (Windows) bzw. maxrss (Linux/macOS) des eigenen Prozesses: fällt nicht zwischen zwei Proben durch
        if psutil is not None and self.art == 'selbst':
            try:
                mi = psutil.Process().memory_info()
                pk = getattr(mi, 'peak_wset', None)
                if pk is None:
                    import resource
                    pk = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == 'darwin' else 1024)
                self.spitzeMB = pk / 2**20
            except Exception:
                pass
        for t in self._threads:
            t.join(timeout=5)
        self.t1 = time.time()
        return self

    # ------------------------------------------------------------ Proben
    def _baum(self):
        """Beobachtete Prozesse: eigener Prozess + Kinder oder alle Browser-Prozesse."""
        try:
            if self.art == 'browser':
                ps = [p for p in psutil.process_iter(['name']) if (p.info['name'] or '').lower().startswith(BROWSER)]  # auch chrome-headless-shell
            else:
                me = psutil.Process()
                ps = [me] + me.children(recursive=True)
        except psutil.Error:
            ps = []
        neu = {}
        for p in ps:
            neu[p.pid] = self._procs.get(p.pid, p)  # gleiche Objekte behalten, sonst ist cpu_percent beim ersten Aufruf 0
            if self.art == 'browser' and not hasattr(neu[p.pid], '_typ'):
                neu[p.pid]._typ = self._typ(neu[p.pid])
        self._procs = neu
        return list(neu.values())

    @staticmethod
    def _typ(p):
        """Chromium-Prozessart aus der Kommandozeile (einmal je Prozess): gpu (WebGPU-Puffer), renderer (Tabs), sonst."""
        try:
            cl = ' '.join(p.cmdline())
        except psutil.Error:
            return 'sonst'
        if '--type=gpu-process' in cl:
            return 'gpu'
        if '--type=renderer' in cl and '--extension-process' not in cl:
            return 'renderer'
        return 'sonst'

    def _lauf_cpu(self):
        io0 = psutil.disk_io_counters() if hasattr(psutil, 'disk_io_counters') else None
        tio = time.time()
        for p in self._baum():
            try:
                p.cpu_percent(None)
            except psutil.Error:
                pass
        while not self._stop.wait(self.takt):
            t = time.time()
            kerne = psutil.cpu_percent(None, percpu=True)
            pc = rss = priv = 0.0
            n = 0
            typ = {}  # Browser: Speicher (privat, sonst RSS) und CPU je Prozessart
            for p in self._baum():
                try:
                    with p.oneshot():
                        c = p.cpu_percent(None)
                        mi = p.memory_info()
                        pv = getattr(mi, 'private', 0) or 0
                        pc += c
                        rss += mi.rss
                        priv += pv
                        n += 1
                        if self.art == 'browser':
                            e = typ.setdefault(p._typ, [0.0, 0.0])
                            e[0] += (pv or mi.rss) / 2**20
                            e[1] += c
                except psutil.Error:
                    pass
            vm = psutil.virtual_memory()
            rd = wr = None
            if io0 is not None:
                try:
                    io1 = psutil.disk_io_counters()
                    dt = max(1e-3, t - tio)
                    rd = (io1.read_bytes - io0.read_bytes) / dt / 2**20
                    wr = (io1.write_bytes - io0.write_bytes) / dt / 2**20
                    io0, tio = io1, t
                except Exception:
                    pass
            self.proben.append({'t': t - self.t0, 'cpu': sum(kerne) / max(1, len(kerne)), 'cpuMax': max(kerne) if kerne else 0,
                                'procCpu': pc if n else None, 'rssMB': rss / 2**20 if n else None, 'privMB': priv / 2**20 if priv else None,
                                'ramMB': (vm.total - vm.available) / 2**20, 'ramFreiMB': vm.available / 2**20,
                                'leseMBs': rd, 'schreibMBs': wr, 'nProc': n,
                                **({f'{k}MB': v[0] for k, v in typ.items()} | {f'{k}Cpu': v[1] for k, v in typ.items()} if typ else {})})

    def _lauf_gpu(self):
        """nvidia-smi als Dauerprozess (--loop-ms), weil ein Neustart je Sekunde unter Windows teuer ist."""
        cmd = [self.nvsmi, '--query-gpu=' + ','.join(NVSMI_FELDER), '--format=csv,noheader,nounits', f'--loop-ms={int(self.takt * 1000)}']
        kw = {'creationflags': 0x08000000} if os.name == 'nt' else {}  # CREATE_NO_WINDOW: kein aufblitzendes Konsolenfenster
        try:
            pr = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1, **kw)
        except OSError as e:
            self.hinweise.append(f'nvidia-smi startet nicht: {e}')
            return
        self._nv = pr
        for line in pr.stdout:
            if self._stop.is_set():
                break
            v = [_num(x.strip()) for x in line.split(',')]
            if len(v) == len(NVSMI_FELDER):  # mehrere GPUs: je Zeile eine, hier zählt jede Zeile als Probe
                self.gpu.append({'t': time.time() - self.t0, 'last': v[0], 'speicherMB': v[1], 'speicherGesamtMB': v[2], 'leistungW': v[3], 'tempC': v[4]})
        try:
            pr.terminate()
        except OSError:
            pass

    # ------------------------------------------------------------ Auswertung
    def system(self):
        s = {'betriebssystem': platform.platform(), 'python': sys.version.split()[0], 'prozessor': platform.processor() or platform.machine(),
             'logischeKerne': os.cpu_count()}
        if psutil is not None:
            s['physischeKerne'] = psutil.cpu_count(logical=False)
            s['ramGB'] = round(psutil.virtual_memory().total / 2**30, 1)
        if self.nvsmi:
            try:
                kw = {'creationflags': 0x08000000} if os.name == 'nt' else {}
                o = subprocess.run([self.nvsmi, '--query-gpu=name,driver_version', '--format=csv,noheader'], capture_output=True, text=True, timeout=5, **kw).stdout.strip()
                s['gpu'] = o.splitlines()[0] if o else None
            except Exception:
                pass
        return s

    def _phase_stat(self, t0, t1):
        # eine CPU-Probe zur Zeit t mittelt über (t − Takt, t]: sie gehört zur Phase, wenn die Mitte ihres Intervalls drin liegt
        a, b, h = t0 - self.t0, t1 - self.t0, 0.5 * self.takt
        pr = [p for p in self.proben if a <= p['t'] - h <= b]
        gp = [g for g in self.gpu if a <= g['t'] - h <= b]
        mean = lambda xs: sum(xs) / len(xs) if len(xs) >= 3 else None  # weniger als 3 Proben: kein belastbares Mittel
        mx = lambda xs: max(xs) if xs else None
        pr_n = [p for p in pr if p['procCpu'] is not None]
        return {'dauerS': round(t1 - t0, 3), 'proben': len(pr),
                'cpuMittel': mean([p['cpu'] for p in pr]), 'cpuKernMax': mx([p['cpuMax'] for p in pr]),
                'prozessCpuMittel': mean([p['procCpu'] for p in pr_n]), 'rssMaxMB': mx([p['rssMB'] for p in pr_n]),
                'privMaxMB': mx([p['privMB'] for p in pr if p['privMB'] is not None]), 'ramSystemMaxMB': mx([p['ramMB'] for p in pr]),
                'gpuMittel': mean([g['last'] for g in gp]), 'gpuMax': mx([g['last'] for g in gp]),
                'gpuSpeicherMaxMB': mx([g['speicherMB'] for g in gp]),
                **{f'{k}MaxMB': mx([p[f'{k}MB'] for p in pr if f'{k}MB' in p]) for k in ('gpu', 'renderer', 'sonst') if self.art == 'browser'}}

    def bericht(self):
        t1 = self.t1 or time.time()
        ph = []
        for p in self.phasen:
            e = p['t1'] or t1
            st = self._phase_stat(p['t0'], e)
            mpx = (p['extra'] or {}).get('mpx') if isinstance(p['extra'], dict) else None
            st['mpxProS'] = round(mpx / st['dauerS'], 2) if mpx and st['dauerS'] > 0 else None
            ph.append({'name': p['name'], 'startS': round(p['t0'] - self.t0, 3), **st, 'extra': p['extra']})
        return {'version': 1, 'art': self.art, 'taktS': self.takt, 'start': time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(self.t0)),
                'gesamt': {**self._phase_stat(self.t0, t1), 'spitzeProzessMB': getattr(self, 'spitzeMB', None)}, 'konfiguration': getattr(self, 'konfiguration', {}),
                'system': self.system(), 'hinweise': self.hinweise,
                'phasen': ph, 'browser': self.browser, 'proben': self.proben, 'gpu': self.gpu}

    def schreiben(self, ordner, name='leistung'):
        os.makedirs(ordner, exist_ok=True)
        b = self.bericht()
        pj = os.path.join(ordner, f'{name}.json' if name == 'leistung' else f'{name}_leistung.json')
        with open(pj, 'w', encoding='utf-8') as f:
            json.dump(b, f, ensure_ascii=False, indent=1)
        pm = pj[:-5] + '.md'
        with open(pm, 'w', encoding='utf-8') as f:
            f.write(markdown(b))
        return pj, pm


def _f(v, fmt='{:.0f}'):
    return '–' if v is None else fmt.format(v)


def markdown(b):
    s = b['system']
    nk = s.get('logischeKerne') or 1
    g = b['gesamt']
    z = [f'# Leistung ({b["art"]}, {b["start"]})', '',
         f'System: {s.get("prozessor")}, {s.get("physischeKerne", "?")} Kerne / {nk} Threads, {s.get("ramGB", "?")} GB RAM, GPU {s.get("gpu") or "–"}; Python {s.get("python")}, {s.get("betriebssystem")}', '',
         f'**Gesamt {g["dauerS"]:.1f} s**, Prozess-RAM max. {_f(g["rssMaxMB"])} MB'
         + (f' (echte Spitze {_f(g["spitzeProzessMB"])} MB)' if g.get('spitzeProzessMB') else '')
         + (f' (privat {_f(g["privMaxMB"])} MB)' if g.get('privMaxMB') else '')
         + f', System-RAM max. {_f(g["ramSystemMaxMB"])} MB, CPU gesamt Ø {_f(g["cpuMittel"])} %, '
         f'Prozess-CPU Ø {_f(g["prozessCpuMittel"])} % (= {_f(g["prozessCpuMittel"] / nk if g["prozessCpuMittel"] is not None else None)} % aller Threads), '
         f'GPU Ø {_f(g["gpuMittel"])} % / max. {_f(g["gpuMax"])} %, GPU-Speicher max. {_f(g["gpuSpeicherMaxMB"])} MB', '']
    if b.get('konfiguration'):
        z += ['Konfiguration: ' + ', '.join(f'{k} {v}' for k, v in b['konfiguration'].items()), '']
    if b['art'] == 'browser':
        z += [f'Browser-Speicher max. (privat): GPU-Prozess {_f(g.get("gpuMaxMB"))} MB (WebGPU-Puffer), Renderer gesamt '
              f'{_f(g.get("rendererMaxMB"))} MB, übrige {_f(g.get("sonstMaxMB"))} MB. Renderer zählt alle Tabs mit; der Tab selbst steht unten.', '']
    if b['hinweise']:
        z += ['Hinweise: ' + ' '.join(b['hinweise']), '']
    z += ['Prozess-CPU: 100 % = ein Thread voll (wie Task-Manager „Details“). GPU-Werte sind systemweit (nvidia-smi).', '',
          'Mittelwerte erst ab 3 Proben (sonst –); Dauer exakt aus den Phasenmarken.', '',
          '| Phase | Start s | Dauer s | Mpx/s | Prozess-CPU Ø % | CPU gesamt Ø % | RAM max. MB | GPU Ø/max % | GPU-Speicher MB |',
          '|---|---:|---:|---:|---:|---:|---:|---:|---:|']
    for p in b['phasen']:
        z.append(f'| {p["name"]} | {p["startS"]:.1f} | {p["dauerS"]:.2f} | {_f(p.get("mpxProS"), "{:.1f}")} | {_f(p["prozessCpuMittel"])} | {_f(p["cpuMittel"])} | '
                 f'{_f(p["rssMaxMB"])} | {_f(p["gpuMittel"])}/{_f(p["gpuMax"])} | {_f(p["gpuSpeicherMaxMB"])} |')
    if b['browser']:
        z += ['', '## Vom Tool gemeldet', '', 'Hauptthread blockiert: Summe und längster Block der „long tasks“ (> 50 ms) je Phase.', '',
              'Bilddaten = Typed Arrays, die das Tool hält (Bilder, Serien, HDR); Tab-Speicher nur, wenn der Browser ihn meldet.', '',
              '| Phase | Dauer ms | Mpx/s | Bilddaten MB | JS-Heap MB | Tab-Speicher MB | blockiert ms (längster) | Details |', '|---|---:|---:|---:|---:|---:|---:|---|']
        for e in b['browser']:
            det = ', '.join(f'{k} {v}' for k, v in (e.get('extra') or {}).items())
            mp = e.get('mpx') / (e['dauerMs'] / 1000) if e.get('mpx') and e.get('dauerMs') else None
            z.append(f'| {e.get("name")} | {_f(e.get("dauerMs"))} | {_f(mp, "{:.1f}")} | {_f(e.get("datenMB"))} | {_f(e.get("jsHeapMB"))} | {_f(e.get("speicherMB"))} | '
                     f'{_f(e.get("blockiertMs"))} ({_f(e.get("laengsterBlockMs"))}) | {det} |')
    z.append('')
    return '\n'.join(z)


def _selbsttest(ordner):
    import numpy as np
    m = Messung().start()
    m.marke('Leerlauf')
    time.sleep(1.5)
    m.marke('Rechnen (numpy)')
    a = np.random.default_rng(0).standard_normal((1500, 1500))
    t = time.time()
    while time.time() - t < 3:
        a = a @ a.T
        a /= np.abs(a).max()
    m.marke('Speicher 500 MB')
    x = np.ones((500, 2**20 // 8))
    time.sleep(2.5)
    del x
    m.stopp()
    pj, pm = m.schreiben(ordner, 'selbsttest')
    b = m.bericht()
    print(open(pm, encoding='utf-8').read())
    ok = True
    if psutil is not None:
        ph = {p['name']: p for p in b['phasen']}
        ok &= (ph['Rechnen (numpy)']['prozessCpuMittel'] or 0) > 50
        ok &= (ph['Speicher 500 MB']['rssMaxMB'] or 0) - (ph['Leerlauf']['rssMaxMB'] or 0) > 400
    ok &= len(b['phasen']) == 3 and os.path.isfile(pj)
    print('OK' if ok else 'FEHLER')
    return ok


if __name__ == '__main__':
    if '--selbsttest' in sys.argv:
        rest = [a for a in sys.argv[1:] if a != '--selbsttest']
        sys.exit(0 if _selbsttest(rest[0] if rest else '.') else 1)
    print(__doc__)
