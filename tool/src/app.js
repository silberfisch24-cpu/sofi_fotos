
const $=s=>document.querySelector(s);
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const sstep=(a,b,x)=>{if(x<=a)return 0;if(x>=b)return 1;const t=(x-a)/(b-a);return t*t*(3-2*t)};
const tick=()=>new Promise(r=>setTimeout(r,0));
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const VERSION='2.9.1';
const ST=5;/* Kanäle je ausgerichtetem Pixel: R,G,B,Gewicht,Rohsättigung */

const S={frames:[],W:0,H:0,work:1400,ref:0,viewFrame:0,view:'result',zoom:'fit',pick:false,demo:false,busy:false,
  moon:{cx:0,cy:0,r:100,q:1,phi:0,ok:false,src:''},sun:{dx:0,dy:0},hdr:null,prof:null,needAuto:false,msg:'',color:null,calib:null,
  series:[],cur:0,useSeries:false,perSeries:7,combMode:'mean',srcInfo:null,
  p:{lo:0.004,hi:0.92,k:1,d0:0.08,d1:0.35,ev:0,bp:0,ks:10,gam:1.0,alpha:0.7,sat:1,search:24,alignMode:'all',meas:true,wbMode:'day',curve:'auto'}};
window.__S=S;

/* ---------- Metadaten und Belichtung ---------- */
function exifExps(fr=S.frames){
  const useIA=fr.length>0&&fr.every(f=>f.iso>0&&f.ap>0);
  return fr.map(f=>Math.max(1e-9,f.t)*(useIA?(f.iso/100)/(f.ap*f.ap):1));
}
function exps(){
  const fr=S.frames,ex=exifExps(fr);
  return fr.map((f,i)=>((S.p.meas&&f.em>0)?f.em:ex[i])*Math.pow(2,f.evc||0));
}
function parseT(s){
  s=String(s).trim().replace(',','.');
  if(s.includes('/')){const [a,b]=s.split('/').map(Number);return b?a/b:NaN}
  return Number(s);
}
function fmtT(t){
  if(!(t>0))return '';
  if(t<1){const n=1/t;if(Math.abs(n-Math.round(n))<0.02*n)return '1/'+Math.round(n)}
  return String(+t.toPrecision(4));
}
function tFromName(n){
  let m=n.match(/(?:^|[_\s-])1[_\/-](\d{1,5})(?=[_\s.\-s]|$)/i);if(m)return 1/Number(m[1]);
  m=n.match(/(\d+(?:[.,]\d+)?)\s*s(?:ec)?(?=[_\s.\-]|$)/i);if(m)return Number(m[1].replace(',','.'));
  return NaN;
}

/* ---------- Dekodieren ---------- */
const srgbLin=v=>v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4);
function curveFn(kind){
  if(kind==='linear')return v=>v;
  if(kind==='g22')return v=>Math.pow(v,2.2);
  if(kind==='g18')return v=>Math.pow(v,1.8);
  return srgbLin;
}
const CLIP=0.985;
function b64u8(s){const b=atob(s),n=b.length,u=new Uint8Array(n);for(let i=0;i<n;i++)u[i]=b.charCodeAt(i);return u}
let libCache=null;
function createLib(){
  /* Die LibRaw-WASM rechnet mit Threads (geteilter Speicher). Das erlaubt der Browser nur, wenn die Seite
     „cross-origin isolated“ ist (Header COOP/COEP). Per Doppelklick (file://) geöffnet ist sie das nicht,
     dann würde die Dekodierung stumm hängen bleiben. */
  if(typeof SharedArrayBuffer==='undefined'||!self.crossOriginIsolated)
    throw new Error('RAW-Dateien lassen sich hier nicht lesen: Die Seite ist nicht „cross-origin isolated“ (geteilter Speicher gesperrt). Tool über start-tool.bat bzw. „python scripts/serve.py“ öffnen. TIFF/JPEG/PNG gehen auch so.');
  if(!libCache){
    const wasm=b64u8(WASM_B64);
    const wsrc=new TextDecoder().decode(b64u8(WORKER_B64));
    libCache={wasm,wsrc};
  }
  const wasmUrl=URL.createObjectURL(new Blob([libCache.wasm],{type:'application/wasm'}));
  const src=libCache.wsrc.replace('new URL("libraw.wasm",import.meta.url).href',JSON.stringify(wasmUrl)).replaceAll('import.meta.url',JSON.stringify(location.href)).replace(/\/\/# sourceMappingURL.*$/,'');
  const srcUrl=URL.createObjectURL(new Blob([src],{type:'text/javascript'}));
  const w=new Worker(srcUrl,{type:'module'});
  let id=0;const pend=new Map();
  w.onmessage=({data:e})=>{const t=pend.get(e.id);if(!t)return;pend.delete(e.id);e.error?t.rej(new Error(e.error)):t.res(e.out)};
  w.onerror=e=>{for(const t of pend.values())t.rej(new Error(e.message||'Worker-Fehler'));pend.clear()};
  const call=(fn,...a)=>new Promise((res,rej)=>{const i=id++;pend.set(i,{res,rej});w.postMessage({id:i,fn,args:a},a.filter(x=>x&&x.buffer instanceof ArrayBuffer).map(x=>x.buffer))});
  return {call,close:()=>{w.terminate();URL.revokeObjectURL(wasmUrl);URL.revokeObjectURL(srcUrl)}};
}
async function withLib(fn){const L=createLib();try{return await fn(L.call)}finally{L.close()}}
/* Mehrere RAW-Dateien gleichzeitig dekodieren: je Datei ein eigener LibRaw-Worker (bis zu 6 parallel) */
async function decodeRawParallel(files,onDone){
  const K=Math.max(1,Math.min(files.length,6,(navigator.hardwareConcurrency||4)-1));
  const libs=Array.from({length:K},()=>createLib()),out=new Array(files.length);let next=0,done=0;
  try{
    await Promise.all(libs.map(async L=>{
      while(next<files.length){const n=next++;out[n]=await decodeRaw(files[n],L.call);done++;onDone&&onDone(done,files.length)}
    }));
  }finally{libs.forEach(L=>L.close())}
  return out;
}
/* RAW ohne Weißabgleich und ohne Farbmatrix: Clipping wird pro Rohkanal erkannt,
   Weißabgleich und Matrix folgen danach gemeinsam für alle Bilder in Gleitkomma.
   adjustMaximumThr:0 hält den Weißpunkt fest auf dem Sättigungswert der Kamera; mit dem LibRaw-Standard 0,75
   würde er pro Bild auf das hellste Pixel gesetzt, sobald dieses über 75 % liegt (Skalierung und Clip-Erkennung schwanken).
   gamm braucht alle sechs Werte wie LibRaw params.gamm[6]: Der WASM-Wrapper übergeht ein kürzeres Feld stillschweigend
   und wendet dann die Standardkurve BT.709 (0,45/4,5) an. Bis v2.7 waren die RAW-Daten dadurch NICHT linear
   (geprüft gegen rawpy/LibRaw mit gamma=(1,1): mit sechs Werten stimmen die Pixel exakt überein). */
const RAW_OPTS={halfSize:true,outputBps:16,gamm:[1,1,0,0,0,0],noAutoBright:true,useCameraWb:false,useAutoWb:false,userMul:[1,1,1,1],outputColor:0,userQual:0,highlight:0,adjustMaximumThr:0};
function normMul(a){
  if(!a||!(a[1]>0))return null;
  const r=[a[0]/a[1],1,a[2]/a[1]];
  return r.every(v=>v>0&&isFinite(v))?r:null;
}
function validM(M){return M&&M.length>=3&&M.every(r=>r.length>=3&&r.slice(0,3).every(isFinite))&&M.some(r=>r.slice(0,3).some(v=>Math.abs(v)>1e-6))}
async function decodeRaw(file,call){
  const buf=new Uint8Array(await file.arrayBuffer());
  await call('open',buf,RAW_OPTS);
  const meta=await call('metadata',true);
  const img=await call('imageData');
  if(!img||!img.data||!img.width)throw new Error('Das Format dieser RAW-Datei lässt sich im Browser nicht dekodieren. Exportiere sie als lineares 16-Bit-TIFF (z. B. RawTherapee, Profil „linear“).');
  if(img.colors!==3)throw new Error('Unerwartete Kanalzahl im RAW.');
  const cd=meta.color_data||{};
  const M=cd.rgb_cam?cd.rgb_cam.slice(0,3).map(r=>[r[0],r[1],r[2]]):null;
  return {w:img.width,h:img.height,data:img.data,ch:3,clipAt:CLIP,raw:true,
    color:{cam:normMul(cd.cam_mul),pre:normMul(cd.pre_mul),M:validM(M)?M:null},
    meta:{t:meta.shutter>0?meta.shutter:NaN,iso:meta.iso_speed,ap:meta.aperture,ts:meta.timestamp>0?meta.timestamp:0,model:meta.camera_model||''}};
}
function lutFor(kind,n){const f=curveFn(kind),l=new Float32Array(n);for(let i=0;i<n;i++)l[i]=f(i/(n-1));return l}
async function decodeImage(file){
  const sel=S.p.curve;
  if(/\.tiff?$/i.test(file.name)){
    if(!window.UTIF)throw new Error('TIFF-Bibliothek fehlt.');
    const buf=await file.arrayBuffer();
    const ifds=UTIF.decode(buf);const ifd=ifds.find(i=>i.t256&&i.t257)||ifds[0];
    UTIF.decodeImage(buf,ifd);
    const w=ifd.width,h=ifd.height,bps=ifd.t258?ifd.t258[0]:8,spp=ifd.t277?ifd.t277[0]:(ifd.t258?ifd.t258.length:1),pm=ifd.t262?ifd.t262[0]:2,fmt=ifd.t339?ifd.t339[0]:1,d=ifd.data;
    const meta={t:NaN,iso:0,ap:0,ts:0};
    if(pm===2&&spp>=3&&(bps===8||bps===16||(bps===32&&fmt===3))){
      const kind=sel==='auto'?(bps>=16?'linear':'srgb'):sel,f=curveFn(kind),n=w*h,out=new Float32Array(n*3);
      if(bps===8){const l=lutFor(kind,256);for(let i=0;i<n;i++)for(let c=0;c<3;c++)out[i*3+c]=l[d[i*spp+c]]}
      else if(bps===16){const l=lutFor(kind,65536);for(let i=0;i<n;i++)for(let c=0;c<3;c++){const q=(i*spp+c)*2;out[i*3+c]=l[d[q]|(d[q+1]<<8)]}}
      else{const dv=new DataView(d.buffer,d.byteOffset,d.byteLength),le=ifd.isLE!==false;for(let i=0;i<n;i++)for(let c=0;c<3;c++)out[i*3+c]=Math.max(0,dv.getFloat32((i*spp+c)*4,le))
        /* HDR-Gleitkomma: auf das 99,9-%-Perzentil normieren, damit Schwellen (Mondsuche, Gewichte) passen; Werte über 1 bleiben erhalten */
        const smp=[];for(let i=0;i<n;i+=Math.max(1,(n/20000)|0))smp.push(Math.max(out[i*3],out[i*3+1],out[i*3+2]));smp.sort((x,y)=>x-y);
        const sc=smp[Math.floor(smp.length*0.999)]||1;if(sc>0)for(let i=0;i<out.length;i++)out[i]/=sc}
      return {w,h,data:out,ch:3,clipAt:bps===32?1e30:f(bps===8?252/255:CLIP),meta,curve:kind,bits:bps};
    }
    const rgba=UTIF.toRGBA8(ifd),l=lutFor(sel==='auto'?'srgb':sel,256),out=new Float32Array(w*h*3);
    for(let i=0;i<w*h;i++)for(let c=0;c<3;c++)out[i*3+c]=l[rgba[i*4+c]];
    return {w,h,data:out,ch:3,clipAt:l[252],meta,curve:sel,bits:8};
  }
  const bmp=await createImageBitmap(file);
  const c=document.createElement('canvas');c.width=bmp.width;c.height=bmp.height;
  const g=c.getContext('2d',{willReadFrequently:true});g.drawImage(bmp,0,0);
  const id=g.getImageData(0,0,c.width,c.height).data,kind=sel==='auto'?'srgb':sel,l=lutFor(kind,256),n=c.width*c.height,out=new Float32Array(n*3);
  for(let i=0;i<n;i++)for(let c2=0;c2<3;c2++)out[i*3+c2]=l[id[i*4+c2]];
  return {w:c.width,h:c.height,data:out,ch:3,clipAt:l[252],meta:{t:NaN,iso:0,ap:0,ts:0},curve:kind,bits:8};
}
/* Flächenmittelung auf Arbeitsgröße. Ergebnis linear: cam (Kamera-RGB oder lineares RGB), clip (Anteil geclippt), mx (max. Rohkanal) */
function resampleTo(src,dw,dh){
  const sw=src.w,sh=src.h,d=src.data,ch=src.ch,k=d instanceof Float32Array?1:1/65535,thr=src.clipAt;
  const scx=sw/dw,scy=sh/dh;
  const tmp=new Float32Array(dw*sh*5);
  for(let y=0;y<sh;y++){
    const row=y*sw*ch;
    for(let x=0;x<dw;x++){
      const a=x*scx,b=(x+1)*scx;
      const i0=Math.floor(a),i1=Math.min(sw-1,Math.ceil(b)-1);
      let r=0,g=0,bl=0,c=0,m=0,ws=0;
      for(let i=i0;i<=i1;i++){
        const w=Math.min(b,i+1)-Math.max(a,i);if(w<=0)continue;
        const o=row+i*ch,R=d[o]*k,G=d[o+1]*k,B=d[o+2]*k,M=R>G?(R>B?R:B):(G>B?G:B);
        r+=R*w;g+=G*w;bl+=B*w;c+=(M>=thr?1:0)*w;m+=M*w;ws+=w;
      }
      const t=(y*dw+x)*5;tmp[t]=r/ws;tmp[t+1]=g/ws;tmp[t+2]=bl/ws;tmp[t+3]=c/ws;tmp[t+4]=m/ws;
    }
  }
  const cam=new Float32Array(dw*dh*3),clip=new Uint8Array(dw*dh),mx=new Uint16Array(dw*dh);
  for(let y=0;y<dh;y++){
    const a=y*scy,b=(y+1)*scy;
    const j0=Math.floor(a),j1=Math.min(sh-1,Math.ceil(b)-1);
    for(let x=0;x<dw;x++){
      let r=0,g=0,bl=0,c=0,m=0,ws=0;
      for(let j=j0;j<=j1;j++){
        const w=Math.min(b,j+1)-Math.max(a,j);if(w<=0)continue;
        const t=(j*dw+x)*5;r+=tmp[t]*w;g+=tmp[t+1]*w;bl+=tmp[t+2]*w;c+=tmp[t+3]*w;m+=tmp[t+4]*w;ws+=w;
      }
      const o=y*dw+x;
      cam[o*3]=r/ws;cam[o*3+1]=g/ws;cam[o*3+2]=bl/ws;
      clip[o]=Math.round(c/ws*255);mx[o]=Math.round(clamp(m/ws,0,1)*65535);
    }
  }
  return {cam,clip,mx};
}
/* Gemeinsamer Weißabgleich und Farbmatrix für alle Bilder */
function chooseColor(frames,ref){
  const r=frames[ref]||frames[0];
  if(!r||!r.color)return {mul:[1,1,1],M:null,src:'linear (keine RAW-Farbdaten)'};
  const mode=S.p.wbMode;
  let mul=null,src='';
  if(mode==='day'){mul=r.color.pre;src='Tageslicht (Kameraprofil)'}
  if(!mul&&mode!=='each'){mul=r.color.cam;src=`wie aufgenommen in ${r.name}, für alle Bilder gleich`}
  if(!mul&&mode!=='each'){mul=r.color.pre;src='Tageslicht (Kameraprofil)'}
  if(mode==='each')src='je Bild wie aufgenommen (nicht empfohlen)';
  return {mul:mul||[1,1,1],M:r.color.M,src:mul||mode==='each'?src:'ohne Weißabgleich (keine Daten)'};
}
function applyColor(frames,col){
  for(const f of frames){
    const P=f.cam.length/3,out=f.rgb&&f.rgb.length===P*3?f.rgb:new Float32Array(P*3);
    let mul=col.mul,M=col.M;
    if(S.p.wbMode==='each'&&f.color)mul=f.color.cam||f.color.pre||[1,1,1];
    if(!f.color){mul=[1,1,1];M=null}
    const [m0,m1,m2]=mul,cam=f.cam;
    if(M){
      const a=M[0][0]*m0,b=M[0][1]*m1,c=M[0][2]*m2,d=M[1][0]*m0,e=M[1][1]*m1,g=M[1][2]*m2,h=M[2][0]*m0,i2=M[2][1]*m1,j=M[2][2]*m2;
      for(let i=0;i<P;i++){const R=cam[i*3],G=cam[i*3+1],B=cam[i*3+2];out[i*3]=a*R+b*G+c*B;out[i*3+1]=d*R+e*G+g*B;out[i*3+2]=h*R+i2*G+j*B}
    }else{for(let i=0;i<P;i++){out[i*3]=cam[i*3]*m0;out[i*3+1]=cam[i*3+1]*m1;out[i*3+2]=cam[i*3+2]*m2}}
    f.rgb=out;f.dirty=true;
  }
}
const RAWX=/\.(cr3|cr2|crw|dng|arw|nef|nrw|orf|raf|rw2|pef|srw|3fr|iiq)$/i;
function hue(i,n){return `hsl(${Math.round(i/Math.max(1,n)*300)} 70% 55%)`}

async function decodeFiles(files,call,first){
  const out=[];
  const rawIdx=files.map((f,i)=>RAWX.test(f.name)?i:-1).filter(i=>i>=0),pre=new Map();
  if(rawIdx.length>1){
    const t0=performance.now();
    status(`Lese ${rawIdx.length} RAW-Dateien parallel …`,true);await tick();
    const res=await decodeRawParallel(rawIdx.map(i=>files[i]),(d,n)=>status(`RAW dekodiert: ${d}/${n} …`,true));
    rawIdx.forEach((i,k)=>pre.set(i,res[k]));S.decodeMs=Math.round(performance.now()-t0);
  }
  for(let n=0;n<files.length;n++){
    const f=files[n];
    status(`Verarbeite ${f.name} (${n+1}/${files.length}) …`,true);await tick();
    let src=pre.get(n);pre.delete(n);
    if(!src)src=RAWX.test(f.name)?await decodeRaw(f,call):await decodeImage(f);
    if(first&&n===0){
      const sc=Math.min(1,S.work/Math.max(src.w,src.h));
      S.W=Math.round(src.w*sc);S.H=Math.round(src.h*sc);S.srcW=src.w;S.srcH=src.h;
      S.srcInfo={w:src.w,h:src.h,raw:!!src.raw,halfSize:!!src.raw,model:src.meta.model||'',curve:src.curve||'',bits:src.bits||16};
    }else if(src.w!==S.srcW||src.h!==S.srcH){
      throw new Error(`${f.name} hat eine andere Bildgröße (${src.w}×${src.h}) als das erste Bild.`);
    }
    const rs=resampleTo(src,S.W,S.H);
    let t=src.meta.t;if(!(t>0))t=tFromName(f.name);
    out.push({id:n,name:f.name,file:f,cam:rs.cam,clip:rs.clip,mx:rs.mx,color:src.color||null,t:t>0?t:1,tKnown:t>0,evc:0,em:0,iso:src.meta.iso||0,ap:src.meta.ap||0,ts:src.meta.ts||0,zoneA:false,zoneB:true,dx:0,dy:0,al:null,dirty:true});
    await tick();
  }
  return out;
}
async function withMaybeLib(files,fn){return files.filter(f=>RAWX.test(f.name)).length===1?withLib(fn):fn(null)}

async function loadFiles(files){
  files=[...files];if(!files.length||S.busy)return;
  files.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  const N=Math.max(2,S.perSeries|0),groups=[];
  if(files.length>N){for(let i=0;i<files.length;i+=N)groups.push(files.slice(i,i+N))}else groups.push(files);
  const old={frames:S.frames,series:S.series,cur:S.cur};
  setBusy(true);
  try{
    S.series=groups.map((g,i)=>({name:`Serie ${i+1}`,files:g,use:true,res:null}));S.cur=0;S.useSeries=false;
    S.frames=[];S.demo=false;S.hdr=null;
    const out=await withMaybeLib(groups[0],call=>decodeFiles(groups[0],call,true));
    $('#status').classList.remove('warn');
    finishLoad(out);
  }catch(e){
    S.frames=old.frames;S.series=old.series;S.cur=old.cur;S.demo=old.frames.some(f=>f.demoTrue);
    status('Fehler: '+e.message,false);$('#status').classList.add('warn');
  }finally{setBusy(false);renderSeries()}
}
async function loadSeriesInteractive(i){
  const s=S.series[i];if(!s||S.busy)return;
  setBusy(true);
  try{
    let fr;
    if(s.gen)fr=await s.gen();
    else fr=await withMaybeLib(s.files,call=>decodeFiles(s.files,call,false));
    S.cur=i;S.series.forEach(x=>x.res=null);S.useSeries=false;
    finishLoad(fr);
  }catch(e){status('Fehler: '+e.message,false);$('#status').classList.add('warn')}
  finally{setBusy(false);renderSeries()}
}
function prepFrames(frames,tpl){
  const ex0=exifExps(frames),order=frames.map((_,i)=>i).sort((a,b)=>ex0[a]-ex0[b]);
  const fr=order.map(i=>frames[i]),n=fr.length;
  fr.forEach((f,i)=>{f.id=i;f.color2=hue(i,n);f.color_=hue(i,n)});
  fr.forEach((f,i)=>{
    if(tpl&&tpl.length===n){f.zoneA=tpl[i].zoneA;f.zoneB=tpl[i].zoneB;f.evc=tpl[i].evc||0}
    else{f.zoneA=i<Math.ceil(n/2);f.zoneB=true}
  });
  return fr;
}
function finishLoad(frames){
  S.frames=prepFrames(frames,null);
  S.frames.forEach((f,i)=>{f.hue=hue(i,S.frames.length)});
  const n=S.frames.length;
  S.ref=Math.floor((n-1)/2);S.viewFrame=S.ref;S.moon.ok=false;S.sun={dx:0,dy:0};
  S.moon.cx=S.W/2;S.moon.cy=S.H/2;S.moon.r=Math.min(S.W,S.H)*0.2;
  S.color=chooseColor(S.frames,S.ref);applyColor(S.frames,S.color);
  setupGeoSliders();renderTable();renderSeries();
  pipeline();
  histReset(`Import + Grundberechnung: ${n} Bild${n===1?'':'er'}${S.series.length>1?` (${S.series.length} Serien)`:''}`);
}

/* ---------- Beispieldaten ---------- */
function demoFrames(o={}){
  const W=760,H=520,ser=o.ser||0;
  const times=[1/4000,1/1000,1/250,1/60,1/15,1/4,1],jit=[1.05,0.96,1.03,1,0.95,1.04,0.98];
  const drx=[-7.3,-4.6,-2.1,0,2.4,4.9,7.7],dry=[-1.4,-0.9,-0.4,0,0.5,1.0,1.6];
  const ox=o.ox||0,oy=o.oy||0,rot=(o.rot||0)*Math.PI/180,ms=o.ms||[0,0];
  const Mx=W*0.5+6+ms[0],My=H*0.5-4+ms[1],R=120,g=0.01;
  const Sx=W*0.5+6-3,Sy=H*0.5-4-1.5;
  const proms=[2.0,3.6,5.1].map(a=>[W*0.5+6+1.04*R*Math.cos(a),H*0.5-4+1.04*R*Math.sin(a)]);
  let seed=12345+ser*7919;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};
  const randn=()=>{let u=0;for(let i=0;i<6;i++)u+=rnd();return (u-3)*1.4142};
  const frames=[];
  const cr=Math.cos(rot),sr=Math.sin(rot),c0x=W/2,c0y=H/2;
  for(let i=0;i<7;i++){
    const t=times[i],px=drx[i]+ox,py=dry[i]+oy,tt=t*jit[i];
    const sox=Sx+0.1*(i-3),soy=Sy+0.04*(i-3);
    const cam=new Float32Array(W*H*3),clip=new Uint8Array(W*H),mx=new Uint16Array(W*H);
    const model=(u,v,out)=>{
      const dm=Math.hypot(u-Mx,v-My)/R;
      if(dm<1){out[0]=out[1]=out[2]=0.02;return}
      const ds=Math.max(1,Math.hypot(u-sox,v-soy)/R);
      const th=Math.atan2(v-soy,u-sox);
      const mod=1+0.45*Math.sin(3*th+0.7)+0.25*Math.sin(7*th)+0.15*Math.sin(13*th+1);
      const C=800*mod/(ds*ds*ds*Math.sqrt(ds));
      const dsr=Math.hypot(u-sox,v-soy)/R;
      const ang=Math.exp(-Math.pow(Math.atan2(Math.sin(th-2.3),Math.cos(th-2.3)),2)/(2*0.8*0.8));
      const ch=1e5*ang*Math.exp(-Math.max(0,dsr-1)/0.012)*(dsr<1.06?1:0);
      let pr=0;for(const p of proms){const d2=(u-p[0])*(u-p[0])+(v-p[1])*(v-p[1]);pr+=2e4*Math.exp(-d2/(2*5*5))}
      if(o.glare){const gx=Mx+R*Math.cos(-0.7),gy=My+R*Math.sin(-0.7),dg=Math.hypot(u-gx,v-gy)+3;const gl=o.glare*3e6/(dg*dg);out[0]=C+ch+pr+gl;out[1]=C*0.97+ch*0.25+pr*0.3+gl*0.95;out[2]=C*0.9+ch*0.35+pr*0.4+gl*0.85;return}
      out[0]=C+ch+pr;out[1]=C*0.97+ch*0.25+pr*0.3;out[2]=C*0.9+ch*0.35+pr*0.4;
    };
    const e=[0,0,0],acc=[0,0,0];
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      const x1=x-px-c0x,y1=y-py-c0y,u=cr*x1+sr*y1+c0x,v=-sr*x1+cr*y1+c0y;
      const dm=Math.hypot(u-Mx,v-My)/R;
      if(Math.abs(dm-1)<0.03){acc[0]=acc[1]=acc[2]=0;for(let sy=0;sy<2;sy++)for(let sx=0;sx<2;sx++){model(u+(sx-0.5)*0.5,v+(sy-0.5)*0.5,e);acc[0]+=e[0]/4;acc[1]+=e[1]/4;acc[2]+=e[2]/4}}
      else{model(u,v,e);acc[0]=e[0];acc[1]=e[1];acc[2]=e[2]}
      let m=0;const o=y*W+x;
      for(let c=0;c<3;c++){
        const L=acc[c]*g*tt;
        let val=L+Math.sqrt(Math.max(L,0)/30000)*randn()+0.0008*randn();
        val=Math.round(clamp(val,0,1)*16383)/16383;
        if(val>m)m=val;cam[o*3+c]=val;
      }
      clip[o]=m>=CLIP?255:0;mx[o]=Math.round(m*65535);
    }
    frames.push({id:i,name:`${o.prefix||'Beispiel'} ${fmtT(t)} s`,file:null,cam,clip,mx,color:null,t,tKnown:true,evc:0,em:0,iso:200,ap:8,ts:1000+ser*40+i*6,zoneA:false,zoneB:true,dx:0,dy:0,al:null,dirty:true,demoTrue:{dx:px,dy:py,jit:jit[i]}});
  }
  return {frames,W,H,truth:{cx:Mx,cy:My,r:R}};
}
async function makeDemo(nSeries=1){
  if(S.busy)return;
  setBusy(true);
  try{
    status('Erzeuge Beispielbilder …',true);await tick();
    const d=demoFrames({ser:0,prefix:nSeries>1?'S1':'Beispiel'});
    S.W=d.W;S.H=d.H;S.srcW=d.W;S.srcH=d.H;S.demo=true;S.demoTruth=d.truth;
    S.srcInfo={w:d.W,h:d.H,raw:false,halfSize:false,model:'Beispieldaten',curve:'linear',bits:16};
    const par=[null,{ox:0,oy:0,rot:0,ms:[0,0]},{ox:38,oy:-14,rot:0.6,ms:[2.5,0.8]},{ox:74,oy:-30,rot:1.2,ms:[5,1.6],glare:1}];
    S.series=[{name:'Serie 1',use:true,res:null,gen:async()=>demoFrames({ser:0,prefix:nSeries>1?'S1':'Beispiel'}).frames}];
    for(let s=1;s<nSeries;s++){const pp=par[s+1]||par[3];S.series.push({name:`Serie ${s+1}`,use:true,res:null,gen:async()=>demoFrames({ser:s,prefix:'S'+(s+1),...pp}).frames})}
    S.cur=0;S.useSeries=false;
    finishLoad(d.frames);
  }finally{setBusy(false);renderSeries()}
}

