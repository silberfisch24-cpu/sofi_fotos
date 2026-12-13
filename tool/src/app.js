
const $=s=>document.querySelector(s);
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const sstep=(a,b,x)=>{if(x<=a)return 0;if(x>=b)return 1;const t=(x-a)/(b-a);return t*t*(3-2*t)};
const tick=()=>new Promise(r=>setTimeout(r,0));
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const VERSION='2.39';
const ST=5;/* Kanäle je ausgerichtetem Pixel: R,G,B,Gewicht,Rohsättigung */

const S={frames:[],W:0,H:0,work:1400,ref:0,viewFrame:0,view:'result',zoom:'fit',pick:false,demo:false,busy:false,
  moon:{cx:0,cy:0,r:100,q:1,phi:0,ok:false,src:''},sun:{dx:0,dy:0},hdr:null,prof:null,needAuto:false,msg:'',color:null,calib:null,
  side:{},series:[],cur:0,useSeries:false,perSeries:7,combMode:'mean',srcInfo:null,
  p:{lo:0.004,hi:0.92,k:1,d0:0.08,d1:0.35,ev:0,bp:0.009,ks:4.5,gam:0.8,alpha:0.4,himmel:0.6,sat:1,search:24,alignMode:'all',meas:true,wbMode:'day',curve:'auto',objKorr:true,dispMessen:true,filterArt:'fnrgf',filterStaerke:0.55,filterOrdnung:12,filterDetail:2,protSchutz:true,himmelVorFilter:false,farbvEinheitlich:false,serienKappa:3,kappaArbeitspixel:false,knie:true,knieK:0.9,knieW:14,struktur:true,strukturA:1,strukturLuft:0.4}};
/* Entwicklungs-Standard ab v2.16 = Christians Einstellung vom 10.12.2026 (Serie 9380–9386); EV setzt beim Laden die Auto-Belichtung. */
window.__S=S;
const DEFP=JSON.parse(JSON.stringify(S.p));/* Standardwerte für das Handbuch */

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
/* RAW-Pixel nativ über serve.py (v2.36): rawpy nutzt dieselbe LibRaw wie die WASM-Fassung, nativ etwa 3,5× schneller je
   Datei und auf allen Kernen. Metadaten und Farbdaten kommen weiter aus der WASM-LibRaw (open + metadata ≈ 85 ms je Datei),
   nur imageData entfällt. Die erste Datei jeder Sitzung wird zusätzlich mit WASM dekodiert und bitweise verglichen; bei der
   kleinsten Abweichung (andere LibRaw-Version) oder einem Serverfehler gilt für den Rest der Sitzung wieder WASM. */
const NATIV={ok:false,geprueft:false,pruefLaeuft:false,libraw:'',grund:'nicht geprüft'};
async function nativInit(){
  if(!/^https?:$/.test(location.protocol)||!self.crossOriginIsolated){NATIV.grund='nur über start-tool.bat/serve.py';return}
  try{const r=await (await fetch('api/raw/pruefen')).json();NATIV.ok=!!r.ok;NATIV.libraw=r.libraw||'';NATIV.grund=r.ok?'':(r.grund||'Server ohne rawpy')}
  catch(e){NATIV.ok=false;NATIV.grund='serve.py zu alt oder nicht erreichbar'}
}
function nativAus(grund){if(NATIV.ok){NATIV.ok=false;NATIV.grund=grund;console.warn('RAW nativ aus:',grund)}}
/* Der Server liest die Datei selbst aus dem RAW-Ordner (Feld „RAW-Ordner“ beim Vollexport); Name, Größe und Änderungszeit
   müssen zur Datei im Browser passen. Ohne Ordner bleibt es bei WASM: Hochladen (21 MB je Datei) war im Test langsamer als
   WASM selbst. Gibt null zurück, wenn kein Ordner angegeben ist oder die Datei dort fehlt (dann WASM für diese Datei). */
function rawOrdner(){const el=document.getElementById('vollordner');return el?el.value.trim():''}
async function rawNativ(file){
  const ord=rawOrdner();if(!ord)return null;
  const r=await fetch('api/raw/halb?'+new URLSearchParams({ordner:ord,name:file.name,groesse:file.size,zeit:file.lastModified}));
  if(r.status===404)return null;
  if(!r.ok)throw new Error((await r.json().catch(()=>({}))).fehler||('HTTP '+r.status));
  const w=+r.headers.get('X-Breite'),h=+r.headers.get('X-Hoehe'),data=new Uint16Array(await r.arrayBuffer());
  if(!(w>0&&h>0)||data.length!==w*h*3)throw new Error('Antwort unvollständig');
  return {width:w,height:h,colors:3,data};
}
/* Mehrere RAW-Dateien gleichzeitig dekodieren: je Datei ein eigener LibRaw-Worker (bis zu 6 parallel).
   Nativ (geprüft): alle Pixel-Anfragen sofort starten, der Server verteilt sie auf seine Prozesse. */
