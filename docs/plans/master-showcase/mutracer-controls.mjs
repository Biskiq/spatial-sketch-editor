// Independent arithmetic. Optional --bvh reads the pinned upstream CPU builder without installing it.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
const {abs, hypot, sin, cos, sqrt, PI} = Math;
const close=(a,b,t=1e-10)=>assert.ok(abs(a-b)<t, a+' vs '+b);
const sum=a=>a.reduce((x,y)=>x+y,0);
const table={};
function record(key,x){table[key]=Number(x.toPrecision(10));}

// Vertical parallel rays meet a sinusoidal water boundary. Compare isolating
// inverse connections with the push-forward to a finite strip of the bed.
function pool(slope,period=.03) {
  const n=1.333, k=2*PI/period, half=.06, target=period === .03 ? .00025 : .00005;
  function surface(x){
    const h=.16+slope*cos(k*x)/k, m=-slope*sin(k*x), l=hypot(x,h);
    const g=x+h*m;
    const C=m-n*g/l;
    const dm=-slope*k*cos(k*x);
    const J=dm-n*((1+m*m+h*dm)/l-g*g/(l*l*l));
    // Tangential component along (1,m) conserved by refraction.
    const t=-m/(n*hypot(1,m)), c=sqrt(1-t*t);
    const y=x+h*(t+c*m)/(c-t*m);
    return {C,J,y};
  }
  function strip(N) {
    let hits=0;
    for(let i=0;i<N;i++) hits+=Number(abs(surface(half*(2*(i+.5)/N-1)).y)<target);
    return half*hits/(N*target);
  }
  const roots=[];
  const N=16384;
  for(let i=0;i<N;i++) {
    let a=half*(2*i/N-1), b=half*(2*(i+1)/N-1);
    if(surface(a).C===0) roots.push(a);
    if(surface(a).C*surface(b).C>=0) continue;
    for(let j=0;j<48;j++){
      const mid=(a+b)/2;
      if(surface(a).C*surface(mid).C>0)a=mid;else b=mid;
    }
    roots.push((a+b)/2);
  }
  const densities=roots.map(x=>{
    const {C,J,y}=surface(x);
    close(C,0);close(y,0);
    const d=1e-8;
    close((surface(x+d).C-surface(x-d).C)/(2*d),J,1e-7);
    return 2*d/abs(surface(x+d).y-surface(x-d).y);
  });
  // Uniform horizontal starts, bounded monotone Newton. A separate model of
  // basin probabilities, distinct from any renderer's triangle distribution.
  const counts=roots.map(()=>0);
  for(let i=0;i<N;i++){
    let x=half*(2*(i+.5)/N-1);
    for(let step=0;step<20;step++){
      const {C,J}=surface(x);
      if(abs(C)<1e-10||abs(J)<1e-10)break;
      let scale=1;
      while(scale>1/256){
        const next=x-scale*C/J;
        if(abs(next)<=half&&abs(surface(next).C)<abs(C)){x=next;break;}
        scale/=2;
      }
      if(scale<=1/256)break;
    }
    const id=roots.findIndex(r=>abs(r-x)<1e-8);
    if(id>=0)counts[id]++;
  }
  const retained=tries=>sum(counts.map((v,i)=>densities[i]*(1-(1-v/N)**tries)))/sum(densities);
  const steps=period===.03 ? 1<<20 : 1<<23;
  const fine=strip(steps);
  close(fine,strip(steps/2),.004);
  if(slope===0){close(sum(densities),1);close(fine,1,.001);}
  else {
    assert.ok(roots.length>1 && retained(4)<retained(64));
    assert.equal(roots.length,period===.03?3:11);
    close(sum(densities),fine,.001);
    record('water roots '+period,roots.length);
    record('strip concentration '+period,fine);
    record('point concentration '+period,sum(densities));
    record('four random starts retained '+period,retained(4));
    record('SMS cap 64 retained '+period,retained(64));
  }
}
pool(0);pool(.35);pool(.35,.005);
record('SMS cap 64 lost for p=.005',.995**64);