/* ---------- Ausrichtung ---------- */
const lumAt=(a,o)=>0.2126*a[o]+0.7152*a[o+1]+0.0722*a[o+2];
function buildPyr(f,e){
  const W=S.W,H=S.H,P=W*H,{lo,hi}=S.p;
  const ly=new Float32Array(P),v=new Uint8Array(P);let nv0=0;
  for(let i=0;i<P;i++){
    const y=lumAt(f.rgb,i*3),m=f.mx[i]/65535;
    if(f.clip[i]<64&&y>lo*1.5&&m<hi*0.92){ly[i]=Math.log(y/e);v[i]=1;nv0++}
  }
  const l=[{ly,v,w:W,h:H,nv:nv0}];
  for(let k=0;k<2;k++){
    const a=l[k],w2=a.w>>1,h2=a.h>>1,l2=new Float32Array(w2*h2),v2=new Uint8Array(w2*h2);let cnt=0;
    for(let y=0;y<h2;y++)for(let x=0;x<w2;x++){
      const i0=(2*y)*a.w+2*x,i1=i0+1,i2=i0+a.w,i3=i2+1;
      const nv=a.v[i0]+a.v[i1]+a.v[i2]+a.v[i3];
      if(nv>=2){l2[y*w2+x]=(a.v[i0]*a.ly[i0]+a.v[i1]*a.ly[i1]+a.v[i2]*a.ly[i2]+a.v[i3]*a.ly[i3])/nv;v2[y*w2+x]=1;cnt++}
    }
    l.push({ly:l2,v:v2,w:w2,h:h2,nv:cnt});
  }
  return l;
}
/* Varianz der Log-Differenz bei gegebener Verschiebung. Mindestüberlapp statt Bonus für große Überlappung. */
function ssd(A,B,dx,dy,mask,minCount){
  const w=A.w,h=A.h,al=A.ly,av=A.v,bl=B.ly,bv=B.v;
  const y0=Math.max(0,-dy),y1=Math.min(h,h-dy),x0=Math.max(0,-dx),x1=Math.min(w,w-dx);
  let s=0,s2=0,c=0;
  for(let y=y0;y<y1;y++){
    let ib=y*w+x0,ia=(y+dy)*w+x0+dx;
    for(let x=x0;x<x1;x++,ib++,ia++){
      if(!bv[ib]||!av[ia])continue;
      if(mask&&!mask[ib])continue;
      const d=al[ia]-bl[ib];s+=d;s2+=d*d;c++;
    }
  }
  if(c<minCount)return Infinity;
  return s2/c-(s/c)*(s/c)+1e-5;
}
function makeMask(lv,w,h){
  if(S.p.alignMode!=='annulus'||!S.moon.ok)return null;
  const sc=1<<lv,m=new Uint8Array(w*h),{cx,cy,r}=S.moon;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const d=Math.hypot(x*sc-cx,y*sc-cy)/r;if(d>0.9&&d<1.45)m[y*w+x]=1}
  return m;
}
function alignPair(pi,pk){
  const rad=S.p.search;let bx=0,by=0,be=Infinity;
  for(const lv of [2,1,0]){
    const A=pi[lv],B=pk[lv],mask=makeMask(lv,A.w,A.h);
    let mc=Math.min(A.nv,B.nv);if(mask){let k=0;for(let i=0;i<mask.length;i++)if(mask[i]&&B.v[i])k++;mc=Math.min(mc,k)}
    const minC=Math.max(25,Math.round(0.3*mc));
    const r=lv===2?Math.ceil(rad/4)+1:2;
    const cx0=lv===2?0:bx*2,cy0=lv===2?0:by*2;
    be=Infinity;let nx=cx0,ny=cy0;
    for(let dy=cy0-r;dy<=cy0+r;dy++)for(let dx=cx0-r;dx<=cx0+r;dx++){
      const e=ssd(A,B,dx,dy,mask,minC);if(e<be){be=e;nx=dx;ny=dy}
    }
    if(!isFinite(be))return null;
    bx=nx;by=ny;
  }
  const A=pi[0],B=pk[0],mask=makeMask(0,A.w,A.h);
  let mc=Math.min(A.nv,B.nv);if(mask){let k=0;for(let i=0;i<mask.length;i++)if(mask[i]&&B.v[i])k++;mc=Math.min(mc,k)}
  const minC=Math.max(25,Math.round(0.3*mc));
  const e0=be,em=(dx,dy)=>ssd(A,B,bx+dx,by+dy,mask,minC);
  let sx=0,sy=0;
  const exm=em(-1,0),exp=em(1,0),eym=em(0,-1),eyp=em(0,1);
  if(isFinite(exm)&&isFinite(exp)){const d=exm-2*e0+exp;if(d>1e-12)sx=clamp(0.5*(exm-exp)/d,-0.5,0.5)}
  if(isFinite(eym)&&isFinite(eyp)){const d=eym-2*e0+eyp;if(d>1e-12)sy=clamp(0.5*(eym-eyp)/d,-0.5,0.5)}
  const lk=lkRefine(A,B,bx+sx,by+sy,mask);
  if(lk&&Math.abs(lk.dx-bx)<=1.5&&Math.abs(lk.dy-by)<=1.5)return {dx:lk.dx,dy:lk.dy,err:e0};
  return {dx:bx+sx,dy:by+sy,err:e0};
}
/* Subpixel-Verfeinerung nach Lucas-Kanade: A(x+d) − B(x) = c, Gauss-Newton mit bilinearer Abtastung.
   Die Parabel durch drei ganzzahlige SSD-Werte rastet zu ganzen Pixeln hin ein, das summiert sich über die Kette. */
function lkRefine(A,B,dx,dy,mask){
  const w=A.w,h=A.h,al=A.ly,av=A.v,bl=B.ly,bv=B.v;
  for(let it=0;it<8;it++){
    let h00=0,h01=0,h02=0,h11=0,h12=0,h22=0,g0=0,g1=0,g2=0,n=0;
    const ix=Math.floor(dx),iy=Math.floor(dy),fx=dx-ix,fy=dy-iy;
    for(let y=2;y<h-2;y++){
      const ya=y+iy;if(ya<1||ya>=h-2)continue;
      for(let x=2;x<w-2;x++){
        const ib=y*w+x;if(!bv[ib]||(mask&&!mask[ib]))continue;
        const xa=x+ix;if(xa<1||xa>=w-2)continue;
        const i0=ya*w+xa;
        if(!av[i0]||!av[i0+1]||!av[i0+w]||!av[i0+w+1]||!av[i0-1]||!av[i0+2]||!av[i0-w]||!av[i0+2*w])continue;
        const a00=al[i0],a10=al[i0+1],a01=al[i0+w],a11=al[i0+w+1];
        const v=(a00*(1-fx)+a10*fx)*(1-fy)+(a01*(1-fx)+a11*fx)*fy;
        const gx=((al[i0+1]-al[i0-1])*(1-fx)+(al[i0+2]-al[i0])*fx)*0.5*(1-fy)+((al[i0+w+1]-al[i0+w-1])*(1-fx)+(al[i0+w+2]-al[i0+w])*fx)*0.5*fy;
        const gy=((al[i0+w]-al[i0-w])*(1-fy)+(al[i0+2*w]-al[i0])*fy)*0.5*(1-fx)+((al[i0+w+1]-al[i0-w+1])*(1-fy)+(al[i0+2*w+1]-al[i0+1])*fy)*0.5*fx;
        const r=bl[ib]-v;
        h00+=gx*gx;h01+=gx*gy;h02+=gx;h11+=gy*gy;h12+=gy;h22+=1;g0+=gx*r;g1+=gy*r;g2+=r;n++;
      }
    }
    if(n<50)return null;
    /* 3x3 lösen: [gx gy -1]·[δx δy c] = r  (Konstante c = Belichtungsversatz) */
    const M=[[h00,h01,-h02,g0],[h01,h11,-h12,g1],[-h02,-h12,h22,-g2]];
    for(let c=0;c<3;c++){let pv=c;for(let r=c+1;r<3;r++)if(Math.abs(M[r][c])>Math.abs(M[pv][c]))pv=r;[M[c],M[pv]]=[M[pv],M[c]];
      if(Math.abs(M[c][c])<1e-12)return null;for(let r=0;r<3;r++)if(r!==c){const f=M[r][c]/M[c][c];for(let k=c;k<4;k++)M[r][k]-=f*M[c][k]}}
    const ddx=M[0][3]/M[0][0],ddy=M[1][3]/M[1][1];
    if(!isFinite(ddx)||!isFinite(ddy))return null;
    dx+=clamp(ddx,-0.5,0.5);dy+=clamp(ddy,-0.5,0.5);
    if(Math.abs(ddx)<0.002&&Math.abs(ddy)<0.002)break;
  }
  return {dx,dy};
}
function autoAlign(){
  const n=S.frames.length;if(n<2){S.msg='Für die Ausrichtung braucht es mindestens zwei Bilder.';return}
  const ex=exifExps(),order=[...Array(n).keys()].sort((a,b)=>ex[a]-ex[b]);
  const refPos=order.indexOf(S.ref);
  const pyr=order.map(i=>buildPyr(S.frames[i],ex[i]));
  const sh=new Array(n).fill(null);sh[S.ref]={dx:0,dy:0};
  const bad=[];
  const step=(pos,npos)=>{
    const i=order[pos],k=order[npos],r=alignPair(pyr[pos],pyr[npos]);
    if(!r){bad.push(S.frames[i].name);sh[i]={dx:sh[k].dx,dy:sh[k].dy}}
    else sh[i]={dx:sh[k].dx+r.dx,dy:sh[k].dy+r.dy};
  };
  for(let p=refPos+1;p<n;p++)step(p,p-1);
  for(let p=refPos-1;p>=0;p--)step(p,p+1);
  S.frames.forEach((f,i)=>{f.dx=sh[i].dx;f.dy=sh[i].dy;f.dirty=true});
  S.msg=bad.length?`Kein ausreichender Überlapp bei: ${bad.join(', ')}. Dort bitte von Hand korrigieren.`:`Ausgerichtet an Bild ${S.ref+1}.`;
}
/* Catmull-Rom-Gewichte */
function crw(t){const t2=t*t,t3=t2*t;return [(-t3+2*t2-t)/2,(3*t3-5*t2+2)/2,(-3*t3+4*t2+t)/2,(t3-t2)/2]}
/* Verschieben mit bikubischer Interpolation, begrenzt auf die Nachbarwerte (kein Überschwingen am Mondrand) */
function ensureAligned(){
  const W=S.W,H=S.H,P=W*H;
  for(const f of S.frames){
    if(!f.dirty&&f.al)continue;
    if(!f.al||f.al.length!==P*ST)f.al=new Float32Array(P*ST);
    warpFrame(f.rgb,f.clip,f.mx,W,H,f.dx,f.dy,f.al,ST);
    f.dirty=false;
  }
}

