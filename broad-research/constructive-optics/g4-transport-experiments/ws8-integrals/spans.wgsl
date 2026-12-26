// One dispatch produces intervals, another integrates finite line segments.
// Specific to the exhibition's east pane test. Metres. No floating atomics.
struct Draw { slope: vec4f, weight: vec4f }
struct Span { lit: vec2f, amber: vec2f, plinth: vec2f, gain: f32 }
@group(0) @binding(0) var<storage,read> rays:array<Draw>;
@group(0) @binding(1) var<storage,read> corners:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> spans:array<Span>;
@group(0) @binding(3) var<storage,read_write> outY:array<f32>;

fn clip(ab:vec2f,c:f32,m:f32,lo:f32,hi:f32)->vec2f {
  if (m==0.) { return select(vec2f(10.,8.),ab,c>=lo&&c<=hi); }
  let a=(c-lo)/m; let b=(c-hi)/m;
  return vec2f(max(ab.x,min(a,b)),min(ab.y,max(a,b)));
}
fn section(z:f32,dir:vec2f,offset:u32)->vec2f {
  var lo=1e10; var hi=-1e10;
  for(var i=0u;i<8u;i++){
    let p=corners[offset+i]; let a=p.xz-p.y*dir;
    for(var j=1u;j<8u;j*=2u){
      if((i&j)!=0u){continue;}
      let q=corners[offset+i+j]; let b=q.xz-q.y*dir;
      if(z<min(a.y,b.y)||z>max(a.y,b.y)||a.y==b.y){continue;}
      let x=mix(a.x,b.x,(z-a.y)/(b.y-a.y));
      lo=min(lo,x);hi=max(hi,x);
    }
  }
  return vec2f(lo,hi);
}
@compute @workgroup_size(64)
fn project(@builtin(global_invocation_id) id: vec3u){
 let i=id.x; let r=rays[i%128u]; let z=4.2+(f32(i/128u)+.5)/200.;
 let u=r.slope.x; let v=r.slope.y;
 var h=vec2f(8.25,9.25);
 for(var j=0;j<2;j++){
  let xc=13.9+.1*f32(j); let xd=9.3+.2*f32(j);
  h=clip(h,xc*u+.1*f32(j)*r.slope.z,u,.85,2.65);
  h=clip(h,z+xc*v+.1*f32(j)*r.slope.w,v,3.2,5.8);
  h=clip(h,xd*u,u,0.,2.25);
  h=clip(h,z+xd*v,v,3.85,5.15);
 }
 var s:Span;
 if(r.weight.x>0. && h.y>h.x){
  s.lit=h;s.gain=r.weight.x;
  let d=vec2f(1.,v)/u;
  s.amber=section(z,d,0u);s.plinth=section(z,d,8u);
 }
 spans[i]=s;
}
fn intersect(a:vec2f,b:vec2f)->vec2f {
 return vec2f(max(a.x,b.x),min(a.y,b.y));
}
fn widthOf(a:vec2f)->f32 {return max(0.,a.y-a.x);}
@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id: vec3u){
 let i=id.x;
 let x=f32(i%200u);let ab=vec2f(8.25)+vec2f(x,x+1.)/200.;
 var y=0.;
 for(var j=0u;j<128u;j++){
   let p=spans[(i/200u)*128u+j];let w=intersect(p.lit,ab);
   let a=intersect(w,p.amber);let b=intersect(w,p.plinth);
   y+=p.gain*(widthOf(w)-widthOf(a)-widthOf(b)+widthOf(intersect(a,b)));
 }
 outY[i]=y/(ab.y-ab.x);
}
