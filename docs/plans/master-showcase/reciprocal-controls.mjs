// Original scalar design controls. No shader translation, project inputs or GPU.
// Run with node docs/plans/master-showcase/reciprocal-controls.mjs.
import assert from 'node:assert/strict';
const results = {};
const record = (key, value) => { results[key] = Number(value.toPrecision(10)); };
const check = (x, y, tol = 1e-11) => assert.ok(Math.abs(x - y) <= tol, [x,y].join(' vs '));
const sum = a => a.reduce((s,x) => s+x,0);
const dot = (x,y) => sum(x.map((v,i) => v*y[i]));
const mv = (m,x) => m.map(row => dot(row,x));
const trans = m => m[0].map((_,j) => m.map(row => row[j]));
const diff = (a,b) => a.map((v,i) => v-b[i]);
const norm = x => Math.max(...x.map(Math.abs));

// Integrated two-way flux in a layered emitting slab, with vacuum at each end.
// Compare an energy reduction with an independent direct pair integral.
{
  const widths = [0.08,0.7,0.2,0.4,0.1], k = [3,0,0.1,5,0.4], eta = [0.7,0.2,2,0.15,1];
  const T = widths.map((h,i) => Math.exp(-h*k[i]));
  const d = widths.map((h,i) => k[i] ? -Math.expm1(-h*k[i])/k[i] : h);
  const self = widths.map((h,i) => k[i] ? 2*(h-d[i])/k[i] : h*h);
  function energy(x) {
    let cells = x.map((v,i) => ({right:v*d[i], left:v*d[i], t:T[i], e:v*v*self[i]}));
    while (cells.length>1) {
      const next = [];
      for (let i=0; i<cells.length; i+=2) {
        const a=cells[i], b=cells[i+1];
        next.push(!b ? a : {right:b.right+b.t*a.right, left:a.left+a.t*b.left,
          t:a.t*b.t, e:a.e+b.e+2*a.right*b.left});
      }
      cells=next;
    }
    return cells[0].e;
  }
  const H = d.map((a,i) => d.map((b,j) => i===j ? self[i] :
    a*b*Math.exp(-sum(widths.map((h,r) => (r-i)*(r-j)<0 ? h*k[r] : 0)))));
  check(energy(eta),dot(eta,mv(H,eta)));
  const gradient = eta.map((_,i) => {
    const sample = delta => energy(eta.map((x,j) => i===j ? x+delta : x));
    return (sample(0.25)-sample(-0.25)); // 1/(4 * 0.25)
  });
  check(norm(diff(gradient,mv(H,eta))),0);
  const mean = H.map((row,i) => row.map(x => x/widths[i]));
  check(widths[0]*mean[0][1],widths[1]*mean[1][0]);
  record('unweighted swap ratio',mean[0][1]/mean[1][0]);
  // Rounded T for one short segment is exactly one in binary16.
  const t = Math.exp(-0.0001);
  assert.ok(t>1-2**-12);
  record('true T after 4096 tiny depths', t**4096);
}

// Geometric line through x=L/2 versus the dyadic joint. Move a half-cell
// aperture through one period. Integrals agree, individual visibility does not.
{
  const taps=128;
  for (const [name,offsets] of [['odd',[[-0.5,0.5],[0.5,0.5]]],
    ['tent even',[[-1,0.125],[0,0.75],[1,0.125]]]]) {
    let total=0, worst=0, l1=0;
    for (let i=0;i<4*taps;i++) {
      const centre=(i+0.5)/taps-2;
      const hit = y => Number(Math.abs(y-centre)<0.25);
      const err = sum(offsets.map(([dy,w]) => w*hit(dy)))-hit(0);
      total+=err; worst=Math.max(worst,Math.abs(err)); l1+=Math.abs(err);
    }
    check(total,0); check(worst,name==='odd' ? 1 : 0.25);
    record(name+' absolute error integral / true integral',l1/(0.5*taps));
  }
}

