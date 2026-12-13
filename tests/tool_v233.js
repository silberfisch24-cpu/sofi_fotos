// Test für Tool v2.33: Reglerbereiche so, dass Christians Werte vom 13.12.2026 etwa im mittleren Drittel liegen.
// Prüft mit den Beispieldaten:
//  - Standardwerte (DEFP), die JSON in einstellungen/ und Christians Werte vom 13.12. liegen in den Reglerbereichen,
//    Christians Werte bei den geänderten Reglern im mittleren Drittel (lo logarithmisch),
//  - Werte außerhalb (lo 3 %, hi 0,7, bp 0,18) werden übernommen und gemeldet, nicht geklemmt; Prot.-Luft 1,5 → 1,2,
//  - Log-Schieber lo: Wert auf 0,01 % gerastert, Zahlenfeld = gespeicherter Wert, Hin- und Herschieben driftet nicht,
//  - Zonenübergang: beim Einstellen bleibt d1 ≥ d0 + 0,005 R; aus JSON geladenes d1 < d0 bleibt und wird gemeldet,
//  - optional ALT_HTML (2.32): Bild und Parameter-JSON bitgleich bei unveränderten Werten (Christians Werte, lo 0,1 % usw.).
// Aufruf:  NODE_PATH=$(npm root -g) node tests/tool_v233.js [tool/finsternis-fusion.html] [ALT_HTML]
const {chromium}=require('playwright');const path=require('path');const fs=require('fs');
const NEU='file://'+path.resolve(process.argv[2]||'tool/finsternis-fusion.html'),ALT=process.argv[3]?'file://'+path.resolve(process.argv[3]):null;
const HASH=`window.__h=d=>{let h=2166136261>>>0;for(let i=0;i<d.length;i++){h^=d[i];h=Math.imul(h,16777619)>>>0}return h};`;
const ruhig=async(p,ms=1500)=>{await p.waitForFunction(()=>!S.busy&&!S.pipe&&!job&&!running&&!sched&&S.hdr,null,{timeout:300000});await p.waitForTimeout(ms)};
const fail=[];const pruef=(ok,txt)=>{console.log((ok?'ok   ':'FEHLER ')+txt);if(!ok)fail.push(txt)};
/* Christians Werte vom 13.12.2026 (Koordinator) */
const CHR={lo:0.001,d0:0.03,d1:0.15,strukturLuft:0.6,ev:0.57,himmel:0.5,alpha:0.5,ks:7,gam:0.7,bp:0.06,sat:1,knieK:0.9,knieW:14,strukturA:1,
  filterStaerke:0.7,filterOrdnung:16,filterDetail:2,hi:0.92,k:1,serienKappa:3};
const GEAENDERT=['lo','hi','d0','d1','bp','filterOrdnung','strukturLuft'];
const JSONS=fs.readdirSync('einstellungen').filter(f=>f.endsWith('.json')).map(f=>[f,JSON.parse(fs.readFileSync('einstellungen/'+f,'utf8'))]);
async function laden(b,url){
  const p=await b.newPage();p.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  await p.goto(url);await p.evaluate(HASH);await p.click('text=Demo');await p.waitForTimeout(500);await ruhig(p);return p}
