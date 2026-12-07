(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const canvas = $('#scene'), ctx = canvas.getContext('2d'), orientCanvas = $('#orientation'), octx = orientCanvas.getContext('2d');
  const minDistance=.35, defaultZoomLimit=100;
  const V = {
    add: (a,b) => a.map((n,i) => n+b[i]), sub: (a,b) => a.map((n,i) => n-b[i]), mul: (a,s) => a.map(n => n*s),
    dot: (a,b) => a.reduce((n,x,i) => n+x*b[i],0), cross: (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],
    norm: a => { const l=Math.hypot(...a); return l>1e-8 ? V.mul(a,1/l) : [0,0,0]; }
  };
  const axes = [[1,0,0],[0,1,0],[0,0,1]], names = ['X','Y','Z'], colours = ['#d86157','#71a957','#769fe2'];
  const clone = o => ({...o, pos:[...o.pos], matrix:o.matrix.map(v=>[...v]), frame:o.frame.map(v=>[...v])});
  const transform = (m,p) => V.add(V.add(V.mul(m[0],p[0]),V.mul(m[1],p[1])),V.mul(m[2],p[2]));
  const rotateVector = (v, axis, a) => V.add(V.add(V.mul(v,Math.cos(a)),V.mul(V.cross(axis,v),Math.sin(a))),V.mul(axis,V.dot(axis,v)*(1-Math.cos(a))));
  const initial = () => [
    {id:'table',name:'Oak table',pos:[-.75,.63,0],matrix:[[1,0,0],[0,1,0],[0,0,1]],frame:[[1,0,0],[0,1,0],[0,0,1]],shape:'table'},
    {id:'vase',name:'Clay vessel',pos:[1.25,.48,.15],matrix:[[1,0,0],[0,1,0],[0,0,1]],frame:[[1,0,0],[0,1,0],[0,0,1]],shape:'vase'},
    {id:'plinth',name:'Stone plinth',pos:[.75,.26,-1.35],matrix:[[1,0,0],[0,1,0],[0,0,1]],frame:[[1,0,0],[0,1,0],[0,0,1]],shape:'plinth'}
  ];
  let objects=initial(), selected='table', tool='select', operation=null, drag=null, snap=false, orientation='Global', camera={target:[0,.55,0],yaw:.72,pitch:.56,distance:7.7,projection:'Perspective',aligned:''};
  let lastOperation=null;
  let width=0,height=0,lastPointer=null, drawnHandles=[], orientationHits=[], orientationHover=null;
  let hoverSubject=null, compassHovered=false;
  const champagne='#E6C78D', ivory='#f7f3e8', graphite='#292b29';
  const mask=document.createElement('canvas'), maskCtx=mask.getContext('2d'), edgeCanvas=document.createElement('canvas'), edgeCtx=edgeCanvas.getContext('2d');
  const object = () => objects.find(o=>o.id===selected);
  const localAxis = (o,i) => o.frame[i];
  const axisVector = (o,i,frame=orientation) => frame==='Local' ? localAxis(o,i) : axes[i];
  function basis() {
    const c=Math.cos(camera.pitch);
    const forward=[-c*Math.sin(camera.yaw),-Math.sin(camera.pitch),-c*Math.cos(camera.yaw)];
    // Orthographic zoom sets magnification. Its depth plane stays clear of the working volume.
    const eyeDistance=camera.projection==='Orthographic'?camera.orthoEyeDistance??defaultZoomLimit:camera.distance;
    const eye=V.sub(camera.target,V.mul(forward,eyeDistance));
    let right=V.cross(forward,[0,1,0]);
    if (Math.hypot(...right)<.00001) right=[Math.cos(camera.yaw),0,-Math.sin(camera.yaw)];
    right=V.norm(right); const up=V.norm(V.cross(right,forward));
    return {eye,forward,right,up};
  }
  function project(p) {
    const b=basis(), v=V.sub(p,b.eye), depth=V.dot(v,b.forward);
    const factor=camera.projection==='Perspective' ? height*.95/Math.max(depth,.05) : height*.95/camera.distance;
    return {x:width/2+V.dot(v,b.right)*factor,y:height/2-V.dot(v,b.up)*factor,depth,factor};
  }
  // The local derivative of the projection at the pivot gives the gesture its
  // screen Jacobian. Sampling one world unit gave different sensitivity at close zoom.
  function screenVector(v,at) {
    const p=project(at),b=basis();
    const depthSlope=camera.projection==='Perspective'?V.dot(v,b.forward)/Math.max(.05,p.depth):0;
    return [
      V.dot(v,b.right)*p.factor-(p.x-width/2)*depthSlope,
      -V.dot(v,b.up)*p.factor-(p.y-height/2)*depthSlope
    ];
  }
  // Intersect the pointer ray with the plane through the pivot, normal to the rotation axis.
  function rotationRay(p,pivot,axis){
    const b=basis(),x=(p.x-width/2)/(height*.95),y=-(p.y-height/2)/(height*.95);
    const origin=camera.projection==='Perspective'?b.eye:V.add(b.eye,V.add(V.mul(b.right,x*camera.distance),V.mul(b.up,y*camera.distance)));
    const direction=camera.projection==='Perspective'?V.norm(V.add(b.forward,V.add(V.mul(b.right,x),V.mul(b.up,y)))):b.forward;
    const denominator=V.dot(direction,axis);if(Math.abs(denominator)<.12)return null;
    const t=V.dot(V.sub(pivot,origin),axis)/denominator;if(t<=0)return null;
    const radial=V.sub(V.add(origin,V.mul(direction,t)),pivot);return Math.hypot(...radial)>.02?V.norm(radial):null;
  }
  function resize() { const r=canvas.getBoundingClientRect(), d=window.devicePixelRatio||1; width=r.width;height=r.height; canvas.width=Math.round(width*d);canvas.height=Math.round(height*d);ctx.setTransform(d,0,0,d,0,0); render(); }
  function poly(points,fill,stroke,widthLine=1) { if(points.some(p=>p.depth<=.05))return;ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();if(fill){ctx.fillStyle=fill;ctx.fill();}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=widthLine;ctx.stroke();} }
  function line(a,b,color,w=1,dash=[]) {ctx.beginPath();ctx.setLineDash(dash);ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.strokeStyle=color;ctx.lineWidth=w;ctx.stroke();ctx.setLineDash([]);}
  function worldPoint(o,p) {return V.add(o.pos,transform(o.matrix,p));}
  const boxes = {
    table:[{c:[0,.13,0],s:[1.45,.14,.78],colors:['#bf956d','#a77a53','#d6b18a']},{c:[-.60,-.34,-.27],s:[.12,.82,.12],colors:['#8e6b4c','#79583e','#b38d65']},{c:[.60,-.34,-.27],s:[.12,.82,.12],colors:['#8e6b4c','#79583e','#b38d65']},{c:[-.60,-.34,.27],s:[.12,.82,.12],colors:['#8e6b4c','#79583e','#b38d65']},{c:[.60,-.34,.27],s:[.12,.82,.12],colors:['#8e6b4c','#79583e','#b38d65']}],
    plinth:[{c:[0,0,0],s:[.8,.52,.65],colors:['#b4b3a3','#989c90','#d6d3c3']}]
  };
  const faces=[[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]];
  function boxVertices(o,box){
    return Array.from({length:8},(_,i)=>worldPoint(o,box.c.map((n,j)=>n+box.s[j]*((i>>j)&1?.5:-.5))));
  }
  function boxFaces(o,box){const pts=boxVertices(o,box).map(project);return faces.map((f,i)=>({points:f.map(n=>pts[n]),depth:f.reduce((n,k)=>n+pts[k].depth,0)/4,fill:box.colors[i===3?2:i===1||i===5?0:1],id:o.id}));}
  function vaseRings(o){
    const segments=18,profile=[[-.47,.18],[-.39,.29],[-.16,.38],[.14,.34],[.31,.20],[.42,.18],[.46,.21]];
    return profile.map(([y,r])=>Array.from({length:segments},(_,i)=>{
      const angle=i*2*Math.PI/segments;
      return worldPoint(o,[Math.cos(angle)*r,y,Math.sin(angle)*r]);
    }));
  }
  function vaseFaces(o){
    const rings=vaseRings(o).map(ring=>ring.map(project)),out=[];
    for(let j=0;j<rings.length-1;j++)for(let i=0;i<rings[j].length;i++){
      const k=(i+1)%rings[j].length,pts=[rings[j][i],rings[j][k],rings[j+1][k],rings[j+1][i]];
      out.push({points:pts,depth:pts.reduce((n,p)=>n+p.depth,0)/4,fill:['#ad7961','#c79272','#ba8469'][i%3],id:o.id});
    }
    return out;
  }
  function sceneFaces() {let all=[];for(const o of objects){if(o.shape==='vase')all.push(...vaseFaces(o));else boxes[o.shape].forEach(b=>all.push(...boxFaces(o,b)));}return all.sort((a,b)=>b.depth-a.depth);}
  function clipNear(points) {
    const b=basis(),near=.06;
    const depth=p=>V.dot(V.sub(p,b.eye),b.forward);
    const result=[];
    let previous=points.at(-1), previousDepth=depth(previous);
    for(const point of points){
      const currentDepth=depth(point);
      if((previousDepth>=near)!==(currentDepth>=near)){
        result.push(V.add(previous,V.mul(V.sub(point,previous),(near-previousDepth)/(currentDepth-previousDepth))));
      }
      if(currentDepth>=near)result.push(point);
      previous=point;previousDepth=currentDepth;
    }
    return result;
  }
  function worldLine(a,b,color,weight=1,dash=[]){
    const start=project(a),end=project(b),near=.06;
    if(start.depth<near&&end.depth<near)return;
    if(start.depth<near||end.depth<near){
      const cut=project(V.add(a,V.mul(V.sub(b,a),(near-start.depth)/(end.depth-start.depth))));
      line(start.depth<near?cut:start,end.depth<near?cut:end,color,weight,dash);
    }else line(start,end,color,weight,dash);
  }
  function floor(){
    const corners=clipNear([[-7,0,-7],[7,0,-7],[7,0,7],[-7,0,7]]);
    if(corners.length)poly(corners.map(project),'#bebeb6');
    for(let i=-6;i<=6;i+=2){
      worldLine([i,0,-7],[i,0,7],'#54575032');
      worldLine([-7,0,i],[7,0,i],'#54575032');
    }
  }
  function segmentDistance(p,a,b){const x=b.x-a.x,y=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));return Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y);}
  function inkPath(points,color,weight=1){
    ctx.beginPath();
    points.forEach((p,i)=>{
      if(i&&p.depth>.05&&points[i-1].depth>.05)ctx.lineTo(p.x,p.y);
      else if(p.depth>.05)ctx.moveTo(p.x,p.y);
    });
    ctx.lineJoin='round';ctx.lineCap='round';
    ctx.strokeStyle='#252622cc';ctx.lineWidth=weight+1.8;ctx.stroke();
    ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.stroke();
  }
  function projectedArc(pivot,radial,normal,radius,start,sweep,segments){
    return Array.from({length:segments+1},(_,i)=>project(V.add(
      pivot,V.mul(rotateVector(radial,normal,start+sweep*i/segments),radius)
    )));
  }
  function dot(p,radius,color){
    ctx.beginPath();ctx.arc(p.x,p.y,radius,0,Math.PI*2);
    ctx.strokeStyle=graphite;ctx.lineWidth=1.6;ctx.stroke();
    ctx.fillStyle=color;ctx.fill();
  }
  function handles(o){
    drawnHandles=[];
    if(!['move','rotate','scale'].includes(tool)||operation)return;
    const p=project(o.pos);
    if(p.depth<=.05)return;
    const pixels=Math.min(63,Math.min(width,height)*.19), view=basis();
    for(let i=0;i<3;i++){
      const axis=axisVector(o,i);
      if(tool==='rotate'){
        const radial=axisVector(o,(i+1)%3);
        const depthSlope=camera.projection==='Perspective'
          ?Math.hypot(V.dot(radial,view.forward),V.dot(V.cross(axis,radial),view.forward))/p.depth:0;
        const radius=pixels/(p.factor+pixels*depthSlope);
        const points=projectedArc(o.pos,radial,axis,radius,0,Math.PI*2,64);
        inkPath(points,colours[i],1.45);
        drawnHandles.push({kind:'ring',axis:i,points});
        continue;
      }
      const projectedLength=Math.hypot(...screenVector(axis,o.pos));
      if(projectedLength<p.factor*.5)continue;
      const depthSlope=camera.projection==='Perspective'?V.dot(axis,view.forward)/p.depth:0;
      const denominator=projectedLength-pixels*depthSlope;
      if(denominator<=0)continue;
      const end=project(V.add(o.pos,V.mul(axis,pixels/denominator)));
      if(end.depth<=.05)continue;
      const gap=13/pixels;
      const start={...p,x:p.x+(end.x-p.x)*gap,y:p.y+(end.y-p.y)*gap};
      inkPath([start,end],colours[i],1.45);
      if(tool==='scale'){
        ctx.fillStyle=colours[i];ctx.strokeStyle=graphite;ctx.lineWidth=1.5;
        ctx.fillRect(end.x-3.5,end.y-3.5,7,7);ctx.strokeRect(end.x-3.5,end.y-3.5,7,7);
      }else{
        const angle=Math.atan2(end.y-p.y,end.x-p.x);
        const pointAt=(distance,offset)=>({x:end.x+Math.cos(angle+offset)*distance,y:end.y+Math.sin(angle+offset)*distance,depth:end.depth});
        poly([pointAt(4,0),pointAt(6,2.51),pointAt(6,-2.51)],colours[i],graphite,1.3);
      }
      drawnHandles.push({kind:'axis',axis:i,a:start,b:end,pivot:p});
    }
  }
  function scaleInk(op,origin){
    const factor=op.scaleFactor??1;
    if(!Number.isFinite(factor))return;
    const pivot=op.before.pos;
    const startRadius=Math.hypot(op.start.x-origin.x,op.start.y-origin.y);
    const reference=op.scaleReference?.radius??(op.constraint||op.awaitPointer||startRadius<=12?44:startRadius);
    if(op.constraint&&!op.plane){
      // The axis gesture measures signed displacement, so use two transverse
      // ticks at scaled offsets instead of implying a pointer radius.
      const axis=axisVector(op.before,op.axis,op.frame);
      for(const sign of [-1,1]){
        const p=project(V.add(pivot,V.mul(axis,sign*factor*reference/origin.factor)));
        const vx=p.x-origin.x,vy=p.y-origin.y;
        const length=Math.hypot(vx,vy);
        if(length<6||p.depth<=.05)continue;
        const dx=-vy/length*4,dy=vx/length*4;
        inkPath([{...p,x:p.x-dx,y:p.y-dy},{...p,x:p.x+dx,y:p.y+dy}],colours[op.axis]);
      }
      return;
    }
    if(op.constraint){
      const axis=axisVector(op.before,op.axis,op.frame);
      const radial=axisVector(op.before,(op.axis+1)%3,op.frame);
      const pixelsPerUnit=origin.factor;
      for(let i=0;i<4;i++){
        inkPath(projectedArc(pivot,radial,axis,factor*reference/pixelsPerUnit,Math.PI/4+i*Math.PI/2-.15,.30,10),ivory);
      }
      return;
    }
    // The near-pivot gesture is linear. Its marks use a stable reference radius
    // and show the resulting factor, independent of the pointer's distance.
    const radius=reference*factor;
    if(!Number.isFinite(radius)||radius<5)return;
    for(let i=0;i<4;i++){
      const angle=Math.PI/4+i*Math.PI/2,span=Math.min(.25,8/radius);
      const points=Array.from({length:9},(_,j)=>{
        const t=angle+span*(j/4-1);
        return {...origin,x:origin.x+Math.cos(t)*radius,y:origin.y+Math.sin(t)*radius};
      });
      inkPath(points,ivory,.9);
    }
  }
  function feedback(){
    if(!operation)return;
    const op=operation,pivot=op.before.pos,origin=project(pivot);
    if(origin.depth<=.05)return;
    if(op.constraint&&op.type!=='rotate'&&!op.error){
      const ids=op.plane?[0,1,2].filter(i=>i!==op.axis):[op.axis];
      for(const i of ids){
        const axis=axisVector(op.before,i,op.frame),length=Math.hypot(...screenVector(axis,pivot));
        if(length<origin.factor*.14)continue;
        const distance=Math.min(6,Math.min(width,height)*.33/length);
        worldLine(V.sub(pivot,V.mul(axis,distance)),V.add(pivot,V.mul(axis,distance)),colours[i],1,[5,4]);
      }
      if(op.plane&&op.type==='move'){
        const [a,b]=ids.map(i=>V.mul(axisVector(op.before,i,op.frame),21/origin.factor));
        const corners=[V.add(pivot,a),V.add(pivot,V.add(a,b)),V.add(pivot,b)].map(project);
        inkPath(corners,ivory,.8);
      }
    }
    if(op.error)return;
    if(op.type==='scale')scaleInk(op,origin);
    if(op.type==='rotate'&&op.rotateRay&&Math.abs(op.angle||0)>.01){
      // A complete turn needs one trace, with an endpoint showing the signed
      // remainder. Exact degrees and the revolution count stay in the readout.
      const sweep=(op.angle%360)*Math.PI/180,full=Math.abs(op.angle)>=360;
      const visibleSweep=full?Math.sign(op.angle)*Math.PI*2:sweep;
      const color=op.constraint?colours[op.axis]:ivory;
      const reference=Math.min(66,Math.min(width,height)*.20)/origin.factor;
      const arc=projectedArc(pivot,op.rotateRay,op.rotateAxis,reference,0,visibleSweep,Math.max(4,Math.ceil(Math.abs(visibleSweep)*12)));
      inkPath(arc,color,1.05);
      const end=projectedArc(pivot,op.rotateRay,op.rotateAxis,reference,sweep,0,1)[0];
      if(end.depth>.05)dot(end,2.1,color);
    }
  }
  const viewNames=[['left','right'],['bottom','top'],['back','front']];
  const compassSize=110, compassCenter=compassSize/2;
  const compassHint='Drag to orbit · select a signed axis to align';
  function drawOrientation(){
    const rect=orientCanvas.getBoundingClientRect(),density=window.devicePixelRatio||1;
    const pixels=Math.round(rect.width*density);
    if(!pixels)return;
    if(orientCanvas.width!==pixels||orientCanvas.height!==pixels)orientCanvas.width=orientCanvas.height=pixels;
    octx.setTransform(pixels/compassSize,0,0,pixels/compassSize,0,0);
    octx.clearRect(0,0,compassSize,compassSize);
    const {right,up,forward}=basis();
    const ends=axes.flatMap((axis,i)=>[-1,1].map(sign=>({
      axis:i,sign,view:viewNames[i][sign>0?1:0],depth:V.dot(axis,forward)*sign,
      x:compassCenter+V.dot(axis,right)*sign*34,
      y:compassCenter-V.dot(axis,up)*sign*34,
      radius:sign>0?8:9
    }))).sort((a,b)=>a.depth-b.depth);
    orientationHits=[];
    for(const end of ends){
      // Anchor every spoke to its true projection. Fan out only labels whose targets collide.
      end.anchorX=end.x;end.anchorY=end.y;
      const clear=(x,y)=>orientationHits.every(p=>Math.hypot(x-p.x,y-p.y)>=end.radius+p.radius+6);
      const radial=Math.atan2(end.y-compassCenter,end.x-compassCenter);
      for(let offset=4;!clear(end.x,end.y)&&offset<=44;offset+=4){
        for(const turn of [0,1,-1,2,-2,3,-3,4]){
          const angle=radial+turn*Math.PI/4;
          const x=end.anchorX+Math.cos(angle)*offset,y=end.anchorY+Math.sin(angle)*offset;
          if(x<11||x>99||y<11||y>99||!clear(x,y))continue;
          end.x=x;end.y=y;break;
        }
      }
      orientationHits.push(end);
    }
    const stroke=(a,b,color,weight)=>{
      octx.beginPath();octx.moveTo(a.x,a.y);octx.lineTo(b.x,b.y);
      octx.strokeStyle=color;octx.lineWidth=weight;octx.stroke();
    };
    const center={x:compassCenter,y:compassCenter};
    if(compassHovered||orientationDrag){
      const radius=Math.max(...ends.map(end=>{
        const aligned=camera.aligned.toLowerCase()===end.view;
        return Math.hypot(end.x-center.x,end.y-center.y)+end.radius+(aligned?5:2);
      }));
      octx.beginPath();octx.arc(center.x,center.y,radius,0,Math.PI*2);
      octx.fillStyle='#b7c4a34d';octx.fill();
    }
    for(const end of [...ends].reverse()){
      const anchor={x:end.anchorX,y:end.anchorY},colour=colours[end.axis];
      stroke(center,anchor,'#232723b8',2.8);
      stroke(center,anchor,colour,1.2);
      if(end.x!==end.anchorX||end.y!==end.anchorY){
        stroke(anchor,end,'#252822cb',2);
        stroke(anchor,end,'#f3f0e4',.85);
      }
    }
    for(const end of [...ends].reverse()){
      const current=camera.aligned.toLowerCase()===end.view;
      const hover=orientationHover?.view===end.view;
      if(current){
        octx.beginPath();octx.arc(end.x,end.y,end.radius+2.8,0,Math.PI*2);
        octx.strokeStyle='#252822';octx.lineWidth=2.5;octx.stroke();
        octx.strokeStyle='#f4f1e7';octx.lineWidth=1.1;octx.stroke();
      }
      octx.beginPath();octx.arc(end.x,end.y,end.radius,0,Math.PI*2);
      octx.fillStyle=end.sign>0?colours[end.axis]:'#262a25';octx.fill();
      octx.strokeStyle=end.sign>0?'#262a25':colours[end.axis];octx.lineWidth=1.15;octx.stroke();
      if(hover&&!current){octx.strokeStyle='#f4f1e7';octx.lineWidth=1.1;octx.stroke();}
      octx.fillStyle=end.sign>0?'#1a1d18':'#f4f1e7';
      octx.font=`700 ${end.sign>0?10:8}px system-ui`;
      octx.textAlign='center';octx.textBaseline='middle';
      octx.fillText((end.sign<0?'−':'')+names[end.axis],end.x,end.y+.4);
    }
  }
  function hitOrientation(e){
    const {left,top,width:edge}=orientCanvas.getBoundingClientRect();
    const x=(e.clientX-left)*compassSize/edge,y=(e.clientY-top)*compassSize/edge;
    let closest=null,distance=Infinity;
    for(const end of orientationHits){
      const d=Math.hypot(x-end.x,y-end.y);
      if(d<distance&&d<=end.radius+4){closest=end;distance=d;}
    }
    return closest;
  }
  function selectionOutline(faces,subject,active){
    if(mask.width!==Math.ceil(width)||mask.height!==Math.ceil(height)){mask.width=edgeCanvas.width=Math.ceil(width);mask.height=edgeCanvas.height=Math.ceil(height);}const m=maskCtx;m.clearRect(0,0,mask.width,mask.height);m.globalCompositeOperation='source-over';
    for(const f of faces){if(f.points.some(p=>p.depth<=.05))continue;m.beginPath();f.points.forEach((p,i)=>i?m.lineTo(p.x,p.y):m.moveTo(p.x,p.y));m.closePath();m.globalCompositeOperation=f.id===subject?'source-over':'destination-out';m.fillStyle='#fff';m.fill();}
    const edge=(radius,color)=>{const c=edgeCanvas,x=edgeCtx;x.clearRect(0,0,c.width,c.height);x.globalCompositeOperation='source-over';for(let dx=-radius;dx<=radius;dx++)for(let dy=-radius;dy<=radius;dy++)if(dx*dx+dy*dy<=radius*radius)x.drawImage(mask,dx,dy);x.globalCompositeOperation='destination-out';x.drawImage(mask,0,0);x.globalCompositeOperation='source-in';x.fillStyle=color;x.fillRect(0,0,c.width,c.height);ctx.drawImage(c,0,0);};
    if(active){edge(2,'#282820db');edge(1,champagne);}
    else edge(1,'#f7f3e8ad');
  }
  function render(){
    if(!width||!height)return;
    const background=ctx.createLinearGradient(0,0,0,height);
    background.addColorStop(0,'#797e7b');
    background.addColorStop(.55,'#b5b8b1');
    background.addColorStop(1,'#d6d4c9');
    ctx.fillStyle=background;ctx.fillRect(0,0,width,height);
    floor();
    const faces=sceneFaces();
    for(const face of faces)poly(face.points,face.fill,'#35362e55',.8);
    const o=object();
    if(!operation&&hoverSubject&&hoverSubject!==selected)selectionOutline(faces,hoverSubject,false);
    if(o){
      selectionOutline(faces,selected,true);
      feedback();handles(o);
      const pivot=project(o.pos);
      if(pivot.depth>.05)dot(pivot,operation?3:2.5,champagne);
    }else drawnHandles=[];
    canvas.dataset.gesture=operation?.type||(drag?.kind==='orbit'||drag?.kind==='pan'?'navigation':'');
    drawOrientation();updateUI();
  }
  const fmt=n=>Math.abs(n)<.0005?'0.00':n.toFixed(2);
  function updateUI(){const o=object();$$('[data-object]').forEach(b=>b.classList.toggle('selected',b.dataset.object===selected));$$('[data-tool]').forEach(b=>{const a=b.dataset.tool===tool;b.classList.toggle('active',a);b.setAttribute('aria-pressed',String(a));});$('#object-name').textContent=o?.name||'Nothing selected';$('#position-value').textContent=o?o.pos.map((v,i)=>`${names[i]} ${fmt(v)}`).join('  '):'—';$('#rotation-value').textContent=o?'Object frame':'—';$('#scale-value').textContent=o?o.matrix.map((v,i)=>`${names[i]} ${fmt(Math.hypot(...v))}×`).join('  '):'—';$('#status-orientation').textContent=orientation;const frameTitle=o?'Frame selected':'Frame all';$('#frame').title=frameTitle+' (Numpad .)';$('#frame').setAttribute('aria-label',frameTitle);$('#status-snap').textContent=`Snap ${snap?'on':'off'}`;$('#snap').setAttribute('aria-pressed',String(snap));$('#snap b').textContent=snap?'On':'Off';$('#projection').setAttribute('aria-label',`Toggle projection, currently ${camera.projection}`);$('#projection').title=`Switch to ${camera.projection==='Perspective'?'orthographic':'perspective'} (Numpad 5)`;$('#projection').dataset.projection=camera.projection.toLowerCase();$('#view-label').textContent=[camera.aligned,camera.projection].filter(Boolean).join(' · ');
    const opEl=$('#operation');opEl.hidden=!operation;
    $('#edit-active').hidden=!operation;
    $('#last-operation').hidden=!!operation||!lastOperation;
    if(operation){
      const op=operation,input=$('#exact-value');
      $('#operation-name').textContent={move:'Move:',rotate:'Rotation:',scale:'Scale:'}[op.type];
      const unit=op.type==='move'?'m':op.type==='rotate'?'°':'×';$('#operation-unit').textContent=unit;
      if(document.activeElement!==input)input.value=op.numeric!==''?op.numeric:op.display.replace(/\s*(m|°|×)$/,'');input.style.width=`${Math.max(5,Math.min(14,input.value.length+1))}ch`;
      input.setAttribute('aria-label',`Exact ${op.type} ${op.type==='move'?'distance in metres':op.type==='rotate'?'angle in degrees':'factor'}`);
      $('#operation-detail').textContent=(op.constraint?`${op.frame} ${op.plane?names.filter((_,i)=>i!==op.axis).join('')+' plane':names[op.axis]}`:op.type==='rotate'?'View axis':op.type==='move'?'View plane':'Uniform')+(op.axisFallback?' · horizontal drag':op.type==='rotate'&&op.rotationFallback?' · '+op.rotationFallback:op.type==='scale'&&op.scaleReference?.fallback?' · diagonal drag':'');
      $('#operation-error').hidden=!op.error;$('#operation-error').textContent=op.error||'';$('#confirm').disabled=!!op.error;
      const constraint=$('#constraint-select');constraint.value=op.constraint?(op.plane?'plane-':'')+names[op.axis].toLowerCase():'free';[...constraint.options].forEach(option=>option.hidden=op.type==='rotate'&&option.value.startsWith('plane-'));
      $('#status').textContent='X / Y / Z constrain · Enter accept · Esc cancel';
    }else $('#status').textContent=o?`${o.name} selected · G Move · R Rotate · S Scale`:'Select an object · G Move · R Rotate · S Scale';}

  function hitObject(p){
    const faces=sceneFaces(),ratio=window.devicePixelRatio||1;
    for(let i=faces.length-1;i>=0;i--){
      const face=faces[i];
      if(face.points.some(v=>v.depth<=.05))continue;
      ctx.beginPath();
      face.points.forEach((v,j)=>j?ctx.lineTo(v.x,v.y):ctx.moveTo(v.x,v.y));
      ctx.closePath();
      if(ctx.isPointInPath(p.x*ratio,p.y*ratio))return face.id;
    }
    return null;
  }
  function hitHandle(p){
    let hit=null,nearest=9;
    for(const handle of drawnHandles){
      let distance=Infinity;
      if(handle.kind==='axis'){
        if(Math.hypot(p.x-handle.pivot.x,p.y-handle.pivot.y)>10)distance=segmentDistance(p,handle.a,handle.b);
      }else for(let i=1;i<handle.points.length;i++){
        const a=handle.points[i-1],b=handle.points[i];
        if(a.depth>.05&&b.depth>.05)distance=Math.min(distance,segmentDistance(p,a,b));
      }
      if(distance<nearest){hit=handle.axis;nearest=distance;}
    }
    return hit;
  }
  function point(e){const r=canvas.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
  function start(type,p,axis=null,dragging=false,deferPointer=false){
    const o=object();
    if(!o){
      $('#status').textContent='Select an object before starting a transform';
      return;
    }
    closeAdjustment();
    const at=p||lastPointer;
    const start=at||{x:width/2+80,y:height/2};
    operation={
      type,before:clone(o),start:{...start},pointer:{...start},physical:{...start},
      awaitPointer:deferPointer||!at,axis,plane:false,constraint:axis!==null,frame:orientation,cycle:0,
      numeric:'',display:{scale:'1.00×',rotate:'0.0°',move:'0.00 m'}[type],
      dragging,ctrl:false,error:'',direction:null,axisMapping:null,axisFallback:false
    };
    render();
  }
  // Keep one screen mapping for each constrained gesture; nearly end-on axes use
  // horizontal motion at the view's ordinary world-units-per-pixel sensitivity.
  function axisAmount(op,base,dx,dy,units){
    const key=`${op.axis}:${op.frame}`;
    if(!op.axisMapping||op.axisMapping.key!==key){
      const s=screenVector(axisVector(base,op.axis,op.frame),base.pos),length=Math.hypot(...s);
      const fallback=length*units<.5;
      op.axisMapping={key,s,length,fallback};
    }
    const m=op.axisMapping;op.axisFallback=m.fallback;
    return m.fallback?dx*units:(dx*m.s[0]+dy*m.s[1])/(m.length*m.length);
  }
  function apply(){if(!operation)return;const op=operation,base=op.before,o=clone(base),dx=op.pointer.x-op.start.x,dy=op.pointer.y-op.start.y,effectiveSnap=snap!==op.ctrl;const number=op.numeric===''?null:exactNumber(op.numeric);
    op.error=op.numeric!==''&&number===null?'Enter a complete number or clear it':op.type==='scale'&&number!==null&&number<=0?'Scale must be greater than zero; enter a positive multiplier':'';
    if(op.error){render();return;}
    op.axisFallback=false;
    const step=(v,s)=>effectiveSnap?Math.round(v/s)*s:v;
    const units=camera.projection==='Perspective'?Math.max(project(base.pos).depth,.05)/(height*.95):camera.distance/(height*.95);
    if(op.type==='move'){
      let delta,amount,axis;
      if(op.constraint&&!op.plane){
        axis=axisVector(base,op.axis,op.frame);
        const pointerAmount=axisAmount(op,base,dx,dy,units);
        amount=number??step(pointerAmount,.25);
        delta=V.mul(axis,amount);
      }else{
        const view=basis();
        let a=view.right,b=view.up,u=dx*units,v=-dy*units;
        if(op.constraint){
          const idx=[0,1,2].filter(i=>i!==op.axis);
          a=axisVector(base,idx[0],op.frame);
          b=axisVector(base,idx[1],op.frame);
          const sa=screenVector(a,base.pos),sb=screenVector(b,base.pos),det=sa[0]*sb[1]-sa[1]*sb[0];
          if(Math.abs(det)*units*units<.15){
            op.error='Plane is edge-on. Choose an axis, or cancel and change the view.';
            render();
            return;
          }
          u=(dx*sb[1]-dy*sb[0])/det;
          v=(dy*sa[0]-dx*sa[1])/det;
        }
        if(Math.hypot(u,v)>1e-5&&(!op.direction||number===null))
          op.direction=V.norm(V.add(V.mul(a,u),V.mul(b,v)));
        if(number!==null){
          if(!op.direction&&number!==0){
            op.error='Move the pointer to set a direction, or choose an axis.';
            render();
            return;
          }
          axis=op.direction??a;
          delta=V.mul(axis,number);
        }else{
          delta=V.add(V.mul(a,step(u,.25)),V.mul(b,step(v,.25)));
          axis=V.norm(delta);
        }
        amount=number??Math.hypot(...delta);
      }
      op.display=`${fmt(amount)} m`;
      op.recipe={amount,axis};o.pos=V.add(base.pos,delta);
    }else if(op.type==='rotate'){
      const pivot=project(base.pos),sx=op.start.x-pivot.x,sy=op.start.y-pivot.y;
      const px=op.pointer.x-pivot.x,py=op.pointer.y-pivot.y, view=basis();
      const axis=op.constraint?axisVector(base,op.axis,op.frame):view.forward;
      const facing=V.dot(axis,view.forward),sign=facing<0?-1:1,radial=Math.hypot(sx,sy)>12;
      const from=radial?rotationRay(op.start,base.pos,axis):null;
      const clearOfPivot=Math.hypot(px,py)>8;
      const to=radial&&clearOfPivot?rotationRay(op.pointer,base.pos,axis):null;
      const mode=from&&to?'ray':radial&&clearOfPivot&&Math.abs(facing)>=.2?'screen':'linear';
      const guideBasis=Math.abs(V.dot(axis,view.right))>.85?view.up:view.right;
      const guideRadial=from||V.norm(V.sub(guideBasis,V.mul(axis,V.dot(guideBasis,axis))));
      const raw=mode==='ray'?Math.atan2(V.dot(axis,V.cross(from,to)),V.dot(from,to))*180/Math.PI:mode==='screen'?(Math.atan2(py,px)-Math.atan2(sy,sx))*180/Math.PI*sign:dx*.6*sign;
      const key=`${op.constraint?`${op.axis}:${op.frame}`:'view'}:${mode}`;
      // Unwrap each pointer sample; switching constraint or fallback reanchors the
      // same accumulated amount rather than silently discarding completed turns.
      if(!op.rotationSample)op.rotationSample={key,last:raw,total:raw};
      else if(op.rotationSample.key!==key){op.rotationSample.key=key;op.rotationSample.last=raw;}
      else{let delta=raw-op.rotationSample.last;if(mode!=='linear')delta=((delta+540)%360+360)%360-180;op.rotationSample.total+=delta;op.rotationSample.last=raw;}
      let angle=number!==null?number:step(op.rotationSample.total,15);op.angle=angle;op.screenSign=sign;op.rotateAxis=axis;op.rotateRay=guideRadial;op.rotationFallback=mode==='linear'?'horizontal drag':mode==='screen'?'screen-angle drag':'';op.recipe={amount:angle,axis};rotateObject(o,base,axis,angle);op.display=`${angle.toFixed(1)}°`;
    }else{
      const pivot=project(base.pos),startRadius=Math.hypot(op.start.x-pivot.x,op.start.y-pivot.y),currentRadius=Math.hypot(op.pointer.x-pivot.x,op.pointer.y-pivot.y);let rawScale;
      if(op.constraint&&!op.plane)rawScale=1+axisAmount(op,base,dx,dy,units);
      else rawScale=startRadius>12?currentRadius/startRadius:1+(dx-dy)*.005;
      const scale=number!==null?number:Math.max(.05,step(rawScale,.1));
      op.scaleFactor=scale;
      op.scaleReference={radius:op.constraint||startRadius<=12?44:startRadius,fallback:startRadius<=12&&(!op.constraint||op.plane)};
      const affect=op.constraint?(op.plane?[0,1,2].filter(i=>i!==op.axis):[op.axis]):[0,1,2];const frame=(op.constraint?op.frame:orientation)==='Local'?base.frame:axes;op.recipe={amount:scale,affect,frame};scaleObject(o,base,affect,frame,scale);op.display=`${scale.toFixed(2)}×`;
    }
    if(finiteTransform(o)) Object.assign(object(),o);
    else op.error='Amount exceeds the supported range.';
    render();
  }

  function exactNumber(value) {
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
      && Number.isFinite(Number(value)) ? Number(value) : null;
  }
  function finiteTransform(o) {
    return [...o.pos,...o.matrix.flat()].every(Number.isFinite);
  }
  function rotateObject(o,base,axis,degrees) {
    const angle=(degrees%360)*Math.PI/180;
    o.matrix=base.matrix.map(v=>rotateVector(v,axis,angle));
    o.frame=base.frame.map(v=>rotateVector(v,axis,angle));
  }
  function scaleObject(o,base,affect,frame,factor) {
    if(affect.length===3){
      o.matrix=base.matrix.map(v=>V.mul(v,factor));
      return;
    }
    o.matrix=base.matrix.map(v=>affect.reduce((out,i)=>
      V.add(out,V.mul(frame[i],V.dot(v,frame[i])*(factor-1))),v));
  }
  function closeAdjustment() {
    $('#last-operation').open=false;
    $('#last-error').textContent='';
    if(lastOperation) $('#last-value').value=String(lastOperation.amount);
  }
  function select(id) {
    if(id!==selected) { lastOperation=null;closeAdjustment(); }
    selected=id;
  }
  function finish(commit) {
    if(!operation||(commit&&operation.error))return;
    const op=operation;
    const restoreFocus=$('#operation').contains(document.activeElement)||$('#edit-active').contains(document.activeElement);
    if(!commit)Object.assign(object(),op.before);
    else if(op.recipe&&op.recipe.amount!==(op.type==='scale'?1:0)){
      lastOperation={...op.recipe,type:op.type,before:op.before,context:$('#operation-detail').textContent,unit:$('#operation-unit').textContent};
      closeAdjustment();
      $('#last-context').textContent=`${$('#operation-name').textContent.replace(':','')} · ${op.before.name} · ${lastOperation.context}`;
      $('#last-unit').textContent=lastOperation.unit;
      $('#last-value').setAttribute('aria-label',`Revise ${op.type} amount (${lastOperation.unit})`);
    }
    operation=null;drag=null;
    render();
    if(restoreFocus)canvas.focus({preventScroll:true});
  }
  $('#last-operation').addEventListener('toggle',e=>{
    if(e.currentTarget.open&&lastOperation&&!operation){
      $('#last-value').value=String(lastOperation.amount);
      $('#last-error').textContent='';
    }
  });
  $('#revise-operation').addEventListener('submit',e=>{
    e.preventDefault();
    const last=lastOperation;
    if(!last||operation||last.before.id!==selected)return;
    const amount=exactNumber($('#last-value').value.trim());
    if(amount===null||(last.type==='scale'&&amount<=0)){
      $('#last-error').textContent=last.type==='scale'?'Enter a positive multiplier.':'Enter a complete number.';
      return;
    }
    const base=last.before,o=clone(base);
    if(last.type==='move')o.pos=V.add(base.pos,V.mul(last.axis,amount));
    else if(last.type==='rotate')rotateObject(o,base,last.axis,amount);
    else scaleObject(o,base,last.affect,last.frame,amount);
    if(!finiteTransform(o)){
      $('#last-error').textContent='Amount exceeds the supported range.';
      return;
    }
    Object.assign(object(),o);
    last.amount=amount;
    closeAdjustment();
    $('#last-operation summary').focus({preventScroll:true});
    render();
  });
  const viewAngles={front:[0,0],back:[Math.PI,0],left:[-Math.PI/2,0],right:[Math.PI/2,0],top:[0,Math.PI/2],bottom:[0,-Math.PI/2],iso:[Math.PI/4,Math.atan(1/Math.sqrt(2))]};
  const viewTitle=view=>view==='iso'?'Isometric':view[0].toUpperCase()+view.slice(1);
  function aligned(view){
    if(operation)finish(false);
    [camera.yaw,camera.pitch]=viewAngles[view];
    camera.projection='Orthographic';camera.aligned=viewTitle(view);render();
  }
  function opposite(){
    if(operation)finish(false);
    const view=camera.aligned.toLowerCase(),pair=viewNames.find(names=>names.includes(view));
    if(pair){
      const next=pair.find(name=>name!==view);
      [camera.yaw,camera.pitch]=viewAngles[next];camera.aligned=viewTitle(next);
    }else{
      camera.yaw=(camera.yaw+Math.PI)%(Math.PI*2);camera.pitch=-camera.pitch;
    }
    render();
  }
  function zoom(factor){
    const limit=camera.zoomLimit??defaultZoomLimit;
    camera.distance=Math.max(minDistance,Math.min(limit,camera.distance*factor));render();
  }
  function frame(all=false){
    if(operation)finish(false);
    const subject=object(),subjects=all||!subject?objects:[subject];
    const vertices=subjects.flatMap(o=>o.shape==='vase'?vaseRings(o).flat():boxes[o.shape].flatMap(b=>boxVertices(o,b)));
    if(!vertices.length)return;
    const {right,up,forward}=basis(),directions=[right,up,forward];
    const projected=vertices.map(p=>directions.map(direction=>V.dot(p,direction)));
    const center=directions.map((_,i)=>{
      const values=projected.map(p=>p[i]);
      return Math.min(...values)/2+Math.max(...values)/2;
    });
    const target=directions.reduce((p,d,i)=>V.add(p,V.mul(d,center[i])),[0,0,0]);
    // Fit the mesh in the current projection and aspect ratio, leaving room for viewport controls.
    const perspective=camera.projection==='Perspective',focalLength=height*.95;
    let distance=minDistance, eyeDistance=defaultZoomLimit;
    for(const [x,y,z] of projected){
      const depth=z-center[2];
      const fit=Math.max(Math.abs(x-center[0])*focalLength/(width*.34),Math.abs(y-center[1])*focalLength/(height*.36));
      distance=Math.max(distance,perspective?Math.max(.1-depth,fit-depth):fit);
      eyeDistance=Math.max(eyeDistance,Math.hypot(x-center[0],y-center[1],depth)+1);
    }
    if(!Number.isFinite(distance)||!target.every(Number.isFinite))return;
    camera.target=target;camera.distance=distance;camera.orthoEyeDistance=eyeDistance;
    camera.zoomLimit=Math.max(defaultZoomLimit,distance*2);
    render();
  }
  function navigate(dx,dy,kind){if(kind==='orbit'){camera.yaw=(camera.yaw-dx*.008)%(Math.PI*2);camera.pitch=Math.max(-Math.PI/2,Math.min(Math.PI/2,camera.pitch+dy*.008));camera.aligned='';}else{const b=basis(),u=camera.distance/(height*.95);camera.target=V.add(camera.target,V.add(V.mul(b.right,-dx*u),V.mul(b.up,dy*u)));}render();}
  canvas.addEventListener('pointerdown',e=>{canvas.focus();const p=point(e);lastPointer=p;if(operation){if(e.button===2){e.preventDefault();finish(false);}else if(e.button===0&&!operation.dragging){if(e.pointerType==='touch'){if(operation.awaitPointer){operation.start={...p};operation.pointer={...p};operation.awaitPointer=false;}operation.physical={...p};drag={kind:'modal-touch'};canvas.setPointerCapture(e.pointerId);}else finish(true);}return;}if(e.button===1||tool==='orbit'||tool==='pan'){drag={kind:e.button===1?(e.shiftKey?'pan':'orbit'):tool,last:p};canvas.setPointerCapture(e.pointerId);e.preventDefault();return;}if(e.button!==0)return;const axis=hitHandle(p);if(axis!==null&&object()&&['move','rotate','scale'].includes(tool)){start(tool,p,axis,true);drag={kind:'transform'};canvas.setPointerCapture(e.pointerId);return;}const hit=hitObject(p);if(hit){select(hit);if(['move','rotate','scale'].includes(tool)){start(tool,p,null,true);drag={kind:'transform'};canvas.setPointerCapture(e.pointerId);}}else if(tool==='select')select(null);render();});
  canvas.addEventListener('pointermove',e=>{const p=point(e);lastPointer=p;if(operation){const op=operation;if(document.activeElement===$('#exact-value')){op.reanchorPointer=true;return;}if(op.reanchorPointer){op.physical={...p};op.reanchorPointer=false;return;}if(op.awaitPointer){op.start={...p};op.pointer={...p};op.physical={...p};op.awaitPointer=false;apply();return;}const fine=e.shiftKey?.1:1;op.pointer={x:op.pointer.x+(p.x-op.physical.x)*fine,y:op.pointer.y+(p.y-op.physical.y)*fine};op.physical=p;op.ctrl=e.ctrlKey;apply();}else if(drag&&(drag.kind==='orbit'||drag.kind==='pan')){navigate(p.x-drag.last.x,p.y-drag.last.y,drag.kind);drag.last=p;}});
  canvas.addEventListener('pointermove',e=>{
    if(operation||drag||e.pointerType==='touch')return;
    const p=point(e),handle=hitHandle(p);
    const hover=handle===null&&['select','move','rotate','scale'].includes(tool)?hitObject(p):null;
    canvas.dataset.target=handle!==null?'handle':'';
    if(hover!==hoverSubject){hoverSubject=hover;render();}
  });
  canvas.addEventListener('pointerleave',()=>{
    if(!operation)lastPointer=null;
    canvas.dataset.target='';
    if(hoverSubject){hoverSubject=null;render();}
  });
  canvas.addEventListener('pointerup',()=>{if(drag?.kind==='transform'){finish(true);if(operation)operation.dragging=false;}drag=null;});canvas.addEventListener('pointercancel',()=>{if(operation)finish(false);drag=null;});window.addEventListener('blur',()=>{if(operation)finish(false);drag=null;});canvas.addEventListener('contextmenu',e=>e.preventDefault());canvas.addEventListener('auxclick',e=>e.preventDefault());canvas.addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey)return;e.preventDefault();if(operation)return;const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?height:1);zoom(Math.exp(pixels*.001));},{passive:false});
  $$('[data-tool]').forEach(b=>b.addEventListener('click',e=>{if(operation)finish(false);tool=b.dataset.tool;render();if(e.detail)canvas.focus();}));$$('[data-object]').forEach(b=>b.addEventListener('click',()=>{if(operation)finish(false);select(b.dataset.object);render();canvas.focus();}));
  let orientationDrag=null;
  function compassAction(end){
    return camera.projection==='Orthographic'&&camera.aligned.toLowerCase()===end.view
      ?viewNames[end.axis][end.sign>0?0:1]:end.view;
  }
  function compassHover(e){
    compassHovered=!!e&&e.pointerType!=='touch'&&orientCanvas.matches(':hover');
    orientationHover=compassHovered?hitOrientation(e):null;
    orientCanvas.style.cursor=orientationHover?'pointer':'grab';
    const end=orientationHover;
    orientCanvas.title=end?`${end.sign>0?'+':'−'}${names[end.axis]} · Align ${viewTitle(compassAction(end))}`:compassHint;
    drawOrientation();
  }
  orientCanvas.addEventListener('pointerdown',e=>{
    if(e.button!==0||orientationDrag)return;
    if(operation)finish(false);
    orientationDrag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
    orientCanvas.setPointerCapture(e.pointerId);
    drawOrientation();
  });
  orientCanvas.addEventListener('pointermove',e=>{
    const gesture=orientationDrag;
    if(!gesture){compassHover(e);return;}
    if(e.pointerId!==gesture.id)return;
    const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;
    if(!gesture.moved&&Math.hypot(dx,dy)<4)return;
    gesture.moved=true;gesture.x=e.clientX;gesture.y=e.clientY;
    orientationHover=null;orientCanvas.style.cursor='grabbing';navigate(dx,dy,'orbit');
  });
  orientCanvas.addEventListener('pointerenter',e=>{if(!orientationDrag)compassHover(e);});
  orientCanvas.addEventListener('pointerleave',()=>{if(!orientationDrag)compassHover(null);});
  function endOrientationDrag(e){
    const gesture=orientationDrag;
    if(!gesture||e.pointerId!==gesture.id)return;
    orientationDrag=null;
    if(e.type==='pointerup'&&!gesture.moved){
      const end=hitOrientation(e);
      if(end)aligned(compassAction(end));
    }
    compassHover(e.type==='pointerup'&&e.pointerType!=='touch'?e:null);
  }
  for(const event of ['pointerup','pointercancel','lostpointercapture'])orientCanvas.addEventListener(event,endOrientationDrag);
  $('#frame').addEventListener('click',()=>frame());
  for(const [id,factor] of [['zoom-in',.8],['zoom-out',1.25]])$('#'+id).addEventListener('click',()=>{if(operation)finish(false);zoom(factor);});
  $('#projection').addEventListener('click',()=>{if(operation)finish(false);camera.projection=camera.projection==='Perspective'?'Orthographic':'Perspective';render();});
  $('#snap').addEventListener('click',()=>{snap=!snap;if(operation){apply();canvas.focus();}else render();});$('#orientation-select').addEventListener('change',e=>{orientation=e.target.value;if(operation){operation.frame=orientation;operation.cycle=0;operation.direction=null;operation.axisMapping=null;apply();canvas.focus();}else render();});for(const [id,commit] of [['confirm',true],['cancel',false]])$('#'+id).addEventListener('click',()=>{
    $('#edit-active').closest('details').open=false;
    finish(commit);
  });$('#help-toggle').addEventListener('click',()=>{const h=$('#help');h.hidden=!h.hidden;$('#help-toggle').setAttribute('aria-expanded',String(!h.hidden));});$('#help-close').addEventListener('click',()=>{$('#help').hidden=true;$('#help-toggle').setAttribute('aria-expanded','false');});$('#reset').addEventListener('click',()=>{objects=initial();lastOperation=null;closeAdjustment();selected='table';tool='select';operation=null;drag=null;snap=false;orientation='Global';$('#orientation-select').value=orientation;camera={target:[0,.55,0],yaw:.72,pitch:.56,distance:7.7,projection:'Perspective',aligned:''};render();});
  document.addEventListener('keydown',e=>{
    if(e.isComposing)return;
    const k=e.key.toLowerCase();
    if(k==='escape'){const options=$('#last-operation');if(options.open){e.preventDefault();closeAdjustment();options.querySelector('summary').focus();return;}const menu=document.querySelector('.commands details[open]');if(menu){e.preventDefault();menu.open=false;menu.querySelector('summary').focus();return;}if(operation){e.preventDefault();finish(false);canvas.focus();return;}}
    if(operation&&e.target===$('#exact-value')&&k==='enter'){e.preventDefault();finish(true);return;}
    if(e.target!==canvas){if(!operation&&e.target.matches('[data-tool]')&&['g','r','s','q'].includes(k)&&!e.ctrlKey&&!e.metaKey&&!e.altKey)canvas.focus();else return;}
    if(operation){
      if(k==='shift'||k==='control'){operation.ctrl=e.ctrlKey;apply();return;}
      if(e.ctrlKey||e.metaKey||e.altKey)return;
      if(k==='enter'){e.preventDefault();finish(true);return;}
      if(['x','y','z'].includes(k)&&!e.repeat){
        if(e.shiftKey&&operation.type==='rotate')return;
        e.preventDefault();const op=operation,a=names.indexOf(k.toUpperCase()),plane=e.shiftKey;
        if(op.constraint&&op.axis===a&&op.plane===plane){
          if(op.cycle===0){op.cycle=1;op.frame=orientation==='Global'?'Local':'Global';}
          else{op.constraint=false;op.axis=null;op.plane=false;op.cycle=0;op.frame=orientation;}
        }else{op.axis=a;op.constraint=true;op.plane=plane;op.cycle=0;op.frame=orientation;}
        op.direction=null;op.axisMapping=null;apply();return;
      }
      if(k==='backspace'&&operation.numeric!==''){e.preventDefault();operation.numeric=operation.numeric.slice(0,-1);apply();return;}
      if(/^[0-9.+\-]$/.test(k)){e.preventDefault();operation.numeric+=k;apply();return;}
      return;
    }
    if(e.code==='Numpad1'&&!e.metaKey&&!e.altKey){e.preventDefault();aligned(e.ctrlKey?'back':'front');return;}
    if(e.code==='Numpad3'&&!e.metaKey&&!e.altKey){e.preventDefault();aligned(e.ctrlKey?'left':'right');return;}
    if(e.code==='Numpad7'&&!e.metaKey&&!e.altKey){e.preventDefault();aligned(e.ctrlKey?'bottom':'top');return;}
    if(e.ctrlKey||e.metaKey||e.altKey)return;
    if(e.shiftKey&&k==='tab'){e.preventDefault();snap=!snap;render();return;}
    if(['g','r','s'].includes(k)&&!e.repeat){e.preventDefault();start({g:'move',r:'rotate',s:'scale'}[k]);return;}
    if(k==='q'){tool='select';render();return;}
    if(k==='escape'){select(null);render();return;}
    if(e.code==='Numpad5'){e.preventDefault();$('#projection').click();}else if(e.code==='NumpadDecimal'){e.preventDefault();frame();}else if(k==='home'){e.preventDefault();frame(true);}else if(e.code==='Numpad9'){e.preventDefault();opposite();}
  });
  $('#exact-value').addEventListener('focus',e=>{if(operation)operation.reanchorPointer=true;e.target.select();});
  $('#exact-value').addEventListener('blur',()=>{if(operation)operation.reanchorPointer=true;});
  $('#exact-value').addEventListener('input',e=>{if(operation){operation.numeric=e.target.value.trim();apply();}});
  $('#constraint-select').addEventListener('change',e=>{if(!operation)return;const key=e.target.value;if(key==='free'){operation.constraint=false;operation.axis=null;operation.plane=false;}else{operation.axis=names.indexOf(key.slice(-1).toUpperCase());operation.plane=key.startsWith('plane-');operation.constraint=true;}operation.frame=orientation;operation.cycle=0;operation.direction=null;operation.axisMapping=null;apply();});
  $('#command-query').addEventListener('input',e=>{const q=e.target.value.toLowerCase().trim();$$('.command-search [data-command]').forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(q));});
  $$('[data-command]').forEach(button=>button.addEventListener('click',()=>{const command=button.dataset.command;button.closest('details').open=false;canvas.focus();if(['move','rotate','scale'].includes(command)){if(operation)finish(false);start(command,null,null,false,true);}else if(command==='frame')frame();else if(command==='frame-all')frame(true);else if(command==='projection')$('#projection').click();else if(command==='zoom-in'||command==='zoom-out')$('#'+command).click();else if(command==='opposite')opposite();else aligned(command);}));
  document.addEventListener('keyup',e=>{if(operation&&(e.key==='Shift'||e.key==='Control')){operation.ctrl=e.ctrlKey;apply();}});
  new ResizeObserver(resize).observe(canvas);
  new ResizeObserver(drawOrientation).observe(orientCanvas,{box:'device-pixel-content-box'});
  window.addEventListener('resize',resize);resize();
})();
