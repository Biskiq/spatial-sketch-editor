// Bundle like check.ts. Isolate spectral error on direct light and spatial sampling of single scattering.
import {createSpectralMedium,NATURAL_EARTH_RECIPE} from 'production/medium';
import {integrateRay,RayWorkspace} from 'production/transport';
import {buildColumnTable,segmentColumns,topDistance,transmittanceOf} from 'production/columns';
import {stratifiedBasis,uniformBasis,solarSpectrum,toXyz} from 'production/basis';
import {fieldDirection,fieldRowCenterElevation,sampleFieldData} from 'production/field';
const basis=stratifiedBasis(12),fine=uniformBasis(1),es=[basis,fine].map(b=>solarSpectrum(b,127500));
const frame={up:[0,1,0],north:[0,0,-1],east:[1,0,0]};
const spatial=[],direct=[];
for(const g of [.7,.95]){
 const medium=createSpectralMedium({...NATURAL_EARTH_RECIPE,aerosolOpticalDepth:.4,angstromExponent:1.3,aerosolAlbedo:.93,aerosolScaleHeightMeters:1500,aerosolAsymmetry:g},basis);
 const columns=buildColumnTable(medium),w=new RayWorkspace(12),el=Math.PI/4,sun={direction:fieldDirection(frame,0,el),irradiance:es[0]};
 const y=(az,e)=>toXyz(basis,integrateRay({medium,columns},[0,medium.groundRadius,0],fieldDirection(frame,az,e),Infinity,[sun],w,{orders:'single',segmentSteps:16}).radiance)[1];
 const truth=y(0,el);
 for(const [width,height] of [[48,24],[128,64],[256,128],[512,256]]){
 const data=new Float32Array(width*height*3);
 for(let j=height/2;j<height;j++)for(let k of [0,width-1])data[(j*width+k)*3]=y(2*Math.PI*(k+.5)/width,fieldRowCenterElevation(j,height));
 const v=sampleFieldData({data,width,height},0,el)[0];
 spatial.push({g,width,truth,v,err:100*(v/truth-1)});
 }
}
for(const aod of [0,.4,2,3])for(const alpha of [-.5,1.3,3])for(const D of [0,600])for(const Ha of [200,8000])for(const e of [-400,8000]){
 const m=[basis,fine].map(b=>createSpectralMedium({...NATURAL_EARTH_RECIPE,aerosolOpticalDepth:aod,angstromExponent:alpha,ozoneColumnDobson:D,aerosolScaleHeightMeters:Ha,siteElevationMeters:e},b));
 for(const sun of [0,.25,.5,1,2,3,5,7,10,12,15,20,25,30,45,90]){
 const mu=Math.sin(sun*Math.PI/180),r=m[0].groundRadius,c=segmentColumns(m[0],r,mu,topDistance(m[0],r,mu),4);
 const [y12,y1]=m.map((med,i)=>toXyz(med.basis,transmittanceOf(med,c,new Float64Array(es[i].length)).map((t,j)=>t*es[i][j]))[1]);
 direct.push({aod,alpha,D,Ha,e,sun,y12,y1,err:100*(y12/y1-1)});
 }
}
direct.sort((a,b)=>Math.abs(b.err)-Math.abs(a.err));
console.log(JSON.stringify({spatial,directCount:direct.length,worst:[0,1e-6,.001,.1,1,10,100].map(floor=>({floor,...direct.find(d=>d.y1>=floor)}))},null,2));
