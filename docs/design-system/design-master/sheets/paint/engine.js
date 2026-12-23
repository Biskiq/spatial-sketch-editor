// A lit three.js room whose surfaces are live composites of layers: two walls, the floor, a planter and three jugs.
// Every layer is a Finish, seen through a mask. A mask is a short chain of steps.
import * as T from '../../vendor/three-r180/three.module.min.js';
export const CORNER = 4.2, H = 2.8, ARCH = { x: 1.25, r: .55, y: 1.55 }, STRIP = 6.6;
const base = new URL('.', import.meta.url).href;

// Finish: what it's made of. m = metres per repeat. edge < 0 looks sunk, > 0 looks raised (light only, never geometry).
export const FIN = {
  plaster: { name: 'Painted plaster', tex: 'plaster', m: 2, bump: 2.2, edge: .35, break: .7, grain: .1, tint: [1.02, 1, .93] },
  render: { name: 'Old render', tex: 'render', m: 2.4, bump: 2.5, edge: -.3, break: .8, grain: .16, tint: [.86, .84, .8] },
  brick: { name: 'Red brick', tex: 'brick', m: 1, bump: 1.25, edge: -.65, break: .8, grain: .13, tint: [1.5, 1.32, 1.22] },
  moss: { name: 'Moss', tex: 'moss', m: .55, bump: 1.3, edge: .3, break: .9, grain: .05 },
  sage: { name: 'Sage paint', tex: 'plaster', color: '#73836b', m: 2, bump: 2.4, rough: .55, edge: .22, break: .6, grain: .07 },
  wine: { name: 'Wine paint', tex: 'plaster', color: '#6b2d31', m: 2, bump: 2.4, rough: .45, edge: .22, break: .6, grain: .07 },
  ink: { name: 'Dark paint', tex: 'plaster', color: '#23302b', m: 2, bump: 2.4, rough: .5, edge: .22, break: .6, grain: .07 },
  oak: { name: 'Oak boards', tex: 'oak', m: 2.2, bump: 1, edge: 0, break: .4, grain: .1 },
  glaze: { name: 'Celadon glaze', color: '#b9c6ae', tex: 'leaf', m: .5, bump: .06, rough: .2, edge: .12, break: .3, grain: .02 },
  clay: { name: 'Terracotta', color: '#a9603f', tex: 'plaster', m: 1.2, bump: 1.6, rough: .82, edge: .1, break: .6, grain: .04 },
  tile: { name: 'White tile', tex: 'tile', m: 1, bump: 1.2, edge: .5, break: .15, grain: .1 },
  leaf: { name: 'Gold leaf', tex: 'leaf', color: '#dfae4c', m: .7, bump: .8, rough: .27, metal: 1, edge: .08, break: .55, grain: .03 },
  grime: { name: 'Grime', color: '#4a4030', tex: 'plaster', m: 2, bump: 0, rough: .9, edge: 0, break: .75, grain: .3, blend: 'multiply', op: .7 }
};
export const KIND = { patches: 0, cracks: 1, specks: 2, streaks: 3 }, WHERE = { floor: 0, top: 1, corner: 2, opening: 3 };
const TYPE = { paint: 0, pattern: 1, near: 2, gaps: 3, rough: 4, contrast: 5, flip: 6, borrow: 7, stamp: 8 }, HOW = { only: 0, also: 1, except: 2 };
export const BLEND = ['normal', 'multiply', 'screen', 'overlay'];
export const MAXSTEPS = 8, MAXLAYERS = 12;

