/* One World for every specimen: a small arts centre on four storeys. Needs THREE (r160).
   WD.view(canvas, svg, {cam, st}) makes a live view. All views share one renderer. */
const WD=(()=>{
const T=THREE,PI=Math.PI,V3=(x,y,z)=>new T.Vector3(x,y,z);
const LV=[{n:'Lower',y:-3.4,h:3.4},{n:'Ground',y:0,h:3.6},{n:'Gallery',y:3.6,h:3.6},{n:'Upper',y:7.2,h:3.6}];
/* ---------- surfaces: small generated textures, 1 repeat = `m` metres ---------- */
let sd=7;const rnd=()=>(sd=(sd*16807)%2147483647)/2147483647;
const hex=h=>{const n=parseInt(h.slice(1),16);return[n>>16&255,n>>8&255,n&255]};
function tex(n,fn){const a=new Uint8Array(n*n*4);for(let y=0;y<n;y++)for(let x=0;x<n;x++){const c=fn(x/n,y/n,x,y),i=(y*n+x)*4;a[i]=c[0];a[i+1]=c[1];a[i+2]=c[2];a[i+3]=255}
 const t=new T.DataTexture(a,n,n);t.wrapS=t.wrapT=T.RepeatWrapping;t.magFilter=T.LinearFilter;t.minFilter=T.LinearMipmapLinearFilter;t.generateMipmaps=true;t.anisotropy=4;t.colorSpace=T.SRGBColorSpace;t.needsUpdate=true;return t}
function noise(n,seed){sd=seed;const g=Array.from({length:n*n},rnd),s=t=>t*t*(3-2*t);return(u,v)=>{u=(u%1+1)%1*n;v=(v%1+1)%1*n;const x=u|0,y=v|0,a=s(u-x),b=s(v-y),q=(i,j)=>g[(j%n)*n+i%n];return(q(x,y)*(1-a)+q(x+1,y)*a)*(1-b)+(q(x,y+1)*(1-a)+q(x+1,y+1)*a)*b}}
const n1=noise(8,11),n2=noise(32,23),n3=noise(64,5),fbm=(u,v)=>n1(u,v)*.5+n2(u,v)*.3+n3(u,v)*.2;
const mixc=(a,b,t)=>a.map((x,i)=>x+(b[i]-x)*t),mul=(c,k)=>c.map(x=>Math.max(0,Math.min(255,x*k)));
const FIN={
 plaster:{n:'Lime plaster',c:'#efe6d5',m:3,r:.95,f:(u,v)=>mul(hex('#efe6d5'),.93+fbm(u,v)*.14)},
 brick:{n:'Old brick',c:'#b5694c',m:2.2,r:.9,f:(u,v)=>{const R=16,r=Math.floor(v*R),o=r%2?.5:0,C=6,x=(u*C+o)%C,c=Math.floor(x),fx=x-c,fy=v*R-r;const j=fx<.035||fx>.965||fy<.1||fy>.9;const k=((c*37+r*91)%17)/17;return j?mul(hex('#d8cbb6'),.9+n3(u,v)*.15):mul(mixc(hex('#b7694b'),hex('#8f4a38'),k*.8),.88+n3(u,v)*.24)}},
 oak:{n:'Oak boards',c:'#c79a63',m:2.4,r:.6,f:(u,v)=>{const R=12,r=Math.floor(v*R),fy=v*R-r,k=((r*53)%13)/13,g=n2(u*.5+k,v*3)*.6+n3(u*.25+k,v*8)*.4;const seam=fy<.05||Math.abs(((u*2+k*2)%2)-1)<.004;return mul(mixc(hex('#d0a56c'),hex('#a87a48'),k*.6+g*.4),seam?.6:.95+g*.1)}},
 stone:{n:'Pale stone',c:'#cfc8b8',m:2.4,r:.8,f:(u,v)=>{const R=4,x=u*R,y=v*R,fx=x%1,fy=y%1,k=(((x|0)*31+(y|0)*17)%7)/7;return mul(mixc(hex('#d2cbbb'),hex('#c0b8a6'),k),(fx<.012||fy<.012)?.8:.94+fbm(u,v)*.12)}},
 concrete:{n:'Cast concrete',c:'#b9b6ae',m:3,r:.9,f:(u,v)=>mul(hex('#b9b7af'),.86+fbm(u,v)*.26)},
 grass:{n:'Meadow',c:'#87a35c',m:9,r:1,f:(u,v)=>mul(mixc(hex('#8ca861'),hex('#6f9150'),fbm(u,v)),.9+n3(u*4,v*4)*.2)},
 clay:{n:'Terracotta',c:'#c4714a',m:2,r:.75,f:(u,v)=>mul(hex('#c4714a'),.9+fbm(u,v)*.18)},
 tile:{n:'Roof tile',c:'#8f5a49',m:2.6,r:.85,f:(u,v)=>{const R=9,r=Math.floor(v*R),fy=v*R-r,x=(u*9+(r%2)*.5)%1;return mul(mixc(hex('#9a6250'),hex('#7f5145'),((r*7+Math.floor(u*9)*3)%5)/5),fy<.14?.62:x<.05||x>.95?.8:.92+fy*.12)}},
 limewash:{n:'Sage limewash',c:'#a9b795',m:3,r:.95,f:(u,v)=>mul(hex('#a9b795'),.9+fbm(u,v)*.2)},
 ink:{n:'Ink blue',c:'#33506b',m:3,r:.9,f:(u,v)=>mul(hex('#33506b'),.9+fbm(u,v)*.2)}};
const mats={},solid={};
const std=o=>new T.MeshStandardMaterial(o);
function mat(k){if(mats[k])return mats[k];const f=FIN[k];if(!f){const m=std({color:k,roughness:.8});return mats[k]=m}
 const t=tex(256,f.f);t.repeat.set(1/f.m,1/f.m);return mats[k]=std({map:t,roughness:f.r})}
const CLAYW=std({color:'#f0ebdf',roughness:1}),CLAYG=std({color:'#b9c3a6',roughness:1}),HID=new T.MeshBasicMaterial({colorWrite:false,depthWrite:false});
const GLASS=std({color:'#cfe3df',roughness:.1,metalness:0,transparent:true,opacity:.26,depthWrite:false});
const GLOWM=new T.MeshStandardMaterial({color:'#fff1cf',emissive:'#ffdf9e',emissiveIntensity:1});
/* ---------- geometry helpers ---------- */
const scene=new T.Scene(),all=[];let cur={};
const put=(g,m,o={})=>{const M=new T.Mesh(g,typeof m==='string'?mat(m):m);M.castShadow=o.cast!==false;M.receiveShadow=true;M.userData={...cur,...o,mn:typeof m==='string'?m:null,m:M.material,fk:typeof m==='string'&&FIN[m]?m:null};if(o.at)M.position.set(...o.at);if(o.ry)M.rotation.y=o.ry;if(o.rx)M.rotation.x=o.rx;if(o.rz)M.rotation.z=o.rz;(o.to||scene).add(M);all.push(M);return M};
function uvbox(w,h,d){const g=new T.BoxGeometry(w,h,d),p=g.attributes.position,n=g.attributes.normal,u=g.attributes.uv;for(let i=0;i<p.count;i++){const X=p.getX(i),Y=p.getY(i),Z=p.getZ(i),nx=Math.abs(n.getX(i)),ny=Math.abs(n.getY(i));u.setXY(i,nx>.5?Z:X,ny>.5?Z:Y)}return g}
const box=(x,y,z,w,h,d,m,o={})=>put(uvbox(w,h,d),m,{...o,at:[x,y+h/2,z]});
const cyl=(x,y,z,r,h,m,o={})=>put(new T.CylinderGeometry(o.r2??r,r,h,o.seg||28),m,{...o,at:[x,y+h/2,z]});
const poly=pts=>{const s=new T.Shape();pts.forEach((p,i)=>i?s.lineTo(p[0],p[1]):s.moveTo(p[0],p[1]));s.closePath();return s};
/* plate: polygon in x,z with holes, top at y */
function plate(pts,holes,y,t,m,o={}){const s=poly(pts.map(p=>[p[0],-p[1]]));(holes||[]).forEach(h=>s.holes.push(poly(h.map(p=>[p[0],-p[1]]))));const g=new T.ExtrudeGeometry(s,{depth:t,bevelEnabled:false,curveSegments:32});return put(g,m,{...o,at:[0,y-t,0],rx:-PI/2})}
const rect=(x0,z0,x1,z1)=>[[x0,z0],[x1,z0],[x1,z1],[x0,z1]];
/* wall: a to b, openings [{s,w,y,h,g}] along it */
const WALL={};
function wall(id,name,a,b,y,h,m,ops=[],o={}){const dx=b[0]-a[0],dz=b[1]-a[1],L=Math.hypot(dx,dz),t=o.t||.24,s=poly([[0,0],[L,0],[L,h],[0,h]]);ops.forEach(p=>s.holes.push(poly([[p.s,p.y],[p.s+p.w,p.y],[p.s+p.w,p.y+p.h],[p.s,p.y+p.h]])));
 const was=cur;cur={...cur,id,kind:'wall'};const G=new T.Group();G.position.set(a[0],y,a[1]);G.rotation.y=-Math.atan2(dz,dx);scene.add(G);
 const g=new T.ExtrudeGeometry(s,{depth:t,bevelEnabled:false});put(g,m,{to:G,at:[0,0,-t/2]});
 ops.forEach(p=>{if(p.g===0)return;const F='#f4efe2',f=.07,q=(x,yy,w,hh)=>put(uvbox(w,hh,.1),F,{to:G,at:[x+w/2,yy+hh/2,0],part:'win'});q(p.s,p.y,f,p.h);q(p.s+p.w-f,p.y,f,p.h);q(p.s,p.y+p.h-f,p.w,f);if(p.y>0)q(p.s-.05,p.y,p.w+.1,f);const n=Math.max(1,Math.round(p.w/1.1));for(let i=1;i<n;i++)q(p.s+p.w*i/n-f/2,p.y,f*.7,p.h);if(p.h>2.8)q(p.s,p.y+p.h*.62,p.w,f*.7);put(new T.PlaneGeometry(p.w,p.h),GLASS,{to:G,at:[p.s+p.w/2,p.y+p.h/2,0],cast:false,part:'win'})});
 cur=was;WALL[id]={id,name,ops,a,b,y,h,L,st:cur.st,out:o.out||[0,0],G,m,o};return G}
function rail(pts,y,h=.95){for(let i=0;i<pts.length-1;i++){const[a,b]=[pts[i],pts[i+1]],L=Math.hypot(b[0]-a[0],b[1]-a[1]),r=-Math.atan2(b[1]-a[1],b[0]-a[0]),c=[(a[0]+b[0])/2,(a[1]+b[1])/2];put(uvbox(L,.05,.07),'#f4efe2',{at:[c[0],y+h,c[1]],ry:r,kind:'item'});const n=Math.max(1,Math.round(L/1.1));for(let k=0;k<=n;k++)box(a[0]+(b[0]-a[0])*k/n,y,a[1]+(b[1]-a[1])*k/n,.03,h,.03,'#f4efe2',{kind:'item'})}}
/* ---------- the building ---------- */
const HX0=-7,HX1=3,HZ0=-4,HZ1=4,DR={x:6.4,z:-6.5,r:2.7};
cur={st:-1,kind:'site'};
{const s=poly(rect(-60,-60,60,60).map(p=>[p[0],-p[1]]));s.holes.push(poly([[-7,-4],[3,-4],[3,4],[0,4],[0,9.6],[-7,9.6]].map(p=>[p[0],-p[1]])));
 const g=new T.ShapeGeometry(s);const m=mat('grass').clone();m.transparent=true;m.onBeforeCompile=q=>{q.vertexShader=q.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vWp;').replace('#include <worldpos_vertex>','#include <worldpos_vertex>\nvWp=(modelMatrix*vec4(transformed,1.)).xyz;');q.fragmentShader=q.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vWp;').replace('#include <dithering_fragment>','#include <dithering_fragment>\ngl_FragColor.a*=1.-smoothstep(15.,25.,length(vWp.xz-vec2(1.,1.)));')};
 const M=put(g,m,{cast:false,at:[0,-.02,0],rx:-PI/2,id:'ground'});M.renderOrder=-1;}
const site=(x,z,w,d)=>box(x,-.05,z,w,.07,d,'stone',{});
site(7.2,4.9,8.2,5.6);site(1.6,6,3,3.6);
function tree(x,z,s,c='#6f8f4a'){cur={st:-1,kind:'site'};cyl(x,0,z,.11*s,1.6*s,'#7a5a41',{seg:8});[[0,2.2,0,1.05],[.5,1.8,.3,.72],[-.5,1.9,-.2,.78],[.1,2.9,-.1,.7]].forEach(p=>{const g=new T.IcosahedronGeometry(p[3]*s,2);put(g,c,{at:[x+p[0]*s,p[1]*s,z+p[2]*s]})})}
tree(-10.5,1.5,1.25);tree(-11,-4,1.5,'#7d9a52');tree(13.4,-5.4,1.4);tree(12.8,5.6,1.05,'#84a158');tree(-10,8,.95,'#84a158');tree(-1.5,-8,1.45,'#7d9a52');tree(11.6,9.3,.85);
[[9.7,3.2],[10.6,3.4],[-8,3],[-8,-1],[-8,-2.4]].forEach(([x,z],i)=>put(new T.IcosahedronGeometry(.55+i%2*.15,2),i%2?'#7d9a52':'#6f8f4a',{at:[x,.3,z]}));
/* storey 0: workshop under the hall, and an open court */
cur={st:0,kind:'slab'};plate([[-7.2,-4.2],[3.2,-4.2],[3.2,4.1],[.2,4.1],[.2,9.8],[-7.2,9.8]],[],-3.4,.3,'concrete',{id:'floor0'});
wall('L-n','Workshop back wall',[-7,-4],[3,-4],-3.4,3.1,'concrete');wall('L-w','Workshop west wall',[-7,4],[-7,-4],-3.4,3.1,'brick');wall('L-e','Workshop east wall',[3,-4],[3,4],-3.4,3.1,'concrete');
wall('L-s','Workshop front',[-7,4],[3,4],-3.4,3.1,'brick',[{s:.8,w:5.2,y:0,h:2.6}]);
wall('C-w','Court west wall',[-7,9.6],[-7,4],-3.4,3.4,'concrete');wall('C-s','Court south wall',[0,9.6],[-7,9.6],-3.4,3.4,'concrete');wall('C-e','Court east wall',[0,4],[0,9.6],-3.4,3.4,'concrete');
cur={st:0,kind:'item'};for(let i=0;i<19;i++)box(-.7,-3.4,4.6+i*.255,1.1,(19-18+i)*.1789-.0,.255,'stone',{id:'courtstair'});
const tbl=(x,y,z,w,d,h,c='oak',id)=>{box(x,y+h-.07,z,w,.07,d,c,{id});[[-1,-1],[1,-1],[1,1],[-1,1]].forEach(q=>box(x+q[0]*(w/2-.09),y,z+q[1]*(d/2-.09),.07,h-.07,.07,c,{id}))};
let sN=0;const STOOL=[];const stool=(x,y,z,c='#c4714a',id)=>{const nid='stool'+sN++;STOOL.push({id:nid,at:[x,y,z],c,st:cur.st});const was=cur;cur={...cur,nid};cyl(x,y+.42,z,.2,.05,c,{id});[0,1,2].forEach(i=>{const a=i*PI*2/3+.4;box(x+Math.cos(a)*.13,y,z+Math.sin(a)*.13,.035,.42,.035,'oak',{id})});cur=was};
tbl(-3.6,-3.4,.6,3.4,1.1,.88,'oak','bench0');stool(-4.6,-3.4,1.6);stool(-3.2,-3.4,1.65,'#e3b34c');stool(-2.3,-3.4,-.4);
box(-3.4,-3.4,-3.6,5,2,.4,'oak',{id:'shelf0'});for(let i=0;i<9;i++)cyl(-5.4+i*.52,-1.4,-3.6,.1+(i%3)*.03,.3+(i%4)*.08,['#c4714a','#e8dcc4','#33506b'][i%3],{seg:14});
cyl(-3.5,-3.4,7,.9,.4,'stone');put(new T.IcosahedronGeometry(.8,2),'#7d9a52',{at:[-3.5,-2.5,7]});
/* storey 1: tall hall, east studio, drum */
cur={st:1,kind:'slab'};plate(rect(-7.12,-4.12,3.12,4.12),[],0,.3,'oak',{id:'floor1'});plate(rect(3,-4.12,11.12,2.12),[],.0,.2,'stone',{id:'floor1e'});
const circ=(cx,cz,r,n=48)=>Array.from({length:n},(_,i)=>[cx+Math.cos(i/n*PI*2)*r,cz+Math.sin(i/n*PI*2)*r]);
plate(circ(DR.x,DR.z,DR.r),[],.02,.2,'stone',{id:'floor1d'});
wall('H-s','Hall south wall',[-7,4],[3,4],0,7.2,'plaster',[{s:.7,w:1.5,y:.6,h:5.6},{s:2.9,w:1.5,y:.6,h:5.6},{s:5.1,w:1.5,y:.6,h:5.6},{s:7.6,w:1.6,y:0,h:2.6},{s:7.6,w:1.6,y:3.6,h:2.6}]);
wall('H-w','Hall west wall',[-7,-4],[-7,4],0,7.2,'brick',[{s:4.8,w:1.8,y:1,h:1.8}]);
wall('H-n','Hall north wall',[3,-4],[-7,-4],0,7.2,'plaster',[{s:.5,w:.9,y:3.6,h:2.3,g:0}]);
wall('H-e','Hall east wall',[3,4],[3,-4],0,7.2,'plaster',[{s:3.2,w:1.6,y:0,h:2.5,g:0},{s:1,w:1.4,y:4.4,h:2},{s:4.2,w:1.2,y:3.6,h:2.3}]);
wall('E-s','Studio south wall',[3,2],[11,2],0,3.3,'plaster',[{s:.7,w:6.6,y:.35,h:2.6}]);wall('E-e','Studio east wall',[11,2],[11,-4],0,3.3,'plaster',[{s:1.5,w:2.6,y:.9,h:1.6}]);wall('E-n','Studio north wall',[11,-4],[3,-4],0,3.3,'plaster',[{s:3.7,w:1.4,y:0,h:2.4,g:0}]);
/* drum: ring walls built from arcs, windows are gaps */
function ring(id,name,y,h,m,wins){const t=.24;cur={...cur};const was=cur;cur={...cur,id,kind:'wall'};const arc=(a0,a1,y0,hh,mm=m,o={})=>{const n=Math.max(2,Math.ceil((a1-a0)/.09)),p=[];for(let i=0;i<=n;i++){const a=a0+(a1-a0)*i/n;p.push([DR.x+Math.cos(a)*DR.r,DR.z+Math.sin(a)*DR.r])}for(let i=n;i>=0;i--){const a=a0+(a1-a0)*i/n;p.push([DR.x+Math.cos(a)*(DR.r-t),DR.z+Math.sin(a)*(DR.r-t)])}return plate(p,[],y+y0+hh,hh,mm,o)};
 let a=wins.length?wins[0][0]+wins[0][1]:0;const a00=a;wins.forEach((w,i)=>{const nx=i<wins.length-1?wins[i+1][0]:wins[0][0]+PI*2;arc(w[0]+w[1],nx,0,h);if(w[2]>0)arc(w[0],w[0]+w[1],0,w[2]);arc(w[0],w[0]+w[1],w[2]+w[3],h-w[2]-w[3])});if(!wins.length)arc(0,PI*2,0,h);cur=was;WALL[id]={id,name,round:1,y,h,st:cur.st,c:[DR.x,DR.z],r:DR.r}}
ring('D1','Drum, ground',0,3.6,'limewash',[[.25,.5,1,1.5],[1.25,.62,0,2.4],[2.6,.4,1,1.5],[4.4,.5,1,1.5]]);
cur={st:1,kind:'item'};
/* the main stair lives in `parts` so it can be refitted */
box(-4.6,0,3.0,2.8,.42,.5,'oak',{id:'bench'});
[[-5.6,.2],[-3.2,.6]].forEach(([x,z],i)=>box(x,0,z,.6,1-.15*i,.6,'#f4efe2',{id:'plinth'+i}));
box(-.6,0,1.2,.7,.95,.7,'#f4efe2',{id:'plinth'});
put(new T.TorusKnotGeometry(.24,.075,90,12,2,3),'#33506b',{at:[-5.6,1.42,.2],id:'knot'});put(new T.SphereGeometry(.34,32,20),'#e3b34c',{at:[-3.2,1.19,.6],id:'ball'});
/* art */
const ART={};const art=(id,wl,x,y,z,w,h,ry,cs)=>{cur={st:cur.st,kind:'art',on:wl,id};const G=new T.Group();G.position.set(x,y,z);G.rotation.y=ry;scene.add(G);put(uvbox(w+.1,h+.1,.06),'oak',{to:G});put(uvbox(w,h,.07),cs[0],{to:G,at:[0,0,.005]});cs.slice(1).forEach((c,i)=>put(i%2?new T.CircleGeometry(h*.23,32):new T.PlaneGeometry(w*.42,h*.55),c,{to:G,at:[(i-.6)*w*.24,(i%2?.1:-.12)*h,.046+i*.003],cast:false}));ART[id]={on:wl,G}};
cur={st:1};art('art1','H-n',-4.9,1.75,-3.84,2.2,1.5,0,['#efe2c6','#c4714a','#33506b','#e3b34c']);art('art2','H-e',2.84,2,2.6,1.6,1.6,-PI/2,['#dfe5d0','#33506b','#c4714a']);art('art3','H-s',-.0,0,0,0.01,.01,PI,['#efe2c6']);
cur={st:1};art('art4','H-s',-.55+.0,1.7,3.84,1.0,1.4,PI,['#efe2c6','#6f8f4a','#e3b34c']);
cur={st:1,kind:'item'};tbl(5.4,0,-.8,2.2,1,.76,'oak','desk1');tbl(8.8,0,-.8,2.2,1,.76,'oak','desk2');[[4.7,.1],[6,.1],[8.2,.1],[9.5,.1],[5.3,-1.8],[8.8,-1.8]].forEach((p,i)=>stool(p[0],0,p[1],['#c4714a','#e3b34c','#33506b'][i%3]));box(10.6,0,-2.6,.4,1.8,1.8,'oak',{id:'shelf1'});
cyl(DR.x,0,DR.z,.12,3.6,'#f4efe2',{id:'spiral',seg:14});cyl(DR.x,3.6,DR.z,.12,3.6,'#f4efe2',{id:'spiral',seg:14,st:2});for(let k=0;k<40;k++){const a=k*.36+1.2,y=(k+1)*.18;const g=uvbox(1.1,.05,.36);put(g,'oak',{at:[DR.x+Math.cos(a)*.62,y-.03,DR.z+Math.sin(a)*.62],ry:-a,id:'spiral',st:y>3.6?2:1})}
/* storey 2: gallery floor in the hall, terrace on the studio, drum room */
cur={st:2,kind:'slab'};plate([[-7,-4],[-2.2,-4],[-2.2,4],[-7,4]],[],3.6,.28,'oak',{id:'floor2'});plate(rect(3.1,-4.12,11.12,2.12),[],3.6,.3,'stone',{id:'terrace'});
plate(circ(DR.x,DR.z,DR.r-.02),[circ(DR.x,DR.z,1.25,28)],3.6,.24,'oak',{id:'floor2d'});plate([[1.4,-5.4],[4.2,-5.4],[4.2,-4],[1.4,-4]],[],3.6,.2,'oak',{id:'bridge'});
cur={st:2,kind:'item',id:'rail2'};rail([[-2.25,3.85],[-2.25,-2.35]],3.6);rail([[1.4,-4.1],[1.4,-5.35],[4,-5.35]],3.6);rail([[3.3,2],[11,2],[11,-4],[9.2,-4]],3.6,.95);
wall('D2p','',[0,0],[.001,0],3.6,.001,'plaster');delete WALL.D2p;
cur={st:2};ring('D2','Drum, gallery',3.6,3.6,'limewash',[[.5,.5,.9,1.7],[1.5,.6,.9,1.7],[3.05,.62,0,2.3],[4.6,.5,.9,1.7]]);
cur={st:2,kind:'item'};tbl(-5,3.6,1.2,1.9,.9,.74,'oak','desk3');stool(-5.4,3.6,2);stool(-4.4,3.6,.4,'#33506b');box(-4.6,3.6,-3.65,3,2,.42,'oak',{id:'shelf2'});for(let i=0;i<14;i++)box(-5.9+i*.2,3.9+(i%2)*.9,-3.42,.1,.3+(i%3)*.05,.2,['#c4714a','#33506b','#e3b34c','#e8dcc4'][i%4]);
tbl(8,3.6,-.6,1.5,.9,.72,'#f4efe2','ttable');stool(7,3.6,-.6,'#e3b34c');stool(9,3.6,-.6,'#c4714a');[[4,1.3],[5.2,1.3],[10.3,-3.3]].forEach(([x,z])=>{box(x,3.6,z,.8,.45,.6,'clay',{id:'planter'});put(new T.IcosahedronGeometry(.42,2),'#7d9a52',{at:[x,4.35,z],id:'planter'})});
/* storey 3: hall roof deck, pitched studio, top of the drum */
cur={st:3,kind:'slab'};plate(rect(-7.12,-4.12,3.12,4.12),[rect(-6.75,-1.2,-5.6,2.9),rect(-1.4,-1.6,1.6,1.6)],7.2,.3,'stone',{id:'floor3'});plate(circ(DR.x,DR.z,DR.r-.02),[circ(DR.x,DR.z,1.25,28)],7.2,.24,'oak',{id:'floor3d'});plate([[2.9,-4.1],[4.6,-5],[4.0,-6],[2.2,-5.1]].map(p=>[p[0],p[1]]),[],7.2,.16,'oak',{id:'bridge3'});
{const g=new T.PlaneGeometry(3,3.2);put(g,GLASS,{at:[.1,7.22,0],rx:-PI/2,cast:false,id:'skylight',kind:'slab'})}
cur={st:3};wall('U-s','Upper room south wall',[-7,2.4],[-2,2.4],7.2,2.3,'plaster',[{s:.7,w:1.4,y:.8,h:1.2},{s:2.9,w:1.4,y:.8,h:1.2}]);wall('U-e','Upper room east wall',[-2,2.4],[-2,-4],7.2,2.3,'plaster',[{s:2.2,w:1.7,y:0,h:2.1}]);wall('U-n','Upper room north wall',[-2,-4],[-7,-4],7.2,2.3,'plaster');wall('U-w','Upper room west wall',[-7,-4],[-7,2.4],7.2,2.3,'brick',[{s:2.6,w:1.4,y:.8,h:1.2}]);
ring('D3','Drum, top',7.2,3.3,'limewash',[[.3,1.1,.8,1.9],[1.7,.9,.8,1.9],[2.85,.6,0,2.2],[4,.6,.8,1.9]]);
cur={st:3,kind:'item',id:'rail3'};rail([[-2,3.95],[2.95,3.95],[2.95,-3.9]],7.2);rail([[-6.9,3.95],[-2,3.95]],7.2);
cur={st:3,kind:'item'};box(-3.6,7.2,-3.2,2.2,.45,1,'#33506b',{id:'daybed'});tbl(-3.4,7.2,.8,1.6,.8,.74,'oak','desk4');stool(-3.4,7.2,1.5);
cur={st:3,kind:'roof'};plate(circ(DR.x,DR.z,DR.r+.15),[],10.75,.22,'stone',{id:'drumroof'});
/* ---------- parts that instruments change ---------- */
const parts={};const LAMP=new T.SpotLight('#ffdca6',0,0,.7,.55,1.6);LAMP.castShadow=false;scene.add(LAMP,LAMP.target);const PT=[];[[-4,2.7,0],[7,2.7,-1],[-4.6,6.3,0],[-3,-.9,0],[-4,9,0],[6.4,2.6,-6.5]].forEach(p=>{const l=new T.PointLight('#ffcf8f',0,9,1.8);l.position.set(...p);scene.add(l);PT.push(l)});
function part(name,key,fn){const p=parts[name];if(p&&p.key===key)return;if(p){p.G.traverse(o=>{if(o.isMesh){o.geometry.dispose();all.splice(all.indexOf(o),1)}});scene.remove(p.G)}const G=new T.Group();scene.add(G);parts[name]={key,G};fn(G)}
const DEF=()=>({
 vase:{at:[-.6,.95,1.2],prof:[[.16,0],[.3,.1],[.36,.3],[.24,.52],[.11,.66],[.15,.8]],fin:'clay'},
 fins:{n:9,x0:3.5,x1:10.7,w:.09,d:.42,off:{}},
 roof:{x0:-7,x1:-2,z0:-4,z1:2.4,pitch:32,over:.35,ridge:.5,turn:0},
 stair:{w:1.1,flip:0,x0:2.3,x1:-2.2},
 form:{at:[7.6,5.2],pts:[[-1.7,-.8],[1.7,-.8],[1.7,.8],[.3,.8],[.3,.1],[-1.7,.1]],h:.5,inset:0,push:0},
 ribbon:{path:[[-1.0,-.9],[.2,.2],[1.9,.3],[3.2,-.8]],at:[3.2,7.0],w:.46,h:.44,seat:.0},
 sky:{day:261,min:695,weather:0},
 sun2:{from:[-3.35,3.3,4],to:[-3.2,1.5,.6],pick:0},
 paint:{fin:'brick',s:[]},
 lamp:{y:5.2,r:.9,aim:[-.6,1.2,1.2],spread:38,warm:.5}});
function smooth(pr,n=8){const v=pr.map(p=>new T.Vector2(p[0],p[1]));const c=new T.SplineCurve(v);return c.getPoints(pr.length*n).map(p=>new T.Vector2(Math.max(.001,p.x),p.y))}
/* painted patch on the hall's north wall: strokes are kept, the mask is redrawn from them */
const PM={W:320,H:230,w:10,h:7.2,key:'',d:new Uint8Array(320*230*4)};PM.tex=new T.DataTexture(PM.d,PM.W,PM.H);PM.tex.magFilter=PM.tex.minFilter=T.LinearFilter;PM.tex.flipY=false;
{cur={st:1,kind:'art',on:'H-n',id:'H-n'};PM.mesh=put(new T.PlaneGeometry(PM.w-.3,PM.h),new T.MeshStandardMaterial({transparent:true,alphaMap:PM.tex,roughness:.9}),{at:[-2,3.6,-3.872],cast:false});PM.mesh.renderOrder=1}
function paintMask(p){const key=p.fin+'|'+p.s.length+'|'+(p.s.length?p.s.at(-1).join():'');if(key===PM.key)return;const m=PM.mesh.userData.m,f=FIN[p.fin],t=mat(p.fin).map.clone();t.repeat.set((PM.w-.3)/f.m,PM.h/f.m);t.needsUpdate=true;m.map=t;m.needsUpdate=true;PM.key=key;
 const a=new Float32Array(PM.W*PM.H);p.s.forEach(([x,y,r,er,k])=>{const cx=(x+6.85)/9.7*PM.W,cy=y/PM.h*PM.H,R=r/PM.h*PM.H;for(let j=Math.max(0,cy-R*1.3|0);j<Math.min(PM.H,cy+R*1.3);j++)for(let i=Math.max(0,cx-R*1.3|0);i<Math.min(PM.W,cx+R*1.3);i++){const d=Math.hypot(i-cx,j-cy)/R+(n3(i/PM.W*3,j/PM.H*3)-.5)*.5,v=Math.max(0,Math.min(1,(1-d)*7))*(k??1),q=j*PM.W+i;a[q]=er?Math.min(a[q],1-v):Math.max(a[q],v)}});
 for(let i=0;i<a.length;i++){const v=a[i]*255;PM.d[i*4]=PM.d[i*4+1]=PM.d[i*4+2]=v;PM.d[i*4+3]=255}PM.tex.needsUpdate=true}
const HOOK=[];const none=()=>{};
function build(P){if(P.paint)paintMask(P.paint);HOOK.forEach(f=>f(P));
 if(P.items){['vase','fins','form','ribbon'].forEach(n=>part(n,'none',none))}else{part('vase',JSON.stringify(P.vase),G=>{cur={st:1,kind:'item',id:'vase'};const pr=smooth(P.vase.prof),t=P.vase.prof.at(-1);const inn=[new T.Vector2(t[0]-.02,t[1]),new T.Vector2(Math.max(.02,t[0]-.05),t[1]-.12),new T.Vector2(.001,t[1]-.16)];const m=mat(P.vase.fin).clone();m.side=T.DoubleSide;if(m.map){m.map=m.map.clone();m.map.repeat.set(3,1);m.map.needsUpdate=true}put(new T.LatheGeometry([new T.Vector2(.001,0),...pr,...inn],48),m,{to:G,at:P.vase.at})});}
 if(!P.items)part('fins',JSON.stringify(P.fins),G=>{const f=P.fins;for(let i=0;i<f.n;i++){if(f.off[i])continue;cur={st:1,kind:'item',id:'fins',i};box(f.x0+(f.x1-f.x0)*(f.n<2?0:i/(f.n-1)),0,2.12+f.d/2+.0,f.w,3.3,f.d,'oak',{to:G})}(f.own||[]).forEach(o=>{cur={st:1,kind:'item',id:'fins',i:'own'};box(o.x,0,2.12+o.d/2,o.w,3.3,o.d,'clay',{to:G})})});
 if(P.roofs)part('roof','none',none);else part('roof',JSON.stringify(P.roof),G=>{cur={st:3,kind:'roof',id:'roof'};G.add(...roofMesh(P.roof));G.children.slice().forEach(m=>{m.userData={...cur,m:m.material,fk:m.userData.fk};m.castShadow=m.receiveShadow=true;all.push(m)})});
 if(P.stairs)part('stair','none',none);else part('stair',JSON.stringify([P.stair,P.objs&&P.objs.step]),G=>{cur={st:1,kind:'item',id:'stair'};const s=P.stair,n=20,run=(s.x1-s.x0)/n,ST=P.objs&&P.objs.step;for(let i=0;i<n;i++){const X=s.x0+run*(i+.5),Y=(i+1)*.18-.05,Z=-3.75+s.w/2;if(ST)SH.build(ST).forEach(q=>{const M=put(q.g.clone(),q.fin||s.fin||'oak',{to:G,at:[X,Y,Z],step:i});M.scale.set((Math.abs(run)+.03)/.28*(run>0?-1:1),1,s.w/1.1);if(run>0)M.scale.set((Math.abs(run)+.03)/.28,1,s.w/1.1)});else box(X,Y,Z,Math.abs(run)+.03,.05,s.w,'oak',{to:G})}const L=Math.hypot(s.x1-s.x0,3.6),a=Math.atan2(3.6,s.x1-s.x0);[0,s.w].forEach(o=>{const m=put(uvbox(L,.24,.05),'#f4efe2',{to:G,at:[(s.x0+s.x1)/2,1.66,-3.75+o]});m.rotation.z=a});
  const m=put(uvbox(L,.05,.06),'#f4efe2',{to:G,at:[(s.x0+s.x1)/2,2.72,-3.75+s.w]});m.rotation.z=a;for(let i=0;i<=10;i++)box(s.x0+(s.x1-s.x0)*i/10,3.6*i/10,-3.75+s.w,.03,.95,.03,'#f4efe2',{to:G});
  for(let i=0;i<17;i++)box(-6.2,3.6+0,3+-(i+.5)*.24,1,(i+1)*.2-.0,.05,'oak',{to:G,id:'stair2',st:2,at:null})});
 if(!P.items)part('form',JSON.stringify(P.form),G=>{cur={st:1,kind:'item',id:'form'};const f=P.form,W=f.pts.map(p=>[p[0]+f.at[0],p[1]+f.at[1]]);const top=f.h;if(f.inset>.01){const I=offset(f.pts,f.inset).map(p=>[p[0]+f.at[0],p[1]+f.at[1]]);plate(W,[I],top,f.h,'stone',{to:G});const t2=top+f.push;plate(I,[],Math.max(.03,t2),Math.max(.03,t2),f.push<0?'grass':'stone',{to:G})}else plate(W,[],top,f.h,'stone',{to:G})});
 if(!P.items)part('ribbon',JSON.stringify(P.ribbon),G=>{cur={st:1,kind:'item',id:'ribbon'};const b=P.ribbon,c=new T.CatmullRomCurve3(b.path.map(p=>V3(p[0]+b.at[0],0,p[1]+b.at[1]))),pts=c.getPoints(44),L=[],Q=[];pts.forEach((p,i)=>{const t=c.getTangent(i/44),nx=-t.z,nz=t.x;L.push([p.x+nx*b.w/2,p.z+nz*b.w/2]);Q.push([p.x-nx*b.w/2,p.z-nz*b.w/2])});plate([...L,...Q.reverse()],[],b.h,.07,'oak',{to:G});const mid=k=>L.map((p,i)=>{const q=Q[Q.length-1-i];return[p[0]*(.5+k)+q[0]*(.5-k),p[1]*(.5+k)+q[1]*(.5-k)]});plate([...mid(.3),...mid(-.3).reverse()],[],b.h-.07,b.h-.07,'stone',{to:G})});
 part('lamp',JSON.stringify(P.lamp),G=>{cur={st:2,kind:'item',id:'lamp'};const l=P.lamp;const m=put(new T.TorusGeometry(l.r,.045,10,60),GLOWM,{to:G,at:[.1,l.y,0],rx:PI/2,cast:false});[0,1,2].forEach(i=>{const a=i*2.094;box(.1+Math.cos(a)*l.r,l.y,Math.sin(a)*l.r,.012,7-l.y,.012,'#54584e',{to:G,cast:false})})});
}
/* move every side of an outline inwards by d */
function offset(p,d){const n=p.length;let A=0;p.forEach((a,i)=>{const b=p[(i+1)%n];A+=a[0]*b[1]-b[0]*a[1]});const s=A>0?1:-1;const L=p.map((a,i)=>{const b=p[(i+1)%n],x=b[0]-a[0],y=b[1]-a[1],l=Math.hypot(x,y),nx=-y/l*s*d,ny=x/l*s*d;return[[a[0]+nx,a[1]+ny],[b[0]+nx,b[1]+ny]]});return L.map((l,i)=>{const k=L[(i+n-1)%n],[a,b]=k,[c,e]=l,D=(a[0]-b[0])*(c[1]-e[1])-(a[1]-b[1])*(c[0]-e[0]);if(Math.abs(D)<1e-9)return c;const u=a[0]*b[1]-a[1]*b[0],v=c[0]*e[1]-c[1]*e[0];return[(u*(c[0]-e[0])-(a[0]-b[0])*v)/D,(u*(c[1]-e[1])-(a[1]-b[1])*v)/D]})}
/* gable roof with adjustable ridge; plan rotated by turn (0 ridge along x, 1 along z) */
function roofShape(r){const o=r.over,al=r.turn?[r.z0-o,r.z1+o,r.x0-o,r.x1+o]:[r.x0-o,r.x1+o,r.z0-o,r.z1+o],[a0,a1,b0,b1]=al,k=Math.tan(r.pitch*PI/180),bi0=r.turn?r.x0:r.z0,bi1=r.turn?r.x1:r.z1,br=bi0+(bi1-bi0)*r.ridge,rise=k*Math.max(br-bi0,bi1-br)*(r.ridge===.5?1:1);const base=9.5;
 const kA=rise/Math.max(.05,br-bi0),kB=rise/Math.max(.05,bi1-br);const y0=base-kA*o,y1=base-kB*o,yr=base+rise;const q=(a,b,y)=>r.turn?[b,y,a]:[a,y,b];return{A:[q(a0,b0,y0),q(a1,b0,y0),q(a1,br,yr),q(a0,br,yr)],B:[q(a0,b1,y1),q(a1,b1,y1),q(a1,br,yr),q(a0,br,yr)],g:[a0+o,a1-o].map(a=>[q(a,bi0,base),q(a,br,yr-.02),q(a,bi1,base)]),rise,yr,base,ridge:[q(a0,br,yr),q(a1,br,yr)],br}}
function roofMesh(r){const s=roofShape(r),out=[];const slab=(Q)=>{const t=.16,a=V3(...Q[0]),b=V3(...Q[1]),c=V3(...Q[2]),d=V3(...Q[3]),n=b.clone().sub(a).cross(d.clone().sub(a)).normalize();if(n.y<0)n.negate();const up=n.multiplyScalar(t),P=[a,b,c,d,...[a,b,c,d].map(v=>v.clone().add(up))];const L=a.distanceTo(b),H=a.distanceTo(d);const F=[[4,5,6,7,1],[3,2,1,0,0],[0,1,5,4,0],[1,2,6,5,0],[2,3,7,6,0],[3,0,4,7,0]],mk=(fs)=>{const p=[],u=[];fs.forEach(f=>{const v=f.slice(0,4).map(i=>P[i]);[0,1,2,0,2,3].forEach(i=>{p.push(v[i].x,v[i].y,v[i].z);u.push([0,L,L,0][i],[0,0,H,H][i])})});const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(p,3));g.setAttribute('uv',new T.Float32BufferAttribute(u,2));g.computeVertexNormals();return g};
  const dbl=(m)=>{const c=m.clone();c.side=T.DoubleSide;return c};const m1=new T.Mesh(mk([F[0]]),dbl(mat('tile')));m1.userData.fk='tile';const m2=new T.Mesh(mk(F.slice(1)),dbl(mat('#f4efe2')));out.push(m1,m2)};slab(s.A);slab(s.B);
 s.g.forEach(t=>{const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(t.flat(),3));g.setAttribute('uv',new T.Float32BufferAttribute([0,0,3,2,6,0],2));g.computeVertexNormals();const m=mat('plaster').clone();m.side=T.DoubleSide;out.push(new T.Mesh(g,m))});return out}
/* ---------- light ---------- */
const HEMI=new T.HemisphereLight('#f3f4ff','#b3a688',1.1),SUN=new T.DirectionalLight('#fff0d2',2.6),FILL=new T.DirectionalLight('#dfe8ff',.5);SUN.castShadow=true;SUN.shadow.mapSize.set(2048,2048);Object.assign(SUN.shadow.camera,{left:-17,right:17,top:17,bottom:-17,near:1,far:60});SUN.shadow.bias=-.0006;SUN.shadow.normalBias=.03;scene.add(HEMI,SUN,SUN.target,FILL);SUN.position.set(12,19,14);FILL.position.set(-10,8,12);SUN.target.position.set(1,0,0);
/* ---------- renderer and views ---------- */
let R=null,rw=0,rh=0,rtA,rtB,quad,qs,qc;const cfg={make:null,present:null,max:2048,pick:'#ff9a1f'};
function boot(){if(R!==null)return R;try{R=cfg.make?cfg.make():new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true,powerPreference:'high-performance'})}catch(e){R=false;return R}
 R.setPixelRatio(1);R.shadowMap.enabled=true;R.shadowMap.type=T.PCFSoftShadowMap;R.toneMapping=T.ACESFilmicToneMapping;R.toneMappingExposure=1.02;R.autoClear=true;
 qs=new T.Scene();qc=new T.OrthographicCamera(-1,1,1,-1,0,1);quad=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({transparent:true,depthTest:false,depthWrite:false,toneMapped:false,uniforms:{a:{value:null},b:{value:null},px:{value:new T.Vector2()},sc:{value:new T.Vector2()},w:{value:1},op:{value:1},hid:{value:.4},col:{value:new T.Color()},fil:{value:0}},vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',
 fragmentShader:`varying vec2 v;uniform sampler2D a,b;uniform vec2 px,sc;uniform float w,op,hid,fil;uniform vec3 col;
 void main(){vec2 u=v*sc;float c=texture2D(a,u).r,m=0.,s=0.;for(int i=0;i<16;i++){float t=float(i)*.3927;vec2 o=vec2(cos(t),sin(t))*px;m=max(m,texture2D(a,u+o*w*1.5).r);s=max(s,texture2D(b,u+o*w*1.5).r);}
 float e=m*(1.-c);float q=mix(hid,1.,step(.5,s));gl_FragColor=vec4(col,max(e*op*q,c*fil));}`}));qs.add(quad);return R}
