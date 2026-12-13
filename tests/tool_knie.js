// Lichter-Knie (Tool v2.25). Aufruf wie tool_regression.js:
//   python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_knie.js [URL] [Ausgabeordner]
// Prüft im Tool: (1) neue Sitzung: Knie an, Export-JSON enthält knie/knieK/knieW; (2) JSON ohne „knie“ lädt aus und ergibt
// dasselbe Bild wie „aus“; (3) knieK/knieW außerhalb der Regler werden begrenzt und gemeldet; (4) GPU = CPU mit Knie
// (SwiftShader); (5) Knie aus: Bild über Y = 1 flach wie bisher, Knie an: nichts über 1, Farbton erhalten.
// Schreibt Beispiel-HDR (mit eingesetzter heller roter „Protuberanz“ bis Y ≈ 13) und das 16-Bit-Ergebnis des Tools
// (Knie an und aus) für vollaufloesung/tests/knie_test.py (Tool = Skript).
const {chromium}=require('playwright');const fs=require('fs');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html',OUT=process.argv[3]||'knie_test';
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const pg=await b.newPage({viewport:{width:1500,height:950}});
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  const neu=await pg.evaluate(()=>({knie:__S.p.knie,k:__S.p.knieK,w:__S.p.knieW,haken:document.querySelector('#knie').checked}));
  await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();await pg.waitForTimeout(1000);await idle();
  fs.mkdirSync(OUT,{recursive:true});
  const r=await pg.evaluate(async()=>{
    const S=__S,hd=S.hdr,res={};S.p.ks=7;S.p.gam=0.65;S.p.sat=1.2;S.p.struktur=false;/* nur das Knie prüfen (Struktur: tool_struktur.js) */
    const j=paramsJSON();res.exportHatKnie=('knie' in j.parameter)&&j.parameter.knie===true&&'knieK' in j.parameter&&'knieW' in j.parameter;/* nach dem Setzen des Looks: das Lade-JSON trägt denselben Look */
    /* helle rote „Protuberanz“ am linken Mondrand einsetzen: Y nach Verstärkung bis ≈ 13 (wie bei geschütztem Filter) */
    const sc=hd.s,cx=S.moon.cx/sc,cy=S.moon.cy/sc,R=S.moon.r/sc;
    const gl=gainLUT(),pr=S.prof,sn=sunC(),G=Math.pow(2,S.p.ev),sk=skyRGB();
    const gainAt=(x,y)=>{const q=clamp(Math.hypot(x-sn.x/sc,y-sn.y/sc)/pr.bw-0.5,0,gl.length-1),b=q|0,u=q-b;return G*(gl[b]*(1-u)+gl[Math.min(gl.length-1,b+1)]*u)};
    const px=cx-1.06*R,py=cy,rad=0.05*R;
    for(let y=Math.floor(py-2*rad);y<=py+2*rad;y++)for(let x=Math.floor(px-2*rad);x<=px+2*rad;x++){
      const d=Math.hypot(x-px,y-py);if(d>2*rad)continue;
      const Yz=0.3+12.7*Math.exp(-(d*d)/(2*(0.7*rad)**2))*(0.85+0.15*Math.sin(x*0.9)*Math.cos(y*0.7));/* Ziel-Y nach Verstärkung, mit Struktur */
      const g=gainAt(x,y),o=(y*hd.w+x)*3,col=[1,0.077,0.05];/* R/G ≈ 13 */
      const Yc=0.2126*col[0]+0.7152*col[1]+0.0722*col[2];
      for(let c=0;c<3;c++)hd.rgb[o+c]=sk[c]+Yz/g*col[c]/Yc;
    }
    const sum=a=>{let h=0;for(let i=0;i<a.length;i++)h=(h*31+a[i])>>>0;return h};
    S.p.knie=false;const off16=toneRGB(hd.rgb,hd.w,hd.h,sc,16),off8=toneRGB(hd.rgb,hd.w,hd.h,sc,8);
    S.p.knie=true;const on16=toneRGB(hd.rgb,hd.w,hd.h,sc,16),on8=toneRGB(hd.rgb,hd.w,hd.h,sc,8);
    /* Protuberanzenbereich: aus = flach weiß im Rotkanal, an = Struktur, nichts über 1 */
    let rAusVoll=0,rAnVoll=0,n=0,rAnMin=1,rAnMax=0,farbe=0;
    for(let y=Math.floor(py-rad);y<=py+rad;y++)for(let x=Math.floor(px-rad);x<=px+rad;x++){
      if(Math.hypot(x-px,y-py)>rad)continue;const o=(y*hd.w+x)*3;n++;
      if(off16[o]>=65535)rAusVoll++;if(on16[o]>=65535)rAnVoll++;
      rAnMin=Math.min(rAnMin,on16[o]/65535);rAnMax=Math.max(rAnMax,on16[o]/65535);
      const ein=[hd.rgb[o]-sk[0],hd.rgb[o+1]-sk[1],hd.rgb[o+2]-sk[2]],aus=[on16[o],on16[o+1],on16[o+2]];
      farbe=Math.max(farbe,Math.abs(Math.log((aus[0]/Math.max(aus[1],1))/(ein[0]/ein[1])**S.p.sat)));
    }
    Object.assign(res,{prot:{n,rAusVoll:rAusVoll/n,rAnVoll:rAnVoll/n,rAnMin,rAnMax,farbtonAbweichungLn:farbe}});
    if(GPU.ok){S.p.knie=true;GPU.hdrSrc=null;const g=await gpuTone(hd);let m=0;for(let i=0;i<g.length;i++)m=Math.max(m,Math.abs(g[i]-on8[i]));res.gpuCpuMaxAn=m;
      S.p.knie=false;GPU.hdrSrc=null;const g2=await gpuTone(hd);m=0;for(let i=0;i<g2.length;i++)m=Math.max(m,Math.abs(g2[i]-off8[i]));res.gpuCpuMaxAus=m}
    else res.gpu='nicht verfügbar';
    /* (2) JSON ohne Knie-Schlüssel -> aus, gleiches Bild; (3) Werte außerhalb begrenzen */
    S.p.knie=true;const alt=JSON.parse(JSON.stringify(j));delete alt.parameter.knie;delete alt.parameter.knieK;delete alt.parameter.knieW;alt.version='2.24';
    const vor=JSON.stringify(S.p),mond={...S.moon};applyJSON(alt,'alt.json');S.moon=mond;/* Mond aus dem JSON ist auf 3 Stellen gerundet: hier nur das Knie vergleichen */const nach=JSON.parse(JSON.stringify(S.p));res.pDiff=Object.keys(nach).filter(k=>JSON.stringify(nach[k])!==JSON.stringify(JSON.parse(vor)[k]));res.altLaedtAus=S.p.knie===false&&!document.querySelector('#knie').checked;
    const alt16=toneRGB(hd.rgb,hd.w,hd.h,sc,16);res.altGleichAus=sum(alt16)===sum(off16);
    const neuj=JSON.parse(JSON.stringify(j));neuj.parameter.knie=true;neuj.parameter.knieK=1.5;neuj.parameter.knieW=2;applyJSON(neuj,'grenze.json');
    res.grenze={k:S.p.knieK,w:S.p.knieW,meldung:/begrenzt/.test(S.msg)};
    S.p.knie=true;S.p.knieK=0.9;S.p.knieW=14;
    const enc=a=>{const u=new Uint8Array(a.buffer,a.byteOffset,a.byteLength);let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)};
    const M=S.moon;
    res.daten={w:hd.w,h:hd.h,sc,G,bp:S.p.bp,ks:S.p.ks,gam:S.p.gam,sat:S.p.sat,gl:Array.from(gl),ibw:1/pr.bw,scx:sn.x/sc,scy:sn.y/sc,
      cx,cy,R,feather:1/sc,black:document.querySelector('#black').checked,cphi:Math.cos((M.phi||0)*Math.PI/180),sphi:Math.sin((M.phi||0)*Math.PI/180),iq:1/(M.q||1),
      sky:Array.from(sk),knieK:0.9,knieW:14};
    res.bin={hdr:enc(hd.rgb),on16:enc(on16),off16:enc(off16)};
    return res;
  });
  fs.writeFileSync(`${OUT}/hdr.f32`,Buffer.from(r.bin.hdr,'base64'));
  fs.writeFileSync(`${OUT}/an16.u16`,Buffer.from(r.bin.on16,'base64'));
  fs.writeFileSync(`${OUT}/aus16.u16`,Buffer.from(r.bin.off16,'base64'));
  fs.writeFileSync(`${OUT}/daten.json`,JSON.stringify(r.daten));
  delete r.bin;delete r.daten;
  const ok=[];
  const chk=(name,cond,info)=>{ok.push(!!cond);console.log((cond?'OK    ':'FEHLER')+' '+name+': '+info)};
  chk('Neue Sitzung: Knie an',neu.knie===true&&neu.haken,JSON.stringify(neu));
  chk('Export-JSON enthält knie, knieK, knieW',r.exportHatKnie,String(r.exportHatKnie));
  chk('Knie aus: Rot in der Protuberanz flach weiß (wie bisher)',r.prot.rAusVoll>0.9,`${(100*r.prot.rAusVoll).toFixed(0)} % R = 65535`);
  chk('Knie an: R nicht mehr am Anschlag (Struktur nur noch in den obersten Stufen, sichtbar erst mit der Strukturebene)',r.prot.rAnVoll<0.05&&r.prot.rAnMax>r.prot.rAnMin,`${(100*r.prot.rAnVoll).toFixed(1)} % R = 65535, R ${r.prot.rAnMin.toFixed(4)}…${r.prot.rAnMax.toFixed(4)}`);
  chk('Knie an: Farbton (R/G) erhalten',r.prot.farbtonAbweichungLn<0.01,`max |ln| ${r.prot.farbtonAbweichungLn.toExponential(2)}`);
  if(r.gpu)console.log('HINWEIS GPU '+r.gpu);
  else{chk('GPU = CPU (Knie an, 8 Bit)',r.gpuCpuMaxAn<=1,`max ${r.gpuCpuMaxAn} Stufen`);chk('GPU = CPU (Knie aus, 8 Bit)',r.gpuCpuMaxAus<=1,`max ${r.gpuCpuMaxAus} Stufen`)}
  chk('JSON ohne Knie-Schlüssel lädt „aus“',r.altLaedtAus,String(r.altLaedtAus));
  chk('… und ergibt dasselbe Bild wie „aus“',r.altGleichAus,String(r.altGleichAus)+' geänderte Parameter: '+r.pDiff.join(','));
  chk('knieK/knieW außerhalb werden begrenzt und gemeldet',r.grenze.k===0.98&&r.grenze.w===4&&r.grenze.meldung,JSON.stringify(r.grenze));
  await b.close();
  console.log(ok.every(Boolean)?'ALLES OK':'FEHLER vorhanden');process.exit(ok.every(Boolean)?0:1);
})();
