// Test für Tool v2.24: Schalter „Leistung messen“.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_v224.js ORDNER [URL]
// ORDNER: Testbilder aus  python3 tests/serien_testbilder.py ORDNER --gleich  (3 Serien zu je 7 Bildern)
// Prüft: (1) Messung an: Serien rechnen, Kappa-Sigma; Prüfsumme der Mittelwert-Fusion gleich wie ohne Messung
// (226076029 wie v2.21–v2.23), (2) beim Ausschalten schreibt serve.py ergebnis/leistung/<Zeit>/leistung.json/.md
// mit Phasen vom Server und vom Browser (Dauer, Blockierung, Bilddaten; Tab-Speicher nur, wenn der Browser ihn meldet), (3) keine Seitenfehler.
const {chromium}=require('playwright');const fs=require('fs'),path=require('path');
const DIR=process.argv[2],URL_=process.argv[3]||'http://127.0.0.1:8765/finsternis-fusion.html';
const files=fs.readdirSync(DIR).filter(f=>/\.tif$/i.test(f)).map(f=>path.join(DIR,f));
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const fail=[];
  const pg=await b.newPage({viewport:{width:1500,height:950}});pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  pg.on('dialog',d=>d.accept());await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  await pg.evaluate(()=>{const d=document.querySelector('details[data-k=export]');if(d)d.open=true});
  await pg.check('#perfan');
  await pg.waitForFunction(()=>/Messung läuft/.test(document.querySelector('#perfout').textContent),null,{timeout:10000});
  console.log('an:',await pg.textContent('#perfout'));
  await pg.setInputFiles('#file',files);
  await pg.waitForFunction(()=>__S.series.length>1&&__S.series.filter((s,i)=>i!==__S.cur&&s.use).every(s=>s.res),null,{timeout:300000,polling:500});await idle();
  const h=await pg.evaluate(()=>{__S.combMode='mean';const hd=mergeFrames(1,true);let h=0;const u=new Uint32Array(hd.rgb.buffer);for(let i=0;i<u.length;i++)h=(Math.imul(h,31)+u[i])|0;return h});
  console.log('Prüfsumme Mittelwert bei laufender Messung',h);if(h!==226076029)fail.push('Prüfsumme');
  await pg.selectOption('#sermode','kappa');await pg.waitForTimeout(500);await idle();
  await pg.uncheck('#perfan');
  await pg.waitForFunction(()=>/Gespeichert|Fehler|Download/.test(document.querySelector('#perfout').textContent),null,{timeout:60000});
  const t=await pg.textContent('#perfout');console.log('aus:',t);
  const m=/Gespeichert: (\S+)/.exec(t);
  if(!m)fail.push('nicht gespeichert');
  else{
    const j=JSON.parse(fs.readFileSync(path.join(m[1],'leistung.json'),'utf8'));
    const sp=j.phasen.map(p=>p.name),bp=j.browser.map(p=>p.name);
    console.log('Server-Phasen',sp.length,'Browser-Phasen',bp.length,'z. B.',bp.slice(0,6).join(' | '));
    console.log('Konfiguration',JSON.stringify(j.konfiguration));
    const tab=j.browser.filter(e=>e.speicherMB>0).length,dat=Math.max(...j.browser.map(e=>e.datenMB||0));
    console.log('Phasen mit Tab-Speicher',tab,'(headless meist 0), Bilddaten max.',dat,'MB, JS-Heap max.',Math.max(...j.browser.map(e=>e.jsHeapMB||0)),'MB');
    if(!bp.some(n=>/registrieren/.test(n))||!bp.some(n=>/Kappa-Sigma/.test(n)))fail.push('Phasen fehlen');
    if(sp.length<5||!j.proben.length)fail.push('Server-Proben fehlen');
    if(!fs.existsSync(path.join(m[1],'leistung.md')))fail.push('md fehlt');
    if(!(dat>0))fail.push('keine Bilddaten-Größe');
  }
  await b.close();
  console.log(fail.length?'FEHLER: '+fail.join(', '):'alles OK');process.exit(fail.length?1:0);
})();