/* ---------- Belichtung aus den Bildern messen ---------- */
function calibrateExposures(){
  const fr=S.frames,n=fr.length;fr.forEach(f=>f.em=0);S.calib=null;
  if(n<2)return;
  ensureAligned();
  const ex=exifExps(fr),order=fr.map((_,i)=>i).sort((a,b)=>ex[a]-ex[b]),P=S.W*S.H,hi=S.p.hi;
  const rs=[];
  for(let q=0;q<n-1;q++){
    const i=order[q],k=order[q+1],a=fr[i].al,b=fr[k].al,vals=[];
    const lim=hi*0.85,floor=Math.max(0.02,S.p.lo*5);
    for(let p=0;p<P;p+=2){
      const o=p*ST;
      if(a[o+3]<0.98||b[o+3]<0.98||a[o+4]>lim||b[o+4]>lim)continue;
      const ya=lumAt(a,o),yb=lumAt(b,o);
      if(!(ya>floor)||!(yb>floor))continue;
      vals.push(Math.log(yb/ya));
    }
    const exifR=Math.log(ex[k]/ex[i]);
    let r=NaN;
    if(vals.length>=200){vals.sort((x,y)=>x-y);r=vals[vals.length>>1];if(Math.abs(r-exifR)>Math.log(2))r=NaN}
    rs.push({r,exifR,n:vals.length});
  }
  const em=new Array(n).fill(0),refPos=order.indexOf(S.ref);
  em[S.ref]=ex[S.ref];
  for(let q=refPos;q<n-1;q++){const x=rs[q],ri=isFinite(x.r)?x.r:x.exifR;em[order[q+1]]=em[order[q]]*Math.exp(ri)}
  for(let q=refPos-1;q>=0;q--){const x=rs[q],ri=isFinite(x.r)?x.r:x.exifR;em[order[q]]=em[order[q+1]]/Math.exp(ri)}
  fr.forEach((f,i)=>f.em=em[i]);
  const miss=rs.filter(x=>!isFinite(x.r)).length;
  S.calib={pairs:rs,miss};
}

/* ---------- Mond ---------- */
function fitCircle(pts){
  let use=pts;
  for(let it=0;it<3;it++){
    let sx=0,sy=0,sxx=0,syy=0,sxy=0,sz=0,sxz=0,syz=0;const n=use.length/2;
    if(n<6)return null;
    let mx=0,my=0;for(let i=0;i<n;i++){mx+=use[2*i];my+=use[2*i+1]}mx/=n;my/=n;
    for(let i=0;i<n;i++){const x=use[2*i]-mx,y=use[2*i+1]-my,z=x*x+y*y;sx+=x;sy+=y;sxx+=x*x;syy+=y*y;sxy+=x*y;sz+=z;sxz+=x*z;syz+=y*z}
    const a=[[sxx,sxy,sx],[sxy,syy,sy],[sx,sy,n]],b=[-sxz,-syz,-sz];
    const det=m=>m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1])-m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0])+m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0]);
    const D=det(a);if(Math.abs(D)<1e-12)return null;
    const col=(c)=>a.map((row,r)=>row.map((v,k)=>k===c?b[r]:v));
    const Dd=det(col(0))/D,Ee=det(col(1))/D,Ff=det(col(2))/D;
    const cx=-Dd/2,cy=-Ee/2,r=Math.sqrt(Math.max(0,cx*cx+cy*cy-Ff));
    const res=[];let s2=0;for(let i=0;i<n;i++){const e=Math.abs(Math.hypot(use[2*i]-mx-cx,use[2*i+1]-my-cy)-r);res.push([e,i]);s2+=e*e}
    if(it===2)return {cx:cx+mx,cy:cy+my,r,rms:Math.sqrt(s2/n),n};
    res.sort((p,q)=>p[0]-q[0]);
    const keep=res.slice(0,Math.floor(res.length*0.93)),nu=new Float64Array(keep.length*2);
    keep.forEach(([_,i],j)=>{nu[2*j]=use[2*i];nu[2*j+1]=use[2*i+1]});use=nu;
  }
}
/* Kreis mit Ausreißerunterdrückung (Protuberanzen, Diamantring, Beugungsstrahlen) */
function fitCircleRobust(pts){
  let c=fitCircle(pts);if(!c)return null;let use=pts;
  for(let it=0;it<4;it++){
    const n=pts.length/2,d=new Float64Array(n);for(let i=0;i<n;i++)d[i]=Math.abs(Math.hypot(pts[2*i]-c.cx,pts[2*i+1]-c.cy)-c.r);
    const sd=Float64Array.from(d).sort(),lim=Math.max(0.5,3*sd[n>>1]),k=[];
    for(let i=0;i<n;i++)if(d[i]<lim)k.push(pts[2*i],pts[2*i+1]);
    if(k.length<12)break;use=Float64Array.from(k);const c2=fitCircle(use);if(!c2)break;c=c2;
  }
  let s2=0;const n=use.length/2;for(let i=0;i<n;i++){const e=Math.hypot(use[2*i]-c.cx,use[2*i+1]-c.cy)-c.r;s2+=e*e}
  c.rms=Math.sqrt(s2/n);c.n=n;return c;
}
/* Randpunkte als r(θ) = R + a·cos2θ + b·sin2θ + e·cosθ + f·sinθ: Ellipse kleiner Abplattung plus Mittelpunktskorrektur */
function fitEllipseRays(c){
  const P=c.pts;if(!P)return null;
  let cx=c.cx,cy=c.cy,out=null,keep=null;
  for(let it=0;it<4;it++){
    const A=[[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0]],B=[0,0,0,0,0],rows=[];
    const n=P.length/2;
    for(let i=0;i<n;i++){
      const dx=P[2*i]-cx,dy=P[2*i+1]-cy,r=Math.hypot(dx,dy),t=Math.atan2(dy,dx);
      const row=[1,Math.cos(2*t),Math.sin(2*t),Math.cos(t),Math.sin(t)];rows.push([row,r]);
    }
    let res=null;
    const solve=(use)=>{
      for(const a of A)a.fill(0);B.fill(0);let m=0;
      rows.forEach(([row,r],i)=>{if(use&&!use[i])return;m++;for(let j=0;j<5;j++){B[j]+=row[j]*r;for(let k=0;k<5;k++)A[j][k]+=row[j]*row[k]}});
      const M=A.map((a,j)=>[...a,B[j]]);
      for(let col=0;col<5;col++){let pv=col;for(let r=col+1;r<5;r++)if(Math.abs(M[r][col])>Math.abs(M[pv][col]))pv=r;[M[col],M[pv]]=[M[pv],M[col]];
        if(Math.abs(M[col][col])<1e-9)return null;for(let r=0;r<5;r++)if(r!==col){const f=M[r][col]/M[col][col];for(let k=col;k<6;k++)M[r][k]-=f*M[col][k]}}
      return {x:M.map((r,j)=>r[5]/r[j]),m};
    };
    res=solve(keep);if(!res)return null;
    const x=res.x,resid=rows.map(([row,r])=>Math.abs(r-row.reduce((s,v,j)=>s+v*x[j],0)));
    const sd=Float64Array.from(keep?resid.filter((_,i)=>keep[i]):resid).sort(),lim=Math.max(0.5,3*sd[sd.length>>1]);
    keep=resid.map(e=>e<lim);
    let s2=0,m=0;resid.forEach((e,i)=>{if(keep[i]){s2+=e*e;m++}});
    cx+=x[3];cy+=x[4];
    const amp=Math.hypot(x[1],x[2]);
    out={R:x[0],amp,phi:0.5*Math.atan2(x[2],x[1])*180/Math.PI,rms:Math.sqrt(s2/m),m};
  }
  const se=out.rms*Math.sqrt(2/out.m);
  if(!(out.amp>0.25&&out.amp>5*se&&out.amp<0.03*out.R))return null;
  return {cx,cy,a:out.R+out.amp,q:(out.R-out.amp)/(out.R+out.amp),phi:out.phi,rms:out.rms};
}
function moonCandidates(seed){
  const W=S.W,H=S.H,P=W*H;
  const ex=exps(),order=S.frames.map((_,i)=>i).sort((a,b)=>ex[a]-ex[b]);
  const mask=new Uint8Array(P),stack=new Int32Array(P),cands=[];
  const rExp=S.moon.r;
  /* mehrere Schwellen: schwache Korona darf nicht in die Mondscheibe "auslaufen", helles Streulicht am Rand nicht die Scheibe verkleinern */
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
      /* Rundheit: Fläche passt zum Kreis, Kantenpunkte liegen auf dem Kreis */
      const fill=cnt/(Math.PI*c.r*c.r),score=c.rms/c.r+Math.abs(1-fill)*0.5;
      cands.push({c,i,cnt,score,thr});
    }
  }
  return cands;
}
/* Mondrand subpixelgenau: Ort des steilsten Helligkeitsanstiegs auf radialen Strahlen */
function refineLimb(c0,spanF=0.15,lenient=false){
  const W=S.W,H=S.H,ex=exps(),order=S.frames.map((_,i)=>i).sort((a,b)=>ex[a]-ex[b]),hi=S.p.hi;
  const samp=(al,x,y,k)=>{const x0=Math.floor(x),y0=Math.floor(y);if(x0<0||y0<0||x0>=W-1||y0>=H-1)return NaN;const fx=x-x0,fy=y-y0,o=(y0*W+x0)*ST,o2=o+W*ST;
    const f=(oo)=>k<0?lumAt(al,oo):al[oo+k];
    return (f(o)*(1-fx)+f(o+ST)*fx)*(1-fy)+(f(o2)*(1-fx)+f(o2+ST)*fx)*fy};
  let pick=-1,fb=-1,fbMed=-1;
  for(const i of order){
    const al=S.frames[i].al,ys=[];let bad=0;
    for(let a=0;a<72;a++){const t=a/72*2*Math.PI;for(const rr of [1.03,1.06]){const x=c0.cx+rr*c0.r*Math.cos(t),y=c0.cy+rr*c0.r*Math.sin(t);
      const w=samp(al,x,y,3),m=samp(al,x,y,4);if(!(w>0.5)||m>hi){bad++;continue}ys.push(samp(al,x,y,-1))}}
    ys.sort((p,q)=>p-q);const med=ys.length?ys[ys.length>>1]:0,fc=bad/144;
    if(fc<0.1&&med>0.03){pick=i;break}
    if(fc<0.35&&med>fbMed){fb=i;fbMed=med}
  }
  if(pick<0)pick=fb;if(pick<0)return null;
  const al=S.frames[pick].al,N=Math.round(clamp(2*Math.PI*c0.r/1.2,90,1800)),span=Math.max(5,spanF*c0.r),st=0.25,K=Math.round(2*span/st);
  const pts=[],prof=new Float64Array(K+1),sm=new Float64Array(K+1);
  for(let a=0;a<N;a++){
    const t=a/N*2*Math.PI,ct=Math.cos(t),s=Math.sin(t);let ok=true;
    for(let j=0;j<=K;j++){const r=c0.r-span+j*st,x=c0.cx+r*ct,y=c0.cy+r*s;
      const w=samp(al,x,y,3),m=samp(al,x,y,4);if(!(w>0.5)||(!lenient&&!(m<hi*0.98))){ok=false;break}prof[j]=samp(al,x,y,-1)}
    if(!ok)continue;
    for(let j=0;j<=K;j++){let q=0,n=0;for(let k=-2;k<=2;k++){const jj=j+k;if(jj>=0&&jj<=K){q+=prof[jj]*(3-Math.abs(k));n+=3-Math.abs(k)}}sm[j]=q/n}
    let bj=-1,bd=0;
    for(let j=2;j<K-1;j++){const d=sm[j+1]-sm[j-1];if(d>bd){bd=d;bj=j}}
    if(bj<3||bj>K-3)continue;
    const inside=sm[1],outside=sm[K-1];
    if(!(outside>3*Math.max(inside,1e-4)+0.0015))continue;
    const dm=sm[bj]-sm[bj-2],dp=sm[bj+2]-sm[bj],den=dm-2*bd+dp;
    const off=Math.abs(den)>1e-12?clamp(0.5*(dm-dp)/den,-0.5,0.5):0;
    const r=c0.r-span+(bj+off)*st;
    pts.push(c0.cx+r*ct,c0.cy+r*s);
  }
  if(pts.length<N*0.25*2)return lenient?null:refineLimb(c0,spanF,true);
  const c=fitCircleRobust(Float64Array.from(pts));
  if(!c||Math.abs(c.r-c0.r)>spanF*c0.r)return null;
  c.lenient=lenient;c.pts=pts;
  c.frame=pick;c.rays=pts.length/2;c.N=N;
  return c;
}
function fitMoon(seed){
  ensureAligned();
  let cands=moonCandidates(seed||[S.moon.cx,S.moon.cy]);
  if(!cands.length&&!seed)cands=moonCandidates(null);
  if(!cands.length){S.moonInfo={pos:'nicht gefunden',how:'–',ell:'–'};S.msg='Mondscheibe nicht gefunden. Klicke auf die Mondmitte und versuche es erneut oder stelle sie von Hand ein.';return false}
  cands.sort((a,b)=>a.score-b.score);
  const best=cands[0];
  S.moon.q=1;S.moon.phi=0;
  let ref=refineLimb(best.c,0.15);
  if(ref){const r2=refineLimb(ref,0.04);if(r2)ref=r2}
  let ell=null;
  if(ref&&$('#ellipse').checked){ell=fitEllipseRays(ref);if(ell){ref.cx=ell.cx;ref.cy=ell.cy;ref.r=ell.a}}
  if(ref){
    S.moon.q=ell?ell.q:1;S.moon.phi=ell?ell.phi:0;
    S.moon.cx=ref.cx;S.moon.cy=ref.cy;S.moon.r=ref.r;S.moon.ok=true;S.moon.src='Randkante';
    S.msg=`Mond bei (${ref.cx.toFixed(2)}, ${ref.cy.toFixed(2)}), Radius ${ref.r.toFixed(2)} px, Randkante aus Bild ${ref.frame+1} (${ref.rays} von ${ref.N} Strahlen, Streuung ${(ell?ell.rms:ref.rms).toFixed(2)} px${ref.lenient?', Bild am Rand übersteuert':''})${ell?`, Abplattung ${((1-ell.q)*100).toFixed(2)} % (große Achse ${ell.phi.toFixed(0)}°)`:''}.`;
    S.moonInfo={pos:`${ref.cx.toFixed(1)}/${ref.cy.toFixed(1)} · r ${ref.r.toFixed(1)}`,how:`Kante B${ref.frame+1} · ${ref.rays}/${ref.N} · ±${(ell?ell.rms:ref.rms).toFixed(2)}`,ell:ell?`${((1-ell.q)*100).toFixed(2)} %, Achse ${ell.phi.toFixed(0)}°`:'keine'};
  }else{
    S.moon.cx=best.c.cx;S.moon.cy=best.c.cy;S.moon.r=best.c.r+0.5;S.moon.ok=true;S.moon.src='Schwelle';
    S.msg=`Mond bei (${S.moon.cx.toFixed(1)}, ${S.moon.cy.toFixed(1)}), Radius ${S.moon.r.toFixed(1)} px, aus Bild ${best.i+1} (nur Schwellwert, Randkante nicht messbar).`;
    S.moonInfo={pos:`${S.moon.cx.toFixed(1)}/${S.moon.cy.toFixed(1)} · r ${S.moon.r.toFixed(1)}`,how:`Schwelle B${best.i+1}`,ell:'–'};
  }
  return true;
}

/* ---------- Fusion ---------- */
function mergeFrames(scale,combine){
  ensureAligned();
  const W=S.W,H=S.H,w=Math.ceil(W/scale),h=Math.ceil(H/scale);
  const fr=S.frames,n=fr.length;if(!n)return null;
  const AL=fr.map(f=>f.al),ex=exps();
  let idxA=[],idxB=[];fr.forEach((f,i)=>{if(f.zoneA)idxA.push(i);if(f.zoneB)idxB.push(i)});
  if(!idxA.length)idxA=idxB.slice();if(!idxB.length)idxB=idxA.slice();
  if(!idxA.length){idxA=idxB=fr.map((_,i)=>i)}
  const {cx,cy,r:R}=S.moon,{lo,hi,k,d0,d1}=S.p;
  const emax=Math.max(...ex),wk=ex.map(e=>Math.pow(e/emax,k)),invE=ex.map(e=>emax/e);
  const out=new Float32Array(w*h*3),dom=new Uint8Array(w*h);
  const lo3=lo*3,hh=hi-0.15;
  const grp=(idx,p,res)=>{
    /* lv: längste, sv: kürzeste Belichtung mit Gewicht > 0; over: ein Bild war im Pixel übersteuert (m ≥ hh) */
    let sw=0,sr=0,sg=0,sb=0,bd=0,bw=0,lv=-1,sv=-1,over=false,shortAll=idx[0];
    const o=p*ST;
    for(let q=0;q<idx.length;q++){
      const i=idx[q],a=AL[i];
      if(ex[i]<ex[shortAll])shortAll=i;
      const wv=a[o+3];if(wv<=0)continue;
      if(lv<0||ex[i]>ex[lv])lv=i;
      if(sv<0||ex[i]<ex[sv])sv=i;
      const r=a[o],g=a[o+1],b=a[o+2],m=a[o+4],y=0.2126*r+0.7152*g+0.0722*b;
      if(m>=hh)over=true;
      const ww=sstep(lo,lo3,y)*(1-sstep(hh,hi,m))*wv*wk[i];
      if(ww>0){sw+=ww;const s=ww*invE[i];sr+=s*r;sg+=s*g;sb+=s*b;if(ww>bw){bw=ww;bd=i}}
    }
    if(sw>1e-12){res[0]=sr/sw;res[1]=sg/sw;res[2]=sb/sw;res[3]=bd}
    /* Kein Bild mit Gewicht: zu dunkel → längste Belichtung; übersteuert → kürzeste (sonst Faktor e_lang/e_kurz zu dunkel) */
    else{const i=over?(sv>=0?sv:shortAll):(lv>=0?lv:shortAll),a=AL[i];res[0]=a[o]*invE[i];res[1]=a[o+1]*invE[i];res[2]=a[o+2]*invE[i];res[3]=i}
  };
  const md=moonMetric(1);
  const rA=new Float64Array(4),rB=new Float64Array(4);
  const same=idxA.length===idxB.length&&idxA.every((v,i)=>v===idxB[i]);
  const comb=combine&&S.useSeries?S.series.filter(s=>s.use&&s.res):[];
  const vals=new Float64Array((comb.length+1)*3),med=S.combMode==='median';
  const tmp=[];
  for(let y=0;y<h;y++){
    const py=y*scale;
    for(let x=0;x<w;x++){
      const px=x*scale,p=py*W+px,d=(md(px,py)-R)/R;
      const beta=same?1:sstep(d0,d1,d),o=(y*w+x);
      let r,g,b,dm,haveB=false;
      if(beta<=0){grp(idxA,p,rA);r=rA[0];g=rA[1];b=rA[2];dm=rA[3]}
      else if(beta>=1){grp(idxB,p,rB);haveB=true;r=rB[0];g=rB[1];b=rB[2];dm=rB[3]}
      else{grp(idxA,p,rA);grp(idxB,p,rB);haveB=true;r=rA[0]*(1-beta)+rB[0]*beta;g=rA[1]*(1-beta)+rB[1]*beta;b=rA[2]*(1-beta)+rB[2]*beta;dm=beta<0.5?rA[3]:rB[3]}
      if(comb.length){
        const bc=sstep(d0,d1,d);
        if(bc>0){
          if(!haveB)grp(idxB,p,rB);
          let cnt=1;vals[0]=rB[0];vals[1]=rB[1];vals[2]=rB[2];
          for(const s of comb){
            const res=s.res;if(!res.cov[p])continue;
            if(Math.hypot(px-res.mc.cx,py-res.mc.cy)<res.mc.r*(1+d0))continue;
            vals[cnt*3]=res.rgb[p*3];vals[cnt*3+1]=res.rgb[p*3+1];vals[cnt*3+2]=res.rgb[p*3+2];cnt++;
          }
          if(cnt>1){
            for(let c=0;c<3;c++){
              let m;
              if(med&&cnt>2){tmp.length=0;for(let q=0;q<cnt;q++)tmp.push(vals[q*3+c]);tmp.sort((u,v)=>u-v);m=cnt&1?tmp[cnt>>1]:(tmp[cnt/2-1]+tmp[cnt/2])/2}
              else{m=0;for(let q=0;q<cnt;q++)m+=vals[q*3+c];m/=cnt}
              const dv=bc*(m-rB[c]);if(c===0)r+=dv;else if(c===1)g+=dv;else b+=dv;
            }
          }
        }
      }
      out[o*3]=r;out[o*3+1]=g;out[o*3+2]=b;dom[o]=dm;
    }
  }
  return {w,h,s:scale,rgb:out,dom,emax};
}
function doMerge(scale){
  const t0=performance.now();
  const hd=mergeFrames(scale,true);if(!hd)return;
  S.hdr=hd;
  computeProfile();
  S.lastMs=Math.round(performance.now()-t0);
}
const sunC=()=>({x:S.moon.cx+S.sun.dx,y:S.moon.cy+S.sun.dy});
/* Abstand vom Mondmittelpunkt in der Ellipsen-Metrik: auf dem Mondrand gleich r.
   Tief stehende Finsternisse sind durch Refraktion senkrecht leicht abgeplattet. */