const SILM=new T.MeshBasicMaterial({color:'#fff',side:T.DoubleSide,toneMapped:false}),BLK=new T.MeshBasicMaterial({color:'#000',side:T.DoubleSide,toneMapped:false});
function vis(u,st){/* 1 drawn, 0 hidden from this view */
 if(st.P.gone&&(st.P.gone[u.id]||(u.on&&st.P.gone[u.on])))return 0;if(st.bare&&!st.focus(u))return 0;
 if(u.kind==='site')return st.site===false?0:1;
 if(st.only&&!st.only.includes(u.st))return 0;
 if(st.eye&&st.eye[u.st]===0)return 0;
 if(st.top!=null){if(u.st>st.top)return 0;if(u.kind==='roof'&&u.st>=st.top)return 0}
 if(st.roof===false&&u.kind==='roof')return 0;
 if(st.hid&&(st.hid[u.id]||(u.on&&st.hid[u.on])))return 0;return 1}
const PIV={};
function pivot(id){if(PIV[id])return PIV[id];const b=new T.Box3();all.forEach(m=>{if(m.userData.id===id&&!m.userData.part){m.updateWorldMatrix(true,false);if(!m.geometry.boundingBox)m.geometry.computeBoundingBox();b.union(m.geometry.boundingBox.clone().applyMatrix4(m.userData.bm?m.parent.matrixWorld.clone().multiply(m.userData.bm):m.matrixWorld))}});if(b.isEmpty())return null;const r={min:b.min.toArray(),max:b.max.toArray(),c:[(b.min.x+b.max.x)/2,b.min.y,(b.min.z+b.max.z)/2]};if(!DYN.has(id))PIV[id]=r;return r}
const DYN=new Set(['vase','fins','roof','stair','lamp','form','ribbon','stair2']);
/* box of a subject as it stands now, with its own move, turn and size */
function bounds(id,st){build(st.P);const p=pivot(id);if(!p)return null;const x=st.X&&st.X[id];if(!x)return p;const s=x.s||1,d=x.d||[0,0,0],c=[p.c[0]+d[0],p.c[1]+d[1],p.c[2]+d[2]],h=[(p.max[0]-p.min[0])/2*s,(p.max[1]-p.min[1])*s,(p.max[2]-p.min[2])/2*s];return{c,min:[c[0]-h[0],c[1],c[2]-h[2]],max:[c[0]+h[0],c[1]+h[1],c[2]+h[2]]}}
const M1=new T.Matrix4(),M2=new T.Matrix4();
function place(m,x){const u=m.userData;if(!u.bm){m.updateMatrix();u.bm=m.matrix.clone();m.matrixAutoUpdate=false}if(!x){if(u.moved){m.matrix.copy(u.bm);m.matrixWorldNeedsUpdate=true;u.moved=0}return}const p=pivot(u.id),d=x.d||[0,0,0],s=x.s||1;M1.compose(V3(p.c[0]+d[0],p.c[1]+d[1],p.c[2]+d[2]),new T.Quaternion().setFromAxisAngle(V3(0,1,0),(x.r||0)*PI/180),V3(s,s,s));M1.multiply(M2.makeTranslation(-p.c[0],-p.c[1],-p.c[2]));m.matrix.multiplyMatrices(M1,u.bm);m.matrixWorldNeedsUpdate=true;u.moved=1}
function apply(st){build(st.P);const md=st.mode||'material',nt=!!st.night,rend=md==='rendered';
 for(const m of all){const u=m.userData,v=vis(u,st);if(u.id&&(u.kind==='item'||u.kind==='roof'))place(m,st.X&&st.X[u.id]);let M=u.m;if(md==='solid'&&M!==GLASS&&u.kind!=='site')M=CLAYW;else if(md==='solid'&&M!==GLASS)M=CLAYG;else if(st.fin&&st.fin[u.id]&&u.fk&&u.part!=='win')M=mat(st.fin[u.id]);
  if(st.dim&&v&&u.kind!=='site'&&!st.dim.includes(u.st)){/* quieter storeys */}
  m.material=v?M:HID;const asBuilt=rend||st.light==='built';m.castShadow=M!==GLASS&&M!==GLOWM&&(v||asBuilt)&&u.kind!=='x';m.visible=v||(asBuilt&&M!==GLASS)}
 const K=st.sky;let dk=nt?1:0;/* 0 day, 1 night */
 if(K){const h=K.sun.altitudeDegrees,sm=(a,b,x)=>{x=Math.max(0,Math.min(1,(x-a)/(b-a)));return x*x*(3-2*x)};dk=1-sm(-9,3,h);const up=sm(-1,14,h),cl=[1,.9,.22,.12][K.weather],body=h>-2?K.sun:K.moon,mo=h<=-2&&K.moon.altitudeDegrees>2;
  SUN.position.set(...body.direction.map((v,i)=>v*30+[1,0,0][i]));SUN.color.set('#ffb070').lerp(new T.Color(mo?'#a9bdf0':'#fff0d2'),mo?1:sm(3,28,h));SUN.intensity=(h>-2?up*(md==='solid'?1.7:rend?3.2:2.5):mo?.55*K.f:0)*cl;
  HEMI.color.set('#f3f4ff').lerp(new T.Color('#7f94c4'),dk);HEMI.groundColor.set('#b9ab8c').lerp(new T.Color('#4a4452'),dk);HEMI.intensity=((md==='solid'?1.5:rend?.95:1.35)*(1-dk)+.42*dk)*[1,1.02,1.12,.92][K.weather];FILL.intensity=.55*(1-dk)+.08;
  const day=new T.Color(st.bg||'#c3cdb6'),ds=new T.Color('#e3b79a'),ng=new T.Color(st.bgn||'#1d2b31');day.lerp(ds,.75*(1-sm(2,16,h))*(1-dk*.5));if(K.weather>1)day.lerp(new T.Color('#9ba5a3'),.55);scene.background=day.lerp(ng,dk)}
 else{HEMI.intensity=nt?.42:md==='solid'?1.5:rend?.95:1.35;HEMI.color.set(nt?'#7f94c4':'#f3f4ff');HEMI.groundColor.set(nt?'#4a4452':'#b9ab8c');SUN.intensity=nt?.55:md==='solid'?1.7:rend?3.1:2.3;SUN.color.set(nt?'#a9bdf0':'#fff0d2');SUN.position.set(...(st.sun||[12,19,14]));FILL.intensity=nt?.1:.55;scene.background=new T.Color(nt?(st.bgn||'#1d2b31'):(st.bg||'#c3cdb6'))}
 PT.forEach((l,i)=>l.intensity=dk*(md==='solid'?0:[16,18,14,14,10,8][i]));const L=st.P.lamp;LAMP.position.set(.1,L.y,0);LAMP.target.position.set(...L.aim);LAMP.angle=L.spread*PI/360;LAMP.intensity=Math.max(90*dk,st.lampOn?60:0);GLOWM.emissiveIntensity=Math.max(.25,1.5*dk,st.lampOn?1.5:0)}
