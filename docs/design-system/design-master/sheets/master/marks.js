// Themes, stickers, highlights, XYZ instruments and the timeline. Pure functions that return SVG text.
(function (G) {
const {P,n,table,stool,xf,T,S,SIL,W,H,mix,path}=SC;
const lum=h=>{const c=[1,3,5].map(i=>parseInt(h.substr(i,2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2]};
const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
const IXX=a=>'xyz'.indexOf(a);
const XYZ={mineral:['#c85a4c','#5c9450','#5785c4'],meadow:['#cf4330','#c3df62','#3e7fd6']};
const base={line:'#ffffff',w:1.5,edge:'#14231a',ea:.55,ew:.7,hover:.6,fill:'#ffffff',size:1,sticker:'reed',preview:'#ffffff',refuse:'#c8452f',dim:0,vert:3.2,xyz:XYZ.meadow,shape:'line',recede:.0,back:'garden'};
const DIR={
 today:{...base,name:'Today',line:'#d4ad45',w:3,ea:0,fill:'#ffffff',sticker:'today',preview:'#2a62d6',hoverC:'#4f8f6c',shape:'today',recede:1,xyz:XYZ.mineral},
 atelier:{...base,name:'Atelier',line:'#e6c78d',w:1.4,edge:'#252622',ea:.8,ew:.9,preview:'#f7f3e8',fill:'#f7f3e8',shape:'line',sticker:'none',recede:1,xyz:XYZ.mineral},
 chalk:{...base,name:'Chalk',shape:'line',sticker:'none',recede:.55},
 lantern:{...base,name:'Lantern',shape:'lantern',dim:.42,sticker:'bead',recede:0},
 sprout:{...base,name:'Sprout',shape:'sprout',sticker:'leaf',line:'#ffffff',accent:'#a9c94a',recede:0}};
const PK=PICKED.on,pk=(th,w=1.25)=>th.name==='Chalk'?{...th,line:PK,w:th.w*w,ea:0}:th;
const g=(o,b)=>o<=.003?'':`<g opacity="${+o.toFixed(3)}">${b}</g>`;
const st=(d,c,w,th,x='')=>(th&&th.ea?`<path d="${d}" fill="none" stroke="${th.edge}" stroke-opacity="${th.ea}" stroke-width="${n(w+2*th.ew)}" stroke-linecap="round" stroke-linejoin="round" ${x}/>`:'')+`<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${x}/>`;
/* one rule: the white may soften, its dark edge never does */
const EO=o=>Math.min(1,o/.36),WO=o=>o<.36?o*1.61:1-(1-o)*.65,sx=(d,c,w,th,o,x='')=>o<=0?'':st(d,c,w,{...th,ea:+(th.ea*EO(o)).toFixed(3)},x).replace(/(stroke-width="[^"]*"[^>]*\/>)$/,`stroke-opacity="${n(o)}" $1`);
const contour=(faces,th,o=1,c=th.line)=>{const d=faces.join('');return o<=0?'':(th.ea?`<path d="${d}" fill="none" stroke="${th.edge}" stroke-opacity="${(th.ea*EO(o)).toFixed(3)}" stroke-width="${n(2*(th.w+th.ew))}" stroke-linejoin="round"/>`:'')+g(WO(o),`<path d="${d}" fill="${c}" stroke="${c}" stroke-width="${n(2*th.w)}" stroke-linejoin="round"/>`)};
/* ---------- stickers ---------- */
const CROSS='M0,-15 L6.4,-8 H2.5 V-2.5 H8 V-6.4 L15,0 L8,6.4 V2.5 H2.5 V8 H6.4 L0,15 L-6.4,8 H-2.5 V2.5 H-8 V6.4 L-15,0 L-8,-6.4 V-2.5 H-2.5 V-8 H-6.4 Z',ARROW='M0,-2.7 H8 V-6.8 L16.5,0 L8,6.8 V2.7 H0 Z',
TURN='M-16.77,-8.36L-16.16,1.25L-13.93,-1.83L-11.85,-0.48L-9.64,0.65L-7.32,1.54L-4.93,2.18L-2.48,2.57L0,2.7L2.48,2.57L4.93,2.18L7.32,1.54L9.64,0.65L11.85,-0.48L13.93,-1.83L16.16,1.25L16.77,-8.36L8.52,-9.27L10.76,-6.19L9.15,-5.15L7.44,-4.28L5.66,-3.6L3.8,-3.1L1.91,-2.8L0,-2.7L-1.91,-2.8L-3.8,-3.1L-5.66,-3.6L-7.44,-4.28L-9.15,-5.15L-10.76,-6.19L-8.52,-9.27Z',
CHIP='M-5,5 L5,-5 M-5,5 h4.2 M-5,5 v-4.2 M5,-5 h-4.2 M5,-5 v4.2',HEX='M0,-7L6.06,-3.5L6.06,3.5L0,7L-6.06,3.5L-6.06,-3.5Z';
const REED={arrow:'M0 0H15M11 -3.8L15 0L11 3.8',move:'M-12.5 0H12.5M0 -12.5V12.5M9.3 -3L12.5 0L9.3 3M-9.3 -3L-12.5 0L-9.3 3M-3 -9.3L0 -12.5L3 -9.3M-3 9.3L0 12.5L3 9.3',turn:'M-12 -5.4A15 15 0 0 0 12 -5.4M-12.6 -.9L-12.2 -5.7L-7.6 -4.4M12.6 -.9L12.2 -5.7L7.6 -4.4',scale:'M-5 5L5 -5M.8 -5H5V-.8M-.8 5H-5V.8',lift:'M0 7V-7M-3.4 -3.6L0 -7L3.4 -3.6'};
const LH=(x,a=1)=>`M${x} 0C${x-3} ${-4.6*a} ${x-7.5} ${-4.6*a} ${x-10.5} 0C${x-7.5} ${4.6*a} ${x-3} ${4.6*a} ${x} 0Z`;
function sticker(kind,x,y,ang,th,o={}){ // o.held, o.hover, o.op
 const s=(th.size||1)*(o.hover||o.held?1.15:1),style=o.style||th.sticker,f=o.held?(style==='today'?'#f8efd6':th.fill):th.fill;
 const wrap=b=>g(o.op??1,`<g transform="translate(${n(x)} ${n(y)}) rotate(${n(ang)}) scale(${n(s*100)/100})">${b}</g>`);
 if(style==='none')return '';
 if(style==='today'){const a=`fill="${f}" stroke="#1b201c" stroke-width="1.1" stroke-linejoin="round"`,sh=d=>`<path d="${d}" transform="rotate(${-ang}) translate(0 1.4) rotate(${ang})" fill="#141814" opacity=".22" stroke="#141814" stroke-width="1.6"/>`;
  if(kind==='scale')return g(o.op??1,`<g transform="translate(${n(x)} ${n(y)}) scale(${th.size||1})"><rect x="-12" y="-10.6" width="24" height="24" rx="7" fill="#141814" opacity=".22"/><rect x="-12" y="-12" width="24" height="24" rx="7" ${a}/><path d="${CHIP}" fill="none" stroke="#1b201c" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g>`);
  const d={move:CROSS,arrow:ARROW,turn:TURN,lift:HEX}[kind];return wrap(sh(d)+`<path d="${d}" ${a}/>`)}
 if(style==='reed')return wrap(st(REED[kind],th.fill,1.7,th));
 if(style==='bead'){const open=o.open??0;const e=`stroke="${th.edge}" stroke-opacity="${th.ea}" stroke-width="${th.ew}"`;return g(o.op??1,`<g transform="translate(${n(x)} ${n(y)}) rotate(${n(ang)}) scale(${th.size||1})">${g(open,st(REED[kind],th.fill,1.7,th))}${g(1-open,`<circle r="${n(th.vert/(th.size||1))}" fill="${th.fill}" ${e}/>`)}</g>`)}
 if(style==='leaf'){const e=`fill="${th.fill}" stroke="${th.edge}" stroke-opacity="${th.ea}" stroke-width="${th.ew}" stroke-linejoin="round"`;
  const b={arrow:st('M0 0H7',th.fill,1.4,th)+`<path d="${LH(16.5)}" ${e}/><path d="M7.5 0H13" stroke="${th.edge}" stroke-opacity=".5" stroke-width=".7"/>`,
   move:[0,90,180,270].map(r=>`<path transform="rotate(${r})" d="${LH(14.5,.85)}" ${e}/>`).join('')+`<circle r="1.7" ${e}/>`,
   turn:st('M-9 -2.2A15 15 0 0 0 9 -2.2',th.fill,1.4,th)+`<path transform="translate(8 -1.6) rotate(-42)" d="${LH(9.5,.85)}" ${e}/><path transform="translate(-8 -1.6) rotate(-138)" d="${LH(9.5,.85)}" ${e}/>`,
   scale:`<path transform="rotate(-45)" d="${LH(10.5,.9)}" ${e}/><path transform="rotate(135)" d="${LH(10.5,.9)}" ${e}/>`,
   lift:`<path transform="rotate(-90)" d="${LH(9.5,.9)}" ${e}/><path transform="rotate(90)" d="${LH(9.5,.9)}" ${e}/>`}[kind];return wrap(b)}
 return ''}
/* ---------- where handles sit ---------- */
const deg=(a,b)=>Math.atan2(b[1]-a[1],b[0]-a[0])*57.2958;
function spots(t){const c=P(t.center),q=t.f,ax=P(q([ (T.x0+T.x1)/2+.5,0,(T.z0+T.z1)/2])),cx=(T.x0+T.x1)/2,cz=(T.z0+T.z1)/2;
 const at=P(q([cx-.6364,0,cz-.6364])),ah=P(q([cx-.6364-.04,0,cz-.6364+.04]));
 return {move:[...c,deg(c,ax)],turn:[...at,deg(at,ah)],scale:[...P(t.corner),0],lift:[P(t.foot)[0]+26,P(t.foot)[1],0],topc:P(t.topc)}}
const pill=(x,y,s,o=1,c='#1b2a20',f='#fff',big)=>{const w=s.length*(big?8:7.1)+16;return g(o,`<g transform="translate(${n(x)} ${n(y)})"><rect width="${n(w)}" height="22" rx="11" fill="${c}"/><text x="${n(w/2)}" y="15.2" text-anchor="middle" font-family="DM Mono,ui-monospace,Menlo,monospace" font-size="12" fill="${f}">${s}</text></g>`)};
const num=(x,y,s,th,o=1)=>g(o,`<text x="${n(x)}" y="${n(y)}" font-family="Instrument Sans,Inter,sans-serif" font-size="15" font-weight="600" fill="#fff" stroke="${th.edge}" stroke-opacity=".72" stroke-width="3.2" stroke-linejoin="round" paint-order="stroke">${s}</text>`);
const cursor=(x,y)=>`<path d="M${n(x)} ${n(y)}l0 17l4.4 -3.9l3 6.4l3 -1.4l-3 -6.3l5.7 -.4Z" fill="#fff" stroke="#111" stroke-width="1.1" stroke-linejoin="round"/>`;
const foot=(b,c,th,o,dash='1 5')=>sx(path(b),c,1.3,th,o,`stroke-dasharray="${dash}"`);
/* ---------- axis guide ---------- */
function guide(axis,origin,col,o=1,reach=2.2,w=1.5){const a=origin.slice(),b=origin.slice(),i=IXX(axis);a[i]-=reach;b[i]+=reach;if(i===1)a[1]=0;const p=P(a),q=P(b),m=P(origin),th={edge:'#14231a',ea:.55,ew:.7};
 const L=axis.toUpperCase(),lx=q[0],ly=q[1];return g(o,st(`M${n(p[0])} ${n(p[1])}L${n(q[0])} ${n(q[1])}`,col,w,th)+`<circle cx="${n(m[0])}" cy="${n(m[1])}" r="2.6" fill="#fff" stroke="${col}" stroke-width="1.4"/><circle cx="${n(lx)}" cy="${n(ly)}" r="8.5" fill="${col}" stroke="#101813" stroke-opacity=".45" stroke-width=".7"/><text x="${n(lx)}" y="${n(ly+4)}" font-size="11.5" font-weight="700" text-anchor="middle" font-family="Instrument Sans,Inter,sans-serif" fill="${lum(col)>.32?'#14231a':'#fff'}">${L}</text>`)}
/* ---------- XYZ instruments ---------- */
const AX=[[1,0,0],[0,1,0],[0,0,1]];
function xyz(op,fam,o,cols,{hot=null,alpha=1,len=1}={}){
 const E=len*(fam==='compass'?.95:.88),q=(a,t)=>P(o.map((v,i)=>v+AX[a][i]*t)),u={edge:'#121a15',ea:fam==='mineral'?.8:.55,ew:fam==='mineral'?.9:.7},w=fam==='mineral'?1.6:1.35;let s='';
 const dimA=i=>hot===null?1:hot===i?1:.16;
 const tag=(p,i,sq)=>{const c=cols[i],r=7.6;return (sq?`<rect x="${n(p[0]-6.6)}" y="${n(p[1]-6.6)}" width="13.2" height="13.2" rx="2" fill="${c}" stroke="#121a15" stroke-opacity=".4" stroke-width=".7"/>`:`<circle cx="${n(p[0])}" cy="${n(p[1])}" r="${r}" fill="${c}" stroke="#121a15" stroke-opacity=".4" stroke-width=".7"/>`)+`<text x="${n(p[0])}" y="${n(p[1]+3.9)}" font-size="10.5" font-weight="700" text-anchor="middle" font-family="Instrument Sans,Inter,sans-serif" fill="${lum(c)>.32?'#14231a':'#fff'}">${'XYZ'[i]}</text>`};
 const arc=(i,a0,a1,r)=>{const a=AX[(i+1)%3],b=AX[(i+2)%3],k=[];for(let j=0;j<=36;j++){const t=a0+(a1-a0)*j/36;k.push(o.map((v,m)=>v+r*(a[m]*Math.cos(t)+b[m]*Math.sin(t))))}return k};
 const ring=(r,o2=.5)=>g(o2,st(path(arc(1,0,6.2832,r)),'#ffffff',1,{edge:'#121a15',ea:.35,ew:.5}));
 if(fam==='compass'){s+=ring(E*.98,hot===null?.8:.35);for(let k=0;k<12;k++){const t=k*Math.PI/6,a=[o[0]+E*.98*Math.cos(t),o[1],o[2]+E*.98*Math.sin(t)],b=[o[0]+E*.9*Math.cos(t),o[1],o[2]+E*.9*Math.sin(t)];s+=g(hot===null?.75:.3,st(path([a,b],false),'#fff',1,{edge:'#121a15',ea:.3,ew:.4}))}}
 if(op==='rotate'){for(const i of [0,2,1]){const full=fam==='mineral',r=E*(fam==='compass'&&i===1?.98:.86),k=full?arc(i,0,6.2832,r):arc(i,i===1?-.35:.15,i===1?1.95:1.42,r);s+=g(dimA(i)*(fam==='compass'&&i!==1&&hot===null?.75:1),st(path(k,full),cols[i],fam==='mineral'?1.5:(fam==='compass'&&i===1?2.2:1.7),u)+(full?'':tag(P(k[18]),i)))}
  const c=P(o);return g(alpha,s+`<circle cx="${n(c[0])}" cy="${n(c[1])}" r="2.4" fill="#fff" stroke="#121a15" stroke-width=".8"/>`)}
 if(fam==='mineral')for(const [i,a,b] of [[1,0,2],[2,0,1],[0,1,2]]){const f=.36*E,k=[o.map((v,m)=>v+f*AX[a][m]),o.map((v,m)=>v+f*(AX[a][m]+AX[b][m])),o.map((v,m)=>v+f*AX[b][m])];s+=g(hot===null?1:.16,`<path d="${path([o,...k])}" fill="${cols[i]}" fill-opacity=".2"/>`+st(path(k,false),cols[i],1.2,{...u,ew:.6}))}
 for(const i of [2,0,1]){const a=q(i,.17*E),b=q(i,E),d=deg(a,b);let x=st(`M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}`,cols[i],w,u);
  if(fam==='mineral')x+=op==='scale'?`<rect x="${n(b[0]-3.5)}" y="${n(b[1]-3.5)}" width="7" height="7" fill="${cols[i]}" stroke="#292b29" stroke-width="1.5"/>`:`<path transform="translate(${n(b[0])} ${n(b[1])}) rotate(${n(d)})" d="M7 0L-1 -3.4V3.4Z" fill="${cols[i]}" stroke="#292b29" stroke-width="1.2"/>`;
  else x+=tag(b,i,op==='scale')+(op==='move'?`<path transform="translate(${n(b[0])} ${n(b[1])}) rotate(${n(d)})" d="M10.5 -2.8L14 0L10.5 2.8" fill="none" stroke="${cols[i]}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`:'');
  s+=g(dimA(i),x)}
 const c=P(o);return g(alpha,s+`<circle cx="${n(c[0])}" cy="${n(c[1])}" r="2.6" fill="#fff" stroke="#121a15" stroke-width=".8"/>`)}
/* ---------- timeline: idle, hover, select, act, commit ---------- */
const DUR=10,PH=[['idle',0],['hover',1.1],['select',2.5],['act',4.1],['commit',7.5]];
const cl=v=>Math.max(0,Math.min(1,v)),sm=v=>{v=cl(v);return v*v*(3-2*v)},ramp=(t,a,b,f=.22)=>Math.min(cl((t-a)/f),b===null?1:cl((b+f-t)/f));
const phaseAt=t=>PH.reduce((a,p,i)=>t>=p[1]?i:a,0);
function motion(t,gest){const u=sm((t-4.4)/2.8);if(gest==='grab')return {dx:1.3*u,dz:-1.1*u,txt:`${(1.7*u).toFixed(2)} m`};
 if(gest==='axis'){const a=sm((t-4.3)/1.1),b=sm((t-5.7)/.3),c=sm((t-5.9)/1.4);return {dx:-.55*a-.75*c,dz:-.6*a*(1-b),lock:ramp(t,5.65,7.5,.16),txt:t<5.65?`${(.81*a).toFixed(2)} m`:`X −${(.55*a+.75*c).toFixed(2)} m`}}
 if(gest==='scale')return {s:1+.26*u,txt:`${(1+.26*u).toFixed(2)}×`};return {yaw:.62*u,txt:`${Math.round(35.5*u)}°`}}
function frame(th,t,gest,mode){
 const m=t<4.1?{txt:''}:motion(t,gest),b=table(m,mode),b0=table({},mode),sk=stool(mode),hov=ramp(t,1.1,2.5),sel=ramp(t,2.5,null),act=ramp(t,4.1,7.5),done=t>7.5?cl((t-7.5)/.9):0,lock=m.lock||0;
 const k=spots(b),today=th.shape==='today',keep=1-act*(1-th.recede);let under='',over='',lead='';
 const c=P(b.mid);
 if(today){ // what the shipped code does: every edge in gold, drawn through the body; stickers stay up; cobalt proposal on top
  over+=g(hov*(1-sel),b.faces.map(d=>`<path d="${d}" fill="none" stroke="${th.hoverC}" stroke-width="${n(th.w*.83)}" stroke-linejoin="round"/>`).join(''));
  const src=act>0&&t<7.5?b0:b;over+=g(sel,`<path d="${src.edges.join('')}" fill="none" stroke="${th.line}" stroke-width="${n(th.w)}" stroke-linecap="round"/>`);
  if(act>0)over+=g(act,`<path d="${b.bx?[[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]].map(([i,j])=>path([b.bx[i],b.bx[j]],false)).join(''):''}" fill="none" stroke="${th.preview}" stroke-width="1.5" stroke-dasharray="2 3.5"/>`);
  over+=sticker('scale',...k.scale,th,{op:sel,held:gest==='scale'&&act>0})+sticker('move',...k.move,th,{op:sel,held:(gest==='grab'||gest==='axis')&&act>0})+sticker('turn',...k.turn,th,{op:sel,held:gest==='turn'&&act>0});
  if(act>0)over+=g(act,`<g transform="translate(${n(k.move[0]+16)} ${n(k.move[1]-10)})"><rect width="${m.txt.length*7+14}" height="20" rx="3" fill="#1b201c"/><text x="7" y="13.6" font-size="11.5" font-family="DM Mono,ui-monospace,monospace" fill="#fff">${m.txt}</text></g>`);
 } else {
  const quiet={...th,w:th.w*.75};
  if(th.shape==='lantern'){under+=`<rect width="960" height="600" fill="#0c1510" opacity="${(th.dim*(.35*hov*(1-sel)+sel*(1-.5*act)*(1-.45*(t>8.6?cl((t-8.6)/.6):0)))).toFixed(3)}"/>`;under+=contour(b.faces,{...th,w:1},.45*hov*(1-sel)+.0)}
  else if(th.shape==='sprout'){const r=1.16*(1+.0*done),ce=b.center,ring=[];for(let i=0;i<=60;i++){const a=.42+i/60*5.86;ring.push([ce[0]+r*Math.cos(a),0,ce[2]+r*Math.sin(a)])}
   under+=contour(b.faces,quiet,th.hover*hov*(1-sel));under+=g(sel*(1-.85*act),st(path(ring,false),th.line,th.w,th));under+=contour(b.faces,{...th,w:1.1},.55*sel*(1-act))}
  else {under+=contour(b.faces,quiet,th.hover*hov*(1-sel));under+=contour(b.faces,pk(th),sel*keep*(1-.75*lock*(1-th.recede)))}
  // the move: where it came from, and the number. nothing else.
  if(act>0&&gest!=='turn'&&gest!=='scale'){under=foot(b0.base,th.preview,th,act*.8)+under;const a=P(b0.center),e=P(b.center);under+=sx(`M${n(a[0])} ${n(a[1])}L${n(e[0])} ${n(e[1])}`,th.preview,1.1,th,act*(1-lock)*.8)}
  if(act>0&&gest==='scale')under=foot(b0.base,th.preview,th,act*.8)+under;
  if(act>0&&gest==='turn'){const ce=b.center,r=1.1,arc=[];for(let i=0;i<=20;i++){const a=.0-(m.yaw||0)*i/20;arc.push([ce[0]+r*Math.cos(a),0,ce[2]+r*Math.sin(a)])}under+=g(act,st(path([ce,arc[0]],false),th.preview,1.1,th,'stroke-dasharray="1 5"')+st(path(arc,false),th.preview,th.w,th)+st(path([ce,arc[20]],false),th.preview,1.1,th))}
  if(lock)under+=guide('x',b.center,th.xyz[0],lock);
  const ho=sel*(1-act);
  if(th.name!=='Chalk'&&th.shape==='line'&&th.sticker==='none')over+=g(ho,`<circle cx="${n(k.move[0])}" cy="${n(k.move[1])}" r="3" fill="${th.line}" stroke="#292b29" stroke-width="1.6"/>`);
  else {const near=ramp(t,3.3,4.1,.3);over+=sticker('scale',k.scale[0]+(th.sticker==="bead"?0:15*th.size),k.scale[1]-(th.sticker==="bead"?0:13*th.size),0,th,{op:ho,open:near*(gest==='scale')})+sticker('turn',...k.turn,th,{op:ho*(th.sticker==='bead'?1:.9),open:near*(gest==='turn')});if(gest==='grab'||gest==='axis')over+=sticker('move',...k.move,th,{op:ho*near,open:1})}
  if(act>0)lead=num(k.topc[0]+14,k.topc[1]-22,m.txt,th,act);
  /* a drop just settles: no ring, on the user's word */
 }
 const from=[610,520],hv=[k.topc[0]+28,k.topc[1]+6],q=sm((t-.2)/1.1),g0=P(table({},mode).topc),cu=t<4.1?[from[0]+(g0[0]+28-from[0])*q,from[1]+(g0[1]+8-from[1])*q]:hv;
 const dimmed=th.shape==='lantern';
 return b.shadow+sk.shadow+(dimmed?sk.art:'')+under+b.art+(dimmed?'':sk.art)+over+lead+(th.nocur?'':cursor(...cu))}
/* ---------- the awkward states ---------- */
function special(th,name,mode){const today=th.shape==='today',q=name==='refused'?{dx:-1.95,dz:-2.32}:name==='preview'?{dx:1.3,dz:-1.1}:{},b=table(q,mode),b0=table({},mode),sk=stool(mode),k=spots(b);let u='',o='',late='';const L=th.shape==='lantern',gold=t=>`<path d="${t}" fill="none" stroke="${th.line}" stroke-width="${n(th.w)}" stroke-linecap="round"/>`;
 const mark=(x,f,op=1)=>today?'':L?'':contour(f,pk(x),op);
 if(L&&name!=='preview')u+=`<rect width="960" height="600" fill="#0c1510" opacity="${th.dim}"/>`;
 let stoolLate=false;
 if(name==='multi'){if(today){o+=gold(b.edges.join(''));late+=contourOver(sk.faces,'#d4ad45',th.w)}else{u+=th.shape==='sprout'?ringAt(b.center,1.16,th)+ringAt([S.x,0,S.z],.42,th):mark(th,b.faces);if(th.shape==='line')late=contour(sk.faces,pk(th),1);stoolLate=true}}
 if(name==='element'){const e=path(b.top.slice(1,3),false),f=path([b.top[1],b.top[2],[b.top[2][0],T.h-.07,b.top[2][2]],[b.top[1][0],T.h-.07,b.top[1][2]]]);
  if(today){o+=gold(b.edges.join(''))+sticker('scale',...k.scale,th)+`<path d="M${n(k.scale[0]+26)} ${n(k.scale[1])}L${n(k.lift[0])} ${n(k.lift[1])}" stroke="#1b201c" stroke-width="1.5"/>`+sticker('lift',k.scale[0]+26,k.scale[1],0,th)+sticker('lift',...k.lift,th)+sticker('arrow',452.8,453.9,20.2,th)+sticker('arrow',330.1,448,150,th)+sticker('move',...k.move,th)+sticker('turn',...k.turn,th)}
  else {u+=L?'':contour(b.faces,{...th,w:1},.6);const m=P([(b.top[1][0]+b.top[2][0])/2,T.h,(b.top[1][2]+b.top[2][2])/2]),d=P([(b.top[1][0]+b.top[2][0])/2+.4,T.h,(b.top[1][2]+b.top[2][2])/2]);const p=pk(th);o+=`<path d="${f}" fill="${p.line}" fill-opacity="${th.name==='Chalk'?.26:.45}"/>`+st(e,p.line,p.w+.5,p)+sticker('arrow',m[0]+5,m[1]+1,deg(m,d),{...th,sticker:th.sticker==='none'||th.sticker==='bead'?'reed':th.sticker})+num(m[0]+26,m[1]+30,'1.80 m',th)}}
 if(name==='preview'){if(today){o+=gold(b0.edges.join(''))+`<path d="${b.edges.join('')}" fill="none" stroke="#2a62d6" stroke-width="1.4" stroke-dasharray="2 3.5"/>`;return b0.shadow+sk.shadow+b0.art+sk.art+o}
  return sk.shadow+b.shadow+foot(b.base,th.preview,th,1,'5 4')+g(.62,b.art)+(L?'':g(.8,`<path d="${b.top?path(b.top):''}" fill="none" stroke="${th.preview}" stroke-width="1.2"/>`))+sk.art+cursor(k.topc[0]+20,k.topc[1])}
 if(name==='refused'){const hit=path([[b.base[0][0],0,.02],[b.base[1][0],0,.02],[b.base[1][0],T.h,.02],[b.base[0][0],T.h,.02]]);if(today){o+=gold(b0.edges.join(''))+`<path d="${b.edges.join('')}" fill="none" stroke="#7e2718" stroke-width="2" stroke-dasharray="6 4"/>`+`<g transform="translate(${n(k.move[0]-70)} ${n(k.move[1]+44)})"><rect width="152" height="20" rx="3" fill="#7e2718"/><text x="8" y="13.6" font-size="11.5" font-family="DM Mono,ui-monospace,monospace" fill="#fff">Meets the back wall</text></g>`;return b0.shadow+sk.shadow+b0.art+sk.art+o}
  let h='';const a=b.base[0][0],z=b.base[1][0];for(let i=0;i<14;i++){const x=a+(z-a)*i/14;h+=path([[x,T.h+.02,.02],[Math.min(z,x+.15),T.h+.27,.02]],false)}
  const e=path([[a,T.h+.02,.02],[z,T.h+.02,.02]],false);
  return sk.shadow+b.shadow+u+mark(th,b.faces,.45)+b.art+sk.art+g(.95,st(h,th.refuse,1.6,{edge:'#fff',ea:.55,ew:.7})+st(e,th.refuse,2.4,{edge:'#fff',ea:.7,ew:.8}))+num(k.move[0]-70,k.move[1]+62,'Meets the back wall',th)}
 if(name==='locked'){const p=[k.topc[0],k.topc[1]-2];if(!today){u+=L?'':contour(b.faces,pk(th,1),.8);o+=`<g transform="translate(${n(p[0]-9)} ${n(p[1]-13)}) scale(.82)">${st('M4 9.5H18V19H4ZM7 9.5V7A4 4 0 0 1 15 7V9.5',th.fill,1.7,th)}</g>`}}
 return b.shadow+sk.shadow+(stoolLate||!L?'':sk.art)+u+b.art+(name==='multi'&&today?sk.art+late:late+(L&&!stoolLate?'':sk.art))+o}
const contourOver=(f,c,w)=>`<path d="${f.join('')}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round"/>`;
const ringAt=(c,r,th)=>{const k=[];for(let i=0;i<=60;i++){const a=.42+i/60*5.86;k.push([c[0]+r*Math.cos(a),0,c[2]+r*Math.sin(a)])}return st(path(k,false),th.line,th.w,th)};

/* ---------- playable: G, R, S, then an axis if you call one ---------- */
function play(th,s,mode){const b=table(s.m||{},mode),b0=table({...s.from},mode),sk=stool(mode),k=spots(b),c=b.mid,cols=th.xyz,op=s.op,live=!!s.live;let u='',o='';
 const ax=s.axis,i=IXX(ax),q=th.shape==='lantern'?`<rect width="960" height="600" fill="#0c1510" opacity="${th.dim*(live?.5:1)}"/>`:'';
 const cont=(k2)=>th.shape==='lantern'?'':th.shape==='sprout'?ringAt(b.center,1.16,th):th.shape==='today'?'':contour(b.faces,pk(th),k2);
 if(th.shape==='today')o+=`<path d="${b.edges.join('')}" fill="none" stroke="${th.line}" stroke-width="${n(th.w)}" stroke-linecap="round"/>`;
 u+=q;if(!live)u+=cont(1);else if(th.shape==='line')u+=cont(th.recede);
 if(live&&op!=='rotate')u+=foot(b0.base,th.preview,th,.8);
 if(live&&ax){if(s.plane){const p=[0,1,2].filter(j=>j!==i),R=1.7,O=op==='rotate'?c:b.center,v=(a,z)=>{const r=O.slice();r[p[0]]+=a*R;r[p[1]]+=z*R;if(i!==1)r[1]=Math.max(0,r[1]);return r};u+=`<path d="${path([v(-1,-1),v(1,-1),v(1,1),v(-1,1)])}" fill="#fff" fill-opacity=".16"/>`+p.map(j=>guide('xyz'[j],O,cols[j],1,R)).join('')}
  else if(op==='rotate'){const r=1.12,a=[(i+1)%3,(i+2)%3],pts=[];for(let j=0;j<=60;j++){const t=j/60*6.2832,w=c.slice();w[a[0]]+=r*Math.cos(t);w[a[1]]+=r*Math.sin(t);pts.push(w)}(i===1?u+=st(path(pts),cols[i],1.6,th):o+=g(.9,st(path(pts),cols[i],1.6,th)))}
  else u+=guide(ax,op==='move'&&i===1?b.center:[b.center[0],i===1?0:b.center[1],b.center[2]],cols[i],1,i===1?1.9:2.2)}
 if(op&&s.door==='tool'&&(!live||th.recede===1))o+=xyz(op,s.fam,[c[0],c[1],c[2]],cols,{hot:s.hot??null});
 if(!op){o+=sticker('scale',k.scale[0]+15*th.size,k.scale[1]-13*th.size,0,th)+sticker('turn',...k.turn,th)}
 if(live)o+=num(k.topc[0]+14,k.topc[1]-22,s.txt||'',th);
 return b.shadow+sk.shadow+(th.shape==='lantern'?sk.art:'')+u+b.art+(th.shape==='lantern'?'':sk.art)+o}
/* colour vision: Machado 2009, severity 1 */
const CV={deutan:[[.367322,.860646,-.227968],[.280085,.672501,.047413],[-.01182,.04294,.968881]],protan:[[.152286,1.052583,-.204868],[.114503,.786281,.099216],[-.003882,-.048116,1.051998]],tritan:[[1.255528,-.076749,-.178779],[-.078411,.930809,.147602],[.004733,.691367,.3039]]};
const lin=h=>[1,3,5].map(i=>parseInt(h.substr(i,2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
const hex=a=>'#'+a.map(v=>{v=cl(v);v=v<=.0031308?v*12.92:1.055*v**(1/2.4)-.055;return Math.round(v*255).toString(16).padStart(2,'0')}).join('');
const see=(h,k)=>k==='normal'?h:hex(CV[k].map(r=>r.reduce((s,v,i)=>s+v*lin(h)[i],0)));
const lab=h=>{const [r,gg,b]=lin(h),f=t=>t>.008856?Math.cbrt(t):7.787*t+16/116,x=f((.4124*r+.3576*gg+.1805*b)/.95047),y=f(.2126*r+.7152*gg+.0722*b),z=f((.0193*r+.1192*gg+.9505*b)/1.08883);return [116*y-16,500*(x-y),200*(y-z)]};
const dE=(a,b)=>Math.hypot(...lab(a).map((v,i)=>v-lab(b)[i]));
G.MK={pk,PK,play,DIR,XYZ,frame,special,sticker,xyz,guide,contour,st,g,num,pill,spots,PH,DUR,phaseAt,motion,ratio,lum,see,dE,cursor,LH,REED,CROSS,ARROW,TURN,CHIP,base,ringAt,foot,ramp,sm};
})(globalThis);
