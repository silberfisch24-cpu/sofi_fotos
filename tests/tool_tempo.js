// Tempo-Umbau (ab v2.34): Die schnellen Fassungen müssen bitgleich zu den alten (bis v2.33) rechnen.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_tempo.js RAWORDNER [URL]
// RAWORDNER: eine Serie CR3 (z. B. IMG_9380–9386). Lädt sie bei RAW halber Größe und vergleicht im selben Seitenzustand
// die alten Funktionen (unten als Text, Stand v2.33) mit den neuen: moonCandidates (mit Startpunkt und Rasterstart,
// alle Bilder × Schwellen) und chromaWarp (alle Bilder, mit/ohne Querfarbfehler, mit Farbversatz). Dazu die Laufzeiten.
// Ab v2.36: RAW nativ über serve.py (rawpy) gegen LibRaw-WASM bitweise (RAWORDNER = Ordner auf dem Server-Rechner).
// Ab v2.35 zusätzlich: Bildvorbereitung (Hot-Pixel, Verkleinern, Vignettierung) und chromaWarp im Worker-Pool gegen den Hauptthread.
const {chromium}=require('playwright');const fs=require('fs'),path=require('path');
const DIR=process.argv[2],URL_=process.argv[3]||'http://127.0.0.1:8765/finsternis-fusion.html';
const files=fs.readdirSync(DIR).filter(f=>/\.(cr3|cr2|nef|arw|dng)$/i.test(f)).sort().slice(0,7).map(f=>path.join(DIR,f));
const ALT=String.raw`
window.moonCandidatesAlt=function(seed){
  const W=S.W,H=S.H,P=W*H;
  const ex=exps(),order=S.frames.map((_,i)=>i).sort((a,b)=>ex[a]-ex[b]);
  const mask=new Uint8Array(P),stack=new Int32Array(P),cands=[];
  for(const i of order)for(const thr of [0.015,0.004,0.001,0.0003]){
    const al=S.frames[i].al;
    const dark=p=>{const o=p*ST;return al[o+3]>0&&lumAt(al,o)<thr};
    const seen=new Uint8Array(P);
    const seeds=[];
    if(seed)seeds.push(Math.round(seed[1])*W+Math.round(seed[0]));
    else for(let y=8;y<H-8;y+=12)for(let x=8;x<W-8;x+=12)seeds.push(y*W+x);
    for(const sp of seeds){
      const sx=sp%W,sy=(sp/W)|0;
      if(sx<1||sy<1||sx>=W-1||sy>=H-1||seen[sp]||!dark(sp))continue;
      mask.fill(0);let sp2=0,cnt=0,border=false;stack[sp2++]=sp;mask[sp]=1;
      while(sp2>0){
        const p=stack[--sp2];cnt++;seen[p]=1;
        const x=p%W,y=(p/W)|0;
        if(x===0||y===0||x===W-1||y===H-1){border=true;continue}
        for(const q of [p-1,p+1,p-W,p+W]){if(!mask[q]&&dark(q)){mask[q]=1;stack[sp2++]=q}}
      }
      if(border||cnt<400||cnt>0.6*P)continue;
      const pts=[];
      for(let p=0;p<P;p++){if(!mask[p])continue;const x=p%W,y=(p/W)|0;if(!mask[p-1]||!mask[p+1]||!mask[p-W]||!mask[p+W])pts.push(x,y)}
      const c=fitCircle(Float64Array.from(pts));
      if(!c||c.r<10)continue;
      const fill=cnt/(Math.PI*c.r*c.r),score=c.rms/c.r+Math.abs(1-fill)*0.5;
      cands.push({c,i,cnt,score,thr});
    }
  }
  return cands;
};
window.chromaWarpAlt=function(cam,L,disp,useTca){
  const W=S.W,H=S.H,tmp=new Float32Array(W*H);
  for(const c of [0,2]){
    const src=chromaSource(L,c,disp&&disp.angewandt?(c===0?disp.Rv:disp.Bv):null,useTca,true);
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      const [u,v]=src(x,y),ix=Math.floor(u),iy=Math.floor(v);
      const cx=clamp(ix,0,W-2),cy=clamp(iy,0,H-2),fx=clamp(u-cx,0,1),fy=clamp(v-cy,0,1),i00=cy*W+cx;
      const a=cam[i00*3+c],b=cam[(i00+1)*3+c],e=cam[(i00+W)*3+c],g=cam[(i00+W+1)*3+c];
      let val;
      if(cx>=1&&cy>=1&&cx<W-2&&cy<H-2){const wx=crw(fx),wy=crw(fy);val=0;
        for(let j=0;j<4;j++){const rb=(i00+(j-1)*W-1)*3+c;val+=wy[j]*(wx[0]*cam[rb]+wx[1]*cam[rb+3]+wx[2]*cam[rb+6]+wx[3]*cam[rb+9])}
        const lo=Math.min(a,b,e,g),hi=Math.max(a,b,e,g);val=val<lo?lo:val>hi?hi:val}
      else val=(a*(1-fx)+b*fx)*(1-fy)+(e*(1-fx)+g*fx)*fy;
      tmp[y*W+x]=val;
    }
    for(let p=0;p<W*H;p++)cam[p*3+c]=tmp[p];
  }
};`;
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const fail=[];
  const pg=await b.newPage({viewport:{width:1500,height:950}});pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  pg.on('dialog',d=>d.accept());await pg.goto(URL_);
  await pg.selectOption('#work','99999');
  await pg.setInputFiles('#file',files);
  await pg.waitForFunction(()=>__S.frames.length&&__S.moon.ok&&__S.hdr&&!__S.busy,null,{timeout:900000,polling:500});
  await pg.addScriptTag({content:ALT});
  const r=await pg.evaluate(()=>{
    const out={W:__S.W,H:__S.H,ms:{}};const tm=(k,f)=>{const t=performance.now();const v=f();out.ms[k]=(out.ms[k]||0)+performance.now()-t;return v};
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    /* Mondsuche: mit Startpunkt in der Scheibe, Startpunkt daneben und Rasterstart */
    const m=__S.moon,seeds=[[m.cx,m.cy],[m.cx+3*m.r,m.cy],null];out.mond=[];
    for(const sd of seeds){const a=tm('mondAlt',()=>moonCandidatesAlt(sd)),n=tm('mondNeu',()=>moonCandidates(sd));out.mond.push({n:a.length,gleich:same(a,n)})}
    /* Farbversatz-Abtastung auf Kopien von f.cam */
    const L=__S.lens,f0=__S.farbv||{};out.chroma=[];
    const fake={angewandt:true,Rv:[0.37,-0.21],Bv:[-0.44,0.18]};
    for(const [disp,tca] of [[null,true],[null,false],[fake,true],[f0,true]]){
      let ok=true;
      for(const f of __S.frames){const a=new Float32Array(f.cam),n=new Float32Array(f.cam);
        tm('chromaAlt',()=>chromaWarpAlt(a,L,disp,tca));tm('chromaNeu',()=>chromaWarp(n,L,disp,tca));
        const ua=new Uint32Array(a.buffer),un=new Uint32Array(n.buffer);for(let i=0;i<ua.length;i++)if(ua[i]!==un[i]){ok=false;break}}
      out.chroma.push(ok);
    }
    out.lens=!!L;
    return out;
  });
  /* Worker-Pool (v2.35): Bildvorbereitung und chromaWarp im Pool gegen den Hauptthread, bitweise */
  const r2=await pg.evaluate(async()=>{
    const out={ms:{}},eq=(a,b)=>{if(a.length!==b.length)return false;const ua=new Uint8Array(a.buffer,a.byteOffset,a.byteLength),ub=new Uint8Array(b.buffer,b.byteOffset,b.byteLength);for(let i=0;i<ua.length;i++)if(ua[i]!==ub[i])return false;return true};
    const files=__S.series[__S.cur].files,hot0=__S.hotN;
    let t=performance.now();const P=await withMaybeLib(files,call=>decodeFiles(files,call,false));out.ms.prepPool=performance.now()-t;const hotP=__S.hotN;
    const orig=window.poolInit;window.poolInit=()=>false;
    t=performance.now();let M;try{M=await withMaybeLib(files,call=>decodeFiles(files,call,false))}finally{window.poolInit=orig}out.ms.prepHaupt=performance.now()-t;
    out.prep=P.every((f,i)=>eq(f.cam,M[i].cam)&&eq(f.clip,M[i].clip)&&eq(f.mx,M[i].mx));out.hot=[hotP,__S.hotN,hot0];
    const L=__S.lens,disp=__S.farbv||{angewandt:true,Rv:[0.37,-0.21],Bv:[-0.44,0.18]};
    t=performance.now();const W=await Promise.all(P.map((f,i)=>poolRun({op:'chroma',id:i,W:__S.W,H:__S.H,L,disp,tca:true,cam:f.cam.slice()},[]).then(r=>r.cam)));out.ms.chromaPool=performance.now()-t;
    t=performance.now();out.chroma=P.every((f,i)=>{const c=f.cam.slice();chromaWarp(c,L,disp,true);return eq(c,W[i])});out.ms.chromaHaupt=performance.now()-t;
    out.pool=poolSize();return out;
  });
  console.log(`Pool ${r2.pool} Worker: Vorbereitung gleich ${r2.prep}, Hot-Pixel ${r2.hot[0]}/${r2.hot[1]} (Laden ${r2.hot[2]}), chromaWarp gleich ${r2.chroma}`);
  if(!r2.prep)fail.push('Vorbereitung Pool ≠ Hauptthread');if(r2.hot[0]!==r2.hot[1]||r2.hot[0]!==r2.hot[2])fail.push('Hot-Pixel-Zahl');if(!r2.chroma)fail.push('chromaWarp Pool ≠ Hauptthread');
  for(const k in r2.ms)console.log(`${k}: ${(r2.ms[k]/1000).toFixed(2)} s`);
  /* RAW nativ (v2.36): serve.py/rawpy gegen LibRaw-WASM, alle Dateien bitweise; braucht rawpy auf dem Server */
  const r3=await pg.evaluate(async dir=>{
    await nativInit();if(!NATIV.ok)return {aus:NATIV.grund};
    document.getElementById('vollordner').value=dir;
    const files=__S.series[__S.cur].files,o={gleich:0,n:files.length,ms:{nativ:0,wasm:0},libraw:NATIV.libraw};
    for(const f of files){let t=performance.now();const a=await rawNativ(f);o.ms.nativ+=performance.now()-t;
      t=performance.now();const b=await withLib(async call=>{await call('open',new Uint8Array(await f.arrayBuffer()),RAW_OPTS);return call('imageData')});o.ms.wasm+=performance.now()-t;
      if(a&&a.width===b.width&&a.height===b.height&&a.data.length===b.data.length&&a.data.every((v,i)=>v===b.data[i]))o.gleich++}
    /* falscher Ordner → null (WASM), keine Ausnahme */
    document.getElementById('vollordner').value=dir+'/gibt-es-nicht';o.fehlt=await rawNativ(files[0]);
    return o;
  },DIR);
  if(r3.aus)console.log('RAW nativ nicht geprüft:',r3.aus);
  else{console.log(`RAW nativ (LibRaw ${r3.libraw}): ${r3.gleich}/${r3.n} Dateien bitgleich zu WASM, nativ ${(r3.ms.nativ/1000).toFixed(2)} s, WASM ${(r3.ms.wasm/1000).toFixed(2)} s (nacheinander); falscher Ordner → ${r3.fehlt}`);
    if(r3.gleich!==r3.n)fail.push('RAW nativ ≠ WASM');if(r3.fehlt!==null)fail.push('falscher Ordner nicht abgefangen')}
  console.log(`${r.W}×${r.H}, Objektiv-Daten ${r.lens}`);
  r.mond.forEach((m,i)=>{console.log(`Mondsuche Start ${['in der Scheibe','daneben','Raster'][i]}: ${m.n} Kandidaten, gleich ${m.gleich}`);if(!m.gleich)fail.push('moonCandidates '+i)});
  r.chroma.forEach((ok,i)=>{console.log(`chromaWarp Fall ${i+1}: gleich ${ok}`);if(!ok)fail.push('chromaWarp '+(i+1))});
  if(!r.lens)fail.push('keine Objektivdaten (RAW nötig)');
  for(const k in r.ms)console.log(`${k}: ${(r.ms[k]/1000).toFixed(2)} s`);
  await b.close();console.log(fail.length?'FEHLER: '+fail.join(', '):'alles OK');process.exit(fail.length?1:0);
})();
