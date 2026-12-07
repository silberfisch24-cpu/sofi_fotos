// Gibt die vom Tool (LibRaw-WASM) dekodierten Rohwerte einer RAW-Datei als JSON aus: Mittelwert und Stichprobenpixel.
// Wird von tests/raw_linear_check.py aufgerufen und dort mit rawpy (LibRaw, gamma=(1,1)) verglichen.
// Achtung: nutzt die globalen Funktionen/Konstanten der Tool-Seite (createLib, RAW_OPTS). Wer app.js
// modularisiert, muss sie hier weiter erreichbar machen, sonst schlägt der Test fehl.
// Aufruf: node tests/raw_dekodierung.js <URL der Tool-Seite> <URL der RAW-Datei, gleiche Herkunft>
const {chromium}=require('playwright');
(async()=>{
  const [page,raw]=process.argv.slice(2);
  const b=await chromium.launch();const pg=await b.newPage();
  await pg.goto(page);
  const r=await pg.evaluate(async(raw)=>{
    const buf=await (await fetch(raw)).arrayBuffer(),L=createLib();
    try{
      await L.call('open',new Uint8Array(buf),RAW_OPTS);
      const img=await L.call('imageData'),d=img.data,W=img.width,H=img.height,pts=[];
      for(let k=0;k<200;k++){const x=Math.floor((k*7919)%W),y=Math.floor((k*104729)%H),q=(y*W+x)*3;pts.push([x,y,d[q],d[q+1],d[q+2]])}
      return {W,H,pts};
    }finally{L.close()}
  },raw);
  console.log(JSON.stringify(r));await b.close();
})();
