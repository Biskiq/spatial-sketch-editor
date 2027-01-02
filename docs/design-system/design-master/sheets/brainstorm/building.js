/* Roof feedback, openings on roofs, openings in walls. Everything is inside one function: no globals. */
(()=>{
/* Second round: the contained roof. Roof from an outline. Each sloping side climbs inward at its own pitch; where two sides meet is a hip, valley or ridge.
   Method: weighted straight skeleton, moved forward event by event. Plan is x,y in metres, z is up. No DOM here. */
const ROOF2=(()=>{
const D=Math.PI/180,dot=(a,b)=>a[0]*b[0]+a[1]*b[1],sub=(a,b)=>[a[0]-b[0],a[1]-b[1]],add=(a,b,k=1)=>[a[0]+b[0]*k,a[1]+b[1]*k],len=a=>Math.hypot(a[0],a[1]),unit=a=>{const l=len(a)||1;return[a[0]/l,a[1]/l]},crs=(a,b)=>a[0]*b[1]-a[1]*b[0];
const area=p=>p.reduce((s,a,i)=>s+crs(a,p[(i+1)%p.length]),0)/2;
const ccw=p=>area(p)<0?p.slice().reverse():p;
/* p = A + B t for the corner between two moving lines */
function corner(i,j){const d=crs(i.n,j.n);if(Math.abs(d)<1e-13)return null;const s=(ci,cj)=>[(ci*j.n[1]-cj*i.n[1])/d,(cj*i.n[0]-ci*j.n[0])/d];return{A:s(i.c,j.c),B:s(i.w,j.w)}}
const at=(v,t)=>[v.A[0]+v.B[0]*t,v.A[1]+v.B[1]*t];
function skeleton(lines,cap=Infinity){
 const quads=[],traces=[],tops=[];let open=false,guard=0,H=0;
 const emit=(L,V,t0,t1)=>{const n=L.length;for(let k=0;k<n;k++){const a=V[k],b=V[(k+1)%n];if(t1-t0>1e-9&&L[k].w>1e-9)quads.push({line:L[k],t0,t1,p:[at(a,t0),at(b,t0),at(b,t1),at(a,t1)]});if(t1-t0>1e-9)traces.push({i:L[(k+n-1)%n],j:L[k],t0,t1,p:[at(a,t0),at(a,t1)],reflex:crs(L[(k+n-1)%n].d,L[k].d)<0})}};
 const run=(L,t0)=>{
  if(++guard>400)return;L=L.slice();
  for(;;){
   const n=L.length;if(n<3)return;
   const V=L.map((l,k)=>corner(L[(k+n-1)%n],l));if(V.some(v=>!v))return;
   let best=null;
   for(let k=0;k<n;k++){const a=V[k],b=V[(k+1)%n],l0=dot(L[k].d,sub(b.A,a.A)),l1=dot(L[k].d,sub(b.B,a.B)),now=l0+l1*t0;if(l1>=-1e-12&&now>-1e-7)continue;let t=now<=0?t0:-l0/l1;if(t<t0)t=t0;if(!best||t<best.t)best={t,k}}
   for(let v=0;v<n;v++){const i=(v+n-1)%n;if(crs(L[i].d,L[v].d)>=-1e-9)continue;
    for(let k=0;k<n;k++){if(k===i||k===v)continue;const r=L[k].w-dot(L[k].n,V[v].B);if(r<1e-9)continue;const t=(dot(L[k].n,V[v].A)-L[k].c)/r;if(t<t0-1e-7||(best&&t>=best.t-1e-10))continue;const p=at(V[v],t),a=at(V[k],t),b=at(V[(k+1)%n],t),s=dot(L[k].d,sub(p,a)),e=dot(L[k].d,sub(b,a));if(s<-1e-6||s>e+1e-6)continue;best={t:Math.max(t,t0),split:v,k}}}
   const t1=best?best.t:Infinity;
   if(t1>cap){emit(L,V,t0,cap);H=Math.max(H,cap);tops.push(V.map(v=>at(v,cap)));return}
   if(!best||t1>60){open=true;return}
   emit(L,V,t0,t1);H=Math.max(H,t1);
   if(best.split===undefined){L.splice(best.k,1);t0=t1;continue}
   const v=best.split,k=best.k,A=[],B=[];for(let q=v;;q=(q+1)%n){A.push(L[q]);if(q===k)break}for(let q=k;;q=(q+1)%n){B.push(L[q]);if(q===(v+n-1)%n)break}
   run(A,t1);run(B,t1);return}
 };
 run(lines,0);return{quads,traces,tops,open,H}}
/* The line from eave to ridge, kept inside a family that always reads as a roof.
   full -1 hollow .. 0 straight .. 1 full. round 0 one corner .. 1 one curve.
   B is where the line would bend. The line never leaves the triangle eave, B, ridge, so it always climbs. */
const cl=(v,a,b)=>Math.max(a,Math.min(b,v));
/* a small tower takes a deeper hollow than a big house, where it would leave a thin wall along the ridge */
function bend(full,round,T=3){const k=full>0?.2+.17*round:.14+.08*round+.1*Math.exp(-Math.max(0,T-1)/1.2);return[cl(.5-k*full,.01,.99),cl(.5+k*full,.01,.99)]}
function line(full,round,free,T){const B=free||bend(full,round,T),r=cl(round,0,1),p0=[B[0]*(1-r),B[1]*(1-r)],p2=[B[0]+(1-B[0])*r,B[1]+(1-B[1])*r],N=10,pts=[[0,0]];
 if(!free&&Math.abs(full)<.02)return{f:u=>u,cuts:[],s0:1,pts:[[0,0],[1,1]],B};
 if(r<.03)pts.push(B);else for(let i=0;i<=N;i++){const t=i/N,a=(1-t)*(1-t),b=2*t*(1-t),c=t*t;pts.push([a*p0[0]+b*B[0]+c*p2[0],a*p0[1]+b*B[1]+c*p2[1]])}
 pts.push([1,1]);const q=pts.filter((p,i)=>!i||p[0]-pts[i-1][0]>1e-6);
 const f=u=>{if(u<=0)return 0;for(let i=1;i<q.length;i++)if(u<=q[i][0]+1e-12)return q[i-1][1]+(q[i][1]-q[i-1][1])*(u-q[i-1][0])/(q[i][0]-q[i-1][0]);return 1};
 return{f,cuts:q.slice(1,-1).map(p=>p[0]),s0:q[1][1]/q[1][0],pts:q,B,crease:r<.03}}
/* sides that close off the end of a ridge: both corners turn out, and the walls beside it run the same way */
function ends(o){const n=o.length,T0=n<14?reach(o,o.map(()=>1)):0,E=o.map((a,i)=>{const b=o[(i+1)%n];return{d:unit(sub(b,a)),l:len(sub(b,a))}}),r=[];if(n>=14)return r;
 for(let k=0;k<n;k++){const p=E[(k+n-1)%n],c=E[k],q=E[(k+1)%n];if(crs(p.d,c.d)>.5&&crs(c.d,q.d)>.5&&dot(p.d,q.d)<-.9&&Math.min(p.l,q.l)>=c.l*.55&&c.l/2<=T0*1.3)r.push({k,run:Math.min(p.l,q.l),half:c.l/2})}
 if(n===4&&r.length===4){const L=r[0].half+r[2].half,M=r[1].half+r[3].half;return L<=M+1e-9?[r[0],r[2]]:[r[1],r[3]]}return r}
/* how far in an end leans, as a share of what the other sides travel. 0 stands upright. */
const lean=(e,v)=>(1-v)*Math.min(e.run*.49,e.half*2.2)/e.half;
const hipAt=e=>cl(1-e.half/Math.min(e.run*.49,e.half*2.2),0,1);
const BOX={minPitch:9,maxPitch:r=>48+27*Math.exp(-Math.max(0,r-1)/1.9),over:[0,1.1],drop:.5};
function reach(o,sides){const sk=skeleton(o.map((a,k)=>{const b=o[(k+1)%o.length],e=((k*7919)%13-6)*1.7e-6,d0=unit(sub(b,a)),d=[d0[0]-d0[1]*e,d0[1]+d0[0]*e],nn=[-d[1],d[0]];return{k,d,n:nn,c:dot(nn,add(a,b,1).map(v=>v/2)),w:sides[k]}}));return sk.open?0:sk.H}
function speeds(R){const E=ends(R.outline),w=R.outline.map(()=>1);for(const e of E){const v=R.ends&&R.ends[e.k]!==undefined?R.ends[e.k]:hipAt(e);w[e.k]=v>.985?0:lean(e,v)}if(R.up)for(const k in R.up)if(R.up[k])w[k]=0;return w}
function limits(R){const T=reach(R.outline,speeds(R))||1;return{T,lo:T*Math.tan(BOX.minPitch*D),hi:T*Math.tan(BOX.maxPitch(T)*D)}}
/* outline, zE wall top, H height, full, round, ends {side:0 point..1 gable}, up {side:true}, over, z0, free [u,h] */
function build(R){const o=R.outline,n=o.length,zE=R.zE,z0=R.z0||0;
 if(!(R.H>0)){const T=.3,polys=[{kind:'deck',k:-1,p:o.map(p=>[p[0],p[1],zE-.02])}],edge=[],lift=.38;o.forEach((a,k)=>{const b=o[(k+1)%n],A=o[(k+n-1)%n],N=o[(k+2)%n],mk=(p,q)=>{const d=unit(sub(q,p)),m=[-d[1],d[0]];return{n:m,c:dot(m,p)+T,w:0}},ia=corner(mk(A,a),mk(a,b)),ib=corner(mk(a,b),mk(b,N)),i0=ia?ia.A:a,i1=ib?ib.A:b,u=(p,z)=>[p[0],p[1],z];polys.push({kind:'wall',k,p:[u(a,z0),u(b,z0),u(b,zE),u(a,zE)]},{kind:'parapet',k,p:[u(a,zE),u(b,zE),u(b,zE+lift),u(a,zE+lift)]},{kind:'parapet',k,p:[u(i0,zE-.02),u(i1,zE-.02),u(i1,zE+lift),u(i0,zE+lift)]},{kind:'parapet',k,p:[u(a,zE+lift),u(b,zE+lift),u(i1,zE+lift),u(i0,zE+lift)]});edge.push([u(a,zE+lift),u(b,zE+lift)],[u(i0,zE+lift),u(i1,zE+lift)])});
  const q=skeleton(o.map((a,k)=>{const b=o[(k+1)%n],e=((k*7919)%13-6)*1.7e-6,d0=unit(sub(b,a)),d=[d0[0]-d0[1]*e,d0[1]+d0[0]*e],nn=[-d[1],d[0]];return{k,d,n:nn,c:dot(nn,a),w:1}})).quads.sort((a,b)=>b.t1-a.t1)[0],c=q?q.p[2]:o[0];return{flat:1,polys,edge,ink:[],eave:[],ridge:null,ridges:[],peak:[...c,zE],H:0,zAt:()=>zE,faceAt:()=>-1,lines:[],sk:{quads:[],tops:[],H:0}}}
 const w=speeds(R),over=R.over;
 const lines=o.map((a,k)=>{const b=o[(k+1)%n],e=((k*7919)%13-6)*1.7e-6,d0=unit(sub(b,a)),d=[d0[0]-d0[1]*e,d0[1]+d0[0]*e],nn=[-d[1],d[0]],g=!w[k];return{k,d,n:nn,c:dot(nn,add(a,b,1).map(v=>v/2))-(g?over:0),w:w[k],g}});
 const sk=skeleton(lines);if(sk.open)return{bad:'open'};
 const T=sk.H,pr=line(R.full||0,R.round===undefined?1:R.round,R.free,T),z=t=>zE+R.H*pr.f(cl(t/T,0,1)),P=(p,t)=>[p[0],p[1],z(t)],polys=[],TH=.18,edge=[],ink=[],eave=[];
 const mixp=(q,a,b,t)=>{const f=(t-q.t0)/(q.t1-q.t0);return[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f]},cutsIn=q=>[q.t0,...pr.cuts.map(c=>c*T).filter(t=>t>q.t0+1e-6&&t<q.t1-1e-6),q.t1];
 for(const q of sk.quads){const cs=cutsIn(q);for(let i=1;i<cs.length;i++){const a=cs[i-1],b=cs[i];polys.push({kind:'roof',k:q.line.k,p:[P(mixp(q,q.p[0],q.p[3],a),a),P(mixp(q,q.p[1],q.p[2],a),a),P(mixp(q,q.p[1],q.p[2],b),b),P(mixp(q,q.p[0],q.p[3],b),b)]})}}
 /* the eave leaves at one gentle angle all round, so corners meet and it can't dive down the wall */
 const s0=pr.s0*R.H/T,kE=Math.min(s0,Math.tan(28*D),over>0?BOX.drop/over:9),zo=zE-kE*over;
 const V=lines.map((l,k)=>corner(lines[(k+n-1)%n],l)),out=lines.map((l,k)=>{const a=lines[(k+n-1)%n],sh=l=>l.g?l:{...l,c:l.c-over},c=corner(sh(a),sh(l));return c?c.A:V[k].A});
 const fas=(a,b)=>{polys.push({kind:'fascia',p:[a,b,[b[0],b[1],b[2]-TH],[a[0],a[1],a[2]-TH]]});edge.push([a,b])};
 lines.forEach((l,k)=>{if(l.g)return;const j=(k+1)%n,a=[...V[k].A,zE],b=[...V[j].A,zE],c=[...out[j],zo],d=[...out[k],zo];if(over>.01){polys.push({kind:'roof',k,p:[a,b,c,d]});fas(d,c);if(lines[(k+n-1)%n].g)fas(a,d);if(lines[j].g)fas(b,c);if(!lines[(k+n-1)%n].g)ink.push({kind:'hip',a,b:d,i:k,j:k})}else fas(a,b);eave.push({k,a:d,b:c})});
 for(const q of sk.traces){const cs=cutsIn(q),gi=q.i.g,gj=q.j.g,L=len(sub(q.p[0],q.p[1]));if(L<.02)continue;const pt=t=>P([0,1].map(i=>q.p[0][i]+(q.p[1][i]-q.p[0][i])*(t-q.t0)/(q.t1-q.t0)),t),kind=gi&&gj?'none':gi||gj?'verge':Math.abs(q.t1-q.t0)<L*.02?'ridge':q.reflex?'valley':'hip';for(let i=1;i<cs.length;i++){const a=pt(cs[i-1]),b=pt(cs[i]);if(kind==='verge')fas(a,b);else if(kind!=='none')ink.push({kind,a,b,i:q.i.k,j:q.j.k})}}
 if(pr.crease)for(const q of sk.quads){const t=pr.cuts[0]*T;if(t>q.t0&&t<q.t1)ink.push({kind:'break',a:P(mixp(q,q.p[0],q.p[3],t),t),b:P(mixp(q,q.p[1],q.p[2],t),t)})}
 const hit=p=>{for(const q of sk.quads){let ok=1;for(let i=0;i<4&&ok;i++){const a=q.p[i],b=q.p[(i+1)%4];if(len(sub(a,b))>1e-7&&crs(sub(b,a),sub(p,a))<-1e-5*len(sub(a,b)))ok=0}if(ok)return q}return null},zAt=p=>{const q=hit(p);return q?z((dot(q.line.n,p)-q.line.c)/q.line.w):-9},faceAt=p=>{const q=hit(p);return q?q.line.k:-1};
 o.forEach((a,k)=>{const b=o[(k+1)%n],l=lines[k];let top;if(l.g){const N=48;top=Array.from({length:N+1},(_,i)=>{const f=cl(i/N,1e-4,1-1e-4),p=[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];return[p[0],p[1],Math.max(zE,zAt(add(p,l.n,.002))-.02)]})}else top=[[...a,zE],[...b,zE]];polys.push({kind:'wall',k,p:[[a[0],a[1],z0],[b[0],b[1],z0],...top.slice().reverse()]})});
 const ridges=ink.filter(x=>x.kind==='ridge').map(x=>({...x,L:Math.hypot(x.a[0]-x.b[0],x.a[1]-x.b[1])})).sort((a,b)=>b.L-a.L);
 let peak=[0,0,-9];for(const q of polys)if(q.kind==='roof')for(const v of q.p)if(v[2]>peak[2]+1e-6)peak=v;
 return{polys,ink,edge,eave,ridge:ridges[0]||null,ridges,peak,H:R.H,T,zAt,faceAt,z,pr,lines,V,sk,zo,kE,s0}}
/* ---- added on purpose. Each part slides on its host and is sized to fit it. ---- */
function dormer(R,m,A){if(m.flat||m.bad)return null;const o=R.outline,n=o.length,l=m.lines[A.k];if(!l||l.g)return null;const a=o[A.k],b=o[(A.k+1)%n],L=len(sub(b,a)),wing=A.p<0;let hw=Math.min(A.w/2,L*.45);if(!wing)hw=Math.min(hw,m.T*.62);const s=cl(A.s*L,hw+(wing?.05:.25),Math.max(hw+.06,L-hw-(wing?.05:.25))),d=unit(sub(b,a)),nn=[-d[1],d[0]],at=(p,x=0)=>add(add(a,d,s+x),nn,p),zm=R.zE+R.H;
 let pm=0;for(let p=.05;p<30;p+=.1){if(m.faceAt(at(p))!==A.k)break;pm=p}
 const tryAt=(p0,c)=>{let zf,zE,H;if(wing){zf=0;zE=R.zE;H=Math.min(R.H*.93,Math.max(.5,hw*R.H/m.T))*c}else{zf=Math.min(m.zAt(at(p0,-hw)),m.zAt(at(p0,hw)),m.zAt(at(p0)));if(zf<0)return null;zE=Math.max(m.zAt(at(p0)),zf)+A.h*c;H=(A.kind==='shed'?.3:.72)*hw*2*c*(A.kind==='round'?.75:1)}const zr=zE+H;if(zr>zm-.04)return null;
  for(let p=Math.max(p0,.05);p<=30;p+=.08){const h=m.zAt(at(p));if(h<-5)return null;if(h>=zr&&Math.min(m.zAt(at(p,-hw)),m.zAt(at(p,hw)))>=zE-.02)return{p0,p1:p+.06,zE,H,z0:wing?0:zf-.25,c}}return null};
 let r=null,p0=wing?A.p:cl(A.p,.3,Math.max(.3,pm-.5));for(;!r&&p0>(wing?-99:.12);p0-=wing?99:.12)for(let c=1;c>.3&&!r;c-=.07)r=tryAt(p0,c);if(!r)return null;
 const q=[at(r.p0,-hw),at(r.p0,hw),at(r.p1,hw),at(r.p1,-hw)],sh=A.kind==='shed';return{R:{outline:q,zE:r.zE,H:r.H,z0:r.z0,over:wing?R.over:.18,full:wing?R.full:A.kind==='round'?1:0,round:wing?R.round:1,ends:{},up:sh?{1:1,2:1,3:1}:{0:1,2:1},free:wing?R.free:undefined},at:at(r.p0),mid:[...at(r.p0),r.zE],s:s/L,p:r.p0,hw,d,nn}}
function turret(R,m,A){const o=R.outline,n=o.length,Ls=o.map((a,i)=>len(sub(o[(i+1)%n],a))),per=Ls.reduce((a,b)=>a+b);let u=((A.u%1)+1)%1*per,k=0;while(u>Ls[k]&&k<n-1)u-=Ls[k++];const c=add(o[k],unit(sub(o[(k+1)%n],o[k])),u),N=18;return{R:{outline:Array.from({length:N},(_,i)=>[c[0]+A.r*Math.cos(i*2*Math.PI/N),c[1]+A.r*Math.sin(i*2*Math.PI/N)]),zE:R.zE+A.h,H:A.H*A.r,z0:R.z0||0,over:.3,full:A.full,round:1},at:c,mid:[...c,R.zE+A.h]}}
function lantern(R,m,A){if(m.flat||m.bad)return null;let c,d=[1,0],l=0;if(m.ridge){const a=m.ridge.a,b=m.ridge.b;l=m.ridge.L;d=unit([b[0]-a[0],b[1]-a[1]]);const hl=Math.min(A.w/2,l/2),s=cl(A.s*l,hl,l-hl);c=[a[0]+d[0]*s,a[1]+d[1]*s]}else c=m.peak.slice(0,2);const zr=Math.max(m.zAt(c),m.peak[2]-.02>m.zAt(c)?m.zAt(c):m.peak[2]),hl=l?Math.max(.35,Math.min(A.w/2,l/2)):.55,hw=Math.min(.6,m.T*.3),e=[-d[1],d[0]],p=(x,y)=>[c[0]+d[0]*x+e[0]*y,c[1]+d[1]*x+e[1]*y];return{R:{outline:[p(-hl,-hw),p(hl,-hw),p(hl,hw),p(-hl,hw)],zE:zr+A.h,H:hw*1.1,z0:zr-1.2,over:.2,full:R.full*.5,round:R.round},at:c,mid:[...c,zr+A.h]}}
const part=(R,m,A)=>A.t==='turret'?turret(R,m,A):A.t==='lantern'?lantern(R,m,A):dormer(R,m,A);
/* one step of a drag. v and its ends lo..hi; the last part of the way slows down, and coming back answers at once. */
function step(v,dx,lo,hi,soft=.22){const w=(hi-lo)*soft,room=dx>0?hi-v:v-lo;if(room<=0)return dx>0?Math.min(v,Math.max(hi,v)):v;let a=Math.abs(dx),r=room;if(r>w){const k=Math.min(a,r-w);r-=k;a-=k}if(a>0)r*=Math.exp(-a/w);if(r<(hi-lo)*.012)r=0;return dx>0?hi-r:lo+r}
function inside(p,o){let c=false;for(let i=0,j=o.length-1;i<o.length;j=i++){const a=o[i],b=o[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])c=!c}return c}
/* ---- a hand-drawn line into an outline ---- */
function rdp(p,e){if(p.length<3)return p;let m=0,k=0;const a=p[0],b=p.at(-1),d=sub(b,a),l=len(d);for(let i=1;i<p.length-1;i++){const s=l<1e-9?len(sub(p[i],a)):Math.abs(crs(d,sub(p[i],a)))/l;if(s>m){m=s;k=i}}return m>e?[...rdp(p.slice(0,k+1),e).slice(0,-1),...rdp(p.slice(k),e)]:[a,b]}
function crossing(p){const n=p.length;for(let i=0;i<n;i++)for(let j=i+2;j<n;j++){if(!i&&j===n-1)continue;const a=p[i],b=p[i+1],c=p[j],d=p[(j+1)%n],r=sub(b,a),s=sub(d,c),k=crs(r,s);if(Math.abs(k)<1e-12)continue;const t=crs(sub(c,a),s)/k,u=crs(sub(c,a),r)/k;if(t>1e-6&&t<1-1e-6&&u>1e-6&&u<1-1e-6)return{at:add(a,r,t),i,j}}return null}
function bigger(p){for(let g=0;g<20;g++){const x=crossing(p);if(!x)return p;const a=[x.at,...p.slice(x.i+1,x.j+1)],b=[x.at,...p.slice(x.j+1),...p.slice(0,x.i+1)];p=Math.abs(area(a))>Math.abs(area(b))?a:b}return p}
function clean(p){let q=p.slice(),go=true;while(go&&q.length>3){go=false;for(let i=0;i<q.length;i++){const a=q[(i+q.length-1)%q.length],b=q[i],c=q[(i+1)%q.length];if(len(sub(b,c))<.3||Math.abs(crs(unit(sub(b,a)),unit(sub(c,b))))<.03&&dot(sub(b,a),sub(c,b))>0){q.splice(i,1);go=true;break}}}return q}
function asDrawn(raw){const c=raw.slice();while(c.length>3&&len(sub(c[0],c.at(-1)))<.5)c.pop();let far=0,k=0;c.forEach((p,i)=>{const d=len(sub(p,c[0]));if(d>far){far=d;k=i}});return ccw(clean([...rdp(c.slice(0,k+1),.28).slice(0,-1),...rdp([...c.slice(k),c[0]],.28).slice(0,-1)]))}
function tidy(raw){const per=raw.reduce((s,p,i)=>s+len(sub(p,raw[(i+1)%raw.length])),0),ar=Math.abs(area(raw)),q=4*Math.PI*ar/(per*per);
 let cx=0,cy=0,L=0;raw.forEach((p,i)=>{const b=raw[(i+1)%raw.length],l=len(sub(p,b));cx+=(p[0]+b[0])/2*l;cy+=(p[1]+b[1])/2*l;L+=l});const c=[cx/L,cy/L],rs=raw.map(p=>len(sub(p,c))),m=rs.reduce((a,b)=>a+b)/rs.length,sd=Math.sqrt(rs.reduce((a,b)=>a+(b-m)**2,0)/rs.length)/m;
 if(sd<.075&&q>.72)return{o:Array.from({length:20},(_,i)=>[c[0]+m*Math.cos(i*Math.PI/10),c[1]+m*Math.sin(i*Math.PI/10)]),round:1};
 const p=asDrawn(raw),n=p.length;if(n<4)return{o:p};const E=p.map((a,i)=>({a,b:p[(i+1)%n]})).map(e=>({...e,v:sub(e.b,e.a),l:len(sub(e.b,e.a)),m:[(e.a[0]+e.b[0])/2,(e.a[1]+e.b[1])/2]}));const big=E.slice().sort((a,b)=>b.l-a.l)[0],base0=Math.atan2(big.v[1],big.v[0]),q90=Math.PI/2,b90=Math.round(base0/q90)*q90,base=Math.abs(base0-b90)<.2?b90:base0,st=Math.PI/4;
 const G=[];E.forEach(e=>{const a=Math.atan2(e.v[1],e.v[0]),s=base+Math.round((a-base)/st)*st,use=Math.abs(a-s)<.3?s:a;const pr=G.at(-1);if(pr&&Math.abs(Math.sin(pr.g-use))<.02&&Math.cos(pr.g-use)>0){const t=pr.l+e.l;pr.m=[(pr.m[0]*pr.l+e.m[0]*e.l)/t,(pr.m[1]*pr.l+e.m[1]*e.l)/t];pr.l=t}else G.push({g:use,l:e.l,m:e.m})});
 if(G.length>3&&Math.abs(Math.sin(G[0].g-G.at(-1).g))<.02&&Math.cos(G[0].g-G.at(-1).g)>0)G.pop();
 const ln=g=>{const nn=[-Math.sin(g.g),Math.cos(g.g)];return{n:nn,c:dot(nn,g.m),w:0}},o=[];for(let i=0;i<G.length;i++){const v=corner(ln(G[(i+G.length-1)%G.length]),ln(G[i]));if(!v)return{o:p};o.push(v.A.map(x=>Math.round(x*20)/20))}
 const r=ccw(clean(o));if(r.length<3||crossing(r)||Math.abs(area(r))<.6*ar||Math.abs(area(r))>1.5*ar)return{o:p};return{o:r}}
return{build,line,bend,ends,hipAt,limits,part,step,BOX,tidy,asDrawn,crossing,bigger,area,ccw,inside,corner,dot,sub,add,len,unit,crs,D,cl}})();
/* A small software renderer: exact hidden surfaces, one shadow map, no WebGL. Straight-on (orthographic) camera. */
const DRAW=(()=>{
const LT=(()=>{const v=[-.52,-.62,.95],l=Math.hypot(...v);return v.map(x=>x/l)})();
const cam=(c,W,H)=>{const a=c.az*Math.PI/180,e=c.el*Math.PI/180,r=[Math.cos(a),Math.sin(a),0],f=[-Math.sin(a)*Math.cos(e),Math.cos(a)*Math.cos(e),-Math.sin(e)],u=[-Math.sin(a)*Math.sin(e),Math.cos(a)*Math.sin(e),Math.cos(e)],s=c.s*W/1000;
 const go=p=>{const q=[p[0]-c.t[0],p[1]-c.t[1],p[2]-c.t[2]],d=(m)=>q[0]*m[0]+q[1]*m[1]+q[2]*m[2];return[W/2+d(r)*s,H/2-d(u)*s,d(f)]};
 const plane=(x,y,n,o)=>{const p=[0,1,2].map(i=>c.t[i]+r[i]*(x-W/2)/s-u[i]*(y-H/2)/s),k=n[0]*f[0]+n[1]*f[1]+n[2]*f[2],t=((o[0]-p[0])*n[0]+(o[1]-p[1])*n[1]+(o[2]-p[2])*n[2])/k;return Math.abs(k)<.05?null:p.map((v,i)=>v+f[i]*t)};
 return{go,plane,s,r,u,f}};
/* scanline fill of one flat polygon; hit(x,y,depth) */
function fill(P,W,H,hit){let nx=0,ny=0,nz=0;const n=P.length;for(let i=0;i<n;i++){const a=P[i],b=P[(i+1)%n];nx+=(a[1]-b[1])*(a[2]+b[2]);ny+=(a[2]-b[2])*(a[0]+b[0]);nz+=(a[0]-b[0])*(a[1]+b[1])}if(Math.abs(nz)<1e-7)return;let mx=0,my=0,mz=0,lo=1e9,hi=-1e9;for(const p of P){mx+=p[0]/n;my+=p[1]/n;mz+=p[2]/n;lo=Math.min(lo,p[1]);hi=Math.max(hi,p[1])}const dx=-nx/nz,dy=-ny/nz;
 for(let y=Math.max(0,Math.ceil(lo-.5));y<=Math.min(H-1,Math.floor(hi-.5));y++){const Y=y+.5,X=[];for(let i=0;i<n;i++){const a=P[i],b=P[(i+1)%n];if((a[1]<=Y)!==(b[1]<=Y))X.push(a[0]+(b[0]-a[0])*(Y-a[1])/(b[1]-a[1]))}X.sort((a,b)=>a-b);for(let i=0;i+1<X.length;i+=2){const x1=Math.min(W-1,Math.floor(X[i+1]-.5));let x=Math.max(0,Math.ceil(X[i]-.5)),z=mz+(x+.5-mx)*dx+(Y-my)*dy;for(;x<=x1;x++,z+=dx)hit(x,y,z)}}}
const nrm=p=>{let a=0,b=0,c=0;const n=p.length;for(let i=0;i<n;i++){const q=p[i],r=p[(i+1)%n];a+=(q[1]-r[1])*(q[2]+r[2]);b+=(q[2]-r[2])*(q[0]+r[0]);c+=(q[0]-r[0])*(q[1]+r[1])}const l=Math.hypot(a,b,c)||1;return[a/l,b/l,c/l]};
const COL={roof:[176,104,78],wall:[238,231,214],fascia:[120,72,56],ground:[150,170,136]};
function frame(ctx,W,H,c,models,o={}){
 const C=cam(c,W,H),Z=new Float32Array(W*H).fill(1e9),ID=new Int16Array(W*H).fill(-1),col=o.col||COL,img=ctx.createImageData(W,H),px=img.data,G=o.ground||col.ground;
 /* shadow map */
 const M=640,sc=M/(o.span||34),az=Math.atan2(LT[0],-LT[1]),lc=cam({az:az*180/Math.PI,el:Math.asin(LT[2])*180/Math.PI,s:sc*1000/M,t:[c.t[0],c.t[1],0]},M,M),S=new Float32Array(M*M).fill(1e9);
 for(const m of models)for(const q of m.polys)fill(q.p.map(lc.go),M,M,(x,y,z)=>{const i=y*M+x;if(z<S[i])S[i]=z});
 const lit=p=>{const q=lc.go(p),x=q[0]|0,y=q[1]|0;return x<0||y<0||x>=M||y>=M?1:S[y*M+x]>q[2]-.12?1:0};
 const own=new Array(W*H>0?0:0);const PL=[];
 models.forEach((m,mi)=>m.polys.forEach(q=>{const id=PL.length;let n=nrm(q.p);if(n[0]*C.f[0]+n[1]*C.f[1]+n[2]*C.f[2]>0)n=n.map(v=>-v);PL.push({q,mi,n});fill(q.p.map(C.go),W,H,(x,y,z)=>{const i=y*W+x;if(z<Z[i]-1e-4){Z[i]=z;ID[i]=id}})}));
 const org=(x,y)=>[0,1,2].map(i=>c.t[i]+C.r[i]*(x+.5-W/2)/C.s-C.u[i]*(y+.5-H/2)/C.s),gz=C.f[2];
 for(let y=0;y<H;y++){const o0=org(0,y),dx=C.r[0]/C.s,dy=C.r[1]/C.s;for(let x=0;x<W;x++){const i=y*W+x,k=i*4,id=ID[i],a=[o0[0]+dx*x,o0[1]+dy*x,o0[2]];let r,g,b;
  if(id<0){const t=-a[2]/gz,p=[a[0]+C.f[0]*t,a[1]+C.f[1]*t,0];const s=lit(p)?1:.74,gx=Math.abs(p[0]-Math.round(p[0])),gy=Math.abs(p[1]-Math.round(p[1])),l=(gx<.018||gy<.018)?.95:1;r=G[0]*s*l;g=G[1]*s*l;b=G[2]*s*l}
  else{const e=PL[id],t=Z[i],p=[a[0]+C.f[0]*t,a[1]+C.f[1]*t,a[2]+C.f[2]*t],nl=Math.max(0,e.n[0]*LT[0]+e.n[1]*LT[1]+e.n[2]*LT[2]),sh=nl>.02?lit([p[0]+e.n[0]*.05,p[1]+e.n[1]*.05,p[2]+e.n[2]*.05]):0;let s=.56+.5*nl*sh;const B=col[e.q.kind];if(e.q.kind==='roof'){const st=Math.hypot(e.n[0],e.n[1]);if(st>.06){const v=p[2]/(.3*st),f=v-Math.floor(v);s*=f<.13?.86:1+.03*(Math.floor(v)%2)}}r=B[0]*s;g=B[1]*s;b=B[2]*s;if(o.dim&&o.dim(e.mi)){r=r*.72+G[0]*.28;g=g*.72+G[1]*.28;b=b*.72+G[2]*.28}}
  px[k]=r;px[k+1]=g;px[k+2]=b;px[k+3]=255}}
 ctx.putImageData(img,0,0);
 const seen=p=>{const x=p[0]|0,y=p[1]|0;if(x<1||y<1||x>=W-1||y>=H-1)return true;let z=1e9;z=Math.max(Z[y*W+x],Z[y*W+x-1],Z[y*W+x+1],Z[y*W-W+x],Z[y*W+W+x]);return p[2]<z+.09};
 const seg=(a,b)=>{const A=C.go(a),B=C.go(b),n=Math.max(2,Math.ceil(Math.hypot(A[0]-B[0],A[1]-B[1])/5));let on=false;for(let i=0;i<=n;i++){const f=i/n,p=[A[0]+(B[0]-A[0])*f,A[1]+(B[1]-A[1])*f,A[2]+(B[2]-A[2])*f];if(seen(p)){on?ctx.lineTo(p[0],p[1]):ctx.moveTo(p[0],p[1]);on=true}else on=false}};
 const line=(L,style,w)=>{ctx.beginPath();for(const q of L)seg(q[0]||q.a,q[1]||q.b);ctx.strokeStyle=style;ctx.lineWidth=w;ctx.lineJoin=ctx.lineCap='round';ctx.stroke()};
 for(const m of models){line(m.edge,'#4b2c2299',1.1*W/1000);line(m.ink.filter(i=>i.kind!=='break'),'#4b2c22b0',1.3*W/1000);line(m.ink.filter(i=>i.kind==='break'),'#4b2c2266',1*W/1000)}
 return{C,line,seen,pick:(x,y)=>{const i=(y|0)*W+(x|0),e=PL[ID[i]];return e?{mi:e.mi,k:e.q.k,kind:e.q.kind}:null}}}
return{frame,cam,COL}})();
/* One outline for every opening: corners in 0..1, and each side may carry a bend (its middle pushed out by d). */
const SHAPE=(()=>{
const pts=(st,w,h)=>{const k=st.k||1,cap=v=>Math.min(v,h*.92)/h;switch(st.kind){
 case'arch':{const r=cap(w/2*k);return[{p:[0,0]},{p:[1,0]},{p:[1,1-r],d:[0,r]},{p:[0,1-r]}]}
 case'pointed':{const r=cap(w*.86*k);return[{p:[0,0]},{p:[1,0]},{p:[1,1-r],d:[.11,r*.13]},{p:[.5,1],d:[-.11,r*.13]},{p:[0,1-r]}]}
 case'round':return[{p:[0,.5],d:[0,-.5]},{p:[1,.5],d:[0,.5]}];
 case'free':return st.pts;
 default:return[{p:[0,0]},{p:[1,0]},{p:[1,1]},{p:[0,1]}]}};
/* a gentle bend is part of a circle, a deep one half an ellipse */
const bend=(a,b,d,n)=>{const c=Math.hypot(b[0]-a[0],b[1]-a[1])/2,s=Math.hypot(...d),o=[];for(let i=0;i<n;i++){const u=i/n,x=2*u-1;let f,g=u;if(s>=c||c<1e-6){g=(1-Math.cos(Math.PI*u))/2;f=Math.sin(Math.PI*u)}else{const R=(c*c+s*s)/(2*s);f=(Math.sqrt(R*R-x*x*c*c)-(R-s))/s}o.push([a[0]+(b[0]-a[0])*g+d[0]*f,a[1]+(b[1]-a[1])*g+d[1]*f])}return o};
const poly=(st,w,h,n=18)=>{const P=pts(st,w,h);return P.flatMap((q,i)=>{const r=P[(i+1)%P.length],a=[q.p[0]*w,q.p[1]*h],b=[r.p[0]*w,r.p[1]*h];return q.d&&Math.hypot(q.d[0]*w,q.d[1]*h)>.004?bend(a,b,[q.d[0]*w,q.d[1]*h],n):[a]})};
const inside=(p,o)=>{let c=false;for(let i=0,j=o.length-1;i<o.length;j=i++){const a=o[i],b=o[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])c=!c}return c};
const box=o=>{const x=o.map(p=>p[0]),y=o.map(p=>p[1]);return[Math.min(...x),Math.min(...y),Math.max(...x),Math.max(...y)]};
/* drop points that sit on a straight run */
const thin=(o,e)=>{const go=(a,b)=>{let m=0,k=-1;for(let i=a+1;i<b;i++){const A=o[a],B=o[b%o.length],l=Math.hypot(B[0]-A[0],B[1]-A[1])||1e-9,d=l<1e-6?Math.hypot(o[i][0]-A[0],o[i][1]-A[1]):Math.abs((B[0]-A[0])*(A[1]-o[i][1])-(A[0]-o[i][0])*(B[1]-A[1]))/l;if(d>m){m=d;k=i}}return m>e?[...go(a,k),...go(k,b)]:[a]};
 let f=0,m=0;o.forEach((p,i)=>{const d=Math.hypot(p[0]-o[0][0],p[1]-o[0][1]);if(d>m){m=d;f=i}});return[...go(0,f),...go(f,o.length)].map(i=>o[i])};
/* read a hand-drawn loop: the nearest known shape if it is close, otherwise its own corners */
const read=(raw,tidy)=>{const[x0,y0,x1,y1]=box(raw),w=x1-x0,h=y1-y0;if(w<.2||h<.2)return null;const U=raw.map(p=>[p[0]-x0,p[1]-y0]);
 if(tidy){let best=null;for(const kind of['square','arch','pointed','round']){const q=poly({kind},w,h);let a=0,b=0;for(let i=0;i<44;i++)for(let j=0;j<44;j++){const p=[(i+.5)/44*w,(j+.5)/44*h],s=inside(p,U),t=inside(p,q);if(s&&t)a++;if(s||t)b++}const v=a/(b||1);if(!best||v>best.v)best={v,kind}}if(best.v>.91)return{x:x0,y:y0,w,h,st:{kind:best.kind,k:1},said:{square:'a rectangle',arch:'an arch',pointed:'a pointed arch',round:'a round window'}[best.kind]}}
 let c=thin(U,tidy?Math.max(.09,Math.min(w,h)*.09):.012);if(tidy){c=c.map(p=>p.slice());for(let i=0;i<c.length;i++){const a=c[i],b=c[(i+1)%c.length],dx=Math.abs(a[0]-b[0]),dy=Math.abs(a[1]-b[1]);if(dx<dy*.22){a[0]=b[0]=(a[0]+b[0])/2}else if(dy<dx*.22){a[1]=b[1]=(a[1]+b[1])/2}}}
 if(c.length<3)return null;const B=box(c),W=B[2]-B[0]||w,H=B[3]-B[1]||h;return{x:x0+B[0],y:y0+B[1],w:W,h:H,st:{kind:'free',pts:c.map(p=>({p:[(p[0]-B[0])/W,(p[1]-B[1])/H]}))},said:tidy?`your own shape, ${c.length} corners`:'exactly what you drew'}};
return{pts,poly,inside,box,read,thin}})();
const $=i=>document.getElementById('bb-'+i),N=ROOF2,cl=(v,a,b)=>Math.max(a,Math.min(b,v)),r2=v=>Math.round(v*100)/100,f2=v=>v.toFixed(2);
const COL={roof:[126,84,66],wall:[239,230,213],fascia:[92,58,46],deck:[196,190,172],parapet:[232,226,208],ground:[176,190,158],glass:[96,122,128],frame:[250,247,238],solid:[74,98,82]};
const mid=(a,b)=>a.map((v,i)=>(v+b[i])/2),P2=p=>p[0].toFixed(1)+' '+p[1].toFixed(1);
/* a 3D stage: canvas for the model, SVG over it for marks. Units are VW by VH. */
function Stage(id,VW,VH,view){const cv=$(id+'-cv'),ov=$(id+'-ov');const s={VW,VH,ov,F:null,view};
 s.draw=(mods,fast)=>{const W=fast?460:VW*1.25|0,H=Math.round(W*VH/VW);if(cv.width!==W){cv.width=W;cv.height=H}s.k=VW/W;s.cx=cv.getContext('2d');s.F=DRAW.frame(s.cx,W,H,{az:view.az,el:view.el,s:view.s*1000/VW,t:view.t},mods,{col:COL,span:42})};
 s.go=p=>{const q=s.F.C.go(p);return[q[0]*s.k,q[1]*s.k,q[2]]};s.seen=p=>s.F.seen(s.F.C.go(p));s.pick=(x,y)=>s.F.pick(x/s.k,y/s.k);s.plane=(x,y,n,o)=>s.F.C.plane(x/s.k,y/s.k,n,o);
 s.at=e=>{const r=ov.getBoundingClientRect();return[(e.clientX-r.left)/r.width*VW,(e.clientY-r.top)/r.height*VH]};return s}