async function decodeRawParallel(files,onDone){
  const K=Math.max(1,Math.min(files.length,6,(navigator.hardwareConcurrency||4)-1));
  const natP=NATIV.ok&&NATIV.geprueft&&rawOrdner()?files.map(f=>rawNativ(f).catch(e=>({fehler:e}))):null;
  const libs=Array.from({length:K},()=>createLib()),out=new Array(files.length);let next=0,done=0;
  try{
    await Promise.all(libs.map(async L=>{
      while(next<files.length){const n=next++;out[n]=await decodeRaw(files[n],L.call,natP&&natP[n]);done++;onDone&&onDone(done,files.length)}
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
async function decodeRaw(file,call,natP){
  const buf=new Uint8Array(await file.arrayBuffer());
  /* Sitzungsprüfung nur an einer Datei; die übrigen Dateien derselben Runde nehmen solange WASM */
  const pruef=!natP&&NATIV.ok&&!NATIV.geprueft&&!NATIV.pruefLaeuft&&!!rawOrdner();
  if(pruef)NATIV.pruefLaeuft=true;
  if(!natP&&NATIV.ok&&(pruef||NATIV.geprueft))natP=rawNativ(file).catch(e=>({fehler:e}));
  await call('open',buf,RAW_OPTS);
  const meta=await call('metadata',true);
  let img=null;
  if(natP){const r=await natP;if(r&&r.fehler)nativAus('Server: '+r.fehler.message);else if(r&&NATIV.ok)img=r}
  if(!img||pruef){
    const wi=await call('imageData');
    if(img){/* Sitzungsprüfung: nativ = WASM bitweise */
      const a=img.data,b=wi&&wi.data;let gleich=!!b&&a.length===b.length&&img.width===wi.width&&img.height===wi.height;
      if(gleich)for(let i=0;i<a.length;i++)if(a[i]!==b[i]){gleich=false;break}
      if(gleich)NATIV.geprueft=true;else{nativAus('weicht von LibRaw-WASM ab');img=wi}
    }else img=wi;
  }
  if(pruef)NATIV.pruefLaeuft=false;
  if(!img||!img.data||!img.width)throw new Error('Das Format dieser RAW-Datei lässt sich im Browser nicht dekodieren. Exportiere sie als lineares 16-Bit-TIFF (z. B. RawTherapee, Profil „linear“).');
  if(img.colors!==3)throw new Error('Unerwartete Kanalzahl im RAW.');
  const cd=meta.color_data||{};
  const M=cd.rgb_cam?cd.rgb_cam.slice(0,3).map(r=>[r[0],r[1],r[2]]):null;
  return {w:img.width,h:img.height,data:img.data,ch:3,clipAt:CLIP,raw:true,
    color:{cam:normMul(cd.cam_mul),pre:normMul(cd.pre_mul),M:validM(M)?M:null},
    meta:{t:meta.shutter>0?meta.shutter:NaN,iso:meta.iso_speed,ap:meta.aperture,ts:meta.timestamp>0?meta.timestamp:0,model:meta.camera_model||'',
      lens:(meta.lens&&(meta.lens.Lens||(meta.lens.makernotes&&meta.lens.makernotes.Lens)))||'',focal:meta.focal_len||0,filters:meta.filters>>>0,flip:meta.flip|0}};
}
/* Hot-Pixel vor dem Mitteln (nur RAW in halber Größe): Ein Halbgrößen-Pixel ist ein Bayer-Block, R und B kommen aus je
   einer Photosite, G aus zweien. Eine defekte Photosite hebt daher nur EINEN Kanal eines Pixels an. Ein Stern oder eine
   Protuberanz ist dagegen durch Beugung (Airy-Scheibe bei f/8 ≈ 11 µm ≈ 3,4 Photosites) und Luftunruhe über mehrere
   Pixel und alle Kanäle verteilt. Kriterium je Kanal: Wert > 2 × Maximum der 8 Nachbarn + 0,2 % des Weißpunkts, und
   kein anderer Kanal desselben Pixels ist herausgehoben (> 1,5 × Median seiner 8 Nachbarn + 0,2 %). Ersatz: Median der
   8 Nachbarn. Median statt Maximum (v2.13, QA PR 8): Bei scharfen Sternen (σ ≤ 1,2 Photosites) sind die Nachbarn
   jenseits des Sterns so hell wie das Pixel selbst; gegen das Maximum gälte der Stern als Hot-Pixel.
   Gleiches Kriterium im Skript (hot_pixels in finsternis_voll.py) auf den Bayer-Ebenen der Rohdaten. Rückgabe: Anzahl. */
const HOT={K:2,KO:1.5,ABS:0.002};
function hotPixels(src){
  const {w,h,data:d}=src,ch=src.ch;if(ch!==3||w<3||h<3)return 0;
  const one=d instanceof Float32Array?1:65535,abs=HOT.ABS*one,nb=new Float64Array(8),off=[-w-1,-w,-w+1,-1,1,w-1,w,w+1];
  const nmax=(p,c)=>{let m=0;for(const o of off){const v=d[(p+o)*3+c];if(v>m)m=v}return m};
  const nmed=(p,c)=>{for(let k=0;k<8;k++)nb[k]=d[(p+off[k])*3+c];nb.sort();return (nb[3]+nb[4])/2};
  let n=0;
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
    const p=y*w+x;
    for(let c=0;c<3;c++){
      const v=d[p*3+c];if(v<=abs)continue;
      const m=nmax(p,c);if(v<=HOT.K*m+abs)continue;
      let other=false;for(let c2=0;c2<3;c2++)if(c2!==c&&d[p*3+c2]>HOT.KO*nmed(p,c2)+abs){other=true;break}
      if(other)continue;
      d[p*3+c]=nmed(p,c);n++;
    }
  }
  return n;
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
/* ================= Objektivprofil und Farbversatz (ab v2.10) =================
   Dieselben Modelle wie vollaufloesung/objektiv.py, dort mit Quellen beschrieben. Alle Profil-Längen hier in
   Pixeln der vollen Sensorauflösung (Ausgabeausrichtung), xn = (x − x0)/fx, r² = xn² + yn²:
   - Vignettierung: beobachtet = ideal · V(r), V = 1 + k1·r² + k2·r⁴ + k3·r⁶ → Kamera-RGB / V.
   - Farbquerfehler: Rot bzw. Blau an der Stelle T stammt aus T' = x0 + (T − x0)·s(r), s = a0 + a1·r + a2·r² + a3·r⁴ + a4·r⁶.
   - Halbe Größe (LibRaw half_size): Ein Halbpixel ist ein 2×2-Bayer-Block. Grün (Mittel beider G) liegt in der Blockmitte,
     Rot und Blau aber auf ihrer Photosite, ±0,5 Sensorpixel daneben. Das wird hier mitkorrigiert (Blockmitte).
   - Farbversatz am Mondrand (atmosphärische Dispersion): je Kanal den Mondrand messen; was nach Abzug von Querfarbfehler und
     Photosite-Lage übrig bleibt, ist eine Verschiebung d von Rot bzw. Blau gegen Grün.
   Alles wirkt auf f.cam (linearer Kamera-RGB, vor Weißabgleich) in der Arbeitsauflösung. Rot/Blau werden dabei nur EINMAL
   neu abgetastet (Querfarbfehler + Blockmitte + d zusammen). Das Skript macht dasselbe vor dem Demosaicing auf den
   Bayer-Ebenen, dort sind die Werte genauer; das Tool braucht sie vor allem für die Vorschau und die Mondsuche. */
/* Auszug aus der Lensfun-Datenbank (CC BY-SA 3.0, Lensfun-Projekt, siehe THIRD_PARTY_LICENSES.md), aus
   vollaufloesung/objektive/lensfun_auszug.xml: m Modellnamen, c Cropfaktor der Kalibrierung, a Seitenverhältnis,
   v Vignettierung „pa“ [Brennweite, Blende, k1, k2, k3] (größte Entfernung), t TCA „poly3“ [Brennweite, vr, cr, br, vb, cb, bb]. */
const LENSFUN=[{"m":["Canon EF 70-300mm f/4-5.6L IS USM"],"c":1.605,"a":1.5,"v":[],"t":[[70.0,1.0003652,0.0,-1.98e-05,0.9999893,0.0,1.98e-05],[100.0,1.0003224,0.0,-3.98e-05,0.9999341,0.0,3.67e-05],[135.0,1.0002305,0.0,-3.3e-05,0.9998913,0.0,2.49e-05],[200.0,1.0000548,0.0,-2.94e-05,0.9998503,0.0,2.33e-05],[300.0,0.9998321,0.0,-2.32e-05,0.999892,0.0,-1.09e-05]]},{"m":["Canon EF 70-300mm f/4-5.6L IS USM"],"c":1.0,"a":1.5,"v":[[70.0,4.0,-0.558,-0.0998,0.1127],[70.0,4.5,-0.3398,-0.2963,0.1602],[70.0,5.0,-0.1781,-0.3772,0.1499],[70.0,5.6,-0.2161,0.0326,-0.114],[70.0,6.3,-0.2615,0.1579,-0.1124],[70.0,7.1,-0.2498,0.0902,-0.0242],[70.0,8.0,-0.2378,0.0459,0.0172],[70.0,9.0,-0.2419,0.0527,0.0135],[70.0,10.0,-0.2376,0.0462,0.0168],[70.0,11.0,-0.2438,0.0594,0.0088],[70.0,13.0,-0.2489,0.0717,0.0015],[70.0,14.0,-0.2492,0.0704,0.0025],[70.0,16.0,-0.2517,0.08,-0.0046],[70.0,18.0,-0.252,0.0815,-0.006],[70.0,20.0,-0.2526,0.0828,-0.0063],[70.0,22.0,-0.2591,0.0958,-0.0137],[70.0,25.0,-0.2605,0.0999,-0.0164],[70.0,29.0,-0.2623,0.1014,-0.0158],[70.0,32.0,-0.2642,0.1068,-0.0198],[81.0,4.0,-0.7181,0.1841,-0.026],[81.0,4.5,-0.5571,-0.0624,0.0885],[81.0,5.0,-0.3266,-0.3706,0.2221],[81.0,5.6,-0.1705,-0.2611,0.0768],[81.0,6.3,-0.2277,-0.0019,-0.0549],[81.0,7.1,-0.2449,0.0577,-0.0494],[81.0,8.0,-0.2278,-0.0233,0.0475],[81.0,9.0,-0.2187,-0.0464,0.065],[81.0,32.0,-0.2622,0.0178,0.0418],[100.0,4.0,-0.7772,0.3343,-0.0928],[100.0,4.5,-0.5079,-0.1323,0.1448],[100.0,5.0,-0.3019,-0.3678,0.2369],[100.0,5.6,-0.157,-0.3499,0.1804],[100.0,6.3,-0.2086,-0.0713,0.0011],[100.0,7.1,-0.2738,0.149,-0.1211],[100.0,8.0,-0.2773,0.1191,-0.0476],[100.0,9.0,-0.2603,0.0484,0.0186],[100.0,10.0,-0.2589,0.048,0.0178],[100.0,11.0,-0.2634,0.056,0.013],[100.0,13.0,-0.2708,0.0691,0.008],[100.0,14.0,-0.2662,0.06,0.0133],[100.0,16.0,-0.2717,0.0697,0.0093],[100.0,32.0,-0.2842,0.085,0.0072],[112.0,4.5,-0.7241,0.1831,0.0097],[112.0,5.0,-0.3295,-0.392,0.2739],[112.0,5.6,-0.1422,-0.5599,0.3353],[112.0,6.3,-0.1636,-0.2394,0.0895],[112.0,7.1,-0.2174,-0.0168,-0.054],[112.0,8.0,-0.271,0.1458,-0.1106],[112.0,9.0,-0.2562,0.0632,-0.0098],[112.0,10.0,-0.2388,0.0133,0.0313],[112.0,11.0,-0.2363,0.0114,0.0316],[112.0,13.0,-0.2509,0.049,0.0078],[112.0,14.0,-0.2469,0.0413,0.0117],[112.0,16.0,-0.256,0.0667,-0.0064],[116.0,32.0,-0.2828,0.122,-0.0369],[124.0,36.0,-0.2832,0.1093,-0.0103],[128.0,11.0,-0.2704,0.0919,-0.0034],[128.0,13.0,-0.2697,0.0893,-0.0024],[128.0,14.0,-0.2725,0.093,-0.0033],[128.0,16.0,-0.2772,0.1,-0.0051],[135.0,4.5,-0.6297,0.0283,0.0736],[135.0,5.0,-0.3968,-0.3249,0.2356],[135.0,5.6,-0.1476,-0.5395,0.3019],[135.0,6.3,-0.1245,-0.3862,0.1831],[135.0,7.1,-0.187,-0.0997,-0.0126],[135.0,8.0,-0.2824,0.2183,-0.1902],[135.0,9.0,-0.2917,0.2002,-0.1155],[135.0,10.0,-0.2729,0.1228,-0.0398],[160.0,5.0,-0.4051,-0.5051,0.3449],[160.0,5.6,-0.1236,-0.7039,0.3494],[160.0,6.3,-0.1427,-0.2875,0.0572],[160.0,7.1,-0.1884,-0.1005,-0.0394],[160.0,8.0,-0.2482,0.0997,-0.1242],[160.0,40.0,-0.3269,0.1865,-0.0496],[182.0,40.0,-0.2988,0.1522,-0.0489],[188.0,11.0,-0.2707,0.0944,-0.0149],[188.0,13.0,-0.2706,0.0943,-0.0144],[188.0,14.0,-0.2741,0.0962,-0.0131],[188.0,16.0,-0.2779,0.1055,-0.019],[200.0,5.0,-0.2152,-1.0645,0.693],[200.0,5.6,0.001,-1.1114,0.5906],[200.0,6.3,-0.0949,-0.446,0.0946],[200.0,7.1,-0.2151,0.0283,-0.1992],[200.0,8.0,-0.3066,0.3116,-0.3056],[200.0,9.0,-0.305,0.2448,-0.1675],[200.0,10.0,-0.2842,0.1507,-0.0701],[236.0,5.6,-0.2732,-0.9665,0.6682],[236.0,6.3,0.0011,-1.014,0.5286],[236.0,7.1,-0.0716,-0.4892,0.1356],[236.0,8.0,-0.2674,0.2467,-0.2992],[236.0,9.0,-0.2898,0.2505,-0.1963],[236.0,45.0,-0.3839,0.3245,-0.1407],[260.0,5.6,-0.4252,-0.5946,0.4567],[277.0,32.0,-0.2833,0.1303,-0.0356],[277.0,45.0,-0.2894,0.1608,-0.0603],[300.0,5.6,-0.571,-0.1995,0.2138],[300.0,6.3,-0.2521,-0.5731,0.3459],[300.0,7.1,-0.1493,-0.479,0.2215],[300.0,8.0,-0.191,-0.1128,-0.0227],[300.0,9.0,-0.2654,0.159,-0.1405],[300.0,10.0,-0.2769,0.1569,-0.0843],[300.0,11.0,-0.2535,0.0619,0.0069],[300.0,13.0,-0.2594,0.0764,-0.0028],[300.0,14.0,-0.2561,0.0674,0.0026],[300.0,16.0,-0.2665,0.0907,-0.0122],[300.0,18.0,-0.2694,0.1055,-0.0233],[300.0,20.0,-0.2689,0.1025,-0.0202],[300.0,22.0,-0.2751,0.1188,-0.0303],[300.0,25.0,-0.2762,0.1196,-0.0299],[300.0,29.0,-0.275,0.1153,-0.0263],[300.0,32.0,-0.2832,0.1403,-0.0443],[300.0,45.0,-0.3393,0.2337,-0.0925]],"t":[]}];
const DIAG_KB=Math.hypot(36,24);
const normName=s=>(s||'').toLowerCase().replace(/canon/g,'').replace(/mm/g,'').replace(/[^0-9a-z./-]/g,'');
const sameLens=(a,b)=>{a=normName(a);b=normName(b);return !!a&&!!b&&(a===b||a.endsWith(b)||b.endsWith(a))};
/* EXIF aus CR3 (Boxen CMT1/CMT2) oder TIFF-basierten RAWs: Objektiv, Brennweite, Blende, Pixelabstand (FocalPlaneXResolution) */
async function readExif(file,bytes=4<<20){
  const d=new Uint8Array(await file.slice(0,bytes).arrayBuffer()),tags={};
  const tiff=base=>{
    const le=d[base]===0x49,u16=p=>le?d[p]|d[p+1]<<8:d[p]<<8|d[p+1],u32=p=>(le?(d[p]|d[p+1]<<8|d[p+2]<<16|d[p+3]<<24):(d[p]<<24|d[p+1]<<16|d[p+2]<<8|d[p+3]))>>>0;
    const ifd=off=>{const n=u16(base+off),o={};for(let k=0;k<n;k++){const p=base+off+2+12*k;o[u16(p)]={typ:u16(p+2),cnt:u32(p+4),p:p+8}}return o};
    const val=e=>{const sz={1:1,2:1,3:2,4:4,5:8,10:8}[e.typ]||1,q=sz*e.cnt<=4?e.p:base+u32(e.p);
      if(e.typ===2){let s='';for(let i=0;i<e.cnt&&d[q+i];i++)s+=String.fromCharCode(d[q+i]);return s.trim()}
      if(e.typ===3)return u16(q);if(e.typ===4)return u32(q);
      if(e.typ===5||e.typ===10){let a=u32(q),b=u32(q+4);if(e.typ===10){a|=0;b|=0}return b?a/b:0}
      return null};
    const i0=ifd(u32(base+4));for(const t in i0)tags[t]=val(i0[t]);
    if(tags[0x8769]){const ex=ifd(tags[0x8769]);for(const t in ex)tags[t]=val(ex[t])}
  };
  const str=(i,s)=>[...s].every((c,k)=>d[i+k]===c.charCodeAt(0));
  try{
    if(str(4,'ftyp')){for(const box of ['CMT1','CMT2'])for(let i=8;i<d.length-8;i++)if(str(i,box)){if(d[i+4]===0x49||d[i+4]===0x4d)tiff(i+4);break}}
    else if(d[0]===d[1]&&(d[0]===0x49||d[0]===0x4d))tiff(0);
  }catch(e){}
  const rx=tags[0xA20E],unit=tags[0xA210]||2;
  /* Aufnahmezeit in s (DateTimeOriginal + SubSecTimeOriginal), nur für Abstände zwischen Bildern */
  const dt=/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(tags[0x9003]||'');
  const ts=dt?Date.UTC(+dt[1],dt[2]-1,+dt[3],+dt[4],+dt[5],+dt[6])/1000+(Number('0.'+String(tags[0x9291]||'0').replace(/\D/g,''))||0):0;
  return {t:tags[0x829A]||0,ts,lens:tags[0xA434]||'',focal:tags[0x920A]||0,N:tags[0x829D]||0,pix:rx>0?({2:25.4,3:10,4:1}[unit]||25.4)/rx:0};
}
/* Adobe-LCP lesen (Varianten mit Attributen oder Kindelementen, wie vollaufloesung/objektiv.py lade_lcp) */
function parseLCP(text){
  const CAM='http://ns.adobe.com/photoshop/1.0/camera-profile',RDF='http://www.w3.org/1999/02/22-rdf-syntax-ns#';
  const doc=new DOMParser().parseFromString(text,'application/xml');
  if(doc.getElementsByTagName('parsererror').length)throw new Error('LCP-Datei nicht lesbar (kein gültiges XML).');
  const kid=(el,ns,n)=>{for(const c of el.children)if(c.namespaceURI===ns&&c.localName===n)return c;return null};
  const desc=el=>el&&(kid(el,RDF,'Description')||el);
  const feld=(el,n,def)=>{if(!el)return def;let v=el.getAttributeNS(CAM,n);if(v==null){const c=kid(el,CAM,n);v=c?c.textContent:null}return v==null?def:v};
  const num=(el,n,def)=>{const v=feld(el,n,null);return v==null?def:parseFloat(v)};
  const persp=(m,b={})=>({x0n:num(m,'ImageXCenter',b.x0n??0.5),y0n:num(m,'ImageYCenter',b.y0n??0.5),fxn:num(m,'FocalLengthX',b.fxn??-1),fyn:num(m,'FocalLengthY',num(m,'FocalLengthX',b.fyn??-1))});
  const ents=[];let info=null;
  for(const li of doc.getElementsByTagNameNS(RDF,'li')){
    const e=desc(li);if(feld(e,'FocalLength',null)==null)continue;
    const pm=desc(kid(e,CAM,'PerspectiveModel'));if(!pm)continue;
    const P=persp(pm),ent={focal:num(e,'FocalLength',0),av:num(e,'ApertureValue',NaN),dist:num(e,'FocusDistance',NaN),vign:null,rg:null,bg:null};
    const vm=desc(kid(pm,CAM,'VignetteModel'));
    if(vm){ent.vign=[1,2,3].map(i=>num(vm,'VignetteModelParam'+i,0));ent.vp=persp(vm,P)}
    for(const [k,t] of [['rg','ChromaticRedGreenModel'],['bg','ChromaticBlueGreenModel']]){const cm=desc(kid(pm,CAM,t));
      if(cm)ent[k]={scale:num(cm,'ScaleFactor',1),k:[1,2,3].map(i=>num(cm,'RadialDistortParam'+i,0)),p:persp(cm,P)}}
    if(!info)info={lens:feld(e,'LensPrettyName',null)||feld(e,'Lens',''),crop:num(e,'SensorFormatFactor',NaN)};
    ents.push(ent);
  }
  if(!ents.length)throw new Error('LCP-Datei enthält keine Profileinträge.');
  return {info,ents};
}
/* lineare Interpolation zwischen Profileinträgen: erst in der Blende (Av), dann in der Brennweite; außerhalb Randwert */
function bracket(vals,v){vals=[...new Set(vals)].sort((a,b)=>a-b);if(v<=vals[0])return [vals[0],vals[0],0];const L=vals[vals.length-1];if(v>=L)return [L,L,0];
  for(let i=0;i<vals.length-1;i++){const a=vals[i],b=vals[i+1];if(a<=v&&v<=b)return [a,b,b>a?(v-a)/(b-a):0]}return [L,L,0]}
function interpProfile(items,focal,av){
  const lerp=(a,b,t)=>a.map((x,i)=>x+(b[i]-x)*t);
  const [f0,f1,tf]=bracket(items.map(i=>i[0]),focal);
  const at=f=>{const sel=items.filter(i=>i[0]===f);if(av==null||sel[0][1]==null)return sel[0][2];
    const [a0,a1,ta]=bracket(sel.map(i=>i[1]),av);return lerp(sel.find(i=>i[1]===a0)[2],sel.find(i=>i[1]===a1)[2],ta)};
  return lerp(at(f0),at(f1),tf);
}
/* Profil für ein Bild W×H (volle Sensorpixel, Ausgabeausrichtung), pix = Pixelabstand in mm.
   Rückgabe {quelle, vign{k,fx,fy,x0,y0}|null, tca{rot,blau,fx,fy,x0,y0}|null, hinweis[]} oder null. */
function lensProfile(ex,W,H,lcp,flip=0){
  const focal=ex.focal,N=ex.N,pix=ex.pix;if(!(focal>0&&N>0&&pix>0))return null;
  const av=2*Math.log2(N),cx=(W-1)/2,cy=(H-1)/2,out={quelle:null,objektiv:ex.lens,brennweite:focal,blende:N,vign:null,tca:null,hinweis:[]};
  if(lcp&&(!lcp.info.lens||!ex.lens||sameLens(lcp.info.lens,ex.lens))){
    const ck=lcp.info.crop,ourLong=Math.max(W,H)*pix,longK=ck>0?DIAG_KB/ck*3/Math.hypot(3,2):ourLong;
    if(ck>0&&Math.abs(longK/ourLong-1)>0.02)out.hinweis.push(`LCP für Cropfaktor ${ck}, auf diesen Sensor umgerechnet`);
    /* Adobe-Modell wie RawTherapee lcp.cc: Brennweite in Einheiten von max(B,H), optische Mitte auf Breite bzw. Höhe */
    /* Mitte und Brennweite gelten für den Sensor im Querformat: bei flip 3/5/6 mitdrehen (wie bayerOffsets) */
    const s=longK/pix,sens5=flip===5||flip===6,Ws=sens5?H:W,Hs=sens5?W:H,sw=s*Ws/Math.max(W,H),sh=s*Hs/Math.max(W,H);
    const geo=P=>{const fxn=P.fxn>0?P.fxn:focal/longK,fyn=P.fyn>0?P.fyn:fxn,ox=(P.x0n-0.5)*sw,oy=(P.y0n-0.5)*sh;
      const [ux,uy,fx,fy]=flip===3?[-ox,-oy,fxn*s,fyn*s]:flip===6?[-oy,ox,fyn*s,fxn*s]:flip===5?[oy,-ox,fyn*s,fxn*s]:[ox,oy,fxn*s,fyn*s];
      return [fx,fy,cx+ux,cy+uy]};
    const dist=e=>isNaN(e.dist)?1e9:e.dist;
    const vs=lcp.ents.filter(e=>e.vign&&!isNaN(e.av)),best=new Map();
    for(const e of vs){const k=e.focal+'|'+e.av;if(!best.has(k)||dist(e)>dist(best.get(k)))best.set(k,e)}
    if(best.size){const w=interpProfile([...best.values()].map(e=>[e.focal,e.av,[...e.vign,...geo(e.vp)]]),focal,av);
      out.vign={k:w.slice(0,3),fx:w[3],fy:w[4],x0:w[5],y0:w[6]}}
    const bc=new Map();
    for(const e of lcp.ents.filter(e=>e.rg&&e.bg)){const key=[dist(e),-Math.abs((isNaN(e.av)?6:e.av)-av)],o=bc.get(e.focal);
      if(!o||key[0]>o.key[0]||(key[0]===o.key[0]&&key[1]>o.key[1]))bc.set(e.focal,{key,e})}
    if(bc.size){const w=interpProfile([...bc.values()].map(({e})=>{const r=e.rg,b=e.bg;
        return [e.focal,null,[r.scale,0,r.scale*r.k[0],r.scale*r.k[1],r.scale*r.k[2],b.scale,0,b.scale*b.k[0],b.scale*b.k[1],b.scale*b.k[2],...geo(r.p)]]}),focal,null);
      out.tca={rot:w.slice(0,5),blau:w.slice(5,10),fx:w[10],fy:w[11],x0:w[12],y0:w[13]}}
    if(out.vign||out.tca){out.quelle='Adobe LCP: '+lcp.name;return out}
  }
  const cal=LENSFUN.filter(l=>l.m.some(m=>sameLens(m,ex.lens)));
  for(const l of cal){
    if(l.v.length&&!out.vign){const best=new Map();for(const e of l.v)best.set(e[0]+'|'+e[1],e);
      const w=interpProfile([...best.values()].map(e=>[e[0],2*Math.log2(e[1]),e.slice(2)]),focal,av),rn=DIAG_KB/l.c/2/pix;
      out.vign={k:w,fx:rn,fy:rn,x0:cx,y0:cy}}
    if(l.t.length&&!out.tca){const w=interpProfile(l.t.map(e=>[e[0],null,e.slice(1)]),focal,null),rn=DIAG_KB/l.c/Math.hypot(l.a,1)/2/pix;
      out.tca={rot:[w[0],w[1],w[2],0,0],blau:[w[3],w[4],w[5],0,0],fx:rn,fy:rn,x0:cx,y0:cy}}
  }
  if(out.vign||out.tca){out.quelle='Lensfun (Auszug im Tool)';return out}
  return null;
}
const tcaScale=(c,r)=>{const r2=r*r;return c[0]+c[1]*r+c[2]*r2+c[3]*r2*r2+c[4]*r2*r2*r2};
/* Bayer-Farbe der Photosite (Zeile, Spalte) aus LibRaw filters, Lage von Rot/Blau zur Blockmitte in Ausgabeausrichtung */
function bayerOffsets(filters,flip){
  if(!filters||filters===1||filters===9)return null;   /* 1: Leaf, 9: X-Trans → kein 2×2-Muster */
  const fc=(r,c)=>(filters>>>((((r<<1)&14)|(c&1))<<1))&3,pos={};
  for(let r=0;r<2;r++)for(let c=0;c<2;c++)pos[fc(r,c)]=[c-0.5,r-0.5];
  if(!pos[0]||!pos[2])return null;
  const rot=([x,y])=>flip===3?[-x,-y]:flip===6?[-y,x]:flip===5?[y,-x]:[x,y];
  return {R:rot(pos[0]),B:rot(pos[2])};
}
/* Einmal je geladener Serie: Profil und Photosite-Lage bestimmen (aus dem ersten RAW) */
async function lensSetup(src,file){
  const m=src.meta,ex=await readExif(file);
  if(!ex.lens)ex.lens=m.lens||'';if(!(ex.focal>0))ex.focal=m.focal||0;if(!(ex.N>0))ex.N=m.ap||0;
  const Wf=2*src.w,Hf=2*src.h;
  if(!(ex.pix>0)){const crop={'EOS 90D':1.613,'EOS 80D':1.613,'EOS 7D Mark II':1.613,'EOS R7':1.613}[m.model]||1.6;
    ex.pix=DIAG_KB/crop/Math.hypot(Wf,Hf);ex.pixGeschaetzt=true}
  const prof=lensProfile(ex,Wf,Hf,S.lcp,m.flip||0);
  return {ex,prof,Wf,Hf,srcW:src.w,srcH:src.h,ofs:bayerOffsets(m.filters,m.flip),flip:m.flip||0};
}
/* Vignettierung: Kamera-RGB jeder Arbeitspixel-Mitte durch V teilen (V ändert sich innerhalb eines Pixels nicht merklich) */
function lensVignette(cam,L){
  const v=L.prof&&L.prof.vign;if(!v)return;
  const W=S.W,H=S.H,Fx=2*L.srcW/W,Fy=2*L.srcH/H,[k1,k2,k3]=v.k;
  for(let y=0;y<H;y++){const yn=((y+0.5)*Fy-0.5-v.y0)/v.fy,yy=yn*yn;
    for(let x=0;x<W;x++){const xn=((x+0.5)*Fx-0.5-v.x0)/v.fx,r2=xn*xn+yy,iv=1/(1+r2*(k1+r2*(k2+r2*k3))),o=(y*W+x)*3;
      cam[o]*=iv;cam[o+1]*=iv;cam[o+2]*=iv}}
}
/* Wo der Kanal (0 Rot, 2 Blau) für die Zielpixel-Mitte T (volle Sensorpixel) gelesen wird, in Arbeitspixeln.
   Ein Arbeitspixel u enthält den Kanal an der Sensorstelle (u+0.5)·F − 0.5 + o (o = Photosite-Lage zur Blockmitte). */
function chromaSource(L,c,d,useTca,useOfs){
  const t=useTca&&L.prof&&L.prof.tca,cs=t?(c===0?t.rot:t.blau):null,o=useOfs&&L.ofs?(c===0?L.ofs.R:L.ofs.B):[0,0];
  const Fx=2*L.srcW/S.W,Fy=2*L.srcH/S.H,dx=d?d[0]:0,dy=d?d[1]:0;
  return (x,y)=>{
    const Tx=(x+0.5)*Fx-0.5,Ty=(y+0.5)*Fy-0.5;let Sx=Tx,Sy=Ty;
    if(cs){const xn=(Tx-t.x0)/t.fx,yn=(Ty-t.y0)/t.fy,s=tcaScale(cs,Math.hypot(xn,yn));Sx=t.x0+(Tx-t.x0)*s;Sy=t.y0+(Ty-t.y0)*s}
    return [(Sx+dx-o[0]+0.5)/Fx-0.5,(Sy+dy-o[1]+0.5)/Fy-0.5];
  };
}
/* Rot und Blau eines Bildes neu abtasten (Catmull-Rom, auf die 2×2-Nachbarn begrenzt wie warpFrame).
   Tempo (v2.34, bitgleich): die Quellstelle aus chromaSource wird hier ohne Closure und ohne Array je Pixel gerechnet,
   Ausdrücke in derselben Reihenfolge; die Catmull-Rom-Gewichte wie crw(). chromaSource bleibt für die Messung. */
function chromaWarp(cam,L,disp,useTca){
  const W=S.W,H=S.H,tmp=new Float32Array(W*H);
  const Fx=2*L.srcW/W,Fy=2*L.srcH/H,t=useTca&&L.prof&&L.prof.tca;
  for(const c of [0,2]){
    const d=disp&&disp.angewandt?(c===0?disp.Rv:disp.Bv):null,dx=d?d[0]:0,dy=d?d[1]:0;
    const cs=t?(c===0?t.rot:t.blau):null,o=L.ofs?(c===0?L.ofs.R:L.ofs.B):[0,0],o0=o[0],o1=o[1];
    for(let y=0;y<H;y++){
      const Ty=(y+0.5)*Fy-0.5;
      for(let x=0;x<W;x++){
        const Tx=(x+0.5)*Fx-0.5;let Sx=Tx,Sy=Ty;
        if(cs){const xn=(Tx-t.x0)/t.fx,yn=(Ty-t.y0)/t.fy,sk=tcaScale(cs,Math.hypot(xn,yn));Sx=t.x0+(Tx-t.x0)*sk;Sy=t.y0+(Ty-t.y0)*sk}
        const u=(Sx+dx-o0+0.5)/Fx-0.5,v=(Sy+dy-o1+0.5)/Fy-0.5,ix=Math.floor(u),iy=Math.floor(v);
        const cx=clamp(ix,0,W-2),cy=clamp(iy,0,H-2),fx=clamp(u-cx,0,1),fy=clamp(v-cy,0,1),i00=cy*W+cx;
        const a=cam[i00*3+c],b=cam[(i00+1)*3+c],e=cam[(i00+W)*3+c],g=cam[(i00+W+1)*3+c];
        let val;
        if(cx>=1&&cy>=1&&cx<W-2&&cy<H-2){
          const x2=fx*fx,x3=x2*fx,y2=fy*fy,y3=y2*fy;
          const wx0=(-x3+2*x2-fx)/2,wx1=(3*x3-5*x2+2)/2,wx2=(-3*x3+4*x2+fx)/2,wx3=(x3-x2)/2;
          const wy0=(-y3+2*y2-fy)/2,wy1=(3*y3-5*y2+2)/2,wy2=(-3*y3+4*y2+fy)/2,wy3=(y3-y2)/2;
          let rb=(i00-W-1)*3+c;val=0;
          val+=wy0*(wx0*cam[rb]+wx1*cam[rb+3]+wx2*cam[rb+6]+wx3*cam[rb+9]);rb+=W*3;
          val+=wy1*(wx0*cam[rb]+wx1*cam[rb+3]+wx2*cam[rb+6]+wx3*cam[rb+9]);rb+=W*3;
          val+=wy2*(wx0*cam[rb]+wx1*cam[rb+3]+wx2*cam[rb+6]+wx3*cam[rb+9]);rb+=W*3;
          val+=wy3*(wx0*cam[rb]+wx1*cam[rb+3]+wx2*cam[rb+6]+wx3*cam[rb+9]);
          const lo=Math.min(a,b,e,g),hi=Math.max(a,b,e,g);val=val<lo?lo:val>hi?hi:val}
        else val=(a*(1-fx)+b*fx)*(1-fy)+(e*(1-fx)+g*fx)*fy;
        tmp[y*W+x]=val;
      }
    }
    for(let p=0;p<W*H;p++)cam[p*3+c]=tmp[p];
  }
}
/* Farbversatz am Mondrand, Port von vollaufloesung/finsternis_voll.py messe_dispersion: Rand je Rohkanal auf radialen
   Strahlen (steilster Anstieg, 0,25-px-Schritte, Parabel-Feinlage), je Kanal robuster Kreisfit. Gemessen auf f.cam
   (Bildkoordinaten = ausgerichtete Koordinaten + Versatz des Bildes), Ergebnis in Arbeitspixeln: Mitte Rot/Blau − Mitte Grün. */
function measureChannelLimbs(f,moon){
  const W=S.W,H=S.H,cam=f.cam,hi=S.p.hi,cx=moon.cx+f.dx,cy=moon.cy+f.dy,R=moon.r,q=moon.q||1,ph=(moon.phi||0)*Math.PI/180;
  const smp=(x,y,c)=>{const x0=Math.floor(x),y0=Math.floor(y);if(x0<0||y0<0||x0>=W-1||y0>=H-1)return NaN;const fx=x-x0,fy=y-y0,o=y0*W+x0;
    if(c===3)return Math.max(f.clip[o],f.clip[o+1],f.clip[o+W],f.clip[o+W+1]);
    if(c===4)return Math.max(f.mx[o],f.mx[o+1],f.mx[o+W],f.mx[o+W+1])/65535;
    return (cam[o*3+c]*(1-fx)+cam[o*3+3+c]*fx)*(1-fy)+(cam[(o+W)*3+c]*(1-fx)+cam[(o+W)*3+3+c]*fx)*fy};
  const span=Math.max(6,0.04*R),st=0.25,K=Math.round(2*span/st),N=Math.round(clamp(2*Math.PI*R/1.2,90,3600));
  const prof=[new Float64Array(K+1),new Float64Array(K+1),new Float64Array(K+1)],sm=new Float64Array(K+1),pts=[[],[],[]];
  for(let a=0;a<N;a++){
    const t=a/N*2*Math.PI,ct=Math.cos(t),s=Math.sin(t),ca=Math.cos(t-ph),sa=Math.sin(t-ph),rth=R*q/Math.sqrt((q*ca)**2+sa*sa);
    let ok=true;
    for(let j=0;j<=K&&ok;j++){const r=rth-span+j*st,x=cx+r*ct,y=cy+r*s;
      if(!(smp(x,y,3)===0)||!(smp(x,y,4)<hi*0.98)){ok=false;break}
      for(let c=0;c<3;c++){const v=smp(x,y,c);if(!isFinite(v)){ok=false;break}prof[c][j]=v}}
    if(!ok)continue;
    const rad=[];
    for(let c=0;c<3;c++){
      const p=prof[c];
      for(let j=0;j<=K;j++){let u=0,n=0;for(let k=-2;k<=2;k++){const jj=j+k;if(jj>=0&&jj<=K){u+=p[jj]*(3-Math.abs(k));n+=3-Math.abs(k)}}sm[j]=u/n}
      let bj=-1,bd=0;for(let j=2;j<K-1;j++){const dd=sm[j+1]-sm[j-1];if(dd>bd){bd=dd;bj=j}}
      if(bj<3||bj>K-3||!(sm[K-1]>3*Math.max(sm[1],1e-6)))break;
      const dm=sm[bj]-sm[bj-2],dp=sm[bj+2]-sm[bj],den=dm-2*bd+dp,off=Math.abs(den)>1e-12?clamp(0.5*(dm-dp)/den,-0.5,0.5):0;
      rad.push(rth-span+(bj+off)*st);
    }
    if(rad.length===3&&Math.abs(rad[0]-rad[1])<5&&Math.abs(rad[2]-rad[1])<5)for(let c=0;c<3;c++)pts[c].push(cx+rad[c]*ct,cy+rad[c]*s);
  }
  const n=pts[1].length/2;if(n<Math.max(24,0.25*N))return null;
  const fits=pts.map(p=>fitCircleRobust(Float64Array.from(p)));if(!fits.every(Boolean))return null;
  const g=fits[1],se=fi=>fi.rms*Math.sqrt(2/Math.max(fi.n||n,1));
  return {dR:[fits[0].cx-g.cx,fits[0].cy-g.cy],dB:[fits[2].cx-g.cx,fits[2].cy-g.cy],sR:Math.hypot(se(fits[0]),se(g)),sB:Math.hypot(se(fits[2]),se(g)),n,N,gx:g.cx,gy:g.cy};
}
/* Farbversatz messen (kürzestes Bild mit sauberem Rand zuerst). Gemessen wird auf einer Kopie, in der Querfarbfehler und
   Photosite-Lage schon korrigiert sind: Dann haben alle drei Kanäle dieselbe Lage zum Pixelraster, und der kleine
   Raster-Fehler der Randsuche (Subpixel-Lage, „pixel locking“) hebt sich zwischen den Kanälen auf. Den Modell-Versatz
   stattdessen rechnerisch abzuziehen ergab an den Testserien bis 0,3 px Fehler in Blau. Rest = Dispersion d, in vollen Sensorpixeln. */
function measureDispersion(L){
  const ex=exps(),order=S.frames.map((_,i)=>i).sort((a,b)=>ex[a]-ex[b]);
  for(const i of order){
    const f=S.frames[i],cam=new Float32Array(f.cam);chromaWarp(cam,L,null,S.p.objKorr);
    const m=measureChannelLimbs({cam,clip:f.clip,mx:f.mx,dx:f.dx,dy:f.dy},S.moon);if(!m)continue;
    const Fx=2*L.srcW/S.W,Fy=2*L.srcH/S.H,res={bild:f.name,n:m.n,N:m.N};
    for(const [k,dk,sk] of [['R','dR','sR'],['B','dB','sB']]){res[k]=[Fx*m[dk][0],Fy*m[dk][1]];res[sk]=m[sk]*Math.max(Fx,Fy)}
    const big=Math.max(Math.hypot(...res.R),Math.hypot(...res.B));
    res.angewandt=big>Math.max(0.1,3*Math.max(res.sR,res.sB));
    res.Rv=res.R;res.Bv=res.B;
    const vx=res.R[0]-res.B[0],vy=res.R[1]-res.B[1];res.richtungGrad=((Math.atan2(vy,vx)*180/Math.PI)%180+180)%180;
    if((S.moon.q||1)<0.998){const ka=(((S.moon.phi||0)+90)%180+180)%180,dw=Math.abs(res.richtungGrad-ka)%180;res.kleineAchseGrad=ka;res.abweichungGrad=Math.min(dw,180-dw)}
    return res;
  }
  return null;
}
/* Schalter: „Objektivprofil“ = Vignettierung + Farbquerfehler, „Farbversatz“ = Dispersion messen und korrigieren.
   Die Photosite-Lage (Blockmitte) wird korrigiert, sobald einer der beiden an ist.
   Nach der ersten Mondsuche einer Serie: Farbversatz messen, Rot/Blau aller Bilder einmal neu abtasten, Farbe neu anwenden.
   true, wenn sich die Bilder geändert haben (dann neu ausrichten und den Mond neu suchen). */
async function lensChroma(fest){
  const L=S.lens,fr=S.frames.filter(f=>f.raw&&!f.chromaDone);
  if(!L||!fr.length||!(S.p.objKorr||S.p.dispMessen))return false;   /* beide aus: Rot/Blau bleiben wie von LibRaw (bis v2.9) */
  let disp=null;
  /* fest (Schalter farbvEinheitlich, weitere Serien): Wert der bearbeiteten Serie übernehmen statt messen */
  if(fest!==undefined)disp=S.p.dispMessen?fest:null;
  else if(S.p.dispMessen&&S.moon.ok&&S.moon.src==='Randkante')disp=measureDispersion(L);
  /* Rot/Blau aller Bilder im Worker-Pool parallel neu abtasten (v2.34), ohne Pool wie bisher hier */
  if(poolInit()){const W=S.W,H=S.H,tca=S.p.objKorr;
    const rs=await Promise.all(fr.map((f,i)=>poolRun({op:'chroma',id:i,W,H,L,disp,tca,cam:f.cam},[f.cam.buffer])));
    fr.forEach((f,i)=>{f.cam=rs[i].cam;f.chromaDone=true})}
  else for(const f of fr){chromaWarp(f.cam,L,disp,S.p.objKorr);f.chromaDone=true}
  S.farbv=disp;
  applyColor(S.frames,S.color);
  return true;
}
function lensInfoText(){
  const L=S.lens;if(!L)return '';
  if(!S.p.objKorr&&!S.p.dispMessen)return 'Objektivkorrektur und Farbversatz aus.';
  const p=L.prof,parts=[];
  if(!S.p.objKorr)parts.push('Objektivprofil aus.');
  else if(!p)parts.push(`Kein Objektivprofil für „${L.ex.lens||'unbekannt'}“${S.lcp?' (LCP passt nicht)':''}: nur Blockmitte.`);
  else{
    if(p.vign){const v=p.vign,r2=((L.Wf-1-v.x0)/v.fx)**2+((L.Hf-1-v.y0)/v.fy)**2;parts.push(`Vignettierung (Ecke ×${(1/(1+r2*(v.k[0]+r2*(v.k[1]+r2*v.k[2])))).toFixed(3)})`)}
    if(p.tca&&S.p.objKorr){const t=p.tca,rr=Math.hypot(L.Wf-1-t.x0,L.Hf-1-t.y0),u=rr/t.fx;parts.push(`Farbquerfehler (Ecke R ${(rr*(tcaScale(t.rot,u)-1)).toFixed(2)} px, B ${(rr*(tcaScale(t.blau,u)-1)).toFixed(2)} px)`)}
    parts.unshift(`${p.quelle}, ${p.brennweite} mm, f/${p.blende}:`);
  }
  const d=S.farbv;
  if(S.p.dispMessen)parts.push(d?`Farbversatz am Mondrand R (${d.R.map(v=>v.toFixed(2)).join(', ')}) B (${d.B.map(v=>v.toFixed(2)).join(', ')}) ±${Math.max(d.sR,d.sB).toFixed(2)} px (volle Aufl.)${d.angewandt?'':' – zu klein, nicht korrigiert'}`:'Farbversatz nicht messbar');
  return parts.join(' ');
}
/* ================= Korona-Filter (ab v2.11) =================
   Gleiche Mathematik wie vollaufloesung/korona_filter.py (dort mit Quellen beschrieben). Kurz: auf L = ln(Y) der linearen
   HDR-Fusion, Längen in Einheiten des Mondradius R, Ringe um die Sonnenmitte, Mondscheibe unverändert (Einblendung R…1,01 R).
   NRGF: L_f = m̄ + s̄·(L − m(r))/s(r). FNRGF: m, s zusätzlich als Fourier-Reihe im Positionswinkel (64 Sektoren, Ordnung K).
   Hochpass (Druckmüller, vereinfacht): Bänder D_k = B_(k−1) − B_k, B_k = Gauß(σ_k), jedes Band auf seinen lokalen Effektivwert
   normiert. RGB' = RGB·exp(L' − L). Gauß = drei Boxfilter (Kovesi), Null-Rand, normierte Faltung.
   Wirkt auf eine Kopie: S.hdrLin bleibt die ungefilterte Fusion (Export „TIFF 32 lin.“), S.hdr ist das gefilterte Bild. */
const KF={SEK:64,ABD:[0.6,0.9],RIDGE:1e-3,BANDS:[0.015,0.04,0.1,0.25],LMAX:Math.log(1e4)};
function kfBoxes(sigma){
  if(sigma<0.5)return [];
  const n=3,wI=Math.sqrt(12*sigma*sigma/n+1);let wl=Math.floor(wI);if(wl%2===0)wl--;const wu=wl+2;
  const m=Math.round((12*sigma*sigma-n*wl*wl-4*n*wl-3*n)/(-4*wl-4));
  return [0,1,2].map(i=>i<m?wl:wu);
}
/* Box-Mittel über 2r+1 Werte in x und y, außerhalb 0 (Präfixsummen in Float64) */
function kfBox(a,w,h,r){
  if(r<=0)return a;
  const t=new Float32Array(w*h),o=new Float32Array(w*h),k=1/(2*r+1),buf=new Float64Array(Math.max(w,h)+1);
  for(let y=0;y<h;y++){const row=y*w;buf[0]=0;for(let x=0;x<w;x++)buf[x+1]=buf[x]+a[row+x];
    for(let x=0;x<w;x++)t[row+x]=(buf[Math.min(x+r+1,w)]-buf[Math.max(x-r,0)])*k}
  for(let x=0;x<w;x++){buf[0]=0;for(let y=0;y<h;y++)buf[y+1]=buf[y]+t[y*w+x];
    for(let y=0;y<h;y++)o[y*w+x]=(buf[Math.min(y+r+1,h)]-buf[Math.max(y-r,0)])*k}
  return o;
}
function kfGauss(a,w,h,sigma){for(const b of kfBoxes(sigma))a=kfBox(a,w,h,(b-1)>>1);return a}
function kfMedian(a,sel){const v=[];for(let i=0;i<a.length;i++)if(sel[i])v.push(a[i]);if(!v.length)return NaN;v.sort((p,q)=>p-q);return v[v.length>>1]}
/* NaN linear füllen, Rand konstant, über 5 Ringe mitteln (wie computeProfile / _glaetten) */
function kfSmooth(v){
  const n=v.length;let first=-1,last=-1;for(let i=0;i<n;i++)if(isFinite(v[i])){if(first<0)first=i;last=i}
  if(first<0)return null;const u=Float64Array.from(v);
  for(let i=0;i<first;i++)u[i]=u[first];for(let i=last+1;i<n;i++)u[i]=u[last];
  for(let i=first;i<=last;i++)if(!isFinite(u[i])){let a=i-1;while(!isFinite(u[a]))a--;let c=i+1;while(!isFinite(u[c]))c++;u[i]=u[a]+(u[c]-u[a])*(i-a)/(c-a)}
  const o=new Float64Array(n);for(let i=0;i<n;i++){let s=0,c=0;for(let k=-2;k<=2;k++){const q=i+k;if(q>=0&&q<n){s+=u[q];c++}}o[i]=s/c}
  return o;
}
function kfSolve(A,b){/* Gauß-Elimination mit Pivotsuche, A n×n (Array von Arrays), überschreibt A und b */
  const n=b.length;
  for(let c=0;c<n;c++){let p=c;for(let r=c+1;r<n;r++)if(Math.abs(A[r][c])>Math.abs(A[p][c]))p=r;
    [A[c],A[p]]=[A[p],A[c]];[b[c],b[p]]=[b[p],b[c]];const d=A[c][c];if(Math.abs(d)<1e-300)return null;
    for(let r=c+1;r<n;r++){const f=A[r][c]/d;if(!f)continue;for(let k=c;k<n;k++)A[r][k]-=f*A[c][k];b[r]-=f*b[c]}}
  const x=new Array(n).fill(0);for(let r=n-1;r>=0;r--){let s=b[r];for(let k=r+1;k<n;k++)s-=A[r][k]*x[k];x[r]=s/A[r][r]}
  return x;
}
/* NRGF/FNRGF-Statistik je Ring (Summen über alle Pixel in fester Reihenfolge, daher im Hauptthread) und geglättete
   Koeffizienten; null, wenn die Glättung scheitert */
function kfNRGFKoeff(L,V,rr,th,w,h,R,K){
  const P=w*h,dr=R/100;let rmax=0;for(let i=0;i<P;i++)if(rr[i]>rmax)rmax=rr[i];
  const nb=Math.floor(rmax/dr)+2,bin=i=>Math.min(Math.floor(rr[i]/dr),nb-1);
  const n=new Float64Array(nb),s1=new Float64Array(nb),s2=new Float64Array(nb);
  for(let i=0;i<P;i++)if(V[i]){const b=bin(i),l=L[i];n[b]++;s1[b]+=l;s2[b]+=l*l}
  const m0=new Float64Array(nb).fill(NaN),sd0=new Float64Array(nb).fill(NaN);
  /* Sektor-Statistik je Ring (auch für NRGF, dort nur für die Abdeckung gebraucht) */
  const A=KF.SEK,sn=new Float64Array(nb*A),q1=new Float64Array(nb*A),q2=new Float64Array(nb*A);
  for(let i=0;i<P;i++)if(V[i]){const j=Math.min(Math.floor((th[i]+Math.PI)/(2*Math.PI)*A),A-1),k=bin(i)*A+j,l=L[i];sn[k]++;q1[k]+=l;q2[k]+=l*l}
  /* Erster Ring mit voller Sektor-Abdeckung (≥ KF.ABD[1]). Ringe innerhalb davon schneidet der Mond nur teilweise an
     (Abplattung bzw. Versatz Mond/Sonne: Ringe sind Kreise um die Sonnenmitte, die Statistik beginnt bei 1,01 R in der
     Ellipsen-Metrik). Sie bleiben NaN, kfSmooth setzt m und s vom ersten vollen Ring konstant nach innen fort. Bis v2.19
     fiel ein solcher Ring unter 60 % Abdeckung auf Ordnung 0 zurück: seine Streuung enthielt die ganze
     Winkelabhängigkeit (9380–9386: 0,60 statt 0,07 je Sektor), die Glättung über 5 Ringe trug sie bis ≈ 1,03 R hinaus,
     und der Filter halbierte dort die Feinstruktur: strukturloses Band am Mondrand mit Kante bei ≈ 1,03–1,04 R. */
  let innen=0;for(let b=0;b<nb;b++){let c=0;for(let j=0;j<A;j++)if(sn[b*A+j]>=3)c++;if(c/A>=KF.ABD[1]){innen=b;break}}
  for(let b=innen;b<nb;b++)if(n[b]>=12){m0[b]=s1[b]/n[b];sd0[b]=Math.sqrt(Math.max(s2[b]/n[b]-m0[b]*m0[b],0))}
  const nc=2*K+1,CM=Array.from({length:nc},()=>new Float64Array(nb).fill(NaN)),CS=Array.from({length:nc},()=>new Float64Array(nb).fill(NaN));
  CM[0].set(m0);CS[0].set(sd0);
  const fort=new Uint8Array(nb);/* Ringe, deren Koeffizienten außen fortgesetzt werden (s. u.) */
  if(K>0){
    const X=[];for(let j=0;j<A;j++){const t=-Math.PI+(j+0.5)*2*Math.PI/A,row=[1];for(let k=1;k<=K;k++)row.push(Math.cos(k*t),Math.sin(k*t));X.push(row)}
    const dk=k=>k<=K/2?1:0.5*(1+Math.cos(Math.PI*(k-K/2)/(K/2+1)));/* untere Hälfte voll, obere Kosinus-Abfall */
    const damp=[1],ridge=[0];for(let k=1;k<=K;k++){damp.push(dk(k),dk(k));ridge.push(KF.RIDGE*k*k,KF.RIDGE*k*k)}
    /* Ringe unter KF.ABD[0] außerhalb des letzten Rings mit Fit (Bildrand schneidet ab): Ordnungen ≥ 1 von dort unverändert
       fortsetzen (gedämpft wie dort), Ordnung 0 bei fester Form an die vorhandenen Sektoren anpassen:
       c0 = Σ w (y − Σ_k≥1 c_k X_k) / Σ w mit den ungedämpften c_k. Am letzten Ring mit Fit ist das genau dessen c0
       (Normalgleichung der Ordnung 0 ohne Strafterm), der Übergang also stetig. Bis v2.38 galt hier nur der Mittelwert
       der vorhandenen Sektoren; ihm fehlte die abgeschnittene (an 20261213-120832 hellere) Seite, m sprang, und mit
       Tiefenkurve war ein Kreisbogen bei ≈ 6,75 R zu sehen. Gleich wie _aussen in korona_filter.py. */
    let letzt=null;
    const aussen=(c,d,js,b,ys)=>{let sw=0,sy=0;for(let t=0;t<js.length;t++){const j=js[t],wj=sn[b*A+j],x=X[j];let f=ys[t];for(let a=1;a<nc;a++)f-=c[a]*x[a];sw+=wj;sy+=wj*f}
      const o=c.map((v,a)=>v*d[a]);o[0]=sy/sw;return o};
    for(let b=innen;b<nb;b++){
      const js=[];for(let j=0;j<A;j++)if(sn[b*A+j]>=3)js.push(j);
      const cov=js.length/A;
      if(cov<KF.ABD[0]){
        if(letzt&&js.length){const ym=[],ys=[];for(const j of js){const k=b*A+j,wj=sn[k],mu=q1[k]/wj;ym.push(mu);ys.push(Math.sqrt(Math.max(q2[k]/wj-mu*mu,0)))}
          const om=aussen(letzt.cm,letzt.d,js,b,ym),os=aussen(letzt.cs,letzt.d,js,b,ys);for(let c=0;c<nc;c++){CM[c][b]=om[c];CS[c][b]=os[c]}fort[b]=1}
        else if(isFinite(m0[b]))for(let c=1;c<nc;c++){CM[c][b]=0;CS[c][b]=0}
        continue}
      const fac=Math.min(1,(cov-KF.ABD[0])/(KF.ABD[1]-KF.ABD[0]));/* Ordnungen ≥ 1 bei Teilabdeckung einblenden */
      let W=0;const N=Array.from({length:nc},()=>new Float64Array(nc)),bm=new Float64Array(nc),bs=new Float64Array(nc);
      for(const j of js){const k=b*A+j,wj=sn[k],mu=q1[k]/wj,sg=Math.sqrt(Math.max(q2[k]/wj-mu*mu,0)),x=X[j];W+=wj;
        for(let a=0;a<nc;a++){const wa=wj*x[a];bm[a]+=wa*mu;bs[a]+=wa*sg;for(let c=0;c<nc;c++)N[a][c]+=wa*x[c]}}
      for(let a=0;a<nc;a++)N[a][a]+=ridge[a]*W;
      const cm=kfSolve(N.map(r=>Array.from(r)),Array.from(bm)),cs=kfSolve(N.map(r=>Array.from(r)),Array.from(bs));
      if(!cm||!cs)continue;const d=damp.map((v,c)=>v*(c>0?fac:1));for(let c=0;c<nc;c++){CM[c][b]=cm[c]*d[c];CS[c][b]=cs[c]*d[c]}
      letzt={cm,cs,d};
    }
  }
  /* s̄ wie bis v2.38 aus der Ganz-Ring-Streuung der fortgesetzten Ringe, damit das Bild innerhalb des Bildrands bitgleich
     bleibt (s̄ ist ein Median über alle Ringe ab 1,1 R und wirkt auf jedes Pixel) */
  const cs0=kfSmooth(CS[0].map((v,b)=>fort[b]?sd0[b]:v));if(!cs0)return null;
  for(let c=0;c<nc;c++){const a=kfSmooth(CM[c]),s=kfSmooth(CS[c]);if(!a||!s)return null;CM[c]=a;CS[c]=s}
  const qa=Math.min(nb-1,Math.max(0,1.25*R/dr-0.5)),a0=qa|0,mbar=CM[0][a0]*(1-(qa-a0))+CM[0][Math.min(a0+1,nb-1)]*(qa-a0);
  const sv=[];for(let b=0;b<nb;b++)if(isFinite(sd0[b])&&b*dr>=1.1*R)sv.push(cs0[b]);
  if(!sv.length)for(let b=0;b<nb;b++)sv.push(cs0[b]);sv.sort((p,q)=>p-q);
  return {CM,CS,nb,dr,K,mbar,sbar:sv[sv.length>>1]};
}
/* m und s je Pixel aus den geglätteten Ring-Koeffizienten (Pixel i0…i1); reine Funktion, läuft auch bandweise im Pool (v2.38).
   Bei hoher Ordnung der teuerste Teil des Filters (2K Winkelfunktionen je Pixel). */
function kfNRGFEval(kf,rr,th,m,s,i0,i1){
  const {CM,CS,nb,dr,K}=kf;
  for(let i=i0;i<i1;i++){
    const q=clamp(rr[i]/dr-0.5,0,nb-1),i0=q|0,i1=Math.min(i0+1,nb-1),u=q-i0,ip=C=>C[i0]*(1-u)+C[i1]*u;
    let mv=ip(CM[0]),s0=ip(CS[0]),sv=s0;
    if(K>0){const t=th[i];for(let k=1;k<=K;k++){const ck=Math.cos(k*t),sk=Math.sin(k*t);mv+=ip(CM[2*k-1])*ck+ip(CM[2*k])*sk;sv+=ip(CS[2*k-1])*ck+ip(CS[2*k])*sk}}
    m[i]=mv;s[i]=Math.max(sv,Math.max(0.25*s0,1e-3));
  }
}
function kfNRGF(L,V,rr,th,w,h,R,K){
  const kf=kfNRGFKoeff(L,V,rr,th,w,h,R,K);if(!kf)return null;
  const P=w*h,m=new Float32Array(P),s=new Float32Array(P);kfNRGFEval(kf,rr,th,m,s,0,P);
  return {m,s,mbar:kf.mbar,sbar:kf.sbar};
}
function kfHochpass(L,V,rr,w,h,R,detail){
  const P=w*h,Vf=new Float32Array(P),Lv=new Float32Array(P),ring=new Uint8Array(P),acc=new Float32Array(P);
  let anyRing=false;
  for(let i=0;i<P;i++){if(V[i]){Vf[i]=1;Lv[i]=L[i];if(rr[i]>=1.1*R&&rr[i]<=3*R){ring[i]=1;anyRing=true}}}
  let prev=L;
  for(const sk of KF.BANDS){
    const sg=sk*R,den=kfGauss(Vf,w,h,sg),num=kfGauss(Lv,w,h,sg),B=new Float32Array(P),D=new Float32Array(P),D2=new Float32Array(P);
    for(let i=0;i<P;i++){B[i]=den[i]>1e-3?num[i]/den[i]:L[i];D[i]=prev[i]-B[i];D2[i]=V[i]?D[i]*D[i]:0}
    const den2=kfGauss(Vf,w,h,2*sg),n2=kfGauss(D2,w,h,2*sg),N=new Float32Array(P);
    for(let i=0;i<P;i++)N[i]=den2[i]>1e-3?Math.sqrt(Math.max(n2[i]/den2[i],0)):0;
    const Nbar=kfMedian(N,anyRing?ring:V),fl=0.5*Nbar+1e-12;
    for(let i=0;i<P;i++)acc[i]+=detail*D[i]*(Nbar/Math.max(N[i],fl))-D[i];
    prev=B;
  }
  return acc;
}
/* Filter-Einstellungen aus den flachen Reglerwerten S.p.filterArt … (so stehen sie auch im JSON unter parameter) */
const filterParams=()=>({art:S.p.filterArt,staerke:S.p.filterStaerke,ordnung:S.p.filterOrdnung,detail:S.p.filterDetail,protSchutz:S.p.protSchutz!==false,mondSchwarz:$('#black').checked,himmelVorFilter:!!S.p.himmelVorFilter});
/* Protuberanzen-Schutz wie prot_maske in korona_filter.py: R/G zwischen 3 und 6 weich 0→1 (Korona ≈ 1,6, Protuberanzen
   13–27, gemessen an 9380–9386 in der linearen Fusion nach Tageslicht-Weißabgleich und Kameramatrix; mit „pro Bild“ oder
   „wie Referenzbild“ verschieben sich die Verhältnisse um wenige Prozent, bei diesem Abstand unkritisch), nur bis 1,3 R (weich ab 1,25 R). Keine Aufweitung (dil 0): aufgeweitet blieb
   ungefilterte Korona als heller Rand um die Protuberanz stehen. maxSep bleibt für eine Aufweitung > 0 erhalten. */
const PROT={rg:[3,6],dil:0,rmax:[1.25,1.3]};
const smooth01=t=>{t=clamp(t,0,1);return t*t*(3-2*t)};
function maxSep(a,w,h,rad){/* Maximum über (2 rad + 1)², getrennt in x und y, außerhalb 0 */
  if(rad<1)return a;const t=new Float32Array(w*h),o=new Float32Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){let m=0;for(let k=Math.max(0,x-rad);k<=Math.min(w-1,x+rad);k++)m=Math.max(m,a[y*w+k]);t[y*w+x]=m}
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){let m=0;for(let k=Math.max(0,y-rad);k<=Math.min(h-1,y+rad);k++)m=Math.max(m,t[k*w+x]);o[y*w+x]=m}
  return o;
}
function protMaske(rgb,w,h,R,md){
  const p=new Float32Array(w*h);
  for(let i=0;i<w*h;i++){const G=rgb[i*3+1];p[i]=G>0?smooth01((rgb[i*3]/G-PROT.rg[0])/(PROT.rg[1]-PROT.rg[0])):0}
  const q=maxSep(p,w,h,Math.round(PROT.dil*R));
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;q[i]*=1-smooth01((md(x,y)/R-PROT.rmax[0])/(PROT.rmax[1]-PROT.rmax[0]))}
  return q;
}
/* Filter auf ein HDR-Bild hd ({w,h,s,rgb}) anwenden. Gibt ein neues hd zurück (oder hd selbst, wenn aus). */
/* Korona-Filter in drei Teilen (v2.38): koronaVor (Vorbereitung je Pixel, Himmel, Schutzmaske), Filterkern, koronaNach
   (anwenden). koronaFilter rechnet alles im Hauptthread; koronaFilterAsync rechnet den teuersten Teil (m, s je Pixel beim
   (F)NRGF) bandweise im Worker-Pool, gleicher Code je Pixel, bitgleich. null von koronaVor: Filter aus, hd unverändert. */
function koronaVor(hd,shared){
  const f=filterParams();S.himmelVor=null;if(!hd||!['nrgf','fnrgf','hochpass'].includes(f.art)||!(f.staerke>0)||!S.moon.ok){S.protMask=null;return null}
  const t0=performance.now(),w=hd.w,h=hd.h,P=w*h,sc=hd.s,R=S.moon.r/sc,sn=sunC(),sx=sn.x/sc,sy=sn.y/sc,md=moonMetric(sc);
  /* Himmel vor dem Filter (v2.22, Standard aus): Himmel am UNGEFILTERTEN Bild messen und je Kanal abziehen, nach unten
     auf den Rauschboden ε begrenzen; der Filter sieht dann die Korona statt Korona + Himmel (bei 3 R sind sonst ≈ 80 %
     des Signals Himmel und der Filter verstärkt Himmelsrauschen). Aus: Code wie bis v2.21, pixelgleich. */
  let rgb=hd.rgb;
  if(f.himmelVorFilter&&S.p.himmel>0){
    /* Weicher Boden je Kanal (QA): hs = ½·(x + √(x² + ε²)), ε = 2σ. Glatt und monoton, ≈ x für x ≫ ε, ε/2 bei x = 0,
       → ε²/(4|x|) für x ≪ 0. Ein harter Boden max(x, ε) setzte ≈ 98 % der Himmelspixel auf genau ε: Ringstreuung s ≈ 0
       außen und eine Kante, wo die Korona im Rauschen verschwindet. Gleicher Boden in allen Kanälen → neutral (R/G = 1,
       Protuberanzen-Schutz unberührt). */
    const hm=profilUndHimmel(hd,true),k=S.p.himmel,sk=hm.sky.map(v=>v*k),eps=2*hm.sig,e2=eps*eps;
    if(hm.sig>0){rgb=new Float32Array(P*3);const src=hd.rgb;
      for(let i=0;i<P*3;i++){const x=src[i]-sk[i%3];rgb[i]=0.5*(x+Math.sqrt(x*x+e2))}
      S.himmelVor={sky:sk,eps,sig:hm.sig,sigR100:hm.sig*R/100}}
  }
  const L=new Float32Array(P),V0=new Uint8Array(P),V=new Uint8Array(P),rr=shared?shF32(P):new Float32Array(P),th=shared?shF32(P):new Float32Array(P),wm=new Float32Array(P);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x,o=i*3,Y=0.2126*rgb[o]+0.7152*rgb[o+1]+0.0722*rgb[o+2],d=md(x,y);
    if(Y>0&&isFinite(Y)){V0[i]=1;L[i]=Math.log(Y);if(d>=1.01*R)V[i]=1}
    rr[i]=Math.hypot(x-sx,y-sy);th[i]=Math.atan2(y-sy,x-sx);wm[i]=f.mondSchwarz?smooth01((d-0.98*R)/(0.02*R)):smooth01((d-R)/(0.01*R))}
  /* Mit „Mond schwarz“ schon ab 0,98 R einblenden (unter der schwarzen Scheibe): bis v2.15 ab R, der hellste Ring am Rand
     blieb dann ungefiltert und stand als gelber Saum vor der abgedunkelten Korona. Ohne „Mond schwarz“ ist die Scheibe
     sichtbar; dort ist L ≪ m und der Filter höbe 0,98–1 R als hellen Ring an, also wie bis v2.15 erst ab R (QA PR 12). */
  S.protMask=null;
  if(f.protSchutz){const pm=protMaske(rgb,w,h,R,md);for(let i=0;i<P;i++)wm[i]*=1-pm[i];S.protMask={w,h,m:pm}}
  return {f,t0,w,h,P,R,rgb,L,V0,V,rr,th,wm};
}
function kfDL(st,r){const {P,L}=st,dL=new Float32Array(P);for(let i=0;i<P;i++)dL[i]=r.mbar+r.sbar*(L[i]-r.m[i])/r.s[i]-L[i];return dL}
function koronaFilter(hd){
  const st=koronaVor(hd,false);if(!st)return hd;
  const {f,w,h,R,L,V,rr,th}=st;
  let dL;
  if(f.art==='hochpass')dL=kfHochpass(L,V,rr,w,h,R,f.detail);
  else{const r=kfNRGF(L,V,rr,th,w,h,R,f.art==='fnrgf'?Math.max(0,f.ordnung|0):0);
    if(!r){S.himmelVor=null;return hd}
    dL=kfDL(st,r)}
  return koronaNach(hd,st,dL);
}
async function koronaFilterAsync(hd){
  const f0=filterParams();
  if(!SAB_OK||!poolInit()||f0.art==='hochpass')return koronaFilter(hd);
  const st=koronaVor(hd,true);if(!st)return hd;
  const {f,w,h,P,R,L,V,rr,th}=st;
  const kf=kfNRGFKoeff(L,V,rr,th,w,h,R,f.art==='fnrgf'?Math.max(0,f.ordnung|0):0);
  if(!kf){S.himmelVor=null;return hd}
  const m=shF32(P),s=shF32(P);
  await Promise.all(bands(P,poolSize()).map(([a,b],i)=>poolRun({op:'kfEval',id:i,kf,rr,th,m,s,a,b},[])));
  return koronaNach(hd,st,kfDL(st,{m,s,mbar:kf.mbar,sbar:kf.sbar}));
}
function koronaNach(hd,st,dL){
  const {f,t0,P,rgb,V0,wm}=st;
  const out=new Float32Array(P*3);
  for(let i=0;i<P;i++){const e=V0[i]?Math.exp(clamp(f.staerke*wm[i]*dL[i],-KF.LMAX,KF.LMAX)):1,o=i*3;out[o]=rgb[o]*e;out[o+1]=rgb[o+1]*e;out[o+2]=rgb[o+2]*e}
  S.filterMs=Math.round(performance.now()-t0);
  return {...hd,rgb:out,filtered:f.art};
}
const RAWX=/\.(cr3|cr2|crw|dng|arw|nef|nrw|orf|raf|rw2|pef|srw|3fr|iiq)$/i;
function hue(i,n){return `hsl(${Math.round(i/Math.max(1,n)*300)} 70% 55%)`}

async function decodeFiles(files,call,first){
  const out=[],preps=[],pool=poolInit();
  const rawIdx=files.map((f,i)=>RAWX.test(f.name)?i:-1).filter(i=>i>=0),pre=new Map();
  if(rawIdx.length>1){
    const t0=performance.now();
    status(`Lese ${rawIdx.length} RAW-Dateien parallel …`,true);await tick();
    const res=await decodeRawParallel(rawIdx.map(i=>files[i]),(d,n)=>status(`RAW dekodiert: ${d}/${n} …`,true,d/n));
    rawIdx.forEach((i,k)=>pre.set(i,res[k]));S.decodeMs=Math.round(performance.now()-t0);
  }
  for(let n=0;n<files.length;n++){
    const f=files[n];
    status(`Verarbeite ${f.name} (${n+1}/${files.length}) …`,true,n/files.length);await tick();
    let src=pre.get(n);pre.delete(n);
    if(!src)src=RAWX.test(f.name)?await decodeRaw(f,call):await decodeImage(f);
    if(first&&n===0){
      const sc=Math.min(1,S.work/Math.max(src.w,src.h));
      S.W=Math.round(src.w*sc);S.H=Math.round(src.h*sc);S.srcW=src.w;S.srcH=src.h;
      S.srcInfo={w:src.w,h:src.h,raw:!!src.raw,halfSize:!!src.raw,model:src.meta.model||'',curve:src.curve||'',bits:src.bits||16};
      S.lens=null;
    }else if(src.w!==S.srcW||src.h!==S.srcH){
      throw new Error(`${f.name} hat eine andere Bildgröße (${src.w}×${src.h}) als das erste Bild.`);
    }
    if(n===0){S.farbv=null;if(src.raw&&!S.lens)S.lens=await lensSetup(src,f)}
    if(src.raw&&n===0)S.hotN=0;
    /* Hot-Pixel, Verkleinern, Vignettierung: im Worker-Pool parallel (v2.34), sonst wie bisher hier */
    const L=src.raw&&S.lens&&S.p.objKorr?S.lens:null,W=S.W,H=S.H;
    const prep=pool?poolRun({op:'prep',id:n,W,H,hot:!!src.raw,L,src:{w:src.w,h:src.h,ch:src.ch,clipAt:src.clipAt,data:src.data}},[src.data.buffer])
      :(()=>{const hot=src.raw?hotPixels(src):0,rs=resampleTo(src,W,H);if(L)lensVignette(rs.cam,L);return {hot,...rs}})();
    let t=src.meta.t;if(!(t>0))t=tFromName(f.name);
    out.push({id:n,name:f.name,file:f,cam:null,clip:null,mx:null,color:src.color||null,t:t>0?t:1,tKnown:t>0,evc:0,em:0,iso:src.meta.iso||0,ap:src.meta.ap||0,ts:src.meta.ts||0,zoneA:false,zoneB:true,dx:0,dy:0,al:null,dirty:true,raw:!!src.raw,chromaDone:false});
    preps.push(prep);
    await tick();
  }
  const res=await Promise.all(preps);
  res.forEach((r,n)=>{const o=out[n];o.cam=r.cam;o.clip=r.clip;o.mx=r.mx;if(o.raw)S.hotN=(S.hotN||0)+r.hot});
  return out;
}
async function withMaybeLib(files,fn){return files.filter(f=>RAWX.test(f.name)).length===1?withLib(fn):fn(null)}

/* Serien erkennen (Dateien nach Namen sortiert): Eine neue Serie beginnt, wenn eine Belichtungszeit in der laufenden
   Serie schon vorkommt (Abweichung < 5 %, funktioniert für jede Reihenfolge innerhalb der Belichtungsreihe) oder wenn
   die Pause zum Vorbild länger als max(5 s, 3 × Median der Abstände) ist. Belichtungszeit aus EXIF, sonst aus dem
   Dateinamen. null, wenn sie für ein Bild fehlt; dann gilt „Bilder je Serie“. */
async function detectSeries(files){
  const m=[];
  for(const f of files){let e={t:0,ts:0};try{e=await readExif(f,1<<18)}catch(_){}const t=e.t>0?e.t:tFromName(f.name);if(!(t>0))return null;m.push({t,ts:e.ts})}
  const gaps=[];for(let i=1;i<m.length;i++)if(m[i].ts>0&&m[i-1].ts>0)gaps.push(m[i].ts-m[i-1].ts);
  gaps.sort((a,b)=>a-b);const gmax=Math.max(5,3*(gaps.length?gaps[gaps.length>>1]:0));
  const groups=[[files[0]]];let ts=[m[0].t];
  for(let i=1;i<files.length;i++){
    const dup=ts.some(t=>Math.abs(Math.log(m[i].t/t))<0.05),pause=m[i].ts>0&&m[i-1].ts>0&&m[i].ts-m[i-1].ts>gmax;
    if(dup||pause){groups.push([]);ts=[]}
    groups[groups.length-1].push(files[i]);ts.push(m[i].t);
  }
  return groups;
}
/* Serien aus einem vorher geladenen JSON übernehmen, wenn es alle geladenen Dateien einer Serie zuordnet */
function seriesFromJSON(files){
  const js=S.json&&Array.isArray(S.json.serien)?S.json.serien:[];if(js.length<2)return null;
  const groups=js.map(s=>files.filter(f=>(s.dateien||[]).includes(f.name)));
  if(groups.reduce((a,g)=>a+g.length,0)!==files.length)return null;
  return groups.map((g,i)=>({g,s:js[i]})).filter(x=>x.g.length);
}
const whenIdle=()=>new Promise(r=>{const go=()=>{if(S.busy||S.pipe||job||sched||running)setTimeout(go,60);else r()};go()});

async function loadFiles(files){
  files=[...files];if(!files.length||S.busy)return;
  const js=files.filter(f=>/\.json$/i.test(f.name));
  if(js.length){files=files.filter(f=>!/\.json$/i.test(f.name));
    try{applyJSON(JSON.parse(await js[0].text()),js[0].name)}catch(e){status('JSON nicht lesbar: '+e.message,false);$('#status').classList.add('warn')}
    if(!files.length)return}
  const lcps=files.filter(f=>/\.lcp$/i.test(f.name));
  if(lcps.length){
    files=files.filter(f=>!/\.lcp$/i.test(f.name));
    try{S.lcp={name:lcps[0].name,...parseLCP(await lcps[0].text())};status(`Objektivprofil ${lcps[0].name} geladen (${S.lcp.ents.length} Einträge, ${S.lcp.info.lens||'Objektiv?'}).`,false)}
    catch(e){status('Fehler: '+e.message,false);$('#status').classList.add('warn');return}
    if(!files.length){reloadForLens();return}
  }
  files.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  /* Serien: aus dem JSON, sonst erkannt, sonst feste Anzahl „Bilder je Serie“ */
  let ser=seriesFromJSON(files),quelle='JSON';
  if(!ser){
    let groups=files.length>1?await detectSeries(files):null;quelle='erkannt';
    if(!groups){const N=Math.max(2,S.perSeries|0);groups=[];quelle='je '+N+' Bilder';
      if(files.length>N){for(let i=0;i<files.length;i+=N)groups.push(files.slice(i,i+N))}else groups.push(files)}
    ser=groups.map(g=>({g,s:null}));
  }
  const auto=ser.length>1&&confirm(`${ser.length} Serien mit ${ser.map(x=>x.g.length).join(', ')} Bildern ${quelle==='JSON'?'aus dem JSON':quelle==='erkannt'?'erkannt':'('+quelle+')'}. Automatisch verarbeiten?`);
  const old={frames:S.frames,series:S.series,cur:S.cur};let ok=false;
  setBusy(true);
  try{
    S.series=ser.map((x,i)=>({name:x.s&&x.s.name||`Serie ${i+1}`,files:x.g,use:x.s?x.s.verwendet!==false:true,res:null}));
    S.cur=Math.max(0,ser.findIndex(x=>x.s&&x.s.bearbeitet));S.useSeries=false;
    S.frames=[];S.demo=false;S.hdr=null;S.hdrLin=null;
    const g0=S.series[S.cur].files;
    perfMark(`Laden: ${S.series[S.cur].name}`,{bilder:g0.length});
    const out=await withMaybeLib(g0,call=>decodeFiles(g0,call,true));
    $('#status').classList.remove('warn');
    await finishLoad(out);ok=true;
    perfExtra({mpx:+(S.W*S.H*S.frames.length/1e6).toFixed(2)});perfEnd();
  }catch(e){
    S.frames=old.frames;S.series=old.series;S.cur=old.cur;S.demo=old.frames.some(f=>f.demoTrue);
    status('Fehler: '+e.message,false);$('#status').classList.add('warn');
  }finally{setBusy(false);renderSeries()}
  if(!ok||!auto)return;
  /* Automatisch: alle verwendeten Serien rechnen und kombinieren (bzw. wie im JSON unter ansicht.serienKombiniert) */
  await whenIdle();await computeSeries();
  const an=quelle==='JSON'&&S.json.ansicht||{};
  if('serienModus' in an){S.combMode=an.serienModus;$('#sermode').value=S.combMode}
  if(an.serienKombiniert===false){S.useSeries=false;$('#seruse').checked=false;request('merge',1)}
  histWhenIdle('Serien automatisch verarbeitet',true);
}
/* Objektivkorrektur greift beim Dekodieren: nach einer Änderung die bearbeitete Serie neu lesen */
function reloadForLens(){
  const s=S.series[S.cur];
  if(!s||!s.files||!S.frames.some(f=>f.raw)){$('#objinfo').textContent=S.frames.length?'Gilt nur für RAW-Dateien.':'';return}
  S.lens=null;/* Profil neu bestimmen (z. B. nach einer LCP-Datei) */
  loadSeriesInteractive(S.cur);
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
  const pp=pipeline();
  histReset(`Import + Grundberechnung: ${n} Bild${n===1?'':'er'}${S.series.length>1?` (${S.series.length} Serien)`:''}`);
  return pp;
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
    if(!f.al||f.al.length!==P*ST)f.al=shF32(P*ST);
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
/* Kandidaten für die Mondscheibe: dunkle Zusammenhangskomponenten (Flutfüllung) je Bild und Schwelle, Kreisfit auf die Randpixel.
   Tempo (v2.34, Ergebnis bitgleich): mask und seen werden nur im Rechteck gelöscht, in dem die letzte Füllung Pixel gesetzt hat,
   und die Randpixel nur dort gesucht (zeilenweise, also in derselben Reihenfolge wie der Scan über das ganze Bild). Die vier
   Nachbarn werden ohne Array je Pixel geprüft. Die Komponente und damit cnt, die Randpunkte und der Kreisfit hängen nicht von
   der Besuchsreihenfolge ab. Bis v2.33 kostete das bei RAW halber Größe ≈ 28 × (Löschen + Scan) von 8 Mpx je Aufruf. */
function moonCandidates(seed){
  const W=S.W,H=S.H,P=W*H;
  const ex=exps(),order=S.frames.map((_,i)=>i).sort((a,b)=>ex[a]-ex[b]);
  const mask=new Uint8Array(P),seen=new Uint8Array(P),stack=new Int32Array(P),cands=[];
  const rExp=S.moon.r;
  /* Rechtecke (x0, x1, y0, y1 einschließlich) der zuletzt gesetzten mask- bzw. seen-Pixel; leer: x1 < x0 */
  let mx0=0,mx1=-1,my0=0,my1=-1,sx0=0,sx1=-1,sy0=0,sy1=-1;
  const clear=(a,x0,x1,y0,y1)=>{for(let y=y0;y<=y1;y++)a.fill(0,y*W+x0,y*W+x1+1)};
  /* mehrere Schwellen: schwache Korona darf nicht in die Mondscheibe "auslaufen", helles Streulicht am Rand nicht die Scheibe verkleinern */
  for(const i of order)for(const thr of [0.015,0.004,0.001,0.0003]){
    const al=S.frames[i].al;
    const dark=p=>{const o=p*ST;return al[o+3]>0&&lumAt(al,o)<thr};
    clear(seen,sx0,sx1,sy0,sy1);sx0=W;sx1=-1;sy0=H;sy1=-1;
    const seeds=[];
    if(seed)seeds.push(Math.round(seed[1])*W+Math.round(seed[0]));
    else for(let y=8;y<H-8;y+=12)for(let x=8;x<W-8;x+=12)seeds.push(y*W+x);
    for(const sp of seeds){
      const sx=sp%W,sy=(sp/W)|0;
      if(sx<1||sy<1||sx>=W-1||sy>=H-1||seen[sp]||!dark(sp))continue;
      clear(mask,mx0,mx1,my0,my1);mx0=W;mx1=-1;my0=H;my1=-1;
      let sp2=0,cnt=0,border=false;stack[sp2++]=sp;mask[sp]=1;
      while(sp2>0){
        const p=stack[--sp2];cnt++;seen[p]=1;
        const x=p%W,y=(p/W)|0;
        if(x<mx0)mx0=x;if(x>mx1)mx1=x;if(y<my0)my0=y;if(y>my1)my1=y;
        if(x===0||y===0||x===W-1||y===H-1){border=true;continue}
        let q=p-1;if(!mask[q]&&dark(q)){mask[q]=1;stack[sp2++]=q}
        q=p+1;if(!mask[q]&&dark(q)){mask[q]=1;stack[sp2++]=q}
        q=p-W;if(!mask[q]&&dark(q)){mask[q]=1;stack[sp2++]=q}
        q=p+W;if(!mask[q]&&dark(q)){mask[q]=1;stack[sp2++]=q}
      }
      /* Jedes gesetzte mask-Pixel kommt auch vom Stapel, liegt also im Rechteck; seen ⊆ mask */
      if(mx0<sx0)sx0=mx0;if(mx1>sx1)sx1=mx1;if(my0<sy0)sy0=my0;if(my1>sy1)sy1=my1;
      if(border||cnt<400||cnt>0.6*P)continue;
      const pts=[];
      for(let y=my0;y<=my1;y++)for(let x=mx0;x<=mx1;x++){const p=y*W+x;if(!mask[p])continue;if(!mask[p-1]||!mask[p+1]||!mask[p-W]||!mask[p+W])pts.push(x,y)}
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
/* Fusion. Die Rechnung je Pixel steht in mergeBand (reine Funktion eines Kontexts c, ohne S), damit sie zeilenweise im
   Worker-Pool laufen kann (v2.37). mergeFrames rechnet alle Zeilen im Hauptthread (Tests, Rückfall), mergeFramesAsync
   verteilt Zeilenbänder auf den Pool, wenn alle Eingaben in SharedArrayBuffer liegen. Jedes Pixel hängt nur von seinen
   eigenen Eingaben ab, die Ergebnisse sind daher bitgleich. */
function mergeCtx(scale,combine,shared){
  const W=S.W,H=S.H,w=Math.ceil(W/scale),h=Math.ceil(H/scale);
  const fr=S.frames,n=fr.length;if(!n)return null;
  const ex=exps();
  let idxA=[],idxB=[];fr.forEach((f,i)=>{if(f.zoneA)idxA.push(i);if(f.zoneB)idxB.push(i)});
  if(!idxA.length)idxA=idxB.slice();if(!idxB.length)idxB=idxA.slice();
  if(!idxA.length){idxA=idxB=fr.map((_,i)=>i)}
  const {lo,hi,k,d0,d1}=S.p,emax=Math.max(...ex);
  const comb=combine&&S.useSeries?S.series.filter(s=>s.use&&s.res):[];
  const kap=S.combMode==='kappa'&&comb.length>0,F=shared?shF32:n=>new Float32Array(n),U=shared?shU8:n=>new Uint8Array(n);
  return {W,w,h,scale,AL:fr.map(f=>f.al),ex,wk:ex.map(e=>Math.pow(e/emax,k)),invE:ex.map(e=>emax/e),emax,idxA,idxB,
    same:idxA.length===idxB.length&&idxA.every((v,i)=>v===idxB[i]),lo,lo3:lo*3,hi,hh:hi-0.15,d0,d1,
    moon:{cx:S.moon.cx,cy:S.moon.cy,r:S.moon.r,q:S.moon.q,phi:S.moon.phi},comb:comb.map(s=>({rgb:s.res.rgb,cov:s.res.cov,mc:s.res.mc})),
    med:S.combMode==='median',kap,out:F(w*h*3),dom:U(w*h),rBk:kap?F(w*h*3):null,bcA:kap?F(w*h):null};
}
/* Abstand in der Ellipsen-Metrik (wie moonMetric), aus einem Mond-Objekt statt aus S.moon */
function metricOf(M,sc){
  const q=M.q||1,ph=(M.phi||0)*Math.PI/180,c=Math.cos(ph),sn=Math.sin(ph),iq=1/q,cx=M.cx/sc,cy=M.cy/sc;
  if(Math.abs(q-1)<1e-6)return (x,y)=>Math.hypot(x-cx,y-cy);
  return (x,y)=>{const dx=x-cx,dy=y-cy,u=dx*c+dy*sn,v=(-dx*sn+dy*c)*iq;return Math.sqrt(u*u+v*v)};
}
function mergeBand(c,y0,y1){
  const {W,w,scale,AL,ex,wk,invE,idxA,idxB,same,lo,lo3,hi,hh,d0,d1,comb,med,kap,out,dom,rBk,bcA}=c,R=c.moon.r;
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
  const md=metricOf(c.moon,1);
  const rA=new Float64Array(4),rB=new Float64Array(4);
  const vals=new Float64Array((comb.length+1)*3);
  const tmp=[];
  /* Kappa-Sigma braucht zwei Durchgänge (σ-Karte aus allen Pixeln): hier nur Zone-B-Wert rB und Gewicht bc merken */
  for(let y=y0;y<y1;y++){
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
        if(bc>0&&kap){
          if(!haveB)grp(idxB,p,rB);
          rBk[o*3]=rB[0];rBk[o*3+1]=rB[1];rBk[o*3+2]=rB[2];bcA[o]=bc;
        }else if(bc>0){
          if(!haveB)grp(idxB,p,rB);
          let cnt=1;vals[0]=rB[0];vals[1]=rB[1];vals[2]=rB[2];
          for(const s of comb){
            if(!s.cov[p])continue;
            if(Math.hypot(px-s.mc.cx,py-s.mc.cy)<s.mc.r*(1+d0))continue;
            vals[cnt*3]=s.rgb[p*3];vals[cnt*3+1]=s.rgb[p*3+1];vals[cnt*3+2]=s.rgb[p*3+2];cnt++;
          }
          if(cnt>1){
            for(let ch=0;ch<3;ch++){
              let m;
              if(med&&cnt>2){tmp.length=0;for(let q=0;q<cnt;q++)tmp.push(vals[q*3+ch]);tmp.sort((u,v)=>u-v);m=cnt&1?tmp[cnt>>1]:(tmp[cnt/2-1]+tmp[cnt/2])/2}
              else{m=0;for(let q=0;q<cnt;q++)m+=vals[q*3+ch];m/=cnt}
              const dv=bc*(m-rB[ch]);if(ch===0)r+=dv;else if(ch===1)g+=dv;else b+=dv;
            }
          }
        }
      }
      out[o*3]=r;out[o*3+1]=g;out[o*3+2]=b;dom[o]=dm;
    }
  }
}
function mergeFrames(scale,combine){
  ensureAligned();
  const c=mergeCtx(scale,combine,false);if(!c)return null;
  mergeBand(c,0,c.h);
  if(c.kap){perfMark('Kappa-Sigma',{serien:c.comb.length+1,mpx:+(c.w*c.h*(c.comb.length+1)/1e6).toFixed(2)});S.kappaInfo=kappaCombine(c)}
  return {w:c.w,h:c.h,s:c.scale,rgb:c.out,dom:c.dom,emax:c.emax};
}
/* Gemeinsamer Speicher für Bilddaten, die Pool-Worker lesen (ausgerichtete Bilder, Serienergebnisse, Fusionspuffer).
   Nur auf einer „cross-origin isolated“ Seite; sonst normale Arrays (dann rechnet alles im Hauptthread). */
const SAB_OK=typeof SharedArrayBuffer!=='undefined'&&self.crossOriginIsolated===true;
function shF32(n){return SAB_OK?new Float32Array(new SharedArrayBuffer(n*4)):new Float32Array(n)}
function shU8(n){return SAB_OK?new Uint8Array(new SharedArrayBuffer(n)):new Uint8Array(n)}
const isShared=a=>!!a&&typeof SharedArrayBuffer!=='undefined'&&a.buffer instanceof SharedArrayBuffer;
/* Zeilen 0…h in k etwa gleiche Bänder */
function bands(h,k){const out=[];for(let i=0;i<k;i++){const a=Math.floor(h*i/k),b=Math.floor(h*(i+1)/k);if(b>a)out.push([a,b])}return out}
async function mergeFramesAsync(scale,combine){
  ensureAligned();
  const fr=S.frames,comb=combine&&S.useSeries?S.series.filter(s=>s.use&&s.res):[];
  const par=SAB_OK&&poolInit()&&fr.length&&fr.every(f=>isShared(f.al))&&comb.every(s=>isShared(s.res.rgb)&&isShared(s.res.cov));
  if(!par)return mergeFrames(scale,combine);
  const c=mergeCtx(scale,combine,true);if(!c)return null;
  await Promise.all(bands(c.h,poolSize()).map(([a,b],i)=>poolRun({op:'merge',id:i,c,y0:a,y1:b},[])));
  if(c.kap){perfMark('Kappa-Sigma',{serien:c.comb.length+1,mpx:+(c.w*c.h*(c.comb.length+1)/1e6).toFixed(2)});S.kappaInfo=await kappaCombineAsync(c)}
  /* Ergebnis als normale Arrays (GPU-Upload, Historie, Tests erwarten kein SharedArrayBuffer) */
  return {w:c.w,h:c.h,s:c.scale,rgb:c.out.slice(),dom:c.dom.slice(),emax:c.emax};
}
/* ---------- Serien per Kappa-Sigma mitteln (v2.23, gleiche Rechnung wie kerne.kappa_mad_block/kappa_block) ----------
   c(n): Kehrwert des Erwartungswerts der MAD von n Normalwerten (σ = 1), n = 3…32, Monte-Carlo; danach letzter Wert. */
const KAPPA_CN=[2.204,2.017,1.804,1.764,1.687,1.672,1.633,1.624,1.601,1.596,1.581,1.577,1.566,1.564,1.556,1.553,1.547,1.546,1.540,1.539,1.535,1.534,1.531,1.530,1.527,1.526,1.524,1.523,1.521,1.520];
const COMBN={mean:'Mittelwert',median:'Median',kappa:'Kappa-Sigma'};
const KAPPA_BOX=4;            /* Radius des σ-Kastens in Arbeitspixeln */
const KAPPA_VERSATZ=[1.5,3];  /* Ring für den Serien-Versatz: (md − R)/R, also 2,5–4 R */
/* Median der ersten n Werte von a (a wird sortiert); gerade n: Mittel der beiden mittleren (wie np.median) */
function medianN(a,n){const t=a.subarray(0,n).sort();return n&1?t[n>>1]:0.5*(t[n/2-1]+t[n/2])}
/* c.out enthält die Fusion ohne Serien; c.rBk/c.bcA den Zone-B-Wert und das Übergangsgewicht je Ausgabepixel.
   1) Versatz o_s = Median(Y_s − Y_ref) im Ring 2,5–4 R (Himmel ändert sich zwischen den Serien; nur für die Entscheidung).
   2) σ-Karte: s = c(n)·MAD der versatzbereinigten Luminanzen, Kastenmittel (2·KAPPA_BOX+1)² über gültige Pixel.
   3) Je Pixel zwei Runden (Zentrum Median, dann Mittel der Überlebenden), verwerfen bei |Y − o − Zentrum| > κσ,
      mindestens ceil(n/2) bleiben, sonst alle. Ergebnis = Mittel der Original-RGB der Überlebenden
      (wird nichts verworfen oder n < 3, exakt der Mittelwert). Ganze RGB-Tripel, damit keine Farbsprünge entstehen.
   Aufgeteilt in reine Teilschritte (v2.37), die kappaCombineAsync zeilen- bzw. spaltenweise auf den Pool verteilt:
   kappaVersatz (Hauptthread), kappaSigmaRows (σ je Pixel), kappaBoxRows/kappaBoxCols (Kastenmittel, jede Zeile bzw.
   Spalte in derselben Summenreihenfolge), kappaApplyRows (verwerfen und mitteln; Zähler sind ganze Zahlen, ihre Summe
   über Bänder ist exakt). */
const Yof=(a,i)=>0.2126*a[i]+0.7152*a[i+1]+0.0722*a[i+2];
function kappaVersatz(c){
  const {W,w,h,scale,rBk,bcA,comb}=c,R=c.moon.r,md=metricOf(c.moon,1),offs=new Float64Array(comb.length+1);
  for(let j=0;j<comb.length;j++){
    const res=comb[j],dv=[];
    for(let y=0;y<h;y+=2)for(let x=0;x<w;x+=2){
      const o=y*w+x;if(!(bcA[o]>0))continue;
      const px=x*scale,py=y*scale,p=py*W+px,d=(md(px,py)-R)/R;
      if(d<KAPPA_VERSATZ[0]||d>KAPPA_VERSATZ[1]||!res.cov[p])continue;
      dv.push(Yof(res.rgb,p*3)-Yof(rBk,o*3));
    }
    if(dv.length>=100){const t=Float64Array.from(dv);offs[j+1]=medianN(t,t.length)}
  }
  return offs;
}
function kappaGather(c,offs){
  const {W,scale,rBk,comb,d0}=c,ns=comb.length+1;
  const vals=new Float64Array(ns*3),Ys=new Float64Array(ns),ids=new Int32Array(ns);
  const gather=(x,y,o)=>{
    const px=x*scale,py=y*scale,p=py*W+px;
    vals[0]=rBk[o*3];vals[1]=rBk[o*3+1];vals[2]=rBk[o*3+2];Ys[0]=Yof(vals,0);ids[0]=0;
    let n=1;
    for(let j=0;j<comb.length;j++){
      const res=comb[j];if(!res.cov[p])continue;
      if(Math.hypot(px-res.mc.cx,py-res.mc.cy)<res.mc.r*(1+d0))continue;
      vals[n*3]=res.rgb[p*3];vals[n*3+1]=res.rgb[p*3+1];vals[n*3+2]=res.rgb[p*3+2];Ys[n]=Yof(vals,n*3)-offs[j+1];ids[n]=j+1;n++;
    }
    return n;
  };
  return {vals,Ys,ids,gather};
}
/* 1. Durchgang: σ je Pixel (Zeilen y0…y1), sraw vorher mit NaN gefüllt */
function kappaSigmaRows(c,offs,sraw,y0,y1){
  const {w,bcA}=c,ns=c.comb.length+1,{Ys,gather}=kappaGather(c,offs),tmp=new Float64Array(ns);
  for(let y=y0;y<y1;y++)for(let x=0;x<w;x++){
    const o=y*w+x;if(!(bcA[o]>0))continue;
    const n=gather(x,y,o);if(n<3)continue;
    tmp.set(Ys.subarray(0,n));const m=medianN(tmp,n);
    for(let q=0;q<n;q++)tmp[q]=Math.abs(Ys[q]-m);
    sraw[o]=KAPPA_CN[Math.min(n,KAPPA_CN.length+2)-3]*medianN(tmp,n);
  }
}
/* Kastenmittel über gültige Werte, getrennt nach Zeilen und Spalten (Rand = ungültig, wie scipy mode='constant') */
function kappaBoxRows(sraw,n2,d2,w,r,y0,y1){
  for(let y=y0;y<y1;y++){let a=0,b=0;const ro=y*w;
    for(let x=-r;x<w;x++){const xi=x+r,xo=x-r-1;
      if(xi<w){const v=sraw[ro+xi];if(v===v){a+=v;b+=1}}
      if(xo>=0){const v=sraw[ro+xo];if(v===v){a-=v;b-=1}}
      if(x>=0){n2[ro+x]=a;d2[ro+x]=b}}}
}
function kappaBoxCols(n2,d2,sig,w,h,r,x0,x1){
  for(let x=x0;x<x1;x++){let a=0,b=0;
    for(let y=-r;y<h;y++){const yi=y+r,yo=y-r-1;if(yi<h){a+=n2[yi*w+x];b+=d2[yi*w+x]}if(yo>=0){a-=n2[yo*w+x];b-=d2[yo*w+x]}if(y>=0)sig[y*w+x]=b>1e-9?a/b:NaN}}
}
/* 2. Durchgang: verwerfen und mitteln (Zeilen y0…y1); rej/tot je Serie (ganze Zahlen) */
function kappaApplyRows(c,offs,sig,y0,y1,rej,tot){
  const {w,out,rBk,bcA}=c,ns=c.comb.length+1,kap=c.kappa,{vals,Ys,ids,gather}=kappaGather(c,offs),tmp=new Float64Array(ns),keep=new Uint8Array(ns);
  for(let y=y0;y<y1;y++)for(let x=0;x<w;x++){
    const o=y*w+x,bc=bcA[o];if(!(bc>0))continue;
    const n=gather(x,y,o);if(n<2)continue;
    keep.fill(1,0,n);
    const sg=sig[o];
    if(n>=3&&sg>0&&isFinite(sg)){
      const lim=kap*sg;tmp.set(Ys.subarray(0,n));let cen=medianN(tmp,n);
      for(let it=0;it<2;it++){
        let k=0;for(let q=0;q<n;q++){keep[q]=Math.abs(Ys[q]-cen)<=lim?1:0;k+=keep[q]}
        if(k<((n+1)>>1)){keep.fill(1,0,n);break}
        cen=0;for(let q=0;q<n;q++)if(keep[q])cen+=Ys[q];cen/=k;
      }
    }
    let k=0,mr=0,mg=0,mb=0;
    for(let q=0;q<n;q++){tot[ids[q]]++;if(keep[q]){k++;mr+=vals[q*3];mg+=vals[q*3+1];mb+=vals[q*3+2]}else rej[ids[q]]++}
    out[o*3]+=bc*(mr/k-rBk[o*3]);out[o*3+1]+=bc*(mg/k-rBk[o*3+1]);out[o*3+2]+=bc*(mb/k-rBk[o*3+2]);
  }
}
function kappaInfoOf(c,offs,r,rej,tot){
  const names=[S.series[S.cur]?S.series[S.cur].name:'bearbeitete Serie',...S.series.filter(s=>s.use&&s.res).map(s=>s.name)];
  return {kappa:c.kappa,kastenRadiusPx:r,serien:names.map((nm,i)=>({name:nm,versatzY:offs[i],verworfenAnteil:tot[i]?rej[i]/tot[i]:0}))};
}
function kappaCombine(c){
  const {w,h,scale}=c,P=w*h,ns=c.comb.length+1;c.kappa=S.p.serienKappa||3;
  const offs=kappaVersatz(c),sraw=new Float32Array(P).fill(NaN);
  kappaSigmaRows(c,offs,sraw,0,h);
  const r=Math.max(1,Math.round(KAPPA_BOX/scale)),n2=new Float64Array(P),d2=new Float64Array(P),sig=new Float32Array(P);
  kappaBoxRows(sraw,n2,d2,w,r,0,h);kappaBoxCols(n2,d2,sig,w,h,r,0,w);
  const rej=new Float64Array(ns),tot=new Float64Array(ns);
  kappaApplyRows(c,offs,sig,0,h,rej,tot);
  return kappaInfoOf(c,offs,r,rej,tot);
}
async function kappaCombineAsync(c){
  const {w,h,scale}=c,P=w*h,ns=c.comb.length+1,k=poolSize();c.kappa=S.p.serienKappa||3;
  const offs=kappaVersatz(c),sraw=shF32(P);sraw.fill(NaN);
  const r=Math.max(1,Math.round(KAPPA_BOX/scale)),n2=new Float64Array(new SharedArrayBuffer(P*8)),d2=new Float64Array(new SharedArrayBuffer(P*8)),sig=shF32(P);
  const run=(op,list,extra)=>Promise.all(list.map(([a,b],i)=>poolRun({op,id:i,c,offs,sraw,n2,d2,sig,w,h,r,a,b,...extra},[])));
  await run('kSigma',bands(h,k));
  await run('kBoxR',bands(h,k));
  await run('kBoxC',bands(w,k));
  const res=await run('kApply',bands(h,k));
  const rej=new Float64Array(ns),tot=new Float64Array(ns);
  for(const x of res)for(let i=0;i<ns;i++){rej[i]+=x.rej[i];tot[i]+=x.tot[i]}
  return kappaInfoOf(c,offs,r,rej,tot);
}
/* Neue Fusion übernehmen: S.hdrLin = linear, S.hdr = mit Korona-Filter (oder dasselbe Objekt) */
function setHDR(hd){perfMark('Korona-Filter + Profil',{mpx:+(hd.w*hd.h/1e6).toFixed(2)});S.hdrLin=hd;S.hdr=koronaFilter(hd);computeProfile()}
async function setHDRAsync(hd){perfMark('Korona-Filter + Profil',{mpx:+(hd.w*hd.h/1e6).toFixed(2)});S.hdrLin=hd;S.hdr=await koronaFilterAsync(hd);computeProfile()}
function doMerge(scale){
  const t0=performance.now();
  const hd=mergeFrames(scale,true);if(!hd)return;
  setHDR(hd);
  if(S.combMode==='kappa'&&S.useSeries)renderSeries();
  S.lastMs=Math.round(performance.now()-t0);
}
/* wie doMerge, Fusion und Kappa im Worker-Pool (v2.37) */
async function doMergeAsync(scale){
  const t0=performance.now();
  const hd=await mergeFramesAsync(scale,true);if(!hd)return;
  await setHDRAsync(hd);
  if(S.combMode==='kappa'&&S.useSeries)renderSeries();
  S.lastMs=Math.round(performance.now()-t0);
}
const sunC=()=>({x:S.moon.cx+S.sun.dx,y:S.moon.cy+S.sun.dy});
/* Abstand vom Mondmittelpunkt in der Ellipsen-Metrik: auf dem Mondrand gleich r.
   Tief stehende Finsternisse sind durch Refraktion senkrecht leicht abgeplattet. */
function moonMetric(sc=1){return metricOf(S.moon,sc)}
/* Radialprofil von S.hdr und Himmel je Kanal (für Radialausgleich und Abzug in der Entwicklung) */
function computeProfile(){S.prof=profilUndHimmel(S.hdr,false)}
/* Profil ln(Y) je Ring um die Sonnenmitte und Himmel je Kanal von hd. mitSig: zusätzlich Rauschen σ des Himmels (Grün)
   für „Himmel vor dem Filter“: Differenzen G(x+d) − G(x) im Himmelsring, d = 0,02 R (≈ 8 px volle Auflösung, darüber
   kaum noch Korrelation durch Verkleinern/Demosaik, Korona-Struktur auf 0,02 R im Himmelsring vernachlässigbar),
   σ = 1,4826 · MAD / √2. */
function profilUndHimmel(hd,mitSig){
  const sc=hd.s,w=hd.w,h=hd.h,mx=S.moon.cx/sc,my=S.moon.cy/sc,R=S.moon.r/sc,sn=sunC(),cx=sn.x/sc,cy=sn.y/sc;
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
  if(first<0)return {bw,v:new Float64Array(nb),sc,sky:[0,0,0],sig:0};
  for(let b=0;b<first;b++)v[b]=v[first];for(let b=last+1;b<nb;b++)v[b]=v[last];
  for(let b=first;b<=last;b++)if(isNaN(v[b])){let a=b-1;while(isNaN(v[a]))a--;let c=b+1;while(isNaN(v[c]))c++;v[b]=v[a]+(v[c]-v[a])*(b-a)/(c-a)}
  const sm=new Float64Array(nb);for(let b=0;b<nb;b++){let s=0,c=0;for(let k=-2;k<=2;k++){const q=b+k;if(q>=0&&q<nb){s+=v[q];c++}}sm[b]=s/c}
  /* Himmel: Ring mit dem niedrigsten Wert des geglätteten Radialprofils ab 2 R (Sonnenmitte), dort Median je Kanal
     (± 2 Ringe), weil der Dämmerungshimmel farbig ist (v2.13, QA PR 8). Dazu gehört auch schwache äußere Korona, die
     überall im Bild ist; Regler „Himmel abziehen“ (0…1,5) skaliert den Abzug. Keine Ebene/kein Verlauf: Bei 300 mm ist
     das Bild nur ≈ 5 R hoch, ein Ebenenfit hätte keine koronafreien Stützstellen und zöge die äußere Korona mit ab. */
  const b2=Math.min(nb-1,Math.round(2*R/bw));let mn=Infinity,bm=-1;for(let b=Math.max(b2,first);b<=last;b++)if(sm[b]<mn){mn=sm[b];bm=b}
  const sky=[0,0,0];let sig=0;
  if(bm>=0){
    const A=[[],[],[]],D=[],d=Math.max(1,Math.round(0.02*R)),ring=(x,y)=>md(x,y)>=R*1.03&&Math.abs(((Math.hypot(x-cx,y-cy)/bw)|0)-bm)<=2;
    for(let y=0;y<h;y+=st)for(let x=st>1?(y/st)&1:0;x<w;x+=st){
      if(!ring(x,y))continue;
      const o=(y*w+x)*3;for(let c=0;c<3;c++)A[c].push(hd.rgb[o+c]);
      if(mitSig&&x+d<w&&ring(x+d,y))D.push(hd.rgb[o+3*d+1]-hd.rgb[o+1]);
    }
    for(let c=0;c<3;c++){const a=A[c];if(a.length){a.sort((p,q)=>p-q);sky[c]=a[a.length>>1]}}
    if(D.length>=50){D.sort((p,q)=>p-q);const m=D[D.length>>1],ad=D.map(v=>Math.abs(v-m)).sort((p,q)=>p-q);sig=1.4826*ad[ad.length>>1]/Math.SQRT2}
  }
  return {bw,v:sm,sc,sky,sig};
}
/* Himmel je Kanal (linear) und seine Helligkeit Y, mit dem Regler skaliert */
function skyRGB(){if(S.himmelVor)return [0,0,0];/* schon vor dem Filter abgezogen */const s=S.prof?S.prof.sky:[0,0,0],k=S.p.himmel;return [s[0]*k,s[1]*k,s[2]*k]}
/* Untergrenze des Radialausgleichs: der abgezogene Himmel (vor oder nach dem Filter) */
function skyFloorY(){const s=S.himmelVor?S.himmelVor.sky:skyRGB();return 0.2126*s[0]+0.7152*s[1]+0.0722*s[2]}
function skyY(){const s=skyRGB();return 0.2126*s[0]+0.7152*s[1]+0.0722*s[2]}
function gainLUT(){
  const pr=S.prof;if(!pr)return null;
  const a=S.p.alpha,n=pr.v.length,g=new Float32Array(n);
  /* Verstärkung aus dem Profil der Korona ohne Himmel, C = P − Himmel, nach unten begrenzt auf den Himmel selbst:
     Wo die Korona schwächer als der Himmel ist, wächst die Verstärkung nicht weiter (sonst nur Rauschen). Ohne Abzug
     (Regler 0) ist das exakt der Ausgleich bis v2.11. */
  const sky=skyY(),fl=skyFloorY(),lc=b=>Math.log(Math.max(Math.exp(pr.v[b])-sky,fl,1e-30));
  const rn=Math.min(n-1,Math.round(S.moon.r/pr.sc*1.25/pr.bw)),ln=lc(rn),cap=Math.log(300);
  for(let b=0;b<n;b++)g[b]=Math.exp(clamp(a*(ln-lc(b)),-cap,cap));
  return g;
}

/* ---------- Entwicklung ---------- */
/* Tonkurven-LUT über t = √(Y/8): asinh normiert, dann Gamma. Ohne Knie bei 1 begrenzt (über Y = 1 flach weiß, wie bis
   v2.24); mit Knie (v2.25) über 1 hinaus fortgesetzt, damit Protuberanzen (Y bis ≈ 6) ihre Struktur behalten, bevor das
   Knie sie unter 1 staucht. Gleich in kerne.tone. */
/* Über Y = 8 (Ende der LUT): mit Knie die Kurve direkt rechnen (Protuberanzen erreichen bei geschütztem Filter Y ≈ 13),
   ohne Knie wie bisher lut[NL]. */
function toneTop(p,Y){const ks=p.ks,f=ks>0.001?Math.asinh(ks*Y)/Math.asinh(ks):Y;return Math.pow(Math.max(f,0),1/p.gam)}
function toneLUT(p){
  const ks=p.ks,ig=1/p.gam,NL=4096,ymax=8,lut=new Float32Array(NL+2),as=Math.asinh(ks),knie=!!p.knie;
  for(let i=0;i<=NL;i++){const t=i/NL,y=ymax*t*t;let f=ks>0.001?Math.asinh(ks*y)/as:y;lut[i]=Math.pow(knie?Math.max(f,0):clamp(f,0,1),ig)}
  lut[NL+1]=lut[NL];return lut;
}
/* Lichter-Knie (v2.25) auf den hellsten Kanal m nach Tonkurve und Sättigung: m ≤ k unverändert, darüber
   f = k + (m − k)/(1 + (m − k)/c), c = (1 − k)(W − k)/(W − 1) → f(k) = k, f'(k) = 1, f(W) = 1, streng monoton.
   W fest (nicht Bildmaximum) → Vorschau = Export. Über W höchstens 1. Alle Kanäle × f(m)/m: Farbton bleibt.
   Gleiche Formel wie kerne.knie_kurve. */
function kneeCurve(m,k,W){
  if(m<=k)return m;
  const c=(1-k)*(W-k)/(W-1),f=k+(m-k)/(1+(m-k)/c);
  return f<1?f:1;
}
/* Protuberanzen-Struktur (v2.28, gleiche Rechnung wie vollaufloesung/prot_struktur.py, dort ausführlich begründet):
   S = ln m_lin − G_σ(ln m_lin) (hellster Kanal nach Himmel, vor Verstärkung), Maske P = R/G > 3,25 (ungefiltert, ≙
   smoothstep(2,5; 4) > 0,5) und R < Mondabstand < 1,5 R, um den Rand e verkleinert (Kreuz-Erosion), mit f weich
   ausgeblendet; Faktor exp(m·(a·S − h)) für alle Kanäle nach dem Knie, über 1 durch max geteilt. Längen in R (ungerundet,
   bezogen auf R = 431,9 px voll). Gerechnet im Kasten Mond ± 1,6 R. Zwischenspeicher: S hängt von den Daten der
   Tonkurve (S.hdr, also nach dem Korona-Filter) und dem Himmel ab, m von der ungefilterten Fusion (S.hdrLin) und dem Mond;
   nicht von EV, Kompression, Gamma, Sättigung. Stärke und Luft skalieren nur (QA B5). */
const STR={SIG:3/431.9,RG:2/431.9,RAND:6/431.9,FEDER:6/431.9,RGS:3.25,RMAX:1.5,KASTEN:1.6,BODEN:1e-9};
function erodeX(p,w,h,n){/* n Schritte Kreuz-Erosion, außerhalb 0 (wie scipy binary_erosion iterations=n) */
  for(let k=0;k<n;k++){const q=new Uint8Array(w*h);
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const i=y*w+x;q[i]=p[i]&p[i-1]&p[i+1]&p[i-w]&p[i+w]}p=q}
  return p;
}
function strukturKarte(hd){
  /* setzt das Lichter-Knie voraus: ohne Knie liegt die Protuberanz flach am Kanal-Clip, die Ebene hätte keine Basis */
  if(!S.p.struktur||!S.p.knie||!S.moon.ok||!hd||!S.hdrLin||hd.s!==S.hdrLin.s)return null;
  const sc=hd.s,w=hd.w,h=hd.h,R=S.moon.r/sc,cx=S.moon.cx/sc,cy=S.moon.cy/sc,sk=skyRGB(),M=S.moon;
  const key=[sk.join(','),M.cx,M.cy,M.r,M.q,M.phi,sc].join('|'),C=S.strCache;
  if(C&&C.rgb===hd.rgb&&C.lin===S.hdrLin.rgb&&C.key===key)return C;
  const t0=performance.now();
  const x0=Math.max(0,Math.floor(cx-STR.KASTEN*R)),x1=Math.min(w,Math.ceil(cx+STR.KASTEN*R)+1);
  const y0=Math.max(0,Math.floor(cy-STR.KASTEN*R)),y1=Math.min(h,Math.ceil(cy+STR.KASTEN*R)+1);
  const bw=x1-x0,bh=y1-y0,n=bw*bh,lm=new Float32Array(n),cR=new Float32Array(n),cG=new Float32Array(n),lin=S.hdrLin.rgb,src=hd.rgb,md=moonMetric(sc);
  for(let y=0;y<bh;y++)for(let x=0;x<bw;x++){const j=y*bw+x,o=((y+y0)*w+x+x0)*3;
    lm[j]=Math.log(Math.max(Math.max(src[o]-sk[0],src[o+1]-sk[1],src[o+2]-sk[2]),STR.BODEN));cR[j]=lin[o];cG[j]=lin[o+1]}
  const g=kfGauss(lm,bw,bh,STR.SIG*R),Sm=new Float32Array(n);for(let j=0;j<n;j++)Sm[j]=lm[j]-g[j];
  const gR=kfGauss(cR,bw,bh,STR.RG*R),gG=kfGauss(cG,bw,bh,STR.RG*R),P=new Uint8Array(n),D=new Float32Array(n);
  for(let y=0;y<bh;y++)for(let x=0;x<bw;x++){const j=y*bw+x,d=md(x+x0,y+y0);D[j]=d;P[j]=(gR[j]/Math.max(gG[j],STR.BODEN)>STR.RGS&&d>R&&d<STR.RMAX*R)?1:0}
  const Pe=erodeX(P,bw,bh,Math.round(STR.RAND*R)),Pf=new Float32Array(n);for(let j=0;j<n;j++)Pf[j]=Pe[j];
  const fe=kfGauss(Pf,bw,bh,STR.FEDER*R),su=kfGauss(Pf,bw,bh,STR.RAND*R),m=new Float32Array(n);let nm=0;
  for(let j=0;j<n;j++){const v=(Pe[j]||su[j]>0.01)&&D[j]>R?clamp(fe[j],0,1):0;m[j]=v;if(v>0)nm++}
  S.strCache={rgb:hd.rgb,lin:S.hdrLin.rgb,key,x0,y0,bw,bh,m,S:Sm,n:nm,ms:Math.round(performance.now()-t0),grob:STR.SIG*R<1};
  if(S.strCache.grob&&S.strGrobSc!==sc){S.strGrobSc=sc;status('Protuberanzen-Struktur: σ = '+(STR.SIG*R).toFixed(2)+' Arbeitspixel, erst ab RAW halbe Größe aussagekräftig.')}/* einmal je Auflösung */
  return S.strCache;
}
/* ln-Faktor m·(a·S − h) für die aktuelle Stärke/Luft (außerhalb der Maske 0) */
function strukturLF(C){
  const a=clamp(S.p.strukturA,0,2),hh=clamp(S.p.strukturLuft,0,1.2),n=C.m.length,lf=new Float32Array(n);
  for(let j=0;j<n;j++){const v=C.m[j];if(v>0)lf[j]=v*(a*C.S[j]-hh)}
  return lf;
}
function toneRGB(rgb,w,h,sc,bits,opts={}){
  const p=S.p,G=Math.pow(2,p.ev),bp=p.bp,sat=p.sat,knie=!!p.knie,kk=p.knieK,kw=p.knieW;
  const NL=4096,ymax=8,lut=toneLUT(p);
  /* Strukturebene nur für Ergebnis und Export (opts.struktur = Karte aus strukturKarte), nicht für Einzelbilder */
  const SC=opts.struktur||null,lf=SC?strukturLF(SC):null,sx0=SC?SC.x0:0,sy0=SC?SC.y0:0,sbw=SC?SC.bw:0,sbh=SC?SC.bh:0;
  const gl=opts.noGain?null:gainLUT(),pr=S.prof,[skR,skG,skB]=skyRGB();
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
      let r=(rgb[o]-skR)*gain,g=(rgb[o+1]-skG)*gain,bl=(rgb[o+2]-skB)*gain;
      let Y=0.2126*r+0.7152*g+0.0722*bl-bp;
      let f=0;
      if(Y>0){const t=Math.sqrt(Y/ymax);if(t>=1)f=knie?toneTop(p,Y):lut[NL];else{const q=t*NL,i=q|0,u=q-i;f=lut[i]*(1-u)+lut[i+1]*u}}
      let R2,G2,B2;
      const Y0=Y+bp;
      if(Y0>1e-20){
        if(sat===1){R2=f*r/Y0;G2=f*g/Y0;B2=f*bl/Y0}
        else{R2=f*Math.pow(Math.max(r,0)/Y0,sat);G2=f*Math.pow(Math.max(g,0)/Y0,sat);B2=f*Math.pow(Math.max(bl,0)/Y0,sat)}
      }else{R2=G2=B2=f}
      if(knie){const m=Math.max(R2,G2,B2);if(m>kk){const s_=kneeCurve(m,kk,kw)/m;R2*=s_;G2*=s_;B2*=s_}}
      if(lf){const xx=x-sx0,yy=y-sy0;if(xx>=0&&yy>=0&&xx<sbw&&yy<sbh){const e=lf[yy*sbw+xx];if(e!==0){const ex=Math.exp(e);R2*=ex;G2*=ex;B2*=ex;const m=Math.max(R2,G2,B2);if(m>1){R2/=m;G2/=m;B2/=m}}}}
      if(black&&Math.abs(dx)<R+3&&Math.abs(dy)<R+3){const m=sstep(m0,m1,md(x,y));R2*=m;G2*=m;B2*=m}
      if(bits===8){const q=(y*w+x)*4;outA[q]=clamp(R2,0,1)*255;outA[q+1]=clamp(G2,0,1)*255;outA[q+2]=clamp(B2,0,1)*255;outA[q+3]=255}
      else{outA[o]=clamp(R2,0,1)*mx+0.5;outA[o+1]=clamp(G2,0,1)*mx+0.5;outA[o+2]=clamp(B2,0,1)*mx+0.5}
    }
  }
  return outA;
}
function autoEV(){
  const hd=S.hdr;if(!hd||!S.prof)return;
  const gl=gainLUT(),pr=S.prof,sky=skyY(),sc=hd.s,cx=S.moon.cx/sc,cy=S.moon.cy/sc,R=S.moon.r/sc,sn=sunC(),scx=sn.x/sc,scy=sn.y/sc;
  const vals=[];
  for(let y=0;y<hd.h;y+=2)for(let x=0;x<hd.w;x+=2){
    const r=Math.hypot(x-cx,y-cy);if(r<1.15*R||r>2*R)continue;
    const o=(y*hd.w+x)*3,Y=0.2126*hd.rgb[o]+0.7152*hd.rgb[o+1]+0.0722*hd.rgb[o+2];
    // Gain wie in toneRGB zwischen den Bin-Mitten linear interpoliert
    const q=clamp(Math.hypot(x-scx,y-scy)/pr.bw-0.5,0,gl.length-1),b=q|0,u=q-b;
    vals.push((Y-sky)*(gl[b]*(1-u)+gl[Math.min(gl.length-1,b+1)]*u));
  }
  if(!vals.length)return;vals.sort((a,b)=>a-b);
  const med=vals[vals.length>>1];if(!(med>0))return;
  S.p.ev=clamp(Math.log2(0.12/med),-20,10);syncSliders();
}