// Exact enumeration of two light choices. The expensive visibility query is
// evaluated once. Omit the reservoir correction as the adverse control.
{
  const p=[.8,.2], value=[2,1], visible=[0,1], bsdf=[.3,.7];
  const M=2;
  const w=p.map((a,i)=>M*a/(M*a+bsdf[i]));
  const light=value.map((x,i)=>x*w[i]*visible[i]);
  const continuation=sum(value.map((x,i)=>x*(1-w[i])*visible[i]));
  let mean=0, bad=0;
  for(let a=0;a<2;a++) for(let b=0;b<2;b++){
    const ids=[a,b], mass=ids.map(i=>value[i]/p[i]), total=sum(mass);
    for(const i of ids){
      const prob=p[a]*p[b]*value[i]/p[i]/total;
      mean+=prob*total/M*light[i]/value[i];
      bad+=prob*light[i]/p[i];
    }
  }
  close(mean+continuation,1);
  record('uncorrected reservoir plus BSDF',bad+continuation);
  // Finite disk near a straight receiver edge, constant incident density.
  const u=.25;
  const fraction=1-(Math.acos(u)-u*sqrt(1-u*u))/PI;
  record('unclipped kernel near edge',fraction);
  record('two parallel sheets d=r/4',1+(1-u*u));
  // Noise of the sum includes covariance, even when a component looks stable.
  const a=[0,1,2,3], b=[0,0,0,20];
  function variance(x){return sum(x.map(y=>(y-sum(x)/x.length)**2))/(x.length-1);}
  const ratio=variance(a.map((v,i)=>v+b[i]))/variance(a);
  close(ratio,73);
  record('joint variance / path variance',ratio);
}

// One symmetric, separable loss-complement lobe in projected solid angle.
// Its exit integral must equal exactly the missing directional fraction.
{
  const deficit=u=>.03+.27*(1-u)**2;
  const avg=.03+.27/6;
  const N=4096;
  const integrate=f=>sum(Array.from({length:N},(_,i)=>{const u=(i+.5)/N;return 2*u*f(u)/N;}));
  const u=.15;
  close(1-deficit(u)+integrate(v=>deficit(u)*deficit(v)/avg),1,1e-8);
  record('wrong additive lobe over unit base',1+deficit(u));
  const encode=x=>x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055;
  record('linear half encoded',encode(.5));
  record('half encoded decoded',((.5+.055)/1.055)**2.4);
  record('4K 64 bytes per pixel MiB',3840*2160*64/2**20);
  record('1M 28-byte photons MiB',2**20*28/2**20);
}
// Plane mirror at z=0. Receiver (0,0,a), light (x,y,b).
// Image method is independent of the surface chart and Newton step.
{
  const a=.7, b=1.3, x=.91, y=-.42, t=a/(a+b);
  const px=t*x, py=t*y, ri=hypot(px,py,a), ro=hypot(x-px,y-py,b);
  // Symmetric 2 x 2 matrix (I - v v^T) / r restricted to the tangent plane.
  const projection=(dx,dy,r)=>[(1-(dx/r)**2)/r,-dx*dy/r**3,(1-(dy/r)**2)/r];
  const B=projection(x-px,y-py,ro);
  const J=projection(-px,-py,ri).map((v,k)=>-v-B[k]);
  const det=([u,v,w])=>u*w-v*v;
  const image=(a+b)/hypot(x,y,a+b)**3;
  for(const [du,dv] of [[1,1],[.002,9],[-3,.07]]){
    const chartDet=J[0]*du*J[2]*dv-J[1]*dv*J[1]*du;
    const solidAngle=abs(a*du*dv*det(B)/(ri**3*chartDet));
    close(solidAngle,image);
  }
  record('mirror solid angle per area',image);
}

