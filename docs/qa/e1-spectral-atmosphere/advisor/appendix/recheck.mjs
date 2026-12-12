// Reference sampling checks. Run node recheck.mjs /path/to/e1-atmosphere [workers]
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
const dir=resolve(process.argv[2],'apps/editor/tests/e2e/e1-qualification/reference');
const {Pool,seedStats,tQuantile975}=await import(pathToFileURL(resolve(dir,'montecarlo.mjs')));
const pool=new Pool(+(process.argv[3]??3));
const results=JSON.parse(readFileSync(resolve(dir,'results.json'))).atmospheres;
try{
for(const [sun,el,az,neeMode,mixU,N] of [[-9,90,0,'vertex',.35,256],[-6,15,180,'vertex',.2,96],[-12,5,0,'vertex',.35,64],[-9,90,0,'segment',.4,320]]){
 const task={atmosphereId:'natural',mode:'view',sunElevation:sun,viewElevation:el,relativeAzimuth:az,neeMode,mixU,nPaths:25000};
 const r=results.natural.sunElevations[sun].directions.find(d=>d.elevation===el&&d.relativeAzimuth===az).mcTotal;
 const y=(await Promise.all(Array.from({length:N},(_,i)=>pool.run({...task,seedKey:['n2',sun,el,az,neeMode,mixU,i].join('/')})))).map(b=>b.total[1]);
 const stats=seedStats(y),z=(stats.mean-r.mean.Y)/Math.hypot(stats.half95/tQuantile975(N-1),r.half95.Y/tQuantile975(r.seeds-1));
 console.log(JSON.stringify({task,stats,z,ref:r.mean.Y,refHalf:r.half95.Y,maxShare:Math.max(...y)/(N*stats.mean)}));
}
}finally{await pool.close()}