/* ---------- Serien ---------- */
/* Für die Serien-Registrierung: Y linear mit Gauß σ = REG.SIG Arbeitspixel glätten, dann logarithmieren (etwa wie
   smooth_for_registration im Skript mit σ = F Ausgabepixel; im Tool kommt die Flächenmittelung auf Arbeitsauflösung
   dazu. Rand gespiegelt wie scipy „reflect“, Kern bis 4σ).
   Ungeglättet hat die Varianz-Kostenfunktion mit bilinearer Abtastung Nebenminima in der Drehung, weil die
   Interpolation das Rauschen je nach Subpixellage verschieden stark mittelt (18-Serien-Lauf 13.12.: Serie 5 und 7
   −0,145° statt ≈ 0°, an den CR3 nachgestellt; geglättet ein einziges Minimum). Bis v2.25 ungeglättet. */
function lumLogSmooth(rgb,W,H,sig){
  const P=W*H,Y=new Float32Array(P);
  for(let i=0;i<P;i++)Y[i]=0.2126*rgb[i*3]+0.7152*rgb[i*3+1]+0.0722*rgb[i*3+2];
  if(!(sig>0)){for(let i=0;i<P;i++)Y[i]=Y[i]>1e-7?Math.log(Y[i]):NaN;return Y}   // σ 0: ungeglättet wie bis v2.25 (nur für Tests)
  const T=new Float32Array(P),r=Math.ceil(4*sig),k=new Float32Array(2*r+1);
  let ks=0;for(let i=-r;i<=r;i++){k[i+r]=Math.exp(-0.5*i*i/(sig*sig));ks+=k[i+r]}for(let i=0;i<k.length;i++)k[i]/=ks;
  const refl=(i,n)=>{while(i<0||i>=n)i=i<0?-i-1:2*n-i-1;return i};
  for(let y=0;y<H;y++){const o=y*W;for(let x=0;x<W;x++){let s=0;for(let j=-r;j<=r;j++)s+=k[j+r]*Y[o+refl(x+j,W)];T[o+x]=s}}
  const L=new Float32Array(P);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){let s=0;for(let j=-r;j<=r;j++)s+=k[j+r]*T[refl(y+j,H)*W+x];L[y*W+x]=s>1e-7?Math.log(s):NaN}
  return L;
}
function sampL(L,W,H,x,y){const x0=Math.floor(x),y0=Math.floor(y);if(x0<0||y0<0||x0>=W-1||y0>=H-1)return NaN;const fx=x-x0,fy=y-y0,i=y0*W+x0;
  return (L[i]*(1-fx)+L[i+1]*fx)*(1-fy)+(L[i+W]*(1-fx)+L[i+W+1]*fx)*fy}
