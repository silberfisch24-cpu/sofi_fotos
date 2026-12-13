// Test für Tool v2.32: verzögerte Historien-Einträge verfallen nach histReset (H.gen).
// Prüft mit drei synthetischen 1600×1067-JPEGs (Start mit Beispieldaten, dann echter Import, 3 Durchläufe):
//  - danach genau ein Import-Eintrag mit dem Label des echten Imports,
//  - eine Regler-Änderung während des Imports erzeugt keinen Eintrag,
//  - eine Regler-Änderung nach dem Import erzeugt ihren Eintrag weiterhin.
// Optional ALT_HTML (Vorversion): Bild, Canvas und Parameter-JSON bitgleich.
// Aufruf:  NODE_PATH=$(npm root -g) node tests/tool_historie_import.js [tool/finsternis-fusion.html] [ALT_HTML]
const {chromium}=require('playwright');const path=require('path');
const NEU='file://'+path.resolve(process.argv[2]||'tool/finsternis-fusion.html'),ALT=process.argv[3]?'file://'+path.resolve(process.argv[3]):null;
const HASH=`window.__h=d=>{let h=2166136261>>>0;for(let i=0;i<d.length;i++){h^=d[i];h=Math.imul(h,16777619)>>>0}return h};`;
const ruhig=async(p,ms=2500)=>{await p.waitForFunction(()=>!S.busy&&!S.pipe&&!job&&!running&&!sched&&S.hdr,null,{timeout:300000});await p.waitForTimeout(ms)};
const fail=[];const pruef=(ok,txt)=>{console.log((ok?'ok   ':'FEHLER ')+txt);if(!ok)fail.push(txt)};
async function bilder(b){
  const p=await b.newPage();
  const out=await p.evaluate(async()=>{
    const W=1600,H=1067,res=[];
    for(const ev of [1,4,16]){
      const c=new OffscreenCanvas(W,H),g=c.getContext('2d'),im=g.createImageData(W,H),d=im.data;let s=12345;
      for(let y=0;y<H;y++)for(let x=0;x<W;x++){
        const r=Math.hypot(x-W/2,y-H/2)/140;s=(Math.imul(s,1103515245)+12345)>>>0;
        const v=Math.min(1,(r<1?0.002:Math.pow(r,-4))*ev*0.5+(s/4294967296)*0.003),q=(y*W+x)*4,u=Math.sqrt(v)*255;
        d[q]=d[q+1]=u;d[q+2]=u*0.9;d[q+3]=255;
      }
      g.putImageData(im,0,0);const bl=await c.convertToBlob({type:'image/jpeg',quality:0.92});
      res.push(await new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(',')[1]);f.readAsDataURL(bl)}));
    }
    return res});
  await p.close();
  return out.map((s,i)=>({name:`imp_${i}.jpg`,mimeType:'image/jpeg',buffer:Buffer.from(s,'base64')}));
}
const regler=(p,k)=>p.evaluate(k=>{const el=document.querySelector('#s_ev');el.value=String(Number(el.value)+(k%2?-1:1)*(Number(el.max)-Number(el.min))*0.03);
  el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))},k);
(async()=>{
  const b=await chromium.launch(),files=await bilder(b);
  for(let lauf=0;lauf<3;lauf++){
    const p=await b.newPage();p.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
    await p.goto(NEU);await p.evaluate(HASH);
    await p.setInputFiles('#file',files);          // Beispieldaten-Eintrag ist noch unterwegs
    await p.waitForTimeout(30);await regler(p,0);  // Regler während des Imports
    await ruhig(p);
    const a=await p.evaluate(()=>H.list.map(e=>e.label));
    pruef(a.length===1&&/3 Bilder/.test(a[0]),`Lauf ${lauf+1}: genau ein Eintrag „Import … 3 Bilder“ (${JSON.stringify(a)})`);
    await regler(p,1);await ruhig(p,800);
    const c=await p.evaluate(()=>H.list.map(e=>e.label));
    pruef(c.length===2&&/^Belichtung/.test(c[1]),`Lauf ${lauf+1}: Regler nach dem Import erzeugt seinen Eintrag (${JSON.stringify(c.slice(1))})`);
    await p.close();
  }
  if(ALT){
    const res={};
    for(const [nm,url] of [['alt',ALT],['neu',NEU]]){
      const q=await b.newPage();await q.goto(url);await q.evaluate(HASH);await q.setInputFiles('#file',files);await ruhig(q,800);
      for(let k=0;k<3;k++){await regler(q,k);await ruhig(q,500)}
      res[nm]=await q.evaluate(()=>({bild:__h(resultRGBA()),canvas:__h(cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data),
        json:__h(new TextEncoder().encode(JSON.stringify(paramsJSON()).replace(/"version":"[^"]*"/g,'')))}));await q.close();
    }
    console.log(JSON.stringify(res));
    pruef(res.alt.bild===res.neu.bild&&res.alt.canvas===res.neu.canvas&&res.alt.json===res.neu.json,'Bild, Canvas und Parameter-JSON bitgleich zur Vorversion');
  }
  await b.close();console.log(fail.length?`${fail.length} FEHLER`:'alles ok');process.exit(fail.length?1:0);
})();
