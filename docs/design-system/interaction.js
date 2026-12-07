(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const canvas = $('#scene'), ctx = canvas.getContext('2d'), orientCanvas = $('#orientation'), octx = orientCanvas.getContext('2d');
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
  let width=0,height=0,lastPointer=null, drawnHandles=[], orientationHits=[], orientationHover=null;
  const mask=document.createElement('canvas'), maskCtx=mask.getContext('2d'), edgeCanvas=document.createElement('canvas'), edgeCtx=edgeCanvas.getContext('2d');
  const object = () => objects.find(o=>o.id===selected);
  const localAxis = (o,i) => o.frame[i];
  const axisVector = (o,i,frame=orientation) => frame==='Local' ? localAxis(o,i) : axes[i];
  function basis() {
    const c=Math.cos(camera.pitch), eye=V.add(camera.target,[camera.distance*c*Math.sin(camera.yaw),camera.distance*Math.sin(camera.pitch),camera.distance*c*Math.cos(camera.yaw)]);
    const forward=V.norm(V.sub(camera.target,eye));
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
  function screenVector(v,at) { const a=project(at), b=project(V.add(at,v)); return [b.x-a.x,b.y-a.y]; }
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
  function boxFaces(o,box){const pts=[];for(let i=0;i<8;i++){const p=box.c.map((n,j)=>n+box.s[j]*((i>>j)&1? .5:-.5));pts.push(project(worldPoint(o,p)));}return faces.map((f,i)=>({points:f.map(n=>pts[n]),depth:f.reduce((n,k)=>n+pts[k].depth,0)/4,fill:box.colors[i===3?2:i===1||i===5?0:1],id:o.id}));}
  function vaseFaces(o){const segments=18, profile=[[-.47,.18],[-.39,.29],[-.16,.38],[.14,.34],[.31,.20],[.42,.18],[.46,.21]];const out=[];for(let j=0;j<profile.length-1;j++)for(let i=0;i<segments;i++){const q=(k,a)=>worldPoint(o,[Math.cos(a)*profile[k][1],profile[k][0],Math.sin(a)*profile[k][1]]);const a=i*2*Math.PI/segments,b=(i+1)*2*Math.PI/segments,pts=[q(j,a),q(j,b),q(j+1,b),q(j+1,a)].map(project);out.push({points:pts,depth:pts.reduce((n,p)=>n+p.depth,0)/4,fill:i%3===0?'#ad7961':i%3===1?'#c79272':'#ba8469',id:o.id});}return out;}
  function sceneFaces() {let all=[];for(const o of objects){if(o.shape==='vase')all.push(...vaseFaces(o));else boxes[o.shape].forEach(b=>all.push(...boxFaces(o,b)));}return all.sort((a,b)=>b.depth-a.depth);}
  function floor(){const corners=[[-7,0,-7],[7,0,-7],[7,0,7],[-7,0,7]].map(project);poly(corners,'#b3bea8');for(let i=-6;i<=6;i+=2){line(project([i,0,-7]),project([i,0,7]),'#8e9f8c70');line(project([-7,0,i]),project([7,0,i]),'#8e9f8c70');}}
  function segmentDistance(p,a,b){const x=b.x-a.x,y=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));return Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y);}
  function handles(o){drawnHandles=[]; if(tool==='select'||tool==='orbit'||tool==='pan'||operation)return;const p=project(o.pos);if(tool==='rotate'){
      for(let i=0;i<3;i++){const a=axisVector(o,(i+1)%3),b=axisVector(o,(i+2)%3), points=[];for(let k=0;k<=64;k++){const t=k*Math.PI/32;points.push(project(V.add(o.pos,V.add(V.mul(a,Math.cos(t)*.95),V.mul(b,Math.sin(t)*.95)))));}for(let k=1;k<points.length;k++){line(points[k-1],points[k],'#1c2824bb',4);line(points[k-1],points[k],colours[i],2);}drawnHandles.push({kind:'ring',axis:i,points});}
    }else{for(let i=0;i<3;i++){const end=project(V.add(o.pos,V.mul(axisVector(o,i),1.05)));line(p,end,'#1e2923cc',5);line(p,end,colours[i],2.2);ctx.fillStyle=colours[i];ctx.strokeStyle='#f8f8ed';ctx.lineWidth=1.5;if(tool==='scale'){ctx.fillRect(end.x-5,end.y-5,10,10);ctx.strokeRect(end.x-5,end.y-5,10,10);}else{const a=Math.atan2(end.y-p.y,end.x-p.x);ctx.beginPath();ctx.moveTo(end.x+Math.cos(a)*5,end.y+Math.sin(a)*5);ctx.lineTo(end.x+Math.cos(a+2.45)*7,end.y+Math.sin(a+2.45)*7);ctx.lineTo(end.x+Math.cos(a-2.45)*7,end.y+Math.sin(a-2.45)*7);ctx.closePath();ctx.fill();ctx.stroke();}drawnHandles.push({kind:'axis',axis:i,a:p,b:end});}}
    ctx.beginPath();ctx.arc(p.x,p.y,4,0,Math.PI*2);ctx.fillStyle='#f7f7ec';ctx.fill();ctx.strokeStyle='#243a2d';ctx.stroke();
  }
  function feedback(o){
    if(!operation)return;const op=operation,origin=project(op.before.pos);
    if(op.constraint && op.type!=='rotate'){
      const ids=op.plane?[0,1,2].filter(i=>i!==op.axis):[op.axis];
      for(const i of ids){const v=axisVector(op.before,i,op.frame),a=project(V.add(op.before.pos,V.mul(v,-8))),b=project(V.add(op.before.pos,V.mul(v,8)));line(a,b,colours[i],1.5);}
    }
    if(op.type==='rotate' && Math.abs(op.angle||0)>.01){
      const sweep=op.angle*Math.PI/180,color=op.constraint?colours[op.axis]:'#f7f3df';
      if(op.rotateRay){const radius=.75,pointAt=t=>project(V.add(op.before.pos,V.mul(rotateVector(op.rotateRay,op.rotateAxis,t),radius)));let last=pointAt(0);for(let i=1;i<=32;i++){const next=pointAt(sweep*i/32);line(last,next,color,2);last=next;}}
      else{const a=Math.atan2(op.start.y-origin.y,op.start.x-origin.x),s=sweep*(op.screenSign||1),radius=Math.max(24,Math.min(80,Math.hypot(op.start.x-origin.x,op.start.y-origin.y)));ctx.beginPath();ctx.arc(origin.x,origin.y,radius,a,a+s,s<0);ctx.strokeStyle=color;ctx.lineWidth=2;ctx.stroke();}
    }
  }
  function drawOrientation(){
    octx.clearRect(0,0,110,110);orientationHits=[];const b=basis(),center={x:55,y:55};
    const ends=axes.flatMap((axis,i)=>[-1,1].map(sign=>({i,sign,x:V.dot(axis,b.right)*sign,y:-V.dot(axis,b.up)*sign,z:V.dot(axis,b.forward)*sign}))).sort((a,b)=>b.z-a.z);
    for(const a of ends){
      const end={x:55+a.x*34,y:55+a.y*34},radius=a.sign>0?9:6;
      octx.beginPath();octx.moveTo(center.x,center.y);octx.lineTo(end.x,end.y);octx.strokeStyle=colours[a.i];octx.lineWidth=1.5;octx.stroke();
      octx.beginPath();octx.arc(end.x,end.y,radius,0,Math.PI*2);octx.fillStyle=a.sign>0?colours[a.i]:'#536c5c';octx.fill();
      if(orientationHover?.axis===a.i&&orientationHover.sign===a.sign){octx.strokeStyle='#fffdf1';octx.lineWidth=2;octx.stroke();}octx.fillStyle='#fff';octx.font=`bold ${a.sign>0?10:9}px sans-serif`;octx.textAlign='center';octx.textBaseline='middle';octx.fillText(a.sign>0?names[a.i]:'−',end.x,end.y);
      orientationHits.push({axis:a.i,sign:a.sign,x:end.x,y:end.y,radius});
    }
    octx.beginPath();octx.arc(55,55,2.5,0,Math.PI*2);octx.fillStyle='#f6f8ec';octx.fill();
  }
  function selectionOutline(faces){
    if(mask.width!==Math.ceil(width)||mask.height!==Math.ceil(height)){mask.width=edgeCanvas.width=Math.ceil(width);mask.height=edgeCanvas.height=Math.ceil(height);}const m=maskCtx;m.clearRect(0,0,mask.width,mask.height);m.globalCompositeOperation='source-over';
    for(const f of faces){if(f.points.some(p=>p.depth<=.05))continue;m.beginPath();f.points.forEach((p,i)=>i?m.lineTo(p.x,p.y):m.moveTo(p.x,p.y));m.closePath();m.globalCompositeOperation=f.id===selected?'source-over':'destination-out';m.fillStyle='#fff';m.fill();}
    const edge=(radius,color)=>{const c=edgeCanvas,x=edgeCtx;x.clearRect(0,0,c.width,c.height);x.globalCompositeOperation='source-over';for(let dx=-radius;dx<=radius;dx++)for(let dy=-radius;dy<=radius;dy++)if(dx*dx+dy*dy<=radius*radius)x.drawImage(mask,dx,dy);x.globalCompositeOperation='destination-out';x.drawImage(mask,0,0);x.globalCompositeOperation='source-in';x.fillStyle=color;x.fillRect(0,0,c.width,c.height);ctx.drawImage(c,0,0);};
    edge(2,'#243c2e');edge(1,'#fffdf2');
  }
  function render(){if(!width||!height)return;const g=ctx.createLinearGradient(0,0,0,height);g.addColorStop(0,'#728e79');g.addColorStop(.55,'#b9c5ae');g.addColorStop(1,'#dfd9c5');ctx.fillStyle=g;ctx.fillRect(0,0,width,height);floor();const faces=sceneFaces();for(const f of faces)poly(f.points,f.fill,'#53644e66',.8);const o=object();if(o){selectionOutline(faces);feedback(o);handles(o);}drawOrientation();updateUI();}
  const fmt=n=>Math.abs(n)<.0005?'0.00':n.toFixed(2);
  function updateUI(){const o=object();$$('[data-object]').forEach(b=>b.classList.toggle('selected',b.dataset.object===selected));$$('[data-tool]').forEach(b=>{const a=b.dataset.tool===tool;b.classList.toggle('active',a);b.setAttribute('aria-pressed',String(a));});$('#object-name').textContent=o?.name||'Nothing selected';$('#position-value').textContent=o?o.pos.map((v,i)=>`${names[i]} ${fmt(v)}`).join('  '):'—';$('#rotation-value').textContent=o?'Object frame':'—';$('#scale-value').textContent=o?o.matrix.map((v,i)=>`${names[i]} ${fmt(Math.hypot(...v))}×`).join('  '):'—';$('#status-orientation').textContent=orientation;$('#status-snap').textContent=`Snap ${snap?'on':'off'}`;$('#snap').setAttribute('aria-pressed',String(snap));$('#snap b').textContent=snap?'On':'Off';$('#projection').setAttribute('aria-label',`Toggle projection, currently ${camera.projection}`);$('#projection use').setAttribute('href',`icons/icons.svg#${camera.projection.toLowerCase()}`);$('#view-label').textContent=(camera.aligned?camera.aligned+' · ':'')+camera.projection.toUpperCase();$('#stage-hint').textContent=operation?'':tool==='select'?'Select a subject, or orbit the view':tool==='orbit'||tool==='pan'?`Drag to ${tool} the view`:`Drag a ${tool} handle or the subject`;
    const opEl=$('#operation');opEl.hidden=!operation;if(operation){
      const op=operation,input=$('#exact-value');
      $('#operation-name').textContent={move:'Move:',rotate:'Rotation:',scale:'Scale:'}[op.type];
      const unit=op.type==='move'?'m':op.type==='rotate'?'°':'×';$('#operation-unit').textContent=unit;
      if(document.activeElement!==input)input.value=op.numeric!==''?op.numeric:op.display.replace(/\s*(m|°|×)$/,'');input.style.width=`${Math.max(5,Math.min(14,input.value.length+1))}ch`;
      input.setAttribute('aria-label',`Exact ${op.type} amount in ${op.type==='move'?'metres':op.type==='rotate'?'degrees':'scale factor'}`);
      $('#operation-detail').textContent=(op.constraint?`${op.frame} ${op.plane?names.filter((_,i)=>i!==op.axis).join('')+' plane':names[op.axis]}`:op.type==='rotate'?'View axis':op.type==='move'?'View plane':'Uniform')+(op.axisFallback?' · horizontal drag':op.type==='rotate'&&op.rotationFallback?' · screen rotation':'');
      $('#operation-error').hidden=!op.error;$('#operation-error').textContent=op.error||'';$('#confirm').disabled=!!op.error;
      const constraint=$('#constraint-select');constraint.value=op.constraint?(op.plane?'plane-':'')+names[op.axis].toLowerCase():'free';[...constraint.options].forEach(option=>option.hidden=op.type==='rotate'&&option.value.startsWith('plane-'));
      $('#status').textContent='X / Y / Z constrain · Enter accept · Esc cancel';
    }else $('#status').textContent=o?`${o.name} selected · G Move · R Rotate · S Scale`:'Select an object · G Move · R Rotate · S Scale';}

  function hitObject(p){const faces=sceneFaces();for(let i=faces.length-1;i>=0;i--){ctx.beginPath();faces[i].points.forEach((v,j)=>j?ctx.lineTo(v.x,v.y):ctx.moveTo(v.x,v.y));ctx.closePath();if(ctx.isPointInPath(p.x*(window.devicePixelRatio||1),p.y*(window.devicePixelRatio||1)))return faces[i].id;}return null;}
  function hitHandle(p){for(let i=drawnHandles.length-1;i>=0;i--){const h=drawnHandles[i];if(h.kind==='axis'&&segmentDistance(p,h.a,h.b)<9&&Math.hypot(p.x-h.a.x,p.y-h.a.y)>14)return h.axis;if(h.kind==='ring'&&h.points.some((v,j)=>j&&segmentDistance(p,h.points[j-1],v)<7))return h.axis;}return null;}
  function point(e){const r=canvas.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
  function start(type,p,axis=null,dragging=false,deferPointer=false){const o=object();if(!o){$('#status').textContent='Select an object before starting a transform';return;}const start=p||lastPointer||{x:width/2+80,y:height/2};operation={type,before:clone(o),start:{...start},pointer:{...start},physical:{...start},awaitPointer:deferPointer,axis,plane:false,constraint:axis!==null,frame:orientation,cycle:0,numeric:'',display:type==='scale'?'1.00×':type==='rotate'?'0.0°':'0.00 m',dragging,shift:false,ctrl:false,error:'',direction:null,axisMapping:null,axisFallback:false};render();}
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
  function apply(){if(!operation)return;const op=operation,o=object(),base=op.before,dx=op.pointer.x-op.start.x,dy=op.pointer.y-op.start.y,effectiveSnap=snap!==op.ctrl;let number=op.numeric!==''&&Number.isFinite(Number(op.numeric))?Number(op.numeric):null;
    op.error=op.numeric!==''&&number===null?'Enter a complete number or clear it':op.type==='scale'&&number!==null&&number<=0?'Scale must be greater than zero; enter a positive multiplier':'';
    if(op.error){render();return;}
    o.pos=[...base.pos];o.matrix=base.matrix.map(v=>[...v]);o.frame=base.frame.map(v=>[...v]);op.axisFallback=false;
    const step=(v,s)=>effectiveSnap?Math.round(v/s)*s:v;
    const units=camera.projection==='Perspective'?Math.max(project(base.pos).depth,.05)/(height*.95):camera.distance/(height*.95);
    if(op.type==='move'){
      let delta=[0,0,0];
      if(op.constraint&&!op.plane){const v=axisVector(base,op.axis,op.frame),amount=number!==null?number:step(axisAmount(op,base,dx,dy,units),.25);if(number!==null)axisAmount(op,base,dx,dy,units);delta=V.mul(v,amount);op.display=`${fmt(amount)} m`;}
      else {
        let pointerDelta;
        if(op.constraint&&op.plane){
          const idx=[0,1,2].filter(i=>i!==op.axis),a=axisVector(base,idx[0],op.frame),b=axisVector(base,idx[1],op.frame),sa=screenVector(a,base.pos),sb=screenVector(b,base.pos),det=sa[0]*sb[1]-sa[1]*sb[0];
          if(Math.abs(det)*units*units<.15){op.error='Plane is edge-on. Choose an axis, or cancel and change the view.';render();return;}
          const u=(dx*sb[1]-dy*sb[0])/det,v=(dy*sa[0]-dx*sa[1])/det;
          pointerDelta=V.add(V.mul(a,u),V.mul(b,v));
          if(number===null&&effectiveSnap)op.snappedPlane=V.add(V.mul(a,step(u,.25)),V.mul(b,step(v,.25)));
        }else{const b=basis();pointerDelta=V.add(V.mul(b.right,dx*units),V.mul(b.up,-dy*units));}
        const magnitude=Math.hypot(...pointerDelta);
        if(magnitude>1e-5&&(!op.direction||number===null))op.direction=V.mul(pointerDelta,1/magnitude);
        if(number!==null){if(!op.direction){op.error='Move the pointer to set a direction, or choose an axis.';render();return;}delta=V.mul(op.direction,number);}
        else if(effectiveSnap)delta=op.plane?op.snappedPlane:pointerDelta.map(v=>step(v,.25));else delta=pointerDelta;
        op.display=`${fmt(number!==null?number:Math.hypot(...delta))} m`;
      }
      o.pos=V.add(base.pos,delta);
    }else if(op.type==='rotate'){
      const pivot=project(base.pos),sx=op.start.x-pivot.x,sy=op.start.y-pivot.y,px=op.pointer.x-pivot.x,py=op.pointer.y-pivot.y;const axis=op.constraint?axisVector(base,op.axis,op.frame):basis().forward;const from=rotationRay(op.start,base.pos,axis),to=rotationRay(op.pointer,base.pos,axis);const facing=V.dot(axis,basis().forward),sign=facing<0?-1:1,radial=Math.hypot(sx,sy)>12;
      const mode=from&&to?'ray':radial?'screen':'linear';
      const raw=mode==='ray'?Math.atan2(V.dot(axis,V.cross(from,to)),V.dot(from,to))*180/Math.PI:mode==='screen'?(Math.atan2(py,px)-Math.atan2(sy,sx))*180/Math.PI*sign:dx*.6*sign;
      const key=`${op.constraint?`${op.axis}:${op.frame}`:'view'}:${mode}`;
      // Unwrap each pointer sample; switching constraint or fallback reanchors the
      // same accumulated amount rather than silently discarding completed turns.
      if(!op.rotationSample)op.rotationSample={key,last:raw,total:raw};
      else if(op.rotationSample.key!==key){op.rotationSample.key=key;op.rotationSample.last=raw;}
      else{let delta=raw-op.rotationSample.last;if(mode!=='linear')delta=((delta+540)%360+360)%360-180;op.rotationSample.total+=delta;op.rotationSample.last=raw;}
      let angle=number!==null?number:step(op.rotationSample.total,15);op.angle=angle;op.screenSign=sign;op.rotateAxis=axis;op.rotateRay=from;op.rotationFallback=mode!=='ray';o.matrix=base.matrix.map(v=>rotateVector(v,axis,angle*Math.PI/180));o.frame=base.frame.map(v=>rotateVector(v,axis,angle*Math.PI/180));op.display=`${angle.toFixed(1)}°`;
    }else{
      const pivot=project(base.pos),startRadius=Math.hypot(op.start.x-pivot.x,op.start.y-pivot.y),currentRadius=Math.hypot(op.pointer.x-pivot.x,op.pointer.y-pivot.y);let rawScale;
      if(op.constraint&&!op.plane)rawScale=1+axisAmount(op,base,dx,dy,units);
      else rawScale=startRadius>12?currentRadius/startRadius:1+(dx-dy)*.005;
      let scale=number!==null?number:Math.max(.05,step(rawScale,.1));const affect=op.constraint?(op.plane?[0,1,2].filter(i=>i!==op.axis):[op.axis]):[0,1,2];const frame=(op.constraint?op.frame:orientation)==='Local'?base.frame:axes;o.matrix=base.matrix.map(v=>{let out=[...v];for(const i of affect)out=V.add(out,V.mul(frame[i],V.dot(v,frame[i])*(scale-1)));return out;});op.display=`${scale.toFixed(2)}×`;
    }render();}
  function finish(commit){if(!operation||commit&&operation.error)return;const restoreFocus=$('#operation').contains(document.activeElement);if(!commit){const i=objects.findIndex(o=>o.id===selected);objects[i]=clone(operation.before);}operation=null;drag=null;$('#operation .operation-options').open=false;render();if(restoreFocus)canvas.focus();}
  function aligned(view){if(operation)finish(false);const map={front:[0,0],back:[Math.PI,0],left:[-Math.PI/2,0],right:[Math.PI/2,0],top:[0,Math.PI/2],bottom:[0,-Math.PI/2],iso:[Math.PI/4,Math.atan(1/Math.sqrt(2))]};[camera.yaw,camera.pitch]=map[view];camera.projection='Orthographic';camera.aligned=view[0].toUpperCase()+view.slice(1);render();}
  function frame(){
    if(operation)finish(false);const o=object();if(!o){camera.target=[0,.55,0];camera.distance=7.7;render();return;}
    const bounds=o.shape==='table'?{c:[0,-.12,0],s:[1.45,.96,.78]}:o.shape==='vase'?{c:[0,0,0],s:[.76,.94,.76]}:{c:[0,0,0],s:[.8,.52,.65]};
    camera.target=worldPoint(o,bounds.c);let radius=0;for(let i=0;i<8;i++){const p=bounds.c.map((n,j)=>n+bounds.s[j]*((i>>j)&1?.5:-.5));radius=Math.max(radius,Math.hypot(...V.sub(worldPoint(o,p),camera.target)));}
    camera.distance=Math.max(1.3,radius*(1+height*.95/(.40*Math.min(width,height))));render();
  }
  function navigate(dx,dy,kind){if(kind==='orbit'){camera.yaw-=dx*.008;camera.pitch=Math.max(-Math.PI/2+.001,Math.min(Math.PI/2-.001,camera.pitch+dy*.008));camera.aligned='';}else{const b=basis(),u=camera.distance/(height*.95);camera.target=V.add(camera.target,V.add(V.mul(b.right,-dx*u),V.mul(b.up,dy*u)));}render();}
  canvas.addEventListener('pointerdown',e=>{canvas.focus();const p=point(e);lastPointer=p;if(operation){if(e.button===2){e.preventDefault();finish(false);}else if(e.button===0&&!operation.dragging){if(e.pointerType==='touch'){if(operation.awaitPointer){operation.start={...p};operation.pointer={...p};operation.awaitPointer=false;}operation.physical={...p};drag={kind:'modal-touch'};canvas.setPointerCapture(e.pointerId);}else finish(true);}return;}if(e.button===1||tool==='orbit'||tool==='pan'){drag={kind:e.button===1?(e.shiftKey?'pan':'orbit'):tool,last:p};canvas.setPointerCapture(e.pointerId);e.preventDefault();return;}if(e.button!==0)return;const axis=hitHandle(p);if(axis!==null&&object()&&['move','rotate','scale'].includes(tool)){start(tool,p,axis,true);drag={kind:'transform'};canvas.setPointerCapture(e.pointerId);return;}const hit=hitObject(p);if(hit){selected=hit;if(['move','rotate','scale'].includes(tool)){start(tool,p,null,true);drag={kind:'transform'};canvas.setPointerCapture(e.pointerId);}}else if(tool==='select')selected=null;render();});
  canvas.addEventListener('pointermove',e=>{const p=point(e);lastPointer=p;if(operation){const op=operation;if(document.activeElement===$('#exact-value')){op.reanchorPointer=true;return;}if(op.reanchorPointer){op.physical={...p};op.reanchorPointer=false;return;}if(op.awaitPointer){op.start={...p};op.pointer={...p};op.physical={...p};op.awaitPointer=false;apply();return;}const fine=e.shiftKey?.1:1;op.pointer={x:op.pointer.x+(p.x-op.physical.x)*fine,y:op.pointer.y+(p.y-op.physical.y)*fine};op.physical=p;op.shift=e.shiftKey;op.ctrl=e.ctrlKey;apply();}else if(drag&&(drag.kind==='orbit'||drag.kind==='pan')){navigate(p.x-drag.last.x,p.y-drag.last.y,drag.kind);drag.last=p;}});
  canvas.addEventListener('pointerup',()=>{if(drag?.kind==='transform'){finish(true);if(operation)operation.dragging=false;}drag=null;});canvas.addEventListener('pointercancel',()=>{if(operation)finish(false);drag=null;});window.addEventListener('blur',()=>{if(operation)finish(false);drag=null;});canvas.addEventListener('contextmenu',e=>e.preventDefault());canvas.addEventListener('auxclick',e=>e.preventDefault());canvas.addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey)return;e.preventDefault();if(operation)return;camera.distance=Math.max(1.3,Math.min(35,camera.distance*Math.exp(e.deltaY*.001)));render();},{passive:false});
  $$('[data-tool]').forEach(b=>b.addEventListener('click',e=>{if(operation)finish(false);tool=b.dataset.tool;render();if(e.detail)canvas.focus();}));$$('[data-object]').forEach(b=>b.addEventListener('click',()=>{if(operation)finish(false);selected=b.dataset.object;render();canvas.focus();}));
  let orientationDrag=null;
  orientCanvas.addEventListener('pointerdown',e=>{if(operation)finish(false);orientationDrag={x:e.clientX,y:e.clientY,moved:false};orientCanvas.setPointerCapture(e.pointerId);});
  orientCanvas.addEventListener('pointermove',e=>{if(!orientationDrag){const r=orientCanvas.getBoundingClientRect(),x=(e.clientX-r.left)*110/r.width,y=(e.clientY-r.top)*110/r.height;orientationHover=[...orientationHits].reverse().find(v=>Math.hypot(x-v.x,y-v.y)<v.radius+3)||null;orientCanvas.style.cursor=orientationHover?'pointer':'grab';drawOrientation();return;}const dx=e.clientX-orientationDrag.x,dy=e.clientY-orientationDrag.y;if(Math.abs(dx)+Math.abs(dy)>1)orientationDrag.moved=true;orientationDrag.x=e.clientX;orientationDrag.y=e.clientY;if(orientationDrag.moved)navigate(dx,dy,'orbit');});
  orientCanvas.addEventListener('pointerleave',()=>{orientationHover=null;drawOrientation();});
  orientCanvas.addEventListener('pointerup',e=>{if(!orientationDrag)return;const moved=orientationDrag.moved;orientationDrag=null;if(moved)return;const r=orientCanvas.getBoundingClientRect(),x=(e.clientX-r.left)*110/r.width,y=(e.clientY-r.top)*110/r.height;const h=[...orientationHits].reverse().find(v=>Math.hypot(x-v.x,y-v.y)<v.radius+3);if(h){const positive=['right','top','front'][h.axis],negative=['left','bottom','back'][h.axis],view=h.sign>0?positive:negative,opposite=h.sign>0?negative:positive;aligned(camera.aligned.toLowerCase()===view?opposite:view);}});
  orientCanvas.addEventListener('pointercancel',()=>{orientationDrag=null;});
  $('#frame').addEventListener('click',frame);for(const [id,factor] of [['zoom-in',.8],['zoom-out',1.25]])$('#'+id).addEventListener('click',()=>{if(operation)finish(false);camera.distance=Math.max(1.3,Math.min(100,camera.distance*factor));render();});$('#projection').addEventListener('click',()=>{if(operation)finish(false);camera.projection=camera.projection==='Perspective'?'Orthographic':'Perspective';render();});$('#snap').addEventListener('click',()=>{snap=!snap;if(operation){apply();canvas.focus();}else render();});$('#orientation-select').addEventListener('change',e=>{orientation=e.target.value;if(operation){operation.frame=orientation;operation.cycle=0;operation.direction=null;operation.axisMapping=null;apply();canvas.focus();}else render();});$('#confirm').addEventListener('click',()=>finish(true));$('#cancel').addEventListener('click',()=>finish(false));$('#help-toggle').addEventListener('click',()=>{const h=$('#help');h.hidden=!h.hidden;$('#help-toggle').setAttribute('aria-expanded',String(!h.hidden));});$('#help-close').addEventListener('click',()=>{$('#help').hidden=true;$('#help-toggle').setAttribute('aria-expanded','false');});$('#reset').addEventListener('click',()=>{objects=initial();selected='table';tool='select';operation=null;drag=null;snap=false;orientation='Global';$('#orientation-select').value=orientation;camera={target:[0,.55,0],yaw:.72,pitch:.56,distance:7.7,projection:'Perspective',aligned:''};render();});
  document.addEventListener('keydown',e=>{
    if(e.isComposing)return;
    const k=e.key.toLowerCase();
    if(k==='escape'){const options=$('.operation-options');if(options.open){e.preventDefault();options.open=false;options.querySelector('summary').focus();return;}const menu=document.querySelector('.commands details[open]');if(menu){e.preventDefault();menu.open=false;menu.querySelector('summary').focus();return;}if(operation){e.preventDefault();finish(false);canvas.focus();return;}}
    if(operation&&e.target===$('#exact-value')&&k==='enter'){e.preventDefault();finish(true);return;}
    if(e.target!==canvas){if(!operation&&e.target.matches('[data-tool]')&&['g','r','s','q'].includes(k)&&!e.ctrlKey&&!e.metaKey&&!e.altKey)canvas.focus();else return;}
    if(operation){
      if(k==='shift'||k==='control'){operation.shift=e.shiftKey;operation.ctrl=e.ctrlKey;apply();return;}
      if(e.ctrlKey||e.metaKey||e.altKey)return;
      if(k==='escape'){e.preventDefault();finish(false);return;}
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
      if(k==='backspace'){e.preventDefault();operation.numeric=operation.numeric.slice(0,-1);apply();return;}
      if(/^[0-9.\-]$/.test(k)){e.preventDefault();operation.numeric+=k;apply();return;}
      return;
    }
    if(e.code==='Numpad1'&&!e.metaKey&&!e.altKey){e.preventDefault();aligned(e.ctrlKey?'back':'front');return;}
    if(e.code==='Numpad3'&&!e.metaKey&&!e.altKey){e.preventDefault();aligned(e.ctrlKey?'left':'right');return;}
    if(e.code==='Numpad7'&&!e.metaKey&&!e.altKey){e.preventDefault();aligned(e.ctrlKey?'bottom':'top');return;}
    if(e.ctrlKey||e.metaKey||e.altKey)return;
    if(e.shiftKey&&k==='tab'){e.preventDefault();snap=!snap;render();return;}
    if(['g','r','s'].includes(k)&&!e.repeat){e.preventDefault();start({g:'move',r:'rotate',s:'scale'}[k]);return;}
    if(k==='q'){tool='select';render();return;}
    if(k==='escape'){selected=null;render();return;}
    if(e.code==='Numpad5'){e.preventDefault();$('#projection').click();}else if(e.code==='NumpadDecimal'){e.preventDefault();frame();}
  });
  $('#exact-value').addEventListener('focus',e=>{if(operation)operation.reanchorPointer=true;e.target.select();});
  $('#exact-value').addEventListener('blur',()=>{if(operation)operation.reanchorPointer=true;});
  $('#exact-value').addEventListener('input',e=>{if(operation){operation.numeric=e.target.value.trim();apply();}});
  $('#constraint-select').addEventListener('change',e=>{if(!operation)return;const key=e.target.value;if(key==='free'){operation.constraint=false;operation.axis=null;operation.plane=false;}else{operation.axis=names.indexOf(key.slice(-1).toUpperCase());operation.plane=key.startsWith('plane-');operation.constraint=true;}operation.frame=orientation;operation.cycle=0;operation.direction=null;operation.axisMapping=null;apply();});
  $('#command-query').addEventListener('input',e=>{const q=e.target.value.toLowerCase().trim();$$('.command-search [data-command]').forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(q));});
  $$('[data-command]').forEach(button=>button.addEventListener('click',()=>{const command=button.dataset.command;button.closest('details').open=false;canvas.focus();if(['move','rotate','scale'].includes(command)){if(operation)finish(false);start(command,null,null,false,true);}else if(command==='frame')frame();else if(command==='projection')$('#projection').click();else if(command==='zoom-in'||command==='zoom-out')$('#'+command).click();else if(command==='opposite'){if(operation)finish(false);camera.yaw+=Math.PI;camera.pitch=-camera.pitch;camera.aligned='Opposite';camera.projection='Orthographic';render();}else aligned(command);}));
  document.addEventListener('keyup',e=>{if(operation&&(e.key==='Shift'||e.key==='Control')){operation.shift=e.shiftKey;operation.ctrl=e.ctrlKey;apply();}});
  new ResizeObserver(resize).observe(canvas);resize();
})();
