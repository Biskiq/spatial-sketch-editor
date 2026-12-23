// Independent scalar comparison of compensation shapes, unit Fresnel Smith GGX.
// No Three.js or app imports. Run with Node. Roughness here is slope alpha.
import assert from 'node:assert/strict';

function single(alpha, mu, v) {
  // Integrate the height-correlated single event over azimuth at exit cosine v.
  const a2=alpha*alpha, k=(1-a2)*(mu+v)**2;
  const a=2*(1+mu*v)-k, b2=4*(1-mu*mu)*(1-v*v), h=Math.sqrt(a*a-b2);
  const root=x=>Math.sqrt(a2+(1-a2)*x*x);
  return a2*v*(1+2*k/h+k*k*a/h**3)/(mu*root(v)+v*root(mu));
}

function integrate(f, lo, hi, n) {
  let sum=0;
  for(let i=0;i<n;i++) sum+=f(lo+(i+.5)*(hi-lo)/n);
  return sum*(hi-lo)/n;
}

function compare(alpha, mu, cut, n) {
  const mass=(x,lo)=>integrate(v=>single(alpha,x,v),lo,1,n);
  const deficit=v=>2*v*(1-mass(v,0));
  const R=mass(mu,0), A=mass(mu,cut);
  return {R,A, diffuse:A+(1-R)*(1-cut*cut), scaled:A/R,
    paired:A+(1-R)*integrate(deficit,cut,1,n)/integrate(deficit,0,1,n)};
}

function walk(alpha, mu, count, seed, collect) {
  // Height CDF in log space. Isotropy lets us align x to the incident azimuth
  // anew at every collision. Direction cosines have travel sign.
  let state=seed;
  function uniform() {
    // Permuted counter, with disjoint starting ranges per run.
    let a=state++ >>> 0;
    a=Math.imul(a^(a>>>16),0x7feb352d);
    a=Math.imul(a^(a>>>15),0x846ca68b);
    return (((a^(a>>>16))>>>0)+.5)/4294967296;
  }
  let first=0, cap=0, firstCap=0, side=0;
  for(let i=0;i<count;i++) {
    const entry=collect ? Math.sqrt(uniform()) : mu;
    let z=-entry, logHeight=0, order=0, azimuth=0;
    for(;;) {
      const radial=alpha*Math.sqrt(Math.max(0,1-z*z)), len=Math.hypot(radial,z);
      if(z>=1) break;
      logHeight-=Math.log(uniform())*(2*z)/(len-z);
      if(logHeight>=0 && z>0) break;
      assert.ok(++order<512);
      const t=z/len+(1-z/len)*uniform(), phi=2*Math.PI*uniform();
      const r=Math.sqrt(1-t*t);
      const nx=alpha*(radial/len+r*Math.cos(phi)), ny=alpha*r*Math.sin(phi), nz=t-z/len;
      const dot=Math.sqrt(Math.max(0,1-z*z))*nx-z*nz;
      const gain=2*dot/(nx*nx+ny*ny+nz*nz);
      // Track the azimuth of the next direction back toward the last hit.
      azimuth+=Math.atan2(-gain*ny,radial/alpha-gain*nx);
      z+=gain*nz;
      assert.ok(Number.isFinite(z) && Math.abs(z)<=1+1e-12);
    }
    if(order>1) {
      const cosine=-Math.cos(azimuth);
      if(collect) collect(entry,z,cosine);
      if(cosine>0) side++;
    }
    if(order===1) first++;
    if(z>=.8) { cap++; if(order===1) firstCap++; }
  }
  assert.ok(state-seed < 2**26);
  return [first/count,firstCap/count,cap/count,side/count];
}

// Learn only the higher orders. Bin by cosine, preserving exact marginal
// deficits inside every bin. The cap boundary deliberately cuts through a bin.
function train(alpha, size, seed) {
  const bin=x=>Math.min(size-1,Math.floor(size*x));
  const c=Array.from({length:size},()=>Array(size).fill(0));
  const firstMoment=c.map(row=>row.slice());
  const sectors=c.map(row=>row.map(()=>[0,0,0,0]));
  walk(alpha,0,524288,seed,(x,y,cosine)=>{
    const sector=Math.min(3,Math.floor(Math.acos(cosine)*4/Math.PI));
    sectors[bin(x)][bin(y)][sector]++;
    sectors[bin(y)][bin(x)][sector]++;
    firstMoment[bin(x)][bin(y)]+=cosine;
    firstMoment[bin(y)][bin(x)]+=cosine;
    c[bin(x)][bin(y)]++;
    c[bin(y)][bin(x)]++;
  });
  const folded=sectors.map((row,i)=>row.map(([a,b],j)=>
    c[i][j] ? (a+b)/c[i][j] : .5));
  const coeff=c.map((row,i)=>row.map((value,j)=>
    Math.max(-1,Math.min(1,2*firstMoment[i][j]/(value || 1)))));
  const mass=(lo,hi)=>integrate(x=>2*x*(1-integrate(v=>single(alpha,x,v),0,1,512)),lo,hi,256);
  const widths=c.map((_,i)=>mass(i/size,(i+1)/size));
  const cap=c.map((_,i)=>mass(Math.min((i+1)/size,Math.max(.8,i/size)),(i+1)/size)/widths[i]);
  const sums=()=>c.map(row=>row.reduce((a,b)=>a+b));
  for(let k=0;k<64;k++) {
    const scale=sums().map((x,i)=>Math.sqrt(widths[i]/x));
    c.forEach((row,i)=>row.forEach((x,j)=>{row[j]=x*scale[i]*scale[j]}));
  }
  assert.ok(sums().every((x,i)=>Math.abs(x-widths[i])<1e-10));
  for(const [i,row] of c.entries()) for(const [j,x] of row.entries()) {
    assert.ok(x>=0 && Math.abs(x-c[j][i])<1e-12);
    assert.ok(folded[i][j]===folded[j][i] && folded[i][j]>=0 && folded[i][j]<=1);
  }
  return (x,region='cap')=>{
    const i=bin(x);
    return c[i].reduce((sum,value,j)=>{
      if(region==='folded') return sum+value*folded[i][j];
      if(region==='harmonic') return sum+value*(.5+coeff[i][j]/Math.PI);
      return sum+value*cap[j];
    },0)/widths[i];
  };
}

let stream=0;
const rows=[];
for(const alpha of [.25,.6,1]) {
  const fit=train(alpha,8,(stream++)*2**26);
  for(const mu of [.2,.9]) {
    const coarse=compare(alpha,mu,.8,512), fine=compare(alpha,mu,.8,1024);
    for(const key of Object.keys(fine)) assert.ok(Math.abs(coarse[key]-fine[key])<1e-5);
    if(alpha===1) assert.ok(Math.abs(fine.R-(1-mu*Math.log1p(1/mu)))<1e-6);
    const runs=Array.from({length:8},()=>walk(alpha,mu,65536,(stream++)*2**26));
    const mean=k=>runs.reduce((s,x)=>s+x[k],0)/runs.length;
    const observed=mean(2);
    const se=Math.sqrt(runs.reduce((s,x)=>s+(x[2]-observed)**2,0)/56);
    assert.ok(Math.abs(mean(0)-fine.R)<.004 && Math.abs(mean(1)-fine.A)<.004);
    const fitted=fine.A+(1-fine.R)*fit(mu);
    rows.push({alpha,mu,...fine,fitted,observed,se,side:(1-fine.R)/2,
      corrected:(1-fine.R)*fit(mu,'harmonic'),folded:(1-fine.R)*fit(mu,'folded'),sideObserved:mean(3)});
  }
}
console.table(rows);