function moonMetric(sc=1){
  const M=S.moon,q=M.q||1,ph=(M.phi||0)*Math.PI/180,c=Math.cos(ph),sn=Math.sin(ph),iq=1/q,cx=M.cx/sc,cy=M.cy/sc;
  if(Math.abs(q-1)<1e-6)return (x,y)=>Math.hypot(x-cx,y-cy);
  return (x,y)=>{const dx=x-cx,dy=y-cy,u=dx*c+dy*sn,v=(-dx*sn+dy*c)*iq;return Math.sqrt(u*u+v*v)};
}
function computeProfile(){
  const hd=S.hdr,sc=hd.s,w=hd.w,h=hd.h,mx=S.moon.cx/sc,my=S.moon.cy/sc,R=S.moon.r/sc,sn=sunC(),cx=sn.x/sc,cy=sn.y/sc;
  const bw=Math.max(1,1.5/sc),nb=Math.ceil(Math.hypot(w,h)/bw)+2;
  const bins=Array.from({length:nb},()=>[]);
  const md=moonMetric(sc);
  const st=w*h>3e6?2:1;
  for(let y=0;y<h;y+=st)for(let x=st>1?(y/st)&1:0;x<w;x+=st){
    if(md(x,y)<R*1.03)continue;
    const r=Math.hypot(x-cx,y-cy);
    const o=(y*w+x)*3,Y=0.2126*hd.rgb[o]+0.7152*hd.rgb[o+1]+0.0722*hd.rgb[o+2];
    if(!(Y>1e-12))continue;
    const b=(r/bw)|0;const a=bins[b];if(a.length<4000)a.push(Math.log(Y));
  }
  const v=new Float64Array(nb).fill(NaN);
  for(let b=0;b<nb;b++){const a=bins[b];if(a.length>=12){a.sort((p,q)=>p-q);v[b]=a[a.length>>1]}}
  let first=-1,last=-1;for(let b=0;b<nb;b++)if(!isNaN(v[b])){if(first<0)first=b;last=b}
  if(first<0){S.prof={bw,v:new Float64Array(nb),sc};return}
  for(let b=0;b<first;b++)v[b]=v[first];for(let b=last+1;b<nb;b++)v[b]=v[last];
  for(let b=first;b<=last;b++)if(isNaN(v[b])){let a=b-1;while(isNaN(v[a]))a--;let c=b+1;while(isNaN(v[c]))c++;v[b]=v[a]+(v[c]-v[a])*(b-a)/(c-a)}
  const sm=new Float64Array(nb);for(let b=0;b<nb;b++){let s=0,c=0;for(let k=-2;k<=2;k++){const q=b+k;if(q>=0&&q<nb){s+=v[q];c++}}sm[b]=s/c}
  S.prof={bw,v:sm,sc};
}
function gainLUT(){
  const pr=S.prof;if(!pr)return null;
  const a=S.p.alpha,n=pr.v.length,g=new Float32Array(n);
  const rn=Math.min(n-1,Math.round(S.moon.r/pr.sc*1.25/pr.bw)),ln=pr.v[rn],cap=Math.log(300);
  for(let b=0;b<n;b++)g[b]=Math.exp(clamp(a*(ln-pr.v[b]),-cap,cap));
  return g;
}

/* ---------- Entwicklung ---------- */
function toneRGB(rgb,w,h,sc,bits,opts={}){
  const p=S.p,G=Math.pow(2,p.ev),bp=p.bp,ks=p.ks,ig=1/p.gam,sat=p.sat;
  const NL=4096,ymax=8,lut=new Float32Array(NL+2),as=Math.asinh(ks);
  for(let i=0;i<=NL;i++){const t=i/NL,y=ymax*t*t;let f=ks>0.001?Math.asinh(ks*y)/as:y;lut[i]=Math.pow(clamp(f,0,1),ig)}
  lut[NL+1]=lut[NL];
  const gl=opts.noGain?null:gainLUT(),pr=S.prof;
  const sn=sunC(),scx=sn.x/sc,scy=sn.y/sc;
  const cx=S.moon.cx/sc,cy=S.moon.cy/sc,R=S.moon.r/sc,black=$('#black').checked,m0=R-1/sc,m1=R,md=moonMetric(sc);
  const outA=bits===8?new Uint8ClampedArray(w*h*4):new Uint16Array(w*h*3);
  const mx=bits===8?255:65535,glN=gl?gl.length-1:0,ibw=pr?1/pr.bw:0;
  for(let y=0;y<h;y++){
    const dy=y-cy,sdy=y-scy;
    for(let x=0;x<w;x++){
      const o=(y*w+x)*3,dx=x-cx;
      let gain=G;
      if(gl){const sdx=x-scx,q=clamp(Math.sqrt(sdx*sdx+sdy*sdy)*ibw-0.5,0,glN),b=q|0,u=q-b;gain*=gl[b]*(1-u)+gl[Math.min(glN,b+1)]*u}
      let r=rgb[o]*gain,g=rgb[o+1]*gain,bl=rgb[o+2]*gain;
      let Y=0.2126*r+0.7152*g+0.0722*bl-bp;
      let f=0;
      if(Y>0){const t=Math.sqrt(Y/ymax);if(t>=1)f=lut[NL];else{const q=t*NL,i=q|0,u=q-i;f=lut[i]*(1-u)+lut[i+1]*u}}
      let R2,G2,B2;
      const Y0=Y+bp;
      if(Y0>1e-20){
        if(sat===1){R2=f*r/Y0;G2=f*g/Y0;B2=f*bl/Y0}
        else{R2=f*Math.pow(Math.max(r,0)/Y0,sat);G2=f*Math.pow(Math.max(g,0)/Y0,sat);B2=f*Math.pow(Math.max(bl,0)/Y0,sat)}
      }else{R2=G2=B2=f}
      if(black&&Math.abs(dx)<R+3&&Math.abs(dy)<R+3){const m=sstep(m0,m1,md(x,y));R2*=m;G2*=m;B2*=m}
      if(bits===8){const q=(y*w+x)*4;outA[q]=clamp(R2,0,1)*255;outA[q+1]=clamp(G2,0,1)*255;outA[q+2]=clamp(B2,0,1)*255;outA[q+3]=255}
      else{outA[o]=clamp(R2,0,1)*mx+0.5;outA[o+1]=clamp(G2,0,1)*mx+0.5;outA[o+2]=clamp(B2,0,1)*mx+0.5}
    }
  }
  return outA;
}
function autoEV(){
  const hd=S.hdr;if(!hd||!S.prof)return;
  const gl=gainLUT(),pr=S.prof,sc=hd.s,cx=S.moon.cx/sc,cy=S.moon.cy/sc,R=S.moon.r/sc,sn=sunC(),scx=sn.x/sc,scy=sn.y/sc;
  const vals=[];
  for(let y=0;y<hd.h;y+=2)for(let x=0;x<hd.w;x+=2){
    const r=Math.hypot(x-cx,y-cy);if(r<1.15*R||r>2*R)continue;
    const o=(y*hd.w+x)*3,Y=0.2126*hd.rgb[o]+0.7152*hd.rgb[o+1]+0.0722*hd.rgb[o+2];
    // Gain wie in toneRGB zwischen den Bin-Mitten linear interpoliert
    const q=clamp(Math.hypot(x-scx,y-scy)/pr.bw-0.5,0,gl.length-1),b=q|0,u=q-b;
    vals.push(Y*(gl[b]*(1-u)+gl[Math.min(gl.length-1,b+1)]*u));
  }
  if(!vals.length)return;vals.sort((a,b)=>a-b);
  const med=vals[vals.length>>1];if(!(med>0))return;
  S.p.ev=clamp(Math.log2(0.12/med),-20,10);syncSliders();
}

/* ---------- Serien ---------- */
function lumLog(rgb,P){const L=new Float32Array(P);for(let i=0;i<P;i++){const y=0.2126*rgb[i*3]+0.7152*rgb[i*3+1]+0.0722*rgb[i*3+2];L[i]=y>1e-7?Math.log(y):NaN}return L}
function sampL(L,W,H,x,y){const x0=Math.floor(x),y0=Math.floor(y);if(x0<0||y0<0||x0>=W-1||y0>=H-1)return NaN;const fx=x-x0,fy=y-y0,i=y0*W+x0;
  return (L[i]*(1-fx)+L[i+1]*fx)*(1-fy)+(L[i+W]*(1-fx)+L[i+W+1]*fx)*fy}
/* Serie (mov) auf Referenz ausrichten: q = Rot(th)·(p−c) + c + t, c = Mondmitte der Referenz.
   Kostenfunktion: Varianz der Log-Helligkeitsdifferenz in der Korona (Mond und Randzone ausgeblendet). */
function registerSeries(refRgb,refMoon,movRgb,movMoon){
  const W=S.W,H=S.H,P=W*H,La=lumLog(refRgb,P),Lb=lumLog(movRgb,P),c={x:refMoon.cx,y:refMoon.cy};
  const all=[];
  for(let y=2;y<H-2;y++)for(let x=2;x<W-2;x++){const d=Math.hypot(x-c.x,y-c.y)/refMoon.r;if(d<1.15||d>4)continue;const l=La[y*W+x];if(isFinite(l))all.push(x,y,l)}
  const np=all.length/3;if(np<500)return null;
  const pick=k=>{const st=Math.max(1,Math.floor(np/k)),a=[];for(let i=0;i<np;i+=st)a.push(all[i*3],all[i*3+1],all[i*3+2]);return a};
  const coarse=pick(5000),fine=pick(30000),Rm=movMoon.r*1.12;
  const cost=(pts,th,tx,ty)=>{
    const ct=Math.cos(th),st=Math.sin(th);let s=0,s2=0,n=0;const m=pts.length/3;
    for(let i=0;i<pts.length;i+=3){
      const u=pts[i]-c.x,v=pts[i+1]-c.y,qx=ct*u-st*v+c.x+tx,qy=st*u+ct*v+c.y+ty;
      const ddx=qx-movMoon.cx,ddy=qy-movMoon.cy;if(ddx*ddx+ddy*ddy<Rm*Rm)continue;
      const l=sampL(Lb,W,H,qx,qy);if(!isFinite(l))continue;
      const d=pts[i+2]-l;s+=d;s2+=d*d;n++;
    }
    if(n<0.4*m)return Infinity;
    return s2/n-(s/n)*(s/n);
  };
  const g={x:movMoon.cx-refMoon.cx,y:movMoon.cy-refMoon.cy};
  let best={e:Infinity,th:0,tx:g.x,ty:g.y};
  const D=Math.PI/180;
  for(let th=-3;th<=3.001;th+=0.25)for(let ty=-12;ty<=12;ty+=2)for(let tx=-12;tx<=12;tx+=2){
    const e=cost(coarse,th*D,g.x+tx,g.y+ty);if(e<best.e)best={e,th:th*D,tx:g.x+tx,ty:g.y+ty};
  }
  if(!isFinite(best.e))return null;
  /* mittleres Raster: Drehung und Versatz sind gekoppelt, deshalb gemeinsam absuchen */
  const b0={...best};
  for(let th=-0.375;th<=0.3751;th+=0.0625)for(let ty=-1.5;ty<=1.51;ty+=0.5)for(let tx=-1.5;tx<=1.51;tx+=0.5){
    const e=cost(coarse,b0.th+th*D,b0.tx+tx,b0.ty+ty);if(e<best.e)best={e,th:b0.th+th*D,tx:b0.tx+tx,ty:b0.ty+ty};
  }
  best.e=cost(fine,best.th,best.tx,best.ty);
  let sth=0.04*D,st=0.3;
  while(st>0.02){
    let imp=false;
    for(const [a,b,cc] of [[sth,0,0],[-sth,0,0],[0,st,0],[0,-st,0],[0,0,st],[0,0,-st]]){
      const e=cost(fine,best.th+a,best.tx+b,best.ty+cc);
      if(e<best.e){best={e,th:best.th+a,tx:best.tx+b,ty:best.ty+cc};imp=true}
    }
    if(!imp){sth/=2;st/=2}
  }
  /* Helligkeitsfaktor (Himmel, Belichtung) über robusten Median */
  const ct=Math.cos(best.th),sn=Math.sin(best.th),dl=[];
  for(let i=0;i<fine.length;i+=3){const u=fine[i]-c.x,v=fine[i+1]-c.y,qx=ct*u-sn*v+c.x+best.tx,qy=sn*u+ct*v+c.y+best.ty;
    if(Math.hypot(qx-movMoon.cx,qy-movMoon.cy)<Rm)continue;const l=sampL(Lb,W,H,qx,qy);if(isFinite(l))dl.push(fine[i+2]-l)}
  dl.sort((a,b)=>a-b);
  const k=Math.exp(dl[dl.length>>1]);
  return {th:best.th,tx:best.tx,ty:best.ty,k,e:best.e,c};
}
function warpSeries(movRgb,reg,movMoon){
  const W=S.W,H=S.H,P=W*H,out=new Float32Array(P*3),cov=new Uint8Array(P),{th,tx,ty,k,c}=reg,ct=Math.cos(th),sn=Math.sin(th);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const u=x-c.x,v=y-c.y,qx=ct*u-sn*v+c.x+tx,qy=sn*u+ct*v+c.y+ty,x0=Math.floor(qx),y0=Math.floor(qy);
    if(x0<1||y0<1||x0>=W-2||y0>=H-2)continue;
    const fx=qx-x0,fy=qy-y0,wx=crw(fx),wy=crw(fy),p=y*W+x,i00=y0*W+x0;
    for(let ch=0;ch<3;ch++){
      let s=0;for(let j=0;j<4;j++){const rb=(i00+(j-1)*W-1)*3+ch;s+=wy[j]*(wx[0]*movRgb[rb]+wx[1]*movRgb[rb+3]+wx[2]*movRgb[rb+6]+wx[3]*movRgb[rb+9])}
      const a=movRgb[i00*3+ch],b=movRgb[(i00+1)*3+ch],d=movRgb[(i00+W)*3+ch],e=movRgb[(i00+W+1)*3+ch];
      const lo=Math.min(a,b,d,e),hi=Math.max(a,b,d,e);out[p*3+ch]=(s<lo?lo:s>hi?hi:s)*k;
    }
    cov[p]=1;
  }
  /* Mondmitte der Serie in Referenzkoordinaten (Umkehrabbildung) */
  const u=movMoon.cx-c.x-tx,v=movMoon.cy-c.y-ty;
  const mc={cx:ct*u+sn*v+c.x,cy:-sn*u+ct*v+c.y,r:movMoon.r};
  return {rgb:out,cov,mc};
}
/* Streulicht-Prüfung (Diamantring, Perlschnur): pro Serie die Helligkeit der inneren Korona in 24 Sektoren
   mit dem Median aller Serien vergleichen. Eine Serie, die in einem Sektor deutlich heller ist, wird nicht gemittelt. */
