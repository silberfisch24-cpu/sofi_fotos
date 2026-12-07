// Test der Objektivkorrektur im Tool (v2.10) gegen das Skript (vollaufloesung/objektiv.py) und auf Vorzeichen.
// Aufruf:  python scripts/serve.py --kein-browser &   dann   node tests/tool_objektiv.js [URL]
// 1. lensProfile mit dem eingebauten Lensfun-Auszug = objektiv.py profil(..., quelle='lensfun') (Sollwerte unten,
//    erzeugt mit objektiv.py für 6984 × 4660 px, Pixelabstand 3,2005 µm).
// 2. parseLCP + lensProfile: optische Mitte x0 = ImageXCenter·B, y0 = ImageYCenter·H; fx = FocalLengthX·max(B, H);
//    im Hochformat (flip 6) wird die Mitte mitgedreht.
// 3. bayerOffsets: Photosite-Lage von Rot/Blau aus LibRaw filters (EOS 90D: RGGB) und flip (wie LibRaw flip_index:
//    Bit 4 vertauscht Zeile/Spalte, Bit 2 spiegelt die Zeile, Bit 1 die Spalte).
// 4. Synthetische Mondkante: Rot/Blau um bekannte Strecke verschoben → measureChannelLimbs findet sie (±0,08 px), chromaWarp nimmt sie
//    wieder heraus (Messung und Korrektur haben dasselbe Vorzeichen).
const {chromium}=require('playwright');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html';
const SOLL=[
  {f:300,N:8,vign:{k:[-0.191,-0.1128,-0.0227],fx:6759.352492668001,x0:3491.5,y0:2329.5},tca:{rot:[0.9998321,0,-2.32e-05,0,0],blau:[0.999892,0,-1.09e-05,0,0],fx:2336.0835850706744}},
  {f:250,N:6.3,vign:{k:[-0.247575,-0.76935,0.4866583333333333],fx:6759.352492668001,x0:3491.5,y0:2329.5},tca:{rot:[0.99994345,0,-2.63e-05,0,0],blau:[0.99987115,0,6.2e-06,0,0],fx:2336.0835850706744}}];
