// Isolated dimension and interaction studies. No application imports or writes.
const trials = (() => {
const { PI, cos, sin, sqrt, floor, ceil, abs, min, max, round } = Math;
const ink='#223f39', brass='#af6638', brick='#a34734', sky='#b8d3cc', linen='#f4eddf', gold='#e2b466';
const rect=(x,y,w,h,c,edge='none')=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}" stroke="${edge}"/>`;
const path=(pts,c=ink,w=2,f='none')=>`<polyline points="${pts.join(' ')}" stroke="${c}" stroke-width="${w}" fill="${f}" stroke-linejoin="round"/>`;
const dot=(x,y,r,c)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`;
const label=(x,y,t,c=ink,size=16)=>`<text x="${x}" y="${y}" font-size="${size}" fill="${c}">${t}</text>`;
const times=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('');
const paper=(title,body,stamp)=>`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500" viewBox="0 0 900 500" font-family="Helvetica,Arial,sans-serif" role="img"><title>${title}</title>${rect(0,0,900,500,'#fbf7ee')}${label(36,42,title,ink,22)}${body}${path([[36,438],[864,438]],'#cabc9e',1)}${label(36,472,stamp,ink,17)}</svg>`;
// Hash an address, independent of traversal order.
function rand(k) {
 let x=Math.imul(k+67,0x45d9f3b);
 x=Math.imul(x^(x>>>16),0x45d9f3b);
 return ((x^(x>>>16))>>>0)/4294967296;
}
function sweep([r,n]) {
 const err=r*(1-cos(PI/(2*n))), want=ceil(PI/(2*Math.acos(1-1/r)));
 const p=(i,d=0)=>[282-(r+d)*.092*cos(i*PI/n),320-(r+d)*.092*sin(i*PI/n)];
 const line=d=>Array.from({length:n+1},(_,i)=>p(i,d));
 let s=path([...line(0),[p(n)[0],407],[p(0)[0],407],p(0)],ink,1,sky);
 for(let j=1;j<6;j++){
  const x=(2*j/6-1)*r;
  s+=path([[282+x*.092,407],[282+x*.092,320-.092*sqrt(r*r-x*x)]],ink,j===3?4:2);
 }
 s+=path([[p(0)[0],320],[p(n)[0],320]])+path(line(0),ink,6)+path(line(85),brass,6);
 for(let j of [0,n])s+=path([p(j,85),[p(j,85)[0],407]],brass,6);
 s+=label(560,113,'N19   /   Section through ring',brass)+label(560,158,'85 mm face    ·    32 mm proud');
 const profile=[[0,0],[0,20],[9,20],[9,26],[18,26],[22,32],[36,32],[42,23],[73,23],[73,16],[85,16],[85,0],[0,0]];
 s+=path(profile.map(([x,y])=>[564+x*3.1,286-y*3.1]),ink,2,'#dba16c');
 s+=label(560,339,'Crown    +'+(2350+r)+' mm',r+2350>4550?brick:ink,19);
 s+=label(560,379,'≤ 1 mm inner sag needs '+want+' spans');
 return {s,err,want,ok:r+2350<=4550&&err<=1,stamp:`${n} chords   /   inner error ${err.toFixed(2)} mm   /   true inner arc ${round(PI*r)} mm   /   keep the section fixed`};
}
function stair([h,count]){
 const m=count/2,going=3640/(m-1),rise=h/count, bars=ceil(going/99);
 const y=a=>400-a*.057,x=a=>72+a*.057;
 let s=rect(x(3640),y(h/2),1310*.057,11,ink);
 for(let j=0;j<2;j++){
  let steps=[],grip=[];
  for(let i=0;i<m;i++){
   let a=x(j?3640-i*going:i*going),z=h/2*j+i*rise;
   steps.push([a,y(z)],[a,y(z+rise)]);grip.push([a,y(z+rise+960)]);
   if(i<m-1)for(let b=0;b<bars;b++){
    let u=a+(j?-1:1)*b*going*.057/bars;
    s+=path([[u,y(z+rise)],[u,y(z+rise+960+rise*b/bars)]],ink,1);
   }
  }
  s+=path(steps,ink,3)+path(grip,brass,4);
 }
 s+=rect(36,y(h),36,20,ink)+rect(36,400,365,8,ink)+label(398,y(h/2)+7,'+'+h/2);
 s+=label(516,112,'N07   /   Fit between landings',brass);
 for(let [i,t] of ['Rise     '+rise.toFixed(2)+' mm','Going     '+going.toFixed(2)+' mm','Bars per going     '+bars,'Pitch     '+(going/bars).toFixed(1)+' mm'].entries())s+=label(516,160+i*42,t,ink,20);
 s+=label(516,364,'2 × 3640 run    ·    1310 landing');
 const ok=rise>=160&&rise<=190&&going>=260&&going<=310;
 return {s,going,rise,bars,ok,stamp:`${count} rises   /   ${count-2} goings   /   ${(count-2)*bars} field stations on one side   /   check ends separately`};
}
function floorFit([span,phase]){
 const pitch=200, margin=50, clear=span-margin*2;
 // phase 0 centres a joint, 1 centres a tile. Measure module ends at border.
 const half=clear/2, first=(half+phase*pitch/2)%pitch||pitch;
 const cuts=[0];for(let x=first;x<clear;x+=pitch)cuts.push(x);cuts.push(clear);
 const scale=720/span;
 let s=rect(70,100,720,300,'#613832')+rect(70+50*scale,120,clear*scale,260,'#e3d5bd');
 let small=0;
 for(let i=1;i<cuts.length;i++){
  let w=cuts[i]-cuts[i-1],bad=w<65;
  if(bad)small++;
  for(let j=0;j<4;j++)s+=rect(70+(50+cuts[i-1]+2.5)*scale,121.5+65*j,max(0,w-5)*scale,62,bad?gold:['#aa5942','#a0533e','#b46a52'][floor(rand(i+22*j)*3)]);
 }
 s+=path([[430,80],[430,419]],ink,1)+label(449,83,phase?'Tile centre':'Joint centre');
 return {s,first,small,cuts,ok:!small,stamp:`200 module   /   5 joint   /   ${first} mm end modules   /   ${small*4} slivers below 65 mm   /   depth schematic`};
}
function shelf([span,width]){
 const bays=floor((span+20)/860), waste=span-max(0,860*bays-20);
 let s='',books=0,lost=0;
 const bookcase=(x,top,k,ghost)=>{
  let q=.145;
  let t=rect(x,top,840*q,2370*q,ghost?'#e6d7c8':'#6c4231');
  for(let row=0;row<6;row++){
   let base=top+q*(2370-110-row*365),pos=18;
   t+=rect(x+18*q,base-341*q,804*q,341*q,ghost?'#fff5ec':'#382a28');
   for(let i=0;i<16;i++){
    const id=k*1000+row*20+i;
    const special=id===2044;
    const w=special?width:30+floor(rand(id)*18);
    const h=213+rand(id+4000)*113;
    if(!ghost)books++;
    if(ghost&&special)lost++;
    if(!ghost||special)t+=rect(x+q*pos,base-h*q,(w-2)*q,h*q,special?gold:['#748983','#b07253','#9d9b6e','#e0bf89','#8c4240'][floor(rand(id+100)*5)]);
    pos+=w+3;
   }
   if(pos>822&&!ghost)lost++;
  }
  return t;
 };
 for(let k=0;k<max(bays,3);k++)s+=bookcase(45+125*k,70,k,k>=bays);
 s+=label(588,110,'13   /   Library · west run',brass)+label(588,165,books+' volumes',ink,25)+label(588,205,bays+' cases  ·  '+waste+' mm remaining');
 s+=label(588,270,'Hold the yellow folio')+label(588,296,'Case 3   /   shelf 3   /   slot 5')+label(588,365,lost?'Resolve before fitting':'All occupied rows fit',lost?brick:ink);
 return {s,books,bays,waste,lost,ok:lost===0,stamp:'840 cases   /   20 between   /   pale bays retire   /   retain exceptions or relocate before committing'};
}
function plants([edge,space]){
 let all=[],a=[],kept=[],tests=0,naive=0,grid=new Map();
 for(let i=0;i<700;i++){
  const x=rand(2*i)*4750,z=rand(2*i+1)*4540;
  if(x<edge||x>4600||z<150||z>4390||Math.hypot(max(0,abs(x-2375)-1675),max(0,abs(z-2270)-1570))>550)continue;
  all.push([x,z,i]);
 }
 for(let [x,z,i] of all){
  const hit=([u,v])=>(x-u)**2+(z-v)**2<space**2;
  if(!a.some(p=>{naive++;return hit(p)}))a.push([x,z,i]);
  const u=floor(x/space),v=floor(z/space);
  let block=false;
  for(let m=u-1;m<=u+1;m++)for(let n=v-1;n<=v+1;n++)
   if(grid.get(m+','+n)?.some(p=>{tests++;return hit(p)}))block=true;
  if(!block){
   const key=u+','+v;
   if(!grid.has(key))grid.set(key,[]);
   grid.get(key).push([x,z,i]);kept.push([x,z,i]);
  }
 }
 let s=`<rect x="48" y="70" rx="53" width="356.25" height="340.5" fill="#d7caac"/>`;
 s+=rect(48,70,edge*.075,341,'#fbf7ee');
 for(let [x,z,i] of kept){
  let X=48+x*.075,Y=70+z*.075;
  s+=dot(X,Y,space*.038,['#3d6952','#728558','#a8ac72'][i%3])+dot(X,Y,3,i%4?linen:gold);
 }
 s+=label(470,123,'23   /   Pear court · south-west',brass)+label(470,181,kept.length+' rooted centres',ink,26);
 s+=label(470,238,naive+' distance tests in order')+label(470,273,tests+' in neighbouring cells');
 s+=label(470,333,'700 candidates   /   fixed addresses')+label(470,366,'4.75 × 4.54 m   ·   700 radius');
 return {s,tests,naive,kept,ok:JSON.stringify(a)===JSON.stringify(kept),stamp:`${edge} mm west exclusion   /   minimum ${space} mm   /   compare accepted identities after an edit`};
}
function table([dx,width,depth]){
 // Top contacts in millimetres. Circles for plates, rectangular tray footprint.
 const sx=.40, X=x=>447+sx*x, Z=z=>243+sx*z*.78;
 const inside=(x,z)=>(x/920)**2+(z/560)**2<=1;
 let s=`<ellipse cx="447" cy="243" rx="368" ry="174.72" fill="#c49461" stroke="#633e2b"/>`;
 const plates=[[0,-322],[0,322]];
 for(let [x,z] of plates){
  s+=`<ellipse cx="${X(x)}" cy="${Z(z)}" rx="48" ry="37.44" fill="#fff4de" stroke="#405e55" stroke-width="3"/>`;
  s+=rect(X(x+155),Z(z-104),7,65,ink)+rect(X(x-178),Z(z-104),8,65,ink);
 }
 const corners=[-1,1].flatMap(i=>[-1,1].map(j=>[dx+i*width/2,j*depth/2]));
 const out=corners.filter(p=>!inside(...p)).length;
 const clash=Math.hypot(max(0,abs(dx)-width/2),322-depth/2)<120;
 s+=rect(X(dx-width/2),Z(-depth/2),width*sx,depth*sx*.78,ink);
 const objects=[[-103,-49,48],[20,65,45],[102,-48,55]];
 let misses=0;
 for(let [x,z,r] of objects){
  const bad=abs(x)+r>width/2-12||abs(z)+r>depth/2-12;
  if(bad)misses++;
  s+=dot(X(dx+x),Z(z),sx*r,bad?brick:linen)+dot(X(dx+x),Z(z),sx*r*.68,x===102?gold:'#815335');
 }
 for(let [x,z] of corners)s+=dot(X(x),Z(z),5,inside(x,z)?sky:brick);
 s+=label(46,94,'09   /   Oval 1840 × 1120',brass);
 return {s,out,misses,ok:!(misses||out||clash),stamp:`${out} corners off table   /   ${misses} vessels off tray   /   ${clash?'plate conflict':'plates clear'}   /   test the support chain before moving`};
}
function weather([day,rain,open,phase]){
 const leaf=max(0,min(1,(day-85)/55,(315-day)/61));
 const tilt=phase/100, gust=sin(tilt*PI*2)*rain/100;
 let s=rect(39,74,822,317,'#dae6dc');
 const wet=rain*open/100, t=.86, soil=t*(1-.68*leaf)+open/100*(1-t)*(1-.68*leaf);
 const ventY=103-30*open/100;
 s+=rect(39,360,822,56,'#7b9e96')+rect(39,328,822,32,'#937258');
 s+=path([[82,327],[82,176],[226,103],[370,176],[370,327]],ink,5,'#c4dcd6');
 s+=path([[226,103],[303,ventY+38]],brass,6);
 // Fixed fork with swaying tips. Light and precipitation have different masks.
 for(let i=0;i<8;i++)s+=rect(94+35*i,321,32,7,i>=4&&i<6&&wet>0?'#543e31':'#aa8565');
 const tree=(x,y,k)=>{
  let f=path([[x,y],[x-12*k,y-60*k],[x+2*k,y-114*k]],'#68422e',8*k);
  for(let i=0;i<9;i++){
   let u=x+((i-4)*22+gust*8)*k,v=y-(125+rand(i)*74)*k;
   f+=path([[x-6*k,y-85*k],[u,v]],'#68422e',2*k);
   for(let j=0;j<7;j++){
    let c=day<127&&j%2?'#fff7de':day>255?'#aa672c':'#577b4d';
    f+=dot(u+25*k*cos(j),v+25*k*sin(j),19*leaf*k,c);
    if(day>=223&&day<=268&&j===3)f+=dot(u,v,6*k,gold);
   }
  }
  return f;
 };
 s+=tree(217,320,.64)+tree(626,329,1.01);
 s+=path([[184,255],[208,255]],brass,4);
 for(let i=0;i<220;i++){
  const x=45+rand(i+100)*805,y=74+((rand(i+200)+tilt*2)%1)*250;
  if(rand(i+500)*100>=rain)continue;
  if(x>=82&&x<=370&&y>103+abs(226-x)/2&&!(x>227&&x<227+77*open/100))continue;
  s+=path([[x,y],[x,y+8]],'#547476',1.4);
 }
 // A single theoretical drop released at phase zero, time in seconds.
 const impact=sqrt(2*.187/9.81), dt=tilt-impact;
 s+=path([[510,337],[547,337]],brass,6);
 if(dt<0)s+=dot(546,338+22*(tilt/impact)**2,4,ink);
 for(let i=0;i<18;i++){
  const z=i*3, d=dt>0?sin(PI*6*(dt-z/63))*max(0,1-abs(dt-z/63)*6)*9:0;
  const shift=d+rain*.04*sin(i+tilt*PI*2);
  for(let x of [82,370,624])s+=rect(x+shift,361+z,5,3,ink);
 }
 if(dt>0)s+=`<ellipse cx="546" cy="361" rx="${dt*134}" ry="${dt*57}" stroke="#faf7df" stroke-width="2" opacity="${1-dt}" fill="none"/>`;
 s+=label(392,92,'Day '+day+' · '+round(leaf*100)+'% leaf',ink);
 return {s,wet,soil,leaf,impact,dt,ok:true,stamp:`Vent rain index ${round(wet)}%   /   patch light index ${round(soil*100)}%   /   ${round(tilt*1000)} ms   /   ${dt<0?'falling':'ring'}   ·   illustrative`};
}
const scenes=[
 ['Arch','N19    /    Follow the half round',sweep,[['Radius · mm',1700,2400,10,2200],['Chord count',8,96,1,56]],'Fit a curved lining. Compare a coarse chord chain, then raise the crown into the cornice.','Keep the original crown and reduce inner sag to 1 mm or less.'],
 ['Stair','N07    /    A stair held at both ends',stair,[['Floor height · mm',4400,5500,50,5000],['Rises',24,32,2,28]],'Change floor height. Keep the landing depth and flight run. Watch the bar count change.','Study range exceeded. Inspect the rise and going before checking headroom.'],
 ['Clay','C1    /    Start from the threshold',floorFit,[['Width · mm',1550,2800,10,2140],['Centre on tile',0,1,1,1]],'Keep the half borders and the two hundred module. Swap the set-out to rescue a thin cut.','Sliver at the border. Change phase or revisit the border width.'],
 ['Tray','H1    /    A place for the coffee',table,[['Move along top · mm',-700,700,10,340],['Tray width · mm',270,540,10,420],['Tray depth · mm',180,440,10,280]],'Move a tray and its three contents together. Substitute a smaller tray and check each child.','Resolve the marked contacts or cancel the entire move.'],
 ['Library','H4    /    Keep the marked book',shelf,[['Wall span · mm',1800,3500,10,2560],['Folio width · mm',40,300,10,60]],'Reduce the span. Ghosts show retiring cases. The marked volume must keep a home.','Relocate the folio or resolve an overfilled row. No partial change.'],
 ['Bed','H6    /    Give the path some air',plants,[['West setback · mm',150,1300,10,150],['Spacing · mm',190,580,10,330]],'Bring the bed back from the gravel. Compare the same candidates in two searches.','The two searches disagree on an address.'],
 ['Rain','H7    /    Rain through the vent',weather,[['Day of year',1,365,1,171],['Rain index',0,100,1,74],['Open fraction · %',0,100,1,60],['Drop · hundredths',0,100,1,61]],'Close the vent. Keep the light. Scrub back across impact, then remove the leaves in winter.','']
];
function draw(i,values) {
 const [,title,calc]=scenes[i], result=calc(values);
 return {...result,svg:paper(title,result.s,result.stamp)};
}
return {scenes,draw,defaults:i=>scenes[i][3].map(a=>a[4])};
})();
if(typeof module!=='undefined')module.exports=trials;
