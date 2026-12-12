// Test für Tool v2.19: Regler bleiben beim Bilderladen, JSON-Bilddaten und -Serien gelten für danach geladene Bilder,
// Serien-Erkennung mit Rückfrage „Automatisch verarbeiten?“.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_v219.js ORDNER [URL]
// ORDNER: 19 TIFF-Bilder in 3 Serien (7, 7, 5), Belichtung im Dateinamen (…_1_250.tif); erzeugt z. B. mit
//   python3 tests/serien_testbilder.py ORDNER
const {chromium}=require('playwright');const fs=require('fs'),path=require('path');
const DIR=process.argv[2],URL_=process.argv[3]||'http://127.0.0.1:8765/finsternis-fusion.html';
const files=fs.readdirSync(DIR).filter(f=>/\.tif$/i.test(f)).map(f=>path.join(DIR,f));
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const fail=[];
  const open=async()=>{const pg=await b.newPage({viewport:{width:1500,height:950}});pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
    pg.dialogs=[];pg.on('dialog',d=>{pg.dialogs.push(d.message());d.accept()});await pg.goto(URL_);return pg};
  const idle=pg=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  const done=async pg=>{await pg.waitForFunction(()=>__S.series.length>1&&__S.series.filter((s,i)=>i!==__S.cur&&s.use).every(s=>s.res),null,{timeout:300000,polling:500});await idle(pg)};
  /* (1) ohne JSON: Serien erkannt, Rückfrage, alles gerechnet und kombiniert; Regler außer EV (Auto-Belichtung) auf Standard */
  let pg=await open();
  await pg.evaluate(()=>{__S.p.d0=0.2;__S.p.d1=0.6});/* von Hand geänderte Fusionsregler vor dem Laden */
  await pg.setInputFiles('#file',files);await done(pg);
  const r1=await pg.evaluate(()=>({n:__S.series.map(s=>s.files.length),use:__S.useSeries,d:[__S.p.d0,__S.p.d1],ev:__S.p.ev,j:infoJSON('Test')}));
  console.log('1:',pg.dialogs,JSON.stringify({n:r1.n,use:r1.use,d:r1.d,ev:r1.ev}));
  if(pg.dialogs[0]!=='3 Serien mit 7, 7, 5 Bildern erkannt. Automatisch verarbeiten?')fail.push('Rückfrage');
  if(r1.n.join()!=='7,7,5'||!r1.use)fail.push('Serien nicht erkannt/kombiniert');
  if(r1.d[0]!==0.2||r1.d[1]!==0.6)fail.push('d0/d1 beim Laden verändert');
  await pg.close();
  /* (2) JSON zuerst (geänderte Regler, Zonen, Serie 3 nicht verwendet, Serie 2 bearbeitet), dann Bilder */
  const j=r1.j;Object.assign(j.parameter,{ev:0.57,gam:0.65,bp:0.05,ks:7,d0:0.15,d1:0.5});
  j.serien[0].bearbeitet=false;j.serien[1].bearbeitet=true;j.serien[2].verwendet=false;
  const s2=j.serien[1].dateien;j.bilder=j.bilder.map((x,i)=>({...x,datei:s2[i],zoneA:i<2,dx:x.dx+0.25}));
  const jf=path.join(DIR,'..','t219.json');fs.writeFileSync(jf,JSON.stringify(j));
  pg=await open();
  await pg.setInputFiles('#file',[jf]);await pg.waitForTimeout(300);
  await pg.setInputFiles('#file',files);await done(pg);
  const r2=await pg.evaluate(()=>({p:{ev:__S.p.ev,gam:__S.p.gam,bp:__S.p.bp,ks:__S.p.ks,d0:__S.p.d0,d1:__S.p.d1},cur:__S.cur,
    use:__S.series.map(s=>s.use),res:__S.series.map(s=>!!s.res),comb:__S.useSeries,zA:__S.frames.map(f=>f.zoneA),dx:__S.frames.map(f=>f.dx),msg:__S.msg}));
  console.log('2:',pg.dialogs,JSON.stringify(r2));
  if(!/aus dem JSON/.test(pg.dialogs[0]||''))fail.push('Rückfrage JSON');
  const want={ev:0.57,gam:0.65,bp:0.05,ks:7,d0:0.15,d1:0.5};for(const k in want)if(r2.p[k]!==want[k])fail.push('Regler '+k);
  if(r2.cur!==1)fail.push('bearbeitete Serie');
  if(r2.use[2]!==false||r2.res[2]||!r2.res[0]||!r2.comb)fail.push('Serien laut JSON');
  if(r2.zA.join()!=='true,true,false,false,false,false,false')fail.push('Zonen');
  if(Math.abs(r2.dx[0]-(j.bilder[0].dx))>1e-6)fail.push('dx');
  const vw=await pg.textContent('#vollwas');console.log('Export-Zeile:',vw);
  if(vw!=='Exportiert: 2 Serien kombiniert (Mittelwert): Serie 1 (7 Bilder), Serie 2 (7 Bilder)')fail.push('Export-Zeile');
  await pg.evaluate(()=>{const e=document.querySelector('#seruse');e.checked=false;e.dispatchEvent(new Event('change'))});await idle(pg);
  const vw2=await pg.textContent('#vollwas');console.log('Export-Zeile:',vw2);
  if(vw2!=='Exportiert: nur Serie 2 (7 Bilder), nicht kombiniert')fail.push('Export-Zeile aus');
  /* JSON aus einer anderen Arbeitsauflösung (doppelt so groß): dx/dy werden umgerechnet */
  const r3=await pg.evaluate(()=>{const j=infoJSON('x');j.arbeitsaufloesung=[2*__S.W,2*__S.H];j.bilder.forEach(b=>{b.dx=1;b.dy=-2});applyJSON(j,'gross.json');return __S.frames.map(f=>[f.dx,f.dy])});
  console.log('3:',JSON.stringify(r3[0]));if(!r3.every(([x,y])=>x===0.5&&y===-1))fail.push('dx/dy nicht umgerechnet');
  const r4=await pg.evaluate(()=>{const v=__S.frames.map(f=>f.dx);const j=infoJSON('x');delete j.arbeitsaufloesung;j.bilder.forEach(b=>{b.dx=9});applyJSON(j,'ohne.json');return __S.frames.every((f,i)=>f.dx===v[i])});
  if(!r4)fail.push('dx ohne arbeitsaufloesung übernommen');
  await b.close();
  console.log(fail.length?'FEHLER: '+fail.join(', '):'OK');process.exit(fail.length?1:0);
})();