function sectorLog(rgb,moon,cov){
  const W=S.W,H=S.H,NS=24,b=Array.from({length:NS},()=>[]),R=moon.r;
  for(let y=0;y<H;y+=2)for(let x=0;x<W;x+=2){
    const dx=x-moon.cx,dy=y-moon.cy,d=Math.hypot(dx,dy)/R;if(d<1.08||d>1.8)continue;
    const p=y*W+x;if(cov&&!cov[p])continue;
    const Y=0.2126*rgb[p*3]+0.7152*rgb[p*3+1]+0.0722*rgb[p*3+2];if(!(Y>0))continue;
    const k=Math.floor((Math.atan2(dy,dx)+Math.PI)/(2*Math.PI)*NS)%NS;if(b[k].length<3000)b[k].push(Math.log(Y));
  }
  return b.map(a=>{if(a.length<20)return NaN;a.sort((u,v)=>u-v);return a[a.length>>1]});
}
function checkGlare(refRgb,refMoon,notes){
  const ids=[S.cur,...S.series.map((s,i)=>i).filter(i=>i!==S.cur&&S.series[i].res)];
  if(ids.length<2)return;
  const L=ids.map(i=>i===S.cur?sectorLog(refRgb,refMoon,null):sectorLog(S.series[i].res.rgb,refMoon,S.series[i].res.cov));
  const NS=24,med=[];
  for(let k=0;k<NS;k++){const v=L.map(l=>l[k]).filter(isFinite).sort((a,b)=>a-b);med.push(v.length?v[v.length>>1]:NaN)}
  ids.forEach((i,j)=>{
    const dev=[];for(let k=0;k<NS;k++)if(isFinite(L[j][k])&&isFinite(med[k]))dev.push(L[j][k]-med[k]);
    if(dev.length<8){S.series[i].glare=null;return}
    const off=[...dev].sort((a,b)=>a-b)[dev.length>>1],mx=Math.max(...dev.map(d=>d-off));
    const s=S.series[i];s.glare=mx;
    if(mx>0.35){
      if(i===S.cur)notes.push(`${s.name}: Streulicht am Rand (Diamantring?), für Rand und Protuberanzen besser eine andere Serie bearbeiten`);
      else if(s.use&&!s.glareSeen){s.use=false;notes.push(`${s.name}: Streulicht am Rand (Diamantring?), wird nicht gemittelt`)}
      s.glareSeen=true;
    }
  });
}
async function computeSeries(){
  if(S.busy||S.series.length<2||!S.frames.length)return;
  if(!S.moon.ok){status('Erst den Mond der bearbeiteten Serie finden.',false);return}
  setBusy(true);
  const save={frames:S.frames,ref:S.ref,moon:{...S.moon},moonInfo:S.moonInfo,hdr:S.hdr,prof:S.prof,msg:S.msg,viewFrame:S.viewFrame,useSeries:S.useSeries,calib:S.calib};
  const tpl=save.frames.map(f=>({zoneA:f.zoneA,zoneB:f.zoneB,evc:f.evc}));
  const notes=[];
  try{
  /* innerhalb von try: wirft das Verschieben oder die Fusion, gibt finally die Oberfläche wieder frei */
  await ensureAlignedAsync();
  let refH=null;if(gpuUse()){try{refH=await gpuMerge(false)}catch(e){gpuFail(e)}}
  if(!refH)refH=mergeFrames(1,false);
  const refRgb=refH.rgb,refE=refH.emax;
    const todo=S.series.map((s,i)=>i).filter(i=>i!==S.cur&&S.series[i].use);
    const runOne=async(i,call)=>{
      const s=S.series[i];
      status(`${s.name}: lesen …`,true);await tick();
      let fr=s.gen?await s.gen():await decodeFiles(s.files,call,false);
      fr=prepFrames(fr,tpl);
      S.frames=fr;S.ref=Math.floor((fr.length-1)/2);S.useSeries=false;
      applyColor(fr,S.color);
      status(`${s.name}: ausrichten …`,true);await tick();
      autoAlign();await ensureAlignedAsync();calibrateExposures();
      S.moon={...save.moon,ok:false};
      if(!fitMoon()){s.res=null;notes.push(`${s.name}: Mond nicht gefunden`);return}
      const mm={...S.moon};
      status(`${s.name}: fusionieren …`,true);await tick();
      let hd=null;if(gpuUse()){try{hd=await gpuMerge(false)}catch(e){gpuFail(e)}}
      if(!hd)hd=mergeFrames(1,false);
      const ex=exps(),emax=Math.max(...ex);
      /* gleiche Einheit wie die Referenzserie */
      const f0=emax/refE;for(let q=0;q<hd.rgb.length;q++)hd.rgb[q]*=f0;
      status(`${s.name}: an der Korona ausrichten …`,true);await tick();
      const reg=registerSeries(refRgb,save.moon,hd.rgb,mm);
      if(!reg){s.res=null;notes.push(`${s.name}: Ausrichtung fehlgeschlagen`);return}
      const wp=warpSeries(hd.rgb,reg,mm);
      s.res={...wp,reg:{th:reg.th*180/Math.PI,tx:reg.tx,ty:reg.ty,k:reg.k},moon:mm};
      S.frames=save.frames;fr.length=0;
    };
    const needLib=S.series.some((s,i)=>todo.includes(i)&&s.files&&s.files.filter(f=>RAWX.test(f.name)).length===1);
    const body=async call=>{for(const i of todo){try{await runOne(i,call)}catch(e){S.series[i].res=null;notes.push(`${S.series[i].name}: ${e.message}`)}}};
    if(needLib)await withLib(body);else await body(null);
    checkGlare(refRgb,save.moon,notes);
  }finally{
    Object.assign(S,{frames:save.frames,ref:save.ref,moon:save.moon,moonInfo:save.moonInfo,hdr:save.hdr,prof:save.prof,msg:save.msg,viewFrame:save.viewFrame,calib:save.calib});
    S.frames.forEach(f=>f.al||(f.dirty=true));
    setBusy(false);
  }
  const ok=S.series.filter(s=>s.use&&s.res).length;
  S.useSeries=ok>0;$('#seruse').checked=S.useSeries;
  S.msg=`${ok} weitere Serie${ok===1?'':'n'} kombiniert.`+(notes.length?' '+notes.join('; ')+'.':'');
  renderSeries();request('merge',1);
}

/* ---------- Anzeige ---------- */
const cv=$('#cv'),ov=$('#ov'),wrap=$('#wrap');
/* Seitenleisten so breit, dass die Flächen neben dem eingepassten Bild genutzt werden */
function fitSides(){
  const app=document.querySelector('.app');if(!app||innerWidth<=760)return;
  const top=document.querySelector('.top').offsetHeight,film=$('#film').offsetHeight,sh=Math.max(200,innerHeight-top-film);
  const a=S.W&&S.H?S.W/S.H:1.5,free=innerWidth-sh*a;
  let lw=230,rw=300;
  if(free>530){lw=clamp(Math.round(free*0.42),230,360);rw=clamp(Math.round(free-lw),300,460)}
  const cur=app.style.getPropertyValue('--lw');
  if(cur!==lw+'px')app.style.setProperty('--lw',lw+'px');
  if(app.style.getPropertyValue('--rw')!==rw+'px')app.style.setProperty('--rw',rw+'px');
}
function layoutCanvas(){
  fitSides();
  if(!S.W)return;
  const st=$('#stage');let d;
  if(S.zoom==='fit')d=Math.min((st.clientWidth-2)/S.W,(st.clientHeight-2)/S.H);else d=Number(S.zoom);
  S.disp=d;wrap.style.width=Math.round(S.W*d)+'px';wrap.style.height=Math.round(S.H*d)+'px';
}
function rampFrame(i,sc){
  const f=S.frames[i],w=Math.ceil(S.W/sc),h=Math.ceil(S.H/sc),ex=exps(),inv=Math.max(...ex)/ex[i],out=new Float32Array(w*h*3),al=f.al,valid=new Uint8Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=((y*sc)*S.W+x*sc)*ST,o=(y*w+x)*3;out[o]=al[p]*inv;out[o+1]=al[p+1]*inv;out[o+2]=al[p+2]*inv;
    const yl=lumAt(al,p);valid[y*w+x]=(al[p+3]>0.5&&yl>S.p.lo*1.5&&al[p+4]<S.p.hi*0.95)?1:0}
  return {w,h,rgb:out,valid};
}
function resultRGBA(){const hd=S.hdr;return toneRGB(hd.rgb,hd.w,hd.h,hd.s,8)}
async function renderAsync(){
  let pre=null;
  if(S.hdr&&(S.view==='result'||S.view==='weights')&&gpuUse()){try{pre=await gpuTone(S.hdr)}catch(e){gpuFail(e)}}
  render(pre);
}
function render(pre){
  if(!S.hdr){return}
  const hd=S.hdr;let rgba;
  const v=S.view;
  if(v==='result'||v==='weights'){
    rgba=pre||resultRGBA();
    if(v==='weights'){
      const pal=S.frames.map(f=>{const c=document.createElement('canvas').getContext('2d');c.fillStyle=f.hue;c.fillRect(0,0,1,1);return c.getImageData(0,0,1,1).data});
      for(let i=0;i<hd.w*hd.h;i++){const q=i*4,g=(rgba[q]+rgba[q+1]+rgba[q+2])/765,c=pal[hd.dom[i]]||pal[0];rgba[q]=c[0]*(0.2+0.8*g);rgba[q+1]=c[1]*(0.2+0.8*g);rgba[q+2]=c[2]*(0.2+0.8*g)}
    }
  }else{
    ensureAligned();
    const i=clamp(S.viewFrame,0,S.frames.length-1),fr=rampFrame(i,hd.s);
    if(v==='frame'){rgba=toneRGB(fr.rgb,fr.w,fr.h,hd.s,8)}
    else{
      const rf=rampFrame(S.ref,hd.s),gray=a=>{const o=new Float32Array(a.w*a.h*3);for(let k=0;k<a.w*a.h;k++){const y=0.2126*a.rgb[k*3]+0.7152*a.rgb[k*3+1]+0.0722*a.rgb[k*3+2];o[k*3]=o[k*3+1]=o[k*3+2]=y}return o};
      const A=toneRGB(gray(rf),rf.w,rf.h,hd.s,8),B=toneRGB(gray(fr),fr.w,fr.h,hd.s,8);
      rgba=new Uint8ClampedArray(A.length);
      for(let k=0;k<hd.w*hd.h;k++){const q=k*4,ok=fr.valid[k]&&rf.valid[k];rgba[q]=A[q];rgba[q+1]=ok?B[q]:A[q];rgba[q+2]=ok?B[q]:A[q];rgba[q+3]=255}
    }
  }
  if(cv.width!==hd.w||cv.height!==hd.h){cv.width=hd.w;cv.height=hd.h}
  cv.getContext('2d').putImageData(new ImageData(rgba,hd.w,hd.h),0,0);
  layoutCanvas();drawOverlay();
  if(v==='result'&&hd.s===1&&!job)histThumb();
}
function drawOverlay(){
  if(ov.width!==S.W||ov.height!==S.H){ov.width=S.W;ov.height=S.H}
  const g=ov.getContext('2d');g.clearRect(0,0,S.W,S.H);
  if(!$('#guides').checked&&!S.pick)return;
  const d=S.disp||1,{cx,cy,r}=S.moon;g.lineWidth=1.5/d;
  const q=S.moon.q||1,ph=(S.moon.phi||0)*Math.PI/180;
  g.strokeStyle='#38d9f5';g.beginPath();g.ellipse(cx,cy,r,r*q,ph,0,7);g.stroke();
  g.beginPath();g.moveTo(cx-6/d,cy);g.lineTo(cx+6/d,cy);g.moveTo(cx,cy-6/d);g.lineTo(cx,cy+6/d);g.stroke();
  if(S.sun.dx||S.sun.dy){const s=sunC();g.strokeStyle='#ffd23f';g.beginPath();g.moveTo(s.x-5/d,s.y-5/d);g.lineTo(s.x+5/d,s.y+5/d);g.moveTo(s.x+5/d,s.y-5/d);g.lineTo(s.x-5/d,s.y+5/d);g.stroke()}
  g.setLineDash([6/d,5/d]);g.strokeStyle='#ffb347';
  for(const dd of [S.p.d0,S.p.d1]){g.beginPath();g.ellipse(cx,cy,r*(1+dd),r*q*(1+dd),ph,0,7);g.stroke()}
  g.setLineDash([]);
}

/* ---------- Ablauf ---------- */
let job=null,sched=false;
function request(kind,scale){
  if(gpuUse())scale=1;
  if(job){if(job.kind==='merge')kind='merge';scale=Math.min(job.scale,scale)}
  job={kind,scale};if(!sched){sched=true;requestAnimationFrame(runJob)}
}
let running=false;
async function runJob(){
  sched=false;if(!job||running)return;
  if(S.busy&&job.kind==='merge'&&!S.frames.length)return;
  const j=job;job=null;running=true;
  try{
    if(!S.frames.length)return;
    if(j.kind==='merge'){
      $('#busy').hidden=false;
      await ensureAlignedAsync();
      const t0=performance.now();let hd=null;
      if(gpuUse()){try{hd=await gpuMerge(true)}catch(e){gpuFail(e);hd=null}}
      if(hd){S.hdr=hd;computeProfile();S.lastMs=Math.round(performance.now()-t0);S.lastDev='GPU'}
      else{doMerge(gpuUse()?1:j.scale);S.lastDev='CPU'}
      if(S.needAuto){autoEV();S.needAuto=false}
    }
    const t1=performance.now();
    await renderAsync();
    S.toneMs=Math.round(performance.now()-t1);
    $('#busy').hidden=!S.busy;
    $('#status').classList.remove('warn');
    if(!S.busy){$('#status').textContent=S.msg||'Bereit.';updateInfo()}
  }catch(e){console.error(e);status('Fehler: '+e.message,false);$('#status').classList.add('warn')}
  finally{running=false}
  if(job&&!sched){sched=true;requestAnimationFrame(runJob)}
}
function status(m,busy){$('#status').textContent=m;$('#busy').hidden=!busy}
/* Info-Feld unten links: feste Zeilen */
function updateInfo(){
  const set=(id,v)=>{const e=$('#i_'+id);if(e){e.textContent=v;e.title=v}};
  const n=S.frames.length,ns=S.series.length;
  set('img',n?`${n} Bilder${ns>1?` · Serie ${S.cur+1} von ${ns}`:''}`:'–');
  set('size',S.W?`${S.W}×${S.H} px${S.srcW&&S.srcW!==S.W?` (Quelle ${S.srcW}×${S.srcH})`:''}`:'–');
  set('dev',gpuUse()?`GPU · ${GPU.name}`:`CPU · ${poolSize()} Threads${GPU.err?' (GPU: '+GPU.err+')':''}`);
  set('time',S.lastMs?`${S.lastMs} ms (${S.lastDev||'CPU'})`:'–');set('tone',S.toneMs?`${S.toneMs} ms`:'–');
  set('load',S.decodeMs?`RAW ${S.decodeMs} ms${S.alignMs?` · Verschieben ${S.alignMs} ms`:''}`:(S.alignMs?`Verschieben ${S.alignMs} ms`:'–'));
  const mi=S.moonInfo;set('moon',mi?mi.pos:'–');set('limb',mi?mi.how:'–');set('ell',mi?mi.ell:'–');
  const used=S.series.filter(x=>x.use&&x.res).length;
  set('ser',ns>1?(S.useSeries?`${1+used} von ${ns} kombiniert (${S.combMode==='median'?'Median':'Mittelwert'})`:`${ns} Serien, nicht kombiniert`):'–');
  set('wb',!S.color?'–':(S.frames.some(f=>f.color)?{ref:'wie Referenzbild',day:'Tageslicht',each:'pro Bild'}[S.p.wbMode]:'keine RAW-Farbdaten'));
}
function setBusy(b){S.busy=b;document.querySelectorAll('aside button, #ftable button').forEach(x=>x.disabled=b);$('#busy').hidden=!b}
async function pipeline(){
  S.pipe=true;
  try{
  $('#demohint').textContent=S.demo?'Es sind synthetische Beispieldaten geladen (Mondscheibe, Korona, Chromosphäre, Protuberanzen, Versatz zwischen den Bildern, echte Belichtungen weichen bis 5 % von den Nennwerten ab).':'';
  status('Ausrichten …',true);await tick();
  autoAlign();
  await ensureAlignedAsync();
  status('Belichtung messen …',true);await tick();
  calibrateExposures();
  status('Mond suchen …',true);await tick();
  fitMoon();
  if(S.moon.ok&&S.p.alignMode==='annulus'){autoAlign();ensureAligned();calibrateExposures();fitMoon()}
  if(S.moon.ok){S.p.d0=0.08;S.p.d1=0.35}
  setupGeoSliders();syncSliders();renderTable();renderSeries();
  $('#wbinfo').textContent=S.color?'Weißabgleich: '+S.color.src:'';
  S.needAuto=true;S.lastMs=0;
  request('merge',1);
  window.__readyN=(window.__readyN||0)+1;
  }finally{S.pipe=false}
}


/* ================= Mehrkern: Worker-Pool für das Verschieben der Bilder (ensureAligned) ================= */
function warpFrame(rgb,clip,mx,W,H,dx,dy,out,ST){
  const crw=t=>{const t2=t*t,t3=t2*t;return [(-t3+2*t2-t)/2,(3*t3-5*t2+2)/2,(-3*t3+4*t2+t)/2,(t3-t2)/2]};
  const ix=Math.floor(dx),iy=Math.floor(dy),fx=dx-ix,fy=dy-iy;
  const wx=crw(fx),wy=crw(fy);
  const w00=(1-fx)*(1-fy),w01=fx*(1-fy),w10=(1-fx)*fy,w11=fx*fy;
  for(let y=0;y<H;y++){
    const y0=y+iy;
    for(let x=0;x<W;x++){
      const o=(y*W+x)*ST,x0=x+ix;
      if(x0<0||y0<0||x0>=W-1||y0>=H-1){out[o]=out[o+1]=out[o+2]=out[o+3]=out[o+4]=0;continue}
      const i00=y0*W+x0,i01=i00+1,i10=i00+W,i11=i10+1;
      const cub=x0>=1&&y0>=1&&x0<W-2&&y0<H-2;
      for(let c=0;c<3;c++){
        const a=rgb[i00*3+c],b=rgb[i01*3+c],d=rgb[i10*3+c],e=rgb[i11*3+c];
        let v;
        if(cub){
          v=0;
          for(let j=0;j<4;j++){const rb=(i00+(j-1)*W-1)*3+c;v+=wy[j]*(wx[0]*rgb[rb]+wx[1]*rgb[rb+3]+wx[2]*rgb[rb+6]+wx[3]*rgb[rb+9])}
          const lo=Math.min(a,b,d,e),hi=Math.max(a,b,d,e);v=v<lo?lo:v>hi?hi:v;
        }else v=a*w00+b*w01+d*w10+e*w11;
        out[o+c]=v;
      }
      const cc=(clip[i00]*w00+clip[i01]*w01+clip[i10]*w10+clip[i11]*w11)/255,vv=1-cc;
      out[o+3]=vv*vv*vv;
      out[o+4]=(mx[i00]*w00+mx[i01]*w01+mx[i10]*w10+mx[i11]*w11)/65535;
    }
  }
}
const POOL={ws:[],n:0,busy:[],q:[],url:null};
function poolSize(){return Math.max(1,Math.min(8,(navigator.hardwareConcurrency||4)-1))}
function poolInit(){
  if(POOL.ws.length)return true;
  try{
    const src=`const warpFrame=${warpFrame.toString()};
onmessage=e=>{const d=e.data;const out=new Float32Array(d.W*d.H*d.ST);warpFrame(d.rgb,d.clip,d.mx,d.W,d.H,d.dx,d.dy,out,d.ST);postMessage({id:d.id,out},[out.buffer])};`;
    POOL.url=URL.createObjectURL(new Blob([src],{type:'text/javascript'}));
    for(let i=0;i<poolSize();i++){const w=new Worker(POOL.url);POOL.ws.push(w);POOL.busy.push(false)}
    return true;
  }catch(e){POOL.ws=[];return false}
}
function poolRun(msg,transfer){
  return new Promise((res,rej)=>{
    const go=()=>{
      const k=POOL.busy.indexOf(false);if(k<0){POOL.q.push(go);return}
      POOL.busy[k]=true;const w=POOL.ws[k];
      w.onmessage=e=>{POOL.busy[k]=false;const nx=POOL.q.shift();if(nx)nx();res(e.data)};
      w.onerror=e=>{POOL.busy[k]=false;const nx=POOL.q.shift();if(nx)nx();rej(new Error(e.message||'Worker-Fehler'))};
      w.postMessage(msg,transfer);
    };
    go();
  });
}
/* Verschiebt alle geänderten Bilder parallel auf mehreren Kernen; fällt bei Problemen auf ensureAligned zurück */
async function ensureAlignedAsync(){
  const W=S.W,H=S.H,todo=S.frames.filter(f=>f.dirty||!f.al);
  if(!todo.length)return;
  if(todo.length<2||!poolInit()){ensureAligned();return}
  const t0=performance.now();
  try{
    const jobs=todo.map(f=>{
      const rgb=f.rgb.slice(),clip=f.clip.slice(),mx=f.mx.slice(),dx=f.dx,dy=f.dy;
      return poolRun({id:f.id,rgb,clip,mx,W,H,dx,dy,ST},[rgb.buffer,clip.buffer,mx.buffer]).then(r=>({f,out:r.out,dx,dy}));
    });
    for(const {f,out,dx,dy} of await Promise.all(jobs)){
      if(f.dx===dx&&f.dy===dy&&S.W===W&&S.H===H){f.al=out;f.dirty=false}
    }
  }catch(e){console.warn('Worker:',e)}
  ensureAligned();
  S.alignMs=Math.round(performance.now()-t0);
}

