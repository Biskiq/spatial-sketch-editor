// Original, periodic material fields. Run with node textures.mjs. No image inputs.
import { deflateSync, crc32 } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const n=512
const word=v=>{const b=Buffer.alloc(4);b.writeUInt32BE(v);return b}
function chunk(tag,bytes){
 const data=Buffer.concat([Buffer.from(tag),bytes])
 return Buffer.concat([word(bytes.length),data,word(crc32(data))])
}
const sat=x=>Math.max(0,Math.min(1,x))
function png(name,channels,get){
 const row=1+channels*n, bytes=Buffer.alloc(row*n)
 for(let j=0;j<n;j++)for(let i=0;i<n;i++){
  const v=get(i,j)
  assert.equal(v.length,channels)
  v.forEach((x,k)=>{assert(Number.isFinite(x));bytes[j*row+1+i*channels+k]=Math.round(255*sat(x))})
 }
 const hdr=Buffer.concat([word(n),word(n),Buffer.from([8,channels===1?0:2,0,0,0])])
 writeFileSync(new URL('textures/'+name+'.png',import.meta.url),Buffer.concat([
 Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),chunk('IDAT',deflateSync(bytes)),chunk('IEND',Buffer.alloc(0))]))
}
const mod=(x,d)=>x-Math.floor(x/d)*d
const smooth=x=>x*x*(3-2*x)
function noise(x,y,a,b=a){
 const u=x*a,v=y*b,i=Math.floor(u),j=Math.floor(v),p=smooth(u-i),q=smooth(v-j)
 function at(dx,dy){
  let h=Math.imul(mod(i+dx,a)+23,73856093)^Math.imul(mod(j+dy,b)+57,19349663)
  h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b)
  return ((h^(h>>>16))>>>0)/2147483648-1
 }
 return ((1-p)*at(0,0)+p*at(1,0))*(1-q)+((1-p)*at(0,1)+p*at(1,1))*q
}
const tau=2*Math.PI
const hex=s=>s.match(/../g).map(c=>parseInt(c,16)/255)
function render(id,mm,relief,sample){
 const field=[]
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){
  const u=x/n,v=y/n, [base,k,h,r]=sample(u,v)
  assert(h>=0&&h<=1&&r>=0&&r<=1)
  field.push([hex(base).map(t=>t*k),[h],[r]])
  if(!x||!y){
   const [c,...vals]=sample(u+(x===0?1:0),v+(y===0?1:0))
   assert(c===base&&vals.every((e,i)=>Math.abs(e-[k,h,r][i])<1e-8))
  }
 }
 const height=(x,y)=>field[mod(y,n)*n+mod(x,n)][1][0]*relief
 for(const [i,key] of ['color','height','rough'].entries())png(id+'-'+key,i?1:3,(x,y)=>field[y*n+x][i])
 png(id+'-normal',3,(x,y)=>{
  const dx=(height(x-1,y)-height(x+1,y))*n/(2*mm),dy=(height(x,y+1)-height(x,y-1))*n/(2*mm)
  const m=2*Math.hypot(dx,dy,1)
  return [dx/m+.5,dy/m+.5,1/m+.5]
 })
}
for(const [id,col] of [['lime','dccbac'],['peacock','476b69']])
 render(id,1200,1.6,(u,v)=>{
  const p=noise(u,v,6),s=noise(u+.026*p,v,17),f=noise(u,v,57),g=noise(u,v,211)
  return [col,1+p*.04+s*.034+f*.02+g*.035,.5+.18*s+.13*f+.15*g,.81+.046*f+.05*g]
 })
render('oak',600,1,(u,v)=>{
 const t=v+.038*noise(u,v,2,4)+.004*noise(u,v,5,26)
 const ring=Math.pow(.5+.5*Math.cos(t*tau*48),4)
 const p=noise(u,t,6,92),q=noise(u,t,34,230),r=noise(u,v,4,21)
 return ['aa784f',1-.13*ring+.1*p+.092*q+.068*r,.55-.11*ring+.08*p+.09*q,.47+.06*ring+.05*q]
})
render('quarry',800,5,(u,v)=>{
 const a=4*u,b=4*v,x=mod(a,1),y=mod(b,1)
 const c=noise((Math.floor(a)+.1)/4,(Math.floor(b)+.1)/4,4),g=noise(u,v,190),f=noise(u,v,44)
 const d=200*Math.min(x,1-x,y,1-y)+g*.42,edge=smooth(sat((d-2.5)/3.8))
 return [d<2.5?'b1a28e':'a45941',1+.035*g+.05*f+(d<2.5?0:.072*c),.14+.67*edge+.045*g+.035*f,.79-.18*edge+.045*g]
})
render('ticking',128,.65,(u,v)=>{
 const i=64*mod(u,1),j=64*mod(v,1),x=Math.sin(tau*i/2),y=Math.sin(tau*j/2)
 const p=x*y>0?x*x:y*y,g=noise(u,v,223),stripe=Math.floor(i)
 return [[6,7,10,11,12,13,16,17].includes(stripe)?'536884':'d6c9ae',.95+.07*p+.04*g,.31+.35*p+.085*g,.7+.075*g]
})
