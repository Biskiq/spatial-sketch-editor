// In an empty scratch directory run node /path/to/benchmark.mjs /path/to/e1-atmosphere
// Compare the output to Korkin et al. (2020), Tables 3 and 4. No table input needed.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const dir=resolve(process.argv[2],'apps/editor/tests/e2e/e1-qualification/reference');
for(const name of ['physics.mjs','montecarlo.mjs']){
 const code=readFileSync(resolve(dir,name),'utf8').replaceAll('6_360_000','6_371_000').replaceAll('6_460_000','6_471_000').replaceAll('6360000','6371000');
 writeFileSync(name,code,{flag:'wx'});
}
const {makeMedium,ATMOSPHERES,R_TOP}=await import(pathToFileURL(resolve('physics.mjs')));
const {tracePath,seedStats,cyrb128,Xoshiro128ss}=await import(pathToFileURL(resolve('montecarlo.mjs')));
const M=makeMedium(ATMOSPHERES.natural,{tauA:0,rho:0,D:0,HR:Infinity});
M.shells=new Float64Array([M.Rg,R_TOP]);
const buf=new Float64Array(64),fl=new Float64Array(3),res=new Float64Array(2);
const N=50000;
for(const [tau,vza] of [[.25,70],[1,0],[.25,85],[1,85]]){
 const spec={sR:tau/100000,sA:0,aA:0,aO:0,extA:0,E:Math.PI};
 const th=vza*Math.PI/180, dx=Math.sin(th),dy=-Math.cos(th);
 const single=[],total=[],higher=[];
 for(let j=0;j<40;j++){
 const rng=new Xoshiro128ss(cyrb128('spherical/v1/'+tau+'/'+vza+'/'+j));
 let a=0,b=0;
 for(let i=0;i<N;i++){
 tracePath(M,spec,0,R_TOP,0,dx,dy,0,0,1,0,rng,buf,fl,res,false,'segment',0);
 a+=res[0];b+=res[1];
 }
 single.push(a/N);total.push(b/N);higher.push((b-a)/N);
 }
 console.log(JSON.stringify({tau,vza,N,single:seedStats(single),total:seedStats(total),higher:seedStats(higher)}));
}
