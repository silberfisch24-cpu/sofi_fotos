// Test für Tool v2.23: Serien-Kombination Kappa-Sigma.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_v223.js ORDNER [URL]
// ORDNER: Testbilder aus  python3 tests/serien_testbilder.py ORDNER --gleich  (3 Serien zu je 7 Bildern)
// Prüft: (1) Mittelwert unverändert (Prüfsumme ausgeben, mit v2.21/v2.22 vergleichen), (2) Kappa-Sigma mit κ = 100
// (nichts verworfen) pixelgleich zum Mittelwert, (3) κ = 3: kaum Verwerfungen bei reinem Rauschen, kleiner
// Unterschied zum Mittelwert, (4) künstlicher Ausreißer in einer Serie wird entfernt, (5) GPU-Pfad bei kappa aus.
const {chromium}=require('playwright');const fs=require('fs'),path=require('path');
const DIR=process.argv[2],URL_=process.argv[3]||'http://127.0.0.1:8765/finsternis-fusion.html';
const files=fs.readdirSync(DIR).filter(f=>/\.tif$/i.test(f)).map(f=>path.join(DIR,f));
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const fail=[];
  const pg=await b.newPage({viewport:{width:1500,height:950}});pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  pg.on('dialog',d=>d.accept());await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  await pg.setInputFiles('#file',files);
  await pg.waitForFunction(()=>__S.series.length>1&&__S.series.filter((s,i)=>i!==__S.cur&&s.use).every(s=>s.res),null,{timeout:300000,polling:500});await idle();
  const merge=mode=>pg.evaluate(m=>{__S.combMode=m;const hd=mergeFrames(1,true);
    let h=0;const u=new Uint32Array(hd.rgb.buffer);for(let i=0;i<u.length;i++)h=(Math.imul(h,31)+u[i])|0;
    return {h,rgb:Array.from(hd.rgb),info:__S.kappaInfo||null,ver:typeof VERSION!=='undefined'?VERSION:'?'}},mode);
  const m=await merge('mean');
  console.log(`Version ${m.ver}, Prüfsumme Mittelwert ${m.h}`);
  if(m.ver<'2.23'){await b.close();return}
  await pg.evaluate(()=>{__S.p.serienKappa=100});
  const k100=await merge('kappa');
  /* Gleich bis auf float32-Rundung (der Mittelwert-Pfad rundet einmal, Kappa-Sigma addiert auf den schon gerundeten
     Fusionswert) und einzelne echte Ausreißer > 100 σ (in den Testbildern: Rückfall auf die kürzeste Belichtung am Rand) */
  let nd=0;k100.rgb.forEach((v,i)=>{if(Math.abs(v-m.rgb[i])>1e-6*Math.abs(m.rgb[i])+1e-12)nd++});
  const vw100=k100.info.serien.map(s=>s.verworfenAnteil);
  console.log('2: κ=100: abweichende Werte',nd,'von',m.rgb.length,'verworfen',JSON.stringify(vw100));
  if(nd>1e-4*m.rgb.length||vw100.some(v=>v>1e-4))fail.push('kappa(100) ≠ mean');
  await pg.evaluate(()=>{__S.p.serienKappa=3});
  const k3=await merge('kappa');
  let dmax=0,n=0;for(let i=0;i<m.rgb.length;i++){const d=Math.abs(k3.rgb[i]-m.rgb[i]);if(d>0)n++;if(d>dmax)dmax=d}
  const vw=k3.info.serien.map(s=>s.verworfenAnteil);
  console.log('3: κ=3 verworfen',JSON.stringify(vw.map(v=>+(100*v).toFixed(2))),'%, geänderte Werte',n,'max. Δ',dmax.toExponential(2));
  if(vw.some(v=>v>0.05))fail.push('zu viele Verwerfungen bei reinem Rauschen');
  /* 4: Ausreißer: in einer weiteren Serie einen 9×9-Fleck ×20 heller (Zone B, 2 R rechts vom Mond) */
  const r4=await pg.evaluate(()=>{
    const s=__S.series.find((x,i)=>i!==__S.cur&&x.res),W=__S.W,M=__S.moon,x0=Math.round(M.cx+2*M.r),y0=Math.round(M.cy);
    const orig=s.res.rgb.slice();
    for(let y=y0-4;y<=y0+4;y++)for(let x=x0-4;x<=x0+4;x++)for(let c=0;c<3;c++)s.res.rgb[(y*W+x)*3+c]*=20;
    const val=m=>{__S.combMode=m;const hd=mergeFrames(1,true);return hd.rgb[(y0*W+x0)*3+1]};
    const mean=val('mean'),kap=val('kappa');s.res.rgb.set(orig);const clean=val('mean');
    return {mean,kap,clean};
  });
  console.log('4: Fleck: sauber',r4.clean.toFixed(5),'Mittelwert',r4.mean.toFixed(5),'Kappa',r4.kap.toFixed(5));
  if(!(Math.abs(r4.kap/r4.clean-1)<0.05&&r4.mean/r4.clean>2))fail.push('Ausreißer nicht entfernt');
  /* 5: gpuMerge gibt bei kappa null zurück */
  const g=await pg.evaluate(async()=>{__S.combMode='kappa';if(!gpuUse())return 'keine GPU';return (await gpuMerge(true))===null?'null':'Ergebnis'});
  console.log('5: gpuMerge bei kappa:',g);if(g==='Ergebnis')fail.push('GPU rechnet kappa');
  await b.close();
  console.log(fail.length?'FEHLER: '+fail.join(', '):'alles OK');process.exit(fail.length?1:0);
})();