/* ================= GPU (WebGPU): Fusion und Entwicklung ================= */
const GPU={ok:false,want:true,dev:null,name:'',err:'',mergePL:null,tonePL:null,frTex:null,frW:null,frKeys:null,serTex:null,serKeys:null,
  hdrBuf:null,domBuf:null,hdrN:0,hdrSrc:null,dummy:null,lastMs:0};
const gpuUse=()=>GPU.ok&&GPU.want;
const WGSL_COMMON=`
fn sstep(a:f32,b:f32,x:f32)->f32{ if(x<=a){return 0.0;} if(x>=b){return 1.0;} let t=(x-a)/(b-a); return t*t*(3.0-2.0*t); }`;
const WGSL_MERGE=WGSL_COMMON+`
struct P{ W:u32,H:u32,n:u32,ns:u32,
  lo:f32,hi:f32,lo3:f32,hh:f32,
  d0:f32,d1:f32,cx:f32,cy:f32,
  R:f32,cphi:f32,sphi:f32,iq:f32,
  same:u32,med:u32,shortA:i32,shortB:i32,
  fr:array<vec4<f32>,16>,
  mc:array<vec4<f32>,8> };
@group(0) @binding(0) var<uniform> p:P;
@group(0) @binding(1) var frA:texture_2d_array<f32>;
@group(0) @binding(2) var frW:texture_2d_array<f32>;
@group(0) @binding(3) var serT:texture_2d_array<f32>;
@group(0) @binding(4) var<storage,read_write> outRGB:array<f32>;
@group(0) @binding(5) var<storage,read_write> outDom:array<u32>;
fn grp(bit:u32,xy:vec2<i32>,sh:i32)->vec4<f32>{
  var sw=0.0; var s=vec3<f32>(0.0); var bw=0.0; var bd=0; var lv=-1; var sv=-1; var over=false;
  for(var i=0u;i<p.n;i++){
    let f=p.fr[i];
    if((u32(f.w)&bit)==0u){continue;}
    let wv=textureLoad(frW,xy,i,0).r;
    if(wv<=0.0){continue;}
    if(lv<0){lv=i32(i);} else if(f.z>p.fr[u32(lv)].z){lv=i32(i);}
    if(sv<0){sv=i32(i);} else if(f.z<p.fr[u32(sv)].z){sv=i32(i);}
    let a=textureLoad(frA,xy,i,0);
    if(a.a>=p.hh){over=true;}
    let y=0.2126*a.r+0.7152*a.g+0.0722*a.b;
    let ww=sstep(p.lo,p.lo3,y)*(1.0-sstep(p.hh,p.hi,a.a))*wv*f.y;
    if(ww>0.0){ sw+=ww; s+=(ww*f.x)*a.rgb; if(ww>bw){bw=ww;bd=i32(i);} }
  }
  if(sw>1e-12){ return vec4<f32>(s/sw,f32(bd)); }
  var k=sh; if(over){ if(sv>=0){k=sv;} } else if(lv>=0){k=lv;}
  let a=textureLoad(frA,xy,k,0);
  return vec4<f32>(a.rgb*p.fr[u32(k)].x,f32(k));
}
@compute @workgroup_size(16,16)
fn main(@builtin(global_invocation_id) g:vec3<u32>){
  if(g.x>=p.W||g.y>=p.H){return;}
  let xy=vec2<i32>(i32(g.x),i32(g.y)); let px=f32(g.x); let py=f32(g.y);
  let dx=px-p.cx; let dy=py-p.cy; let u=dx*p.cphi+dy*p.sphi; let v=(-dx*p.sphi+dy*p.cphi)*p.iq;
  let d=(sqrt(u*u+v*v)-p.R)/p.R;
  var beta=1.0; if(p.same==0u){beta=sstep(p.d0,p.d1,d);}
  var c=vec3<f32>(0.0); var dm=0.0; var rB=vec4<f32>(0.0); var haveB=false;
  if(beta<=0.0){ let rA=grp(1u,xy,p.shortA); c=rA.rgb; dm=rA.w; }
  else if(beta>=1.0){ rB=grp(2u,xy,p.shortB); haveB=true; c=rB.rgb; dm=rB.w; }
  else { let rA=grp(1u,xy,p.shortA); rB=grp(2u,xy,p.shortB); haveB=true; c=rA.rgb*(1.0-beta)+rB.rgb*beta; dm=select(rB.w,rA.w,beta<0.5); }
  if(p.ns>0u){
    let bc=sstep(p.d0,p.d1,d);
    if(bc>0.0){
      if(!haveB){ rB=grp(2u,xy,p.shortB); }
      var vals:array<vec3<f32>,9>; vals[0]=rB.rgb; var cnt=1u;
      for(var k=0u;k<p.ns;k++){
        let t=textureLoad(serT,xy,k,0);
        if(t.a<0.5){continue;}
        let m=p.mc[k];
        if(length(vec2<f32>(px-m.x,py-m.y))<m.z*(1.0+p.d0)){continue;}
        vals[cnt]=t.rgb; cnt++;
      }
      if(cnt>1u){
        var mm=vec3<f32>(0.0);
        if(p.med==1u&&cnt>2u){
          for(var ch=0u;ch<3u;ch++){
            var a:array<f32,9>;
            for(var q=0u;q<cnt;q++){ a[q]=vals[q][ch]; }
            for(var i=1u;i<cnt;i++){ let key=a[i]; var j=i32(i)-1; loop{ if(j<0){break;} if(a[j]<=key){break;} a[j+1]=a[j]; j--; } a[j+1]=key; }
            if((cnt&1u)==1u){ mm[ch]=a[cnt/2u]; } else { mm[ch]=0.5*(a[cnt/2u-1u]+a[cnt/2u]); }
          }
        } else { for(var q=0u;q<cnt;q++){ mm+=vals[q]; } mm/=f32(cnt); }
        c+=bc*(mm-rB.rgb);
      }
    }
  }
  let o=g.y*p.W+g.x;
  outRGB[o*3u]=c.r; outRGB[o*3u+1u]=c.g; outRGB[o*3u+2u]=c.b; outDom[o]=u32(dm);
}`;
const WGSL_TONE=WGSL_COMMON+`
struct T{ W:u32,H:u32,glN:u32,black:u32,
  G:f32,bp:f32,sat:f32,ibw:f32,
  scx:f32,scy:f32,cx:f32,cy:f32,
  R:f32,m0:f32,cphi:f32,sphi:f32,
  iq:f32,useGain:u32,pad0:u32,pad1:u32 };
@group(0) @binding(0) var<uniform> t:T;
@group(0) @binding(1) var<storage,read> hdr:array<f32>;
@group(0) @binding(2) var<storage,read> lut:array<f32>;
@group(0) @binding(3) var<storage,read> gl:array<f32>;
@group(0) @binding(4) var<storage,read_write> outP:array<u32>;
@compute @workgroup_size(16,16)
fn main(@builtin(global_invocation_id) g:vec3<u32>){
  if(g.x>=t.W||g.y>=t.H){return;}
  let o=g.y*t.W+g.x; let x=f32(g.x); let y=f32(g.y);
  var gain=t.G;
  if(t.useGain==1u){ let q=clamp(length(vec2<f32>(x-t.scx,y-t.scy))*t.ibw-0.5,0.0,f32(t.glN)); let b=u32(q); let u=q-f32(b); gain*=gl[b]*(1.0-u)+gl[min(t.glN,b+1u)]*u; }
  let c=vec3<f32>(hdr[o*3u],hdr[o*3u+1u],hdr[o*3u+2u])*gain;
  let Y=0.2126*c.r+0.7152*c.g+0.0722*c.b-t.bp;
  var f=0.0;
  if(Y>0.0){ let tt=sqrt(Y/8.0); if(tt>=1.0){f=lut[4096];} else { let q=tt*4096.0; let i=u32(q); let u=q-f32(i); f=lut[i]*(1.0-u)+lut[i+1u]*u; } }
  var o2=vec3<f32>(f);
  let Y0=Y+t.bp;
  if(Y0>1e-20){ if(t.sat==1.0){ o2=f*c/Y0; } else { o2=f*pow(max(c,vec3<f32>(0.0))/Y0,vec3<f32>(t.sat)); } }
  if(t.black==1u){
    let dx=x-t.cx; let dy=y-t.cy;
    if(abs(dx)<t.R+3.0&&abs(dy)<t.R+3.0){ let u=dx*t.cphi+dy*t.sphi; let v=(-dx*t.sphi+dy*t.cphi)*t.iq; o2*=sstep(t.m0,t.R,sqrt(u*u+v*v)); }
  }
  let q=vec3<u32>(round(clamp(o2,vec3<f32>(0.0),vec3<f32>(1.0))*255.0));
  outP[o]=q.x|(q.y<<8u)|(q.z<<16u)|(255u<<24u);
}`;
async function gpuInit(){
  if(!navigator.gpu){GPU.err='WebGPU ist in diesem Browser oder Fenster nicht verfügbar';return}
  try{
    const ad=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
    if(!ad){GPU.err='kein GPU-Adapter';return}
    const L=ad.limits;
    const dev=await ad.requestDevice({requiredLimits:{maxStorageBufferBindingSize:L.maxStorageBufferBindingSize,maxBufferSize:L.maxBufferSize,maxTextureDimension2D:L.maxTextureDimension2D}});
    const inf=ad.info||{};GPU.name=[inf.vendor,inf.architecture,inf.description].filter(Boolean).join(' ')||'GPU';
    dev.lost.then(e=>{GPU.ok=false;GPU.err='GPU-Verbindung verloren ('+(e.message||e.reason)+')';gpuBadge()});
    const tex=(b,view)=>({binding:b,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:'unfilterable-float',viewDimension:view}});
    const buf=(b,type)=>({binding:b,visibility:GPUShaderStage.COMPUTE,buffer:{type}});
    const mL=dev.createBindGroupLayout({entries:[buf(0,'uniform'),tex(1,'2d-array'),tex(2,'2d-array'),tex(3,'2d-array'),buf(4,'storage'),buf(5,'storage')]});
    const tL=dev.createBindGroupLayout({entries:[buf(0,'uniform'),buf(1,'read-only-storage'),buf(2,'read-only-storage'),buf(3,'read-only-storage'),buf(4,'storage')]});
    const mk=async(code,layout)=>{const mod=dev.createShaderModule({code});const ci=await mod.getCompilationInfo();const er=ci.messages.filter(m=>m.type==='error');if(er.length)throw new Error('Shader: '+er.map(m=>m.lineNum+': '+m.message).join('; '));
      return dev.createComputePipelineAsync({layout:dev.createPipelineLayout({bindGroupLayouts:[layout]}),compute:{module:mod,entryPoint:'main'}})};
    GPU.mergePL=await mk(WGSL_MERGE,mL);GPU.tonePL=await mk(WGSL_TONE,tL);GPU.mL=mL;GPU.tL=tL;
    GPU.dev=dev;GPU.ok=true;GPU.limits=L;
    GPU.dummy=dev.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  }catch(e){GPU.err='GPU-Start fehlgeschlagen: '+e.message;GPU.ok=false}
}
function gpuFail(e){console.warn('GPU',e);GPU.ok=false;GPU.err='GPU-Fehler, rechne mit dem Prozessor: '+(e.message||e);gpuBadge()}
function gpuBadge(){
  const el=$('#gpuinfo');if(!el)return;
  const cb=$('#usegpu');
  if(GPU.ok){el.textContent=GPU.want?'GPU':'CPU';el.title=(GPU.want?'Rechnet auf ':'GPU verfügbar, aber abgeschaltet: ')+GPU.name+' · '+poolSize()+' Worker-Threads';cb.disabled=false}
  else{el.textContent='CPU';el.title=(GPU.err||'GPU nicht verfügbar')+' · '+poolSize()+' Worker-Threads';cb.disabled=true;cb.checked=false}
  el.className='badge'+(gpuUse()?' on':'');
}
/* Bilder als Texturen hochladen (nur wenn sich die ausgerichteten Daten geändert haben) */
function gpuFrames(){
  const dev=GPU.dev,W=S.W,H=S.H,n=S.frames.length,keys=S.frames.map(f=>f.al);
  if(GPU.frTex&&GPU.frKeys&&GPU.frKeys.length===n&&GPU.frKeys.every((k,i)=>k===keys[i])&&GPU.frTex.width===W&&GPU.frTex.height===H)return;
  if(GPU.frTex){GPU.frTex.destroy();GPU.frW.destroy()}
  const L=Math.max(1,n);
  GPU.frTex=dev.createTexture({size:[W,H,L],format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  GPU.frW=dev.createTexture({size:[W,H,L],format:'r32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const P=W*H,a4=new Float32Array(P*4),a1=new Float32Array(P);
  S.frames.forEach((f,i)=>{
    const al=f.al;
    for(let k=0;k<P;k++){const o=k*ST,q=k*4;a4[q]=al[o];a4[q+1]=al[o+1];a4[q+2]=al[o+2];a4[q+3]=al[o+4];a1[k]=al[o+3]}
    dev.queue.writeTexture({texture:GPU.frTex,origin:[0,0,i]},a4,{bytesPerRow:W*16,rowsPerImage:H},[W,H,1]);
    dev.queue.writeTexture({texture:GPU.frW,origin:[0,0,i]},a1,{bytesPerRow:W*4,rowsPerImage:H},[W,H,1]);
  });
  GPU.frKeys=keys;
}
function gpuSeries(comb){
  const dev=GPU.dev,W=S.W,H=S.H,keys=comb.map(s=>s.res);
  if(GPU.serTex&&GPU.serKeys&&GPU.serKeys.length===keys.length&&GPU.serKeys.every((k,i)=>k===keys[i])&&GPU.serTex.width===W&&GPU.serTex.height===H)return;
  if(GPU.serTex)GPU.serTex.destroy();
  const L=Math.max(1,comb.length);
  GPU.serTex=dev.createTexture({size:[W,H,L],format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const P=W*H,a4=new Float32Array(P*4);
  comb.forEach((s,i)=>{const r=s.res;for(let k=0;k<P;k++){const q=k*4;a4[q]=r.rgb[k*3];a4[q+1]=r.rgb[k*3+1];a4[q+2]=r.rgb[k*3+2];a4[q+3]=r.cov[k]?1:0}
    dev.queue.writeTexture({texture:GPU.serTex,origin:[0,0,i]},a4,{bytesPerRow:W*16,rowsPerImage:H},[W,H,1])});
  GPU.serKeys=keys;
}
function gpuHdrBufs(P){
  if(GPU.hdrBuf&&GPU.hdrN===P)return;
  if(GPU.hdrBuf){GPU.hdrBuf.destroy();GPU.domBuf.destroy()}
  GPU.hdrBuf=GPU.dev.createBuffer({size:P*12,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
  GPU.domBuf=GPU.dev.createBuffer({size:P*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  GPU.hdrN=P;GPU.hdrSrc=null;
}
async function gpuRead(src,size){
  const st=GPU.dev.createBuffer({size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const ce=GPU.dev.createCommandEncoder();ce.copyBufferToBuffer(src,0,st,0,size);GPU.dev.queue.submit([ce.finish()]);
  await st.mapAsync(GPUMapMode.READ);const out=st.getMappedRange().slice(0);st.unmap();st.destroy();return out;
}
/* Fusion auf der GPU; gleiche Rechnung wie mergeFrames(1,combine). Gibt null zurück, wenn die GPU das nicht abdeckt. */
async function gpuMerge(combine){
  const fr=S.frames,n=fr.length;if(!n||n>16)return null;
  const comb=combine&&S.useSeries?S.series.filter(s=>s.use&&s.res):[];
  if(comb.length>8)return null;
  ensureAligned();
  const dev=GPU.dev,W=S.W,H=S.H,P=W*H,ex=exps();
  let idxA=[],idxB=[];fr.forEach((f,i)=>{if(f.zoneA)idxA.push(i);if(f.zoneB)idxB.push(i)});
  if(!idxA.length)idxA=idxB.slice();if(!idxB.length)idxB=idxA.slice();
  if(!idxA.length){idxA=idxB=fr.map((_,i)=>i)}
  const same=idxA.length===idxB.length&&idxA.every((v,i)=>v===idxB[i]);
  const {lo,hi,k,d0,d1}=S.p,emax=Math.max(...ex);
  const shortOf=idx=>idx.reduce((a,b)=>ex[b]<ex[a]?b:a,idx[0]);
  gpuFrames();gpuSeries(comb);gpuHdrBufs(P);
  const ab=new ArrayBuffer(464),u=new Uint32Array(ab),f=new Float32Array(ab),i32=new Int32Array(ab);
  const M=S.moon,q=M.q||1,ph=(M.phi||0)*Math.PI/180;
  u[0]=W;u[1]=H;u[2]=n;u[3]=comb.length;
  f[4]=lo;f[5]=hi;f[6]=lo*3;f[7]=hi-0.15;f[8]=d0;f[9]=d1;f[10]=M.cx;f[11]=M.cy;f[12]=M.r;f[13]=Math.cos(ph);f[14]=Math.sin(ph);f[15]=1/q;
  u[16]=same?1:0;u[17]=S.combMode==='median'?1:0;i32[18]=shortOf(idxA);i32[19]=shortOf(idxB);
  for(let i=0;i<n;i++){const o=20+i*4;f[o]=emax/ex[i];f[o+1]=Math.pow(ex[i]/emax,k);f[o+2]=ex[i];f[o+3]=(idxA.includes(i)?1:0)|(idxB.includes(i)?2:0)}
  comb.forEach((s,i)=>{const o=20+64+i*4,mc=s.res.mc;f[o]=mc.cx;f[o+1]=mc.cy;f[o+2]=mc.r});
  const ub=dev.createBuffer({size:464,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(ub,0,ab);
  const bg=dev.createBindGroup({layout:GPU.mL,entries:[{binding:0,resource:{buffer:ub}},{binding:1,resource:GPU.frTex.createView({dimension:'2d-array'})},{binding:2,resource:GPU.frW.createView({dimension:'2d-array'})},
    {binding:3,resource:GPU.serTex.createView({dimension:'2d-array'})},{binding:4,resource:{buffer:GPU.hdrBuf}},{binding:5,resource:{buffer:GPU.domBuf}}]});
  const ce=dev.createCommandEncoder(),pass=ce.beginComputePass();pass.setPipeline(GPU.mergePL);pass.setBindGroup(0,bg);pass.dispatchWorkgroups(Math.ceil(W/16),Math.ceil(H/16));pass.end();
  dev.queue.submit([ce.finish()]);
  const [rb,db]=await Promise.all([gpuRead(GPU.hdrBuf,P*12),gpuRead(GPU.domBuf,P*4)]);
  ub.destroy();
  const rgb=new Float32Array(rb),d32=new Uint32Array(db),dom=new Uint8Array(P);for(let i=0;i<P;i++)dom[i]=d32[i];
  const hd={w:W,h:H,s:1,rgb,dom,emax,gpu:true};GPU.hdrSrc=rgb;
  return hd;
}
/* Entwicklung auf der GPU: entspricht toneRGB(...,8) */
async function gpuTone(hd){
  const dev=GPU.dev,w=hd.w,h=hd.h,P=w*h,sc=hd.s;
  gpuHdrBufs(P);
  if(GPU.hdrSrc!==hd.rgb){dev.queue.writeBuffer(GPU.hdrBuf,0,hd.rgb);GPU.hdrSrc=hd.rgb}
  const p=S.p,ks=p.ks,ig=1/p.gam,NL=4096,ymax=8,lut=new Float32Array(NL+2),as=Math.asinh(ks);
  for(let i=0;i<=NL;i++){const t=i/NL,y=ymax*t*t;let v=ks>0.001?Math.asinh(ks*y)/as:y;lut[i]=Math.pow(clamp(v,0,1),ig)}
  lut[NL+1]=lut[NL];
  const gl=gainLUT(),pr=S.prof,sn=sunC(),M=S.moon,q=M.q||1,ph=(M.phi||0)*Math.PI/180,R=M.r/sc;
  const ab=new ArrayBuffer(80),u=new Uint32Array(ab),f=new Float32Array(ab);
  u[0]=w;u[1]=h;u[2]=gl?gl.length-1:0;u[3]=$('#black').checked?1:0;
  f[4]=Math.pow(2,p.ev);f[5]=p.bp;f[6]=p.sat;f[7]=pr?1/pr.bw:0;
  f[8]=sn.x/sc;f[9]=sn.y/sc;f[10]=M.cx/sc;f[11]=M.cy/sc;f[12]=R;f[13]=R-1/sc;f[14]=Math.cos(ph);f[15]=Math.sin(ph);f[16]=1/q;u[17]=gl?1:0;
  const ub=dev.createBuffer({size:80,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(ub,0,ab);
  const lb=dev.createBuffer({size:lut.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(lb,0,lut);
  let gb=GPU.dummy;if(gl){gb=dev.createBuffer({size:Math.max(16,gl.byteLength),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(gb,0,gl)}
  const ob=dev.createBuffer({size:P*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  const bg=dev.createBindGroup({layout:GPU.tL,entries:[{binding:0,resource:{buffer:ub}},{binding:1,resource:{buffer:GPU.hdrBuf,size:P*12}},{binding:2,resource:{buffer:lb}},{binding:3,resource:{buffer:gb}},{binding:4,resource:{buffer:ob}}]});
  const ce=dev.createCommandEncoder(),pass=ce.beginComputePass();pass.setPipeline(GPU.tonePL);pass.setBindGroup(0,bg);pass.dispatchWorkgroups(Math.ceil(w/16),Math.ceil(h/16));pass.end();
  dev.queue.submit([ce.finish()]);
  const out=await gpuRead(ob,P*4);
  ub.destroy();lb.destroy();ob.destroy();if(gb!==GPU.dummy)gb.destroy();
  return new Uint8ClampedArray(out);
}

/* ---------- Oberfläche ---------- */
const SPECS={
 align:[{k:'search',l:'Suchradius',min:4,max:80,step:1,u:' px'}],
 moon:[{k:'cx',l:'Mitte x',min:0,max:1000,step:0.05,geo:1,u:' px'},{k:'cy',l:'Mitte y',min:0,max:1000,step:0.05,geo:1,u:' px'},{k:'r',l:'Radius',min:10,max:500,step:0.05,geo:1,u:' px'},{k:'q',l:'Abplattung',min:0.95,max:1,step:0.0005,geo:1,fmt:v=>((1-v)*100).toFixed(2)+' %'},{k:'phi',l:'Achswinkel',min:-90,max:90,step:0.5,geo:1,fmt:v=>(+v).toFixed(1)+'°'},
   {k:'sdx',l:'Sonnenmitte Δx',min:-30,max:30,step:0.1,sun:'dx',u:' px',tone:1},{k:'sdy',l:'Sonnenmitte Δy',min:-30,max:30,step:0.1,sun:'dy',u:' px',tone:1}],
 merge:[{k:'lo',l:'Schwarzschwelle',min:0.001,max:0.03,step:0.0005,fmt:v=>(v*100).toFixed(2)+' %'},{k:'hi',l:'Sättigungsgrenze',min:0.6,max:1,step:0.005,fmt:v=>(v*100).toFixed(1)+' %'},{k:'k',l:'Gewicht lang',min:0,max:2,step:0.05,fmt:v=>v.toFixed(2)},{k:'d0',l:'Übergang ab',min:0,max:1.5,step:0.01,fmt:v=>v.toFixed(2)+' R'},{k:'d1',l:'Übergang bis',min:0.02,max:2,step:0.01,fmt:v=>v.toFixed(2)+' R'}],
 tone:[{k:'ev',l:'Belichtung',min:-20,max:10,step:0.05,fmt:v=>(v>=0?'+':'')+v.toFixed(2)+' EV',tone:1},{k:'alpha',l:'Radialausgleich',min:0,max:1.5,step:0.02,fmt:v=>v.toFixed(2),tone:1},{k:'ks',l:'Kompression',min:0.1,max:1000,step:0.01,log:1,fmt:v=>v<10?v.toFixed(1):Math.round(v),tone:1},{k:'gam',l:'Gamma',min:0.8,max:3,step:0.02,fmt:v=>v.toFixed(2),tone:1},{k:'bp',l:'Schwarzpunkt',min:0,max:0.2,step:0.002,fmt:v=>v.toFixed(3),tone:1},{k:'sat',l:'Farbsättigung',min:0,max:2.5,step:0.05,fmt:v=>v.toFixed(2),tone:1}]
};
const sliders={};
function buildSliders(){
  for(const grp of Object.keys(SPECS)){
    const host=$('#sl-'+grp);host.innerHTML='';
    for(const sp of SPECS[grp]){
      const wrapEl=document.createElement('div');wrapEl.className='sl';
      const id='s_'+sp.k;
      wrapEl.innerHTML=`<div class="top"><label for="${id}">${sp.l}</label><output id="o_${id}"></output></div><input type="range" id="${id}">`;
      host.appendChild(wrapEl);
      const inp=wrapEl.querySelector('input'),out=wrapEl.querySelector('output');
      inp.step=sp.log?'any':sp.step;
      const toS=v=>sp.log?Math.log10(v):v,fromS=s=>sp.log?Math.pow(10,s):Number(s);
      inp.min=toS(sp.min);inp.max=toS(sp.max);
      sliders[sp.k]={inp,out,sp,toS,fromS};
      const get=()=>sp.sun?S.sun[sp.sun]:sp.geo?S.moon[sp.k]:S.p[sp.k];
      const set=v=>{if(sp.sun)S.sun[sp.sun]=v;else if(sp.geo){S.moon[sp.k]=v;S.moon.ok=true}else S.p[sp.k]=v};
      const show=()=>{const v=get();out.textContent=sp.fmt?sp.fmt(v):(+v).toFixed(2)+(sp.u||'')};
      sliders[sp.k].sync=()=>{inp.value=toS(get());show()};
      const upd=final=>{set(fromS(inp.value));show();
        if(sp.sun){if(S.hdr)computeProfile();request('tone',1)}
        else if(sp.tone)request('tone',1);
        else if(grp==='align'){}
        else request('merge',final?1:2)};
      if(!sp.geo){const def=get();const lb=wrapEl.querySelector('label');lb.title='Doppelklick: Standardwert';lb.addEventListener('dblclick',()=>{inp.value=toS(def);upd(true);histPush(sp.l+' zurückgesetzt')})}
      inp.addEventListener('input',()=>upd(false));
      inp.addEventListener('change',()=>upd(true));
      sliders[sp.k].sync();
    }
  }
}
function syncSliders(){for(const k in sliders)sliders[k].sync()}
function setupGeoSliders(){
  const lim=Math.max(5,Math.round(S.moon.r*0.15));
  const m={cx:[0,S.W],cy:[0,S.H],r:[10,Math.max(S.W,S.H)/2],sdx:[-lim,lim],sdy:[-lim,lim]};
  for(const k in m){const s=sliders[k];if(!s)continue;s.inp.min=m[k][0];s.inp.max=m[k][1]}
  syncSliders();
}
function renderTable(){
  const tb=$('#ftable tbody');tb.innerHTML='';
  const ex=exps(),er=ex[S.ref]||1,exf=exifExps(),erf=exf[S.ref]||1,tmin=Math.min(...S.frames.map(f=>f.ts>0?f.ts:Infinity));
  S.frames.forEach((f,i)=>{
    const tr=document.createElement('tr');tr.dataset.i=i;if(i===S.viewFrame)tr.className='cur';
    const rel=Math.log2(ex[i]/er),meas=f.em>0?Math.log2(f.em/exf[i])-Math.log2((S.frames[S.ref].em||erf)/erf):NaN;
    tr.innerHTML=`<td><span class="sw" style="background:${f.hue}"></span></td><td class="nm" title="${esc(f.name)}">${esc(f.name)}</td>
    <td><input class="num" data-k="t" value="${fmtT(f.t)}" aria-label="Belichtungszeit ${i+1}"${f.tKnown?'':' style="border-color:var(--warn)" title="Aus dem Dateinamen nicht erkennbar, bitte eintragen"'}></td>
    <td><input class="num s" data-k="evc" value="${f.evc||0}" aria-label="EV-Korrektur ${i+1}"></td>
    <td>${(rel>=0?'+':'')+rel.toFixed(2)}</td>
    <td title="Abweichung der gemessenen Belichtung vom EXIF-Wert">${isFinite(meas)?(meas>=0?'+':'')+meas.toFixed(2):'–'}</td>
    <td>${f.ts>0&&isFinite(tmin)?(f.ts-tmin):'–'}</td>
    <td><input type="checkbox" data-k="zoneA" ${f.zoneA?'checked':''} aria-label="Zone A ${i+1}"></td>
    <td><input type="checkbox" data-k="zoneB" ${f.zoneB?'checked':''} aria-label="Zone B ${i+1}"></td>
    <td><input class="num s" data-k="dx" value="${f.dx.toFixed(2)}" aria-label="Versatz x ${i+1}"></td>
    <td><input class="num s" data-k="dy" value="${f.dy.toFixed(2)}" aria-label="Versatz y ${i+1}"></td>
    <td><input type="radio" name="ref" data-k="ref" ${i===S.ref?'checked':''} aria-label="Referenz ${i+1}"></td>
    <td><input type="radio" name="vf" data-k="vf" ${i===S.viewFrame?'checked':''} aria-label="Ansicht ${i+1}"></td>
    <td><button class="rm" data-k="rm" aria-label="Entfernen" title="Entfernen">×</button></td>`;
    tb.appendChild(tr);
  });
}
function renderSeries(){
  const host=$('#serlist');if(!host)return;
  const n=S.series.length;
  $('#fs-series').hidden=n<2;
  if(n<2){host.innerHTML='';return}
  host.innerHTML=S.series.map((s,i)=>{
    const r=s.res&&s.res.reg;
    const gl=s.glare>0.35?` <span class="warn">· Streulicht ×${Math.exp(s.glare).toFixed(1)}</span>`:'';
    const info=(i===S.cur?'liefert Rand und Protuberanzen':r?`${r.th.toFixed(2)}° · ${r.tx.toFixed(1)}/${r.ty.toFixed(1)} px · ×${r.k.toFixed(2)}`:'noch nicht gerechnet')+gl;
    return `<div class="row"><label><input type="checkbox" data-s="${i}" ${s.use||i===S.cur?'checked':''} ${i===S.cur?'disabled':''}> ${esc(s.name)}${s.files?` (${s.files.length} Bilder)`:''}</label><span style="flex:1"></span><button class="btn ic" data-sedit="${i}" ${i===S.cur?'disabled':''} title="Diese Serie bearbeiten (liefert Rand und Protuberanzen)">${i===S.cur?'aktiv':'wählen'}</button></div><div class="info" title="${info.replace(/<[^>]+>/g,'')}">${info}</div>`;
  }).join('');
}
$('#ftable tbody').addEventListener('change',e=>{
  const t=e.target,k=t.dataset.k;if(!k)return;const i=Number(t.closest('tr').dataset.i),f=S.frames[i];
  if(k==='t'){const v=parseT(t.value);if(v>0){f.t=v;f.tKnown=true}t.value=fmtT(f.t);calibrateExposures();renderTable()}
  else if(k==='evc'){const v=Number(String(t.value).replace(',','.'));f.evc=isFinite(v)?v:0;renderTable()}
  else if(k==='zoneA'||k==='zoneB'){f[k]=t.checked}
  else if(k==='dx'||k==='dy'){const v=Number(String(t.value).replace(',','.'));if(isFinite(v)){f[k]=v;f.dirty=true}t.value=f[k].toFixed(2);calibrateExposures();renderTable()}
  else if(k==='ref'){S.ref=i;renderTable();return}
  else if(k==='vf'){S.viewFrame=i;renderTable();if(S.view==='frame'||S.view==='align')request('tone',1);return}
  request('merge',1);
});
$('#ftable tbody').addEventListener('click',e=>{
  const t=e.target;if(t.dataset.k==='rm'&&!S.busy){const i=Number(t.closest('tr').dataset.i);S.frames.splice(i,1);S.frames.forEach((f,j)=>{f.id=j;f.hue=hue(j,S.frames.length)});S.ref=clamp(S.ref,0,Math.max(0,S.frames.length-1));S.viewFrame=S.ref;calibrateExposures();renderTable();if(S.frames.length)request('merge',1)}
});
$('#serlist').addEventListener('change',e=>{const i=e.target.dataset.s;if(i==null)return;S.series[+i].use=e.target.checked;request('merge',1)});
$('#serlist').addEventListener('click',e=>{const i=e.target.dataset.sedit;if(i==null)return;loadSeriesInteractive(+i)});
document.querySelectorAll('.tabs button').forEach(b=>b.addEventListener('click',()=>{
  S.view=b.dataset.view;document.querySelectorAll('.tabs button').forEach(x=>x.setAttribute('aria-pressed',x===b));request('tone',1)}));
$('#zoom').addEventListener('change',e=>{S.zoom=e.target.value;layoutCanvas();drawOverlay()});
$('#guides').addEventListener('change',drawOverlay);
$('#black').addEventListener('change',()=>request('tone',1));
$('#pick').addEventListener('click',()=>$('#file').click());
$('#file').addEventListener('change',e=>{loadFiles(e.target.files);e.target.value=''});
$('#demo').addEventListener('click',()=>makeDemo(1));
$('#demo3').addEventListener('click',()=>makeDemo(3));
$('#perser').addEventListener('change',e=>{const v=parseInt(e.target.value,10);S.perSeries=v>=2?v:7;e.target.value=S.perSeries});
$('#curve').addEventListener('change',e=>{S.p.curve=e.target.value});
$('#work').addEventListener('change',e=>{S.work=Number(e.target.value);const fs=S.series.length?S.series.flatMap(s=>s.files||[]):S.frames.filter(f=>f.file).map(f=>f.file);if(fs.length)loadFiles(fs)});
$('#align').addEventListener('click',async()=>{if(S.busy)return;status('Ausrichten …',true);await tick();S.p.alignMode=$('#alignmode').value;autoAlign();await ensureAlignedAsync();calibrateExposures();$('#alignmsg').textContent=S.msg;renderTable();request('merge',1)});
$('#alignmode').addEventListener('change',e=>{S.p.alignMode=e.target.value});
$('#zero').addEventListener('click',()=>{S.frames.forEach(f=>{f.dx=0;f.dy=0;f.dirty=true});calibrateExposures();renderTable();request('merge',1)});
$('#fitmoon').addEventListener('click',async()=>{if(S.busy)return;status('Mond suchen …',true);await tick();fitMoon();setupGeoSliders();$('#alignmsg').textContent='';request('merge',1)});
$('#ellipse').addEventListener('change',()=>$('#fitmoon').click());
$('#usegpu').addEventListener('change',e=>{GPU.want=e.target.checked;gpuBadge();request('merge',1)});
gpuInit().then(()=>{gpuBadge();updateInfo();if(gpuUse()&&S.frames.length)request('merge',1)});
$('#clickmoon').addEventListener('click',()=>{S.pick=!S.pick;ov.classList.toggle('pick',S.pick);$('#clickmoon').textContent=S.pick?'Jetzt ins Bild klicken':'Mitte anklicken';drawOverlay()});
ov.addEventListener('click',async e=>{
  if(!S.pick)return;const rc=ov.getBoundingClientRect(),x=(e.clientX-rc.left)/rc.width*S.W,y=(e.clientY-rc.top)/rc.height*S.H;
  S.pick=false;ov.classList.remove('pick');$('#clickmoon').textContent='Mitte anklicken';
  S.moon.cx=x;S.moon.cy=y;status('Mond suchen …',true);await tick();fitMoon([x,y]);setupGeoSliders();request('merge',1);histWhenIdle('Mondmitte angeklickt');
});
$('#autoev').addEventListener('click',()=>{autoEV();request('tone',1)});
$('#meas').addEventListener('change',e=>{S.p.meas=e.target.checked;renderTable();request('merge',1)});
$('#wbmode').addEventListener('change',e=>{S.p.wbMode=e.target.value;if(!S.frames.length)return;S.color=chooseColor(S.frames,S.ref);applyColor(S.frames,S.color);calibrateExposures();$('#wbinfo').textContent='Weißabgleich: '+S.color.src+(S.series.some(s=>s.res)?' · Serien bitte neu rechnen':'');renderTable();request('merge',1)});
$('#sercalc').addEventListener('click',()=>computeSeries());
$('#seruse').addEventListener('change',e=>{S.useSeries=e.target.checked&&S.series.some(s=>s.res);e.target.checked=S.useSeries;request('merge',1)});
$('#sermode').addEventListener('change',e=>{S.combMode=e.target.value;request('merge',1)});

/* ---------- Export ---------- */
async function blobSave(blob,name){
  const url=URL.createObjectURL(blob);
  const im=$('#exportimg');
  if(blob.type==='image/png'){if(im.dataset.url)URL.revokeObjectURL(im.dataset.url);im.src=url;im.dataset.url=url;im.style.display='block'}
  try{
    const d=window.claude&&claude.use?await claude.use('downloads'):null;
    if(d){await d.save({filename:name,data:blob});status('Gespeichert: '+name,false);if(blob.type!=='image/png')URL.revokeObjectURL(url);return}
  }catch(e){if(e&&e.code==='declined'){status('Speichern abgebrochen.',false);return}}
  const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
  if(blob.type!=='image/png')setTimeout(()=>URL.revokeObjectURL(url),60000);
  status('Download gestartet: '+name,false);
}
/* Baseline-TIFF, RGB, ein Streifen, Little Endian. bits 16 (Ganzzahl) oder 32 (Gleitkomma). */
/* Einstellungen und Info als ASCII-JSON (Umlaute als \uXXXX), damit sie in TIFF/PNG-Metadaten passen */
const asciiJSON=o=>JSON.stringify(o).replace(/[\u0080-￿]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
function writeTIFF(w,h,data,bits,desc){
  const enc=s=>{const u=new Uint8Array(s.length+1);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i)&127;return u};
  const dsc=enc(desc||''),sw=enc('Finsternis-Fusion '+VERSION);
  const bpc=bits/8,nb=w*h*3*bpc,nE=15,ifdOff=8,ifdLen=2+nE*12+4,bpsOff=ifdOff+ifdLen,resOff=bpsOff+6,sfOff=resOff+16,dOff=sfOff+8,swOff=dOff+dsc.length,dataOff=Math.ceil((swOff+sw.length)/16)*16;
  const buf=new ArrayBuffer(dataOff+nb),dv=new DataView(buf),u8=new Uint8Array(buf);
  dv.setUint16(0,0x4949,true);dv.setUint16(2,42,true);dv.setUint32(4,ifdOff,true);dv.setUint16(ifdOff,nE,true);
  const ent=[[256,4,1,w],[257,4,1,h],[258,3,3,bpsOff],[259,3,1,1],[262,3,1,2],[270,2,dsc.length,dOff],[273,4,1,dataOff],[277,3,1,3],[278,4,1,h],[279,4,1,nb],[282,5,1,resOff],[283,5,1,resOff+8],[284,3,1,1],[305,2,sw.length,swOff],[339,3,3,sfOff]];
  ent.forEach((e,i)=>{const o=ifdOff+2+i*12;dv.setUint16(o,e[0],true);dv.setUint16(o+2,e[1],true);dv.setUint32(o+4,e[2],true);if(e[1]===3&&e[2]===1)dv.setUint16(o+8,e[3],true);else dv.setUint32(o+8,e[3],true)});
  dv.setUint32(ifdOff+2+nE*12,0,true);
  for(let i=0;i<3;i++){dv.setUint16(bpsOff+i*2,bits,true);dv.setUint16(sfOff+i*2,bits===32?3:1,true)}
  dv.setUint32(resOff,72,true);dv.setUint32(resOff+4,1,true);dv.setUint32(resOff+8,72,true);dv.setUint32(resOff+12,1,true);
  u8.set(dsc,dOff);u8.set(sw,swOff);
  if(bits===32){const f=new Float32Array(buf,dataOff,w*h*3);f.set(data)}else new Uint16Array(buf,dataOff,w*h*3).set(data);
  return new Blob([buf],{type:'image/tiff'});
}
const CRC_T=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})();
function crc32(u){let c=0xFFFFFFFF;for(let i=0;i<u.length;i++)c=CRC_T[(c^u[i])&255]^(c>>>8);return (c^0xFFFFFFFF)>>>0}
/* tEXt-Blöcke (Description, Software) direkt hinter IHDR einfügen */
async function pngWithText(blob,pairs){
  const src=new Uint8Array(await blob.arrayBuffer()),parts=[src.subarray(0,33)];
  for(const [k,v] of pairs){
    const body=new Uint8Array(k.length+1+v.length);for(let i=0;i<k.length;i++)body[i]=k.charCodeAt(i);for(let i=0;i<v.length;i++)body[k.length+1+i]=v.charCodeAt(i)&127;
    const ch=new Uint8Array(12+body.length),dv=new DataView(ch.buffer);dv.setUint32(0,body.length);ch.set([116,69,88,116],4);ch.set(body,8);
    dv.setUint32(8+body.length,crc32(ch.subarray(4,8+body.length)));parts.push(ch);
  }
  parts.push(src.subarray(33));
  return new Blob(parts,{type:'image/png'});
}
function fullHDR(){if(!S.hdr)return null;if(S.hdr.s!==1){doMerge(1)}return S.hdr}
$('#exppng').addEventListener('click',()=>{
  const hd=fullHDR();if(!hd)return;const rgba=toneRGB(hd.rgb,hd.w,hd.h,1,8);
  const c=document.createElement('canvas');c.width=hd.w;c.height=hd.h;c.getContext('2d').putImageData(new ImageData(rgba,hd.w,hd.h),0,0);
  c.toBlob(async b=>blobSave(await pngWithText(b,[['Description',asciiJSON(infoJSON('PNG'))],['Software','Finsternis-Fusion '+VERSION]]),'finsternis-fusion.png'),'image/png');
});
$('#exptif').addEventListener('click',()=>{const hd=fullHDR();if(!hd)return;blobSave(writeTIFF(hd.w,hd.h,toneRGB(hd.rgb,hd.w,hd.h,1,16),16,asciiJSON(infoJSON('TIFF 16'))),'finsternis-fusion.tif')});
$('#exptif32').addEventListener('click',()=>{const hd=fullHDR();if(!hd)return;blobSave(writeTIFF(hd.w,hd.h,hd.rgb,32,asciiJSON(infoJSON('TIFF 32 linear'))),'finsternis-fusion-linear.tif')});
function paramsJSON(){
  const si=S.srcInfo||{w:S.srcW,h:S.srcH},fs=si.w/S.W,exf=exifExps();
  return {version:VERSION,arbeitsaufloesung:[S.W,S.H],quelle:{breite:si.w,hoehe:si.h,raw:!!si.raw,halbeGroesse:!!si.halfSize,kamera:si.model||'',faktorZuQuelle:+fs.toFixed(6),hinweis:si.halfSize?'Quelle ist das RAW in halber Größe (LibRaw half_size). Faktor zur vollen Sensorauflösung zusätzlich ×2.':''},
    farbe:S.color?{weissabgleich:S.color.mul,matrix:S.color.M,quelle:S.color.src}:null,
    mond:{cx:+S.moon.cx.toFixed(3),cy:+S.moon.cy.toFixed(3),r:+S.moon.r.toFixed(3),abplattung:+(1-(S.moon.q||1)).toFixed(5),grosseAchseGrad:+(S.moon.phi||0).toFixed(2),methode:S.moon.src},
    sonnenmitte:{dx:+S.sun.dx.toFixed(2),dy:+S.sun.dy.toFixed(2)},referenzbild:S.ref,parameter:S.p,
    bilder:S.frames.map((f,i)=>({datei:f.name,t:f.t,evc:f.evc,iso:f.iso,blende:f.ap,belichtungExif:exf[i],belichtungGemessen:f.em||null,zoneA:f.zoneA,zoneB:f.zoneB,dx:+f.dx.toFixed(3),dy:+f.dy.toFixed(3)})),
    serien:S.series.length>1?S.series.map((s,i)=>({name:s.name,dateien:s.files?s.files.map(f=>f.name):[],bearbeitet:i===S.cur,verwendet:!!(s.use&&(s.res||i===S.cur)),drehungGrad:s.res?+s.res.reg.th.toFixed(4):null,versatz:s.res?[+s.res.reg.tx.toFixed(3),+s.res.reg.ty.toFixed(3)]:null,helligkeit:s.res?+s.res.reg.k.toFixed(5):null,mond:s.res?s.res.moon:null})):[]};
}
/* Parameter plus Info (Rechner, Zeiten, Info-Feld, Historie) */
function infoJSON(kind){
  const o=paramsJSON(),rows={};
  document.querySelectorAll('#info dt').forEach(dt=>{rows[dt.textContent]=dt.nextElementSibling.textContent});
  o.export={art:kind||'JSON',zeitpunkt:new Date().toString()};
  o.info={feld:rows,rechner:{gpu:gpuUse(),gpuName:GPU.name||null,gpuHinweis:GPU.err||null,threads:navigator.hardwareConcurrency||null,workerPool:poolSize(),speicherGB:navigator.deviceMemory||null,browser:navigator.userAgent},
    zeitenMs:{rawDekodieren:S.decodeMs||null,verschieben:S.alignMs||null,fusion:S.lastMs||null,fusionAuf:S.lastDev||null,entwicklung:S.toneMs||null},meldung:$('#status').textContent};
  o.historie={aktuell:H.i,schritte:H.list.map((e,i)=>({nr:i,schritt:e.label,zeit:e.t.toLocaleTimeString('de-DE')}))};
  o.ansicht={schwarzeMondscheibe:$('#black').checked,abplattungErlaubt:$('#ellipse').checked,serienKombiniert:S.useSeries,serienModus:S.combMode};
  return o;
}
$('#expjson').addEventListener('click',async()=>{
  const j=JSON.stringify(infoJSON('JSON'),null,1);
  blobSave(new Blob([j],{type:'application/json'}),'finsternis-fusion-parameter.json');
  const ta=$('#jsonout');ta.style.display='block';ta.value=j;ta.select();
  try{await navigator.clipboard.writeText(j);status('Parameter in die Zwischenablage kopiert.',false)}catch(e){status('Kopieren blockiert, der Text steht im Feld unten.',false)}
});
/* Drag and drop */
let dragN=0;
addEventListener('dragenter',e=>{e.preventDefault();dragN++;document.body.classList.add('dragging')});
addEventListener('dragleave',e=>{dragN=Math.max(0,dragN-1);if(!dragN)document.body.classList.remove('dragging')});
addEventListener('dragover',e=>e.preventDefault());
addEventListener('drop',e=>{e.preventDefault();dragN=0;document.body.classList.remove('dragging');if(e.dataTransfer.files.length)loadFiles(e.dataTransfer.files)});
addEventListener('resize',()=>{layoutCanvas();drawOverlay()});

/* ---------- Historie (wie Lightroom): jeder Bearbeitungsschritt, Klick springt hin, Maus darüber zeigt das Bild ---------- */
const H={list:[],i:-1,restoring:false,pend:null};
function histSnap(){
  return {p:{...S.p},moon:{...S.moon},sun:{...S.sun},ref:S.ref,useSeries:S.useSeries,combMode:S.combMode,ser:S.series.map(s=>!!s.use),
    fr:S.frames.map(f=>[f.t,f.evc,f.zoneA,f.zoneB,f.dx,f.dy,f.em]),black:$('#black').checked,ell:$('#ellipse').checked};
}
function histKey(sn){return JSON.stringify(sn)}
function histReset(label){
  for(const e of H.list)if(e.img&&e.img.close)e.img.close();
  H.list=[];H.i=-1;histWhenIdle(label,true);
}
function histPush(label,force){
  if(H.restoring||!S.frames.length)return;
  const sn=histSnap(),k=histKey(sn),cur=H.list[H.i];
  if(!force&&cur&&cur.k===k)return;
  for(const e of H.list.splice(H.i+1))if(e.img&&e.img.close)e.img.close();
  const e={label,s:sn,k,img:null,t:new Date()};H.list.push(e);
  if(H.list.length>300){const x=H.list.shift();if(x.img&&x.img.close)x.img.close()}
  H.i=H.list.length-1;
  /* Vorschaubilder nur für die letzten 30 Schritte behalten (Speicher) */
  let n=0;for(let j=H.list.length-1;j>=0;j--){if(H.list[j].img&&++n>30){H.list[j].img.close&&H.list[j].img.close();H.list[j].img=null}}
  H.pend=e;if(!job&&!S.busy&&S.hdr&&S.hdr.s===1&&S.view==='result')histThumb();
  renderHist();
}
function histWhenIdle(label,force){
  const go=()=>{if(S.busy||S.pipe||job||sched||running){setTimeout(go,60);return}histPush(label,force)};setTimeout(go,30);
}
function histThumb(){
  const e=H.pend;if(!e||!window.createImageBitmap)return;H.pend=null;
  const sc=Math.min(1,900/Math.max(cv.width,cv.height));
  createImageBitmap(cv,{resizeWidth:Math.max(1,Math.round(cv.width*sc)),resizeHeight:Math.max(1,Math.round(cv.height*sc)),resizeQuality:'medium'}).then(b=>{if(e.img&&e.img.close)e.img.close();e.img=b}).catch(()=>{});
}
function histRestore(j){
  const e=H.list[j];if(!e||S.busy)return;
  H.restoring=true;
  try{
    const sn=e.s;
    if(sn.p.wbMode!==S.p.wbMode){$('#wbmode').value=sn.p.wbMode;$('#wbmode').dispatchEvent(new Event('change'))}
    Object.assign(S.p,sn.p);S.moon={...sn.moon};S.sun={...sn.sun};S.ref=sn.ref;S.combMode=sn.combMode;
    sn.ser.forEach((u,k)=>{if(S.series[k])S.series[k].use=u});
    S.useSeries=sn.useSeries&&S.series.some(s=>s.res);
    if(sn.fr.length===S.frames.length)S.frames.forEach((f,k)=>{const a=sn.fr[k];if(f.dx!==a[4]||f.dy!==a[5])f.dirty=true;[f.t,f.evc,f.zoneA,f.zoneB,f.dx,f.dy,f.em]=a});
    $('#black').checked=sn.black;$('#ellipse').checked=sn.ell;$('#meas').checked=S.p.meas;$('#alignmode').value=S.p.alignMode;
    $('#seruse').checked=S.useSeries;$('#sermode').value=S.combMode;
    syncSliders();setupGeoSliders();renderTable();renderSeries();
    H.i=j;S.msg='Historie: '+e.label;
    request('merge',1);
  }finally{H.restoring=false}
  renderHist();
}
const histFmt=d=>d.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
/* Historie-Liste so hoch wie der Platz zwischen Datei/Serien und Info erlaubt */
function fitHist(){
  const L=$('#left'),ol=$('#hist'),d=ol&&ol.closest('details');if(!L||!d||!d.open)return;
  let others=0;for(const c of L.children)if(c!==d)others+=c.offsetHeight;
  const chrome=d.offsetHeight-ol.offsetHeight;
  const avail=L.clientHeight-others-chrome-4;
  ol.style.maxHeight=Math.max(80,avail)+'px';
}
function renderHist(){
  const ol=$('#hist');if(!ol)return;
  ol.innerHTML='';
  for(let j=H.list.length-1;j>=0;j--){
    const e=H.list[j],li=document.createElement('li');li.dataset.j=j;li.textContent=e.label;li.title=e.label+' · '+histFmt(e.t);
    if(j===H.i)li.className='cur';else if(j>H.i)li.className='fut';
    ol.appendChild(li);
  }
  $('#undo').disabled=H.i<=0;$('#redo').disabled=H.i>=H.list.length-1;
  fitHist();
}
{
  const ol=$('#hist'),hov=document.createElement('canvas');hov.id='hov';$('#wrap').insertBefore(hov,$('#ov'));
  const show=e=>{if(!e||!e.img){hov.style.display='none';return}hov.width=e.img.width;hov.height=e.img.height;hov.getContext('2d').drawImage(e.img,0,0);hov.style.display='block'};
  ol.addEventListener('mouseover',ev=>{const li=ev.target.closest('li');if(!li)return;const j=+li.dataset.j;show(j===H.i?null:H.list[j])});
  ol.addEventListener('mouseleave',()=>show(null));
  ol.addEventListener('click',ev=>{const li=ev.target.closest('li');if(!li)return;show(null);histRestore(+li.dataset.j)});
  $('#undo').addEventListener('click',()=>histRestore(H.i-1));
  $('#redo').addEventListener('click',()=>histRestore(H.i+1));
  $('#histclear').addEventListener('click',()=>{const e=H.list[H.i];if(!e)return;for(const x of H.list)if(x!==e&&x.img&&x.img.close)x.img.close();H.list=[e];H.i=0;renderHist()});
  addEventListener('keydown',ev=>{
    if(!(ev.ctrlKey||ev.metaKey))return;const t=ev.target;if(t&&(t.tagName==='TEXTAREA'||(t.tagName==='INPUT'&&/text|number/.test(t.type))))return;
    const k=ev.key.toLowerCase();
    if(k==='z'&&!ev.shiftKey){ev.preventDefault();histRestore(H.i-1)}
    else if(k==='y'||(k==='z'&&ev.shiftKey)){ev.preventDefault();histRestore(H.i+1)}
  });
  /* Änderungen an Reglern, Schaltern, Auswahlfeldern und der Tabelle automatisch erfassen */
  const skip=new Set(['file','perser','work','curve','helpt','guides','zoom','ellipse']);
  const nameOf=el=>{
    if(el.type==='range'){const k=el.id.replace(/^s_/,''),sl=sliders[k];return sl?`${sl.sp.l}: ${sl.out.textContent}`:el.id}
    const tr=el.closest('#ftable tr');
    if(tr){const td=el.closest('td'),col=[...tr.children].indexOf(td),th=$('#ftable thead tr').children[col],f=S.frames[+tr.dataset.i];
      const nm=f?f.name:'Bild';const h=th?th.textContent:'';
      if(el.type==='radio')return `${h==='Ref.'?'Referenzbild':'Ansicht'}: ${nm}`;
      if(el.type==='checkbox')return `${h} ${el.checked?'an':'aus'}: ${nm}`;
      return `${h} ${el.value}: ${nm}`}
    if(el.dataset.s!=null){const sr=S.series[+el.dataset.s];return `${sr?sr.name:'Serie'} ${el.checked?'einbezogen':'ausgeschlossen'}`}
    const lab=el.closest('label')||document.querySelector(`label[for="${el.id}"]`);
    let t=lab?lab.textContent.trim():(el.getAttribute('aria-label')||el.id);
    if(el.type==='checkbox')return `${t} ${el.checked?'an':'aus'}`;
    if(el.tagName==='SELECT')return `${t.replace(el.textContent.trim(),'').trim()||t}: ${el.options[el.selectedIndex].text}`;
    return t;
  };
  document.addEventListener('change',ev=>{
    const el=ev.target;if(H.restoring||!el||skip.has(el.id))return;
    if(!el.closest('#panel,#left,#ftable'))return;
    if(el.closest('#ftable')&&el.type==='radio'&&el.dataset.k==='vf')return;
    histWhenIdle(nameOf(el));
  });
  const btn={align:'Automatisch ausgerichtet',zero:'Ausrichtung zurückgesetzt',fitmoon:'Mond gesucht',autoev:'Auto-Belichtung',sercalc:'Serien berechnet'};
  for(const id in btn)$('#'+id).addEventListener('click',()=>histWhenIdle(btn[id]));
  renderHist();
  addEventListener('resize',fitHist);
  if(window.ResizeObserver){const histRO=new ResizeObserver(()=>fitHist());for(const c of $('#left').children)if(!c.querySelector('#hist'))histRO.observe(c)}
  for(const d of $('#left').querySelectorAll('details'))d.addEventListener('toggle',fitHist);
}
/* Lightroom-artige Bedienung: Panels ein-/ausblenden, Hilfe, Zustand merken */
{
  const st=$('#stage');
  if(window.ResizeObserver){const stageRO=new ResizeObserver(()=>{layoutCanvas();drawOverlay()});stageRO.observe(st)}
  const ls={get:k=>{try{return localStorage.getItem('ff.'+k)}catch(e){return null}},set:(k,v)=>{try{localStorage.setItem('ff.'+k,v)}catch(e){}}};
  for(const d of document.querySelectorAll('details.pn,#film')){
    const k='open.'+(d.dataset.k||d.id),v=ls.get(k);if(v!==null)d.open=v==='1';
    d.addEventListener('toggle',()=>ls.set(k,d.open?'1':'0'));
  }
  const help=$('#helpt');help.checked=ls.get('help')==='1';document.body.classList.toggle('help',help.checked);
  help.addEventListener('change',()=>{document.body.classList.toggle('help',help.checked);ls.set('help',help.checked?'1':'0')});
  const tp=()=>{document.body.classList.toggle('nopanel');layoutCanvas();drawOverlay()};
  $('#togglepanel').addEventListener('click',tp);
  addEventListener('keydown',e=>{if(e.key==='Tab'&&!e.shiftKey&&(document.activeElement===document.body||document.activeElement===null)){e.preventDefault();tp()}});
}
buildSliders();
window.__api={makeDemo,loadFiles,pipeline,render,request,computeSeries,loadSeriesInteractive,paramsJSON,withLib,decodeRaw,writeTIFF};
makeDemo(1);

