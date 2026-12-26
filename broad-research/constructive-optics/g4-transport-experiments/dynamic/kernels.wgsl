// Appended to the checkout's ray library. A definite surface blocks a D1 point ray.
// Return status in w: 0 absent, +1 accepted, -1 requires a reference answer.
@compute @workgroup_size(64)
fn shadows(@builtin(global_invocation_id) id: vec3u) {
    if(id.x>=u.count){return;}
    let count=u.count/u.room;
    let i=(id.x/count)*SAMPLESu+id.x%count;
    let origin=bitcast<vec4f>(asked[2u*i]);
    let normal=bitcast<vec4f>(asked[2u*i+1u]).xyz;
    let v=bitcast<vec3f>(u.spare1.xyz)-origin.xyz;
    let d=normalize(v);
    let cosD=dot(normal,d);
    var result=vec4f(0.,0.,0.,origin.w);
    if (origin.w>0. && cosD>0.){
        backsBlock=true;
        let h=answer(origin.xyz,length(v),d);
        if(h.x==0xfffffffeu){
            result=vec4f(bitcast<vec3f>(h.yzw)*cosD/max(dot(v,v),0.01),1.);
        }else if(h.x==0xffffffffu){
            result.w=-1.;
        }
    }
    met[i]=bitcast<vec4u>(result);
}
// --- exchange module
const N=PATCHESu;
const R=SAMPLESu;
struct Params {
    info: vec4u,
    light: vec4f,
    frame: u32, rays:u32, size:u32, copies:u32,
}
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<storage,read> inputX:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> outputX:array<vec4f>;
@group(0) @binding(3) var<storage,read> albedo:array<vec4f>;

@group(0) @binding(5) var<storage,read> indirect:array<vec4f>;
@group(0) @binding(6) var<storage,read_write> initial:array<vec4f>;
@compute @workgroup_size(64)
fn accumulate(@builtin(global_invocation_id) id: vec3u){
    let i=id.x;
    if (i>=N){return;}
    var n=0.;
    var sum=vec3f(0.);
    var missing=0.;
    let count=p.rays/N;
    for(var r=0u;r<count;r++){
        let a=inputX[R*i+r];
        sum+=a.xyz;
        n+=max(0.,a.w);
        missing+=max(0.,-a.w);
    }
    var b=albedo[i].xyz*vec3f(2.,1.,.4)*sum/max(1.,n);
    outputX[i]=vec4f(b,missing);
    initial[i]=vec4f(b+indirect[i].xyz,0.);
}

@group(0) @binding(7) var<storage,read> offsets:array<u32>;
@group(0) @binding(8) var<storage,read> links:array<u32>;
@group(0) @binding(9) var<storage,read> coeff:array<vec4f>;
@group(0) @binding(10) var<storage,read> rhs:array<vec4f>;
@compute @workgroup_size(64)
fn exchange(@builtin(global_invocation_id) id: vec3u){
    let i=id.x;
    if(i>=p.size){return;}
    var x=rhs[i].xyz;
    for(var j=offsets[i];j<offsets[i+1u];j++){
        x+=coeff[j].xyz*inputX[links[j]].xyz;
    }
    outputX[i]=vec4f(x,0.);
}
// Preserve the current indirect predictor, not a temporal blend.
@compute @workgroup_size(64)
fn remember(@builtin(global_invocation_id) id:vec3u){
    let i=id.x;
    if(i<N){ outputX[i]=vec4f(inputX[i].xyz-rhs[i].xyz,0.); }
}
// Stand-in for one lookup and output store. No scene, postprocessing or wait for display.
@compute @workgroup_size(64)
fn writeImage(@builtin(global_invocation_id) id:vec3u){
    let i=id.x;
    if(i<576000u){outputX[i]=inputX[i%p.size];}
}
@compute @workgroup_size(64)
fn combine(@builtin(global_invocation_id) id:vec3u){
    let i=id.x;
    if(i<N){outputX[i]=inputX[i]+p.light.x*indirect[i];}
}
