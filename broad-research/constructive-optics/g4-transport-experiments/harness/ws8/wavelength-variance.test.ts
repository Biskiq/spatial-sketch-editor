import { it } from 'vitest';
import { projection, upsample } from '$lib/render/transport/spectrum';
const N=4000, lo=380, W=400;
const f=(rgb:any,k:number,strata:number)=>{ // E over offset of stratified mean; returns mean, relative second moment (var/mean^2)
  const g=(l:number)=>upsample(rgb,l)*projection(l)[k]!*W; let m=0,s=0;
  for(let i=0;i<N;i++){const u=(i+.5)/N; let a=0; for(let j=0;j<strata;j++) a+=g(lo+W*((j+u)/strata)); a/=strata; m+=a;s+=a*a;} m/=N;s/=N; return [m,(s-m*m)/(m*m)];};
it('x',()=>{ for(const [n,rgb] of [['white',[1,1,1]],['warm',[1,.8,.55]],['blue',[.4,.6,1]]] as any) for(const st of [1,2,4,8,16]) console.log(n,'strata',st,[0,1,2].map(k=>{const [m,v]=f(rgb,k,st);return m!.toFixed(3)+' relvar '+v!.toFixed(4)}).join(' | '));});