const VS = `in vec3 position;out vec2 v;void main(){v=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}`;
const NOISE = `
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
vec2 h2(vec2 p){return vec2(h1(p),h1(p+17.7));}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;a*=.5;}return clamp((s-.485)*1.9+.5,0.,1.);}
vec3 cell(vec2 p){vec2 i=floor(p),f=fract(p);float a=9.,b=9.,id=0.;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(x,y),o=h2(i+g);float d=length(g+o-f);if(d<a){b=a;a=d;id=h1(i+g+5.3);}else if(d<b)b=d;}return vec3(a,b,id);}`;
const MASK_FS = `precision highp float;in vec2 v;out vec4 o;
uniform int n;uniform vec4 A[${MAXSTEPS}];uniform vec4 B[${MAXSTEPS}];uniform sampler2D paint,borrow,under;
${NOISE}
uniform vec4 dm;uniform float wrap,cx,hasArch;uniform sampler2D pat;
float arch(vec2 q){q.x-=${ARCH.x};return q.y<${ARCH.y}?abs(q.x)-${ARCH.r}:length(q-vec2(0.,${ARCH.y}))-${ARCH.r};}
float pt(vec4 a,vec4 b,vec2 q){int k=int(b.x+.5);float z=max(a.z,.01),c=a.w,w=mix(.02,.45,b.y),x;vec2 p=q/z+b.z*7.31;
  if(k==0)x=smoothstep(-w,w,fbm(p*1.6)-(1.-c));
  else if(k==1){p+=.55*vec2(fbm(p*1.3),fbm(p*1.3+9.));vec3 e=cell(p);float f=fbm(p*.8+4.);x=(1.-smoothstep(0.,.02+.1*w+.03*c,e.y-e.x))*smoothstep(1.-c-.15,1.-c+.15,f);}
  else if(k==2){vec3 e=cell(p*2.2);float r=.5*e.z*step(1.-c,h1(vec2(e.z,2.)));x=1.-smoothstep(r-w*.4-.02,r+.01,e.x);x*=step(.02,r);}
  else {float f=fbm(vec2(q.x/z*2.4+b.z*7.,q.y/z*.16));float g=fbm(vec2(q.x/z*.7,q.y/z*.5+b.z));x=smoothstep(-w,w,f*.75+g*.25-(1.-c));}return x;}
float rg(vec2 q,float z){return mix(fbm(q/z),fbm(q/z*4.3+8.),.5);}
void main(){vec2 l=v*dm.xy,q=l+dm.zw,q2=q-vec2(dm.x,0.);float sm=wrap*smoothstep(.72,1.,v.x);float m=1.;
for(int i=0;i<n;i++){vec4 a=A[i],b=B[i];int t=int(a.x+.5),how=int(a.y+.5);float x=1.;
 if(t==0)x=texture(paint,v).a;
 else if(t==1){x=pt(a,b,q);if(sm>0.)x=mix(x,pt(a,b,q2),sm);}
 else if(t==2){int k=int(b.x+.5);float d=k==0?l.y:k==1?dm.y-l.y:k==2?abs(l.x-cx):mix(99.,max(arch(l),0.),hasArch);
  float f=fbm(q*3.2+2.);if(sm>0.)f=mix(f,fbm(q2*3.2+2.),sm);d+=(f-.5)*b.y*a.z*1.6;x=1.-smoothstep(a.z*mix(.85,.1,b.z),a.z,d);}
 else if(t==3){float g=1.-texture(under,v).a;x=smoothstep(mix(.55,.02,a.z)-mix(.02,.25,a.w),mix(.55,.02,a.z)+mix(.02,.25,a.w),g);}
 else if(t==4){float z=max(a.z,.005),f=rg(q,z);if(sm>0.)f=mix(f,rg(q2,z),sm);f=clamp((f-.5)*1.35+.5,0.,1.);float w=a.w*1.7;x=clamp((m*(1.+w)-f*w-.5)*mix(1.,11.,a.w)+.5,0.,1.);m=mix(m,x,step(.001,a.w));continue;}
 else if(t==5){m=smoothstep(a.z,max(a.w,a.z+.01),m);continue;}
 else if(t==6){m=1.-m;continue;}
 else if(t==7)x=texture(borrow,v).r;
 else if(t==8)x=texture(pat,v).a;
 if(how==0)m*=x;else if(how==1)m=max(m,x);else m*=1.-x;}
o=vec4(m,m,m,1.);}`;
const COMP_FS = `precision highp float;in vec2 v;layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;
uniform sampler2D b0,b1,fc,fn,fo,mask;uniform vec2 rep,off;uniform vec3 tint;uniform vec4 kc;uniform float hasOrm,rough,metal,bump,op,edge,isRecipe,first,turn;uniform int blend;uniform vec3 ch;uniform vec2 px;
vec3 li(vec3 c){return pow(c,vec3(2.2));}
void main(){vec2 p=v*rep+off;float cs=cos(turn),sn=sin(turn);vec4 P0=texture(b0,v),P1=texture(b1,v);vec3 c;vec2 n;float r,m,ao;
if(isRecipe>.5){vec4 a=texture(fc,v),b=texture(fn,v);c=li(a.rgb);ao=a.a;n=b.xy*2.-1.;r=b.z;m=b.w;}
else{vec2 u=mat2(cs,-sn,sn,cs)*p;c=mix(li(texture(fc,u).rgb),kc.rgb,kc.a)*tint;n=(texture(fn,u).xy*2.-1.)*bump;n=mat2(cs,sn,-sn,cs)*n;vec3 q=texture(fo,u).rgb;ao=mix(1.,q.r,hasOrm);r=hasOrm>.5&&rough<0.?q.g:abs(rough);m=metal;}
float k=texture(mask,v).r;
vec2 g=vec2(texture(mask,v+vec2(px.x,0.)).r-texture(mask,v-vec2(px.x,0.)).r,texture(mask,v+vec2(0.,px.y)).r-texture(mask,v-vec2(0.,px.y)).r);
vec3 d=li(P0.rgb),x=c;
if(first>.5){o0=vec4(pow(clamp(c,0.,1.),vec3(1./2.2)),ao);o1=vec4(n*.5+.5,r,m);return;}
if(blend==1)x=d*c;else if(blend==2)x=1.-(1.-d)*(1.-c);else if(blend==3)x=mix(2.*d*c,1.-2.*(1.-d)*(1.-c),step(.5,d));
float a=k*op;float e=clamp(length(g)*1.6,0.,1.);
vec2 nn=mix(P1.xy*2.-1.,n,a*ch.z)-g*edge*op*1.5*ch.z;
float sh=1.-abs(edge)*e*.55*op*ch.z;
o0=vec4(pow(clamp(mix(d,x,a*ch.x),0.,1.),vec3(1./2.2)),mix(P0.a,ao,a*ch.z)*sh);
o1=vec4(clamp(nn,-1.,1.)*.5+.5,mix(P1.z,r,a*ch.y),mix(P1.w,m,a*ch.y));}`;
const COPY_FS = `precision highp float;in vec2 v;layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;uniform sampler2D a,b;void main(){o0=texture(a,v);o1=texture(b,v);}`;
const SMALL_FS = `precision highp float;in vec2 v;out vec4 o;uniform sampler2D a;void main(){o=vec4(textureLod(a,v,2.).rgb,1.);}`;

// ---- surfaces. Each has its own flat measure in metres: s runs along it, h runs up it.
const smooth = (P, n = 6) => { const o = []; for (let i = 0; i < P.length - 1; i++) { const a = P[Math.max(0, i - 1)], b = P[i], c = P[i + 1], d = P[Math.min(P.length - 1, i + 2)]; for (let k = 0; k < n; k++) { const t = k / n, f = j => .5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t); o.push([Math.max(0, f(0)), f(1)]); } } o.push(P.at(-1)); return o; };
export const JUG = smooth([[.001, 0], [.085, 0], [.15, .09], [.158, .185], [.095, .29], [.05, .35], [.056, .412], [.075, .432]]);
export const POT = [[.001, 0], [.13, 0], [.138, .02], [.17, .28], [.19, .285], [.193, .325], [.188, .335], [.165, .335], [.158, .27]];
function lathe(P, pos) { const L = [0]; for (let i = 1; i < P.length; i++) L.push(L[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1])); const R = Math.max(...P.map(p => p[0])), S = 2 * Math.PI * R, Hh = L.at(-1); const rad = h => { h = Math.min(Hh, Math.max(0, h)); let i = 1; while (i < L.length - 1 && L[i] < h) i++; const t = (h - L[i - 1]) / (L[i] - L[i - 1] || 1), a = P[i - 1], b = P[i]; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, b[0] - a[0], b[1] - a[1]]; };
  return { S, H: Hh, wrap: 1, prof: P, L, kx: h => Math.min(6, R / Math.max(.012, rad(h)[0])), at: (s, h) => { const [r, y, dr, dy] = rad(h), a = s / S * 2 * Math.PI + Math.PI, l = Math.hypot(dr, dy) || 1; return [pos[0] + (r + .002) * Math.sin(a), pos[1] + y - dr / l * .002, pos[2] + (r + .002) * Math.cos(a)]; } }; }
