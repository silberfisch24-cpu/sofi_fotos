// Test der Neuerungen in Tool v2.12. Aufruf wie tool_regression.js:
//   python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_v212.js [URL]
// Prüft: (1) Hot-Pixel-Filter entfernt eine einzelne Photosite, lässt einen Stern (alle Kanäle, Airy-Breite) stehen,
// (2) „Himmel abziehen“: konstanter Himmel unter der Beispielkorona wird schwarz, CPU = GPU,
// (3) Zahleneingabe in Anzeigeeinheit (%), (4) Serien-Registrierung auf der inneren Korona gegen die
// Wahrheit der Beispieldaten (Serie 2: 0,6°, Versatz 38/−14 px), alter Ring 1,15…4 R zum Vergleich.
const {chromium}=require('playwright');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html';
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const pg=await b.newPage({viewport:{width:1500,height:950}});
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  const hot=await pg.evaluate(()=>{
    const w=60,h=60,d=new Uint16Array(w*h*3);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<3;c++)d[(y*w+x)*3+c]=1000+10*x+((x*7+y*13+c*5)%11);
    d[(10*w+10)*3]=20000;/* defekte Rot-Photosite */
    const sg=0.7;/* Stern: Gauß, σ = 0,7 Halbgrößen-Pixel (Airy f/8 ≈ 11 µm ≈ 1,7 px halb) */
    for(let y=27;y<34;y++)for(let x=27;x<34;x++){const g=Math.exp(-((x-30.2)**2+(y-30)**2)/(2*sg*sg));for(let c=0;c<3;c++)d[(y*w+x)*3+c]+=Math.round(20000*g*[1,0.9,0.8][c])}
    const star=d[(30*w+30)*3+1],n=hotPixels({w,h,ch:3,data:d});
    return {n,hotNachher:d[(10*w+10)*3],sternErhalten:d[(30*w+30)*3+1]===star};
  });
  await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();await pg.waitForTimeout(1500);await idle();
  const sky=await pg.evaluate(async()=>{
    const S=__S,hd=S.hdr,P=hd.w*hd.h,s0=0.05*Math.max(...Array.from(hd.rgb.subarray(0,3*P)).filter(isFinite).slice(0,1));
    let mx=0;for(let i=0;i<P*3;i++)if(hd.rgb[i]>mx)mx=hd.rgb[i];
    const sk=2e-4*mx;for(let i=0;i<P*3;i++)hd.rgb[i]+=sk;/* konstanter Himmel */
    computeProfile();
    const corner=(o)=>{let s=0,n=0;for(let y=0;y<20;y++)for(let x=0;x<20;x++){const q=(y*hd.w+x)*4;s+=o[q+1];n++}return s/n};
    const ring=(o)=>{const R=S.moon.r/hd.s,cx=S.moon.cx/hd.s,cy=S.moon.cy/hd.s;let s=0,n=0;for(let a=0;a<360;a+=3){const x=Math.round(cx+1.6*R*Math.cos(a*Math.PI/180)),y=Math.round(cy+1.6*R*Math.sin(a*Math.PI/180));s+=o[(y*hd.w+x)*4+1];n++}return s/n};
    const res={himmelGeschaetzt:S.prof.sky0/sk};
    for(const h of [0,1]){S.p.himmel=h;const o=toneRGB(hd.rgb,hd.w,hd.h,hd.s,8);res['ecke_'+h]=corner(o);res['ring16R_'+h]=ring(o)}
    if(GPU.ok){GPU.hdrSrc=null;const g=await gpuTone(hd),c=toneRGB(hd.rgb,hd.w,hd.h,hd.s,8);let m=0;for(let i=0;i<g.length;i++)m=Math.max(m,Math.abs(g[i]-c[i]));res.gpuCpuMax=m}
    return res;
  });
  const num={};await pg.evaluate(()=>{
    const f=(id,v)=>{const e=document.querySelector('#n_s_'+id);e.value=v;e.dispatchEvent(new Event('change'))};
    f('lo','0.55');f('q','1.2');
  });
  await idle();await pg.waitForTimeout(800);await idle();
  Object.assign(num,await pg.evaluate(()=>{const e=document.querySelector('#n_s_ev');e.value='1.25';e.dispatchEvent(new Event('change'));
    return {ev:__S.p.ev,lo:__S.p.lo,q:__S.moon.q,anzeigeQ:document.querySelector('#n_s_q').value}}));
  await idle();
  const reg=await pg.evaluate(async()=>{
    await makeDemo(2);
    const out={};
    for(const [name,d0,d1] of [['neu',REG.D0,REG.D1],['alt',1.15,4]]){
      while(__S.busy||__S.pipe)await new Promise(r=>setTimeout(r,200));
      REG.D0=d0;REG.D1=d1;__S.series.forEach(s=>s.res=null);
      await computeSeries();
      const s=__S.series[1].res;if(!s){out[name]=null;continue}
      const r=s.reg,th=r.th*Math.PI/180,c=s.reg_c||{x:__S.moon.cx,y:__S.moon.cy};
      /* Wahrheit: q = R(0,6°)(p − Bildmitte) + Bildmitte + (38, −14); Fehler an Punkten auf 1,5 R und 3 R */
      const rt=0.6*Math.PI/180,c0={x:__S.W/2,y:__S.H/2};let e=0;
      for(const k of [1.5,3])for(let a=0;a<360;a+=45){const px=c.x+k*__S.moon.r*Math.cos(a*Math.PI/180),py=c.y+k*__S.moon.r*Math.sin(a*Math.PI/180);
        const tx=Math.cos(rt)*(px-c0.x)-Math.sin(rt)*(py-c0.y)+c0.x+38,ty=Math.sin(rt)*(px-c0.x)+Math.cos(rt)*(py-c0.y)+c0.y-14;
        const qx=Math.cos(th)*(px-c.x)-Math.sin(th)*(py-c.y)+c.x+r.tx,qy=Math.sin(th)*(px-c.x)+Math.cos(th)*(py-c.y)+c.y+r.ty;
        e=Math.max(e,Math.hypot(qx-tx,qy-ty))}
      out[name]={thGrad:r.th,maxFehlerPx:e};
    }
    REG.D0=1.25;REG.D1=2.5;return out;
  });
  const r={hot,sky,num,reg};console.log(JSON.stringify(r,null,1));
  const ok=hot.n===1&&hot.hotNachher<1200&&hot.sternErhalten&&sky.ecke_1<=1&&sky.ecke_0>sky.ecke_1+2&&sky.ring16R_1>20&&(sky.gpuCpuMax==null||sky.gpuCpuMax<=1)
    &&Math.abs(num.ev-1.25)<1e-9&&Math.abs(num.lo-0.0055)<1e-9&&Math.abs(num.q-0.988)<1e-9&&reg.neu&&reg.neu.maxFehlerPx<0.5;
  console.log(ok?'OK':'FEHLER');await b.close();process.exit(ok?0:1);
})();