const seg=(p,a,b)=>{const dx=b[0]-a[0],dy=b[1]-a[1],t=cl(((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1),0,1),q=[a[0]+dx*t,a[1]+dy*t];return{d:Math.hypot(p[0]-q[0],p[1]-q[1]),t,q}};
/* Chalk: one thin white line with a hair of dark behind it. Numbers stand free. Same values as the master's Chalk. */
const EDGE='stroke="#14231a" stroke-opacity=".55"';
const ink=(d,x='')=>`<path d="${d}" fill="none" ${EDGE} stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round" ${x}/><path d="${d}" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${x}/>`;
const tag=(x,y,t,a='middle',o='')=>`<text x="${x.toFixed(1)}" y="${(y+5).toFixed(1)}" text-anchor="${a}" font-size="15" font-weight="600" fill="#fff" stroke="#14231a" stroke-opacity=".72" stroke-width="3.2" stroke-linejoin="round" paint-order="stroke" style="font-variant-numeric:tabular-nums" ${o}>${t}</text>`;
const dot=(x,y,r=4)=>`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="#fff" ${EDGE} stroke-width="1.4"/>`;
/* a slim arrow from the middle outward: x,y middle, u direction, a gap in the middle */
const arm=(x,y,u,g,l)=>{const n=[-u[1],u[0]],q=k=>[x+u[0]*k,y+u[1]*k],b=q(l-3.6);return`M${P2(q(g))}L${P2(q(l))}M${P2([b[0]+n[0]*3.6,b[1]+n[1]*3.6])}L${P2(q(l))}L${P2([b[0]-n[0]*3.6,b[1]-n[1]*3.6])}`};
const press=(root,map)=>root.addEventListener('click',e=>{const b=e.target.closest('[data-bx]');if(b&&!b.disabled){const[k,v]=b.dataset.bx.split(':');map[k]&&map[k](v,b)}});
const segs=(k,list,on)=>`<div class="bb-seg">${list.map(q=>`<button type="button" data-bx="${k}:${q[0]}" aria-pressed="${q[0]===on}">${q[1]}</button>`).join('')}</div>`;
const grab=(o,e)=>{try{o.setPointerCapture(e.pointerId)}catch(_){}};
const allE=(o,v)=>Object.fromEntries(N.ends(o).map(e=>[e.k,v]));
const start=(id,f)=>{const e=$(id);if(!e)return;let on=false;const go=()=>{if(!on){on=true;f()}};if('IntersectionObserver'in globalThis){const io=new IntersectionObserver(l=>{if(l.some(x=>x.isIntersecting)){io.disconnect();go()}},{rootMargin:'300px'});io.observe(e)}else go()};
start('r',()=>{
const OUTL=[[-6,-5],[6,-5],[6,-.4],[-1,-.4],[-1,5],[-6,5]];
let R={outline:OUTL,zE:3,H:2.4,full:0,round:1,over:.5,ends:allE(OUTL,.45),up:{},adds:[{t:'dormer',k:0,s:.6,p:.8,w:1.5,h:.75,kind:'gable'}]};
const S=Stage('r',880,520,{az:-32,el:34,s:46,t:[0,0,2.5]}),ov=S.ov,hist=[];let hot=null,all=false,D=null,last=null,m,parts,ghost=null;
const build=()=>{const l=N.limits(R);if(R.H>0&&!R.typed)R.H=cl(R.H,l.lo,l.hi);m=N.build(R);parts=R.adds.map(A=>{const i=N.part(R,m,A);if(!i)return null;const q=N.build(i.R);return q.bad?null:q})};
const endPts=()=>m.flat?[]:N.ends(R.outline).map(e=>{const o=R.outline,a=o[e.k],b=o[(e.k+1)%o.length],v=R.ends[e.k]??N.hipAt(e),run=v>.985?0:(1-v)*Math.min(e.run*.49,e.half*2.2),d=N.unit(N.sub(b,a)),nn=[-d[1],d[0]],p=N.add(mid(a,b),nn,run+.03);return{e,v,nn,p:[...p,Math.max(R.zE,m.zAt(p))]}});
/* which part of the roof is under the pointer: one part, or none */
function zone(p){const h=S.pick(...p);if(h&&h.mi>0)return{k:'part',i:h.mi-1};
 for(const b of endPts()){const g=S.go(b.p);if(S.seen(b.p)&&Math.hypot(p[0]-g[0],p[1]-g[1])<22)return{k:'end',b,at:g}}
 let best=null;const near=(list,k,lim)=>list.forEach((l,i)=>{const q=seg(p,S.go(l.a),S.go(l.b));if(q.d<lim&&(!best||q.d<best.d)&&S.seen(l.a.map((v,j)=>v+(l.b[j]-v)*q.t)))best={k,i,l,at:q.q,d:q.d}});near(m.ridges.filter(l=>l.kind==='ridge'),'ridge',15);near(m.eave,'eave',12);if(best)return best;return h&&h.kind==='roof'?{k:'slope',s:h.k,p}:null}
const same=(a,b)=>!a&&!b||a&&b&&a.k===b.k&&a.s===b.s&&a.i===b.i&&(a.b&&a.b.e.k)===(b.b&&b.b.e.k);
const paint=fast=>{build();if(m.bad)return;S.draw([m,...parts.filter(Boolean)],fast);const z=D?D.z:hot,lit=z&&(z.k==='slope'?q=>q.mi===0&&q.kind==='roof'&&q.k===z.s:z.k==='part'?q=>q.mi===z.i+1:null);
 if(lit&&!D){const c=S.cx.canvas,W=c.width,H=c.height,im=S.cx.getImageData(0,0,W,H),d=im.data;for(let y=0;y<H;y++)for(let x=0;x<W;x++){const q=S.F.pick(x,y);if(q&&lit(q)){const i=(y*W+x)*4;d[i]=d[i]*.88+30.6;d[i+1]=d[i+1]*.88+30.6;d[i+2]=d[i+2]*.88+30.6}}S.cx.putImageData(im,0,0)}marks()};
const L3=l=>'M'+P2(S.go(l.a))+'L'+P2(S.go(l.b));
const L=22;
/* the arrows are the whole message: which ways this part goes */
const dirs=(z,ax)=>{if(z.k==='slope')return ax==='y'?[[0,-1],[0,1]]:ax==='x'?[[-1,0],[1,0]]:[[0,-1],[0,1],[-1,0],[1,0]];if(z.k==='ridge')return[[0,-1],[0,1]];const v=way(z),l=Math.hypot(...v)||1;return[[-v[0]/l,-v[1]/l],[v[0]/l,v[1]/l]]};
const edge=z=>z.k==='ridge'||z.k==='eave'?(z.k==='ridge'?m.ridges.filter(l=>l.kind==='ridge'):m.eave)[z.i]:null;
function arrows(z,p,ax){const e=edge(z),q=z.k==='slope'?z.p:z.at,x=p?p[0]:q[0],y=p?p[1]:q[1],v=ax?val().v:.5;return(e?ink(L3(e)):'')+dirs(z,ax).map((u,i)=>{/* at the end of its range that arrow is gone: there is no more to pull */const plus=z.k==='slope'&&ax==='x'||z.k==='end'||z.k==='eave'?i===1:i===0,end=ax&&(plus?v>.995:v<.002);return end?'':ink(arm(x,y,u,ax?9:z.k==='slope'?0:4,L))}).join('')}
/* screen direction in which a ridge end or an eave moves outward, per metre */
function way(z){let n;if(z.k==='end')n=[-z.b.nn[0],-z.b.nn[1],0];else{const l=m.lines[z.l.k];n=[-l.n[0],-l.n[1],-m.kE]}const a=S.go([0,0,3]),b=S.go([n[0],n[1],3+n[2]]);return[b[0]-a[0],b[1]-a[1]]}
const val=()=>{const z=D?D.z:last.z,ax=D?D.ax:last.ax,l=N.limits(R);if(z.k==='ridge'||z.k==='slope'&&ax==='y')return{n:'Height',t:R.H<=0?'Flat':f2(R.H)+' m',v:R.H<=0?0:(R.H-l.lo)/(l.hi-l.lo||1),a:'low',b:'tall',vert:1,raw:r2(R.H),set:v=>{R.H=Math.max(0,v);R.typed=true}};
 if(z.k==='slope')return{n:'Fullness',t:Math.abs(R.full)<.02?'Straight':Math.round(Math.abs(R.full)*100)+'% '+(R.full<0?'hollow':'full'),v:(R.full+1)/2,a:'hollow',b:'full',c:1,raw:Math.round(R.full*100),set:v=>R.full=cl(v/100,-1,1)};
 if(z.k==='end'){const k=z.b.e.k,v=R.ends[k];return{n:'Ridge end',t:v>.985?'Gable':v<.02?'Hipped':Math.round(v*100)+'% to gable',v,a:'hip',b:'gable',raw:Math.round(v*100),set:q=>R.ends[k]=cl(q/100,0,1)}}
 return{n:'Eaves',t:f2(R.over)+' m out',v:R.over/1.1,a:'in',b:'out',raw:r2(R.over),set:v=>R.over=Math.max(0,v)}};
function marks(){let h='';
 if(ghost&&D)h+=`<path d="${ghost.map(l=>'M'+P2(S.go(l[0]))+'L'+P2(S.go(l[1]))).join('')}" fill="none" ${EDGE} stroke-width="3" stroke-linecap="round" stroke-dasharray=".1 6"/><path d="${ghost.map(l=>'M'+P2(S.go(l[0]))+'L'+P2(S.go(l[1]))).join('')}" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-dasharray=".1 6"/>`;
 if(D&&D.z.k!=='view'){const p=[cl(D.l[0],30,850),cl(D.l[1],30,490)],e=p[0]>720;h+=arrows(D.z,p,D.wait?0:D.ax||'y');if(!D.wait){D.tag=[p[0]+(e?-34:34),p[1],e?'end':'start'];h+=tag(...D.tag.slice(0,2),val().t,D.tag[2])}}
 else if(all){const rd=m.ridges.filter(l=>l.kind==='ridge');h+=[...rd,...m.eave.filter(l=>S.seen(mid(l.a,l.b)))].map(l=>ink(L3(l))).join('')+endPts().filter(b=>S.seen(b.p)).map(b=>dot(...S.go(b.p).slice(0,2))).join('')}
 else if(hot&&hot.k!=='part')h+=arrows(hot)+(hot.k==='end'?dot(...hot.at.slice(0,2)):'');
 if(last&&!D)h+=tag(last.at[0],last.at[1],val().t,last.at[2],'data-type="1"').replace('style="','style="cursor:text;');
 ov.innerHTML=h;ov.style.cursor=D?'grabbing':hot?'grab':'default'}
let raf=0;const later=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;paint(true)})},full=()=>{if(raf)cancelAnimationFrame(raf);raf=0;paint()};
const push=w=>{hist.push(w);$('r-undo').disabled=false},snap=()=>JSON.stringify(R);
function turn(z,ax,dx,dy,d){const l=N.limits(R);if(z.k==='ridge'||z.k==='slope'&&ax==='y'){const up=-dy;if(R.H<=0){d.acc=(d.acc||0)+up;if(d.acc>14){R.H=l.lo;d.acc=0}}else{const h=N.step(cl(R.H,l.lo,l.hi),up/46/.83,l.lo,l.hi);R.typed=false;if(h<=l.lo+1e-6&&up<0){d.acc=(d.acc||0)-up;if(d.acc>46){R.H=0;d.acc=0;return}}else d.acc=0;R.H=h}}
 else if(z.k==='slope'){d.v=N.step(d.v===undefined?R.full:d.v,dx/125,-1,1);R.full=Math.abs(d.v)<.045?0:d.v}
 else{const v=d.way,q=Math.max(300,v[0]*v[0]+v[1]*v[1]),k=(dx*v[0]+dy*v[1])/q;if(z.k==='end'){const e=z.b.e,run=Math.min(e.run*.49,e.half*2.2);d.v=N.step(d.v===undefined?R.ends[e.k]:d.v,k/run,0,1);R.ends[e.k]=d.v}else{d.v=N.step(d.v===undefined?R.over:d.v,k,0,1.1);R.over=d.v}}}
