// Fusion und Kappa-Sigma im Worker-Pool (ab v2.37) müssen bitgleich zur Rechnung im Hauptthread sein.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_fusion_pool.js ORDNER [URL]
// ORDNER: Testbilder aus  python3 tests/serien_testbilder.py ORDNER --gleich  (3 Serien) oder CR3-Serien.
// Prüft für Mittelwert, Median, Kappa (κ 3 und 2, n ≥ 3) und ohne Serien: rgb, dom und kappaInfo von mergeFramesAsync
// (Pool, gemeinsamer Speicher) gegen mergeFrames (Hauptthread) bitweise, dass der Pool wirklich benutzt wurde, und die Zeiten.
// Ab v2.38 zusätzlich der Korona-Filter (NRGF, FNRGF 12 und 28): koronaFilterAsync gegen koronaFilter.
const {chromium}=require('playwright');const fs=require('fs'),path=require('path');
const DIR=process.argv[2],URL_=process.argv[3]||'http://127.0.0.1:8765/finsternis-fusion.html';
const files=fs.readdirSync(DIR).filter(f=>/\.(tif|cr3|cr2|nef|arw|dng)$/i.test(f)).sort().map(f=>path.join(DIR,f));
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const fail=[];
  const pg=await b.newPage({viewport:{width:1500,height:950}});pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  pg.on('dialog',d=>d.accept());await pg.goto(URL_);
  if(process.argv[4])await pg.selectOption('#work',process.argv[4]);
  await pg.setInputFiles('#file',files);
  await pg.waitForFunction(()=>__S.series.length>1&&__S.series.filter((s,i)=>i!==__S.cur&&s.use).every(s=>s.res)&&!__S.busy&&!running&&!job,null,{timeout:1800000,polling:500});
  const r=await pg.evaluate(async()=>{
    const hs=a=>{let h=0;const u=new Uint8Array(a.buffer,a.byteOffset,a.byteLength);for(let i=0;i<u.length;i++)h=(Math.imul(h,31)+u[i])|0;return h};
    let ops=0;const pr=window.poolRun;window.poolRun=(m,t)=>{if(m.op==='merge'||(m.op||'').startsWith('k'))ops++;return pr(m,t)};
    const out={pool:poolSize(),sab:SAB_OK,alShared:__S.frames.every(f=>isShared(f.al)),resShared:__S.series.filter(s=>s.res).every(s=>isShared(s.res.rgb)&&isShared(s.res.cov)),n:__S.series.filter(s=>s.use&&s.res).length+1,f:[]};
    for(const [mode,kap,ser] of [['mean',3,true],['median',3,true],['kappa',3,true],['kappa',2,true],['mean',3,false]]){
      __S.combMode=mode;__S.p.serienKappa=kap;__S.useSeries=ser;
      let t=performance.now();const a=mergeFrames(1,true);const ia=JSON.stringify(__S.kappaInfo);const ta=performance.now()-t;
      ops=0;t=performance.now();const p=await mergeFramesAsync(1,true);const ip=JSON.stringify(__S.kappaInfo);const tp=performance.now()-t;
      out.f.push({mode,kap,ser,gleich:hs(a.rgb)===hs(p.rgb)&&hs(a.dom)===hs(p.dom)&&a.rgb.length===p.rgb.length&&(mode!=='kappa'||ia===ip),ops,ta,tp,
        verworfen:mode==='kappa'?JSON.parse(ip).serien.map(s=>+s.verworfenAnteil.toFixed(4)):null});
    }
    /* Korona-Filter (v2.38): m, s je Pixel im Pool gegen Hauptthread, NRGF und FNRGF mit Ordnung 12 und 28 */
    out.kf=[];const p0={...__S.p};
    for(const [art,ord] of [['nrgf',0],['fnrgf',12],['fnrgf',28]]){
      __S.p.filterArt=art;__S.p.filterOrdnung=ord;__S.p.filterStaerke=Math.max(0.5,__S.p.filterStaerke||0);
      let t=performance.now();const a=koronaFilter(__S.hdrLin);const ta=performance.now()-t;const pa=__S.protMask&&hs(__S.protMask.m);
      ops=0;t=performance.now();const q=await koronaFilterAsync(__S.hdrLin);const tq=performance.now()-t;const pq=__S.protMask&&hs(__S.protMask.m);
      out.kf.push({art,ord,an:a!==__S.hdrLin,gleich:hs(a.rgb)===hs(q.rgb)&&pa===pq,ops,ta,tq});
    }
    Object.assign(__S.p,p0);
    window.poolRun=pr;return out;
  });
  console.log(`Pool ${r.pool}, SharedArrayBuffer ${r.sab}, Bilder geteilt ${r.alShared}, Serien geteilt ${r.resShared}, Serien ${r.n}`);
  if(!r.alShared||!r.resShared)fail.push('Daten nicht im gemeinsamen Speicher');if(r.n<3)console.log('Hinweis: weniger als 3 Serien, Kappa verwirft dann nichts');
  for(const f of r.f){console.log(`${f.mode}${f.mode==='kappa'?' κ'+f.kap:''}${f.ser?'':' (ohne Serien)'}: gleich ${f.gleich}, Pool-Aufträge ${f.ops}, Hauptthread ${(f.ta/1000).toFixed(2)} s, Pool ${(f.tp/1000).toFixed(2)} s${f.verworfen?', verworfen '+JSON.stringify(f.verworfen):''}`);
    if(!f.gleich)fail.push(f.mode+' ungleich');if(!f.ops)fail.push(f.mode+': Pool nicht benutzt')}
  for(const k of r.kf){console.log(`Korona-Filter ${k.art}${k.ord?' '+k.ord:''}: wirkt ${k.an}, gleich ${k.gleich}, Pool-Aufträge ${k.ops}, Hauptthread ${(k.ta/1000).toFixed(2)} s, Pool ${(k.tq/1000).toFixed(2)} s`);
    if(!k.gleich)fail.push('Filter '+k.art+k.ord+' ungleich');if(!k.an)fail.push('Filter '+k.art+' wirkt nicht');if(!k.ops)fail.push('Filter: Pool nicht benutzt')}
  await b.close();console.log(fail.length?'FEHLER: '+fail.join(', '):'alles OK');process.exit(fail.length?1:0);
})();