/* Serie (mov) auf Referenz ausrichten: q = Rot(th)·(p−c) + c + t, c = Mondmitte der Referenz.
   Kostenfunktion: Varianz der Log-Helligkeitsdifferenz in der Korona (Mond und Randzone ausgeblendet). */
/* Serien-Registrierung nur auf der inneren Korona: Ring REG.D0…REG.D1 Mondradien um beide Monde. Bis v2.11 1,15…4 R
   und Mond der Serie erst ab 1,12 R ausgeblendet: Die Mondkante (wandert zwischen den Serien gegen die Sonne) zog die
   Lösung um ≈ 1 px bzw. 0,1° mit; außerhalb ≈ 2,5 R bestimmen Rauschen und Himmelsverlauf die Kosten, nicht die Struktur. */
const REG={D0:1.25,D1:2.5,SIG:1};
function registerSeries(refRgb,refMoon,movRgb,movMoon){
  const W=S.W,H=S.H,La=lumLogSmooth(refRgb,W,H,REG.SIG),Lb=lumLogSmooth(movRgb,W,H,REG.SIG),c={x:refMoon.cx,y:refMoon.cy};
  const all=[];
  for(let y=2;y<H-2;y++)for(let x=2;x<W-2;x++){const d=Math.hypot(x-c.x,y-c.y)/refMoon.r;if(d<REG.D0||d>REG.D1)continue;const l=La[y*W+x];if(isFinite(l))all.push(x,y,l)}
  const np=all.length/3;if(np<500)return null;
  const pick=k=>{const st=Math.max(1,Math.floor(np/k)),a=[];for(let i=0;i<np;i+=st)a.push(all[i*3],all[i*3+1],all[i*3+2]);return a};
  const coarse=pick(5000),fine=pick(30000),Rm=movMoon.r*REG.D0;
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
  const W=S.W,H=S.H,P=W*H,out=shF32(P*3),cov=shU8(P),{th,tx,ty,k,c}=reg,ct=Math.cos(th),sn=Math.sin(th);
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
  const save={frames:S.frames,ref:S.ref,moon:{...S.moon},moonInfo:S.moonInfo,hdr:S.hdr,hdrLin:S.hdrLin,prof:S.prof,himmelVor:S.himmelVor,msg:S.msg,viewFrame:S.viewFrame,useSeries:S.useSeries,calib:S.calib,farbv:S.farbv};
  const tpl=save.frames.map(f=>({zoneA:f.zoneA,zoneB:f.zoneB,evc:f.evc}));
  const notes=[];
  try{
  /* innerhalb von try: wirft das Verschieben oder die Fusion, gibt finally die Oberfläche wieder frei */
  await ensureAlignedAsync();
  let refH=null;if(gpuUse()){try{refH=await gpuMerge(false)}catch(e){gpuFail(e)}}
  if(!refH)refH=await mergeFramesAsync(1,false);
  const refRgb=refH.rgb,refE=refH.emax;
    const todo=S.series.map((s,i)=>i).filter(i=>i!==S.cur&&S.series[i].use);
    const runOne=async(i,call)=>{
      const s=S.series[i];
      status(`${s.name}: lesen …`,true);perfMark(`${s.name}: lesen`,{bilder:s.files?s.files.length:0});await tick();
      let fr=s.gen?await s.gen():await decodeFiles(s.files,call,false);
      fr=prepFrames(fr,tpl);
      S.frames=fr;S.ref=Math.floor((fr.length-1)/2);S.useSeries=false;
      applyColor(fr,S.color);
      perfExtra({mpx:+(S.W*S.H*fr.length/1e6).toFixed(2)});
      status(`${s.name}: ausrichten …`,true);perfMark(`${s.name}: ausrichten, Mond`,{mpx:+(S.W*S.H*fr.length/1e6).toFixed(2)});await tick();
      autoAlign();await ensureAlignedAsync();calibrateExposures();
      S.moon={...save.moon,ok:false};
      if(!fitMoon()){s.res=null;notes.push(`${s.name}: Mond nicht gefunden`);return}
      /* Farbversatz einheitlich (v2.29, Standard aus): die atmosphärische Dispersion ändert sich in den 57 s der Totalität
         um ≈ 2 % (≈ 0,04 px), weit unter dem Messrauschen je Serie (0,12–0,3 px); sie wirkt bei weiteren Serien nur in Zone B */
      if(await lensChroma(S.p.farbvEinheitlich?save.farbv:undefined)){await ensureAlignedAsync();calibrateExposures();if(!fitMoon()){s.res=null;notes.push(`${s.name}: Mond nicht gefunden`);return}}
      s.farbv=S.farbv;
      const mm={...S.moon};
      status(`${s.name}: fusionieren …`,true);perfMark(`${s.name}: fusionieren`,{mpx:+(S.W*S.H*S.frames.length/1e6).toFixed(2),gpu:gpuUse()});await tick();
      let hd=null;if(gpuUse()){try{hd=await gpuMerge(false)}catch(e){gpuFail(e)}}
      if(!hd)hd=await mergeFramesAsync(1,false);
      const ex=exps(),emax=Math.max(...ex);
      /* gleiche Einheit wie die Referenzserie */
      const f0=emax/refE;for(let q=0;q<hd.rgb.length;q++)hd.rgb[q]*=f0;
      status(`${s.name}: an der Korona ausrichten …`,true);perfMark(`${s.name}: registrieren, verschieben`,{mpx:+(S.W*S.H/1e6).toFixed(2)});await tick();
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
    Object.assign(S,{frames:save.frames,ref:save.ref,moon:save.moon,moonInfo:save.moonInfo,hdr:save.hdr,hdrLin:save.hdrLin,prof:save.prof,himmelVor:save.himmelVor,msg:save.msg,viewFrame:save.viewFrame,calib:save.calib,farbv:save.farbv});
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
  let lw=290,rw=300;
  if(free>590){lw=clamp(Math.round(free*0.45),290,440);rw=clamp(Math.round(free-lw),300,460)}
  /* von Hand gezogene Breiten (Griffe an den Leisten, Doppelklick = automatisch) haben Vorrang */
  if(S.side.lw)lw=S.side.lw;if(S.side.rw)rw=S.side.rw;
  for(const id of ['dragL','dragR']){const e=$('#'+id);if(e){e.style.top=top+'px';e.style.bottom=film+'px'}}
  const cur=app.style.getPropertyValue('--lw');
  if(cur!==lw+'px')app.style.setProperty('--lw',lw+'px');
  if(app.style.getPropertyValue('--rw')!==rw+'px')app.style.setProperty('--rw',rw+'px');
}
function initDrag(){
  try{S.side=JSON.parse(localStorage.getItem('ff.side')||'{}')||{}}catch(_){S.side={}}
  const save=()=>{try{localStorage.setItem('ff.side',JSON.stringify(S.side))}catch(_){}};
  for(const [id,key] of [['dragL','lw'],['dragR','rw']]){
    const el=$('#'+id);if(!el)continue;
    el.addEventListener('pointerdown',e=>{
      e.preventDefault();el.setPointerCapture(e.pointerId);
      const mv=ev=>{const v=key==='lw'?ev.clientX:innerWidth-ev.clientX;S.side[key]=clamp(Math.round(v),180,Math.round(innerWidth*0.45));layoutCanvas()};
      const up=()=>{el.removeEventListener('pointermove',mv);el.removeEventListener('pointerup',up);save()};
      el.addEventListener('pointermove',mv);el.addEventListener('pointerup',up);
    });
    el.addEventListener('dblclick',()=>{delete S.side[key];save();layoutCanvas()});
  }
}
/* ---------- Ansicht: Zoom und Verschieben (v2.21) ----------
   Reine Anzeige: ändert nur die CSS-Größe von #wrap und die Scrollposition von #stage, nie die Bilddaten,
   die Entwicklung oder das Histogramm. S.zoom ist 'fit' (Einpassen) oder z = Gerätepixel je Arbeitspixel,
   d. h. 100 % zeigt ein Pixel der Arbeitsauflösung auf genau einem Bildschirmpixel, auch bei Windows-Skalierung
   125 % (devicePixelRatio 1,25: CSS-Größe = z/DPR). RAW-Pixel zeigt das erst die spätere Lupe.
   S.viewC = Bildpunkt (relativ 0…1) in der Bühnenmitte; er bleibt bei Größenänderungen der Bühne erhalten. */
const ZMAX=8;
const zDpr=()=>window.devicePixelRatio||1;
function fitScale(){const st=$('#stage');return Math.min((st.clientWidth-2)/S.W,(st.clientHeight-2)/S.H)}
function layoutCanvas(){
  fitSides();
  if(!S.W)return;
  /* neue Arbeitsauflösung/andere Bildgröße: Zoom so umrechnen, dass derselbe Ausschnitt sichtbar bleibt */
  if(S.zoomW&&S.zoomW!==S.W&&S.zoom!=='fit')S.zoom=clamp(Number(S.zoom)*S.zoomW/S.W,0.05,ZMAX);
  S.zoomW=S.W;
  const d=S.zoom==='fit'?fitScale():Number(S.zoom)/zDpr();
  S.disp=d;wrap.style.width=Math.round(S.W*d)+'px';wrap.style.height=Math.round(S.H*d)+'px';
  /* ab 2 Gerätepixeln je Arbeitspixel Pixel scharf zeigen statt interpolieren (Overlay bleibt glatt) */
  wrap.classList.toggle('px',d*zDpr()>=2-1e-6);
  if(S.zoom!=='fit'&&S.viewC)applyCenter();
  syncZoomSel();
}
/* Bildpunkt (relativ) in der Bühnenmitte bzw. unter einer Bildschirmposition */
function relAt(x,y){const rc=wrap.getBoundingClientRect();return [(x-rc.left)/rc.width,(y-rc.top)/rc.height]}
function stageMid(){const st=$('#stage'),sr=st.getBoundingClientRect();return [sr.left+st.clientLeft+st.clientWidth/2,sr.top+st.clientTop+st.clientHeight/2]}
function applyCenter(){
  const st=$('#stage'),rc=wrap.getBoundingClientRect(),[mx,my]=stageMid();
  st.scrollLeft+=rc.left+S.viewC[0]*rc.width-mx;st.scrollTop+=rc.top+S.viewC[1]*rc.height-my;
  S.progScroll=[st.scrollLeft,st.scrollTop];
}
/* Zoom setzen; der Bildpunkt unter (ax,ay) bleibt an seiner Bildschirmstelle (Standard: Bühnenmitte) */
function setZoom(z,ax,ay,snap){
  if(!S.W)return;
  if(ax==null)[ax,ay]=stageMid();
  const [u,v]=relAt(ax,ay),[mx,my]=stageMid();
  /* snap (Mausrad): Rauszoomen endet bei Einpassen; Auswahlliste/Doppelklick setzen den Wert exakt */
  if(z!=='fit'){z=clamp(z,0.05,ZMAX);if(snap&&z<=fitScale()*zDpr()*1.0001)z='fit'}
  S.zoom=z;
  if(z==='fit')S.viewC=null;
  else{const d=z/zDpr();S.viewC=[u-(ax-mx)/(S.W*d),v-(ay-my)/(S.H*d)]}
  layoutCanvas();drawOverlay();
}
function syncZoomSel(){
  const sel=$('#zoom');if(!sel)return;
  const v=S.zoom==='fit'?'fit':String(Math.round(Number(S.zoom)*1000)/1000);
  let o=[...sel.options].find(o=>o.value===v);
  const cu=$('#zcust');
  if(!o){cu.value=v;cu.textContent=Math.round(Number(S.zoom)*100)+' %';cu.hidden=false;o=cu}
  else if(o!==cu)cu.hidden=true;
  sel.value=o.value;
}
function rampFrame(i,sc){
  const f=S.frames[i],w=Math.ceil(S.W/sc),h=Math.ceil(S.H/sc),ex=exps(),inv=Math.max(...ex)/ex[i],out=new Float32Array(w*h*3),al=f.al,valid=new Uint8Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=((y*sc)*S.W+x*sc)*ST,o=(y*w+x)*3;out[o]=al[p]*inv;out[o+1]=al[p+1]*inv;out[o+2]=al[p+2]*inv;
    const yl=lumAt(al,p);valid[y*w+x]=(al[p+3]>0.5&&yl>S.p.lo*1.5&&al[p+4]<S.p.hi*0.95)?1:0}
  return {w,h,rgb:out,valid};
}
function resultRGBA(){const hd=S.hdr;return toneRGB(hd.rgb,hd.w,hd.h,hd.s,8,{struktur:strukturKarte(hd)})}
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
    const pm=S.protMask;
    if(v==='result'&&$('#protshow').checked&&pm&&pm.w===hd.w&&pm.h===hd.h){/* Schutzmaske cyan einblenden */
      for(let i=0;i<hd.w*hd.h;i++){const a=pm.m[i]*0.7;if(a>0){const q=i*4;rgba[q]*=1-a;rgba[q+1]=rgba[q+1]*(1-a)+255*a;rgba[q+2]=rgba[q+2]*(1-a)+255*a}}
    }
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
  drawHist(rgba,hd.w,hd.h,hd.s);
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
  /* Rang: merge (Fusion + Filter + Entwicklung) > filter (Filter + Entwicklung) > tone */
  const rank={tone:0,filter:1,merge:2};
  if(job){if(rank[job.kind]>rank[kind])kind=job.kind;scale=Math.min(job.scale,scale)}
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
      perfMark(`Fusion (${gpuUse()?'GPU, sonst CPU':'CPU'}${S.useSeries?', Serien '+COMBN[S.combMode]:''})`,{mpx:+(S.W*S.H*S.frames.length/1e6).toFixed(2)});
      if(gpuUse()){try{hd=await gpuMerge(true)}catch(e){gpuFail(e);hd=null}}
      if(hd){await setHDRAsync(hd);S.lastMs=Math.round(performance.now()-t0);S.lastDev='GPU'}
      else{await doMergeAsync(gpuUse()?1:j.scale);S.lastDev='CPU'}
      if(S.needAuto){autoEV();S.needAuto=false}
    }else if(j.kind==='filter'&&S.hdrLin){
      $('#busy').hidden=false;await tick();
      S.hdr=await koronaFilterAsync(S.hdrLin);computeProfile();
    }
    const t1=performance.now();
    perfMark('Entwicklung + Anzeige');
    await renderAsync();
    S.toneMs=Math.round(performance.now()-t1);
    perfEnd();
    $('#busy').hidden=!S.busy;if(!S.busy)headIdle();
    $('#status').classList.remove('warn');
    if(!S.busy){$('#status').textContent=$('#status').title=S.msg||'Bereit.';updateInfo()}
  }catch(e){console.error(e);status('Fehler: '+e.message,false);$('#status').classList.add('warn')}
  finally{running=false}
  if(job&&!sched){sched=true;requestAnimationFrame(runJob)}
}
/* Meldung im Info-Feld; während einer Rechnung zusätzlich in der Kopfzeile, mit Fortschrittsbalken (frac 0…1, sonst unbestimmt) */
/* Histogramm der angezeigten 8-Bit-Werte je Kanal (R, G, B), Anzahl logarithmisch, ohne Mondscheibe (bis 1,02 R).
   Darunter der Anteil der Pixel mit Helligkeit 0 (Schwarz geklippt) und mit einem Kanal bei 255 (Weiß geklippt). */
