// Run in an empty scratch directory with Node 22+
// node /path/to/probe.mjs /path/to/e1-atmosphere [workerCount] [case filter]
// Writes a local instrumented copy of two reference modules and JSON batches.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const ref=resolve(process.argv[2],'apps/editor/tests/e2e/e1-qualification/reference');
const read=(name,hash)=>{
 const s=readFileSync(resolve(ref,name),'utf8');
 if(createHash('sha256').update(s).digest('hex')!==hash)throw Error('Unexpected reference revision');
 return s;
};
let s=read('montecarlo.mjs','7b862beac28487a85c059330b9865851b10e9a27e64c90794e6bf6ea0e2a0165');
const physics=read('physics.mjs','eb14c0cf61b9b1c80e594fc898cfb3e003bee59914f396d847cfa2ccd8a618f0');
const extended=process.argv[6]==="extended";
const names=['full','iso','Ronly','Aonly','L4','L8','L12','L16','black','directGroundOnly','ord23','through3','through6','through12','single','isoDirect','isoBlack'];
if(!extended)names.length=15;
function sub(a,b){if(s.split(a).length!==2)throw Error('patch '+a);s=s.replace(a,()=>b)}
const bands=process.argv[5]?JSON.parse(readFileSync(resolve(process.argv[5]))).bands:null;
if(bands){
 const probs=bands.xyz.map(([x,y,z],j)=>bands.E[j]*(y+0.2*(x+z)));
 const total=probs.reduce((x,y)=>x+y);
 const pdf=probs.map(p=>p/total);
 sub("    const lambda = LAMBDA_MIN + (LAMBDA_SPAN * (i + rng.next())) / n;",`
    const bands=${JSON.stringify({...bands,pdf})};
    let u=(i+rng.next())/n,jBand=0;
    while(jBand<11&&u>bands.pdf[jBand]){u-=bands.pdf[jBand++];}
    const lambda=bands.nm[jBand];`);
 sub("    const spec = pathSpectral(M, lambda);","    const spec = pathSpectral(M, lambda); spec.E=bands.E[jBand];");
}
// One 50/50 choice per PATH between the physical and isotropic continuation proposals.
// Marginalize species. Every prefix uses balance weights, including before a ground NEE.
// All likelihoods relative to the isotropic angular density. Other path PDFs unchanged.
sub('const _T =',`
const sums=new Float64Array(${names.length}*3);
const ratios=new Float64Array(8);
let cxw,cyw,czw;
function add(i,y){
 sums[3*i]+=y*cxw;sums[3*i+1]+=y*cyw;sums[3*i+2]+=y*czw;
}
const _T =`);
sub('let total = 0, single = 0;',`
let total=0,single=0;
const physical=rng.next()<0.5;
ratios.fill(1);
let prev1=1,prev2=1,hits=0;`);
sub('const mu = rng.next() * ss < ssR ? sampleRayleighCos(rng.next()) : sampleHGCos(rng.next(), g);',`
const mu=physical?(rng.next()*ss<ssR?sampleRayleighCos(rng.next()):sampleHGCos(rng.next(),g)):2*rng.next()-1;
const fa=ssA/ss, fr=ssR/ss, R=4*Math.PI*phaseRayleigh(mu), A=4*Math.PI*phaseHG(mu,g);
nextRatio=fr*R+fa*A;
ratiosNext[0]=nextRatio;ratiosNext[1]=1;ratiosNext[2]=fr*R+fa;ratiosNext[3]=fr+fa*A;
let p0=1,p1=mu,h=1+3*g*mu,gp=g;
for(let l=2;l<=16;l++){
 const p=((2*l-1)*mu*p1-(l-1)*p0)/l;gp*=g;h+=(2*l+1)*gp*p;p0=p1;p1=p;
 if(l%4===0)ratiosNext[3+l/4]=fr*R+fa*h;
}`);
sub('const ratios=new','const ratiosNext=new Float64Array(8);\nconst ratios=new');
sub('let contrib = 0;',`
let contrib=0,nextRatio=1,groundDirect=0;`);
sub('contrib += beta * (rho / Math.PI) * cosS * E * Ts;',`
groundDirect=beta*(rho/Math.PI)*cosS*E*Ts;contrib+=groundDirect;`);
sub(`      total += contrib;
      if (depth === 0) single = contrib;
      break; // escaped: the Sun is a delta source, nothing more is seen`,`      // escape handled after scoring`);
