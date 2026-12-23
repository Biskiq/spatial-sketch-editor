// One scene, one camera. Every specimen on the page is drawn over this.
(function (G) {
const W = 960, H = 600;
const eye = [8.9, 4.75, 9.3], look = [3.25, 1.0, 1.45], fov = 33;
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]], dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>{const l=Math.hypot(...a);return a.map(v=>v/l)};
const F=norm(sub(look,eye)), R=norm(cross(F,[0,1,0])), U=cross(R,F), K=(H/2)/Math.tan(fov*Math.PI/360);
const P=p=>{const d=sub(p,eye),z=dot(d,F);return [W/2+K*dot(d,R)/z, H/2-K*dot(d,U)/z]};
const n=v=>+v.toFixed(1);
const path=(pts,close=true)=>'M'+pts.map(p=>{const q=P(p);return n(q[0])+' '+n(q[1])}).join('L')+(close?'Z':'');
const arch=(z,x0=3.35,x1=5.25,sp=1.62)=>{const r=(x1-x0)/2,c=(x0+x1)/2,a=[[x0,0,z],[x0,sp,z]];
  for(let i=1;i<18;i++){const t=Math.PI-Math.PI*i/18;a.push([c+r*Math.cos(t),sp+r*Math.sin(t),z])}
  a.push([x1,sp,z],[x1,0,z]);return a};
// box faces that can be seen from this camera: top, +x, +z
const box=(x0,y0,z0,x1,y1,z1)=>({top:[[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1]],
  right:[[x1,y0,z0],[x1,y1,z0],[x1,y1,z1],[x1,y0,z1]],front:[[x0,y0,z1],[x0,y1,z1],[x1,y1,z1],[x1,y0,z1]]});
let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
const LIGHT={
 day:{sky:['#dfe9dc','#c3d6bf'],lawn:'#9db07a',leaf:['#5f7f4c','#76955a','#4c6b41','#8caa66','#a7bd7c'],trunk:'#6d5a43',
  wall:['#efe7d8','#f7f1e6','#d9cdb9'],left:['#e3d8c5','#f3ecdf','#cbbda6'],reveal:'#cfc1aa',floor:['#b98d61','#a87c52'],plank:'#8f6640',sun:'#ffe9b8',sunA:.5,
  oak:['#c8935b','#9d6c3e','#b37f4b'],stool:['#7d5a3c','#5a3f29','#6b4c32'],plinth:['#ece5d8','#bdb19d','#d5cab8'],vase:['#8f9d86','#6e7d68'],pot:['#c07a55','#9a5c3d'],shadow:'#5b3d22',shA:.28,lamp:'#2f352f',glow:0},
 night:{sky:['#16232a','#1d3130'],lawn:'#1c2f24',leaf:['#1f3a2c','#294a35','#172d24','#335a3f','#24422f'],trunk:'#1b1d18',
  wall:['#4b4336','#5b5142','#2f2a22'],left:['#3a342a','#4d4538','#28231c'],reveal:'#2c271f',floor:['#4a3423','#3c2a1c'],plank:'#2c1d12',sun:'#ffb35c',sunA:0,
  oak:['#a06c3a','#4d3219','#70491f'],stool:['#4b3421','#26190f','#35240f'],plinth:['#6b6151','#37312a','#50483b'],vase:['#55604f','#363f34'],pot:['#6d4028','#42261a'],shadow:'#0d0804',shA:.5,lamp:'#d8a45a',glow:1}};
function leaves(cx,cy,rx,ry,count,cols,s=1){let o='';for(let i=0;i<count;i++){const a=rnd()*6.283,d=Math.sqrt(rnd()),x=cx+Math.cos(a)*d*rx,y=cy+Math.sin(a)*d*ry;
  const L=(5+rnd()*7)*s;o+=`<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(L)}" ry="${n(L*.42)}" transform="rotate(${Math.round(rnd()*180)} ${n(x)} ${n(y)})" fill="${cols[Math.floor(rnd()*cols.length)]}"/>`}return o}