function drawHist(rgba,w,h,sc){
  const c=$('#histo');if(!c)return;
  const H=[new Float64Array(256),new Float64Array(256),new Float64Array(256)],md=moonMetric(sc),R=S.moon.r/sc*1.02;
  let n=0,lo=0,hi=0;
  for(let y=0;y<h;y+=2)for(let x=0;x<w;x+=2){
    if(S.moon.ok&&md(x,y)<R)continue;
    const q=(y*w+x)*4,r=rgba[q],g=rgba[q+1],b=rgba[q+2];H[0][r]++;H[1][g]++;H[2][b]++;n++;
    if(r===0&&g===0&&b===0)lo++;if(r===255||g===255||b===255)hi++;
  }
  const W=c.width,Hh=c.height,ctx=c.getContext('2d');ctx.clearRect(0,0,W,Hh);if(!n)return;
  let mx=1;for(const a of H)for(let i=1;i<255;i++)mx=Math.max(mx,a[i]);const lm=Math.log1p(mx);
  ctx.globalCompositeOperation='lighter';
  ['#c0392b','#27ae60','#2e6fd8'].forEach((col,k)=>{ctx.fillStyle=col;for(let i=0;i<256;i++){const v=Math.min(1,Math.log1p(H[k][i])/lm)*Hh;ctx.fillRect(i*W/256,Hh-v,W/256+0.5,v)}});
  ctx.globalCompositeOperation='source-over';
  const pc=v=>(100*v/n).toFixed(v/n<0.001?2:1);
  $('#histinfo').textContent=`Schwarz ${pc(lo)} % · Weiß ${pc(hi)} %`;
  $('#histinfo').classList.toggle('warn',hi/n>0.005);
}
function status(m,busy,frac){
  $('#status').textContent=m;$('#status').title=m;$('#busy').hidden=!busy;
  const t=$('#htext'),pg=$('#hprog');if(!t)return;
  t.textContent=busy?m:'';t.title=busy?m:'';pg.hidden=!busy;
  if(busy){if(frac==null)pg.removeAttribute('value');else pg.value=clamp(frac,0,1)}
}
/* Info-Feld unten links: feste Zeilen */
function updateInfo(){
  const set=(id,v)=>{const e=$('#i_'+id);if(e){e.textContent=v;e.title=v}};
  const n=S.frames.length,ns=S.series.length;
  set('img',n?`${n} Bilder${ns>1?` · Serie ${S.cur+1} von ${ns}`:''}`:'–');
  set('size',S.W?`${S.W}×${S.H} px${S.srcW&&S.srcW!==S.W?` (Quelle ${S.srcW}×${S.srcH})`:''}`:'–');
  set('dev',gpuUse()?`GPU · ${GPU.name}`:`CPU · ${poolSize()} Threads${GPU.err?' (GPU: '+GPU.err+')':''}`);
  set('time',S.lastMs?`${S.lastMs} ms (${S.lastDev||'CPU'})`:'–');set('tone',S.toneMs?`${S.toneMs} ms`:'–');
  set('load',S.decodeMs?`RAW ${S.decodeMs} ms${NATIV.ok&&NATIV.geprueft?' (nativ)':''}${S.alignMs?` · Verschieben ${S.alignMs} ms`:''}`:(S.alignMs?`Verschieben ${S.alignMs} ms`:'–')+(S.hotN?` · ${S.hotN} Hot-Pixel`:''));
  const mi=S.moonInfo;set('moon',mi?mi.pos:'–');set('limb',mi?mi.how:'–');set('ell',mi?mi.ell:'–');
  const used=S.series.filter(x=>x.use&&x.res).length;
  set('ser',ns>1?(S.useSeries?`${1+used} von ${ns} kombiniert (${COMBN[S.combMode]||'Mittelwert'})`:`${ns} Serien, nicht kombiniert`):'–');
  /* Zeile über „Export (volle Auflösung)“: dieselbe Auswahl wie im Skript (bearbeitete Serie + verwendete gerechnete Serien, nur wenn kombiniert) */
  const cs=S.series[S.cur],nm=s=>`${s.name} (${s.files?s.files.length:S.frames.length} Bilder)`,vw=$('#vollwas');
  if(vw)vw.textContent=!n?'':ns<2?`Exportiert: ${n} Bilder`:S.useSeries?`Exportiert: ${1+used} Serien kombiniert (${COMBN[S.combMode]||'Mittelwert'}): `+S.series.filter((s,i)=>i===S.cur||(s.use&&s.res)).map(nm).join(', '):`Exportiert: nur ${nm(cs)}, nicht kombiniert`;
  set('wb',!S.color?'–':(S.frames.some(f=>f.color)?{ref:'wie Referenzbild',day:'Tageslicht',each:'pro Bild'}[S.p.wbMode]:'keine RAW-Farbdaten'));
}
function setBusy(b){S.busy=b;document.querySelectorAll('aside button, #ftable button').forEach(x=>x.disabled=b);$('#busy').hidden=!b;if(!b)headIdle()}
/* Kopfzeile leeren, sobald nichts mehr rechnet (bis v2.14 blieb die letzte Meldung mit Balken stehen) */
function headIdle(){const t=$('#htext'),pg=$('#hprog');if(t){t.textContent='';t.title='';pg.hidden=true}}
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
  if(await lensChroma()){
    status('Farbversatz korrigiert, neu ausrichten …',true);await tick();
    await ensureAlignedAsync();calibrateExposures();fitMoon();
  }
  if(S.series[S.cur])S.series[S.cur].farbv=S.farbv;
  $('#objinfo').textContent=lensInfoText();
  if(S.moon.ok&&S.p.alignMode==='annulus'){autoAlign();ensureAligned();calibrateExposures();fitMoon()}
  /* Regler bleiben beim Laden unverändert (bis v2.18 wurden d0/d1 zurückgesetzt). Bildbezogenes aus einem vorher
     geladenen JSON gilt auch für neu geladene Bilder. */
  if(S.json){const t=jsonBilder(S.json);if(S.frames.some(f=>f.dirty)){await ensureAlignedAsync();calibrateExposures()}S.msg='JSON '+S.json.__name+': '+t}
  setupGeoSliders();syncSliders();renderTable();renderSeries();
  $('#wbinfo').textContent=S.color?'Weißabgleich: '+S.color.src:'';
  /* Auto-Belichtung nur ohne JSON und solange EV auf dem Standard steht */
  S.needAuto=!S.json&&S.p.ev===DEFP.ev;S.lastMs=0;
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
/* Pool-Größe (v2.34): Threads − 2, höchstens 12 (QA); bis v2.33 höchstens 8. Dazu kommen beim Dekodieren bis zu 6 LibRaw-Worker. */
function poolSize(){return Math.max(1,Math.min(12,(navigator.hardwareConcurrency||4)-2))}
/* Die Worker bekommen den Quelltext derselben Funktionen wie der Hauptthread (fn.toString()); dieselbe JS-Engine rechnet
   dort Ausdruck für Ausdruck gleich, das Ergebnis ist bitgleich (Test tests/tool_tempo.js). Aufträge:
   warp (ensureAligned), prep (hotPixels → resampleTo → lensVignette direkt nach dem Dekodieren), chroma (chromaWarp).
   lensVignette und chromaWarp lesen S.W/S.H: im Worker ein kleines S je Auftrag. */