// Unequal patch areas, reciprocal exchange, a black row and a signed readout.
// Dense elimination is only an oracle for this five-patch problem.
function solve(matrix,rhs) {
  const rows = matrix.map((row,i) => [...row,rhs[i]]);
  for (let i=0;i<rows.length;i++) {
    const pivot=rows[i][i];
    assert.ok(Math.abs(pivot)>1e-8);
    rows[i]=rows[i].map(x=>x/pivot);
    for (let j=0;j<rows.length;j++) if (i!==j) {
      const a=rows[j][i];
      rows[j]=rows[j].map((x,k)=>x-a*rows[i][k]);
    }
  }
  return rows.map(row => row.at(-1));
}
{
  const area=[1,2,1.5,1,0.8], rho=[0.76,0.9,0.55,0.8,0];
  const S=[[0,0.6,0,0,0.15],[0.6,0,0.8,0.2,0],[0,0.8,0,0.4,0.2],
    [0,0.2,0.4,0,0.12],[0.15,0,0.2,0.12,0]];
  const K=S.map((row,i)=>row.map(v=>v*rho[i]/area[i]));
  const M=K.map((row,i)=>row.map((v,j)=>Number(i===j)-v));
  const q=Math.max(...K.map(sum));
  assert.ok(q<1);
  const b=[1,0.12,0.25,0,0.3], x=solve(M,b);
  const c=[-0.2,0.1,0,1,0], z=solve(trans(M),c);
  check(dot(c,x),dot(z,b));
  record('reversed solve without transpose absolute error',Math.abs(dot(solve(M,c),b)-dot(c,x)));
  // Add a reciprocal edge without changing any other entry. Verify closure
  // with the two response columns and the two boundary values alone.
  const ids=[0,3], t=ids.map(i=>0.08*rho[i]/area[i]);
  const changed=M.map((row,i)=>row.map((v,j)=>
    ids.includes(i) && j===3-i ? v-t[ids.indexOf(i)] : v));
  const next=solve(changed,b);
  const G=ids.map(i=>solve(M,x.map((_,j)=>Number(i===j))));
  const local=solve(ids.map((i,k)=>G.map((g,j)=>Number(j===k)-g[3-i]*t[k])),
    ids.map((i,k)=>x[3-i]*t[k]));
  const fast=x.map((v,i)=>v+dot(local,G.map(g=>g[i])));
  check(norm(diff(fast,next)),0);
  const exact=dot(c,diff(next,x));
  const predict=y=>sum(ids.map((i,k)=>z[i]*t[k]*y[3-i]));
  check(exact,predict(next));
  record('linearized relative error',Math.abs(1-predict(x)/exact));
  // An ordinary solution on a different exchange cannot be subtracted
  // from a combined result to recover the focused input's response.
  const focus=[0.01,0,0,0,0];
  const joined=solve(changed,b.map((v,i)=>v+focus[i]));
  check(norm(diff(diff(joined,next),solve(changed,focus))),0);
  const spurious=norm(diff(diff(joined,x),solve(changed,focus)));
  assert.ok(spurious>norm(focus));
  record('different operator baseline contamination',spurious);
  const trial=x.map((v,i)=>v+0.007*(i-1));
  const dual=z.map((v,i)=>v+0.003*(i-2));
  const r=diff(b,mv(M,trial)), s=diff(c,mv(trans(M),dual));
  const raw=dot(c,diff(x,trial)), corrected=raw-dot(dual,r);
  const bound=sum(s.map(Math.abs))*norm(r)/(1-q);
  assert.ok(Math.abs(corrected)<=bound && Math.abs(corrected)<Math.abs(raw));
  record('uncorrected readout error',raw);
  record('after dual correction',corrected);
  record('two residual bound',bound);
}

// Two aligned planar slits seen from one point. Integrate the cosine-weighted
// unit hemisphere over their intersection in slope coordinates. The guide is
// uniform on either single slit or the intersection, plus 50% cosine.
function integral(n,halfWidth,halfHeight,guideArea) {
  const area=4*halfWidth*halfHeight;
  let I=0, second=0;
  for (let i=0;i<n;i++) for (let j=0;j<n;j++) {
    const u=halfWidth*(2*(i+0.5)/n-1), v=halfHeight*(2*(j+0.5)/n-1);
    const f=1/(Math.PI*(1+u*u+v*v)**2);
    I+=f; second+=f*f/(0.5*f+0.5/guideArea);
  }
  I*=area/(n*n);
  return [I,second*area/(n*n)-I**2];
}
for (const size of [0.04,0.4]) {
  const single=integral(512,size,size,4*0.4*size);
  const joint=integral(512,size,size,4*size*size);
  const ratio=single[1]/joint[1];
  for (const [a,ref] of [[4*0.4*size,single],[4*size*size,joint]]) {
    const coarse=integral(256,size,size,a);
    for (const j of [0,1]) assert.ok(Math.abs(coarse[j]/ref[j]-1)<1e-5);
  }
  if (size===0.4) check(ratio,1);
  record('joint cosine integral '+size,joint[0]);
  record('single / joint variance '+size,ratio);
}

