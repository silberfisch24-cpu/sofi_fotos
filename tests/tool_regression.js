// Regressionstest für tool/finsternis-fusion.html mit den eingebauten Beispieldaten (demoFrames, mit Wahrheitswerten).
// Prüft: Ausrichtung, Mondmitte/-radius, gemessene Belichtungen, CPU- gegen GPU-Fusion, Fallback bei Überbelichtung.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   node tests/tool_regression.js [URL]
// Braucht Node mit Playwright (npm i playwright). GPU über SwiftShader, falls keine echte GPU da ist.
const {chromium}=require('playwright');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html';
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const pg=await b.newPage({viewport:{width:1500,height:950}});
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();await pg.waitForTimeout(1500);await idle();
  const r=await pg.evaluate(async()=>{
    const S=__S,fr=S.frames,ref=fr[S.ref].demoTrue,t=S.demoTruth;
    /* In den Beispieldaten wandert die Korona gegenüber dem Mond um (0,1; 0,04) px je Bild (Mondbewegung).
       Die Ausrichtung folgt der hellen Korona, daher ist das die Sollverschiebung. */
    const k0=S.ref,al=fr.map((f,i)=>Math.hypot(f.dx-(f.demoTrue.dx-ref.dx+0.1*(f.id-k0)),f.dy-(f.demoTrue.dy-ref.dy+0.04*(f.id-k0))));
    const ex=exps(),e0=ex[S.ref]/fr[S.ref].demoTrue.jit;
    const expErr=fr.map((f,i)=>Math.abs(ex[i]/(f.t*f.demoTrue.jit)/(ex[S.ref]/(fr[S.ref].t*ref.jit))-1));
    const moon={dc:Math.hypot(S.moon.cx-t.cx,S.moon.cy-t.cy),dr:Math.abs(S.moon.r-t.r)};
    let gpu=null,cpu=mergeFrames(1,false),diff=null;
    if(gpuUse()){gpu=await gpuMerge(false);let m=0,n=0;for(let i=0;i<cpu.rgb.length;i++){const a=cpu.rgb[i],b=gpu.rgb[i];const d=Math.abs(a-b)/Math.max(1e-6,Math.abs(a));if(d>m)m=d;if(d>1e-3)n++}diff={maxRel:m,nOver1e3:n}}
    /* Fallback: Pixel, das in allen Zonen-A-Bildern übersteuert ist, muss aus der kürzesten Belichtung kommen */
    const o=Math.round(S.moon.cy)*S.W+Math.round(S.moon.cx+S.moon.r*1.01);
    for(const f of fr){f.al[o*5+3]=0.5;f.al[o*5+4]=0.99}
    const one=mergeFrames(1,false),i0=fr.map((_,i)=>i).sort((a,b)=>ex[a]-ex[b])[0],emax=Math.max(...ex);
    const want=fr[i0].al[o*5]*emax/ex[i0],got=one.rgb[o*3];
    let gfb=null;if(gpuUse()){GPU.frKeys=null;/* Texturen neu hochladen, al selbst nicht neu berechnen */const g2=await gpuMerge(false);gfb=g2.rgb[o*3]}
    return {gpu:gpuUse(),align:al,expErr,moon,diff,fallback:{want,got,gpu:gfb}};
  });
  console.log(JSON.stringify(r,null,1));
  const fail=[];
  if(Math.max(...r.align)>0.1)fail.push('Ausrichtung > 0,1 px');
  if(Math.max(...r.expErr)>0.01)fail.push('Belichtung > 1 %');
  if(r.moon.dc>0.1||r.moon.dr>0.1)fail.push('Mond > 0,1 px');
  if(r.diff&&r.diff.maxRel>1e-3)fail.push('CPU ≠ GPU');
  if(Math.abs(r.fallback.got/r.fallback.want-1)>1e-4)fail.push('Fallback CPU');
  if(r.fallback.gpu!=null&&Math.abs(r.fallback.gpu/r.fallback.want-1)>1e-3)fail.push('Fallback GPU');
  console.log(fail.length?'FEHLER: '+fail.join(', '):'OK');
  await b.close();process.exit(fail.length?1:0);
})();