ov.addEventListener('pointerdown',e=>{e.preventDefault();grab(ov,e);if(e.target.closest('[data-type]')){typeIt();return}const p=S.at(e),z=zone(p);last=null;D=null;if(!z||z.k==='part'){hot=z;all=false;D=z?null:{z:{k:'view'},p,l:p,az:S.view.az};if(!D)full();return}D={z,p0:p,l:p,was:snap(),wait:1,way:z.k==='end'||z.k==='eave'?way(z):null}});
ov.addEventListener('pointermove',e=>{const p=S.at(e);if(!D){const z=zone(p),ch=!same(z,hot),fol=z&&z.k!=='part'&&!all;if(last&&Math.hypot(p[0]-last.at[0],p[1]-last.at[1])<110)return;if(last){last=null}if(ch){hot=z;full()}else if(fol){hot=z;marks()}return}
 if(D.z.k==='view'){S.view.az=D.az-(p[0]-D.p[0])*.35;later();return}
 if(D.wait){const dx=p[0]-D.p0[0],dy=p[1]-D.p0[1];if(Math.hypot(dx,dy)<5)return;D.wait=0;all=false;D.ax=Math.abs(dx)>Math.abs(dy)?'x':'y';D.v0=cl(val().v,0,1);ghost=[...m.edge,...m.ink.filter(k=>k.kind!=='break')].map(l=>[(l[0]||l.a).slice(),(l[1]||l.b).slice()]).filter(l=>S.seen(mid(l[0],l[1])))}
 turn(D.z,D.ax,p[0]-D.l[0],p[1]-D.l[1],D);D.l=p;later()});
