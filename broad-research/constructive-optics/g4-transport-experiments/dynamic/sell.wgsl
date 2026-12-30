// SELL-C-sigma, C=32, sort all rows by length. Write back in original patch order.
@compute @workgroup_size(64)
fn exchange(@builtin(global_invocation_id) id: vec3u){
    let i=id.x;
    if(i>=p.size){return;}
    let row=offsets[3u*i];
    let begin=offsets[3u*i+1u];
    let n=offsets[3u*i+2u];
    var x=rhs[row].xyz;
    for(var k=0u;k<n;k++){
        let j=begin+32u*k;
        x+=coeff[j].xyz*inputX[links[j]].xyz;
    }
    outputX[row]=vec4f(x,0.);
}
