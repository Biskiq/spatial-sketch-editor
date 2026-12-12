// Use the checkout's esbuild as described in the report. Run bundled file with checkout as argv[2].
import {readFileSync} from 'node:fs';
import {createSpectralMedium,NATURAL_EARTH_RECIPE} from 'production/medium';
import {integrateRay,RayWorkspace,adaptiveSteps} from 'production/transport';
import {buildMultipleScatteringTable} from 'production/multiple';
import {buildColumnTable,pathBreakpoints,sampleColumnTable} from 'production/columns';
import {stratifiedBasis,uniformBasis,solarSpectrum,toXyz} from 'production/basis';
const ref=JSON.parse(readFileSync(process.argv[2]+'/apps/editor/tests/e2e/e1-qualification/reference/results.json','utf8')).atmospheres;
const rad=Math.PI/180;
function dir(el,az=0){return [Math.cos(el*rad)*Math.cos(az*rad),Math.sin(el*rad),Math.cos(el*rad)*Math.sin(az*rad)]}
const runs={}, clamps=[], stress=[],single=[];
const b12=stratifiedBasis(12),b1=uniformBasis(1);
for(const [id,atm] of Object.entries(ref)){
 const p=atm.parameters;
 const recipe={...NATURAL_EARTH_RECIPE,siteElevationMeters:p.e,molecularScaleHeightMeters:p.HR,aerosolScaleHeightMeters:p.Ha,aerosolOpticalDepth:p.tauA,angstromExponent:p.alpha,aerosolAlbedo:p.omega,aerosolAsymmetry:p.g,ozoneColumnDobson:p.D};
 const med=createSpectralMedium(recipe,b12),c=buildColumnTable(med),hi=buildColumnTable(med,{width:1024,height:256});
 if(['natural','hazy','dense'].includes(id)){
 let fmax=0;
 buildMultipleScatteringTable(med,c,{observe:({f})=>fmax=Math.max(fmax,...f)});
 clamps.push({id,fmax});
 }
 for(const [basis,columns,steps,key] of [[b12,c,2,'base'],[b12,c,16,'steps'],[b12,hi,16,'cols'],[b1,hi,16,'fine']]){
 const medium=createSpectralMedium(recipe,basis),origin=[0,medium.groundRadius+p.ho,0],w=new RayWorkspace(basis.wavelengths.length);
 const E=solarSpectrum(basis,127500);
 const v=[];
 for(const t of Object.values(atm.sunElevations)){
 const body={direction:dir(t.sunElevation),irradiance:E};
 for(const d of t.directions){
 const y=toXyz(basis,integrateRay({medium,columns},origin,dir(d.elevation,d.relativeAzimuth),Infinity,[body],w,{orders:'single',segmentSteps:steps}).radiance)[1];
 const exact=d.singleDeterministic.Y,total=d.mcTotal.mean.Y;
 const row={id,key,sun:t.sunElevation,el:d.elevation,az:d.relativeAzimuth,y,exact,total,relTotal:100*(y-exact)/total,relSingle:exact>0?100*(y-exact)/exact:null};
 single.push(row);v.push(row);
 }}
 runs[id+'_'+key]=v.sort((a,b)=>Math.abs(b.relTotal)-Math.abs(a.relTotal))[0];
 }
}
for(const scale of [1,8]){
 const med=createSpectralMedium({...NATURAL_EARTH_RECIPE,aerosolOpticalDepth:3,aerosolScaleHeightMeters:200,angstromExponent:3,aerosolAlbedo:1,scatteringScale:scale},b12);
 const r=med.groundRadius,t=pathBreakpoints(med,r,0,1e6)[1],n=adaptiveSteps(med,r,Math.hypot(r,t),t,2);
 stress.push({scale,t,n,firstDtauApprox:(med.aerosolScattering[0]+med.rayleigh[0])*t/n});
}
console.log(JSON.stringify({clamps,stress,runs,single,bands:{nm:Array.from(b12.wavelengths),xyz:Array.from(b12.wavelengths,(_,j)=>Array.from(b12.xyzWeights.slice(j*3,j*3+3))),E:Array.from(solarSpectrum(b12,127500))}}));