const end=()=>{if(!D)return;const d=D;if(d.z.k==='view'){D=null;hot=null;full();return}if(d.wait){D=null;all=!all;full();return}push(d.was);last={z:d.z,ax:d.ax,at:d.tag||[440,480,'middle']};D=null;ghost=null;hot=null;full()};
ov.addEventListener('pointerup',end);ov.addEventListener('pointercancel',end);ov.addEventListener('pointerleave',()=>{if(!D&&hot){hot=null;full()}});
function typeIt(){if(!last)return;const q=val(),b=$('r-in'),i=b.firstElementChild;b.hidden=false;b.style.left=last.at[0]/8.8+(last.at[2]==='start'?6:last.at[2]==='end'?-6:0)+'%';b.style.top=last.at[1]/5.2+'%';i.value=q.raw;i.setAttribute('aria-label',q.n);i.focus();i.select();const fin=ok=>{if(b.hidden)return;b.hidden=true;const v=parseFloat(i.value.replace(',','.'));if(ok&&Number.isFinite(v)){push(snap());q.set(v)}full()};i.onkeydown=e=>{if(e.key==='Enter')fin(true);if(e.key==='Escape')fin(false);e.stopPropagation()};i.onblur=()=>fin(true)}
$('r').addEventListener('keydown',e=>{const k=e.key;if((e.metaKey||e.ctrlKey)&&k==='z'){e.preventDefault();return undo()}if(k==='Escape'){all=false;last=null;return full()}if(!/^Arrow/.test(k))return;e.preventDefault();push(snap());const y=/Up|Down/.test(k),z={k:'slope',s:0},d={acc:99};D={z,ax:y?'y':'x',v0:0,p0:[440,260]};D.v0=val().v;turn(z,D.ax,k==='ArrowLeft'?-9:9,k==='ArrowUp'?-8:8,d);last={z,ax:D.ax,at:[440,486,'middle']};D=null;full()});
const undo=()=>{const h=hist.pop();if(h)R=JSON.parse(h);$('r-undo').disabled=!hist.length;last=null;full()};
press($('r-top'),{undo});
full();
});
start('f',()=>{
const O2=[[-6,-3.3],[6,-3.3],[6,3.3],[-6,3.3]],start=()=>({H:3.4,adds:[{t:'dormer',k:0,s:.27,p:-1.9,w:3.8,h:.8,kind:'gable'},{t:'dormer',k:0,s:.7,p:.9,w:2,h:1.2,kind:'gable'}],ops:[{f:'0.wall.0',x:9.2,y:0,w:1.05,h:2.1,s:'arch'}],sel:-1});
let Q=start(),armed=true,FC={},M=[],D=null,hov=null,hist=[],drawGhost=null;
const S=Stage('f',880,520,{az:-44,el:25,s:43,t:[0,-1,3.1]}),ov=S.ov,snap=()=>JSON.stringify(Q),push=w=>{hist.push(w);$('f-undo').disabled=false};
const R=()=>({outline:O2,zE:3,H:Q.H,full:0,round:1,over:.45,ends:{1:1,3:1},up:{},adds:Q.adds});
const v3=(a,b,k=1)=>a.map((v,i)=>v+b[i]*k),d3=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0),sb=(a,b)=>a.map((v,i)=>v-b[i]),l3=a=>Math.sqrt(d3(a,a)),un=a=>{const l=l3(a)||1;return a.map(v=>v/l)};
/* every flat face an opening can sit on, each with its own left-to-right and bottom-to-top */
function faces(){FC={};M.forEach((q,mi)=>{if(!q)return;q.m.polys.forEach(p=>{if(p.kind!=='wall'&&p.kind!=='roof')return;const id=mi+'.'+p.kind+'.'+p.k;if(FC[id])return;const o=p.p[0],u=un(sb(p.p[1],o)),r=sb(p.p[2],o),v=un(v3(r,u,-d3(r,u))),n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];FC[id]={id,mi,kind:p.kind,k:p.k,o,u,v,n,poly:p.p.map(q=>[d3(sb(q,o),u),d3(sb(q,o),v)])}})})}
const P=(f,x,y,out=0)=>v3(v3(v3(f.o,f.u,x),f.v,y),f.n,out);
const host=f=>{const A=f.mi?Q.adds[f.mi-1]:null,gab=f.poly.length>8;if(f.kind==='roof')return A?(A.p<0?"wing's roof":"dormer's roof"):'slope';if(!A)return gab?'gable end':'wall';return A.p<0?(gab?"wing's gable end":"wing's side wall"):(gab?'dormer front':"dormer's side")};
/* does it fit: inside the face, clear of other openings, and not where another part of the house covers the face */
function fits(f,o,skip){const e=.1,q=[[o.x-e,o.y===0?.001:o.y-e],[o.x+o.w+e,o.y===0?.001:o.y-e]],top=SHAPE.poly({kind:o.s,k:1},o.w+2*e,o.h+(o.y?e:0)+e,6).map(p=>[p[0]+o.x-e,p[1]+(o.y===0?.001:o.y-e)]);for(const p of[...q,...top])if(!SHAPE.inside(p,f.poly))return false;
 for(let i=0;i<=4;i++)for(let j=0;j<=4;j++){const p=P(f,o.x+o.w*i/4,o.y+o.h*j/4,.06);for(let m=0;m<M.length;m++){if(m===f.mi||!M[m])continue;if(SHAPE.inside(p,M[m].out)){const z=M[m].m.zAt(p);if(p[2]<z-.02&&(m===0||f.mi!==0||p[2]>M[m].lo))return false}}}
 return!Q.ops.some((r,i)=>i!==skip&&r.f===f.id&&o.x<r.x+r.w+.12&&o.x+o.w+.12>r.x&&o.y<r.y+r.h+.12&&o.y+o.h+.12>r.y)}