const one = () => 1;
export const SURF = {
  wallL: { name: 'Left wall', group: 'walls', icon: 'wall', S: CORNER, H, org: [0, 0], cx: CORNER, arch: 1, ppm: 340, pp: 250, kx: one, at: (s, h) => [s - CORNER, h, .004] },
  wallR: { name: 'Right wall', group: 'walls', icon: 'wall', S: STRIP - CORNER, H, org: [CORNER, 0], cx: 0, ppm: 340, pp: 250, kx: one, at: (s, h) => [-.004, h, s] },
  floor: { name: 'Floor', group: 'floor', icon: 'floor', S: 5.4, H: 4.4, org: [0, 0], cx: -99, ppm: 230, pp: 180, kx: one, at: (s, h) => [s - 5.4, .003, 4.4 - h] },
  pot: { name: 'Planter', group: 'object', icon: 'object', org: [0, 0], cx: -99, ppm: 760, pp: 640, pos: [-4, 0, .36], ...lathe(POT, [-4, 0, .36]) },
  ...Object.fromEntries([[-.29, .475, 1.27], [-.3, .475, 1.83], [-2.02, 0, .42]].map((p, i) => ['jug' + (i + 1), { name: 'Jug ' + (i + 1), group: 'object', icon: 'object', def: 'jug', org: [0, 0], cx: -99, ppm: 820, pp: 700, pos: p, ...lathe(JUG, p) }]))
};
for (const [k, D] of Object.entries(SURF)) { D.id = k; D.key = D.def || k; D.W = Math.round(D.S * D.ppm); D.Hh = Math.round(D.H * D.ppm); }
export const domOf = id => SURF[id] || SURF[id + '1'] || SURF.wallL;
export function makePaint(dom = 'wallL') { const D = domOf(dom), c = document.createElement('canvas'); c.width = Math.round(D.S * D.pp); c.height = Math.round(D.H * D.pp); return c; }