const blob=(cx,cy,rx,ry,c)=>`<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${rx}" ry="${ry}" fill="${c}"/>`;
const faces=(b,c)=>`<path d="${path(b.top)}" fill="${c[0]}"/><path d="${path(b.right)}" fill="${c[1]}"/><path d="${path(b.front)}" fill="${c[2]}"/>`;
const T={x0:1.95,x1:3.75,z0:2.25,z1:3.2,h:.76};
const leg=.09, ins=.07;
const tableBoxes=[[T.x0+ins,0,T.z0+ins],[T.x1-ins-leg,0,T.z0+ins],[T.x0+ins,0,T.z1-ins-leg],[T.x1-ins-leg,0,T.z1-ins-leg]].map(([x,y,z])=>box(x,0,z,x+leg,T.h-.07,z+leg));
const apron=box(T.x0+ins,T.h-.19,T.z0+ins,T.x1-ins,T.h-.07,T.z1-ins), top=box(T.x0,T.h-.07,T.z0,T.x1,T.h,T.z1);
const tableParts=[...tableBoxes,apron,top];
const S={x:4.75,z:3.15,r:.24,h:.48};
const disc=(x,y,z,r,k=28)=>Array.from({length:k},(_,i)=>[x+r*Math.cos(i/k*6.2832),y,z+r*Math.sin(i/k*6.2832)]);
const hull=pts=>{const p=pts.slice().sort((a,b)=>a[0]-b[0]||a[1]-b[1]),c=(o,a,b)=>(a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]),h=(q)=>{const r=[];for(const x of q){while(r.length>1&&c(r[r.length-2],r[r.length-1],x)<=0)r.pop();r.push(x)}r.pop();return r};return h(p).concat(h(p.reverse()))};
const d2=q=>'M'+q.map(p=>n(p[0])+' '+n(p[1])).join('L')+'Z';
const seat=()=>d2(hull([...disc(S.x,S.h,S.z,S.r),...disc(S.x,S.h-.07,S.z,S.r)].map(P)));
const stoolLegs=[0,1,2].map(i=>{const a=i*2.094+.5,t=[S.x+.13*Math.cos(a),S.h-.07,S.z+.13*Math.sin(a)],b=[S.x+.23*Math.cos(a),0,S.z+.23*Math.sin(a)];const w=.028;return path([[t[0]-w,t[1],t[2]+w],[t[0]+w,t[1],t[2]-w],[b[0]+w,0,b[2]-w],[b[0]-w,0,b[2]+w]])});
// silhouettes, as lists of path data: stroke these, then paint the subject on top
const wallFront=()=>path([[0,0,0],[0,2.9,0],[6.6,2.9,0],[6.6,0,0]])+path(arch(0));
const wallTop=path([[-.24,2.9,-.24],[6.6,2.9,-.24],[6.6,2.9,0],[-.24,2.9,0]]), wallEnd=path([[6.6,0,-.24],[6.6,2.9,-.24],[6.6,2.9,0],[6.6,0,0]]);
const SIL={stool:[seat(),...stoolLegs],wall:[wallFront(),wallTop,wallEnd]};
function layer(name,mode){const c=LIGHT[mode],id=mode;seed=11;
 if(name==='garden'){let o=`<defs><linearGradient id="sky-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.sky[0]}"/><stop offset="1" stop-color="${c.sky[1]}"/></linearGradient></defs><rect width="960" height="600" fill="url(#sky-${id})"/>`;
  o+=`<path d="M0 250Q300 190 960 235V600H0Z" fill="${c.lawn}"/>`;
  for(const [x,z,r,k] of [[-1.6,-2.6,95,60],[.9,-3.4,105,70],[3.2,-3,90,60],[5.2,-2.6,98,70],[7.6,-3.2,115,75]]){const g=P([x,0,z]),t=P([x,2.7,z]);o+=`<path d="M${n(g[0]-4)} ${n(g[1])}L${n(t[0]-2)} ${n(t[1])}h5L${n(g[0]+5)} ${n(g[1])}Z" fill="${c.trunk}"/>`+blob(t[0],t[1],r*.8,r*.62,c.leaf[2])+leaves(t[0],t[1],r,r*.75,k,c.leaf,1.3)}
  for(let i=0;i<9;i++){const g=P([3+i*.36,.35,-1.15]);o+=blob(g[0],g[1],24,20,c.leaf[2])+leaves(g[0],g[1],28,24,15,c.leaf)}
  for(let i=0;i<5;i++){const g=P([7+i*.45,.3,.3+i*.5]);o+=blob(g[0],g[1],30,20,c.leaf[2])+leaves(g[0],g[1],36,24,18,c.leaf)}
  return o}
 if(name==='room'){let o=`<defs><linearGradient id="fl-${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c.floor[0]}"/><stop offset="1" stop-color="${c.floor[1]}"/></linearGradient><linearGradient id="lw-${id}" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="${c.left[0]}"/><stop offset="1" stop-color="${c.left[1]}"/></linearGradient></defs>`;
  o+=`<path d="${path([[6.6,0,0],[6.6,0,4.9],[6.6,-.22,4.9],[6.6,-.22,0]])}" fill="${c.reveal}"/><path d="${path([[-.24,0,4.9],[6.6,0,4.9],[6.6,-.22,4.9],[-.24,-.22,4.9]])}" fill="${c.wall[2]}"/>`;
  o+=`<path d="${path([[0,0,0],[6.6,0,0],[6.6,0,4.9],[0,0,4.9]])}" fill="url(#fl-${id})"/><g stroke="${c.plank}" stroke-width=".8" opacity=".5">`;
  for(let i=1;i<20;i++){const z=i*.245;o+=`<path d="${path([[0,0,z],[6.6,0,z]],false)}"/>`;const x=((i*2.37)%6.2)+.2;o+=`<path d="${path([[x,0,z],[x,0,z+.245]],false)}"/>`}
  o+='</g>';
  if(c.sunA)o+=`<path d="${path([[.7,0,2.0],[2.75,0,2.55],[2.75,0,4.15],[.7,0,3.45]])}" fill="${c.sun}" opacity="${c.sunA}"/><path d="${path([[1.7,0,2.27],[1.79,0,2.29],[1.79,0,3.83],[1.7,0,3.8]])}" fill="${c.floor[1]}" opacity=".7"/><path d="${path([[3.5,0,0],[5.2,0,0],[5.7,0,1.25],[4.0,0,1.25]])}" fill="${c.sun}" opacity=".35"/>`;
  // left wall with a window
  const win=x=>[[x,.92,1.55],[x,2.25,1.55],[x,2.25,3.1],[x,.92,3.1]];
  o+=`<path fill-rule="evenodd" d="${path([[0,0,0],[0,2.9,0],[0,2.9,4.9],[0,0,4.9]])+path(win(0))}" fill="url(#lw-${id})"/><clipPath id="wc-${id}"><path d="${path(win(0))}"/></clipPath><path clip-path="url(#wc-${id})" fill-rule="evenodd" d="${path(win(0))+path(win(-.24))}" fill="${mode==='day'?'#fbf4e6':c.reveal}"/><path clip-path="url(#wc-${id})" d="${path([[-.12,.92,2.33],[-.12,2.25,2.33]],false)}" stroke="${c.trunk}" stroke-width="4"/><path clip-path="url(#wc-${id})" d="${path([[-.12,1.65,1.4],[-.12,1.65,3.2]],false)}" stroke="${c.trunk}" stroke-width="3"/>`;
  o+=`<path d="${path([[-.24,2.9,-.24],[0,2.9,0],[0,2.9,4.9],[-.24,2.9,4.9]])}" fill="${c.wall[1]}"/><path d="${path([[-.24,-.22,4.9],[-.24,2.9,4.9],[0,2.9,4.9],[0,-.22,4.9]])}" fill="${c.left[2]}"/>`;
  return o}
 if(name==='wall'){return `<path fill-rule="evenodd" d="${wallFront()}" fill="${c.wall[0]}"/><clipPath id="ac-${id}"><path d="${path(arch(0))}"/></clipPath><path clip-path="url(#ac-${id})" fill-rule="evenodd" d="${path(arch(0))+path(arch(-.24))}" fill="${c.reveal}"/><path d="${wallTop}" fill="${c.wall[1]}"/><path d="${wallEnd}" fill="${c.wall[2]}"/><path d="${path([[0,0,0],[3.35,0,0],[3.35,.1,0],[0,.1,0]])}${path([[5.25,0,0],[6.6,0,0],[6.6,.1,0],[5.25,.1,0]])}" fill="${c.wall[2]}" opacity=".6"/>`}
 if(name==='props'){let o='';const sh=(p)=>`<path d="${path(p)}" fill="${c.shadow}" opacity="${c.shA}"/>`;
  o+=sh(disc(2.95,0,.75,.4))+faces(box(2.35,0,.3,2.83,.95,.78),c.plinth);
  {const b=P([2.59,.95,.54]),t=P([2.59,1.5,.54]),h=b[1]-t[1];o+=`<path d="M${n(b[0]-9)} ${n(b[1]+3)}C${n(b[0]-24)} ${n(b[1]-h*.45)} ${n(b[0]-8)} ${n(b[1]-h*.7)} ${n(b[0]-8)} ${n(t[1])}H${n(b[0]+8)}C${n(b[0]+8)} ${n(b[1]-h*.7)} ${n(b[0]+24)} ${n(b[1]-h*.45)} ${n(b[0]+9)} ${n(b[1]+3)}Q${n(b[0])} ${n(b[1]+7)} ${n(b[0]-9)} ${n(b[1]+3)}Z" fill="${c.vase[0]}"/><path d="M${n(b[0]+3)} ${n(b[1]+5)}C${n(b[0]+18)} ${n(b[1]-h*.45)} ${n(b[0]+3)} ${n(b[1]-h*.7)} ${n(b[0]+4)} ${n(t[1])}H${n(b[0]+8)}C${n(b[0]+8)} ${n(b[1]-h*.7)} ${n(b[0]+24)} ${n(b[1]-h*.45)} ${n(b[0]+9)} ${n(b[1]+3)}Z" fill="${c.vase[1]}"/>`}
  {const b=P([6.05,0,.75]),t=P([6.05,.5,.75]);o+=sh(disc(6.15,0,.85,.3))+`<path d="M${n(b[0]-15)} ${n(b[1])}L${n(b[0]-21)} ${n(t[1])}H${n(b[0]+21)}L${n(b[0]+15)} ${n(b[1])}Q${n(b[0])} ${n(b[1]+7)} ${n(b[0]-15)} ${n(b[1])}Z" fill="${c.pot[0]}"/><path d="M${n(b[0]+4)} ${n(b[1]+3)}L${n(b[0]+6)} ${n(t[1])}H${n(b[0]+21)}L${n(b[0]+15)} ${n(b[1])}Z" fill="${c.pot[1]}"/>`;
   const f=P([6.05,1.3,.75]);o+=`<path d="M${n(b[0]-2)} ${n(t[1])}L${n(f[0]-1)} ${n(f[1])}h3L${n(b[0]+2)} ${n(t[1])}Z" fill="${c.trunk}"/>`+leaves(f[0],f[1]-4,32,42,62,c.leaf,.95)}
  return o}
 if(name==='air'){const a=P([2.95,2.02,2.7]),b=[a[0],-5],l=a;return (c.glow?`<radialGradient id="gl" gradientUnits="userSpaceOnUse" cx="${n(l[0])}" cy="${n(l[1]+80)}" r="290"><stop offset="0" stop-color="#ffbf6a" stop-opacity=".5"/><stop offset=".45" stop-color="#ff9c3c" stop-opacity=".16"/><stop offset="1" stop-color="#ff9c3c" stop-opacity="0"/></radialGradient><rect width="960" height="600" fill="url(#gl)"/>`:'')+`<path d="M${n(l[0])} -5V${n(l[1]-18)}" stroke="${mode==='day'?'#3c423c':'#8a7350'}" stroke-width="1.4"/><path d="M${n(l[0]-25)} ${n(l[1]+8)}C${n(l[0]-23)} ${n(l[1]-14)} ${n(l[0]-9)} ${n(l[1]-20)} ${n(l[0])} ${n(l[1]-20)}S${n(l[0]+23)} ${n(l[1]-14)} ${n(l[0]+25)} ${n(l[1]+8)}Z" fill="${c.lamp}"/><ellipse cx="${n(l[0])}" cy="${n(l[1]+8)}" rx="25" ry="6" fill="${c.glow?'#ffe2a6':'#f3ead6'}"/>`}
 return ''}