const setze=(p,werte)=>p.evaluate(w=>{const j=paramsJSON();Object.assign(j.parameter,w);applyJSON(j,'test.json');return S.msg},werte);
(async()=>{
  const b=await chromium.launch();
  const p=await laden(b,NEU);
  /* 1. Bereiche */
  const r=await p.evaluate(([chr,jsons,ge])=>{
    const sp=Object.values(SPECS).flat().filter(s=>!s.geo&&!s.sun),aus=[],lage={};
    const inn=(s,v)=>v>=s.min-1e-12&&v<=s.max+1e-12;
    for(const s of sp){if(!inn(s,DEFP[s.k]))aus.push('DEFP '+s.k+'='+DEFP[s.k]);if(s.k in chr&&!inn(s,chr[s.k]))aus.push('Christian '+s.k+'='+chr[s.k]);
      for(const [f,j] of jsons)if(s.k in j.parameter&&!inn(s,j.parameter[s.k]))aus.push(f+' '+s.k+'='+j.parameter[s.k]);
      if(ge.includes(s.k)){const t=s.log?Math.log10:x=>x;lage[s.k]=(t(chr[s.k])-t(s.min))/(t(s.max)-t(s.min))}}
    return {aus,lage}},[CHR,JSONS,GEAENDERT]);
  pruef(r.aus.length===0,'Standard, einstellungen/*.json und Christians Werte in den Bereichen '+JSON.stringify(r.aus));
  const mitte=Object.entries(r.lage).filter(([k,v])=>v<0.3||v>0.7);
  pruef(mitte.length===0,'geänderte Regler: Christians Wert bei 30–70 % '+JSON.stringify(Object.fromEntries(Object.entries(r.lage).map(([k,v])=>[k,+v.toFixed(2)]))));
  /* 2. Werte außerhalb */
  const msg=await setze(p,{lo:0.03,hi:0.7,bp:0.18,strukturLuft:1.5,d0:0.05,d1:0.04});
  const v=await p.evaluate(()=>({lo:S.p.lo,hi:S.p.hi,bp:S.p.bp,h:S.p.strukturLuft,d0:S.p.d0,d1:S.p.d1}));
  pruef(v.lo===0.03&&v.hi===0.7&&v.bp===0.18,'lo/hi/bp außerhalb übernommen '+JSON.stringify(v));
  pruef(/Schwarzschwelle 0\.03 außerhalb.*übernommen/.test(msg)&&/Sättigungsgrenze 0\.7 außerhalb/.test(msg)&&/Schwarzpunkt 0\.18 außerhalb/.test(msg),'… und gemeldet');
  pruef(v.h===1.2&&/Prot\.-Luft 1\.5 außerhalb 0–1\.2, auf 1\.2 begrenzt/.test(msg),'Prot.-Luft 1,5 → 1,2 begrenzt und gemeldet');
  pruef(v.d0===0.05&&v.d1===0.04&&/harter Übergang bei 0\.05 R/.test(msg),'JSON d1 < d0 bleibt und wird gemeldet');
  await ruhig(p,300);
  /* 3. Log-Schieber lo */
  await setze(p,CHR);await ruhig(p,300);
  const lg=await p.evaluate(()=>{
    const sl=sliders.lo,inp=sl.inp,fire=()=>{inp.dispatchEvent(new Event('input'));inp.dispatchEvent(new Event('change'))},res={start:S.p.lo,num0:sl.out.value};
    const pos=inp.value;for(let i=0;i<5;i++){inp.value=String(+pos+0.137);fire();inp.value=pos;fire()}
    res.zurueck=S.p.lo;res.num=sl.out.value;
    inp.value=String(Math.log10(0.00123456));fire();res.ras=S.p.lo;res.rasNum=sl.out.value;
    return res});
  pruef(lg.start===0.001&&lg.num0==='0.10','lo 0,001 zeigt 0.10 % ('+lg.num0+')');
  pruef(lg.zurueck===0.001&&lg.num==='0.10','Hin- und Herschieben ohne Drift ('+lg.zurueck+', '+lg.num+')');
  pruef(lg.ras===0.0012&&lg.rasNum==='0.12','Raster 0,01 %: 0,00123456 → '+lg.ras+' / '+lg.rasNum+' %');
  /* 4. Zonenübergang beim Einstellen */
  const z=await p.evaluate(()=>{
    const fire=inp=>{inp.dispatchEvent(new Event('input'));inp.dispatchEvent(new Event('change'))},res={};
    sliders.d1.inp.value='0.02';fire(sliders.d1.inp);res.d1=S.p.d1;res.d1Schieber=+sliders.d1.inp.value;
    sliders.d0.inp.value='0.09';fire(sliders.d0.inp);res.d0=S.p.d0;
    const n=sliders.d0.out;n.value='0.2';n.dispatchEvent(new Event('change'));res.d0num=S.p.d0;res.d0anz=n.value;
    return res});
  pruef(Math.abs(z.d1-0.035)<1e-12&&Math.abs(z.d1Schieber-0.035)<1e-9,'d1 auf 0,02 gezogen → d0 + 0,005 = 0,035 '+JSON.stringify(z));
  pruef(z.d0===0.03&&z.d0num===0.03&&z.d0anz==='0.030','d0 nicht über d1 − 0,005 (Schieber und Zahlenfeld)');
  await p.close();
  /* 5. bitgleich zur Vorversion */
  if(ALT){
    const res={};
    for(const [nm,url] of [['alt',ALT],['neu',NEU]]){
      const q=await laden(b,url);res[nm]={};
      for(const [f,j] of [['christian_1312',null],...JSONS]){
        await q.evaluate(([j,chr])=>{const x=j||paramsJSON();if(!j)Object.assign(x.parameter,chr);applyJSON(JSON.parse(JSON.stringify(x)),'t.json')},[j,CHR]);await ruhig(q,500);
        res[nm][f]=await q.evaluate(()=>({bild:__h(resultRGBA()),json:__h(new TextEncoder().encode(JSON.stringify(paramsJSON().parameter)))}));
      }
      await q.close();
    }
    for(const f of Object.keys(res.neu))pruef(res.alt[f].bild===res.neu[f].bild&&res.alt[f].json===res.neu[f].json,`bitgleich zu 2.32: ${f} `+JSON.stringify([res.alt[f],res.neu[f]]));
  }
  await b.close();console.log(fail.length?`${fail.length} FEHLER`:'alles ok');process.exit(fail.length?1:0);
})();
