// Expressions for the Vite research harness. No change to the running estimator.
module.exports = {
	init: `const savedBlocks = [];`,
	save: `savedBlocks.push(block);`,
	collect: `
const ids = new Map(leafIds.map((id,i)=>[id,i]));
const records = new Map();
const packed = [];

for (const o of targets.objectives) if(o.kind==='peak')
  for (const i of o.leaves) records.set(i,new Map());
let n = 0, roots = 0, deposits = 0;
for(const b of savedBlocks){
  const {sourceId, replicateId, firstOrdinal, count} = b.range;
  const {paths, path, root} = b.casters;
  const book = new Map();
  for(let j=0;j<root.length;j++) book.set(root[j],paths[path[j]]);
  const {place,names,sums,ends} = b.prepared.value.leaves;
  const d = sums.length / place.length;
  roots += count;
  deposits += place.length;
  for(let i=0,j=0;i<count;i++) for(;j<ends[i];j++){
    const id = ids.get(names[place[j]]);
    if(id===undefined || d<3) throw Error('unexpected deposit');
    packed.push(id,sums[j*d],sums[j*d+1],sums[j*d+2]);
    const cell = records.get(id);
    if(!cell) continue;
    n++;
    const hit=word=>b.roots?.paths[(b.roots.words[16*i+word]??0)-1]??'unknown';
    const key = JSON.stringify([sourceId,book.get(i)??'other',replicateId,hit(14),hit(15)]);
    if(!cell.has(key)) cell.set(key,new Float64Array(d));
    const lanes = cell.get(key);
    for(let c=0;c<d;c++) lanes[c]+=sums[j*d+c];
  }
}
const peakRows = [];
const sources = [];
`,
	source: `
sources.push({id:sourceId,n:sums.roots,dim:sums.dimension});
let at=0;
for (const [oi,o] of targets.objectives.entries()) {
  if(o.kind!=='peak') {at++;continue;}
  const rows=[];
  for(const [k,i] of o.leaves.entries()){
    const a=o.areasM2[k], c=o.channel;
    const pieces=[];
    for(const [key,lanes] of records.get(i)){
      const [src,path,r,hit2,hit3]=JSON.parse(key);
      if(src===sourceId && lanes[c]!==0) pieces.push([path,+r.slice(1),hit2,hit3,lanes[c]/a]);
    }
    const direct=[],reflected=[];
    if(light) for(let r=0;r<8;r++){
      const offset=(r*targets.leafCount+i)*3+c;
      const d=light.directBins[offset]/light.batches.roots[r];
      direct.push(d);
      reflected.push(light.batches.sums[offset]/(a*light.batches.roots[r])-d);
    }
    rows.push([i,variance[at],gathered?.variance[at]??0,pieces,direct,reflected]);
    at++;
  }
  peakRows.push({oi,o,sourceId,g:gathered?.scale[oi]??0,rows});
}
`,
	emit: `console.log('G4Census '+JSON.stringify({sources,roots,deposits,n,peakRows,packed}));`,
};
