#!/bin/bash
# Temporary G4 diagnostics for the uncommitted changes after 2c60f5c8a.
# From the repository root run "bash /path/to/probes.sh".
# For a test-only reflected response control prefix that command with DIAGNOSTIC_CONTROL=1.
# Uses the existing Playwright harness and ephemeral Vite transforms. Does not change tracked files.
# CPU event count and eligible cell-batch count are different units. Compare rows to the latter.
# The second probe supplies synthetic unit contributions to the real host accumulator.
# The third probe is an f32 arithmetic model, with a toy directional integrand.
set -eu
ONLY=gather WORLDS=gallery node --input-type=module <<'NODE'
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const file = 'apps/editor/tests/e2e/g4-stage-6b/gpu-photons/photons.mjs';
const extra = `const stats = sum.extra ??= {cpuEvents:0,cpuMatteHits:0,cpuMatteCells:0, GPUkeptEvents:0, gpuMomentsRows:0, gpuBandAbs:0, hitsByFamily:{}};
stats.cpuEvents += own.cells.length;
stats.GPUkeptEvents += mine.cells.length;
stats.gpuMomentsRows += mine.moments?.cells?.length ?? 0;
for(const x of mine.moments?.bands ?? []) stats.gpuBandAbs += Math.abs(x);
const counted = new Set();
for(const ix of own.cells) {
 const mat = setup.receivers.get(setup.cells.materials[setup.cells.material[ix]]);
 const response = mat && matteResponseOf(mat);
 if(!response?.separable) continue;
 stats.cpuMatteHits++;
 counted.add(ix);
 const name = response.descriptor.family;
 stats.hitsByFamily[name] = (stats.hitsByFamily[name] ?? 0)+1;
}
stats.cpuMatteCells += counted.size;
stats.cpuPower ??= 0; stats.gpuPower ??= 0;
eachGathered(own,(ix,payload,d)=>{
 const mat = setup.receivers.get(setup.cells.materials[setup.cells.material[ix]]);
 const response = mat && matteResponseOf(mat);
 const dot = d.reduce((s,x,i)=>s+x*setup.cells.frames[4*ix+i],0);
 if(response?.separable && dot > 1e-12)stats.cpuPower+=spectralBundlePower(payload);
});
if(mine.moments) for(let r=0;r<mine.moments.cells.length;r++)stats.gpuPower+=mine.moments.moments[4*r+3];
`;
const code=fs.readFileSync(file,'utf8').replaceAll('import.meta.url',JSON.stringify(pathToFileURL(file).href)).replace("root: editor,",`root: editor,plugins:[{name:'count-receiver-responses',enforce:'pre',transform(src,id){if(process.env.DIAGNOSTIC_CONTROL==='1' && id.endsWith('gpu-photons/wgsl/gather.ts'))return src.replace("reduceSky = sky;", "reduceSky = sky || bitcast<i32>(what.w) < 0;"); if(id.endsWith('gpu-photons/page.ts'))return "import {eachGathered} from '$lib/render/g4/gather-block';import {matteResponseOf} from '$lib/render/g4/matte-response';\\n"+src.replace("sum.samples += own.cells.length;", "sum.samples += own.cells.length;"+${JSON.stringify(extra)});}}],`).replace('if (process.env.VERBOSE) console.log(JSON.stringify(result, null, 1));\n\t\t\tfor (const [id, { cells', 'for (const [id,k] of Object.entries(result.kinds ?? {})) console.log(id, JSON.stringify(k.extra));\n\t\t\tfor (const [id, { cells');
const dir=fs.mkdtempSync(process.env.TMPDIR+'g4-u-review-');
try { fs.writeFileSync(dir+'/probe.mjs',code); await import(pathToFileURL(dir+'/probe.mjs')); }catch(e) {console.log(String(e.stack).slice(0,1300));process.exitCode=1;}finally{fs.rmSync(dir+'/probe.mjs');fs.rmdirSync(dir);}
NODE
(
cd apps/editor && node --input-type=module <<'NODE'
import {createServer} from "vite";
const server=await createServer({configFile:'vitest.config.ts',server:{middlewareMode:true,hmr:false,watch:null},logLevel:'error',optimizeDeps:{noDiscovery:true}});
try {
const {createGatheredLightSteps}=await server.ssrLoadModule('/src/lib/render/g4/gathered-light.ts')
const drain=g=>{let s=g.next();while (!s.done)s=g.next();return s.value}
for (const distantSamples of [2,128]){
let moments=0,bands=0;
const helper={alone:true,room:16,gather:async req=>{
  const count=req.batch===null?req.batches:1;
  const sample=req.batch===null?0:req.samples;
  return {sums:new Float64Array(3*count).fill(sample),flux:new Float64Array(3*count).fill(sample),lit:new Float64Array(2*count),work:{triangles:0,queries:0,unresolved:0},cells:new Uint32Array(),light:new Float64Array(),moments:sample?{cells:[0],moments:[sample,sample,sample,sample],bands:new Float32Array(36).fill(sample)}:undefined};
}};
const instance=drain(createGatheredLightSteps({ctx:{scene:{}},mesh:{cells:[{isLeaf:true,cellId:'0',coveredAreaM2:1}]},bindings:[],leafPatchKeys:{},sheets:{groups:[]},sources:[{kind:'distant',sourceId:'sun',irradiance:[5,5,5]}],reflected:{sourceIds:new Set(['sun']),shading:new Map()},shadingByMaterialId:new Map(),seed:1,onMoments:d=>{moments+=d.moments[3];bands+=d.bands[0]},helpers:()=>[helper]}));
instance.ask(8,32,{distantSamples,reflectedSamples:2});
for (const p of instance.finishSteps())await p;
const read=instance.read('sun');
console.log({distantSamples,reflectedSamples:2,samplesPerCell:read.samplesPerCell,base:read.density[0],uPower:moments/read.samplesPerCell,uBand:bands/read.samplesPerCell});
instance.release();
}
} finally{await server.close()}
NODE
)
node --input-type=module <<'NODE'
const hash = v => {
  let x=Math.imul(v^(v>>>16),0x7feb352d);
  x=Math.imul(x^(x>>>15),0x846ca68b);
  return (x^(x>>>16))>>>0;
};
const f=Math.fround, unit=v=>Math.min(f(v)*2**-32,f(.99999994));
const word=(a,b,d)=>hash(a^hash(b^hash(d+0x2545f491)));
let n=1<<20, truth=0, shared=0, independent=0, drift=0;
for (let i=0;i<n;i++) {
  const d=unit(word(i,137,3));
  const x=d<.5 ? .5 : 0;
  truth+=x;
  shared+=Math.floor(f(x+d));
  independent+=Math.floor(f(x+unit(word(i,137,0x4000))));
  drift+=Math.floor(f(4194304+d))-4194304;
}
console.log({n, empiricalMean:truth/n, shared:shared/n, independent:independent/n, extraAtExactInteger4194304:drift/n});
NODE

