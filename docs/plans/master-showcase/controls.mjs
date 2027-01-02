// Independent design calculations. No application imports, fixtures, renderer or media.
import assert from 'node:assert/strict';
const close = (a, b, tol = 1e-10) => assert.ok(Math.abs(a - b) <= tol, [a, b, tol].join(' '));
const { abs, cos, sin, tan, sqrt, PI, hypot, exp } = Math;
const values = {};
const show = (name, x) => { values[name] = Number(x.toPrecision(9)); };

// K = [[0,1],[.25,0]], two equal areas, second surface absorbs .75.
const apply = ([a, b]) => [b, a / 4];
const add = (a, b) => a.map((v, i) => v + b[i]);
const w = add([1, 1], apply([1, 1]));
const q = Math.max(...apply(w).map((v, i) => v / w[i]));
close(q, .625);
show('weighted contraction', q);
let x = [0, 0];
const b = [0, 3]; // already reflected
for (let i = 0; i < 48; ++i) {
  const next = add(b, apply(x));
  const norm = Math.max(...x.map((v, j) => abs(next[j] - v) / w[j]));
  x.forEach((v, j) => assert.ok(abs(4 - v) <= w[j] * norm / (1 - q) + 1e-14));
  x = next;
}
close(x[0], 4);
show('correct exitance', x[0]);
const wrong = .25 * b[1] / (1 - .25);
assert.ok(abs(wrong - x[0]) > 2);
show('double reflection mutation', wrong);
const R = 1 / 13, T = 1 - R;
close(T*T/(1-R*R), 6/7);
show('two sheets relative loss', R*R);
const grade = v => v / (1 + v);
assert.ok(abs(grade(2) - (grade(1) + grade(3)) / 2) > .04);
close(.25 * (5 + 3) + .75 * 4, 5);
assert.notEqual(.25 * .25 * 8 + .75 * 4, 5);
close(.5*(0*0 + 1*2), 1);
assert.notEqual(.5*(0+1)*.5*(0+2), 1);
const layer = (s, length, j) => [exp(-s*length), -j * Math.expm1(-s*length)/s];
const [a,c] = layer(.3, 4, 2), [d,e] = layer(.3, 2, 2);
close(a, d*d); close(c, e + d*e);

// Low-sun backtrace from east 1.9, north 3.42 to west planes.
for (const east of [0, -6]) {
  const length = (1.9-east) / cos(20*PI/180);
  show('north at '+east, 3.42-length*sin(20*PI/180));
  show('height at '+east, length*tan(18*PI/180));
}
close(9*.28+1.50,4.02); close(2*1.4+.32,3.12); close(20*.17,3.4);
close(.02*tan(PI/4), .02); assert.ok(1/cos(179*PI/360)>4);
close(2/50,.04);
const arc = theta => hypot(cos(theta)-sqrt(.5),sin(theta)-sqrt(.5));
assert.ok(arc(0)>.7 && arc(PI/2)>.7 && arc(PI/4)<1e-12);
show('hinge midpoint envelope m',2*sin(PI/8));
const g = 9.81, flight = sqrt(1.6/g);
show('fall seconds',flight); show('travel m', .2*flight);
const depth = .16, k = 2*PI/.1;
const omega2 = (g*k+.072/1000*k**3)*Math.tanh(k*depth);
show('long wave m/s',sqrt(g*depth));
show('10 cm phase m/s',sqrt(omega2)/k);
assert.ok(sqrt(g*depth)>3*sqrt(omega2)/k);