const DEF=f=>f.kind==='roof'?[.95,1.2]:f.mi&&Q.adds[f.mi-1].p>0?[.8,.95]:[1.1,1.35];
function seat(f,x,y,base){const[w,h]=base||DEF(f);for(const k of[1,.8,.62,.48])for(const dy of[0,-.15,.15,-.35,.35,-.6,.6]){const o={f:f.id,x:x-w*k/2,y:Math.max(f.kind==='wall'&&!f.mi?0:.02,y-h*k/2+dy),w:w*k,h:h*k,s:'square'};if(fits(f,o))return o}return null}
/* turn openings into model pieces, so walls and roofs hide them properly */
function pieces(o,i,f){const st={kind:o.s,k:1},t=f.kind==='roof'?.1:.05,fr=Math.min(.075,o.w*.14),out=SHAPE.poly(st,o.w,o.h,12),sx=(o.w-2*fr)/o.w,sy=(o.h-2*fr)/o.h,at=(p,z)=>P(f,o.x+p[0],o.y+p[1],z),inn=out.map(p=>[fr+p[0]*sx,fr+p[1]*sy]),r=[{kind:'glass',k:i,p:out.map(p=>at(p,t*.6))}];out.forEach((p,j)=>{const q=out[(j+1)%out.length],a=inn[j],b=inn[(j+1)%out.length];r.push({kind:'frame',k:i,p:[at(p,t),at(q,t),at(b,t),at(a,t)]});if(f.kind==='roof')r.push({kind:'frame',k:i,p:[at(p,t),at(q,t),at(q,0),at(p,0)]})});
 const bar=(x0,y0,x1,y1)=>r.push({kind:'frame',k:i,p:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]].map(p=>at(p,t*.85))}),b=.02;if(o.w>.5)bar(o.w/2-b,fr,o.w/2+b,o.h-fr);if(o.s!=='round'&&f.kind==='wall')bar(fr,o.h*.5-b,o.w-fr,o.h*.5+b);return r}
function build(fast){const r=R(),m=N.build(r);M=[{m,out:r.outline,lo:0}];r.adds.forEach(A=>{const i=N.part(r,m,A);if(!i)return M.push(null);const q=N.build(i.R);M.push(q.bad?null:{m:q,out:i.R.outline,lo:i.R.z0||0})});faces();const op=[];Q.ops.forEach((o,i)=>{const f=FC[o.f];o.out=!f||!fits(f,o,i);if(!o.out)op.push(...pieces(o,i,f))});
 const mods=M.filter(Boolean).map(q=>q.m);S.map=M.map((q,i)=>q?i:-1).filter(i=>i>=0);mods.push({polys:op,ink:[],edge:[]});S.draw(mods,fast);marks()}
const hit=p=>{const h=S.pick(...p);if(!h)return null;if(h.kind==='glass'||h.kind==='frame')return{op:h.k};const mi=S.map[h.mi],f=FC[mi+'.'+h.kind+'.'+h.k];return f?{f}:null},
 on=(f,p)=>{const q=S.plane(p[0],p[1],f.n,f.o);if(!q)return null;const r=sb(q,f.o);return[d3(r,f.u),d3(r,f.v)]};
const path=(f,o)=>'M'+SHAPE.poly({kind:o.s,k:1},o.w,o.h,10).map(q=>P2(S.go(P(f,o.x+q[0],o.y+q[1],.06)))).join('L')+'Z';
function marks(){let h='';const o=Q.ops[Q.sel];if(o&&!o.out){const f=FC[o.f];h+=ink(path(f,o));const c=S.go(P(f,o.x+o.w,o.y+o.h,.06));h+=`<g data-b="size" style="cursor:nwse-resize"><circle cx="${c[0]}" cy="${c[1]}" r="17" fill="transparent"/>${dot(c[0],c[1])}</g>`}
 const g=drawGhost||hov&&hov.g;if(g&&!g.none){const f=FC[g.f];h+=`<path d="${path(f,g)}" fill="#fff" fill-opacity=".14"/>`+ink(path(f,g))}
 if(D&&D.k==='size'&&D.mv&&o&&!o.out){const c=S.go(P(FC[o.f],o.x+o.w,o.y+o.h,.06));h+=tag(c[0]+14,c[1]-10,f2(o.w)+' × '+f2(o.h)+' m','start')}
 if(drawGhost)h+=tag(cl(D.p[0],90,790),cl(D.p[1]+34,20,500),f2(drawGhost.w)+' × '+f2(drawGhost.h)+' m');ov.innerHTML=h;ov.style.cursor=armed&&!(hov&&hov.op!==undefined)?'crosshair':hov&&hov.op!==undefined?'grab':'default'}
/* from a skylight to a dormer that carries the same window, and back */
function toDormer(i){const o=Q.ops[i],f=FC[o.f],L=f.poly[1][0],e=(O2[1][0]-O2[0][0]),q=P(f,o.x+o.w/2,o.y),A={t:'dormer',k:f.k,s:cl((d3(sb(q,[...O2[f.k],3]),f.u))/e,.05,.95),p:cl(-d3(sb(q,[...O2[f.k],3]),[f.n[0],f.n[1],0])/Math.hypot(f.n[0],f.n[1]),.35,1.25),w:Math.max(1.2,o.w+.55),h:Math.max(.9,o.h*.8+.3),kind:'gable'};Q.adds.push(A);const mi=Q.adds.length;Q.ops.splice(i,1);build();const g=FC[mi+'.wall.0'];if(!g){Q.adds.pop();Q.ops.splice(i,0,o);return false}const W=g.poly[1][0],n=seat(g,W/2,.62,[Math.min(o.w,W-.35),Math.min(o.h,1.05)]);if(!n){Q.adds.pop();Q.ops.splice(i,0,o);return false}n.s=o.s;n.was=o;Q.ops.push(n);Q.sel=Q.ops.length-1;return true}
function toFlat(i){const o=Q.ops[i],mi=+o.f.split('.')[0],b=o.was;Q.ops=Q.ops.filter(q=>+q.f.split('.')[0]!==mi).map(q=>{const a=q.f.split('.');return+a[0]>mi?{...q,f:[a[0]-1,a[1],a[2]].join('.')}:q});Q.adds.splice(mi-1,1);Q.ops.push(b);Q.sel=Q.ops.length-1}
function put(o,w){Q.ops.push(o);Q.sel=Q.ops.length-1;push(w);const f=FC[o.f];hov=null;all()}
const all=()=>{build();card()};let raf=0;const later=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;build(true);card(1)})};
ov.addEventListener('pointerdown',e=>{e.preventDefault();grab(ov,e);const p=S.at(e),h=hit(p);if(e.target.closest('[data-b]')){D={k:'size',p,was:snap(),o:{...Q.ops[Q.sel]}};return}if(h&&h.op!==undefined){Q.sel=h.op;const o=Q.ops[h.op],q=on(FC[o.f],p);D={k:'move',p,was:snap(),g:[q[0]-o.x,q[1]-o.y]};hov=null;all();return}
 if(armed&&h&&h.f){D={k:'draw',p,p0:p,f:h.f,a:on(h.f,p),was:snap()};return}Q.sel=-1;D={k:'view',p,az:S.view.az};all()});
