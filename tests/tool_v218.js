// Test für Tool v2.18: JSON-Import und Export in voller Auflösung über scripts/serve.py.
// Aufruf:  python scripts/serve.py --kein-browser &   dann
//   NODE_PATH=$(npm root -g) node tests/tool_v218.js [URL] [DATEN_JSON DATEN_ORDNER]
// DATEN_*: optional, z. B. /tmp/x/parameter.json /tmp/x/daten aus vollaufloesung/tests/regression_synthetik.py;
// dann wird ein echter Lauf (Auflösung „halb“) gestartet und auf das Ergebnis gewartet.
const {chromium}=require('playwright');const fs=require('fs');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html';
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const pg=await b.newPage({viewport:{width:1500,height:950}});
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();await pg.waitForTimeout(1500);await idle();
  /* (1) JSON-Import: Gamma außerhalb des Bereichs, fehlender Wert, geänderte Zonen und Mond */
  const imp=await pg.evaluate(()=>{
    const j=JSON.parse(JSON.stringify(infoJSON('Test')));j.parameter.gam=2.1;j.parameter.ev=1;delete j.parameter.himmel;
    j.bilder.forEach(b=>b.zoneA=true);j.mond.cx+=1.5;j.ansicht.schwarzeMondscheibe=false;
    __S.p.himmel=1.3;applyJSON(JSON.parse(JSON.stringify(j)),'t.json');
    return {gam:__S.p.gam,ev:__S.p.ev,himmel:__S.p.himmel,himmelStd:DEFP.himmel,zonenA:__S.frames.every(f=>f.zoneA),moonDx:__S.moon.cx-(j.mond.cx-1.5),
      schwarz:document.querySelector('#black').checked,warn:document.querySelector('#status').classList.contains('warn'),msg:__S.msg,gamFeld:document.querySelector('#n_s_gam').value};
  });
  /* (2) Server-API: Prüfung, falscher Ordner, fremde Herkunft */
  const api=await pg.evaluate(async()=>{
    const chk=await (await fetch('api/voll/pruefen')).json();
    const bad=await fetch('api/voll/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({json:infoJSON('x'),ordner:'/gibt/es/nicht'})});
    return {chk,badCode:bad.status};
  });
  const fremd=await fetch(URL_.replace(/[^/]*$/,'')+'api/voll/start',{method:'POST',headers:{Origin:'http://evil.example','Content-Type':'application/json'},body:'{}'}).then(r=>r.status);
  /* DNS-Rebinding: fremder Host-Name, der auf 127.0.0.1 zeigt (Host und Origin gleich) */
  const http=require('http'),u=new URL(URL_),req=(method,path,h)=>new Promise(res=>{const r=http.request({host:u.hostname,port:u.port,method,path,headers:h},x=>{x.resume();res(x.statusCode)});r.end('{}')});
  const rebind={post:await req('POST','/api/voll/start',{Host:'evil.test:'+u.port,Origin:'http://evil.test:'+u.port,'Content-Type':'application/json'}),
    get:await req('GET','/api/voll/pruefen',{Host:'evil.test:'+u.port}),localhost:await req('GET','/api/voll/pruefen',{Host:'localhost:'+u.port})};
  const r={imp,api:{...api,fremd,rebind}};
  /* (3) optional echter Lauf */
  if(process.argv[4]){
    const j=JSON.parse(fs.readFileSync(process.argv[3],'utf8')),ordner=process.argv[4];
    r.lauf=await pg.evaluate(async([j,ordner])=>{
      const s=await (await fetch('api/voll/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({json:j,ordner,aufloesung:'halb'})})).json();
      if(!s.id)return s;
      for(let i=0;i<600;i++){await new Promise(r=>setTimeout(r,1000));const st=await (await fetch('api/voll/status?id='+s.id)).json();if(!st.laeuft){
        const d=st.dateien.find(n=>n.endsWith('.png'));const len=d?(await (await fetch(`api/voll/datei?id=${s.id}&name=${d}`)).arrayBuffer()).byteLength:0;
        return {code:st.code,dateien:st.dateien,pngBytes:len,letzte:st.zeilen.slice(-2)}}}
      return {timeout:true};
    },[j,ordner]);
  }
  console.log(JSON.stringify(r,null,1));
  const ok=imp.gam===2.1&&imp.ev===1&&imp.himmel===imp.himmelStd&&imp.zonenA&&Math.abs(imp.moonDx-1.5)<1e-6&&!imp.schwarz&&imp.warn&&imp.gamFeld==='2.10'
    &&api.chk.skript===true&&api.badCode===400&&fremd===403&&rebind.post===403&&rebind.get===403&&rebind.localhost===200&&(!r.lauf||(r.lauf.code===0&&r.lauf.pngBytes>1000));
  console.log(ok?'OK':'FEHLER');await b.close();process.exit(ok?0:1);
})();
