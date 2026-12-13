// Test für Tool v2.26: Serien-Registrierung auf geglätteten Log-Bildern (REG.SIG = 1 Arbeitspixel).
// Aufruf:  python scripts/serve.py --kein-browser &   dann   NODE_PATH=$(npm root -g) node tests/tool_v226.js [URL]
// Synthetische Korona (r^-4,5 mit 39 Winkelharmonischen und Radialwellen) auf Arbeitsauflösung 800×600, zweite
// Serie analytisch gedreht/verschoben, multiplikatives Rauschen 2 % bzw. 5 % (echte Fusion 9380 auf Arbeitsauflösung:
// 0,7–1,9 % bei 1,25–2,5 R). Ohne Glättung (σ 0, Stand bis v2.24) findet die Kostenfunktion wegen der bilinearen
// Interpolation Nebenminima (Drehung bis ±0,19° daneben); mit σ 1 muss die Drehung bei 2 % Rauschen auf ±0,03° stimmen.
// Letzter Fall: Versatz neben dem Suchraster und Mondhinweis 4 px daneben (Mondmaske der Serie verschoben).
const {chromium}=require('playwright');
const URL_=process.argv[2]||'http://127.0.0.1:8765/finsternis-fusion.html';
(async()=>{
  const b=await chromium.launch();const fail=[];
  const pg=await b.newPage();pg.on('pageerror',e=>{console.log('[pageerror]',e.message);fail.push('pageerror')});
  await pg.goto(URL_);await pg.waitForFunction(()=>window.__S&&typeof registerSeries==='function');
  const res=await pg.evaluate(()=>{
    const W=800,H=600,cx=400,cy=300,R=86.5,S0={W:__S.W,H:__S.H};__S.W=W;__S.H=H;
    let st=12345;const rnd=()=>{st=(Math.imul(st,1103515245)+12345)>>>0;return st/4294967296};
    const gau=()=>Math.sqrt(-2*Math.log(rnd()+1e-12))*Math.cos(2*Math.PI*rnd());
    const M=[],A=[],PH=[];for(let m=2;m<=40;m++){M.push(m);A.push(0.4/Math.pow(m,0.7)*(0.5+0.5*rnd()));PH.push(2*Math.PI*rnd())}
    const I=(x,y)=>{const r=Math.hypot(x-cx,y-cy)/R;if(r<=1)return 1e-4;const t=Math.atan2(y-cy,x-cx);
      let mod=1;for(let i=0;i<M.length;i++)mod+=0.6*A[i]*Math.cos(M[i]*t+PH[i]);return Math.pow(r,-4.5)*Math.max(mod,0.2)*(1+0.1*Math.cos(9*r))};
    const mk=(th,tx,ty,noise)=>{const T=th*Math.PI/180,ct=Math.cos(T),sn=Math.sin(T),o=new Float32Array(W*H*3);
      for(let y=0;y<H;y++)for(let x=0;x<W;x++){const u=x-cx-tx,v=y-cy-ty,val=I(ct*u+sn*v+cx,-sn*u+ct*v+cy)*(1+noise*gau()),p=(y*W+x)*3;o[p]=o[p+1]=o[p+2]=val}
      return o};
    const out=[];
    for(const noise of [0.02,0.05]){
      const ref=mk(0,0,0,noise);
      for(const [th,tx,ty,mh] of [[0,2,2,0],[0,2.5,1.5,0],[0.15,2,2,0],[0.6,17,12,0],[0.1,3.3,-1.7,4]]){
        const mov=mk(th,tx,ty,noise),row={noise,th,tx,ty,mh};
        for(const sig of [0,1]){REG.SIG=sig;const r=registerSeries(ref,{cx,cy,r:R},mov,{cx:cx+tx+mh,cy:cy+ty,r:R});
          row['s'+sig]={th:r.th*180/Math.PI,tx:r.tx,ty:r.ty}}
        out.push(row);
      }
    }
    REG.SIG=1;__S.W=S0.W;__S.H=S0.H;return {out,ver:VERSION};
  });
  console.log('Version',res.ver);
  for(const r of res.out){
    const f=s=>`${s.th.toFixed(4)}° (${s.tx.toFixed(3)}, ${s.ty.toFixed(3)})`;
    const e=Math.abs(r.s1.th-r.th),et=Math.hypot(r.s1.tx-r.tx,r.s1.ty-r.ty);
    console.log(`Rauschen ${r.noise*100} %, wahr ${r.th}° (${r.tx}, ${r.ty})${r.mh?`, Mondhinweis ${r.mh} px daneben`:''}: σ0 ${f(r.s0)} | σ1 ${f(r.s1)}  Fehler σ1 ${e.toFixed(4)}°, ${et.toFixed(3)} px`);
    if(r.noise<=0.02&&(e>0.03||et>0.05))fail.push(`Registrierung ${r.th}°/${r.tx},${r.ty}`);
    if(et>0.1)fail.push(`Versatz ${r.th}°/${r.tx},${r.ty} bei ${r.noise}`);
  }
  await b.close();console.log(fail.length?'FEHLER: '+fail.join(', '):'alles OK');process.exit(fail.length?1:0);
})();