const LCP=`<?xml version="1.0" encoding="UTF-8"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:stCamera="http://ns.adobe.com/photoshop/1.0/camera-profile">
<photoshop:CameraProfiles><rdf:Seq><rdf:li rdf:parseType="Resource">
<stCamera:Lens>EF70-300mm f/4-5.6L IS USM</stCamera:Lens><stCamera:SensorFormatFactor>1.613</stCamera:SensorFormatFactor>
<stCamera:FocalLength>300</stCamera:FocalLength><stCamera:FocusDistance>10000</stCamera:FocusDistance><stCamera:ApertureValue>6.0</stCamera:ApertureValue>
<stCamera:PerspectiveModel rdf:parseType="Resource"><stCamera:FocalLengthX>13.4234</stCamera:FocalLengthX>
<stCamera:ImageXCenter>0.53</stCamera:ImageXCenter><stCamera:ImageYCenter>0.46</stCamera:ImageYCenter>
<stCamera:VignetteModel rdf:parseType="Resource"><stCamera:VignetteModelParam1>-12.0</stCamera:VignetteModelParam1><stCamera:VignetteModelParam2>30.0</stCamera:VignetteModelParam2></stCamera:VignetteModel>
<stCamera:ChromaticRedGreenModel rdf:parseType="Resource"><stCamera:ScaleFactor>0.99985</stCamera:ScaleFactor><stCamera:RadialDistortParam1>-2.0</stCamera:RadialDistortParam1></stCamera:ChromaticRedGreenModel>
<stCamera:ChromaticBlueGreenModel rdf:parseType="Resource"><stCamera:ScaleFactor>1.0001</stCamera:ScaleFactor></stCamera:ChromaticBlueGreenModel>
</stCamera:PerspectiveModel></rdf:li></rdf:Seq></photoshop:CameraProfiles></rdf:Description></rdf:RDF></x:xmpmeta>`;
(async()=>{
  const b=await chromium.launch(),pg=await b.newPage();
  pg.on('pageerror',e=>console.log('[pageerror]',e.message));
  await pg.goto(URL_);
  const r=await pg.evaluate(({SOLL,LCP})=>{
    const out={};const ex={lens:'EF70-300mm f/4-5.6L IS USM',pix:0.0032005},W=6984,H=4660,rel=(a,b)=>Math.abs(a-b)/Math.max(1e-12,Math.abs(b));
    let e1=0;
    for(const s of SOLL){const p=lensProfile({...ex,focal:s.f,N:s.N},W,H,null);
      s.vign.k.forEach((v,i)=>e1=Math.max(e1,Math.abs(p.vign.k[i]-v)));e1=Math.max(e1,rel(p.vign.fx,s.vign.fx)*1e-3,Math.abs(p.vign.x0-s.vign.x0),Math.abs(p.vign.y0-s.vign.y0));
      s.tca.rot.forEach((v,i)=>e1=Math.max(e1,Math.abs(p.tca.rot[i]-v)*1e3));s.tca.blau.forEach((v,i)=>e1=Math.max(e1,Math.abs(p.tca.blau[i]-v)*1e3));e1=Math.max(e1,rel(p.tca.fx,s.tca.fx)*1e-3)}
    out.lensfun={ok:e1<1e-9,maxAbw:e1};
    const lcp={name:'test.lcp',...parseLCP(LCP)},pl=lensProfile({...ex,focal:300,N:8},W,H,lcp);
    const x0=(W-1)/2+0.03*W,y0=(H-1)/2-0.04*H,fx=13.4234*W;
    out.lcp={ok:Math.abs(pl.vign.x0-x0)<2&&Math.abs(pl.vign.y0-y0)<2&&Math.abs(pl.tca.y0-y0)<2&&rel(pl.vign.fx,fx)<3e-3&&pl.vign.k[0]===-12&&Math.abs(pl.tca.rot[2]+0.99985*2)<1e-12,
      x0:pl.vign.x0,y0:pl.vign.y0,soll:[x0,y0],fx:pl.vign.fx,fxSoll:fx};
    /* Hochformat (flip 6, Bild 4660 × 6984): Sensor-Versatz (+0,03 B, −0,04 H) wird zu (+0,04 H, +0,03 B) */
    const p6=lensProfile({...ex,focal:300,N:8},H,W,lcp,6),x6=(H-1)/2+0.04*H,y6=(W-1)/2+0.03*W;
    out.lcpHochformat={ok:Math.abs(p6.vign.x0-x6)<2&&Math.abs(p6.vign.y0-y6)<2,x0:p6.vign.x0,y0:p6.vign.y0,soll:[x6,y6]};
    const f90=3031741620,o0=bayerOffsets(f90,0),o3=bayerOffsets(f90,3),o6=bayerOffsets(f90,6);
    out.bayer={ok:''+o0.R==='-0.5,-0.5'&&''+o0.B==='0.5,0.5'&&''+o3.R==='0.5,0.5'&&''+o6.R==='0.5,-0.5'&&bayerOffsets(9,0)===null,o0,o3,o6};
    // 4. synthetische Kante: Arbeitsbild 600×400 aus Halbbild 600×400 (F = 2 Sensorpixel je Arbeitspixel)
    const sw=S.W,sh=S.H,sp=S.p.hi;S.W=600;S.H=400;S.p.hi=0.92;
    const P=S.W*S.H,cam=new Float32Array(P*3),cx=300.3,cy=199.6,R0=100,sR=[0.6,-0.4],sB=[-0.3,0.5];
    const edge=d=>0.02+0.5/(1+Math.exp(-d/0.8));
    for(let y=0;y<S.H;y++)for(let x=0;x<S.W;x++){const o=(y*S.W+x)*3;
      cam[o]=edge(Math.hypot(x-cx-sR[0],y-cy-sR[1])-R0);cam[o+1]=edge(Math.hypot(x-cx,y-cy)-R0);cam[o+2]=edge(Math.hypot(x-cx-sB[0],y-cy-sB[1])-R0)}
    const fr={cam,clip:new Uint8Array(P),mx:new Uint16Array(P),dx:0,dy:0},moon={cx,cy,r:R0,q:1,phi:0};
    const m1=measureChannelLimbs(fr,moon);
    const L={srcW:600,srcH:400,prof:null,ofs:{R:[0,0],B:[0,0]}};
    chromaWarp(cam,L,{angewandt:true,Rv:[2*m1.dR[0],2*m1.dR[1]],Bv:[2*m1.dB[0],2*m1.dB[1]]},false);
    const m2=measureChannelLimbs(fr,moon);
    S.W=sw;S.H=sh;S.p.hi=sp;
    const e4=Math.max(Math.abs(m1.dR[0]-sR[0]),Math.abs(m1.dR[1]-sR[1]),Math.abs(m1.dB[0]-sB[0]),Math.abs(m1.dB[1]-sB[1]));
    const r4=Math.max(...m2.dR.map(Math.abs),...m2.dB.map(Math.abs));
    // Grenzen in Arbeitspixeln: Randsuche ±0,08 (Subpixel-Raster), wie die 0,2-Sensorpixel-Grenze im Skript-Test
    out.kante={ok:e4<0.08&&r4<0.08,gemessen:{R:m1.dR,B:m1.dB},soll:{R:sR,B:sB},rest:{R:m2.dR,B:m2.dB}};
    return out;
  },{SOLL,LCP});
  console.log(JSON.stringify(r,null,1));
  await b.close();
  const ok=Object.values(r).every(v=>v.ok);
  console.log(ok?'OK':'FEHLER');process.exit(ok?0:1);
})();