ov.addEventListener('pointermove',e=>{const p=S.at(e);if(!D){const h=hit(p);hov=h?h.op!==undefined?{op:h.op,p}:armed?{g:(()=>{const q=on(h.f,p);return q&&seat(h.f,...q)||{none:1}})(),p}:null:null;marks();return}D.p=p;
 if(D.k==='view'){if(!D.go&&Math.abs(p[0]-D.p0x)<4)return;S.view.az=D.az-(p[0]-D.p0x)*.35;later();return}
 if(D.k==='draw'){if(Math.hypot(p[0]-D.p0[0],p[1]-D.p0[1])<6&&!drawGhost)return;const q=on(D.f,p);if(!q)return;const lo=D.f.kind==='wall'&&!D.f.mi||D.f.kind==='wall'&&M[D.f.mi].lo===0?Math.min(D.a[1],q[1])<.22:false,y0=lo?0:Math.min(D.a[1],q[1]),o={f:D.f.id,x:Math.min(D.a[0],q[0]),y:y0,w:Math.abs(q[0]-D.a[0]),h:Math.max(D.a[1],q[1])-y0,s:'square'};if(o.w>.25&&o.h>.25&&fits(D.f,o))drawGhost=o;marks();return}
 const o=Q.ops[Q.sel],f=FC[o.f],q=on(f,p);if(!q)return;if(D.k==='move'){D.mv=1;const x=q[0]-D.g[0];let y=q[1]-D.g[1];if(f.kind==='wall'&&M[f.mi].lo===0&&y<.14)y=0;for(const[a,b]of[[x,y],[x,y-.1],[x,y-.25],[x,y+.1],[x,o.y],[o.x,y]]){const t={...o,x:a,y:b};if(fits(f,t,Q.sel)){o.x=a;o.y=b;break}}}
 else{D.mv=1;const w=Math.max(.3,q[0]-o.x),h=Math.max(.3,q[1]-o.y);for(const[a,b]of[[w,h],[w,o.h],[o.w,h]])if(fits(f,{...o,w:a,h:b},Q.sel)){o.w=a;o.h=b;break}}later()});
const up=()=>{if(!D)return;const d=D;D=null;if(d.k==='draw'){const g=drawGhost||seat(d.f,...d.a);drawGhost=null;if(g&&!g.none)put(g,d.was);else all();return}if(d.mv)push(d.was);all()};
ov.addEventListener('pointerdown',e=>{if(D)D.p0x=S.at(e)[0]});ov.addEventListener('pointerup',up);ov.addEventListener('pointercancel',up);ov.addEventListener('pointerleave',()=>{if(!D){hov=null;marks()}});
let shown=null;function card(fast){const o=Q.ops[Q.sel],b=$('f-card');if(fast&&shown===Q.sel&&o){const w=$('f-w'),h=$('f-h');if(w&&w!==document.activeElement){w.value=f2(o.w);h.value=f2(o.h)}return}shown=Q.sel;
 if(!o){const out=Q.ops.filter(o=>o.out).length;b.innerHTML=`<p class="bb-name">Nothing selected</p><p>With <b>Opening</b> on, point at any wall, gable, dormer or slope. The thin outline is what a click will make, at its real size. Press and drag to draw your own size.</p>${out?`<p>${out===1?'One opening has':out+' openings have'} no room at this height. Raise the roof and ${out===1?'it returns':'they return'}.</p>`:''}`;return}
 const f=FC[o.f],A=f&&f.mi?Q.adds[f.mi-1]:null,sl=f&&f.kind==='roof'&&!f.mi;b.innerHTML=`<p class="bb-name">${f&&f.kind==='roof'?'Skylight':o.y===0?'Doorway':'Window'}</p><p>${f?'In the '+host(f)+'.':''}</p>${sl||o.was?`<h5>On the slope</h5>${segs('lie',[['flat','Skylight'],['dormer','Dormer']],sl?'flat':'dormer')}`:''}<h5>Shape</h5>${segs('s',[['square','Square'],['arch','Arch'],['pointed','Pointed'],['round','Round']],o.s)}<div class="bb-f" style="grid-template-columns:1fr 1fr"><label>Width, m<input type="text" id="bb-f-w" value="${f2(o.w)}"></label><label>Height, m<input type="text" id="bb-f-h" value="${f2(o.h)}"></label></div><div class="bb-row" style="margin-top:12px"><button type="button" class="bb-b" data-bx="del">Delete</button></div>`;
 for(const[i,k]of[['f-w','w'],['f-h','h']])$(i).addEventListener('change',e=>{const v=parseFloat(e.target.value.replace(',','.'));if(v>.1){const t={...o,[k]:v};if(k==='w')t.x=o.x+(o.w-v)/2;if(fits(f,t,Q.sel)){push(snap());Object.assign(o,t)}}all()})}