function poolInit(){
  if(POOL.ws.length)return true;
  try{
    const src=`const S={W:0,H:0};const ST=${ST};const HOT=${JSON.stringify(HOT)};const clamp=${clamp.toString()};const tcaScale=${tcaScale.toString()};
${warpFrame.toString()}
${hotPixels.toString()}
${resampleTo.toString()}
${lensVignette.toString()}
${chromaWarp.toString()}
const sstep=${sstep.toString()};const Yof=${Yof.toString()};const KAPPA_CN=${JSON.stringify(KAPPA_CN)};
${metricOf.toString()}
${mergeBand.toString()}
${medianN.toString()}
${kappaGather.toString()}
${kappaSigmaRows.toString()}
${kappaBoxRows.toString()}
${kappaBoxCols.toString()}
${kappaApplyRows.toString()}
${kfNRGFEval.toString()}
onmessage=e=>{const d=e.data;
  if(d.op==='kfEval'){kfNRGFEval(d.kf,d.rr,d.th,d.m,d.s,d.a,d.b);postMessage({id:d.id});return}
  if(d.op==='merge'){mergeBand(d.c,d.y0,d.y1);postMessage({id:d.id});return}
  if(d.op==='kSigma'){kappaSigmaRows(d.c,d.offs,d.sraw,d.a,d.b);postMessage({id:d.id});return}
  if(d.op==='kBoxR'){kappaBoxRows(d.sraw,d.n2,d.d2,d.w,d.r,d.a,d.b);postMessage({id:d.id});return}
  if(d.op==='kBoxC'){kappaBoxCols(d.n2,d.d2,d.sig,d.w,d.h,d.r,d.a,d.b);postMessage({id:d.id});return}
  if(d.op==='kApply'){const ns=d.c.comb.length+1,rej=new Float64Array(ns),tot=new Float64Array(ns);kappaApplyRows(d.c,d.offs,d.sig,d.a,d.b,rej,tot);postMessage({id:d.id,rej,tot});return}
  if(d.op==='prep'){S.W=d.W;S.H=d.H;const hot=d.hot?hotPixels(d.src):0;const rs=resampleTo(d.src,d.W,d.H);if(d.L)lensVignette(rs.cam,d.L);
    postMessage({id:d.id,hot,cam:rs.cam,clip:rs.clip,mx:rs.mx},[rs.cam.buffer,rs.clip.buffer,rs.mx.buffer]);return}
  if(d.op==='chroma'){S.W=d.W;S.H=d.H;chromaWarp(d.cam,d.L,d.disp,d.tca);postMessage({id:d.id,cam:d.cam},[d.cam.buffer]);return}
  const out=d.out||new Float32Array(d.W*d.H*d.ST);warpFrame(d.rgb,d.clip,d.mx,d.W,d.H,d.dx,d.dy,out,d.ST);postMessage({id:d.id,out},d.out?[]:[out.buffer])};`;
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
      /* Ergebnis direkt in gemeinsamen Speicher (v2.37), damit die Fusion im Pool es ohne Kopie lesen kann */
      const out=SAB_OK?shF32(W*H*ST):undefined;
      return poolRun({id:f.id,rgb,clip,mx,W,H,dx,dy,ST,out},[rgb.buffer,clip.buffer,mx.buffer]).then(r=>({f,out:r.out,dx,dy}));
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
  iq:f32,useGain:u32,skyR:f32,skyG:f32,
  skyB:f32,knie:u32,knieK:f32,knieW:f32,
  ks:f32,ias:f32,ig:f32,st:u32,
  sx0:u32,sy0:u32,sbw:u32,sbh:u32 };
@group(0) @binding(0) var<uniform> t:T;
@group(0) @binding(1) var<storage,read> hdr:array<f32>;
@group(0) @binding(2) var<storage,read> lut:array<f32>;
@group(0) @binding(3) var<storage,read> gl:array<f32>;
@group(0) @binding(4) var<storage,read_write> outP:array<u32>;
@group(0) @binding(5) var<storage,read> lfS:array<f32>;
@compute @workgroup_size(16,16)
fn main(@builtin(global_invocation_id) g:vec3<u32>){
  if(g.x>=t.W||g.y>=t.H){return;}
  let o=g.y*t.W+g.x; let x=f32(g.x); let y=f32(g.y);
  var gain=t.G;
  if(t.useGain==1u){ let q=clamp(length(vec2<f32>(x-t.scx,y-t.scy))*t.ibw-0.5,0.0,f32(t.glN)); let b=u32(q); let u=q-f32(b); gain*=gl[b]*(1.0-u)+gl[min(t.glN,b+1u)]*u; }
  let c=(vec3<f32>(hdr[o*3u],hdr[o*3u+1u],hdr[o*3u+2u])-vec3<f32>(t.skyR,t.skyG,t.skyB))*gain;
  let Y=0.2126*c.r+0.7152*c.g+0.0722*c.b-t.bp;
  var f=0.0;
  if(Y>0.0){ let tt=sqrt(Y/8.0); if(tt>=1.0){ if(t.knie==1u){ var v=Y; if(t.ias>0.0){v=asinh(t.ks*Y)*t.ias;} f=pow(max(v,0.0),t.ig); } else {f=lut[4096];} } else { let q=tt*4096.0; let i=u32(q); let u=q-f32(i); f=lut[i]*(1.0-u)+lut[i+1u]*u; } }
  var o2=vec3<f32>(f);
  let Y0=Y+t.bp;
  if(Y0>1e-20){ if(t.sat==1.0){ o2=f*c/Y0; } else { o2=f*pow(max(c,vec3<f32>(0.0))/Y0,vec3<f32>(t.sat)); } }
  if(t.knie==1u){ let m=max(o2.r,max(o2.g,o2.b)); let k=t.knieK; if(m>k){ let cc=(1.0-k)*(t.knieW-k)/(t.knieW-1.0); let fm=min(k+(m-k)/(1.0+(m-k)/cc),1.0); o2*=fm/m; } }
  if(t.st==1u&&g.x>=t.sx0&&g.y>=t.sy0&&g.x<t.sx0+t.sbw&&g.y<t.sy0+t.sbh){ let e=lfS[(g.y-t.sy0)*t.sbw+(g.x-t.sx0)];
    if(e!=0.0){ o2*=exp(e); let m=max(o2.r,max(o2.g,o2.b)); if(m>1.0){o2/=m;} } }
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
    const tL=dev.createBindGroupLayout({entries:[buf(0,'uniform'),buf(1,'read-only-storage'),buf(2,'read-only-storage'),buf(3,'read-only-storage'),buf(4,'storage'),buf(5,'read-only-storage')]});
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
  /* Kappa-Sigma braucht die σ-Karte aus einem zweiten Durchgang: nur auf der CPU (mergeFrames) */
  if(comb.length>8||(comb.length&&S.combMode==='kappa'))return null;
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
  const p=S.p,lut=toneLUT(p);
  const gl=gainLUT(),pr=S.prof,sn=sunC(),M=S.moon,q=M.q||1,ph=(M.phi||0)*Math.PI/180,R=M.r/sc;
  const ab=new ArrayBuffer(128),u=new Uint32Array(ab),f=new Float32Array(ab);
  u[0]=w;u[1]=h;u[2]=gl?gl.length-1:0;u[3]=$('#black').checked?1:0;
  f[4]=Math.pow(2,p.ev);f[5]=p.bp;f[6]=p.sat;f[7]=pr?1/pr.bw:0;
  f[8]=sn.x/sc;f[9]=sn.y/sc;f[10]=M.cx/sc;f[11]=M.cy/sc;f[12]=R;f[13]=R-1/sc;f[14]=Math.cos(ph);f[15]=Math.sin(ph);f[16]=1/q;u[17]=gl?1:0;{const sk=skyRGB();f[18]=sk[0];f[19]=sk[1];f[20]=sk[2]}u[21]=p.knie?1:0;f[22]=p.knieK;f[23]=p.knieW;f[24]=p.ks;f[25]=p.ks>0.001?1/Math.asinh(p.ks):0;f[26]=1/p.gam;
  /* Protuberanzen-Struktur: ln-Faktor auf der CPU (Karte zwischengespeichert), GPU wendet ihn nur an */
  const SC=strukturKarte(hd),lfA=SC?strukturLF(SC):null;u[27]=lfA?1:0;if(SC){u[28]=SC.x0;u[29]=SC.y0;u[30]=SC.bw;u[31]=SC.bh}
  const ub=dev.createBuffer({size:128,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(ub,0,ab);
  let sb=GPU.dummy;if(lfA){sb=dev.createBuffer({size:Math.max(16,lfA.byteLength),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(sb,0,lfA)}
  const lb=dev.createBuffer({size:lut.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(lb,0,lut);
  let gb=GPU.dummy;if(gl){gb=dev.createBuffer({size:Math.max(16,gl.byteLength),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(gb,0,gl)}
  const ob=dev.createBuffer({size:P*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  const bg=dev.createBindGroup({layout:GPU.tL,entries:[{binding:0,resource:{buffer:ub}},{binding:1,resource:{buffer:GPU.hdrBuf,size:P*12}},{binding:2,resource:{buffer:lb}},{binding:3,resource:{buffer:gb}},{binding:4,resource:{buffer:ob}},{binding:5,resource:{buffer:sb}}]});
  const ce=dev.createCommandEncoder(),pass=ce.beginComputePass();pass.setPipeline(GPU.tonePL);pass.setBindGroup(0,bg);pass.dispatchWorkgroups(Math.ceil(w/16),Math.ceil(h/16));pass.end();
  dev.queue.submit([ce.finish()]);
  const out=await gpuRead(ob,P*4);
  ub.destroy();lb.destroy();ob.destroy();if(gb!==GPU.dummy)gb.destroy();if(sb!==GPU.dummy)sb.destroy();
  return new Uint8ClampedArray(out);
}

/* ---------- Oberfläche ---------- */
/* Regler. fs = Schrittweite in der Anzeigeeinheit (Zahlenfeld und Schieber), so fein, dass ein Schritt das Ergebnis
   gerade messbar ändert: Geometrie 0,01 px (bilineare/bikubische Abtastung ist subpixel-stetig), Helligkeit 0,01 EV
   (0,7 % ≈ 1 Stufe im 8-Bit-Mittelton), Schwellen 0,01 % des Weißpunkts (≈ 6 von 65535 Rohwerten), Zonenränder
   0,005 R (≈ 0,4 px bei R = 86 px), Faktoren 0,01, Schwarzpunkt 0,0005 (≈ 0,25 Stufen 8 Bit, ≈ 64 Stufen 16 Bit).
   Anzeige = o + m · Wert (z. B. Anteil → %), Standard o = 0, m = 1. log: Schieber logarithmisch.
   Bereiche (v2.33): so gewählt, dass Christians Werte vom 13.12.2026 etwa im mittleren Drittel liegen, Grenzen physikalisch
   begründet: lo 0,01 % ≈ 1,6 DN von 16383 (Leserauschen), > 1 % verwirft kurze Belichtungen zu früh (log., Wert 0,1 %);
   hi < 80 % (Blende ab 65 %) wirft gute Daten weg; d0 ≤ 0,09 R / d1 ≤ 0,4 R: Zone A nur am Rand, die Mittelung beginnt
   in der inneren Korona; bp > 0,15 schwärzt fast das ganze Bild (0,07 ≈ 37 %); FNRGF-Ordnung ≤ 28: 2K + 1 = 57 Koeffizienten
   ≤ 90 % von 64 Sektoren (ab dort alle Ordnungen eingeblendet); Prot.-Luft ≤ 1,2 (≈ 1,7 EV, mehr als der Strukturhub).
   Werte außerhalb aus älteren JSON werden beim Laden übernommen und gemeldet (außer grenze: dort begrenzt wie die Rechnung). */
const SPECS={
 align:[{k:'search',l:'Suchradius',min:4,max:80,fs:1,u:'px'}],
 moon:[{k:'cx',l:'Mitte x',min:0,max:1000,fs:0.01,geo:1,u:'px'},{k:'cy',l:'Mitte y',min:0,max:1000,fs:0.01,geo:1,u:'px'},{k:'r',l:'Radius',min:10,max:500,fs:0.01,geo:1,u:'px'},{k:'q',l:'Abplattung',min:0.95,max:1,fs:0.01,o:100,m:-100,geo:1,u:'%'},{k:'phi',l:'Achswinkel',min:-90,max:90,fs:0.1,geo:1,u:'°'},
   {k:'sdx',l:'Sonnenmitte Δx',min:-30,max:30,fs:0.01,sun:'dx',u:'px',tone:1},{k:'sdy',l:'Sonnenmitte Δy',min:-30,max:30,fs:0.01,sun:'dy',u:'px',tone:1}],
 filter:[{k:'filterStaerke',l:'Filter-Stärke',min:0,max:1,fs:0.01,filt:1},{k:'filterOrdnung',l:'FNRGF-Ordnung',min:1,max:28,fs:1,filt:1},{k:'filterDetail',l:'Hochpass-Detail',min:0.5,max:4,fs:0.01,filt:1}],
 merge:[{k:'lo',l:'Schwarzschwelle',min:0.0001,max:0.01,fs:0.01,m:100,u:'%',log:1,raster:0.0001},{k:'hi',l:'Sättigungsgrenze',min:0.8,max:1,fs:0.01,m:100,u:'%'},{k:'k',l:'Gewicht lang',min:0,max:2,fs:0.01},{k:'d0',l:'Übergang ab',min:0,max:0.09,fs:0.001,u:'R'},{k:'d1',l:'Übergang bis',min:0.02,max:0.4,fs:0.001,u:'R'},{k:'serienKappa',l:'Kappa (Serien)',min:2,max:5,fs:0.1,u:'σ'}],
 tone:[{k:'ev',l:'Belichtung',min:-20,max:10,fs:0.01,u:'EV',tone:1},{k:'himmel',l:'Himmel abziehen',min:0,max:1.5,fs:0.01,tone:1},{k:'alpha',l:'Radialausgleich',min:0,max:1.5,fs:0.01,tone:1},{k:'ks',l:'Kompression',min:0.1,max:1000,fs:0.1,log:1,tone:1},{k:'gam',l:'Gamma',min:0.3,max:1.5,fs:0.01,tone:1},{k:'bp',l:'Schwarzpunkt',min:0,max:0.15,fs:0.0005,tone:1},{k:'sat',l:'Farbsättigung',min:0,max:2.5,fs:0.01,tone:1},{k:'knieK',l:'Knie ab',min:0.8,max:0.98,fs:0.01,tone:1,grenze:1},{k:'knieW',l:'Knie Weißpunkt',min:4,max:30,fs:0.1,tone:1,grenze:1},{k:'strukturA',l:'Prot.-Struktur',min:0,max:2,fs:0.01,tone:1,grenze:1},{k:'strukturLuft',l:'Prot.-Luft',min:0,max:1.2,fs:0.01,tone:1,grenze:1}]
};
const sliders={};
/* Zonenübergang: beim Einstellen bleibt d1 ≥ d0 + 0,005 R. Bei d1 ≤ d0 wäre der Übergang eine harte Stufe bei d0
   (sstep liefert innen 0, außen 1). Aus JSON geladene Werte bleiben unverändert (applyJSON meldet nur). */
const ZONE_MIN=0.005;
function zoneGrenze(k,v){
  if(k==='d0'&&v>S.p.d1-ZONE_MIN)return Math.max(0,+(S.p.d1-ZONE_MIN).toFixed(6));
  if(k==='d1'&&v<S.p.d0+ZONE_MIN)return +(S.p.d0+ZONE_MIN).toFixed(6);
  return v;
}
function buildSliders(){
  for(const grp of Object.keys(SPECS)){
    const host=$('#sl-'+grp);host.innerHTML='';
    for(const sp of SPECS[grp]){
      const wrapEl=document.createElement('div');wrapEl.className='sl';
      const id='s_'+sp.k,o=sp.o||0,m=sp.m||1,dec=Math.max(0,Math.ceil(-Math.log10(sp.fs)-1e-9));
      wrapEl.innerHTML=`<div class="top"><label for="${id}">${sp.l}</label><input type="number" class="num" id="n_${id}" step="${sp.fs}" aria-label="${sp.l}"><span class="unit">${sp.u||''}</span></div><input type="range" id="${id}">`;
      host.appendChild(wrapEl);
      const inp=wrapEl.querySelector('input[type=range]'),num=wrapEl.querySelector('.num');
      inp.step=sp.log?'any':sp.fs/Math.abs(m);
      const toS=v=>sp.log?Math.log10(v):v,fromS=s=>sp.log?Math.pow(10,s):Number(s);
      inp.min=toS(sp.min);inp.max=toS(sp.max);
      sliders[sp.k]={inp,out:num,sp,toS,fromS};
      const get=()=>sp.sun?S.sun[sp.sun]:sp.geo?S.moon[sp.k]:S.p[sp.k];
      const set=v=>{if(sp.sun)S.sun[sp.sun]=v;else if(sp.geo){S.moon[sp.k]=v;S.moon.ok=true}else S.p[sp.k]=zoneGrenze(sp.k,v)};
      const show=()=>{num.value=(o+m*get()).toFixed(dec)};
      sliders[sp.k].sync=()=>{inp.value=toS(get());show()};
      const changed=final=>{show();
        if(sp.sun){if(S.p.filterArt!=='aus')request('filter',1);else{if(S.hdr)computeProfile();request('tone',1)}}
        else if(sp.filt||(sp.k==='himmel'&&S.p.himmelVorFilter)){if(S.p.filterArt!=='aus')request('filter',1);else request('tone',1)}
        else if(sp.tone)request('tone',1);
        else if(grp==='align'){}
        else request('merge',final?1:2)};
      /* Log-Schieber mit Raster (lo): Wert auf die Schrittweite runden, damit Zahlenfeld und gespeicherter Wert gleich sind */
      const ras=v=>sp.raster?+clamp(Math.round(v/sp.raster)*sp.raster,sp.min,sp.max).toFixed(dec+2):v;
      const upd=final=>{const v=ras(fromS(inp.value));set(v);if(get()!==v)inp.value=toS(get());changed(final)};
      if(!sp.geo){const def=get();const lb=wrapEl.querySelector('label');lb.title='Doppelklick: Standardwert';lb.addEventListener('dblclick',()=>{inp.value=toS(def);upd(true);histPush(sp.l+' zurückgesetzt')})}
      inp.addEventListener('input',()=>upd(false));
      inp.addEventListener('change',()=>upd(true));
      /* Zahleneingabe: Anzeigeeinheit → Wert, auf den aktuellen Schieberbereich begrenzt (Mondgeometrie: Bildgröße) */
      num.addEventListener('change',()=>{
        const d=parseFloat(String(num.value).replace(',','.'));if(!isFinite(d)){show();return}
        const lo=fromS(+inp.min),hi=fromS(+inp.max);
        set(clamp((d-o)/m,Math.min(lo,hi),Math.max(lo,hi)));inp.value=toS(get());changed(true);histPush(sp.l+': '+num.value+(sp.u?' '+sp.u:''));
      });
      sliders[sp.k].sync();
    }
  }
}
/* ---------- Handbuch ---------- */
/* Beschreibung je Regler: [Bedeutung, Wirkung und typische Werte]. Standard, Bereich und Schritt kommen aus SPECS/DEFP. */
const HELPP={
 ev:['Helligkeit der Entwicklung in Blendenstufen.','+1 EV verdoppelt. Auto-Belichtung setzt die innere Korona auf 0,12 linear; danach meist ±1 EV.'],
 himmel:['Anteil des gemessenen Himmels (je Kanal, dunkelster Profilring ab 2 R), der vor dem Radialausgleich abgezogen wird.','1 = Hintergrund schwarz. 0 = wie bis v2.11 (grauer Hintergrund). > 1 schneidet schwache äußere Korona ab. Mit „Himmel vor dem Filter“ am ungefilterten Bild gemessen und vor dem Filter abgezogen (gleicher Wert zieht dort weniger ab).'],
 alpha:['Radialausgleich: hebt die Korona abhängig vom Abstand zur Sonne an (Bezug 1,25 R).','0 = natürlicher Abfall (außen sehr dunkel), 1 = Profil ganz flach. 0,5–0,9 typisch. Begrenzt auf ×300 und auf die Himmelshelligkeit.'],
 ks:['Stärke der asinh-Kompression (Lichter weich, Schatten angehoben).','Größer = mehr Dynamik sichtbar, flacher. 5–50 typisch; 0,1 ≈ linear.'],
 gam:['Gamma nach der Kompression.','> 1 hellt Schatten auf, < 1 dunkelt sie ab (kann schwache Korona schwarz drücken). Bereich 0,3–1,5 (bis v2.16: 0,8–3), typisch 0,6–1.'],
 bp:['Schwarzpunkt nach dem Radialausgleich, in linearen Einheiten.','Schneidet alles darunter ab. Mit „Himmel abziehen“ meist 0–0,01; große Werte machen den Übergang zum Hintergrund hart.'],
 knieK:['Lichter-Knie (Schalter „Lichter-Knie“): Einsatzpunkt im hellsten Kanal, darunter bleibt alles unverändert.','Darüber werden die drei Kanäle gemeinsam gestaucht (Farbton bleibt), bis zum Weißpunkt. 0,9 = Korona praktisch unverändert; kleiner = mehr Raum für Protuberanzen, hellt aber den hellen Koronarand etwas ab. Standard in neuen Sitzungen: an; ältere JSON: aus.'],
 knieW:['Lichter-Knie: Wert des hellsten Kanals (fortgesetzte Tonkurve), der genau Weiß wird.','Fest, nicht das Bildmaximum: Vorschau = Export. Protuberanzen erreichen bei ks 7, γ 0,65, Sättigung 1,2 ≈ 7–13; darüber wird farbtonerhaltend begrenzt. Im PNG (8 Bit) liegen 0,9–1 auf ≈ 25 Stufen (Bänder möglich), zur Weiterbearbeitung TIFF 16 nehmen.'],
 strukturA:['Protuberanzen-Struktur (Schalter „Prot.-Struktur“): Stärke der Innenstruktur der Protuberanzen, nur Helligkeit, Farbton bleibt. Wirkt nur mit „Lichter-Knie“.','Wirkt in der roten Maske (R/G > 3,25 bis 1,5 R), um 0,014 R verkleinert und weich ausgeblendet, nach dem Lichter-Knie. 1 = Rohstruktur (≈ 0,6 EV sichtbar), > 1,5 fleckig. Um den Kern bleibt ein heller Rand von ≈ 0,014 R (gewollt: dort entstünde sonst ein dunkler Umriss). Kleine Protuberanzen (schmaler als ≈ 0,03 R) bekommen nur das Knie. σ = 0,007 R: in 1400 px unter 1 Arbeitspixel, aussagekräftig erst ab RAW halbe Größe. Standard in neuen Sitzungen: an; ältere JSON: aus.'],
 strukturLuft:['Protuberanzen-Struktur: Luft, dunkelt den Kern um diesen Wert (ln) ab.','Ohne Luft liegt die Protuberanz nach dem Knie am Weiß und die Struktur könnte nur abdunkeln. 0,3–0,8 typisch, 0 = keine Abdunklung, bis 1,2 (≈ 1,7 EV).'],
 sat:['Farbsättigung.','1 = gemessene Farbe, 0 = grau. Korona ist fast weiß, Protuberanzen rot.'],
 filterStaerke:['Anteil des Korona-Filters.','0 = aus, 1 = voll. NRGF/FNRGF wirken stark, 0,2–0,5 oft natürlicher.'],
 filterOrdnung:['FNRGF: höchste Fourier-Ordnung der Winkelabhängigkeit.','Größer = feinere Strahlen angepasst und hervorgehoben, aber mehr Rauschen und längere Rechenzeit (28 statt 16 ≈ 1,6×). 6–16 typisch, bis 28 (64 Sektoren je Ring). In Ringen am Bildrand mit wenigen gültigen Sektoren werden die höheren Ordnungen automatisch ausgeblendet.'],
 filterDetail:['Hochpass: Verstärkung der feinen Bänder (σ = 0,015–0,25 R).','1 = unverändert, 2 = doppelt. Mehr hebt Rauschen in der inneren Korona.'],
 lo:['Schwarzschwelle: Pixel eines Bildes darunter zählen kaum (Rauschen).','Höher = kurze Belichtungen tragen außen weniger bei. 0,05–0,5 % typisch; Schieber logarithmisch, 0,01 % ≈ Leserauschen.'],
 hi:['Sättigungsgrenze, gemessen am größten Rohkanal.','Darüber zählt ein Bild nicht mehr (Weichblende 15 Prozentpunkte darunter). 90–95 %; zu hoch = Farbsäume an hellen Rändern.'],
 k:['Gewicht langer Belichtungen ∝ (t/t_max)^k.','1 = optimal bei Photonenrauschen. 0 = alle gleich (mehr Rauschen), 2 = lange stärker.'],
 d0:['Beginn des Übergangs Zone A → B, Abstand vom Mondrand in R.','Innerhalb nur A-Bilder (scharfer Rand, Protuberanzen). Wirkt nur, wenn A und B verschieden sind.'],
 serienKappa:['Nur bei Serien-Kombination „Kappa-Sigma“: Ein Serienwert fliegt raus, wenn er mehr als κ·σ vom Mittel abweicht.','3 = Standard (0,3 % Fehlwürfe bei reinem Rauschen, ≈2 % mehr Rauschen als Mittelwert). Kleiner = strenger, aber mehr Rauschen.'],
 d1:['Ende des Übergangs Zone A → B in R.','Außerhalb nur B-Bilder. Breiterer Übergang = weicher; mit Serien beginnt dort auch die Mittelung.'],
 cx:['Mondmitte x (Arbeitspixel).','Von der Mondsuche gesetzt; von Hand nur bei Fehlschlag.'],cy:['Mondmitte y (Arbeitspixel).','Wie Mitte x.'],
 r:['Mondradius (Arbeitspixel), Einheit aller „R“-Angaben.','Von der Mondsuche.'],
 q:['Abplattung der Mondellipse (1 − kleine/große Achse).','≈ 1,9 % bei 6° Höhe durch Refraktion; 0 bei Sonne hoch.'],
 phi:['Winkel der großen Achse der Ellipse.','Bei waagerecht ausgerichteter Kamera nahe 0°, da die Refraktion senkrecht staucht.'],
 sdx:['Sonnenmitte gegen Mondmitte, x.','Mittelpunkt für Radialausgleich, Profil und Filter. Mond und Sonne sind während der Totalität bis einige Prozent von R versetzt.'],
 sdy:['Sonnenmitte gegen Mondmitte, y.','Wie Δx.'],
 search:['Suchradius der Ausrichtung in Arbeitspixeln.','Muss größer sein als die Drift zwischen den Bildern (ohne Nachführung ≈ 6,6 px/s in voller Auflösung).'],
};
function buildHelp(){
  const host=$('#help-params');if(!host)return;
  const T={tone:'Entwicklung',filter:'Korona-Filter',merge:'Fusion',moon:'Mond',align:'Ausrichtung'};
  const esc=t=>String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;');
  let h='';
  for(const g of Object.keys(T)){
    h+=`<table><colgroup><col style="width:120px"><col style="width:90px"><col style="width:120px"><col style="width:70px"><col></colgroup><thead><tr><th colspan="5">${T[g]}</th></tr><tr><th>Regler</th><th>Standard</th><th>Bereich</th><th>Schritt</th><th>Bedeutung · Wirkung</th></tr></thead><tbody>`;
    for(const sp of SPECS[g]){
      const o=sp.o||0,m=sp.m||1,dec=Math.max(0,Math.ceil(-Math.log10(sp.fs)-1e-9)),u=sp.u?' '+sp.u:'',f=v=>(o+m*v).toFixed(dec);
      const a=f(sp.min),b=f(sp.max),def=sp.geo?'automatisch':sp.sun?'0'+u:f(DEFP[sp.k])+u,d=HELPP[sp.k]||['',''];
      h+=`<tr><td>${esc(sp.l)}</td><td class="n">${def}</td><td class="n">${Math.min(+a,+b)} … ${Math.max(+a,+b)}${u}${sp.log?' (log.)':''}</td><td class="n">${sp.fs}${u}</td><td>${esc(d[0])} ${esc(d[1])}</td></tr>`;
    }
    h+='</tbody></table>';
  }
  host.innerHTML=h;
}
function initHelp(){
  const dlg=$('#helpdlg');if(!dlg)return;
  $('#helpopen').addEventListener('click',()=>{buildHelp();dlg.showModal()});
  $('#helpclose').addEventListener('click',()=>dlg.close());
  dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()});
  $('#helptoc').addEventListener('click',e=>{const a=e.target.closest('a');if(!a)return;e.preventDefault();const t=dlg.querySelector(a.getAttribute('href'));if(t)t.scrollIntoView({block:'start'})});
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
/* Plausibilität einer weiteren Serie (nur Hinweis, nichts wird automatisch abgewählt; Skript: plausi_serie).
   Bildfelddrehung Δt · 2,87°/h, über die 57 s der Totalität also ≈ 0,045°; die Korona ist in 57 s konstant, ein Helligkeitsfaktor
   außerhalb 0,75…1,33 kommt von Durchsicht oder Streulicht (18-Serien-Lauf 13.12.: Serie 18 −0,29°, ×0,51, 60–83 % verworfen). */
const PLAUSI={DREH:0.1,K0:0.75,K1:1.33,KAPPA:0.2};
function plausiSerie(r,ki){
  const g=[];
  if(r&&Math.abs(r.th)>PLAUSI.DREH)g.push(`Drehung ${r.th.toFixed(2)}°`);
  if(r&&(r.k<PLAUSI.K0||r.k>PLAUSI.K1))g.push(`Helligkeit ×${r.k.toFixed(2)}`);
  if(ki&&ki.verworfenAnteil>PLAUSI.KAPPA)g.push(`κσ ${(100*ki.verworfenAnteil).toFixed(0)} % verworfen`);
  return g.join(', ');
}
function renderSeries(){
  const host=$('#serlist');if(!host)return;
  const n=S.series.length;
  $('#fs-series').hidden=n<2;
  if(n<2){host.innerHTML='';return}
  host.innerHTML=S.series.map((s,i)=>{
    const r=s.res&&s.res.reg;
    const gl=s.glare>0.35?` <span class="warn">· Streulicht ×${Math.exp(s.glare).toFixed(1)}</span>`:'';
    /* Kappa-Sigma: Anteil verworfener Werte dieser Serie (über 5 % auffällig) */
    const ki=S.useSeries&&S.combMode==='kappa'&&S.kappaInfo?S.kappaInfo.serien.find(x=>x.name===s.name):null;
    const kv=ki?` · κσ ${(100*ki.verworfenAnteil).toFixed(1)} % verworfen`:'',kw=ki&&ki.verworfenAnteil>0.05?`<span class="warn">${kv}</span>`:kv;
    const pl=i===S.cur?'':plausiSerie(r,ki),pw=pl?` <span class="warn">· auffällig (${pl}), besser abwählen</span>`:'';
    const info=(i===S.cur?'liefert Rand und Protuberanzen':r?`${r.th.toFixed(2)}° · ${r.tx.toFixed(1)}/${r.ty.toFixed(1)} px · ×${r.k.toFixed(2)}`:'noch nicht gerechnet')+kw+gl+pw;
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
$('#zoom').addEventListener('change',e=>{const v=e.target.value;setZoom(v==='fit'?'fit':Number(v))});
/* Mausrad/Trackpad-Pinch über dem Bild zoomt um den Mauszeiger; Rad über den Leisten bleibt unberührt */
$('#stage').addEventListener('wheel',e=>{
  if(!S.W)return;e.preventDefault();
  const dy=e.deltaY*(e.deltaMode===1?33:e.deltaMode===2?400:1);
  const z0=S.zoom==='fit'?fitScale()*zDpr():Number(S.zoom);
  setZoom(z0*Math.pow(1.25,-clamp(dy,-300,300)/100),e.clientX,e.clientY,1);
},{passive:false});
/* Verschieben: Leertaste + Ziehen oder mittlere Maustaste */
{
  const st=$('#stage'),typing=()=>{const t=document.activeElement;return !!t&&t!==document.body&&!st.contains(t)};/* Fokus in Feld, Regler oder Knopf: Leertaste gehört dem Element */
  let space=false,drag=null,moved=false;
  addEventListener('keydown',e=>{if(e.code==='Space'&&!typing()&&S.W){e.preventDefault();if(!space){space=true;st.classList.add('pan')}}});
  addEventListener('keyup',e=>{if(e.code==='Space'){space=false;st.classList.remove('pan')}});
  addEventListener('blur',()=>{space=false;st.classList.remove('pan')});
  st.addEventListener('pointerdown',e=>{
    if(!(e.button===1||(e.button===0&&space)))return;
    e.preventDefault();e.stopPropagation();st.setPointerCapture(e.pointerId);
    drag=[e.clientX,e.clientY,st.scrollLeft,st.scrollTop];moved=false;st.classList.add('panning');
  },true);
  st.addEventListener('pointermove',e=>{if(!drag)return;moved=true;st.scrollLeft=drag[2]-(e.clientX-drag[0]);st.scrollTop=drag[3]-(e.clientY-drag[1])});
  const end=()=>{if(!drag)return;drag=null;st.classList.remove('panning')};
  st.addEventListener('pointerup',end);st.addEventListener('pointercancel',end);
  /* Windows-Autoscroll der mittleren Taste unterdrücken; Klick nach Verschieben nicht als Mond-Klick werten */
  st.addEventListener('mousedown',e=>{if(e.button===1)e.preventDefault()});
  st.addEventListener('click',e=>{if(moved){moved=false;e.stopPropagation();e.preventDefault()}},true);
  st.addEventListener('scroll',()=>{
    const p=S.progScroll;if(p&&Math.abs(p[0]-st.scrollLeft)<1&&Math.abs(p[1]-st.scrollTop)<1)return;
    S.progScroll=null;if(S.zoom!=='fit'&&S.W){const [mx,my]=stageMid();S.viewC=relAt(mx,my)}
  });
  /* Doppelklick: Einpassen ↔ 100 % an der Klickstelle (nicht beim Mond-Anklicken) */
  st.addEventListener('dblclick',e=>{if(S.pick||!S.W||!wrap.contains(e.target))return;setZoom(S.zoom==='fit'?1:'fit',e.clientX,e.clientY)});
}
$('#guides').addEventListener('change',drawOverlay);
$('#black').addEventListener('change',()=>{if(S.p.filterArt!=='aus')request('filter',1);else request('tone',1)});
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
$('#protschutz').addEventListener('change',e=>{S.p.protSchutz=e.target.checked;if(S.p.filterArt!=='aus')request('filter',1);histWhenIdle('Protuberanzen schützen: '+(e.target.checked?'an':'aus'))});
$('#knie').addEventListener('change',e=>{S.p.knie=e.target.checked;request('tone',1);histWhenIdle('Lichter-Knie: '+(e.target.checked?'an':'aus'))});
$('#struktur').addEventListener('change',e=>{S.p.struktur=e.target.checked;request('tone',1);histWhenIdle('Prot.-Struktur: '+(e.target.checked?'an':'aus'))});
$('#himmelvor').addEventListener('change',e=>{S.p.himmelVorFilter=e.target.checked;if(S.p.filterArt!=='aus')request('filter',1);histWhenIdle('Himmel vor dem Filter: '+(e.target.checked?'an':'aus'))});
$('#protshow').addEventListener('change',()=>request('tone',1));
$('#filterart').addEventListener('change',e=>{S.p.filterArt=e.target.value;request('filter',1);histWhenIdle('Korona-Filter: '+e.target.selectedOptions[0].textContent)});
$('#objkorr').addEventListener('change',e=>{S.p.objKorr=e.target.checked;reloadForLens()});
$('#dispkorr').addEventListener('change',e=>{S.p.dispMessen=e.target.checked;reloadForLens()});
/* Nur für den Vollexport (Skript 1.15): Kappa-Entscheidung auf Kastenmitteln ≈ einem Arbeitspixel. Die Vorschau entscheidet
   ohnehin im Arbeitspixel-Maßstab; mit dem Schalter verwirft der Export dasselbe flächige Streulicht wie die Vorschau. */
$('#kappaap').addEventListener('change',e=>{S.p.kappaArbeitspixel=e.target.checked;histWhenIdle('Kappa im Export wie Vorschau: '+(e.target.checked?'an':'aus'))});
$('#farbveinh').addEventListener('change',e=>{S.p.farbvEinheitlich=e.target.checked;
  status(`Farbversatz ${e.target.checked?'der bearbeiteten Serie für alle Serien':'je Serie messen'}: wirkt beim nächsten „Serien berechnen“.`,false);histWhenIdle('Farbversatz einheitlich: '+(e.target.checked?'an':'aus'))});
$('#usegpu').addEventListener('change',e=>{GPU.want=e.target.checked;gpuBadge();request('merge',1)});
gpuInit().then(()=>{gpuBadge();updateInfo();if(gpuUse()&&S.frames.length)request('merge',1)});
nativInit().then(updateInfo);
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
  const hd=fullHDR();if(!hd)return;const rgba=toneRGB(hd.rgb,hd.w,hd.h,1,8,{struktur:strukturKarte(hd)});
  const c=document.createElement('canvas');c.width=hd.w;c.height=hd.h;c.getContext('2d').putImageData(new ImageData(rgba,hd.w,hd.h),0,0);
  c.toBlob(async b=>blobSave(await pngWithText(b,[['Description',asciiJSON(infoJSON('PNG'))],['Software','Finsternis-Fusion '+VERSION]]),'finsternis-fusion.png'),'image/png');
});
$('#exptif').addEventListener('click',()=>{const hd=fullHDR();if(!hd)return;blobSave(writeTIFF(hd.w,hd.h,toneRGB(hd.rgb,hd.w,hd.h,1,16,{struktur:strukturKarte(hd)}),16,asciiJSON(infoJSON('TIFF 16'))),'finsternis-fusion.tif')});
$('#exptif32').addEventListener('click',()=>{if(!fullHDR())return;const hd=S.hdrLin;/* linear, ohne Korona-Filter */blobSave(writeTIFF(hd.w,hd.h,hd.rgb,32,asciiJSON(infoJSON('TIFF 32 linear'))),'finsternis-fusion-linear.tif')});
function paramsJSON(){
  const si=S.srcInfo||{w:S.srcW,h:S.srcH},fs=si.w/S.W,exf=exifExps();
  return {version:VERSION,arbeitsaufloesung:[S.W,S.H],quelle:{breite:si.w,hoehe:si.h,raw:!!si.raw,halbeGroesse:!!si.halfSize,kamera:si.model||'',faktorZuQuelle:+fs.toFixed(6),hinweis:si.halfSize?'Quelle ist das RAW in halber Größe (LibRaw half_size). Faktor zur vollen Sensorauflösung zusätzlich ×2.':''},
    farbe:S.color?{weissabgleich:S.color.mul,matrix:S.color.M,quelle:S.color.src}:null,
    mond:{cx:+S.moon.cx.toFixed(3),cy:+S.moon.cy.toFixed(3),r:+S.moon.r.toFixed(3),abplattung:+(1-(S.moon.q||1)).toFixed(5),grosseAchseGrad:+(S.moon.phi||0).toFixed(2),methode:S.moon.src},
    objektiv:objektivJSON(),
    sonnenmitte:{dx:+S.sun.dx.toFixed(2),dy:+S.sun.dy.toFixed(2)},referenzbild:S.ref,parameter:S.p,
    /* nur wenn „Himmel vor dem Filter“ gewirkt hat: abgezogener Himmel je Kanal, σ und ε in Arbeitsauflösung, σ auf R = 100 px umgerechnet (nur Information) */
    ...(S.himmelVor?{himmelVorFilter:{himmel:S.himmelVor.sky.map(v=>+v.toPrecision(6)),sigma:+S.himmelVor.sig.toPrecision(6),eps:+S.himmelVor.eps.toPrecision(6),sigmaR100:+S.himmelVor.sigR100.toPrecision(6)}}:{}),
    bilder:S.frames.map((f,i)=>({datei:f.name,t:f.t,evc:f.evc,iso:f.iso,blende:f.ap,belichtungExif:exf[i],belichtungGemessen:f.em||null,zoneA:f.zoneA,zoneB:f.zoneB,dx:+f.dx.toFixed(3),dy:+f.dy.toFixed(3)})),
    serien:S.series.length>1?S.series.map((s,i)=>({name:s.name,dateien:s.files?s.files.map(f=>f.name):[],bearbeitet:i===S.cur,verwendet:!!(s.use&&(s.res||i===S.cur)),drehungGrad:s.res?+s.res.reg.th.toFixed(4):null,versatz:s.res?[+s.res.reg.tx.toFixed(3),+s.res.reg.ty.toFixed(3)]:null,helligkeit:s.res?+s.res.reg.k.toFixed(5):null,mond:s.res?s.res.moon:null,farbversatz:dispJSON(s.farbv)})):[]};
}
/* Objektivprofil und Farbversatz für das JSON; Längen in Pixeln der vollen Sensorauflösung */
function dispJSON(d){
  if(!d)return null;const r=v=>+v.toFixed(3);
  return {R:d.R.map(r),B:d.B.map(r),sR:r(d.sR),sB:r(d.sB),angewandt:!!d.angewandt,bild:d.bild,strahlen:[d.n,d.N],richtungGrad:+d.richtungGrad.toFixed(1),
    kleineAchseGrad:d.kleineAchseGrad!=null?+d.kleineAchseGrad.toFixed(1):null,abweichungGrad:d.abweichungGrad!=null?+d.abweichungGrad.toFixed(1):null,einheit:'Pixel volle Auflösung, Rot bzw. Blau minus Grün'};
}
function objektivJSON(){
  const L=S.lens;if(!L)return null;const p=L.prof;
  return {an:!!S.p.objKorr,objektiv:L.ex.lens,brennweite:L.ex.focal,blende:L.ex.N,pixelMm:+L.ex.pix.toPrecision(6),pixelGeschaetzt:!!L.ex.pixGeschaetzt,
    quelle:p?p.quelle:null,vignettierung:!!(p&&p.vign),farbquerfehler:!!(p&&p.tca),blockmitte:!!L.ofs,hinweis:p?p.hinweis:[],
    farbversatzMessen:!!S.p.dispMessen,farbversatz:dispJSON(S.farbv)};
}
/* Parameter plus Info (Rechner, Zeiten, Info-Feld, Historie) */
function infoJSON(kind){
  const o=paramsJSON(),rows={};
  document.querySelectorAll('#info dt').forEach(dt=>{rows[dt.textContent]=dt.nextElementSibling.textContent});
  o.export={art:kind||'JSON',zeitpunkt:new Date().toString()};
  o.info={feld:rows,rechner:{gpu:gpuUse(),gpuName:GPU.name||null,gpuHinweis:GPU.err||null,threads:navigator.hardwareConcurrency||null,workerPool:poolSize(),rawNativ:NATIV.ok&&NATIV.geprueft?('rawpy/LibRaw '+NATIV.libraw):(NATIV.grund||null),speicherGB:navigator.deviceMemory||null,browser:navigator.userAgent},
    hotPixel:S.hotN||0,zeitenMs:{rawDekodieren:S.decodeMs||null,verschieben:S.alignMs||null,fusion:S.lastMs||null,koronaFilter:S.p.filterArt!=='aus'?S.filterMs||null:null,fusionAuf:S.lastDev||null,entwicklung:S.toneMs||null},meldung:$('#status').textContent};
  o.historie={aktuell:H.i,schritte:H.list.map((e,i)=>({nr:i,schritt:e.label,zeit:e.t.toLocaleTimeString('de-DE')}))};
  o.ansicht={schwarzeMondscheibe:$('#black').checked,abplattungErlaubt:$('#ellipse').checked,serienKombiniert:S.useSeries,serienModus:S.combMode};
  return o;
}
/* ---------- JSON-Import ----------
   Übernimmt ein exportiertes JSON (Tool ab v2.6): Regler und Schalter immer; fehlende Regler auf Standard (DEFP).
   Werte außerhalb des Reglerbereichs (z. B. Gamma > 1,5 aus v2.16) werden unverändert übernommen und gemeldet, nicht
   geklemmt. Bildbezogenes (Mond, Sonnenmitte, Zonen, EV±) nur, wenn dieselben Bilder geladen sind; der Mond nur bei
   gleicher Arbeitsauflösung, sonst sucht das Tool ihn selbst. Objektivprofil/Farbversatz wirken beim Dekodieren:
   bei Abweichung wird die Serie über den Schalter neu gelesen. */
/* Schalter, die in neuen Sitzungen an sind, aber in älteren JSON fehlen: dort aus laden (gleiches Bild wie beim Export) */
const NEU_AUS={knie:false,struktur:false};
function applyJSON(j,name){
  if(!j||typeof j.parameter!=='object')throw new Error('kein Tool-JSON (Feld „parameter“ fehlt)');
  const p=j.parameter,notes=[],fehlt=[];
  const alt={objKorr:S.p.objKorr,dispMessen:S.p.dispMessen,wbMode:S.p.wbMode};
  for(const k of Object.keys(DEFP)){if(k in p)S.p[k]=p[k];else{S.p[k]=k in NEU_AUS?NEU_AUS[k]:DEFP[k];fehlt.push(k)}}
  for(const sp of Object.values(SPECS).flat()){
    if(sp.geo||sp.sun||!(sp.k in p))continue;const v=S.p[sp.k];
    if(typeof v==='number'&&(v<sp.min||v>sp.max)){if(sp.grenze){S.p[sp.k]=clamp(v,sp.min,sp.max);notes.push(`${sp.l} ${v} außerhalb ${sp.min}–${sp.max}, auf ${S.p[sp.k]} begrenzt`)}else notes.push(`${sp.l} ${v} außerhalb ${sp.min}–${sp.max}, übernommen`)}
  }
  if(typeof S.p.d0==='number'&&typeof S.p.d1==='number'&&S.p.d1<S.p.d0+ZONE_MIN)notes.push(`Übergang bis ${S.p.d1} ≤ ab ${S.p.d0} + ${ZONE_MIN}: harter Übergang bei ${S.p.d0} R, übernommen`);
  const an=j.ansicht||{};if('schwarzeMondscheibe' in an)$('#black').checked=!!an.schwarzeMondscheibe;if('abplattungErlaubt' in an)$('#ellipse').checked=!!an.abplattungErlaubt;
  S.json=j;j.__name=name;/* bleibt gemerkt: gilt auch für danach geladene Bilder (pipeline) */
  if(S.series.length>1&&Array.isArray(j.serien))S.series.forEach(s=>{const x=j.serien.find(q=>q.name===s.name);if(x)s.use=x.verwendet!==false});
  const bild=jsonBilder(j);
  $('#filterart').value=S.p.filterArt;$('#protschutz').checked=S.p.protSchutz!==false;$('#himmelvor').checked=!!S.p.himmelVorFilter;$('#farbveinh').checked=!!S.p.farbvEinheitlich;$('#kappaap').checked=!!S.p.kappaArbeitspixel;$('#knie').checked=!!S.p.knie;$('#struktur').checked=!!S.p.struktur;$('#meas').checked=S.p.meas;$('#alignmode').value=S.p.alignMode;
  for(const [id,k] of [['#objkorr','objKorr'],['#dispkorr','dispMessen'],['#wbmode','wbMode']]){
    const v=S.p[k];if(v===alt[k])continue;const e=$(id);S.p[k]=alt[k];if(e.type==='checkbox')e.checked=!!v;else e.value=v;e.dispatchEvent(new Event('change'))}
  syncSliders();setupGeoSliders();renderTable();
  S.msg=`JSON ${name} (v${j.version||'?'}): ${bild}`+(fehlt.length?`; Standard für ${fehlt.join(', ')}`:'')+(notes.length?'; '+notes.join('; '):'');
  status(S.msg,false);if(notes.length)$('#status').classList.add('warn');
  if(S.frames.length)request('merge',1);
  histPush('JSON geladen: '+name,true);
}

/* Bildbezogenes aus dem JSON nach Dateinamen zuordnen: Zonen, EV±; wenn alle Bilder passen auch Versatz dx/dy und
   Referenzbild; der Mond zusätzlich nur bei gleicher Arbeitsauflösung. Liefert den Text für die Meldung. */
function jsonBilder(j){
  if(!S.frames.length)return 'keine Bilder geladen';
  if(!Array.isArray(j.bilder))return 'keine Bilddaten im JSON';
  const by=new Map(j.bilder.map(b=>[b.datei,b]));let n=0;
  S.frames.forEach(f=>{const b=by.get(f.name);if(b){f.zoneA=!!b.zoneA;f.zoneB=!!b.zoneB;f.evc=b.evc||0;n++}});
  let bild=`${n}/${S.frames.length} Bilder zugeordnet`;
  if(n!==S.frames.length)return bild+', Mond selbst gesucht';
  /* dx/dy stehen in Arbeitspixeln des JSON: auf die aktuelle Arbeitsauflösung umrechnen, ohne Angabe nicht übernehmen */
  const aw=j.arbeitsaufloesung,m=j.mond,fx=aw&&aw[0]>0?S.W/aw[0]:0,fy=aw&&aw[1]>0?S.H/aw[1]:0;
  if(fx&&fy)S.frames.forEach(f=>{const b=by.get(f.name),dx=b.dx*fx,dy=b.dy*fy;if(isFinite(dx)&&isFinite(dy)&&(dx!==f.dx||dy!==f.dy)){f.dx=dx;f.dy=dy;f.dirty=true}});
  /* referenzbild ist der Index in der nach Belichtung sortierten Liste; über den Dateinamen zuordnen */
  const rn=j.bilder[j.referenzbild]&&j.bilder[j.referenzbild].datei,ri=S.frames.findIndex(f=>f.name===rn);
  if(ri>=0&&ri!==S.ref){S.ref=ri;S.viewFrame=ri;S.color=chooseColor(S.frames,S.ref);applyColor(S.frames,S.color);calibrateExposures()}
  const vs=fx&&fy?'Versatz übernommen':'Versatz selbst gemessen';
  if(m&&aw&&aw[0]===S.W&&aw[1]===S.H){
    S.moon={...S.moon,cx:m.cx,cy:m.cy,r:m.r,q:1-(m.abplattung||0),phi:m.grosseAchseGrad||0,ok:true,src:'JSON'};
    if(j.sonnenmitte)S.sun={dx:+j.sonnenmitte.dx||0,dy:+j.sonnenmitte.dy||0};bild+=`, ${vs}, Mond übernommen`;
  }else bild+=`, ${vs}, Mond selbst gesucht`;
  return bild;
}

/* ---------- Leistung messen (v2.24): nur Zeiten und Zähler, kein Eingriff in die Rechnung ----------
   Phasen über perfMark(name, extra) (ohne Schalter: sofort zurück). Je Phase: Dauer (performance.now), Megapixel für den
   Durchsatz, Blockierung des Hauptthreads aus „long tasks“ (> 50 ms; Summe und längster Block, Grundlage für die
   Worker-Frage), Tab-Speicher aus performance.measureUserAgentSpecificMemory (nur cross-origin isolated, also über
   start-tool.bat, und nicht in jedem Browser/Headless; dauert bis ≈ 20 s, darum höchstens eine Messung gleichzeitig,
   Phasen dazwischen bekommen keinen Wert), dazu immer die gehaltenen Bilddaten (perfDaten) und der JS-Heap (Chromium).
   Mit serve.py misst der Server zusätzlich CPU, RAM der Browser-Prozesse (GPU-Prozess/Renderer getrennt) und nvidia-smi
   und schreibt beim Ausschalten ergebnis/leistung/<Zeit>/leistung.json/.md; ohne Server gibt es die Browser-Werte als Download. */
const PERF={an:false,server:false,eintraege:[],cur:null,lt:[],obs:null,mem:null};
function perfMark(name,extra){
  if(!PERF.an)return;
  perfEnd();
  PERF.cur={name:String(name).slice(0,200),t0:performance.now(),extra:{...(extra||{})}};
  if(PERF.server)fetch('api/leistung/marke',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:PERF.cur.name,extra:PERF.cur.extra})}).catch(()=>{});
}
function perfExtra(extra){if(PERF.an&&PERF.cur)Object.assign(PERF.cur.extra,extra)}
function perfEnd(){
  const c=PERF.cur;if(!c)return;PERF.cur=null;
  const t1=performance.now();let sum=0,mx=0;
  for(const l of PERF.lt){const a=Math.max(l.s,c.t0),b=Math.min(l.s+l.d,t1);if(b>a){sum+=b-a;mx=Math.max(mx,b-a)}}
  const pm=performance.memory;/* nur Chromium, ohne ArrayBuffer-Daten */
  const e={name:c.name,dauerMs:Math.round(t1-c.t0),mpx:c.extra.mpx||null,blockiertMs:Math.round(sum),laengsterBlockMs:Math.round(mx),speicherMB:null,
    datenMB:perfDaten(),historieMB:Math.round((H.bytes||0)/2**20),jsHeapMB:pm?Math.round(pm.usedJSHeapSize/2**20):null,extra:c.extra};
  if(PERF.eintraege.length<2000)PERF.eintraege.push(e);
  perfMem(e);
}
/* Bilddaten, die das Tool gerade hält (Bilder, weitere Serien, HDR), in MB: Summe der Typed Arrays eine Ebene tief */
function perfDaten(){
  let n=0;const seen=new Set();
  const add=o=>{if(!o||typeof o!=='object')return;for(const v of Object.values(o))if(ArrayBuffer.isView(v)&&!seen.has(v.buffer)){seen.add(v.buffer);n+=v.buffer.byteLength}};
  for(const f of S.frames||[])add(f);
  for(const s of S.series||[])if(s.res)add(s.res);
  add(S.hdr);add(S.hdrLin);
  return Math.round(n/2**20);
}
function perfMem(e){
  if(PERF.mem||!self.crossOriginIsolated||!performance.measureUserAgentSpecificMemory)return null;
  PERF.mem=performance.measureUserAgentSpecificMemory().then(r=>{if(e)e.speicherMB=Math.round(r.bytes/2**20);return r.bytes}).catch(()=>null).finally(()=>{PERF.mem=null});
  return PERF.mem;
}
function perfKonfig(){
  return {tool:VERSION,arbeitsaufloesung:`${S.W}×${S.H}`,bilder:S.frames.length,serien:S.series.length,serienKombiniert:S.useSeries,
    modus:S.combMode,gpu:gpuUse()?(GPU.name||'WebGPU'):'aus',raw:!!(S.srcInfo&&S.srcInfo.raw),halbeGroesse:!!(S.srcInfo&&S.srcInfo.halfSize)};
}
async function perfSchalter(an){
  const out=$('#perfout');
  if(an){
    Object.assign(PERF,{an:true,server:false,eintraege:[],cur:null,lt:[]});
    try{PERF.obs=new PerformanceObserver(l=>{for(const x of l.getEntries())PERF.lt.push({s:x.startTime,d:x.duration})});PERF.obs.observe({type:'longtask'})}catch(_){PERF.obs=null}
    if(location.protocol!=='file:'){
      try{const r=await fetch('api/leistung/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({konfiguration:perfKonfig()})});
        const a=await r.json();PERF.server=r.ok;
        out.textContent=r.ok?'Messung läuft (Server: CPU/RAM'+(a.psutil?'':' – psutil fehlt')+(a.nvidiaSmi?', GPU über nvidia-smi':', keine GPU-Werte')+'). Zum Speichern ausschalten.':'Server: '+a.fehler;
      }catch(e){out.textContent='Messung läuft nur im Browser (Server antwortet nicht).'}
    }else out.textContent='Messung läuft nur im Browser (ohne start-tool.bat keine CPU-/GPU-Werte).';
    return;
  }
  perfEnd();PERF.an=false;if(PERF.obs){PERF.obs.disconnect();PERF.obs=null}
  out.textContent='Speichere … (Tab-Speicher wird gemessen, bis ≈ 20 s)';
  const pm=performance.memory,fin={name:'Ende (Tab-Speicher)',dauerMs:0,speicherMB:null,datenMB:perfDaten(),historieMB:Math.round((H.bytes||0)/2**20),jsHeapMB:pm?Math.round(pm.usedJSHeapSize/2**20):null,extra:{}};
  if(PERF.mem)await Promise.race([PERF.mem,new Promise(r=>setTimeout(r,25000))]);
  const p=perfMem(fin);if(p)await Promise.race([p,new Promise(r=>setTimeout(r,25000))]);
  const br=[...PERF.eintraege,fin];
  if(PERF.server){
    try{const r=await fetch('api/leistung/stopp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({browser:br,konfiguration:perfKonfig()})});
      const a=await r.json();out.textContent=r.ok?'Gespeichert: '+a.ordner+' ('+a.dateien.join(', ')+')':'Fehler: '+a.fehler;return}
    catch(e){out.textContent='Server antwortet nicht, Browser-Werte als Download.'}
  }
  blobSave(new Blob([JSON.stringify({version:1,art:'browser (ohne Server)',konfiguration:perfKonfig(),browser:br},null,1)],{type:'application/json'}),'leistung-browser.json');
  if(!PERF.server)out.textContent='Browser-Werte als leistung-browser.json gespeichert.';
}
$('#perfan').addEventListener('change',e=>perfSchalter(e.target.checked));

/* ---------- Export in voller Auflösung über scripts/serve.py ---------- */
const VOLL={id:null,timer:null};
async function vollStart(){
  const out=$('#vollout'),ordner=$('#vollordner').value.trim();
  if(location.protocol==='file:'){out.textContent='Nur mit start-tool.bat (lokaler Server) möglich.';return}
  if(!S.frames.length){out.textContent='Erst Bilder laden und einstellen.';return}
  if(!ordner){out.textContent='Bitte den RAW-Ordner angeben.';return}
  try{localStorage.setItem('ff.vollordner',ordner)}catch(_){}
  let chk;try{chk=await (await fetch('api/voll/pruefen')).json()}catch(e){out.textContent='Server antwortet nicht. Tool über start-tool.bat starten (ältere serve.py kennt diesen Export nicht).';return}
  if(!chk.skript){out.textContent='Skript vollaufloesung/finsternis_voll.py nicht gefunden.';return}
  if(chk.fehlt.length){out.textContent=`Python ${chk.python}: Pakete fehlen (${chk.fehlt.join(', ')}). In einer Eingabeaufforderung installieren: ${chk.installieren}`;return}
  const r=await fetch('api/voll/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({json:infoJSON('volle Auflösung'),ordner,aufloesung:$('#vollaufl').value,leistung:PERF.an})});
  const a=await r.json();if(!r.ok){out.textContent='Start fehlgeschlagen: '+a.fehler;return}
  VOLL.id=a.id;$('#vollstopp').hidden=false;$('#expvoll').disabled=true;out.textContent='Läuft, Ausgabe nach '+a.ordner;
  status('Volle Auflösung: gestartet …',true);vollPoll();
}
async function vollPoll(){
  clearTimeout(VOLL.timer);if(!VOLL.id)return;
  let st;try{st=await (await fetch('api/voll/status?id='+VOLL.id)).json()}catch(e){VOLL.timer=setTimeout(vollPoll,3000);return}
  const last=(st.zeilen||[]).filter(z=>z.trim()).pop()||'';
  if(st.laeuft){status('Volle Auflösung: '+last.replace(/^\[\s*[\d.]+ s\]\s*/,''),true);VOLL.timer=setTimeout(vollPoll,1500);return}
  const out=$('#vollout');out.innerHTML='';$('#vollstopp').hidden=true;$('#expvoll').disabled=false;status(st.code===0?'Volle Auflösung fertig.':'Volle Auflösung abgebrochen (Code '+st.code+').',false);headIdle();
  const p=document.createElement('div');p.textContent=(st.code===0?'Fertig: ':'Fehler, letzte Zeilen: '+(st.zeilen||[]).slice(-3).join(' | ')+' · ')+st.ordner;out.appendChild(p);
  for(const n of st.dateien||[]){const a=document.createElement('a');a.href=`api/voll/datei?id=${VOLL.id}&name=${encodeURIComponent(n)}`;a.textContent=n;a.download=n;a.style.marginRight='8px';out.appendChild(a)}
  VOLL.id=null;
}
$('#expvoll').addEventListener('click',()=>vollStart().catch(e=>{$('#vollout').textContent='Fehler: '+e.message}));
$('#vollstopp').addEventListener('click',async()=>{if(VOLL.id)await fetch('api/voll/stopp?id='+VOLL.id,{method:'POST'})});
try{$('#vollordner').value=localStorage.getItem('ff.vollordner')||''}catch(_){}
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
const H={list:[],i:-1,restoring:false,pend:null,bytes:0,gen:0};
function histSnap(){
  return {p:{...S.p},moon:{...S.moon},sun:{...S.sun},ref:S.ref,useSeries:S.useSeries,combMode:S.combMode,ser:S.series.map(s=>!!s.use),
    fr:S.frames.map(f=>[f.t,f.evc,f.zoneA,f.zoneB,f.dx,f.dy,f.em]),black:$('#black').checked,ell:$('#ellipse').checked};
}
function histKey(sn){return JSON.stringify(sn)}
function histReset(label){
  for(const e of H.list)if(e.img&&e.img.close)e.img.close();
  H.list=[];H.i=-1;H.bytes=0;H.gen++;histWhenIdle(label,true);
}
function histPush(label,force){
  if(H.restoring||!S.frames.length)return;
  const sn=histSnap(),k=histKey(sn),cur=H.list[H.i];
  if(!force&&cur&&cur.k===k)return;
  for(const e of H.list.splice(H.i+1))if(e.img&&e.img.close)e.img.close();
  const e={label,s:sn,k,img:null,t:new Date()};H.list.push(e);
  if(H.list.length>300){const x=H.list.shift();if(x.img&&x.img.close)x.img.close()}
  H.i=H.list.length-1;
  histBudget();
  H.pend=e;if(!job&&!S.busy&&S.hdr&&S.hdr.s===1&&S.view==='result')histThumb();
  renderHist();
}
/* Eintrag, sobald die Rechnung fertig ist. Kam inzwischen ein histReset (neuer Import, auch Beispieldaten beim Start),
   verfällt der Eintrag: sein Stand existiert nicht mehr, und ohne diese Prüfung landeten zwei Import-Einträge in
   zufälliger Reihenfolge in der Historie. */
function histWhenIdle(label,force){
  const g=H.gen;
  const go=()=>{if(S.busy||S.pipe||job||sched||running){setTimeout(go,60);return}if(g===H.gen)histPush(label,force)};setTimeout(go,30);
}
/* Vorschaubilder in voller Arbeitsauflösung (sonst passt das Überfahren bei großer Auflösung und Zoom nicht zum Hauptbild).
   Speicher: höchstens 30 Vorschauen und zusammen höchstens HIST_MB, die neuesten behalten; der aktive Schritt behält
   seine immer. Je Vorschau Breite·Höhe·4 Byte (RGBA): RAW halbe Größe (90D 3480×2320) 32 MB → etwa 23 Vorschauen,
   1400 px (1400×933) 5,2 MB → 30. ImageBitmaps zählen nicht zum JS-Heap; die Summe führt H.bytes (Leistungsprotokoll:
   historieMB). Verdrängte Bitmaps immer mit close() freigeben, sonst erst beim Garbage Collector. */
const HIST_MB=768;
const histBytes=e=>e.img?e.img.width*e.img.height*4:0;
function histDrop(e){if(e&&e.img){e.img.close&&e.img.close();e.img=null;e.noImg=true}}
function histBudget(){
  const keep=H.list[H.i];let n=0,b=histBytes(keep);if(keep&&keep.img)n=1;
  for(let j=H.list.length-1;j>=0;j--){
    const e=H.list[j];if(!e.img||e===keep)continue;
    const nb=histBytes(e);
    if(n+1>30||b+nb>HIST_MB*1048576)histDrop(e);else{b+=nb;n++}
  }
  H.bytes=b;
}
/* älteste Vorschau außer der aktiven freigeben (Rückgabe: ob eine frei wurde) */
function histDropOldest(){
  const keep=H.list[H.i];
  for(const e of H.list)if(e.img&&e!==keep){histDrop(e);histBudget();return true}
  return false;
}
async function histThumb(){
  const e=H.pend;if(!e||!window.createImageBitmap)return;H.pend=null;
  let b=null;
  for(let k=0;k<2&&!b;k++){
    try{b=await createImageBitmap(cv)}
    catch(err){if(!(k===0&&histDropOldest())){console.warn('Historie: keine Vorschau',err);break}}/* z. B. Speicher: einmal Platz schaffen, dann ohne Vorschau */
  }
  if(!b)return;/* der Eintrag selbst bleibt, nur ohne Vorschau */
  if(!H.list.includes(e)){b.close();return}/* Eintrag inzwischen verworfen */
  if(e.img&&e.img.close)e.img.close();
  e.img=b;e.noImg=false;histBudget();renderHist();
}
function histRestore(j){
  const e=H.list[j];if(!e||S.busy)return;
  H.restoring=true;
  try{
    const sn=e.s;
    if(sn.p.wbMode!==S.p.wbMode){$('#wbmode').value=sn.p.wbMode;$('#wbmode').dispatchEvent(new Event('change'))}
    Object.assign(S.p,sn.p,{objKorr:S.p.objKorr,dispMessen:S.p.dispMessen});/* Objektivkorrektur wirkt beim Dekodieren, nicht per Historie */S.moon={...sn.moon};S.sun={...sn.sun};S.ref=sn.ref;S.combMode=sn.combMode;
    sn.ser.forEach((u,k)=>{if(S.series[k])S.series[k].use=u});
    S.useSeries=sn.useSeries&&S.series.some(s=>s.res);
    if(sn.fr.length===S.frames.length)S.frames.forEach((f,k)=>{const a=sn.fr[k];if(f.dx!==a[4]||f.dy!==a[5])f.dirty=true;[f.t,f.evc,f.zoneA,f.zoneB,f.dx,f.dy,f.em]=a});
    $('#black').checked=sn.black;$('#filterart').value=S.p.filterArt;$('#protschutz').checked=S.p.protSchutz!==false;$('#himmelvor').checked=!!S.p.himmelVorFilter;$('#farbveinh').checked=!!S.p.farbvEinheitlich;$('#kappaap').checked=!!S.p.kappaArbeitspixel;$('#knie').checked=!!S.p.knie;$('#struktur').checked=!!S.p.struktur;$('#ellipse').checked=sn.ell;$('#meas').checked=S.p.meas;$('#alignmode').value=S.p.alignMode;
    $('#seruse').checked=S.useSeries;$('#sermode').value=S.combMode;
    syncSliders();setupGeoSliders();renderTable();renderSeries();
    H.i=j;histBudget();S.msg='Historie: '+e.label;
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
    if(e.noImg&&!e.img){li.classList.add('novw');li.title+=' · keine Vorschau mehr (Speichergrenze)'}
    ol.appendChild(li);
  }
  ol.title=`Vorschauen: ${H.list.filter(e=>e.img).length}, ${Math.round((H.bytes||0)/2**20)} von ${HIST_MB} MB`;
  $('#undo').disabled=H.i<=0;$('#redo').disabled=H.i>=H.list.length-1;
  fitHist();
}
{
  const ol=$('#hist'),hov=document.createElement('canvas');hov.id='hov';$('#wrap').insertBefore(hov,$('#ov'));
  /* Gleiche Pixelgröße wie das Hauptbild: #hov liegt per CSS deckungsgleich über #cv, Zoom und Ausschnitt gelten damit mit */
  const show=e=>{
    if(!e||!e.img||e.img.width!==cv.width||e.img.height!==cv.height){hov.style.display='none';return}
    if(hov.width!==e.img.width||hov.height!==e.img.height){hov.width=e.img.width;hov.height=e.img.height}
    const g=hov.getContext('2d');g.clearRect(0,0,hov.width,hov.height);g.drawImage(e.img,0,0);hov.style.display='block';
  };
  ol.addEventListener('mouseover',ev=>{const li=ev.target.closest('li');if(!li)return;const j=+li.dataset.j;show(j===H.i?null:H.list[j])});
  ol.addEventListener('mouseleave',()=>show(null));
  ol.addEventListener('click',ev=>{const li=ev.target.closest('li');if(!li)return;show(null);histRestore(+li.dataset.j)});
  $('#undo').addEventListener('click',()=>histRestore(H.i-1));
  $('#redo').addEventListener('click',()=>histRestore(H.i+1));
  $('#histclear').addEventListener('click',()=>{const e=H.list[H.i];if(!e)return;for(const x of H.list)if(x!==e&&x.img&&x.img.close)x.img.close();H.list=[e];H.i=0;histBudget();renderHist()});
  addEventListener('keydown',ev=>{
    if(!(ev.ctrlKey||ev.metaKey))return;const t=ev.target;if(t&&(t.tagName==='TEXTAREA'||(t.tagName==='INPUT'&&/text|number/.test(t.type))))return;
    const k=ev.key.toLowerCase();
    if(k==='z'&&!ev.shiftKey){ev.preventDefault();histRestore(H.i-1)}
    else if(k==='y'||(k==='z'&&ev.shiftKey)){ev.preventDefault();histRestore(H.i+1)}
  });
  /* Änderungen an Reglern, Schaltern, Auswahlfeldern und der Tabelle automatisch erfassen */
  const skip=new Set(['file','perser','work','curve','helpt','guides','zoom','ellipse']);
  const nameOf=el=>{
    if(el.type==='range'){const k=el.id.replace(/^s_/,''),sl=sliders[k];return sl?`${sl.sp.l}: ${sl.out.value}${sl.sp.u?" "+sl.sp.u:""}`:el.id}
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
initDrag();buildSliders();initHelp();
window.__api={makeDemo,loadFiles,pipeline,render,request,computeSeries,loadSeriesInteractive,paramsJSON,withLib,decodeRaw,writeTIFF};
makeDemo(1);

