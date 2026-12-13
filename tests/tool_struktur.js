// Protuberanzen-Struktur (Tool v2.28). Aufruf wie tool_regression.js:
//   python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_struktur.js [URL] [Ausgabeordner]
// Prüft im Tool: (1) neue Sitzung: Struktur an, Export-JSON enthält struktur/strukturA/strukturLuft; (2) Maske nur
// außerhalb des Mondes und unter 1,5 R, außerhalb der Maske Bild bitgleich zu „nur Knie“; (3) in der Protuberanz mehr
// Umfang, Farbton erhalten; (4) GPU = CPU mit Struktur (SwiftShader); (5) JSON ohne „struktur“ lädt aus, gleiches Bild;
// (6) Stärke/Luft außerhalb werden begrenzt und gemeldet; (7) Zwischenspeicher: Stärke ändern rechnet die Karte nicht neu.
// Schreibt die Eingaben (Daten der Tonkurve, ungefilterte Fusion), die Karte und das 16-Bit-Ergebnis für
// vollaufloesung/tests/struktur_test.py (Tool = Skript).
const {chromium}=require('playwright');const fs=require('fs');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html',OUT=process.argv[3]||'struktur_test';
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const pg=await b.newPage({viewport:{width:1500,height:950}});
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
  const neu=await pg.evaluate(()=>({st:__S.p.struktur,a:__S.p.strukturA,h:__S.p.strukturLuft,haken:document.querySelector('#struktur').checked}));
  await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();await pg.waitForTimeout(1000);await idle();
  fs.mkdirSync(OUT,{recursive:true});
  const r=await pg.evaluate(async()=>{
    const S=__S,hd=S.hdr,lin=S.hdrLin,res={};S.p.ks=7;S.p.gam=0.65;S.p.sat=1.2;S.p.knie=true;
    const j=paramsJSON();res.exportHat=j.parameter.struktur===true&&'strukturA' in j.parameter&&'strukturLuft' in j.parameter;
    /* rote „Protuberanz“ mit Innenstruktur am linken Mondrand, in beiden Bildern (gefiltert und ungefiltert) gleich */
    const sc=hd.s,cx=S.moon.cx/sc,cy=S.moon.cy/sc,R=S.moon.r/sc,w=hd.w;
    const gl=gainLUT(),pr=S.prof,sn=sunC(),G=Math.pow(2,S.p.ev),sk=skyRGB();
    const gainAt=(x,y)=>{const q=clamp(Math.hypot(x-sn.x/sc,y-sn.y/sc)/pr.bw-0.5,0,gl.length-1),b=q|0,u=q-b;return G*(gl[b]*(1-u)+gl[Math.min(gl.length-1,b+1)]*u)};
    const px=cx-1.12*R,py=cy,rad=0.12*R,col=[1,0.077,0.05],Yc=0.2126*col[0]+0.7152*col[1]+0.0722*col[2];
    const fremd=hd.rgb===lin.rgb?null:lin.rgb;
    for(let y=Math.floor(py-2*rad);y<=py+2*rad;y++)for(let x=Math.floor(px-2*rad);x<=px+2*rad;x++){
      const d=Math.hypot(x-px,y-py);if(d>2*rad)continue;
      const Yz=0.3+10*Math.exp(-(d*d)/(2*(0.7*rad)**2))*(0.7+0.3*Math.sin(x*0.8)*Math.cos(y*0.6));
      const g=gainAt(x,y),o=(y*w+x)*3;
      for(let c=0;c<3;c++){const v=sk[c]+Yz/g*col[c]/Yc;hd.rgb[o+c]=v;if(fremd)fremd[o+c]=v}
    }
    S.strCache=null;GPU.hdrSrc=null;
    const sum=a=>{let h=0;for(let i=0;i<a.length;i++)h=(h*31+a[i])>>>0;return h};
    S.p.struktur=true;S.p.strukturA=1;S.p.strukturLuft=0.4;
    const C=strukturKarte(hd);res.karte={n:C.n,bw:C.bw,bh:C.bh,grob:C.grob,sigmaPx:STR.SIG*R};
    const on16=toneRGB(hd.rgb,hd.w,hd.h,sc,16,{struktur:C}),on8=toneRGB(hd.rgb,hd.w,hd.h,sc,8,{struktur:C});
    const off16=toneRGB(hd.rgb,hd.w,hd.h,sc,16),off8=toneRGB(hd.rgb,hd.w,hd.h,sc,8);
    /* (7) Zwischenspeicher */
    S.p.strukturA=1.3;res.cacheGleich=strukturKarte(hd)===C;S.p.strukturA=1;
    S.p.knie=false;res.ohneKnieAus=strukturKarte(hd)===null;S.p.knie=true;
    /* (2) Maske: Ort; außerhalb bitgleich */
    const md=moonMetric(sc);let innen=0,aussen=0,diffAussen=0;
    for(let y=0;y<C.bh;y++)for(let x=0;x<C.bw;x++){const v=C.m[y*C.bw+x];if(!(v>0))continue;const d=md(x+C.x0,y+C.y0);if(d<=R)innen++;if(d>=1.55*R)aussen++}
    for(let y=0;y<hd.h;y++)for(let x=0;x<w;x++){const xx=x-C.x0,yy=y-C.y0;const inM=xx>=0&&yy>=0&&xx<C.bw&&yy<C.bh&&C.m[yy*C.bw+xx]>0;
      if(inM)continue;const o=(y*w+x)*3;if(on16[o]!==off16[o]||on16[o+1]!==off16[o+1]||on16[o+2]!==off16[o+2])diffAussen++}
    res.maske={innen,aussen,diffAussen};
    /* (3) Umfang im hellsten Kanal und Farbton im Kern (Radius 0,6 rad) */
    const va=[],vb=[];let farbe=0;
    for(let y=Math.floor(py-rad);y<=py+rad;y++)for(let x=Math.floor(px-rad);x<=px+rad;x++){
      if(Math.hypot(x-px,y-py)>0.6*rad)continue;const o=(y*w+x)*3;
      va.push(Math.max(on16[o],on16[o+1],on16[o+2]));vb.push(Math.max(off16[o],off16[o+1],off16[o+2]));
      farbe=Math.max(farbe,Math.abs(Math.log((on16[o]/Math.max(on16[o+1],1))/(off16[o]/Math.max(off16[o+1],1)))))}
    const ev=a=>{a.sort((p,q)=>p-q);return Math.log2(a[Math.floor(0.95*(a.length-1))]/Math.max(1,a[Math.floor(0.05*(a.length-1))]))};
    res.prot={n:va.length,evAn:ev(va),evAus:ev(vb),farbe};
    if(GPU.ok){GPU.hdrSrc=null;const g=await gpuTone(hd);let m=0;for(let i=0;i<g.length;i++)m=Math.max(m,Math.abs(g[i]-on8[i]));res.gpuCpuAn=m;
      S.p.struktur=false;GPU.hdrSrc=null;const g2=await gpuTone(hd);m=0;for(let i=0;i<g2.length;i++)m=Math.max(m,Math.abs(g2[i]-off8[i]));res.gpuCpuAus=m;S.p.struktur=true}
    else res.gpu='nicht verfügbar';
    /* (5) altes JSON (Tool 2.25, mit Knie, ohne Struktur) */
    const alt=JSON.parse(JSON.stringify(j));delete alt.parameter.struktur;delete alt.parameter.strukturA;delete alt.parameter.strukturLuft;alt.version='2.25';
    const mond={...S.moon};applyJSON(alt,'alt.json');S.moon=mond;
    res.altAus=S.p.struktur===false&&!document.querySelector('#struktur').checked;
    const alt16=toneRGB(hd.rgb,hd.w,hd.h,sc,16,{struktur:strukturKarte(hd)});res.altGleich=sum(alt16)===sum(off16);
    /* (6) Grenzen */
    const gj=JSON.parse(JSON.stringify(j));gj.parameter.strukturA=3;gj.parameter.strukturLuft=1.5;applyJSON(gj,'grenze.json');S.moon=mond;
    res.grenze={a:S.p.strukturA,h:S.p.strukturLuft,meldung:/begrenzt/.test(S.msg)};
    S.p.struktur=true;S.p.strukturA=1;S.p.strukturLuft=0.4;
    const enc=a=>{const u=new Uint8Array(a.buffer,a.byteOffset,a.byteLength);let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)};
    const M=S.moon;
    res.daten={w:hd.w,h:hd.h,sc,G,bp:S.p.bp,ks:S.p.ks,gam:S.p.gam,sat:S.p.sat,gl:Array.from(gl),ibw:1/pr.bw,scx:sn.x/sc,scy:sn.y/sc,
      cx,cy,R,feather:1/sc,black:document.querySelector('#black').checked,cphi:Math.cos((M.phi||0)*Math.PI/180),sphi:Math.sin((M.phi||0)*Math.PI/180),iq:1/(M.q||1),
      sky:Array.from(sk),knieK:S.p.knieK,knieW:S.p.knieW,a:1,luft:0.4,x0:C.x0,y0:C.y0,bw:C.bw,bh:C.bh};
    res.bin={hdr:enc(hd.rgb),lin:enc(lin.rgb),m:enc(C.m),S:enc(C.S),on16:enc(on16),off16:enc(off16)};
    return res;
  });
  for(const [k,f] of [['hdr','hdr.f32'],['lin','lin.f32'],['m','m.f32'],['S','S.f32'],['on16','an16.u16'],['off16','aus16.u16']])fs.writeFileSync(`${OUT}/${f}`,Buffer.from(r.bin[k],'base64'));
  fs.writeFileSync(`${OUT}/daten.json`,JSON.stringify(r.daten));
  delete r.bin;delete r.daten;
  const ok=[];
  const chk=(name,cond,info)=>{ok.push(!!cond);console.log((cond?'OK    ':'FEHLER')+' '+name+': '+info)};
  chk('Neue Sitzung: Struktur an (1 / 0,4)',neu.st===true&&neu.haken&&neu.a===1&&neu.h===0.4,JSON.stringify(neu));
  chk('Export-JSON enthält struktur, strukturA, strukturLuft',r.exportHat,String(r.exportHat));
  chk('Maske vorhanden',r.karte.n>20,JSON.stringify(r.karte));
  chk('Maske nicht im Mond und nicht über 1,55 R',r.maske.innen===0&&r.maske.aussen===0,JSON.stringify(r.maske));
  chk('Außerhalb der Maske bitgleich zu „nur Knie“',r.maske.diffAussen===0,`${r.maske.diffAussen} Pixel anders`);
  chk('Protuberanz: mehr Umfang im hellsten Kanal',r.prot.evAn>r.prot.evAus+0.2,`${r.prot.evAus.toFixed(2)} → ${r.prot.evAn.toFixed(2)} EV (p5–p95, ${r.prot.n} px)`);
  chk('Protuberanz: Farbton (R/G) erhalten',r.prot.farbe<0.02,`max |ln| ${r.prot.farbe.toExponential(2)}`);
  chk('Ohne Lichter-Knie keine Strukturebene',r.ohneKnieAus,String(r.ohneKnieAus));
  chk('Stärke ändern: Karte aus dem Zwischenspeicher',r.cacheGleich,String(r.cacheGleich));
  if(r.gpu)console.log('HINWEIS GPU '+r.gpu);
  else{chk('GPU = CPU (Struktur an, 8 Bit)',r.gpuCpuAn<=1,`max ${r.gpuCpuAn} Stufen`);chk('GPU = CPU (Struktur aus, 8 Bit)',r.gpuCpuAus<=1,`max ${r.gpuCpuAus} Stufen`)}
  chk('JSON ohne Struktur-Schlüssel lädt „aus“',r.altAus,String(r.altAus));
  chk('… und ergibt dasselbe Bild wie „aus“',r.altGleich,String(r.altGleich));
  chk('Stärke/Luft außerhalb werden begrenzt und gemeldet',r.grenze.a===2&&r.grenze.h===1.2&&r.grenze.meldung,JSON.stringify(r.grenze));
  console.log('Karte: σ = '+r.karte.sigmaPx.toFixed(2)+' Arbeitspixel'+(r.karte.grob?' (Hinweis „erst ab RAW halbe Größe“ aktiv)':''));
  await b.close();
  console.log(ok.every(Boolean)?'ALLES OK':'FEHLER vorhanden');process.exit(ok.every(Boolean)?0:1);
})();