const hs=new T.Scene();const tint=L=>{while(hs.children.length){const m=hs.children.pop();m.geometry.dispose();m.material.dispose()}L.forEach(q=>{const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(q.p,3));hs.add(new T.Mesh(g,new T.MeshBasicMaterial({color:q.c,transparent:true,opacity:q.o,side:T.DoubleSide,depthWrite:false,toneMapped:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-4})))})};
let GK='';const gs=new T.Scene(),GL=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({color:'#1d3b2a',transparent:true,opacity:.2,depthWrite:false,toneMapped:false}));gs.add(GL);GL.matrixAutoUpdate=false;GL.frustumCulled=false;const grid=g=>{const k=[g.n,g.s,g.c,g.y].join();if(k!==GK){GK=k;const p=[];for(let i=-g.n;i<=g.n;i++)p.push(g.c[0]+i*g.s,g.y,g.c[1]-g.n*g.s,g.c[0]+i*g.s,g.y,g.c[1]+g.n*g.s,g.c[0]-g.n*g.s,g.y,g.c[1]+i*g.s,g.c[0]+g.n*g.s,g.y,g.c[1]+i*g.s);GL.geometry.dispose();GL.geometry=new T.BufferGeometry();GL.geometry.setAttribute('position',new T.Float32BufferAttribute(p,3))}GL.matrix.copy(g.m);GL.matrixWorldNeedsUpdate=true};
const VEIL=new T.MeshBasicMaterial({transparent:true,depthTest:false,depthWrite:false,toneMapped:false}),vs=new T.Scene();vs.add(new T.Mesh(new T.PlaneGeometry(2,2),VEIL));
const cam=new T.PerspectiveCamera(28,1,.5,140),ray=new T.Raycaster();
class View{constructor(cv,svg,o={}){this.cv=cv;this.svg=svg;this.cam={az:38,el:26,d:44,t:[1.2,2.9,-.6],...o.cam};this.st={level:1,datum:0,above:true,hid:{},eye:[1,1,1,1],mode:'material',P:DEF(),sel:[],...o.st};this.draw=o.draw||(()=>'');this.o=o;this.w=o.w||0;this.h=o.h||0;this.need=1}
 size(){const w=this.o.w||this.cv.clientWidth||640,h=this.o.h||this.cv.clientHeight||420;this.w=w;this.h=h;return[w,h]}
 aim(){const[w,h]=[this.w,this.h],c=this.cam,a=c.az*PI/180,e=c.el*PI/180;cam.fov=c.fov||28;const k=Math.max(1,(c.fit||1.45)/(w/h));const d=c.d*k;cam.near=c.near||.5;cam.aspect=w/h;cam.position.set(c.t[0]+Math.sin(a)*Math.cos(e)*d,c.t[1]+Math.sin(e)*d,c.t[2]+Math.cos(a)*Math.cos(e)*d);cam.lookAt(...c.t);if(c.sx)cam.setViewOffset(w,h,c.sx*w,(c.sy||0)*h,w,h);else cam.clearViewOffset();cam.updateProjectionMatrix();cam.updateMatrixWorld()}
 p(x,y,z){const v=V3(x,y,z).project(cam);return[(v.x+1)/2*this.w,(1-v.y)/2*this.h]}
 scale(at){const a=this.p(...at),b=V3(...at).add(V3(0,1,0).applyQuaternion(cam.quaternion).setLength(1)).project(cam);return Math.hypot((b.x+1)/2*this.w-a[0],(1-b.y)/2*this.h-a[1])}
 ray(sx,sy){this.aim();ray.setFromCamera(new T.Vector2(sx/this.w*2-1,1-sy/this.h*2),cam);return ray}
 hit(sx,sy,f){const r=this.ray(sx,sy);const h=r.intersectObjects(all.filter(m=>vis(m.userData,this.st)&&m.userData.id&&m.material!==HID&&(!f||f(m.userData))),false);return h[0]?{u:h[0].object.userData,p:h[0].point.toArray()}:null}
 /* does anything built stand between two points? */
 blocked(a,b){const A=V3(...a),d=V3(...b).sub(A),L=d.length();ray.set(A,d.normalize());ray.near=.05;ray.far=L;all.forEach(m=>m.visible=true);const h=ray.intersectObjects(all.filter(m=>m.userData.m!==GLASS&&m.userData.part!=='win'&&m.userData.kind!=='site'),false);ray.near=0;ray.far=Infinity;return h[0]?{id:h[0].object.userData.id,p:h[0].point.toArray()}:null}
 plane(sx,sy,n,o){const r=this.ray(sx,sy).ray,N=V3(...n),d=r.direction.dot(N);if(Math.abs(d)<1e-4)return null;const t=V3(...o).sub(r.origin).dot(N)/d;return r.origin.clone().addScaledVector(r.direction,t).toArray()}
 render(){if(this.o.mute){this.size();this.aim();if(this.svg){this.svg.setAttribute('viewBox',`0 0 ${this.w} ${this.h}`);this.svg.innerHTML=''}return}const r=boot();const[w,h]=this.size();if(!w||!h)return;this.aim();if(r){const pr=this.o.pr||Math.min(2,(typeof devicePixelRatio==='number'?devicePixelRatio:1)),W=Math.min(cfg.max,Math.round(w*pr)),H=Math.round(W*h/w);
  if(W>rw||H>rh){rw=Math.max(W,rw);rh=Math.max(H,rh);r.setSize(rw,rh,false);rtA&&rtA.dispose();rtB&&rtB.dispose();rtA=new T.WebGLRenderTarget(rw,rh);rtB=new T.WebGLRenderTarget(rw,rh)}
  apply(this.st);r.setRenderTarget(null);r.setViewport(0,0,W,H);r.setScissor(0,0,W,H);r.setScissorTest(true);r.render(scene,cam);if(this.st.focus)this.front(r,W,H);
  const S=this.st.sel||[];if(S.length&&this.st.line!==0){const is=u=>S.some(s=>typeof s==='string'?u.id===s:s.id===u.id&&s.i===u.i),sm=scene.background,ss=r.shadowMap.enabled;scene.background=new T.Color('#000');const tm=r.toneMapping;r.toneMapping=T.NoToneMapping;const keep=all.map(m=>[m.material,m.visible]);
   const pass=(rt,occ)=>{all.forEach(m=>{const u=m.userData,s=is(u),v=vis(u,this.st);m.visible=!!v&&(s||(occ&&u.m!==GLASS));m.material=s?SILM:BLK});rt.viewport.set(0,0,W,H);rt.scissor.set(0,0,W,H);rt.scissorTest=true;r.setRenderTarget(rt);r.shadowMap.autoUpdate=false;r.render(scene,cam)};pass(rtA,0);pass(rtB,1);all.forEach((m,i)=>{[m.material,m.visible]=keep[i]});scene.background=sm;r.toneMapping=tm;r.shadowMap.autoUpdate=true;r.setRenderTarget(null);
   const q=quad.material.uniforms;q.a.value=rtA.texture;q.b.value=rtB.texture;q.px.value.set(1/rw,1/rh);q.sc.value.set(W/rw,H/rh);q.w.value=pr*(this.st.lw||1)*W/(w*pr);q.op.value=this.st.lo??1;q.hid.value=this.st.lh??.4;q.col.value.set(this.st.pick||cfg.pick).convertLinearToSRGB();q.fil.value=this.st.fil||0;r.setViewport(0,0,W,H);r.setScissor(0,0,W,H);r.autoClear=false;r.render(qs,qc);r.autoClear=true}
  if(cfg.present)cfg.present(this,r,W,H,rw,rh);else{const c=this.cv;if(c.width!==W||c.height!==H){c.width=W;c.height=H}c.getContext('2d').drawImage(r.domElement,0,rh-H,W,H,0,0,W,H)}}
  if(this.svg){this.svg.setAttribute('viewBox',`0 0 ${w} ${h}`);this.svg.innerHTML=this.draw(this)||''}}
 /* the thing being shaped, drawn over a quieted World */
 front(r,W,H){const st=this.st,keep=all.map(m=>m.visible),bg=scene.background,sh=SUN.castShadow,si=SUN.intensity,hi=HEMI.intensity,sp=SUN.position.clone();if(!st.bare&&st.veil){VEIL.color.set(st.veilc||'#dfe2d3');VEIL.opacity=st.veil;r.autoClear=false;r.render(vs,qc);r.autoClear=true}
  all.forEach(m=>{m.visible=!!m.visible&&m.material!==HID&&st.focus(m.userData)});scene.background=null;SUN.castShadow=false;if(st.work!==false){SUN.intensity=1.9;HEMI.intensity=1.35;const a=this.cam.az*PI/180+.7;SUN.position.set(Math.sin(a)*18,20,Math.cos(a)*18)}r.autoClear=false;r.clearDepth();if(st.grid){grid(st.grid);r.render(gs,cam)}r.render(scene,cam);if(st.hi&&st.hi.length){tint(st.hi);r.render(hs,cam)}r.autoClear=true;all.forEach((m,i)=>m.visible=keep[i]);scene.background=bg;SUN.castShadow=sh;SUN.intensity=si;HEMI.intensity=hi;SUN.position.copy(sp)}
 ask(){if(this._q)return;this._q=1;(typeof requestAnimationFrame==='function'?requestAnimationFrame:setTimeout)(()=>{this._q=0;this.render()})}}
return{k:{build:P=>build(P),put,part,wall,ring,box,cyl,plate,setCur:o=>{cur=o},HOOK,DYN,STOOL,forget:id=>{delete PIV[id]},drop:G=>{G.traverse(o=>{if(o.isMesh){o.geometry.dispose();const i=all.indexOf(o);if(i>=0)all.splice(i,1)}});scene.remove(G)}},bounds,offset,LV,FIN,WALL,ART,DR,DEF,View,view:(c,s,o)=>new View(c,s,o),cfg,mat,smooth,roofShape,scene,all,vis,V3,boot,parts}})();
if(typeof module!=='undefined')module.exports=WD;
