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
