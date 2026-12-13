// Test für Tool v2.31: Historien-Vorschau in voller Arbeitsauflösung mit Speicherbudget (HIST_MB).
// Erzeugt drei synthetische 3480×2320-JPEGs (Größe RAW halb der 90D), lädt sie mit „RAW halbe Größe“, macht 30 Schritte und prüft:
//  - jede Vorschau ist Pixel für Pixel das Canvas zum Zeitpunkt ihres Eintrags (FNV-Prüfsumme),
//  - Budget eingehalten, verdrängte Einträge gedimmt, aktiver Schritt behält seine Vorschau,
//  - Überfahren zeigt #hov deckungsgleich mit #cv auch bei Zoom 100 %,
//  - nach dem Auflösungswechsel sind alle Bitmaps freigegeben (close → width 0).
// Optional ALT_HTML (z. B. Tool 2.30 aus main): Bild, Canvas und Parameter-JSON müssen bitgleich sein.
// Aufruf:  NODE_PATH=$(npm root -g) node tests/tool_historie.js [tool/finsternis-fusion.html] [ALT_HTML]
const {chromium}=require('playwright');const path=require('path');
const NEU='file://'+path.resolve(process.argv[2]||'tool/finsternis-fusion.html'),ALT=process.argv[3]?'file://'+path.resolve(process.argv[3]):null;
const HASH=`window.__h=d=>{let h=2166136261>>>0;for(let i=0;i<d.length;i++){h^=d[i];h=Math.imul(h,16777619)>>>0}return h};
window.__cvh=()=>__h(cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data);`;
const idle=async p=>{await p.waitForFunction(()=>!S.busy&&!job&&!running&&!sched&&S.hdr,null,{timeout:300000});await p.waitForTimeout(400)};
async function bilder(b){
  const p=await b.newPage();
  const out=await p.evaluate(async()=>{
    const W=3480,H=2320,res=[];
    for(const ev of [1,4,16]){
      const c=new OffscreenCanvas(W,H),g=c.getContext('2d'),im=g.createImageData(W,H),d=im.data;let s=12345;
      for(let y=0;y<H;y++)for(let x=0;x<W;x++){
        const r=Math.hypot(x-W/2,y-H/2)/300;s=(Math.imul(s,1103515245)+12345)>>>0;
        const v=Math.min(1,(r<1?0.002:Math.pow(r,-4))*ev*0.5+(s/4294967296)*0.003),q=(y*W+x)*4,u=Math.sqrt(v)*255;
        d[q]=d[q+1]=u;d[q+2]=u*0.9;d[q+3]=255;
      }
      g.putImageData(im,0,0);const bl=await c.convertToBlob({type:'image/jpeg',quality:0.92});
      res.push(await new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(',')[1]);f.readAsDataURL(bl)}));
    }
    return res});
  await p.close();
  return out.map((s,i)=>({name:`hist_${i}.jpg`,mimeType:'image/jpeg',buffer:Buffer.from(s,'base64')}));
}
async function oeffne(b,url,files){
  const p=await b.newPage({viewport:{width:1600,height:1000}});p.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  await p.goto(url);await p.evaluate(HASH);await p.selectOption('#work','99999');await p.setInputFiles('#file',files);await idle(p);return p;
}
async function schritt(p,id,k){
  await p.evaluate(([id,k])=>{const el=document.querySelector(id);el.value=String(Number(el.value)+(k%2?-1:1)*(Number(el.max)-Number(el.min))*0.03);
    el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))},[id,k]);
  await idle(p);await p.evaluate(()=>{H.list[H.i].__h=__cvh()});
}
const fail=[];const pruef=(ok,txt)=>{console.log((ok?'ok   ':'FEHLER ')+txt);if(!ok)fail.push(txt)};
(async()=>{
  const b=await chromium.launch(),files=await bilder(b);
  const p=await oeffne(b,NEU,files);await p.evaluate(()=>{H.list[H.i].__h=__cvh()});
  for(let k=0;k<30;k++)await schritt(p,k%3?'#s_ev':'#s_gam',k);
  const r=await p.evaluate(()=>{
    const c=document.createElement('canvas');c.width=S.W;c.height=S.H;const g=c.getContext('2d');let gleich=0,anders=0,summe=0;
    for(const e of H.list){if(!e.img)continue;summe+=e.img.width*e.img.height*4;if(e.img.width!==S.W||e.img.height!==S.H){anders++;continue}
      g.clearRect(0,0,S.W,S.H);g.drawImage(e.img,0,0);if(e.__h===undefined)continue;__h(g.getImageData(0,0,S.W,S.H).data)===e.__h?gleich++:anders++}
    const li=j=>document.querySelector(`#hist li[data-j="${j}"]`);
    return {W:S.W,H:S.H,n:H.list.length,mit:H.list.filter(e=>e.img).length,bytes:H.bytes,summe,grenze:HIST_MB*2**20,gleich,anders,
      ungedimmt:H.list.filter((e,j)=>!e.img&&!li(j).classList.contains('novw')).length,gedimmt:document.querySelectorAll('#hist li.novw').length}});
  console.log(JSON.stringify(r));
  pruef(r.W===3480&&r.H===2320,'Arbeitsauflösung RAW halb 3480×2320');
  pruef(r.n>24&&r.mit<r.n,`mehr als 24 Einträge (${r.n}), davon ${r.mit} mit Vorschau`);
  pruef(r.anders===0&&r.gleich===r.mit,`Vorschau = Canvas zum Zeitpunkt des Eintrags (${r.gleich}/${r.mit})`);
  pruef(r.bytes===r.summe&&r.summe<=r.grenze,`Budget ${(r.summe/2**20).toFixed(1)} MB ≤ ${r.grenze/2**20} MB, H.bytes stimmt`);
  pruef(r.ungedimmt===0&&r.gedimmt===r.n-r.mit,`verdrängte Einträge gedimmt (${r.gedimmt})`);
  await p.evaluate(()=>setZoom(1));await p.waitForTimeout(300);
  const j=await p.evaluate(()=>{for(let j=H.list.length-2;j>=0;j--)if(H.list[j].img&&H.list[j].__h!==undefined)return j});
  await p.locator(`#hist li[data-j="${j}"]`).hover();await p.waitForTimeout(300);
  const hv=await p.evaluate(j=>{const h=document.querySelector('#hov'),a=h.getBoundingClientRect(),c=cv.getBoundingClientRect();
    return {sichtbar:h.style.display==='block',gleich:__h(h.getContext('2d').getImageData(0,0,h.width,h.height).data)===H.list[j].__h,versatz:Math.max(...[a.x-c.x,a.y-c.y,a.width-c.width,a.height-c.height].map(Math.abs))}},j);
  pruef(hv.sichtbar&&hv.gleich&&hv.versatz<0.5,`Überfahren bei Zoom 100 %: Pixel gleich, deckungsgleich (${JSON.stringify(hv)})`);
  const alt=await p.evaluate(()=>H.list.findIndex(e=>e.img));await p.locator(`#hist li[data-j="${alt}"]`).click();await idle(p);
  pruef(await p.evaluate(()=>!!H.list[H.i].img&&H.bytes<=HIST_MB*2**20),'wiederhergestellter Schritt behält seine Vorschau');
  await p.evaluate(()=>{window.__alt=H.list.map(e=>e.img).filter(Boolean)});
  await p.selectOption('#work','1400');await idle(p);await p.waitForTimeout(1500);
  const w=await p.evaluate(()=>({offen:__alt.filter(b=>b.width>0).length,alle:__alt.length,mit:H.list.filter(e=>e.img&&e.img.width!==S.W).length}));
  pruef(w.offen===0&&w.mit===0,`Auflösungswechsel: ${w.alle} alte Vorschauen freigegeben`);
  await p.close();
  if(ALT){
    const res={};
    for(const [nm,url] of [['alt',ALT],['neu',NEU]]){
      const q=await oeffne(b,url,files);for(let k=0;k<3;k++)await schritt(q,'#s_ev',k);
      res[nm]=await q.evaluate(()=>({bild:__h(resultRGBA()),canvas:__cvh(),json:__h(new TextEncoder().encode(JSON.stringify(paramsJSON()).replace(/"tool":"[^"]*"|"version":"[^"]*"/g,'')))}));await q.close();
    }
    console.log(JSON.stringify(res));
    pruef(res.alt.bild===res.neu.bild&&res.alt.canvas===res.neu.canvas&&res.alt.json===res.neu.json,'Bild, Canvas und Parameter-JSON bitgleich zur Vorversion');
  }
  await b.close();console.log(fail.length?`${fail.length} FEHLER`:'alles ok');process.exit(fail.length?1:0);
})();
