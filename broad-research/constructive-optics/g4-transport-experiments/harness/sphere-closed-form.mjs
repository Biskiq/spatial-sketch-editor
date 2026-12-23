// independent closed form, all internal orders, no shared code with the renderer
const V=(a,b,f)=>a.map((x,i)=>f(x,b[i])),mul=(a,k)=>a.map(x=>x*k),add=(a,b)=>V(a,b,(x,y)=>x+y),cr=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],nr=a=>mul(a,1/Math.hypot(...a));
const sun=nr([-.35,-1,-.2]),a=nr(cr(sun,[1,0,0])),b=cr(sun,a);
function run(R,y,metal,n=1500,m=720){let out=0;const dA=Math.PI*R*R/(n*m);const land=(d,w,N)=>{if(d[1]<0){const t=(y+R*N[1])/-d[1];if(Math.abs(R*N[0]+t*d[0])<6&&Math.abs(R*N[2]+t*d[2])<6)out+=w*dA}};
for(let i=0;i<n;i++){const s2=(i+.5)/n,st=Math.sqrt(s2),c=Math.sqrt(1-s2),eta=1.5,ct=Math.sqrt(1-s2/2.25),rs=(c-eta*ct)/(c+eta*ct),rp=(eta*c-ct)/(eta*c+ct),F=metal?.7+.3*(1-c)**5:(rs*rs+rp*rp)/2,tr=.5**(2*R*ct/.5);
for(let j=0;j<m;j++){const ph=(j+.5)/m*2*Math.PI,r=add(mul(a,st*Math.cos(ph)),mul(b,st*Math.sin(ph)));let N=add(r,mul(sun,-c));land(add(sun,mul(N,2*c)),F,N);if(metal)continue;
let d=add(mul(sun,1/eta),mul(N,c/eta-ct)),w=1-F;for(let k=0;k<14;k++){N=add(N,mul(d,2*ct));w*=tr;land(add(mul(d,eta),mul(N,c-eta*ct)),w*(1-F),N);d=add(d,mul(N,-2*ct));w*=F}}}return out}
console.log('closed-form flux: glass',run(.34,.46,false).toFixed(6),'metal',run(.38,.5,true).toFixed(6));