press($('f-card'),{s(v){const o=Q.ops[Q.sel];push(snap());o.s=v;all()},lie(v){const w=snap(),o=Q.ops[Q.sel];if(v==='dormer'&&!o.was){if(toDormer(Q.sel))push(w)}else if(v==='flat'&&o.was){toFlat(Q.sel);push(w)}all()},del(){push(snap());const o=Q.ops[Q.sel];if(o.was){toFlat(Q.sel);Q.ops.pop()}else Q.ops.splice(Q.sel,1);Q.sel=-1;all()}});
press($('f-top'),{arm(v,b){armed=!armed;b.setAttribute('aria-pressed',armed);hov=null;marks()},undo(){const h=hist.pop();if(h)Q=JSON.parse(h);$('f-undo').disabled=!hist.length;$('f-H').value=Q.H;all()}});
let hs=null;$('f-H').addEventListener('input',e=>{if(!hs)hs=snap();Q.H=+e.target.value;later()});$('f-H').addEventListener('change',()=>{if(hs)push(hs);hs=null;all()});
$('f').addEventListener('keydown',e=>{if(e.target.tagName==='INPUT')return;if((e.key==='Delete'||e.key==='Backspace')&&Q.sel>=0){e.preventDefault();$('f-card').querySelector('[data-bx=del]').click()}if(e.key==='Escape'){Q.sel=-1;all()}if((e.metaKey||e.ctrlKey)&&e.key==='z'){e.preventDefault();$('f-undo').click()}});
all();
});
start('w',()=>{
const WW=9.4,WH=3.3,K=88,X0=26,Y0=40+WH*K,VW=880,VH=430,g=(n)=>({f:n}),sp=(d,at,a,b)=>({d,at,a,b}),gl=()=>({f:'glass'}),so=()=>({f:'solid'});
const even=(c,r)=>{const row=n=>n<2?gl():sp('v',1/n,gl(),row(n-1)),go=n=>n<2?row(c):sp('h',1/n,row(c),go(n-1));return go(r)};
const FIN={Ivory:'#f3eee0','Dark oak':'#5b3f2c',Pine:'#1f3f2e',Iron:'#2b2e2d',Terracotta:'#b05c3c'};
const look=(name,x={})=>({name,kind:'square',k:1,use:'window',tree:gl(),fw:.07,edge:'plain',col:'Ivory',sill:true,open:'left',...x});
const START=()=>({L:{a:look('Garden window',{tree:even(2,3)}),b:look('Arched door',{kind:'arch',use:'door',tree:sp('h',.42,so(),even(2,2)),col:'Pine',sill:false,fw:.08}),c:look('Chapel window',{kind:'pointed',tree:sp('h',.55,even(2,1),sp('v',.5,gl(),gl())),edge:'step'}),d:look('Porthole',{kind:'round',tree:gl(),col:'Dark oak',sill:false,edge:'band'}),e:look('Shopfront',{tree:sp('h',.24,so(),sp('h',.72,even(3,1),even(6,1))),col:'Dark oak'})},W:[{id:1,look:'b',x:.7,y:0,w:1.25,h:2.45},{id:2,look:'a',x:2.9,y:.9,w:1.2,h:1.5},{id:3,look:'a',x:4.6,y:.9,w:1.2,h:1.5},{id:4,look:'d',x:7.0,y:1.3,w:1,h:1}],n:5,keep:['a','b','c','d','e']});
let Q=START(),sel=2,tool='pick',mode='size',swap=false,stamp=null,D=null,hov=null,raw=null,lastRaw=null,tidy=true,more=false,hist=[];const ov=$('w-ov'),snap=()=>JSON.stringify([Q,sel]),push=w=>{hist.push(w);if(hist.length>80)hist.shift();$('w-undo').disabled=false};
const X=x=>X0+x*K,Y=y=>Y0-y*K,o=()=>Q.W.find(q=>q.id===sel),lk=q=>Q.L[q.look],at=e=>{const r=ov.getBoundingClientRect();return[((e.clientX-r.left)/r.width*VW-X0)/K,(Y0-(e.clientY-r.top)/r.height*VH)/K]};
const pathOf=(l,x,y,w,h)=>'M'+SHAPE.poly(l,w,h).map(p=>X(x+p[0]).toFixed(1)+' '+Y(y+p[1]).toFixed(1)).join('L')+'Z';
/* panes: split a rectangle again and again. Each split is a bar. */
const panes=(t,r,fw,P=[],B=[],par=[])=>{if(!t.d){P.push({t,r,par});return{P,B}}const[x,y,w,h]=r;B.push({t,r,par,v:t.d==='v'});if(t.d==='v'){panes(t.a,[x,y,w*t.at,h],fw,P,B,[...par,[t,'a']]);panes(t.b,[x+w*t.at,y,w*(1-t.at),h],fw,P,B,[...par,[t,'b']])}else{panes(t.a,[x,y,w,h*t.at],fw,P,B,[...par,[t,'a']]);panes(t.b,[x,y+h*t.at,w,h*(1-t.at)],fw,P,B,[...par,[t,'b']])}return{P,B}};
const inner=(q,l)=>{const f=l.fw;return[q.x+f,q.y+(l.use==='door'?0:f),q.w-2*f,q.h-f-(l.use==='door'?0:f)]};
const dark=(c,k)=>'#'+[1,3,5].map(i=>Math.round(parseInt(c.slice(i,i+2),16)*k).toString(16).padStart(2,'0')).join('');
let uid=0;function art(q,l,S1=1,tr=''){const id='bb-c'+(++uid),d=pathOf(l,q.x,q.y,q.w,q.h),c=FIN[l.col],line=dark(c,.62),f=l.fw*K;let h=`<g ${tr}><clipPath id="${id}"><path d="${d}"/></clipPath>`;
 if(l.edge==='band')h+=`<path d="${d}" fill="none" stroke="${dark(c,.8)}" stroke-width="${.26*K}" stroke-linejoin="miter"/><path d="${d}" fill="none" stroke="${c}" stroke-width="${.23*K}"/>`;
 h+=`<g clip-path="url(#${id})"><path d="${d}" fill="${l.use==='hole'?'#b9c9c4':'#8fa9ad'}"/>`;
 if(l.use==='hole')h+=`<path d="${d}" fill="none" stroke="#c9c1ab" stroke-width="${.2*K}"/><path d="${d}" fill="none" stroke="#8d8770" stroke-width="1.5"/>`;
 else{const r=inner(q,l),{P,B}=panes(l.tree,r);h+=P.map(p=>{const[x,y,w,H]=p.r,a=X(x),b=Y(y+H),ww=w*K,hh=H*K;return p.t.f==='solid'?`<rect x="${a}" y="${b}" width="${ww}" height="${hh}" fill="${c}"/><rect x="${a+ww*.12}" y="${b+Math.min(hh*.14,12)}" width="${ww*.76}" height="${Math.max(0,hh-2*Math.min(hh*.14,12))}" fill="${dark(c,.9)}" stroke="${line}" stroke-width="1"/>`:p.t.f==='open'?`<rect x="${a}" y="${b}" width="${ww}" height="${hh}" fill="#c4d3cd"/>`:`<path d="M${a+ww*.1} ${b+hh*.62}L${a+ww*.55} ${b+hh*.1}H${a+ww*.78}L${a+ww*.1} ${b+hh*.88}Z" fill="#fff" opacity=".2"/>`}).join('');
  const bw=Math.max(3,l.fw*K*.5);h+=B.map(b=>{const[x,y,w,H]=b.r;return b.v?`<rect x="${X(x+w*b.t.at)-bw/2}" y="${Y(y+H)}" width="${bw}" height="${H*K}" fill="${c}" stroke="${line}" stroke-width=".8"/>`:`<rect x="${X(x)}" y="${Y(y+H*b.t.at)-bw/2}" width="${w*K}" height="${bw}" fill="${c}" stroke="${line}" stroke-width=".8"/>`}).join('');
  h+=`<path d="${d}" fill="none" stroke="${line}" stroke-width="${2*f+2}"/><path d="${d}" fill="none" stroke="${c}" stroke-width="${2*f}"/>`;if(l.edge==='step')h+=`<path d="${d}" fill="none" stroke="${line}" stroke-width="${f*1.15}"/><path d="${d}" fill="none" stroke="${c}" stroke-width="${f*1.15-2}"/>`;if(l.use==='door'){const y=Y(q.y+Math.min(1.02,q.h*.45)),knob=x=>`<circle cx="${x}" cy="${y}" r="4" fill="#d9b978" stroke="#5e4a22"/>`;h+=l.open==='both'?`<path d="M${X(q.x+q.w/2)} ${Y(q.y+q.h)}V${Y(q.y)}" stroke="${line}" stroke-width="2"/>`+knob(X(q.x+q.w/2)-9)+knob(X(q.x+q.w/2)+9):knob(l.open==='left'?X(q.x+q.w)-f-9:X(q.x)+f+9)}}
 h+=`</g><path d="${d}" fill="none" stroke="#6b6650" stroke-width="1.2"/>`;if(l.sill&&l.use==='window'&&l.kind!=='round')h+=`<rect x="${X(q.x)-7}" y="${Y(q.y)-1}" width="${q.w*K+14}" height="8" rx="1.5" fill="${c}" stroke="${line}" stroke-width="1"/>`;return h+'</g>'}
const clash=(q,skip)=>q.x<-1e-6||q.y<-1e-6||q.x+q.w>WW+1e-6||q.y+q.h>WH-.08||Q.W.some(r=>r.id!==skip&&q.x<r.x+r.w+.08&&q.x+q.w+.08>r.x&&q.y<r.y+r.h+.08&&q.y+q.h+.08>r.y);
const under=p=>[...Q.W].reverse().find(q=>SHAPE.inside([p[0]-q.x,p[1]-q.y],SHAPE.poly(lk(q),q.w,q.h)));
/* where the next bar would go: it starts at the pane edge you are nearest */
function barAt(q,p){const l=lk(q);if(l.use==='hole')return null;const{P,B}=panes(l.tree,inner(q,l));for(const b of B){const[x,y,w,h]=b.r,d=b.v?Math.abs(p[0]-x-w*b.t.at):Math.abs(p[1]-y-h*b.t.at),i=b.v?p[1]>y&&p[1]<y+h:p[0]>x&&p[0]<x+w;if(i&&d<.055)return{bar:b}}
 const n=P.find(n=>{const[x,y,w,h]=n.r;return p[0]>=x&&p[0]<=x+w&&p[1]>=y&&p[1]<=y+h});if(!n)return null;if(swap)return{pane:n};const[x,y,w,h]=n.r,u=(p[0]-x)/w,v=(p[1]-y)/h,up=Math.min(v,1-v)*h<Math.min(u,1-u)*w,sn=t=>{for(const s of[.5,1/3,2/3])if(Math.abs(t-s)<.05)return s;return t};return{pane:n,d:up?'v':'h',at:cl(sn(up?u:v),.04,.96)}}
const bd=(x,y,k,c='grab',r=4.2)=>`<g data-b="${k}" style="cursor:${c}"><circle cx="${x}" cy="${y}" r="16" fill="transparent"/>${dot(x,y,r)}</g>`;
const mm=v=>f2(v)+' m';
function draw(){uid=0;let h=`<rect width="${VW}" height="${VH}" fill="#dfe6df"/><rect y="${Y0}" width="${VW}" height="${VH-Y0}" fill="#b9c2a0"/><rect x="${X(0)}" y="${Y(WH)}" width="${WW*K}" height="${WH*K}" fill="#efe6d5"/><rect x="${X(0)-8}" y="${Y(WH)-14}" width="${WW*K+16}" height="14" fill="#7e5442"/>`;
 h+=Q.W.map(q=>art(q,lk(q))).join('');const q=o(),l=q&&lk(q);
 if(hov&&hov.id&&hov.id!==sel){const t=Q.W.find(w=>w.id===hov.id);if(t)h+=ink(pathOf(lk(t),t.x,t.y,t.w,t.h),'opacity=".85"')}
 if(q){h+=ink(pathOf(l,q.x,q.y,q.w,q.h));const cx=q.x+q.w/2,cy=q.y+q.h/2;
  if(D&&D.mv&&D.b!=='bar'&&D.b!=='pt'&&D.b!=='bend'){const y=Y(q.y)+ (l.use==='door'?16:26);h+=tag(X(cx),Y(q.y+q.h)-24>18?Y(q.y+q.h)-24:18,D.b==='move'?`${mm(q.x)} from the left · ${mm(q.y)} up`:D.b==='rise'?`Curve ${mm(rise(q,l))} tall`:`${f2(q.w)} × ${f2(q.h)} m`)}
  if(mode==='size'&&!(D&&D.b==='move')){h+=bd(X(q.x),Y(cy),'l','ew-resize')+bd(X(q.x+q.w),Y(cy),'r','ew-resize')+bd(X(cx),Y(q.y+q.h),'t','ns-resize')+(q.y>0||l.use!=='door'?bd(X(cx),Y(q.y),'s','ns-resize'):'');if(l.kind==='arch'||l.kind==='pointed')h+=bd(X(q.x+q.w),Y(q.y+q.h-rise(q,l)),'rise','ns-resize',2.8);if(l.use==='door'&&!D){const f=(a,b)=>`M${X(a)} ${Y(q.y+q.h*.97)}L${X(b)} ${Y(q.y+q.h/2)}L${X(a)} ${Y(q.y)}`,L=q.x+.04,R=q.x+q.w-.04;h+=`<path d="${l.open==='both'?f(L,cx)+f(R,cx):l.open==='left'?f(L,R):f(R,L)}" fill="none" ${EDGE} stroke-width="2.6" stroke-dasharray="4 5" pointer-events="none"/><path d="${l.open==='both'?f(L,cx)+f(R,cx):l.open==='left'?f(L,R):f(R,L)}" fill="none" stroke="#fff" stroke-width="1.2" stroke-dasharray="4 5" pointer-events="none"/>`}}
  if(mode==='outline')SHAPE.pts(l,q.w,q.h).forEach((p,i,A)=>{const r=A[(i+1)%A.length],m=[(p.p[0]+r.p[0])/2+(p.d?p.d[0]:0),(p.p[1]+r.p[1])/2+(p.d?p.d[1]:0)];h+=bd(X(q.x+m[0]*q.w),Y(q.y+m[1]*q.h),'bend:'+i,'move',2.8)+bd(X(q.x+p.p[0]*q.w),Y(q.y+p.p[1]*q.h),'pt:'+i,'move')});
  if(mode==='bars'&&hov&&hov.b){const b=hov.b;if(b.bar&&!swap){const[x,y,w,H]=b.bar.r,t=b.bar.t.at;h+=ink(b.bar.v?`M${X(x+w*t)} ${Y(y)}V${Y(y+H)}`:`M${X(x)} ${Y(y+H*t)}H${X(x+w)}`)}else if(b.pane){const[x,y,w,H]=b.pane.r;h+=`<rect x="${X(x)}" y="${Y(y+H)}" width="${w*K}" height="${H*K}" fill="#fff" fill-opacity=".16" pointer-events="none"/>`;if(!swap)h+=ink(b.d==='v'?`M${X(x+w*b.at)} ${Y(y)}V${Y(y+H)}`:`M${X(x)} ${Y(y+H*b.at)}H${X(x+w)}`)}}
  if(D&&D.b==='bar'){const t=D.t.at;h+=tag(X(cx),Y(q.y+q.h)-24>18?Y(q.y+q.h)-24:18,t<.05||t>.95?'':Math.round(t*100)+'% / '+Math.round(100-t*100)+'%')}}
 if(hov&&hov.g){h+=`<g opacity=".55" pointer-events="none">${art(hov.g,Q.L[hov.g.look])}</g>`}
 if(raw)h+=`<path d="M${raw.map(p=>X(p[0])+' '+Y(p[1])).join('L')}" fill="#fff" fill-opacity=".14"/>`+ink(`M${raw.map(p=>X(p[0])+' '+Y(p[1])).join('L')}`);if(D&&D.b==='box'&&D.g)h+=`<path d="${pathOf(look('',{kind:'square'}),D.g.x,D.g.y,D.g.w,D.g.h)}" fill="#fff" fill-opacity=".14"/>`+ink(pathOf(look('',{kind:'square'}),D.g.x,D.g.y,D.g.w,D.g.h))+tag(X(D.g.x+D.g.w/2),Math.max(18,Y(D.g.y+D.g.h)-22),`${f2(D.g.w)} × ${f2(D.g.h)} m`);
 ov.innerHTML=h;ov.style.cursor=tool!=='pick'||stamp?'crosshair':mode==='bars'&&hov&&hov.b?(hov.b.bar&&!swap?(hov.b.bar.v?'ew-resize':'ns-resize'):'copy'):hov&&hov.id?'grab':'default'}
const rise=(q,l)=>Math.min(q.w/2*l.k*(l.kind==='pointed'?1.72:1),q.h*.92);
function free(l,q){if(l.kind!=='free'){l.pts=SHAPE.pts(l,q.w,q.h).map(p=>({p:p.p.slice(),...(p.d?{d:p.d.slice()}:{})}));l.kind='free'}}
/* after an outline edit the opening's box is measured again, so width and height stay true */
function refit(q,l){const b=SHAPE.box(SHAPE.poly(l,q.w,q.h,40)),w=b[2]-b[0],h=b[3]-b[1];if(w<.15||h<.15)return;l.pts=l.pts.map(p=>({p:[(p.p[0]*q.w-b[0])/w,(p.p[1]*q.h-b[1])/h],...(p.d?{d:[p.d[0]*q.w/w,p.d[1]*q.h/h]}:{})}));q.x+=b[0];q.y+=b[1];q.w=w;q.h=h}
const newId=()=>Q.n++,addLook=l=>{const k='n'+Q.n++;Q.L[k]=l;return k};
ov.addEventListener('pointerdown',e=>{e.preventDefault();grab(ov,e);const p=at(e),b=e.target.closest('[data-b]'),q=o();
 if(stamp){const G=ghost(p);if(G){push(snap());G.id=newId();Q.W.push(G);sel=G.id;mode='size';stamp=null;say('')}else say('No clear wall there. Try beside it.');hov=null;return all()}
 if(tool==='free'){raw=[p];D={b:'free'};return}if(tool==='box'){D={b:'box',p};return}
 if(b&&q){const[k,i]=b.dataset.b.split(':');D={b:k,i:+i,p,was:snap(),q:{...q}};if(k==='pt'||k==='bend'){free(lk(q),q)}return}
 if(mode==='bars'&&q){const a=barAt(q,p);if(a){const w=snap();if(a.bar&&!swap){D={b:'bar',t:a.bar.t,r:a.bar.r,v:a.bar.v,par:a.bar.par,was:w,p};return}if(a.pane){const t=a.pane.t;push(w);if(swap)t.f={glass:'solid',solid:'open',open:'glass'}[t.f];else{const f=t.f;delete t.f;Object.assign(t,sp(a.d,a.at,{f},{f}))}hov=null;return all()}}}
 const u=under(p);if(u){if(u.id!==sel){mode='size';swap=false}sel=u.id;hov=null;D={b:'move',p,was:snap(),q:{...u}}}else{sel=0;mode='size'}all()});
const ghost=p=>{const l=Q.L[stamp],s=l.size||[1.1,1.4],door=l.use==='door',G={look:stamp,w:s[0],h:s[1],x:cl(p[0]-s[0]/2,0,WW-s[0]),y:door?0:cl(p[1]-s[1]/2,0,WH-s[1]-.1)};if(!clash(G))return G;for(let i=1;i<14;i++)for(const k of[i*.08,-i*.08]){const T={...G,x:G.x+k};if(!clash(T))return T}return null};
ov.addEventListener('pointermove',e=>{const p=at(e),q=o();if(!D){const was=JSON.stringify(hov&&[hov.id,hov.b&&[hov.b.d,hov.b.at,!!hov.b.bar]]);if(stamp)hov={g:ghost(p)};else if(tool==='pick'){const u=under(p);hov={id:u&&u.id,b:mode==='bars'&&q&&u===q?barAt(q,p):null}}else hov=null;if(stamp||mode==='bars'||JSON.stringify(hov&&[hov.id,null])!==was)draw();return}
 if(D.b==='free'){const l=raw.at(-1);if(Math.hypot(p[0]-l[0],p[1]-l[1])>.03){raw.push([cl(p[0],0,WW),cl(p[1],0,WH-.1)]);draw()}return}
 if(D.b==='box'){let y0=Math.max(0,Math.min(p[1],D.p[1]));if(y0<.14)y0=0;const G={x:cl(Math.min(p[0],D.p[0]),0,WW),y:y0,w:Math.abs(cl(p[0],0,WW)-D.p[0]),h:Math.min(Math.max(p[1],D.p[1]),WH-.1)-y0};if(G.w>.15&&G.h>.15&&!clash(G))D.g=G;draw();return}
 const dx=p[0]-D.p[0],dy=p[1]-D.p[1];if(!D.mv&&Math.hypot(dx,dy)<.04)return;D.mv=1;const l=lk(q),a=D.q,T=t=>{if(!clash({...q,...t},q.id)){Object.assign(q,t);return true}};
 if(D.b==='move'){const x=cl(a.x+dx,0,WW-q.w);let y=l.use==='door'?a.y:cl(a.y+dy,0,WH-.1-q.h);if(y<.1)y=0;T({x,y})||T({x})||T({y})}
 else if(D.b==='l'){const x=cl(a.x+dx,0,a.x+a.w-.25);T({x,w:a.x+a.w-x})}else if(D.b==='r')T({w:cl(a.w+dx,.25,WW-a.x)});else if(D.b==='t')T({h:cl(a.h+dy,.25,WH-.1-a.y)});else if(D.b==='s'){let y=cl(a.y+dy,0,a.y+a.h-.25);if(y<.1)y=0;T({y,h:a.y+a.h-y})}
 else if(D.b==='rise'){const r=cl(q.y+q.h-p[1],.05,q.h*.92);l.k=r/(q.w/2)/(l.kind==='pointed'?1.72:1);if(Math.abs(l.k-1)<.07)l.k=1}
 else if(D.b==='bar'){const[x,y,w,h]=D.r;D.t.at=cl(D.v?(p[0]-x)/w:(p[1]-y)/h,.001,.999);for(const s of[.5,1/3,2/3])if(Math.abs(D.t.at-s)<.025)D.t.at=s}
 else if(D.b==='pt'){const t=l.pts[D.i],n=l.pts.length,u=[cl(p[0],0,WW)-q.x,cl(p[1],0,WH-.1)-q.y];for(const j of[(D.i+1)%n,(D.i+n-1)%n]){const z=l.pts[j].p;if(Math.abs(z[0]*q.w-u[0])<.05)u[0]=z[0]*q.w;if(Math.abs(z[1]*q.h-u[1])<.05)u[1]=z[1]*q.h}t.p=[u[0]/q.w,u[1]/q.h]}
 else if(D.b==='bend'){const t=l.pts[D.i],r=l.pts[(D.i+1)%l.pts.length],A=[t.p[0]*q.w,t.p[1]*q.h],B=[r.p[0]*q.w,r.p[1]*q.h],c=[(A[0]+B[0])/2,(A[1]+B[1])/2],L=Math.hypot(B[0]-A[0],B[1]-A[1])||1,n=[-(B[1]-A[1])/L,(B[0]-A[0])/L];let s=(p[0]-q.x-c[0])*n[0]+(p[1]-q.y-c[1])*n[1];if(Math.abs(s)<.05)delete t.d;else{if(Math.abs(Math.abs(s)-L/2)<.05)s=Math.sign(s)*L/2;t.d=[n[0]*s/q.w,n[1]*s/q.h]}}
 later()});
const up=e=>{if(!D)return;const d=D;D=null;const q=o();
 if(d.b==='free'){const r=raw;raw=null;lastRaw=r;tool='pick';if(r.length>8)take(r);return all()}
 if(d.b==='box'){tool='pick';if(d.g){push(snap());const id=newId();Q.W.push({id,look:addLook(look('New opening',{use:d.g.y===0&&d.g.h>1.7?'door':'window',tree:gl(),sill:d.g.y>0})),...d.g});sel=id;mode='size'}return all()}
 if(!d.mv){if((d.b==='pt'||d.b==='bend')&&q){const l=lk(q),n=l.pts.length,now=Date.now(),key=d.b+d.i;if(up.k===key&&now-up.t<450){up.k='';const s=JSON.parse(d.was);if(d.b==='pt'&&n>3){push(d.was);l.pts.splice(d.i,1);refit(q,l)}else if(d.b==='bend'){push(d.was);const a=l.pts[d.i],b=l.pts[(d.i+1)%n],m=[(a.p[0]+b.p[0])/2+(a.d?a.d[0]:0),(a.p[1]+b.p[1])/2+(a.d?a.d[1]:0)];delete a.d;l.pts.splice(d.i+1,0,{p:m});refit(q,l)}}else{up.k=key;up.t=now;if(JSON.parse(d.was)[0].L[q.look].kind!=='free'){[Q,sel]=JSON.parse(d.was)}}}return all()}
 if(d.b==='bar'&&(d.t.at<.05||d.t.at>.95)){const k=d.t.at<.5?d.t.b:d.t.a;for(const z of['d','at','a','b','f'])delete d.t[z];Object.assign(d.t,k)}
 if(d.b==='pt'||d.b==='bend'){const l=lk(q),z=JSON.stringify([l,q]);refit(q,l);if(clash(q,q.id)||N.crossing&&N.crossing(SHAPE.poly(l,q.w,q.h,8))){[Q,sel]=JSON.parse(d.was);return all()}}push(d.was);all()};
ov.addEventListener('pointerup',up);ov.addEventListener('pointercancel',up);ov.addEventListener('pointerleave',()=>{if(!D&&hov){hov=null;draw()}});
/* a drawn loop becomes an opening */
function take(r,redo){const t=SHAPE.read(r,tidy);if(!t)return say('That was too small. Draw a bigger loop.');if(t.y<.14){t.h+=t.y;t.y=0}const G={x:t.x,y:t.y,w:t.w,h:t.h};if(clash(G,redo?sel:0))return say('That runs into another opening. Draw it where the wall is clear.');push(snap());if(redo){const q=o();Object.assign(q,G);Object.assign(lk(q),{pts:undefined},t.st)}else{const id=newId();Q.W.push({id,look:addLook(look('Drawn opening',{...t.st,use:t.y===0&&t.h>1.7?'door':'window',sill:false})),...G,drawn:1});sel=id;mode='size'}say(`Read as ${t.said}.`)}
const say=t=>{$('w-say').textContent=t};
let raf=0;const later=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;draw();nums()})},all=()=>{draw();card();shelf();$('w-top').querySelectorAll('[data-bx^=tool]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.bx==='tool:'+tool))};
const isEven=t=>{for(let c=1;c<7;c++)for(let r=1;r<7;r++){const same=(a,b)=>!a.d&&!b.d||a.d===b.d&&Math.abs(a.at-b.at)<.004&&same(a.a,b.a)&&same(a.b,b.b);if(same(t,even(c,r)))return[c,r]}return['',''] };
const nums=()=>{const q=o();if(!q)return;for(const[i,v]of[['w-w',q.w],['w-h',q.h],['w-y',q.y]])if($(i)&&$(i)!==document.activeElement)$(i).value=f2(v)};
function card(){const q=o(),c=$('w-card');if(!q){c.innerHTML='<p class="bb-name">Wall</p><p>Click an opening to pick it. Only that opening lights up, not the wall.</p><p>Or choose <b>Box</b> or <b>Draw</b> above and make a new one.</p>';return}
 const l=lk(q),n=Q.W.filter(w=>w.look===q.look).length,E=isEven(l.tree),fl=(i,t,v)=>`<label>${t}<input type="text" id="bb-w-${i}" value="${v}"></label>`;
 c.innerHTML=`<p class="bb-name">${l.name}</p>${n>1?`<p style="margin:-4px 0 8px;font-size:13px">Changes to its look reach all ${n}. <button type="button" class="bb-b" data-bx="only" style="min-height:28px;padding:5px 8px">Only this one</button></p>`:''}${segs('use',[['window','Window'],['door','Door'],['hole','Empty']],l.use)}
 <h5>Shape</h5>${segs('kind',[['square','Square'],['arch','Arch'],['pointed','Pointed'],['round','Round'],...(l.kind==='free'?[['free','Own']]:[])],l.kind)}${q.drawn&&lastRaw?segs('tidy',[['1','Tidy'],['','As drawn']],tidy?'1':''):''}
 <h5>On the wall you can</h5>${segs('mode',[['size','Size it'],['outline','Edit outline'],...(l.use==='hole'?[]:[['bars','Add bars']])],mode)}
 ${mode==='outline'?'<p style="font-size:13px">Drag a corner to move it. Drag a side to bend it. Double click a side to add a corner, or a corner to remove it.</p>':''}
 ${mode==='bars'?`<p style="font-size:13px">${swap?'Click a pane: glass, then solid, then open.':'Click a pane to split it. Drag a bar to move it, or out to the frame to remove it.'}</p>${segs('swap',[['','Split panes'],['1','Glass or solid']],swap?'1':'')}<div class="bb-f" style="grid-template-columns:1fr 1fr">${fl('c','Across',E[0])}${fl('r','Down',E[1])}</div>`:mode==='size'?`<div class="bb-f">${fl('w','Width',f2(q.w))}${fl('h','Height',f2(q.h))}${fl('y','From floor',f2(q.y))}</div>`:''}
 ${l.use==='hole'?'':`<h5>Frame</h5><div class="bb-row">${Object.keys(FIN).map(k=>`<button type="button" class="bb-sw" style="background:${FIN[k]}" data-bx="col:${k}" title="${k}" aria-label="${k}" aria-pressed="${l.col===k}"></button>`).join('')}</div>`}
 <details id="bb-w-more"${more?' open':''}><summary>More</summary>${l.use==='hole'?'':`<div class="bb-f" style="grid-template-columns:1fr 1fr">${fl('f','Frame width, cm',r2(l.fw*100))}</div><h5>Frame edge</h5>${segs('edge',[['plain','Plain'],['step','Stepped'],['band','Surround']],l.edge)}`}${l.use==='window'?`<h5>Sill</h5>${segs('sill',[['1','Yes'],['','None']],l.sill?'1':'')}`:''}${l.use==='door'?`<h5>Hinges</h5>${segs('open',[['left','Left'],['right','Right'],['both','Pair']],l.open)}`:''}</details>
 <div class="bb-row" style="margin-top:8px"><button type="button" class="bb-b" data-bx="save">${Q.keep.includes(q.look)?'Place another':'Save to My openings'}</button><button type="button" class="bb-b" data-bx="del">Delete</button></div>`;
 $('w-more').addEventListener('toggle',e=>{more=e.target.open});const nf=(i,f)=>$('w-'+i)&&$('w-'+i).addEventListener('change',e=>{const v=parseFloat(e.target.value.replace(',','.')),w=snap();if(Number.isFinite(v)&&f(v)!==false)push(w);all()}),T=t=>{if(clash({...q,...t},q.id)){say('Something is in the way there.');return false}Object.assign(q,t)};
 nf('w',v=>v>.1&&T({w:v,x:cl(q.x+(q.w-v)/2,0,Math.max(0,WW-v))}));nf('h',v=>v>.1&&T({h:v}));nf('y',v=>v>=0&&T({y:v}));nf('f',v=>{l.fw=cl(v/100,.01,.3)});const gr=(c,r)=>{l.tree=even(cl(Math.round(c)||1,1,12),cl(Math.round(r)||1,1,12))};nf('c',v=>gr(v,E[1]||1));nf('r',v=>gr(E[0]||1,v))}
function shelf(){const b=$('w-shelf');b.innerHTML=Q.keep.map(k=>{const l=Q.L[k],q=Q.W.find(w=>w.look===k),s=q?[q.w,q.h]:l.size||[1.1,1.5];l.size=s;const e=l.edge==='band'?.26:0,m=Math.max((s[0]+e)/72,(s[1]+e)/66)*1.18,z=1/(m*K);return`<button type="button" data-bx="stamp:${k}" aria-pressed="${stamp===k}"><svg viewBox="0 0 72 66" aria-hidden="true">${art({x:0,y:0,w:s[0],h:s[1]},l,1,`transform="translate(36 33) scale(${z}) translate(${-X(s[0]/2)} ${-Y(s[1]/2)})"`)}</svg>${l.name}</button>`}).join('')}
const setL=(k,v)=>{const q=o();push(snap());lk(q)[k]=v;all()};
press($('w'),{use(v){const q=o(),l=lk(q);push(snap());l.use=v;if(v==='door'){const t={y:0,h:Math.max(q.y+q.h,2.05)};if(!clash({...q,...t},q.id))Object.assign(q,t);if(!l.tree.d)l.tree=sp('h',.4,so(),gl());}if(v==='hole')mode='size';all()},kind(v){if(v!=='free'){const q=o(),l=lk(q);push(snap());l.kind=v;l.k=1;q.drawn=0;if(mode==='outline')mode='size';all()}},mode(v){mode=v;swap=false;all()},swap(v){swap=!!v;all()},tidy(v){tidy=!!v;if(lastRaw)take(lastRaw,true);all()},col(v){setL('col',v)},edge(v){setL('edge',v)},sill(v){setL('sill',!!v)},open(v){setL('open',v)},
 only(){const q=o();push(snap());q.look=addLook({...JSON.parse(JSON.stringify(lk(q))),name:lk(q).name+' 2'});all()},save(){const q=o();if(!Q.keep.includes(q.look)){push(snap());Q.keep.push(q.look);const l=lk(q);if(/^(New|Drawn) opening$/.test(l.name))l.name='My '+(l.use==='door'?'door':'window')+' '+(Q.keep.length-5);say('Saved. Click it below, then click the wall.')}else{stamp=q.look;say('Click the wall to place it.')}all()},del(){push(snap());Q.W=Q.W.filter(w=>w.id!==sel);sel=0;hov=null;all()},
 stamp(v){stamp=stamp===v?null:v;tool='pick';say(stamp?'Click the wall to place it.':'');all()},tool(v){tool=v;stamp=hov=null;say(v==='free'?'Draw any loop on the wall.':v==='box'?'Drag a box on the wall.':'');if(v!=='pick'){sel=0;mode='size'}all()},undo(){say('');const h=hist.pop();if(h)[Q,sel]=JSON.parse(h);$('w-undo').disabled=!hist.length;hov=null;all()}});
$('w').addEventListener('keydown',e=>{if(e.target.tagName==='INPUT')return;if((e.key==='Delete'||e.key==='Backspace')&&sel){e.preventDefault();$('w-card').querySelector('[data-bx=del]').click()}if(e.key==='Escape'){if(stamp||tool!=='pick'){stamp=null;tool='pick'}else if(mode!=='size')mode='size';else sel=0;all()}if((e.metaKey||e.ctrlKey)&&e.key==='z'){e.preventDefault();$('w-undo').click()}});
all();
});
})();
