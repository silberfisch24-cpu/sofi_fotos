// Korona-Filter im Tool: schreibt für die eingebauten Beispieldaten je Filter die lineare Fusion und das gefilterte Bild,
// damit vollaufloesung/tests/korona_vergleich.py beide mit korona_filter.py (Skript) vergleicht.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   node tests/tool_korona.js [URL] [Ausgabeordner] [FNRGF-Ordnung]
const {chromium}=require('playwright');const fs=require('fs');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html',OUT=process.argv[3]||'korona_test',ORD=process.argv[4]?Number(process.argv[4]):null;
(async()=>{
  const b=await chromium.launch(),pg=await b.newPage({viewport:{width:1400,height:900}});
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();
  fs.mkdirSync(OUT,{recursive:true});
  /* fnrgf_himmelvor (v2.22): FNRGF mit „Himmel vor dem Filter“, Regler Himmel 1; dazu Himmel, σ, ε und bw für das Skript */
  for(const fall of ['nrgf','fnrgf','hochpass','fnrgf_himmelvor']){
    const r=await pg.evaluate(([fall,ord])=>{
      const art=fall.split('_')[0],vor=fall.endsWith('_himmelvor'),alt={vor:S.p.himmelVorFilter,h:S.p.himmel,o:S.p.filterOrdnung};if(ord)S.p.filterOrdnung=ord;
      const hd=fullHDR(),lin=S.hdrLin;S.p.filterArt=art;S.p.himmelVorFilter=vor;if(vor)S.p.himmel=1;
      const f=koronaFilter(lin),hv=S.himmelVor;S.p.filterArt='aus';S.p.himmelVorFilter=alt.vor;S.p.himmel=alt.h;S.p.filterOrdnung=alt.o;S.himmelVor=null;
      if(vor&&!hv)throw new Error('Himmel vor dem Filter hat nicht gewirkt');
      const enc=a=>{const u=new Uint8Array(a.buffer,a.byteOffset,a.byteLength);let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)};
      return {w:lin.w,h:lin.h,lin:enc(lin.rgb),f:enc(f.rgb),moon:{cx:S.moon.cx,cy:S.moon.cy,r:S.moon.r,q:S.moon.q||1,phi:S.moon.phi||0},sun:[sunC().x,sunC().y],
        filter:{...filterParams(),art,...(ord?{ordnung:ord}:{})},ms:S.filterMs,
        himmelVor:hv?{himmel:1,sky:hv.sky,sig:hv.sig,eps:hv.eps,bw:Math.max(1,1.5/lin.s),step:lin.w*lin.h>3e6?2:1}:null};
    },[fall,ORD]);
    const art=fall;
    fs.writeFileSync(`${OUT}/${art}_lin.f32`,Buffer.from(r.lin,'base64'));
    fs.writeFileSync(`${OUT}/${art}_tool.f32`,Buffer.from(r.f,'base64'));
    fs.writeFileSync(`${OUT}/${art}.json`,JSON.stringify({w:r.w,h:r.h,moon:r.moon,sun:r.sun,filter:r.filter,himmelVor:r.himmelVor}));
    console.log(art,`${r.w}×${r.h}`,r.ms+' ms');
  }
  await b.close();
})();
