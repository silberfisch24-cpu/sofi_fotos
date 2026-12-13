// Test für Tool v2.27: Plausibilitäts-Hinweis je Serie (plausiSerie, gleiche Schwellen wie plausi_serie im Skript).
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_v227.js [URL]
const {chromium}=require('playwright');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html';
(async()=>{
  const b=await chromium.launch();const fail=[];
  const pg=await b.newPage();pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  await pg.goto(URL_);await pg.waitForFunction(()=>typeof plausiSerie==='function');
  const F=[
    [{th:-0.02,k:1.01},{verworfenAnteil:0.007},''],                          // normale Serie (18-Serien-Lauf, S5)
    [{th:-0.01,k:0.8963},{verworfenAnteil:0.10},''],                         // S17 im Tool: noch unauffällig
    [{th:-0.29,k:0.5127},{verworfenAnteil:0.83},'Drehung -0.29°, Helligkeit ×0.51, κσ 83 % verworfen'],   // S18
    [{th:0.1001,k:1},null,'Drehung 0.10°'],
    [{th:0,k:1.34},null,'Helligkeit ×1.34'],
    [null,{verworfenAnteil:0.21},'κσ 21 % verworfen'],
    [null,null,''],
  ];
  for(const [r,ki,soll] of F){
    const ist=await pg.evaluate(([r,ki])=>plausiSerie(r,ki),[r,ki]);
    console.log(JSON.stringify(r),JSON.stringify(ki),'→',JSON.stringify(ist));
    if(ist!==soll)fail.push(`erwartet ${JSON.stringify(soll)}`);
  }
  const v=await pg.evaluate(()=>VERSION);console.log('Version',v);
  await b.close();console.log(fail.length?'FEHLER: '+fail.join(', '):'alles OK');process.exit(fail.length?1:0);
})();
