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
if(typeof module!=='undefined')module.exports=ROOF2;
const ROOF=ROOF2;