sub('    total += contrib;',`
    if(contrib!==0){
      const w=2/(ratios[0]+1), y=w*contrib, exact=y*ratios[0];
      for(let i=0;i<8;i++)add(i,y*ratios[i]);
      if(!hits){add(8,w*(contrib-groundDirect)*ratios[0]);add(9,exact)${extended?";add(15,y);add(16,w*(contrib-groundDirect))":""}}
      add(10,y*prev1*prev2);
      if(depth<3)add(11,exact);
      if(depth<6)add(12,exact);
      if(depth<12)add(13,exact);
      if(depth===0)add(14,exact);
    }
    if(!collide&&!hitG)break;
    if(collide){for(let i=0;i<8;i++)ratios[i]*=ratiosNext[i]}
    else hits++;
    prev2=prev1;prev1=nextRatio;
    total += contrib;`);
sub('  const atm = task.atmosphere','  sums.fill(0);\n  const atm = task.atmosphere');
sub('    tracePath(M, spec, ox,',`
    cxw=683*LAMBDA_SPAN*scale*cmfX(lambda)/n;
    cyw=683*LAMBDA_SPAN*scale*cmfY(lambda)/n;
    czw=683*LAMBDA_SPAN*scale*cmfZ(lambda)/n;
    tracePath(M, spec, ox,`);
if(bands)sub('    tracePath(M, spec, ox,',`
    cxw=scale*bands.xyz[jBand][0]/(n*bands.pdf[jBand]);
    cyw=scale*bands.xyz[jBand][1]/(n*bands.pdf[jBand]);
    czw=scale*bands.xyz[jBand][2]/(n*bands.pdf[jBand]);
    tracePath(M, spec, ox,`);
sub('    single: [sX / n','    probe:Array.from(sums),single: [sX / n');
for(const [file,src] of [['physics.mjs',physics],['instrumented.mjs',s]]){
 if(existsSync(file)&&readFileSync(file,'utf8')!==src)throw Error('Use an empty directory');
 writeFileSync(file,src)
}
const {Pool}=await import(pathToFileURL(resolve('instrumented.mjs')));
const pool=new Pool(+(process.argv[3]??4));
const jobs=[
 ['hazy',45,15,0,16],['hazy',45,15,180,16],['hazy',45,null,0,20],
 ['dense',45,null,0,20],['dense',45,1,0,24],['natural',45,null,0,16],
 ['natural',-6,90,0,64],['natural',-6,15,180,96],
 ['dense',-6,null,0,96],['natural',-9,1,180,160],
 ['hazy',-6,15,0,32],['aloft',-6,-5,180,80],['aloft',-6,-5,0,64],
 ['natural',-9,90,0,256],['natural',-12,5,0,32],
 ['hazy',45,45,0,32,.95],['hazy',45,40,0,32,.95],['hazy',45,15,180,40,.95],
 ['hazy',45,45,0,40,-.95],['hazy',45,45,0,24],['natural',-12,1,180,384],
 ['dense',0,null,0,128],['natural',-6,null,0,64],['hazy',0,null,0,64],
];
try{
for (const [atmosphereId,sunElevation,viewElevation,relativeAzimuth,N,g] of jobs){
 const label=[atmosphereId,sunElevation,viewElevation??'D',relativeAzimuth].join('_')+(g?'_g'+g:'')+(bands?'_12b':'');
 if((process.argv[4]&&!new RegExp(process.argv[4]).test(label))||existsSync(label+'.json'))continue;
 const task={atmosphereId,sunElevation,viewElevation,relativeAzimuth,mode:viewElevation===null?'diffuse':'view',nPaths:25000,mixU:sunElevation<0?.2:0};
 if(g)task.overrides={g};
 const batches=await Promise.all(Array.from({length:N},(_,i)=>pool.run({...task,seedKey:'probeV1/'+label+'/'+i})));
 writeFileSync(label+'.json',JSON.stringify({task,names,batches:batches.map(b=>b.probe)}));
 console.log(label,Math.round(batches.reduce((s,b)=>s+b.ms,0)/1000),'CPU s');
}
}finally{await pool.close()}