// Unit sinusoidal forcing, 31 cycles in 8 s. Check the periodic transfer
// against an independent zero-initial-state RK4 integration after decay.
const beta = .8, O = 2*PI*31/8, A = omega2-O*O, B = 2*beta*O;
const exact = t => (A*cos(O*t)+B*sin(O*t))/(A*A+B*B);
close(exact(0),exact(8));
function integrate(hz) {
  const dt=1/hz;
  let y=0,v=0,worst=0;
  const acc = (t,y,v) => cos(O*t)-omega2*y-2*beta*v;
  for (let i=0; i<40*hz; ++i) {
    const t=i*dt;
    if (i>=32*hz) worst=Math.max(worst,abs(exact(t)-y));
    const a1=acc(t,y,v), v2=v+dt*a1/2;
    const a2=acc(t+dt/2,y+dt*v/2,v2), v3=v+dt*a2/2;
    const a3=acc(t+dt/2,y+dt*v2/2,v3), v4=v+dt*a3;
    const a4=acc(t+dt,y+dt*v3,v4);
    y+=dt*(v+2*v2+2*v3+v4)/6;
    v+=dt*(a1+2*a2+2*a3+a4)/6;
  }
  return worst*hypot(A,B);
}
const err=integrate(480), fine=integrate(960);
show('relative max error 480 Hz',err); show('relative max error 960 Hz',fine);
assert.ok(fine < 1e-6 && err/fine>12);

let bytes=0;
for(let n=2048;n>=1;n/=2) bytes+=n*n*4*3;
assert.equal(bytes,67108860);
show('mip bytes',bytes);
show('4 m delay ms',4000/343);
for(const p of [-1,-.3,0,.2,1]) close((sqrt((1-p)/2))**2+(sqrt((1+p)/2))**2,1);
close(48000*131*2*4,50304000);
show('example tail seconds',.161*(6*4*3)/((24+18+12)*2*.2));
close(20*Math.log10(exp(-Math.log(1000))),-60);

// One manual Gate with two exclusive itineraries. Enumerate the specified
// observable outcomes, including a deliberate loss of the incoming edge.
const traces = [];
for (const side of ['none','left','right']) for (const branch of ['H','I']) {
  const path = ['G','F',branch,'E'];
  const events = [side==='none'?'offer either':'offer '+side,branch+'→E'];
  traces.push({path,events});
}
assert.equal(new Set(traces.map(t=>t.events.join('/'))).size,6);
assert.equal(new Set(traces.map(t=>t.events[0]+'/H→E')).size,3);
show('distinct Gate outcomes',traces.length);
console.table(values);

// Small counterexamples used to choose early experiments. All output is synthetic.
const adverse = {};
const note = (name,x) => { adverse[name] = Number(x.toPrecision(9)); };
const rad = degrees => degrees*PI/180;
const eastRun = 7.9;
const gateN = 3.42-eastRun*Math.tan(rad(20));
const gateY = eastRun*Math.tan(rad(18))/cos(rad(20));
// Inward signed distances to the three lines bounding the clear opening.
const clearance = Math.min(gateN-.22,gateY-2.58,
  (1-(gateN-.22)/.84-(gateY-2.58)/.44)/hypot(1/.84,1/.44));
// Conservative bound for intersection shift on x=-6 of any ray in a 0.27° cone.
// At distance L the endpoints differ by at most chord. Project back to plane.
const mu = cos(rad(20))*cos(rad(18)), chord = 2*sin(rad(.27)/2);
const gateSpread = eastRun/mu*chord*(1+1/(mu-chord));
assert.ok(clearance>gateSpread);
note('gate centre clearance mm',1000*clearance);
note('disc bound mm',1000*gateSpread);
const reverseY=1.22*1.9/(1.9+4.72);
assert.ok(reverseY>.22);
note('reverse sill clearance mm',1000*(reverseY-.22));
note('B depression deg',Math.atan2(1.46,hypot(6.54-4.30,3.26-3.05))*180/PI);
close(9*.22+8*.025+2*.12,2.42);
close((2.4-.24-.22)/7,.27714285714285714);

// Reciprocal unit-area chain. A perturbation of one source affects distant sites.
// Independent dense elimination compared with a converged series of bounces.
const N=24, rho=.98;
const exchange=Array.from({length:N},(_,i)=>Array.from({length:N},(_,j)=>
  (Number(j===Math.max(0,i-1))+Number(j===Math.min(i+1,N-1)))*rho/2));
