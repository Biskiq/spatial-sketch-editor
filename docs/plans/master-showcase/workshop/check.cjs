// node check.cjs [--write] verifies the snippets and their published plates.
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {draw,scenes,defaults}=require('./trials.js');
for(const [i,[name]] of scenes.entries()){
 const sample=draw(i,defaults(i));
 assert(sample.ok);
 const file=join(__dirname,name.toLowerCase()+'.svg');
 if(process.argv.includes('--write'))writeFileSync(file,sample.svg+'\n');
 assert.equal(readFileSync(file,'utf8'),sample.svg+'\n');
 console.log(name,sample.stamp);
}
const arch=draw(0,defaults(0));
assert(!draw(0,[2200,arch.want-1]).ok);
assert(draw(0,[2200,arch.want]).ok);
assert(!draw(0,[2300,96]).ok);
console.log('Minimum arch segments',arch.want,'sag at 16',draw(0,[2200,16]).err);
for(let n=24;n<=32;n+=2){
 const a=draw(1,[5000,n]);
 assert(Math.abs(a.rise*n-5000)<1e-9 && Math.abs(a.going*(n/2-1)-3640)<1e-9);
 assert(a.going/a.bars<=99);
}
assert(!draw(1,[5500,28]).ok && draw(1,[5500,30]).ok);
for(let span=1550;span<=2800;span+=10){
 const a=[0,1].map(p=>draw(2,[span,p]));
 assert(a.some(r=>r.ok));
 for(let {cuts,first} of a)assert.equal(cuts.at(-1)-cuts.at(-2),first);
}
assert(!draw(2,[2140,0]).ok);
assert(!draw(3,[700,420,280]).ok && !draw(3,[340,270,280]).ok);
assert.equal(draw(4,[2560,60]).books,288);
assert(!draw(4,[2550,60]).ok && !draw(4,[2560,300]).ok);
const a=draw(5,[150,330]),b=draw(5,[680,330]);
const ids=a.kept.map(p=>p[2]),remaining=b.kept.map(p=>p[2]);
console.log('Bed narrowed',b.kept.length,'retained',remaining.filter(id=>ids.includes(id)).length,
 'lost outside edited strip',a.kept.filter(([x,z,id])=>x>=680&&!remaining.includes(id)).length);
for(let edge of [150,260,680,1300])for(let spacing=190;spacing<=580;spacing+=10){
 const r=draw(5,[edge,spacing]);assert(r.ok && r.tests<r.naive);
}
const dry=draw(6,[171,80,0,19]),wet=draw(6,[171,80,60,20]);
assert(dry.dt<0&&wet.dt>0&&dry.wet===0&&dry.soil>0&&wet.wet===48);
assert.equal(draw(6,[20,0,0,0]).leaf,0);
assert.equal(draw(6,[171,80,0,19]).svg,dry.svg);
console.log('Drop seconds',dry.impact);
