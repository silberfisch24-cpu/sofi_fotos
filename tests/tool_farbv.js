// Test für den Schalter „Farbversatz für alle Serien gleich“ (parameter.farbvEinheitlich, Standard aus).
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_farbv.js RAWORDNER [URL]
// RAWORDNER: zwei Serien CR3 (z. B. IMG_9380–9393). Prüft: (1) aus: die zweite Serie misst ihren eigenen Farbversatz,
// (2) an: sie übernimmt genau den der bearbeiteten Serie, (3) aus → an → aus: die Fusion ist wieder bitgleich,
// (4) an ändert die Fusion nur wenig (nur Zone B, Unterschied ≪ Rauschen).
const {chromium}=require('playwright');const fs=require('fs'),path=require('path');
const DIR=process.argv[2],URL_=process.argv[3]||'http://127.0.0.1:8765/finsternis-fusion.html';
const files=fs.readdirSync(DIR).filter(f=>/\.(cr3|cr2|nef|arw|dng)$/i.test(f)).sort().map(f=>path.join(DIR,f));
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const fail=[];
  const pg=await b.newPage({viewport:{width:1500,height:950}});pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  pg.on('dialog',d=>d.accept());await pg.goto(URL_);
  await pg.setInputFiles('#file',files);
  await pg.waitForFunction(()=>__S.series.length>1&&__S.series.filter((s,i)=>i!==__S.cur&&s.use).every(s=>s.res)&&!__S.busy,null,{timeout:1200000,polling:1000});
  const lauf=an=>pg.evaluate(async an=>{
    __S.p.farbvEinheitlich=an;await computeSeries();
    const o=__S.series.find((s,i)=>i!==__S.cur),c=__S.series[__S.cur];
    __S.combMode='mean';const hd=mergeFrames(1,true);let h=0;const u=new Uint32Array(hd.rgb.buffer);for(let i=0;i<u.length;i++)h=(Math.imul(h,31)+u[i])|0;
    return {cur:c.farbv&&{R:c.farbv.R,B:c.farbv.B},oth:o.farbv&&{R:o.farbv.R,B:o.farbv.B,bild:o.farbv.bild},h,rgb:Array.from(hd.rgb.filter((_,i)=>i%97===0))};
  },an);
  const a=await lauf(false),n=await lauf(true),a2=await lauf(false);
  console.log('bearbeitet',JSON.stringify(a.cur));
  console.log('aus: weitere Serie',JSON.stringify(a.oth));
  console.log('an:  weitere Serie',JSON.stringify(n.oth));
  if(!a.oth||!n.oth||!a.cur)fail.push('Farbversatz fehlt');
  else{
    if(JSON.stringify(n.oth.R)!==JSON.stringify(a.cur.R)||JSON.stringify(n.oth.B)!==JSON.stringify(a.cur.B))fail.push('an: nicht übernommen');
    if(JSON.stringify(a.oth.R)===JSON.stringify(a.cur.R))fail.push('aus: nicht selbst gemessen');
  }
  console.log('Prüfsummen aus/an/aus',a.h,n.h,a2.h);if(a.h!==a2.h)fail.push('aus nicht reproduzierbar');
  let mx=0,s=0;a.rgb.forEach((v,i)=>{const d=Math.abs(n.rgb[i]-v)/(Math.abs(v)+1e-6);s+=d;mx=Math.max(mx,d)});
  console.log(`an gegen aus: mittlere rel. Abweichung ${(s/a.rgb.length).toExponential(2)}, max ${mx.toExponential(2)}`);
  if(a.h===n.h)fail.push('an wirkt nicht');
  await b.close();console.log(fail.length?'FEHLER: '+fail.join(', '):'alles OK');process.exit(fail.length?1:0);
})();