export function createEngine(canvas, getDoc, opts = {}) {
  const R = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: !!opts.keep });
  R.shadowMap.enabled = true; R.shadowMap.type = T.PCFSoftShadowMap; R.shadowMap.autoUpdate = false; R.shadowMap.needsUpdate = true;
  R.toneMapping = T.ACESFilmicToneMapping; R.autoClear = false;
  const aniso = Math.min(8, R.capabilities.getMaxAnisotropy()), q0 = opts.quality || 1;
  if (q0 !== 1) for (const D of Object.values(SURF)) { D.W = Math.round(D.S * D.ppm * q0); D.Hh = Math.round(D.H * D.ppm * q0); }
  const cam2 = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new T.Mesh(new T.PlaneGeometry(2, 2)), qs = new T.Scene(); quad.frustumCulled = false; qs.add(quad);
  const mat = (fs, u) => new T.RawShaderMaterial({ glslVersion: T.GLSL3, vertexShader: 'precision highp float;' + VS, fragmentShader: fs, uniforms: Object.fromEntries(Object.entries(u).map(([k, v]) => [k, { value: v }])), depthTest: false, depthWrite: false });
  const v4 = () => Array.from({ length: MAXSTEPS }, () => new T.Vector4());
  const M = mat(MASK_FS, { n: 0, A: v4(), B: v4(), paint: null, borrow: null, under: null, pat: null, dm: new T.Vector4(), wrap: 0, cx: 0, hasArch: 0 });
  const C = mat(COMP_FS, { b0: null, b1: null, fc: null, fn: null, fo: null, mask: null, rep: new T.Vector2(), off: new T.Vector2(), tint: new T.Vector3(1, 1, 1), kc: new T.Vector4(), hasOrm: 1, rough: -1, metal: 0, bump: 1, op: 1, edge: 0, isRecipe: 0, first: 0, turn: 0, blend: 0, ch: new T.Vector3(1, 1, 1), px: new T.Vector2() });
  const K = mat(COPY_FS, { a: null, b: null }), SM = mat(SMALL_FS, { a: null });
  const pass = (m, rt) => { quad.material = m; R.setRenderTarget(rt); R.render(qs, cam2); };
  const pair = (D, mips) => { const rt = new T.WebGLRenderTarget(D.W, D.Hh, { count: 2, depthBuffer: false, generateMipmaps: mips, minFilter: mips ? T.LinearMipmapLinearFilter : T.LinearFilter }); rt.textures.forEach(t => { t.anisotropy = mips ? aniso : 1; if (D.wrap) t.wrapS = T.RepeatWrapping; }); return rt; };
  const PP = {}, MKS = {}, OUT = {}, RC = {}; // scratch by size, masks by size, one result per surface, one per saved Finish and size
  const scratch = D => PP[D.key] ||= [pair(D, false), pair(D, false)];
  const maskRT = (D, i) => { const k = D.key + i; if (!MKS[k]) { MKS[k] = new T.WebGLRenderTarget(D.W, D.Hh, { depthBuffer: false, format: T.RedFormat, type: T.UnsignedByteType }); if (D.wrap) MKS[k].texture.wrapS = T.RepeatWrapping; } return MKS[k]; };
  for (const k in SURF) OUT[k] = pair(SURF[k], true);
  const TW = 132, TH = 56, small = new T.WebGLRenderTarget(TW, TH, { depthBuffer: false }), buf = new Uint8Array(TW * TH * 4);

  const px1 = (r, g, b, a = 255) => { const t = new T.DataTexture(new Uint8Array([r, g, b, a]), 1, 1); t.needsUpdate = true; return t; };
  const WHITE = px1(255, 255, 255), FLAT = px1(128, 128, 255), CLEAR = px1(0, 0, 0, 0), tex = {}; let left = 0, total = 0;
  const tl = new T.TextureLoader(), waiting = [];
  function load(name, wrap = true) { if (tex[name]) return tex[name]; total++; left++; const t = tex[name] = tl.load(base + 'tex/' + name + '.webp', () => { if (!--left) waiting.splice(0).forEach(f => f()); }, undefined, () => { t.missing = true; if (!--left) waiting.splice(0).forEach(f => f()); }); if (wrap) t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = 4; return t; }
  for (const f of Object.values(FIN)) { if (!f.color) load(f.tex + '-color'); load(f.tex + '-normal'); if (f.tex !== 'leaf') load(f.tex + '-orm'); }
  const srgb = h => new T.Color(h); // three gives linear components

  const ptex = new WeakMap();
  function paintTex(c) { if (!c) return CLEAR; let t = ptex.get(c); if (!t) { t = new T.CanvasTexture(c); t.generateMipmaps = false; t.minFilter = T.LinearFilter; t.premultiplyAlpha = true; ptex.set(c, t); } return t; }
  const touchPaint = c => { const t = ptex.get(c); if (t) t.needsUpdate = true; };
  const freePaint = c => { const t = ptex.get(c); if (t) { t.dispose(); ptex.delete(c); } };

  function setMask(D, layer, upto, below, masks) {
    const U = M.uniforms; let n = 0; U.dm.value.set(D.S, D.H, ...D.org); U.wrap.value = D.wrap || 0; U.cx.value = D.cx; U.hasArch.value = D.arch || 0; U.pat.value = CLEAR; U.paint.value = paintTex(layer.paint); U.under.value = below; U.borrow.value = CLEAR;
    for (const s of layer.steps.slice(0, upto)) {
      if (s.off) continue; if (s.t === 'paint' && !layer.paint) continue;
      if (s.t === 'borrow') { const src = masks[s.from]; if (!src) continue; U.borrow.value = src; }
      if (s.t === 'stamp') { const c = opts.raster?.(s, D); if (!c) continue; U.pat.value = paintTex(c); }
      if (n >= MAXSTEPS) break; const a = U.A.value[n], b = U.B.value[n]; a.set(TYPE[s.t], HOW[s.how] || 0, 0, 0); b.set(0, 0, 0, 0);
      if (s.t === 'pattern') { a.z = s.size; a.w = s.amt; b.x = KIND[s.kind]; b.y = s.soft; b.z = s.seed || 0; }
      if (s.t === 'near') { a.z = s.reach; b.x = WHERE[s.where]; b.y = s.wobble; b.z = s.soft; }
      if (s.t === 'gaps') { a.z = s.amt; a.w = s.soft; }
      if (s.t === 'rough') { a.z = s.size; a.w = s.amt; }
      if (s.t === 'contrast') { a.z = s.lo; a.w = s.hi; }
      n++;
    } U.n.value = n;
  }
  function read(rt) { R.readRenderTargetPixels(rt, 0, 0, TW, TH, buf); const im = new ImageData(TW, TH); for (let y = 0; y < TH; y++) im.data.set(buf.subarray((TH - 1 - y) * TW * 4, (TH - y) * TW * 4), y * TW * 4); return im; }

  const refs = st => st.layers.filter(l => l.fin.includes(':')).map(l => l.fin.split(':')[1]);
  function compose(id, D, thumbs) {
    const st = getDoc().stacks[id], masks = {}, P = scratch(D); let cur = 0, first = true;
    st.layers.forEach((L, i) => {
      if (i >= MAXLAYERS) return; const rt = maskRT(D, i), below = P[cur].textures[0];
      setMask(D, L, 99, first ? WHITE : below, masks); pass(M, rt); masks[L.id] = rt.texture;
      if (thumbs) { thumbs.mask(L.id, -1, (pass(M, small), read(small))); if (thumbs.steps(L.id)) L.steps.forEach((s, k) => { setMask(D, L, k + 1, first ? WHITE : below, masks); pass(M, small); thumbs.mask(L.id, k, read(small)); }); }
      if (L.off) return;
      const U = C.uniforms, rec = L.fin.includes(':'), f = rec ? { m: 1, bump: 1 } : FIN[L.fin];
      U.px.value.set(1.4 / D.W, 1.4 / D.Hh); U.b0.value = below; U.b1.value = P[cur].textures[1]; U.mask.value = rt.texture; U.first.value = first ? 1 : 0; U.isRecipe.value = rec ? 1 : 0;
      if (rec) { const r = RC[L.fin.split(':')[1] + '@' + D.key]; U.fc.value = r.textures[0]; U.fn.value = r.textures[1]; U.fo.value = WHITE; }
      else {
        U.fc.value = f.color ? WHITE : tex[f.tex + '-color']; U.fn.value = tex[f.tex + '-normal'] || FLAT; const orm = tex[f.tex + '-orm']; U.fo.value = orm || WHITE; U.hasOrm.value = orm ? 1 : 0;
        const m = f.m * (L.scale || 1), rx = D.wrap ? Math.max(1, Math.round(D.S / m)) : D.S / m; U.rep.value.set(rx, D.H / m); U.off.value.set(D.org[0] / m, D.org[1] / m); U.turn.value = L.turn || 0; const t = f.tint || [1, 1, 1]; U.tint.value.set(...t);
        const col = L.color || f.color; if (col) { const c = srgb(col); U.kc.value.set(c.r, c.g, c.b, 1); U.tint.value.set(1, 1, 1); } else U.kc.value.set(0, 0, 0, 0);
        U.rough.value = L.sheen != null ? 1 - L.sheen * .85 : (f.rough ?? -1); U.metal.value = f.metal || 0; U.bump.value = f.bump;
      }
      U.op.value = L.op; U.edge.value = L.edge; U.blend.value = BLEND.indexOf(L.blend); U.ch.value.set(L.ch.color ? 1 : 0, L.ch.sheen ? 1 : 0, L.ch.relief ? 1 : 0);
      pass(C, P[1 - cur]); cur = 1 - cur; first = false;
      if (thumbs && thumbs.steps(L.id)) { SM.uniforms.a.value = P[cur].textures[0]; pass(SM, small); thumbs.result(L.id, read(small)); }
    });
    if (first) { R.setRenderTarget(P[cur]); R.setClearColor(0xbab6a8, 1); R.clear(); }
    return { rt: P[cur], masks };
  }
  const copy = (rt, to) => { K.uniforms.a.value = rt.textures[0]; K.uniforms.b.value = rt.textures[1]; pass(K, to); };
  // dirty: names of stacks that changed. active: { surf, view (stack shown), sel }. The active surface is composed last, so its masks stay readable.
  let dirty = new Set(['*']); const touch = id => dirty.add(id), last = {};
  function composite(active, thumbs) {
    const d = getDoc(), all = dirty.has('*'), hit = id => all || dirty.has(id), done = new Set();
    const need = (id, D) => { const k = id + '@' + D.key; if (RC[k] && !hit(id) && !refs(d.stacks[id]).some(hit)) return; if (done.has(k)) return; done.add(k); for (const q of refs(d.stacks[id])) if (d.stacks[q]) need(q, D); const { rt } = compose(id, D); copy(rt, RC[k] ||= pair(D, true)); };
    const A = SURF[active.surf], order = Object.keys(SURF).filter(k => k !== active.surf); if (A) order.push(active.surf); let res = null;
    for (const k of order) { const D = SURF[k], on = k === active.surf, id = on && active.view ? active.view : k, st = d.stacks[id]; if (!on && last[k] === id && !hit(id) && !refs(st).some(q => hit(q) || refs(d.stacks[q] || { layers: [] }).some(hit))) continue; last[k] = id; for (const q of refs(st)) need(q, D); const c = compose(id, D, on && !active.peek ? thumbs : null); copy(c.rt, OUT[k]); if (on) res = c; }
    if (A && active.peek) res = compose(active.peek, A, thumbs); // the shared stack behind copies: read its masks without hiding what each copy adds
    if (thumbs?.recipe) for (const id in d.stacks) if (d.stacks[id].recipe) { need(id, SURF.wallL); SM.uniforms.a.value = RC[id + '@wallL'].textures[0]; pass(SM, small); thumbs.recipe(id, read(small)); }
    dirty.clear(); R.setRenderTarget(null); for (const k in SURF) U_[k].tMask.value = WHITE; if (res) U_[active.surf].tMask.value = res.masks[active.sel] || WHITE; return res;
  }
  const px4 = new Uint8Array(4); // which Finish is on top here? used by Sample
  function sample(surf, s, h) { const D = SURF[surf], { masks } = compose(surf, D); void masks; const st = getDoc().stacks[surf]; let hit = st.layers[0]; st.layers.forEach((L, i) => { if (L.off || L.op < .3) return; const rt = maskRT(D, i); R.readRenderTargetPixels(rt, Math.min(D.W - 1, Math.max(0, Math.round(s / D.S * D.W))), Math.min(D.Hh - 1, Math.max(0, Math.round(h / D.H * D.Hh))), 1, 1, px4); if (px4[0] > 110) hit = L; }); return hit; }

  // ---- scene
  const scene = new T.Scene(), cam = new T.PerspectiveCamera(32, 1, .1, 60), U_ = {}, MESH = {};
  const surfMat = k => { const D = SURF[k], u = U_[k] = { t0: { value: OUT[k].textures[0] }, t1: { value: OUT[k].textures[1] }, tMask: { value: WHITE }, show: { value: 0 }, stamp: { value: CLEAR }, sp: { value: new T.Vector4() }, son: { value: 0 }, sk: { value: new T.Vector2(1, 1) }, scol: { value: new T.Vector3(1, 1, 1) }, dm: { value: new T.Vector2(D.S, D.H) } }, m = new T.MeshStandardMaterial({ side: T.FrontSide });
    m.onBeforeCompile = s => {
      Object.assign(s.uniforms, u); s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 tan_;varying vec2 vS;varying vec3 vTn;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvS=uv;vTn=normalMatrix*tan_;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vS;varying vec3 vTn;uniform sampler2D t0,t1,tMask,stamp;uniform float show,son;uniform vec2 dm,sk;uniform vec4 sp;uniform vec3 scol;')
        .replace('#include <map_fragment>', `vec4 L0=texture2D(t0,vS),L1=texture2D(t1,vS);vec3 lc=pow(L0.rgb,vec3(2.2));
         if(son>.5){vec2 q=vS*dm-sp.xy;if(sk.y<.5)q.x-=dm.x*floor(q.x/dm.x+.5);q.x/=sk.x;float c=cos(sp.w),n=sin(sp.w);q=mat2(c,-n,n,c)*q/sp.z*.5+.5;if(q.x>0.&&q.y>0.&&q.x<1.&&q.y<1.)lc=mix(lc,scol,.62*texture2D(stamp,q).a);}
         diffuseColor.rgb=lc;`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor=L1.b;').replace('#include <metalnessmap_fragment>', 'float metalnessFactor=L1.a;')
        .replace('#include <normal_fragment_maps>', 'vec3 wt_=normalize(vTn-normal*dot(vTn,normal)),wu_=cross(normal,wt_);vec2 nx=L1.xy*2.-1.;if(dot(nx,nx)<.0003)nx=vec2(0.);normal=normalize(wt_*nx.x+wu_*nx.y+normal*sqrt(max(.12,1.-dot(nx,nx))));')
        .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse*=L0.a;reflectedLight.indirectSpecular*=L0.a;reflectedLight.directDiffuse*=mix(1.,L0.a,.45);reflectedLight.directSpecular*=L0.a;')
        .replace('#include <opaque_fragment>', 'if(show>.0){float mm=texture2D(tMask,vS).r;outgoingLight=mix(outgoingLight,mix(outgoingLight*.16,vec3(.62,.74,.2)*(.35+.65*dot(outgoingLight,vec3(.6))+.3),mm),show);}\n#include <opaque_fragment>');
    }; return m; };
  const tang = (g, f) => { const p = g.attributes.position, a = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) a.set(f(p.getX(i), p.getY(i), p.getZ(i)), i * 3); g.setAttribute('tan_', new T.BufferAttribute(a, 3)); return g; };
  const add = (g, m, x = 0, y = 0, z = 0, cast = true) => { const o = new T.Mesh(g, m); o.position.set(x, y, z); o.castShadow = cast; o.receiveShadow = true; scene.add(o); return o; };
  const uvs = (g, f) => { const p = g.attributes.position, u = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { const [a, b] = f(p.getX(i), p.getY(i), p.getZ(i)); u[i * 2] = a; u[i * 2 + 1] = b; } g.setAttribute('uv', new T.BufferAttribute(u, 2)); return g; };
  const L = ARCH.x - ARCH.r, Rr = ARCH.x + ARCH.r, sh = new T.Shape(); sh.moveTo(0, 0); sh.lineTo(L, 0); sh.lineTo(L, ARCH.y); sh.absarc(ARCH.x, ARCH.y, ARCH.r, Math.PI, 0, true); sh.lineTo(Rr, 0); sh.lineTo(CORNER, 0); sh.lineTo(CORNER, H); sh.lineTo(0, H);
  MESH.wallL = add(tang(uvs(new T.ShapeGeometry(sh, 40), (x, y) => [x / CORNER, y / H]), () => [1, 0, 0]), surfMat('wallL'), -CORNER, 0, 0); const S = STRIP;
  const gb = new T.PlaneGeometry(S - CORNER, H); gb.rotateY(-Math.PI / 2); gb.translate(0, H / 2, (S - CORNER) / 2); MESH.wallR = add(tang(uvs(gb, (x, y, z) => [z / (S - CORNER), y / H]), () => [0, 0, 1]), surfMat('wallR'));
  const plain = new T.MeshStandardMaterial({ color: '#e9e3d5', roughness: .9, side: T.DoubleSide }), D = .3;
  { const pts = [[L, 0], [L, ARCH.y]]; for (let i = 1; i < 32; i++) { const a = Math.PI - i / 32 * Math.PI; pts.push([ARCH.x + Math.cos(a) * ARCH.r, ARCH.y + Math.sin(a) * ARCH.r]); } pts.push([Rr, ARCH.y], [Rr, 0]); const v = []; for (let i = 0; i < pts.length - 1; i++) { const [a, b] = pts[i], [c, d] = pts[i + 1], x = -CORNER; v.push(a + x, b, 0, c + x, d, 0, c + x, d, -D, a + x, b, 0, c + x, d, -D, a + x, b, -D); } const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(v, 3)); g.computeVertexNormals(); add(g, plain); }
  add(new T.BoxGeometry(CORNER + D, .03, D), plain, -CORNER / 2 + D / 2, H + .015, -D / 2); add(new T.BoxGeometry(D, .03, S - CORNER), plain, D / 2, H + .015, (S - CORNER) / 2); add(new T.BoxGeometry(D, H, .02), plain, D / 2, H / 2, S - CORNER + .01); add(new T.BoxGeometry(.02, H, D), plain, -CORNER - .01, H / 2, -D / 2);
  const ft = (n, c) => { const t = load(n); const u = t.clone(); u.repeat.set(3.2, 3.2); u.rotation = Math.PI / 2; if (c) u.colorSpace = T.SRGBColorSpace; waiting.push(() => { u.image = t.image; u.needsUpdate = true; }); return u; };
  const floorMat = new T.MeshStandardMaterial({ map: ft('oak-color', 1), normalMap: ft('oak-normal'), roughness: .5 }); { const f = add(new T.PlaneGeometry(9.4, 9.4), floorMat, -1.6, -.004, 2.6, false); f.rotation.x = -Math.PI / 2; const D = SURF.floor, g = new T.PlaneGeometry(D.S, D.H); g.rotateX(-Math.PI / 2); g.translate(-D.S / 2, 0, D.H / 2); MESH.floor = add(tang(uvs(g, (x, y, z) => [(x + D.S) / D.S, (D.H - z) / D.H]), () => [1, 0, 0]), surfMat('floor'), 0, 0, 0, false); }
  const gt = load('garden', false); gt.colorSpace = T.SRGBColorSpace; const garden = new T.MeshBasicMaterial({ map: gt }); add(new T.PlaneGeometry(4.2, 2.62), garden, -2.75, 1.28, -1.7, false).receiveShadow = false;
  const step = add(new T.BoxGeometry(4.2, .02, 1.7), new T.MeshBasicMaterial({ color: '#9db07a' }), -2.75, -.03, -.85, false);
  const wood = new T.MeshStandardMaterial({ color: '#6d4a31', roughness: .55 }); for (const [a, b, c, x, y, z] of [[.34, .05, 1.15, -.27, .45, 1.55], [.3, .43, .05, -.27, .215, 1.1], [.3, .43, .05, -.27, .215, 2]]) add(new T.BoxGeometry(a, b, c), wood, x, y, z);
  for (const k in SURF) { const D = SURF[k]; if (!D.prof) continue; const n = 56, P = D.prof, v = [], nn = [], uv = [], tn = [], ix = []; for (let j = 0; j < P.length; j++) { const a = P[Math.max(0, j - 1)], b = P[Math.min(P.length - 1, j + 1)], dr = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dr, dy) || 1; for (let i = 0; i <= n; i++) { const t = i / n * 2 * Math.PI + Math.PI, s = Math.sin(t), c = Math.cos(t); v.push(P[j][0] * s, P[j][1], P[j][0] * c); nn.push(dy / l * s, -dr / l, dy / l * c); uv.push(i / n, D.L[j] / D.H); tn.push(c, 0, -s); if (i < n && j < P.length - 1) { const q = j * (n + 1) + i; ix.push(q, q + 1, q + n + 2, q, q + n + 2, q + n + 1); } } } const g = new T.BufferGeometry(); g.setIndex(ix); for (const [a, b, c] of [['position', v, 3], ['normal', nn, 3], ['uv', uv, 2], ['tan_', tn, 3]]) g.setAttribute(a, new T.Float32BufferAttribute(b, c)); MESH[k] = add(g, surfMat(k), ...D.pos); }
  const soil = add(new T.CircleGeometry(.16, 30), new T.MeshStandardMaterial({ color: '#33271c', roughness: 1 }), -4, .29, .36, false); soil.rotation.x = -Math.PI / 2; const extra = { pot: [soil] };
  { const leaf = new T.MeshStandardMaterial({ color: '#5d7343', roughness: .7, side: T.DoubleSide }), g = new T.SphereGeometry(1, 8, 6); g.scale(.05, .085, .012); let s = 3; const rn = () => (s = (s * 16807) % 2147483647) / 2147483647; add(new T.CylinderGeometry(.012, .016, .62, 8), wood, -4.0, .6, .36); for (let i = 0; i < 70; i++) { const a = rn() * 6.28, b = Math.acos(rn() * 2 - 1), r = .2 + .06 * rn(); const o = add(g, leaf, -4.0 + Math.sin(b) * Math.cos(a) * r, 1.02 + Math.cos(b) * r, .36 + Math.sin(b) * Math.sin(a) * r); extra.pot.push(o); o.rotation.set(rn() * 3, rn() * 3, rn() * 3); } }

  // light through a tall window we never see
  const sun = new T.DirectionalLight('#ffe7c4', 5.2); sun.position.set(-7.4, 4.6, 4.1); sun.target.position.set(-1.6, 1.0, 0); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 4, bottom: -4, near: .5, far: 18 }); sun.shadow.bias = -.0004; sun.shadow.normalBias = .02; sun.shadow.radius = 5; scene.add(sun, sun.target);
  { const g = new T.Group(), m = new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), put = (w, h, x, y) => { const o = new T.Mesh(new T.PlaneGeometry(w, h), m); o.position.set(x, y, 0); o.castShadow = true; g.add(o); }; m.side = T.DoubleSide; m.shadowSide = T.DoubleSide; put(4, 6, -3.3, 0); put(4, 6, 3.3, 0); put(8, 2, 0, 2.35); put(8, 2, 0, -2.35); put(.07, 4, 0, 0); put(4, .06, 0, .35); const p = sun.position, t = sun.target.position; g.position.lerpVectors(p, t, .42); g.lookAt(p); scene.add(g); }
  const lamp = new T.SpotLight('#ffc27a', 0, 9, .62, .7, 1.6); lamp.position.set(-.55, 2.62, .5); lamp.target.position.set(-1.9, .2, -.1); lamp.castShadow = true; lamp.shadow.mapSize.set(1024, 1024); lamp.shadow.bias = -.0006; lamp.shadow.normalBias = .02; scene.add(lamp, lamp.target);
  const sky = new T.HemisphereLight('#eef2f4', '#b89c7c', 1.25), fill = new T.DirectionalLight('#dfe8f2', .5); fill.position.set(2, 3, 7); scene.add(sky, fill);
  const env = new T.Scene(); env.background = new T.Color('#8e8a7e'); const eb = (c, i, w, h, x, y, z, ry = 0) => { const o = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(c).multiplyScalar(i), side: T.DoubleSide })); o.position.set(x, y, z); o.rotation.y = ry; env.add(o); }; eb('#fff3dc', 9, 3, 4, -6, 1.5, 3, Math.PI / 2); eb('#dfe9f2', 3, 6, 3, 2, 2, 8); eb('#5b4636', 1, 14, 5, 0, -3, 6);
  const pm = new T.PMREMGenerator(R); scene.environment = pm.fromScene(env, .03).texture; pm.dispose();
  let evening = false;
  function light(e) { evening = e; sun.intensity = e ? 0 : 5.2; sun.castShadow = !e; lamp.intensity = e ? 46 : 0; sky.intensity = e ? .16 : 1.05; sky.color.set(e ? '#7f95b8' : '#eef2f4'); fill.intensity = e ? .1 : .45; fill.color.set(e ? '#6f86ad' : '#dfe8f2'); scene.environmentIntensity = e ? .16 : .5; garden.color.set(e ? '#22303f' : '#ffffff'); step.material.color.set(e ? '#1b2a22' : '#9db07a'); scene.background = new T.Color(e ? '#14201a' : '#cdd0bd'); R.toneMappingExposure = e ? 1.25 : .92; R.shadowMap.needsUpdate = true; }
  light(false);

  // ---- camera: a small orbit in World, all the way round in Studio
  const view = { yaw: -.16, pitch: .07, dist: 6.6, x: -1.75, y: 1.3, z: .3 }; let inset = { l: 0, r: 0, t: 0, b: 0 }, size = [1, 1], solo = null;
  function place() {
    const c = (a, lo, hi) => Math.min(hi, Math.max(lo, a)); if (!solo) { view.yaw = c(view.yaw, -.95, .35); view.pitch = c(view.pitch, -.02, .8); view.dist = c(view.dist, 1.1, 12); view.x = c(view.x, -4.2, 0); view.y = c(view.y, .1, 2.5); view.z = c(view.z, .1, 2.4); } else { view.pitch = c(view.pitch, -.35, 1.35); view.dist = c(view.dist, .6, 4); }
    const t = new T.Vector3(view.x, view.y, view.z), cp = Math.cos(view.pitch); cam.position.set(t.x + Math.sin(view.yaw) * cp * view.dist, Math.max(.05, t.y + Math.sin(view.pitch) * view.dist), t.z + Math.cos(view.yaw) * cp * view.dist); cam.lookAt(t);
    const [w, h] = size, vh = Math.max(80, h - inset.t - inset.b); cam.aspect = w / h; cam.fov = 2 * Math.atan(Math.tan(16 * Math.PI / 180) * h / vh) * 180 / Math.PI; cam.setViewOffset(w, h, (inset.r - inset.l) / 2, (inset.b - inset.t) / 2, w, h); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  }
  function fit(ws, hs) { const vw = Math.max(80, size[0] - inset.l - inset.r), vh = Math.max(80, size[1] - inset.t - inset.b); return Math.max(hs, ws * vh / vw) / 2 / Math.tan(16 * Math.PI / 180) + .3; }
  function resize(w, h) { size = [w, h]; R.setPixelRatio(Math.min(opts.dpr || 2, devicePixelRatio || 1)); R.setSize(w, h, false); }
  const ray = new T.Raycaster(), nd = new T.Vector2();
  // pick({}) finds the nearest surface. pick({ on }) stays on the named surfaces, even through whatever stands in front.
  function pick(px, py, on) {
    nd.set(px / size[0] * 2 - 1, 1 - py / size[1] * 2); ray.setFromCamera(nd, cam); const ids = on || (solo ? [solo] : Object.keys(SURF)), hits = ray.intersectObjects(ids.map(k => MESH[k]), false); if (!hits.length) return null; const k = ids.find(i => MESH[i] === hits[0].object), D = SURF[k];
    return { surf: k, s: hits[0].uv.x * D.S, h: hits[0].uv.y * D.H };
  }
  const tv = new T.Vector3(), proj = p => { tv.set(...p).project(cam); return [(tv.x + 1) / 2 * size[0], (1 - tv.y) / 2 * size[1], tv.z]; };
  function project(surf, s, h) { const D = SURF[surf]; if (D.group === 'walls') { const x = s + D.org[0]; return proj(x < CORNER ? SURF.wallL.at(x, h) : SURF.wallR.at(x - CORNER, h)); } return proj(D.at(D.wrap ? s : Math.min(D.S, Math.max(0, s)), h)); }
  function outline(surf) { // the slender selection line
    const D = SURF[surf], line = q => 'M' + q.map(p => proj(p).slice(0, 2).map(v => v.toFixed(1)).join(' ')).join('L');
    if (D.prof) { const L = [], Q = []; for (let j = 0; j < D.L.length; j++) { let a = null, b = null; for (let i = 0; i < 40; i++) { const p = proj(D.at(i / 40 * D.S, D.L[j])); if (!a || p[0] < a[0]) a = p; if (!b || p[0] > b[0]) b = p; } L.push(a); Q.push(b); } const top = [], bot = [], arc = (h, o, up) => { const c = Array.from({ length: 48 }, (_, i) => proj(D.at(i / 48 * D.S, h))), l = c.reduce((m, p, i) => p[0] < c[m][0] ? i : m, 0); const one_ = c.slice(l).concat(c.slice(0, l)), r = one_.reduce((m, p, i) => p[0] > one_[m][0] ? i : m, 0), A = one_.slice(0, r + 1), B = one_.slice(r).concat([one_[0]]).reverse(), y = q => q.reduce((s_, p) => s_ + p[1], 0) / q.length; o.push(...((y(A) < y(B)) === up ? A : B)); }; const jt = D.prof.reduce((m, p, i) => p[1] >= D.prof[m][1] ? i : m, 0), jb = D.prof.findIndex(p => p[0] > .02); arc(D.L[jt], top, true); arc(D.L[jb], bot, false); const f = p => p[0].toFixed(1) + ' ' + p[1].toFixed(1); return 'M' + [...L.slice(jb, jt + 1), ...top, ...Q.slice(jb, jt + 1).reverse(), ...bot.reverse()].map(f).join('L') + 'Z'; }
    if (D.arch) { const q = [[0, 0], [ARCH.x - ARCH.r, 0]]; for (let i = 0; i <= 24; i++) { const a = Math.PI * (1 - i / 24); q.push([ARCH.x + Math.cos(a) * ARCH.r, ARCH.y + Math.sin(a) * ARCH.r]); } q.push([ARCH.x + ARCH.r, 0], [D.S, 0], [D.S, D.H], [0, D.H], [0, 0]); return line(q.map(p => D.at(...p))) + 'Z'; }
    return line([[0, 0], [D.S, 0], [D.S, D.H], [0, D.H]].map(p => D.at(...p))) + 'Z';
  }
  // Studio: the room stays where it is, dimmed, and the object is drawn again on top.
  const veil = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ color: '#2c332c', transparent: true, opacity: .8, depthTest: false, depthWrite: false, toneMapped: false })), vs = new T.Scene(); veil.frustumCulled = false; vs.add(veil); let dim = 0;
  scene.traverse(o => { if (o.isLight) o.layers.enable(1); });
  function draw() {
    place(); R.setRenderTarget(null); R.clear(); const parts = solo ? [MESH[solo], ...(extra[solo] || [])] : []; if (solo) parts.forEach(o => o.visible = false); R.render(scene, cam);
    if (solo) { parts.forEach(o => { o.visible = true; o.layers.enable(1); }); veil.material.opacity = .8 * dim; R.render(vs, cam2); R.clearDepth(); const bg = scene.background; scene.background = null; cam.layers.set(1); R.render(scene, cam); cam.layers.set(0); scene.background = bg; parts.forEach(o => o.layers.disable(1)); }
  }
  let stampTex = new WeakMap();
  return {
    composite, touch, sample, light, view, place, fit, resize, pick, project, outline, touchPaint, freePaint, draw, thumb: [TW, TH],
    inset: i => { inset = i; }, solo: (k, d) => { solo = k; dim = d; }, showMask: (k, on) => { for (const i in U_) U_[i].show.value = on && i === k ? 1 : 0; },
    stamp(o) { for (const i in U_) U_[i].son.value = 0; if (!o) return; const D = SURF[o.surf], put = (k, s) => { const u = U_[k], E_ = SURF[k]; u.son.value = 1; if (!stampTex.has(o.canvas)) stampTex.set(o.canvas, new T.CanvasTexture(o.canvas)); u.stamp.value = stampTex.get(o.canvas); u.sp.value.set(s, o.h, o.r, o.a); u.sk.value.set(E_.kx(o.h) * (o.mirror ? -1 : 1), E_.wrap ? 0 : 1); u.scol.value.set(...o.color); }; put(o.surf, o.s); if (o.both && D.group === 'walls') { const k = o.surf === 'wallL' ? 'wallR' : 'wallL'; put(k, o.s + D.org[0] - SURF[k].org[0]); } },
    ready: f => left ? waiting.push(f) : f(), progress: () => 1 - left / total, evening: () => evening,
    stats: () => { let flat = 0, live = 0; const d = getDoc(); for (const k in SURF) { const D = SURF[k], a = D.W * D.Hh * 8 * 1.333 / 1048576; if ((d.stacks[k]?.layers.length || 0) > 1) flat += a; live += a; } for (const k in PP) live += PP[k][0].width * PP[k][0].height * 16 / 1048576; for (const k in MKS) live += MKS[k].width * MKS[k].height / 1048576; for (const k in RC) live += RC[k].width * RC[k].height * 10.7 / 1048576; for (const k in d.stacks) for (const l of d.stacks[k].layers) if (l.paint) live += l.paint.width * l.paint.height * 4 / 1048576; return { flat, live }; },
    finish: () => { const b = new Uint8Array(4); R.readRenderTargetPixels(small, 0, 0, 1, 1, b); }, dispose() { R.dispose(); }
  };
}
