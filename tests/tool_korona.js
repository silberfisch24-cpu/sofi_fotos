// Korona-Filter im Tool: schreibt für die eingebauten Beispieldaten je Filter die lineare Fusion und das gefilterte Bild,
// damit vollaufloesung/tests/korona_vergleich.py beide mit korona_filter.py (Skript) vergleicht.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   node tests/tool_korona.js [URL] [Ausgabeordner]
const {chromium}=require('playwright');const fs=require('fs');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html',OUT=process.argv[3]||'korona_test';
(async()=>{
  const b=await chromium.launch(),pg=await b.newPage({viewport:{width:1400,height:900}});
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();
  fs.mkdirSync(OUT,{recursive:true});
  for(const art of ['nrgf','fnrgf','hochpass']){
    const r=await pg.evaluate(art=>{
      const hd=fullHDR(),lin=S.hdrLin;S.p.filterArt=art;const f=koronaFilter(lin);S.p.filterArt='aus';
      const enc=a=>{const u=new Uint8Array(a.buffer,a.byteOffset,a.byteLength);let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)};
      return {w:lin.w,h:lin.h,lin:enc(lin.rgb),f:enc(f.rgb),moon:{cx:S.moon.cx,cy:S.moon.cy,r:S.moon.r,q:S.moon.q||1,phi:S.moon.phi||0},sun:[sunC().x,sunC().y],
        filter:{...filterParams(),art},ms:S.filterMs};
    },art);
    fs.writeFileSync(`${OUT}/${art}_lin.f32`,Buffer.from(r.lin,'base64'));
    fs.writeFileSync(`${OUT}/${art}_tool.f32`,Buffer.from(r.f,'base64'));
    fs.writeFileSync(`${OUT}/${art}.json`,JSON.stringify({w:r.w,h:r.h,moon:r.moon,sun:r.sun,filter:r.filter}));
    console.log(art,`${r.w}×${r.h}`,r.ms+' ms');
  }
  await b.close();
})();
