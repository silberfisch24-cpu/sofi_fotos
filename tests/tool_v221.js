// Test für Tool v2.21: Zoom und Verschieben in der Vorschau (reine Anzeige).
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_v221.js [URL]
// Läuft mit devicePixelRatio 1 und 1,25 (Windows-Skalierung 125 %). Gibt am Ende einen Prüfwert der entwickelten
// Bilddaten aus; derselbe Wert mit der Vorversion belegt, dass Zoom die Rechnung nicht verändert.
const {chromium}=require('playwright');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html';
(async()=>{
  const b=await chromium.launch({args:['--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--enable-features=Vulkan']});
  const fail=[];const ok=(c,m)=>{console.log((c?'OK   ':'FEHLER ')+m);if(!c)fail.push(m)};
  for(const dpr of [1,1.25]){
    console.log(`--- devicePixelRatio ${dpr}`);
    const pg=await b.newPage({viewport:{width:1500,height:950},deviceScaleFactor:dpr});
    pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
    await pg.goto(URL_);
    const idle=()=>pg.waitForFunction(()=>window.__S&&!__S.busy&&!__S.pipe&&__S.hdr&&document.querySelector('#busy').hidden,null,{timeout:300000,polling:300});
    await pg.click('text=Demo');await pg.waitForTimeout(500);await idle();await pg.waitForTimeout(1500);await idle();
    const hash=()=>pg.evaluate(()=>{const a=resultRGBA();let h=2166136261;for(let i=0;i<a.length;i++){h^=a[i];h=Math.imul(h,16777619)>>>0}
      const c=document.querySelector('#cv'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let g=2166136261;for(let i=0;i<d.length;i+=7){g^=d[i];g=Math.imul(g,16777619)>>>0}
      return {res:h.toString(16),cv:g.toString(16),hdr:__S.hdr}});
    const h0=await hash();console.log('Prüfwert Ergebnis',h0.res);
    await pg.evaluate(()=>{window.__hdr0=__S.hdr});
    const st=await pg.$('#stage'),sb=await st.boundingBox();
    /* (1) Mausrad: Fixpunkt unter dem Zeiger */
    const mx=sb.x+sb.width*0.6,my=sb.y+sb.height*0.45;
    const before=await pg.evaluate(([x,y])=>relAt(x,y),[mx,my]);
    await pg.mouse.move(mx,my);
    for(let i=0;i<6;i++){await pg.mouse.wheel(0,-100);await pg.waitForTimeout(60)}
    const after=await pg.evaluate(([x,y])=>({p:relAt(x,y),z:__S.zoom,W:__S.W}),[mx,my]);
    ok(Math.abs(after.p[0]-before[0])*after.W<1.5&&Math.abs(after.p[1]-before[1])*after.W<1.5,`Fixpunkt Mausrad (Abw. ${((after.p[0]-before[0])*after.W).toFixed(2)}/${((after.p[1]-before[1])*after.W).toFixed(2)} px, Zoom ${Number(after.z).toFixed(3)})`);
    /* (2) Zoom ändert keine Bilddaten, kein Neurechnen */
    const h1=await hash();ok(h1.res===h0.res&&h1.cv===h0.cv&&await pg.evaluate(()=>__S.hdr===window.__hdr0),'Bilddaten/Histogrammquelle unverändert');
    /* (3) 100 % / 400 %: CSS-Größe = Arbeitspixel/DPR, Pixelansicht ab 2 Gerätepixeln, Mond-Klick-Koordinate */
    for(const z of ['1','4']){
      await pg.selectOption('#zoom',z);await pg.waitForTimeout(100);
      const g=await pg.evaluate(()=>{const r=document.querySelector('#wrap').getBoundingClientRect();return {w:r.width,W:__S.W,px:document.querySelector('#wrap').classList.contains('px'),m:[__S.moon.cx,__S.moon.cy]}});
      ok(Math.abs(g.w-g.W*Number(z)/dpr)<1,`${z*100} %: Breite ${g.w.toFixed(1)} CSS-px = ${g.W}·${z}/${dpr}`);
      ok(g.px===(Number(z)>=2),`${z*100} %: Pixelansicht ${g.px}`);
      /* Zielpunkt etwas neben der Mondmitte in die Bühnenmitte holen und anklicken */
      const tgt=[g.m[0]+7.3,g.m[1]-4.6];
      await pg.evaluate(t=>{__S.viewC=[t[0]/__S.W,t[1]/__S.H];layoutCanvas();window.__pk=null;window.fitMoon=a=>{window.__pk=a}},tgt);
      const sp=await pg.evaluate(t=>{const r=document.querySelector('#wrap').getBoundingClientRect();return [r.left+t[0]/__S.W*r.width,r.top+t[1]/__S.H*r.height]},tgt);
      await pg.click('#clickmoon');await pg.mouse.click(sp[0],sp[1]);await pg.waitForTimeout(200);
      const pk=await pg.evaluate(()=>window.__pk);
      ok(pk&&Math.hypot(pk[0]-tgt[0],pk[1]-tgt[1])<1.5*dpr/Number(z)/* Mausklick landet auf ganzen CSS-Pixeln */,`${z*100} %: Mond-Klick bei ${pk&&pk.map(v=>v.toFixed(2))} (Ziel ${tgt.map(v=>v.toFixed(2))})`);
      await idle();
    }
    const h3=await hash();
    /* (4) Bühnengröße ändert sich (Leisten aus): Bildmitte bleibt */
    const c0=await pg.evaluate(()=>{const [x,y]=stageMid();return relAt(x,y)});
    await pg.evaluate(()=>{document.activeElement&&document.activeElement.blur()});await pg.keyboard.press('Tab');await pg.waitForTimeout(300);
    const c1=await pg.evaluate(()=>{const [x,y]=stageMid();return {p:relAt(x,y),W:__S.W,np:document.body.classList.contains('nopanel')}});
    ok(c1.np&&Math.hypot(c1.p[0]-c0[0],c1.p[1]-c0[1])*c1.W<1.5,`Leisten ausblenden: Mitte gehalten (${(Math.hypot(c1.p[0]-c0[0],c1.p[1]-c0[1])*c1.W).toFixed(2)} px)`);
    await pg.keyboard.press('Tab');await pg.waitForTimeout(300);
    /* (5) Verschieben mit mittlerer Maustaste und Leertaste */
    const s0=await pg.evaluate(()=>[document.querySelector('#stage').scrollLeft,document.querySelector('#stage').scrollTop]);
    await pg.mouse.move(mx,my);await pg.mouse.down({button:'middle'});await pg.mouse.move(mx-80,my-50,{steps:4});await pg.mouse.up({button:'middle'});
    const s1=await pg.evaluate(()=>[document.querySelector('#stage').scrollLeft,document.querySelector('#stage').scrollTop]);
    ok(Math.abs(s1[0]-s0[0]-80)<2&&Math.abs(s1[1]-s0[1]-50)<2,`mittlere Maustaste verschiebt (${s1[0]-s0[0]}, ${s1[1]-s0[1]})`);
    await pg.keyboard.down('Space');await pg.mouse.down();await pg.mouse.move(mx-20,my-10,{steps:4});await pg.mouse.up();await pg.keyboard.up('Space');
    const s2=await pg.evaluate(()=>[document.querySelector('#stage').scrollLeft,document.querySelector('#stage').scrollTop,__S.pick]);
    ok(Math.abs(s2[0]-s1[0]+60)<2&&Math.abs(s2[1]-s1[1]+40)<2,`Leertaste + Ziehen verschiebt (${s2[0]-s1[0]}, ${s2[1]-s1[1]})`);
    /* (6) Leertaste im Regler und Rad über der Leiste zoomen/verschieben nicht */
    await pg.focus('#s_gam');await pg.keyboard.down('Space');
    const pan=await pg.evaluate(()=>document.querySelector('#stage').classList.contains('pan'));await pg.keyboard.up('Space');
    ok(!pan,'Leertaste mit Fokus im Regler: kein Verschieben');
    const z0=await pg.evaluate(()=>__S.zoom);const rb=await (await pg.$('#s_gam')).boundingBox();
    await pg.mouse.move(rb.x+5,rb.y+3);await pg.mouse.wheel(0,-100);await pg.waitForTimeout(100);
    ok(await pg.evaluate(()=>__S.zoom)===z0,'Rad über der rechten Leiste zoomt nicht');
    /* (7) Doppelklick: 100 % ↔ Einpassen; Rauszoomen unter Einpassen rastet ein */
    await pg.mouse.dblclick(mx,my);await pg.waitForTimeout(100);
    ok(await pg.evaluate(()=>__S.zoom==='fit'),'Doppelklick → Einpassen');
    await pg.mouse.dblclick(mx,my);await pg.waitForTimeout(100);
    ok(await pg.evaluate(()=>__S.zoom===1),'Doppelklick → 100 %');
    await pg.mouse.move(mx,my);for(let i=0;i<30;i++)await pg.mouse.wheel(0,100);await pg.waitForTimeout(100);
    ok(await pg.evaluate(()=>__S.zoom==='fit'&&document.querySelector('#zoom').value==='fit'),'Rauszoomen endet bei Einpassen');
    await pg.selectOption('#zoom','4');await pg.mouse.move(mx,my);for(let i=0;i<30;i++)await pg.mouse.wheel(0,100);await pg.waitForTimeout(100);
    ok(await pg.evaluate(()=>__S.zoom==='fit'),'Rauszoomen von 400 % rastet bei Einpassen ein');
    /* (8) Arbeitsauflösung ändert sich: gleicher Ausschnitt (Zoom umgerechnet) */
    await pg.selectOption('#zoom','2');
    const w0=await pg.evaluate(()=>{const W=__S.W;__S.zoomW=W*1400/1800;layoutCanvas();return {z:__S.zoom,W}});
    ok(Math.abs(w0.z-2*1400/1800)<1e-9,`andere Arbeitsauflösung: Zoom umgerechnet (${w0.z.toFixed(3)})`);
    const h2=await hash();ok(h2.res===h3.res&&h2.cv===h3.cv,'Prüfwert nach Verschieben/Leisten/Doppelklick/Auflösung unverändert');
    await pg.close();
  }
  await b.close();
  console.log(fail.length?`${fail.length} FEHLER`:'alle Prüfungen bestanden');process.exit(fail.length?1:0);
})();
