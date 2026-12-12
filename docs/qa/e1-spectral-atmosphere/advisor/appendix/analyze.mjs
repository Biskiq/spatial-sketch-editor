// From the directory with the batch files, run node analyze.mjs /path/to/e1-atmosphere > estimates.csv
import {readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const base=resolve(process.argv[2],'apps/editor/tests/e2e/e1-qualification/reference');
const {tQuantile975}=await import(pathToFileURL(resolve(base,'montecarlo.mjs')));
const ref=JSON.parse(readFileSync(resolve(base,'results.json'))).atmospheres;
const mean=x=>x.reduce((s,v)=>s+v,0)/x.length;
const se=x=>Math.sqrt(mean(x.map(v=>(v-mean(x))**2))/(x.length-1));
const uv=([x,y,z])=>[4*x/(x+15*y+3*z),9*y/(x+15*y+3*z)];
console.log('case,batches,paths,model,Y,half95,delta_percent_vs_full,paired_half95_pp,delta_uv_vs_full,refY,ref_half95,full_vs_ref_t,delta_percent_vs_ref,delta_uv_vs_ref,model_vs_ref_t');
for(const file of readdirSync('.').filter(f=>f.endsWith('.json')&&f.includes('_'))){
 const {task:t,names,batches:b}=JSON.parse(readFileSync(file));
 const q=ref[t.atmosphereId]?.sunElevations[t.sunElevation];
 const r=t.overrides?null:(t.mode==='diffuse'?q.diffuseHorizontal:q.directions.find(d=>d.elevation===t.viewElevation&&d.relativeAzimuth===t.relativeAzimuth).mcTotal);
 const full=b.map(v=>v[1]),n=b.length,t95=tQuantile975(n-1);
 const color=k=>uv([0,1,2].map(j=>mean(b.map(v=>v[3*k+j]))));
 const [u,v]=color(0);
 for(let i=0;i<names.length;i++){
 const y=b.map(v=>v[3*i+1]),ratio=mean(y)/mean(full);
 const a=y.map((v,j)=>100*(v-ratio*full[j])/mean(full));
 const [ui,vi]=color(i);
 const z=r?(mean(full)-r.mean.Y)/Math.hypot(se(full),r.half95.Y/tQuantile975(r.seeds-1)):'';
 console.log([file.slice(0,-5),n,n*t.nPaths,names[i],mean(y),se(y)*t95,100*(ratio-1),se(a)*t95,Math.hypot(ui-u,vi-v),r?.mean.Y,r?.half95.Y,z,
 r?100*(mean(y)/r.mean.Y-1):'',
 r?Math.hypot(...uv([r.mean.X,r.mean.Y,r.mean.Z]).map((x,j)=>x-[ui,vi][j])):'',
 r?(mean(y)-r.mean.Y)/Math.hypot(se(y),r.half95.Y/tQuantile975(r.seeds-1)):''].join(','))
 }
}