const rhs=exchange.map((_,i)=>Number(i===0));
const aug=exchange.map((row,i)=>[...row.map((f,j)=>Number(i===j)-f),rhs[i]]);
for(let i=0;i<N;i++){
  const pivot=aug[i][i];
  assert.ok(pivot>0);
  aug[i]=aug[i].map(v=>v/pivot);
  for(let j=0;j<N;j++) if(i!==j) {
    const factor=aug[j][i];
    aug[j]=aug[j].map((v,k)=>v-factor*aug[i][k]);
  }
}
const full=aug.map(row=>row[N]);
let iter=rhs;
for(let step=0;step<1600;step++){
  iter=add(rhs,exchange.map(row=>row.reduce((s,f,j)=>s+f*iter[j],0)));
}
iter.forEach((v,i)=>close(v,full[i]));
close(full.reduce((a,b)=>a+b),1/(1-rho));
const beyond=full.slice(5).reduce((a,b)=>a+b)/50;
assert.ok(beyond>.30);
note('change beyond four links %',100*beyond);

// A periodic component at 4 Hz is below the 30 fps Nyquist limit, yet vanishes
// at all 16 stored phases AND all their midpoints on an 8 s loop.
const slope=t=>.04*sin(2*PI*4*t);
for(let j=0;j<=32;j++)close(slope(j/4),0);
const s=slope(1/16), waterIOR=1.333;
close(s,.04);
const reflected=2*s/(1-s*s);
const transmitted=depth*Math.tan(Math.atan(s)-Math.asin(s/hypot(1,s)/waterIOR));
note('reflection miss at 1 m, mm',1000*reflected);
note('refraction miss at 160 mm, mm',1000*transmitted);
assert.ok(reflected>.080 && transmitted>.0015);
// At a trough h=-a*cos(kx) the bottom map x+(d+h)*tan(theta_t)
// has derivative 1+(d-a)*(1-1/n)*a*k², positive. At the crest it can fold.
const k2=2*PI/.03, amp=.14/k2;
const slopeToBed=(1-1/waterIOR)*amp*k2*k2;
const jac=1-(depth+amp)*slopeToBed;
const footprint=u=>{
  const h=amp*cos(k2*u), grad=-amp*k2*sin(k2*u);
  return u+(depth+h)*Math.tan(Math.atan(grad)-Math.asin(grad/hypot(1,grad)/waterIOR));
};
close((footprint(1e-7)-footprint(-1e-7))/2e-7,jac,1e-8);
assert.ok(jac<0 && 1+(depth-amp)*slopeToBed>0);
note('bed derivative at crest',jac);
note('fold control temporal Hz',sqrt((g*k2+.072*k2**3/1000)*Math.tanh(k2*depth))/(2*PI));

// Three collinear contributors above one floor. Transparent cover arrests rain,
// yet a pair of separated panes transmits direct light. A leaf crosses between
// endpoints and the clear glass underneath it remains an independent blocker.
const exposed=(u,roof)=>{
  const leaf=Math.abs(.4*(2*u-1))<.01;
  return {first:leaf?'leaf':roof?'glass':'floor', light:leaf?0:roof?T*T:1};
};
assert.deepEqual(exposed(0,true),exposed(1,true));
assert.equal(exposed(.5,true).first,'leaf');
assert.equal(exposed(.5,true).light,0);
assert.equal(exposed(1,true).first,'glass');
assert.equal(exposed(1,false).first,'floor');

// Hypothetical simultaneous allocation, not a device measurement.
const MiB=2**20;
const frame=1280*720*8, pcm=48000*131*2*4, maps=bytes;
const old=maps+frame*2, replacement=maps+frame*2;
const transfer=2048**2*4;
const overlap=old+replacement+transfer+pcm;
note('overlap MiB',overlap/MiB);
note('naive largest isolated group MiB',Math.max(old,replacement,pcm,transfer)/MiB);
assert.ok(overlap>2*Math.max(old,replacement,pcm,transfer));

// The unwrapped half-open interval [previous,next) crosses cycle 960 once.
const events=[959,960,964];
const crossings=(a,b)=>events.filter(t=>a<=t && t<b);
assert.deepEqual([...crossings(958,960),...crossings(960,960),...crossings(960,964)],[959,960]);
assert.equal(events.filter(t=>958<=t && t<=960).length+events.filter(t=>960<=t && t<=964).length,4);
const frameTicks=4;
// An effect checking for equality with the frame time would miss tick 959.
assert.ok(959%frameTicks!==0);
note('impact tick rounded at 120 Hz',Math.round(flight*120));
console.table(adverse);