const cx=(T.x0+T.x1)/2, cz=(T.z0+T.z1)/2, L=norm([-.35,.9,.55]);
const mix=(a,b,t)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.substr(i,2),16)*(1-t)+parseInt(b.substr(i,2),16)*t).toString(16).padStart(2,'0')).join('');
const raw=[...[[T.x0+ins,T.z0+ins],[T.x1-ins-leg,T.z0+ins],[T.x0+ins,T.z1-ins-leg],[T.x1-ins-leg,T.z1-ins-leg]].map(([x,z])=>[x,0,z,x+leg,T.h-.07,z+leg]),[T.x0+ins,T.h-.19,T.z0+ins,T.x1-ins,T.h-.07,T.z1-ins],[T.x0,T.h-.07,T.z0,T.x1,T.h,T.z1]];
const xf=(q={})=>{const {dx=0,dy=0,dz=0,s=1,yaw=0}=q,[sx,sy,sz]=Array.isArray(s)?s:[s,s,s],C=Math.cos(yaw),N=Math.sin(yaw);return p=>{const x=(p[0]-cx)*sx,z=(p[2]-cz)*sz;return [cx+x*C+z*N+dx,p[1]*sy+dy,cz-x*N+z*C+dz]}};
function table(q,mode){const f=xf(q),c=LIGHT[mode].oak,out=[],edges=[];
 const parts=raw.map(([x0,y0,z0,x1,y1,z1])=>{const v=[[x0,y0,z0],[x1,y0,z0],[x1,y0,z1],[x0,y0,z1],[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1]].map(f);
  const fs=[[4,5,6,7],[1,5,6,2],[3,7,6,2],[0,4,7,3],[0,4,5,1]].map(ix=>{const pts=ix.map(i=>v[i]),m=pts.reduce((a,b)=>a.map((t,i)=>t+b[i]/4),[0,0,0]),bc=v.reduce((a,b)=>a.map((t,i)=>t+b[i]/8),[0,0,0]);let nn=norm(cross(sub(pts[1],pts[0]),sub(pts[2],pts[0])));if(dot(nn,sub(m,bc))<0)nn=nn.map(t=>-t);return {pts,nn,m}}).filter(t=>dot(t.nn,sub(eye,t.m))>0);
  for(const [a,b] of [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]])edges.push(path([v[a],v[b]],false));
  return {fs,far:dot(sub(v.reduce((a,b)=>a.map((t,i)=>t+b[i]/8),[0,0,0]),eye),F)}});
 const order=[...parts.slice(0,4).sort((a,b)=>b.far-a.far)];order.splice(2,0,parts[4]);order.push(parts[5]);
 const ds=[];for(const p of order)for(const t of p.fs){const l=dot(t.nn,L),col=t.nn[1]>.9?c[0]:mix(c[1],c[2],Math.max(0,Math.min(1,.55+l)));const d=path(t.pts);ds.push(d);out.push(`<path d="${d}" fill="${col}"/>`)}
 for(const k of [.25,.5,.75])out.push(`<path d="${path([f([T.x0+.03,T.h,T.z0+(T.z1-T.z0)*k]),f([T.x1-.03,T.h,T.z0+(T.z1-T.z0)*k])],false)}" stroke="${c[1]}" stroke-width=".8" opacity=".55"/>`);
 const sh=[[T.x0+.05,0,T.z0+.15],[T.x1+.25,0,T.z0+.25],[T.x1+.3,0,T.z1+.12],[T.x0+.15,0,T.z1+.1]].map(f).map(p=>[p[0],0,p[2]]);
 return {art:out.join(''),faces:ds,edges,shadow:`<path d="${path(sh)}" fill="${LIGHT[mode].shadow}" opacity="${LIGHT[mode].shA}"/>`,f,
  center:f([cx,0,cz]),mid:f([cx,T.h/2,cz]),topc:f([cx,T.h,cz]),corner:f([T.x1,T.h,T.z1]),foot:f([T.x1,0,T.z1]),base:[[T.x0,0,T.z0],[T.x1,0,T.z0],[T.x1,0,T.z1],[T.x0,0,T.z1]].map(f),bx:[[T.x0,0,T.z0],[T.x1,0,T.z0],[T.x1,0,T.z1],[T.x0,0,T.z1],[T.x0,T.h,T.z0],[T.x1,T.h,T.z0],[T.x1,T.h,T.z1],[T.x0,T.h,T.z1]].map(f),top:[[T.x0,T.h,T.z0],[T.x1,T.h,T.z0],[T.x1,T.h,T.z1],[T.x0,T.h,T.z1]].map(f)}}
function stool(mode){const c=LIGHT[mode];return {shadow:`<path d="${path(disc(S.x+.1,0,S.z+.05,.27))}" fill="${c.shadow}" opacity="${c.shA}"/>`,faces:SIL.stool,art:`<g fill="${c.stool[1]}">${stoolLegs.map(d=>`<path d="${d}"/>`).join('')}</g><path d="${seat()}" fill="${c.stool[2]}"/><path d="${path(disc(S.x,S.h,S.z,S.r))}" fill="${c.stool[0]}"/>`}}
G.SC={table,stool,mix,xf,LIGHT,W,H,P,eye,path,box,arch,disc,T,S,SIL,layer,tableParts,n,LAYERS:['garden','room','wall','props','air']};
})(globalThis);
