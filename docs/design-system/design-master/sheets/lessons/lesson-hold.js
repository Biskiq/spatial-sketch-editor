/* A lesson's drag belongs to its step. Start roughly where the ring is, or anywhere on the part it's about, and the right
   tool takes the right face. The dashed outline stays while you drag, the value settles on it, and it can't run off.
   Anywhere else you're free, and if that bends something the lesson needs, it offers to put it back or keep yours. */
(()=>{const{VERB,Lesson}=LSN,P$=Lesson.prototype,{add,sub,dot,unit,len}=SH,J=o=>JSON.parse(JSON.stringify(o)),near=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
/* how far each kind of step may go, as a share of what the outline shows. `any`: the length of the drag counts, not its direction */
const HOLD={pull:['push',.8,1.3],face:['push',.5,2],inset:['inset',.6,1.6,1],bevel:['bevel',.6,1.3,1],move:['move',.8,1.2],turn:['rotate',.8,1.2]};
const range=(l,s,t)=>{const v=s.through||s.upto?t.h:s.by,[,a,b]=HOLD[s.do],x=s.fit||(s.through||s.upto?[1,1]:[a,b]);return{to:v,lo:Math.abs(v)*x[0],hi:Math.abs(v)*x[1],any:!!HOLD[s.do][3]||!!s.through}};
const settle=(h,a)=>{const g=Math.sign(h.to),T=Math.abs(h.to),v=Math.min(h.hi,Math.max(0,a*g));return(Math.abs(v-T)<T*.16?T:v)*g};
P$.near2=function(t,x,y){const v=this.k.v,p=v.p(...t.p),d=near(p,[x,y]);if(!t.to)return d<30;return d<34||DUO.segd([x,y],p,v.p(...t.to))<22};
/* does this press belong to the step? then start it properly */
P$.hold=function(e){const k=this.k;if(!this.on||this.busy||this.invite||k.m||k.dg||e.button!==0||e.altKey||e.shiftKey||e.metaKey||e.ctrlKey||k.s.menu||k.s.ctx)return false;const n=this.now();if(!n||!n.t||n.t.ui||!n.t.p)return false;const s=n.s,t=n.t,[x,y]=k.xy(e);k.sync();k.v.size();k.v.aim();
 const press=()=>{k.mx=x;k.my=y;k.pd=null;k.eat=1};
 if(t.re){if(!this.near2(t,x,y))return false;press();VERB[s.do].go(this,s,t);k.ui();return true}
 if(['pick','join','spot','spin'].includes(s.do)){if(!this.near2(t,x,y))return false;press();VERB[s.do].go(this,s,t);k.ui();return true}
 if(s.do==='profile'){const d=k.s.dr,w=k.v.plane(x,y,unit(sub(k.W(add(d.pl.lo,d.pl.n)),k.W(d.pl.lo))),k.W(d.pl.lo));press();const T=k.pr(t.p,d.pl);let q=w?k.pr(w,d.pl):T;if(near(k.v.p(...t.p),[x,y])<18)q=T;else{const g=Math.sign(T[0])||1;q=[g*Math.max(.015,Math.min(.1,Math.abs(q[0]))),Math.max(T[1]-.06,Math.min(T[1]+.06,q[1]))];if(t.n===0)q[1]=0;if(t.n===s.pts.length-1)q[1]=T[1]}this.press(k.rp(q,d.pl));return true}
 if(s.do==='draw'){if(!t.R)return false;const C=t.R.map(p=>k.v.p(...p));let i=-1,b=30;C.forEach((c,j)=>{const d=near(c,[x,y]);if(d<b){b=d;i=j}});if(i<0)return false;k.mx=x;k.my=y;k.pd={x,y,b:0,mv:0,k:'draw'};this.dh={s,max:s.on?1:1.2,a:t.R[i],b:s.shape==='circle'?t.to:t.R[(i+2)%4],e:s.shape==='circle'?null:[t.R[(i+1)%4],t.R[(i+3)%4]],x,y};k.force=t.on[i];try{k.drawDown(...C[i])}finally{delete k.force}return true}
 if(s.do==='bead'){if(!this.near2(t,x,y))return false;const b=k.beads().find(q=>q.pt===t.i);if(!b)return false;k.mx=x;k.my=y;k.pd={x,y,b:0,mv:0,k:'bead'};k.dg={b,k:b.k,th:b.O&&b.O.th,O:b.O,b0:k.snap(),x,y};this.bh={i:t.i,to:s.to};this.held=t;return true}
 if(!HOLD[s.do])return false;
 let mine=this.near2(t,x,y);if(!mine&&s.do!=='turn'){const g=k.gripAt(x,y),h=g<0&&k.hitS(x,y);mine=!!h&&h.part.as===s.as}if(!mine&&s.do==='turn'){const g=k.gripAt(x,y);mine=g>=0||(k.hitW(x,y)||{}).id===this.id}if(!mine)return false;
 k.mx=x;k.my=y;k.gh=null;if(s.do==='pull'){k.s.tool='push';k.s.el=[{k:'f',id:'top'}]}else if(s.face)k.s.el=[{k:'f',id:s.face}];else k.s.el=[];
 const ring=s.do==='turn'&&k.grips().find(g=>g.ring);k.pd={x,y,b:0,mv:1,k:'grip'};k.grab(HOLD[s.do][0],x,y,1);if(!k.m){k.pd=null;return false}const m=k.m;delete m.lo;m.hold=range(this,s,t);m.hs=k.v.scale(m.c);if(s.ax)m.ax=s.ax;if(ring){m.s0=k.v.p(...ring.c);m.ax='y'}this.held=t;k.go(x,y,e);return true};
const wrap=l=>{const k=l.k,dn=k.down,ap=k.apply,fn=k.finish,mv=k.move,up=k.up,dm=k.drawMove,du=k.drawUp;
 k.down=function(e){if(!l.hold(e))dn.call(this,e)};
 k.apply=function(a,v,ax){const m=this.m,h=m&&m.hold;if(!h||m.num!=='')return ap.call(this,a,v,ax);let u=null,x=v;if(a==='d'){const A=unit(sub(this.W(DUO.AX[m.ax]),this.W([0,0,0])));u=A;x=dot(v,A)}if(h.any)x=Math.sign(h.to)*Math.hypot(m.x-m.x0,m.y-m.y0)/m.hs;if(m.set!==undefined)x=m.set;else x=settle(h,x);if(a==='r'&&m.set===undefined)x=Math.round(x);x=+x.toFixed(4);m.val=x;return ap.call(this,a,u?u.map(q=>q*x):x,ax)};
 k.finish=function(ok){const m=this.m,h=m&&m.hold;if(h&&ok&&m.num===''&&m.val&&Math.abs(m.val)<h.lo){m.set=h.lo*Math.sign(h.to);this.go(m.x,m.y)}if(h){l.held=null;if(!m.val&&m.num==='')ok=false}return fn.call(this,ok)};
 k.move=function(e){mv.call(this,e);const b=l.bh;if(b&&this.dg&&this.pd&&this.pd.mv){const q=this.op(),p=q&&q.pts&&q.pts[b.i];if(p){const c=(v,T,r)=>Math.abs(v-T)<.008?T:Math.max(T-r,Math.min(T+r,v));q.pts[b.i]=[c(p[0],b.to[0],.03),c(p[1],b.to[1],.12),1];this.draw()}}};
 k.up=function(e,c){up.call(this,e,c);l.bh=null;if(!this.m)l.held=null;if(l.dh){l.dh=null}};
 /* the free corner of a drawn shape keeps near the outline's own, side by side */
 const fit=(d,x,y,end)=>{const w=k.v.plane(x,y,k.s.dr.pl.n,k.s.dr.pl.o);if(!w)return null;const r=sub(w,d.a),one=(e,free)=>{const v=sub(e,d.a),L=len(v),u=unit(v),q=dot(r,u);let z=Math.max(free?0:.0,Math.min(L*d.max,q));if(end)z=Math.max(L*.8,z);if(Math.abs(z-L)<L*.18)z=L;return[u,z]};if(!d.e){const v=sub(d.b,d.a),L=len(v);let z=Math.min(L*1.4,len(r));if(end)z=Math.max(L*.8,z);if(Math.abs(z-L)<L*.3)z=L;return add(d.a,unit(v),z)}const A=one(d.e[0]),B=one(d.e[1]);return add(add(d.a,A[0],A[1]),B[0],B[1])};
 k.drawMove=function(x,y){const d=l.dh;if(!d||!this.s.dr||!this.s.dr.drag)return dm.call(this,x,y);d.lx=x;d.ly=y;const p=fit(d,x,y);if(p)dm.call(this,...this.v.p(...p))};
 k.drawUp=function(){const d=l.dh,s=this.s;if(d&&s.dr&&s.dr.drag){if(d.lx===undefined||near([d.x,d.y],[d.lx,d.ly])<8){s.dr=null;this.ui();return}const p=fit(d,d.lx,d.ly,1);if(p)dm.call(this,...this.v.p(...p))}du.call(this)}};
LSN.wrap=wrap;
/* ---------- something the lesson needs was bent by hand ---------- */
const STEP=(l,as)=>l.d.parts.flatMap(p=>p.steps).filter(s=>s.as===as);
P$.fixed=function(p){const S=STEP(this,p.as),q=J(p),has=f=>S.find(f);let bad=0;
 q.ops=q.ops.filter(o=>{const s=o.t==='face'?has(s=>s.do==='face'&&o.f.length===1&&o.f[0]===s.face):o.t==='inset'?has(s=>s.do==='inset'&&o.f.length===1&&o.f[0]===s.face):o.t==='edit'?has(s=>s.do==='move'&&s.face&&o.sel.length===1&&o.sel[0].id===s.face&&!o.r&&!o.s):1;if(!s)bad=1;return s});
 const one=(t,s,get,set)=>{const L=q.ops.filter(o=>o.t===t);if(!L.length||!s)return;const v=L.reduce((a,o)=>a+get(o),0),H=range(this,s,{h:p.mode==='cut'?get(L[0]):this.need(s)}),g=Math.sign(H.to);if(L.length>1||v*g<H.lo-.006||v*g>H.hi+.006){bad=1;set(L[0],v*g<H.lo-.006||v*g>H.hi+.006?H.to:v);q.ops=q.ops.filter(o=>o.t!==t||o===L[0])}};
 one('push',has(s=>s.do==='pull'),o=>o.h,(o,v)=>o.h=v);one('face',has(s=>s.do==='face'),o=>o.d,(o,v)=>o.d=v);one('inset',has(s=>s.do==='inset'),o=>o.d,(o,v)=>o.d=v);one('bevel',has(s=>s.do==='bevel'),o=>o.r,(o,v)=>o.r=v);
 {const s=has(s=>s.do==='move'&&s.face);if(s){const i='xyz'.indexOf(s.ax);one('edit',s,o=>o.d[i],(o,v)=>{o.d=[0,0,0];o.d[i]=v});q.ops.forEach(o=>{if(o.t==='edit'&&o.d.some((v,j)=>j!==i&&Math.abs(v)>.02)){bad=1;o.d=o.d.map((v,j)=>j===i?v:0)}})}}
 const mv=has(s=>s.do==='move'&&!s.face),A=q.at||[0,0,0],B=p.made?p.made.at:A,i=mv?'xyz'.indexOf(mv.ax):-1;[0,1,2].forEach(j=>{const d=A[j]-B[j];if(j===i){if(Math.abs(d)>.02&&(d*Math.sign(mv.by)<Math.abs(mv.by)*.78||d*Math.sign(mv.by)>Math.abs(mv.by)*1.22)){bad=1;A[j]=B[j]+mv.by}}else if(Math.abs(d)>.02){bad=1;A[j]=B[j]}});q.at=A;
 if((q.sc||[1,1,1]).some(v=>Math.abs(v-1)>.02)){bad=1;delete q.sc}const r0=p.made&&p.made.rot||[0,0,0];if((q.rot||[0,0,0]).some((v,j)=>Math.abs(v-r0[j])>1)){bad=1;q.rot=r0.slice()}return bad?q:null};
P$.need=function(s){return s.upto?VERB.pull.far(this,s):s.by};
P$.off=function(){const o=this.ob();if(!o||this.k.m||this.k.dg)return null;this.mine=this.mine||{};for(const p of o.parts){if(!p.as||this.mine[p.id])continue;const q=this.fixed(p);if(q)return{p,q}}return null};
VERB.mend={done:()=>false,at:(l,s)=>({p:null,mend:1,lines:l.k.s.ws==='studio'?l.ghost(s.q):null,say:`The ${s.p.n.toLowerCase()} has wandered off the lesson.`,also:'Put it back and carry on, or keep yours if you like it better.'}),go:(l,s)=>{const k=l.k;k.change('Put the '+s.p.n.toLowerCase()+' back',()=>{const o=l.ob(),i=o.parts.findIndex(p=>p.id===s.p.id);o.parts[i]=s.q});k.s.el=[];k.s.op=null;k.ui()}};
})();