// Slab slope normalization. Linear chord treatment integrates a constant,
// even though the metric length on an individual ray is different.
{
  const N=64, a=0.96043387, b=1.3582586;
  const chord=u=>a+(b-a)*Math.abs(u);
  const steps=16384, delta=Math.PI/(2*steps);
  let total=0, max=0;
  for(let i=0;i<steps;i++){
    const u=Math.tan((i+0.5)*delta-Math.PI/4), j=Math.floor(N*u), p=N*u-j;
    total+=delta*((1-p)*chord(j/N)+p*chord((j+1)/N))/chord(u);
    max=Math.max(max,Math.abs(chord(u)/Math.hypot(1,u)-1));
  }
  check(total,Math.PI/2);
  record('largest chord relative error sampled',max);
}

// Flux over a finite angular annulus transported air to glass. Keep the
// transmitted branch at unit throughput to isolate the change of measure.
{
  const n=1.5, lo=0.25, hi=0.85;
  const coneMeasure=(a,b)=>Math.PI*(Math.sin(b)**2-Math.sin(a)**2);
  const refract=t=>Math.asin(Math.sin(t)/n);
  const ratio=coneMeasure(refract(lo),refract(hi))/coneMeasure(lo,hi);
  check(ratio*n*n,1);
  record('relative flux using 2D radiance scaling',ratio*n);

  // One input cell covers half of output 0 and all of output 1. The
  // remaining output 0 half overlaps input 1. C has both exact marginals.
  const input=[3,1], output=[2,2], C=[[1,1],[2,0]];
  const forward=C.map((row,i)=>row.map(v=>v/output[i]));
  const reverse=trans(C).map((row,i)=>row.map(v=>v/input[i]));
  const x=[0.3,1.2], y=[-0.1,0.6];
  const integral=(m,a,b)=>dot(m,a.map((v,i)=>v*b[i]));
  const target=integral(output,mv(forward,x),y);
  check(target,integral(input,x,mv(reverse,y)));
  record('bare transpose weighted defect',Math.abs(target-integral(input,x,mv(trans(forward),y))));
}

// Cyclic table. Two possible serial update orders already disagree. A real
// concurrent data race has no promise of either order.
{
  const step=([a,b])=>[1+0.8*b,0.9*a];
  const first=step([0,0]);
  check(first[1],0);
  const after=step([first[0],0]);
  check(after[1],0.9);
  const value=solve([[1,-0.8],[-0.9,1]],[1,0]);
  let x=[0,0];
  for(let i=0;i<8;i++) x=step(x);
  check(1-x[0]/value[0],0.72**4);
  record('Jacobi relative tail at 8',1-x[0]/value[0]);
  check(sum(diff([1,0],[0,1])),0); // global cancellation with two wrong cells
}

// Requested buffer sizes, excluding allocator slack and device overhead.
// The atlas subtotal intentionally includes only its dense rays and seed banks.
for(const n of [256,512,1024]){
  const m=Math.log2(n), levels=Array.from({length:m+1},(_,i)=>2**i);
  const r=levels.map(l=>n*(n+1)*(2+1/l));
  const dispatch=4*m+2;
  const reciprocal=48*n*n + sum(r.slice(1,-1))*8 + 12*(r[0]+r[1])
    +32+4*sum(levels.map(l=>2*l+1))+256*dispatch;
  const atlas=32*sum(r.slice(1))+64*sum(r);
  record('reciprocal MiB '+n,reciprocal/2**20);
  record('atlas subtotal MiB '+n,atlas/2**20);
  const edge=n/4;
  record('one 3D top plane MiB '+edge,edge**2*(2*edge+1)**2*8/2**20);
}
console.table(results);