// Plan seeds in metres (east, north). Signed image order is preserved
// under yaw for visible centres. These are not full framing tests.
{
  const B=[3.26,6.54], E=[-4.72,2.48];
  const action=[1.25,2.65], mark=[1.90,3.42], stool=[2.55,3.97];
  const rightB=([x,n])=>(x-B[0])/(B[1]-n);
  const rightE=([x,n])=>(E[1]-n)/(x-E[0]);
  const ordered=([a,b,c])=>assert.ok(a<b&&b<c);
  ordered([action,mark,stool].map(rightB));
  ordered([stool,mark,action].map(rightE));
  const intercept=(n,[x,y])=>n+(y-n)*(-E[0])/(x-E[0]);
  for(const p of [action,mark,stool]){
    const n=intercept(E[1],p);
    assert.ok(n>1.2&&n<4.4);
    assert.ok(1.22*p[0]/(p[0]-E[0])>.22);
  }
  const chord=2*sqrt(1.6**2-(2.65-2.2)**2);
  assert.ok(chord>3 && chord<3.2);
  record('arch chord at transom',chord);
  const ray=intercept(6.30,[3.05,4.30]);
  assert.ok(ray>4.4);
  record('north arcade sight at jamb',ray);
  const margin=.2-hypot(.11,.11)-.028;
  assert.ok(margin>0 && hypot(.145,.125)+.028>.2);
  record('seat radial clearance m',margin);
}
console.table(table);

if(process.argv[2]==='--bvh'){
  const {execFileSync}=await import('node:child_process');
  const {pathToFileURL}=await import('node:url');
  const {resolve}=await import('node:path');
  const cwd=resolve(process.argv[3]);
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
  const file='src/renderer/binnedSahBvh.ts';
  assert.equal(git('rev-parse','HEAD'),'5c8b44ca349bd5b2978eef6d99696a3056f935b3');
  assert.equal(git('hash-object',file),git('rev-parse','HEAD:'+file));
  const {buildBinnedSahBvh}=await import(pathToFileURL(resolve(cwd,file)).href);
  // 8192 nonuniform upright bounds. Count visits to a plane of parallel
  // sightlines. Verify the entire hit list against exhaustive testing.
  const n=8192, boxes=new Float32Array(6*n);
  for(let i=0;i<n;i++){
    const x=(i%128)*.06+.03*sin(i*11), y=Math.floor(i/128)*.08;
    const z=(i%7)*.16;
    boxes.set([x,y,z,x+.025+(i%17===0?.4:0),y+.055,z+.06],6*i);
  }
  const rays=Array.from({length:1024},(_,i)=>[(i%32+.37)*.24,(Math.floor(i/32)+.19)*.16]);
  const hit=(a,j,[x,y])=>x>=a[6*j]&&x<=a[6*j+3]&&y>=a[6*j+1]&&y<=a[6*j+4];
  const truth=rays.map(r=>{
    const ids=[];
    for(let j=0;j<n;j++)if(hit(boxes,j,r))ids.push(j);
    return ids;
  });
  const samples={8:[],64:[]};
  for(let i=0;i<14;i++)for(const bins of (i%2?[64,8]:[8,64])){
    const t=performance.now(), tree=buildBinnedSahBvh(boxes,n,bins);
    if(i>=2)samples[bins].push(performance.now()-t);
    if(i!==13)continue;
    let visits=0, primitives=0;
    for(const [i,r] of rays.entries()){
      const stack=[0], ids=[];
      while(stack.length){
        const j=stack.pop();
        visits++;
        if(!hit(tree.bounds,j,r))continue;
        const start=tree.leftFirst[j], count=tree.primCount[j];
        if(count===0)stack.push(start,start+1);
        for(let h=start;h<start+count;h++){
          const id=tree.primIndices[h];
          primitives++;
          if(hit(boxes,id,r))ids.push(id);
        }
      }
      assert.deepEqual(ids.sort((a,b)=>a-b),truth[i]);
    }
    const times=samples[bins].sort((a,b)=>a-b);
    console.log({bins,nodes:tree.nodeCount,visits,primitives,ms:times,median:(times[5]+times[6])/2});
  }
}
