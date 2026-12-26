// Metres. Two independent 2D controls, no production rendering dependencies.
const assert=require('node:assert/strict');
const {PI,cos,sin,atan,abs,hypot,sqrt,tan}=Math;
// N19, revolve a moulding through half a turn in the wall plane.
// x is radius, y is local depth, in mm here only.
const edge=[[0,0],[0,20],[9,20],[9,26],[18,26],[22,32],[36,32],[42,23],[73,23],[73,16],[85,16],[85,0]];
const R=2200;
function profileTest(n){
 let twiceArea=0,moment=0;
 let rings=Array.from({length:n+1},(_,i)=>edge.map(([x,y])=>[
  -(R+x)*cos(i*PI/n),(R+x)*sin(i*PI/n),y]));
 // Check every side by the tetrahedral sum. End faces lie in y=0.
 const det=([a,b,c],[d,e,f],[g,h,i])=>a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
 let volume=0;
 edge.forEach(([x,y],j)=>{
  let k=(j+1)%edge.length,[u,v]=edge[k];
  twiceArea+=x*v-u*y;
  moment+=(x+u)*(x*v-u*y);
  for(let i=0;i<n;i++){
   let a=rings[i][j],b=rings[i][k],c=rings[i+1][k],d=rings[i+1][j];
   volume+=(det(a,b,c)+det(a,c,d))/6;
   assert(abs(hypot(...a.map((x,l)=>x-b[l]))-hypot(u-x,v-y))<1e-8);
  }
 });
 const exact=PI*abs(R*twiceArea/2+moment/6);
 const error=1-abs(volume)/exact;
 assert(abs(error-(1-n*sin(PI/n)/PI))<1e-10);
 console.log(n,'chords, exact litres',exact/1e6,'volume loss %',100*error);
}
[16,56,112].forEach(profileTest);
// J transverse cut, Z=18.25. Sweep the east sunlight elevation.
// Compare light through an 8 mm clear sheet with vertical rainfall.
// Direct beam only. No absorption, multiple panes, canopy GI or weather engine.
function hit(x,y,a,open){
 const slope=tan(a*PI/180);
 const side=y+(26-x)*slope;
 const roof=side>=2.75;
 let u=roof?(5.15+23*.8-y+x*slope)/(slope+.8):26;
 const blocked=roof ? u>25.94||u<23.06 : side<.60||side>2.69;
 const hole=roof&&open&&u>23.06&&u<24.5;
 const c=cos(a*PI/180-(roof?atan(1/.8):0));
 const n=1.51, t=sqrt(1-(1-c*c)/n**2);
 const fresnel=(((c-n*t)/(c+n*t))**2+((n*c-t)/(n*c+t))**2)/2;
 return {u,flux:blocked?0:hole?1:(1-fresnel)**2,rain:open&&x>23.06&&x<24.5};
}
for(let a of [15,30,45,60,75,80]){
 const shut=hit(23.5,0,a,false),open=hit(23.5,0,a,true);
 console.log(a,'entry X',shut.u.toFixed(3),'direct fractions',shut.flux.toFixed(3),open.flux.toFixed(3),'wet',open.rain);
 assert(!shut.rain&&open.rain);
}
assert(hit(23.5,0,15,true).flux<1 && hit(23.5,0,80,true).flux===1);
assert(hit(25,.94,60,true).rain===false);
// Independent ground section. Inserting a high point causes a reverse fall.
const falls=p=>p.slice(1).map(([z,y],i)=>(p[i][1]-y)/(z-p[i][0]));
const grade=[[10.2,0],[18,-.06],[25,-.12]];
const fail=[...grade.slice(0,2),[22,-.045],grade[2]];
assert(falls(grade).every(f=>f>0)&&falls(fail).some(f=>f<0));
console.log('Court %',falls(grade).map(f=>100*f),'reverse %',falls(fail)[1]*100);
