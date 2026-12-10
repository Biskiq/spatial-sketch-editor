// Object Studio specimen · WebGL2 Stage renderer.
//
// Depth-tested, shadowed, hemisphere-lit bodies on a drafting mat or a simple
// World room, an identity buffer for picking and a screen-space ink pass for
// selection (champagne), hover (ivory) and part boundaries (graphite). Marks,
// anchors and dimensions are drawn separately on the overlay canvas.

import * as M from './math.js';

const MAIN_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
uniform mat4 uModel, uViewProj, uLight;
out vec3 vN; out vec3 vW; out vec4 vL;
void main(){
  vec4 w = uModel * vec4(aPos,1.0);
  vW = w.xyz;
  vN = mat3(uModel) * aNrm;
  vL = uLight * w;
  gl_Position = uViewProj * w;
}`;

const MAIN_FS = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vN; in vec3 vW; in vec4 vL;
uniform vec3 uColor; uniform float uRough; uniform float uMetal;
uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uEye;
uniform sampler2DShadow uShadow; uniform float uShadowTexel;
uniform vec4 uId; uniform float uGhost; uniform float uRefuse; uniform float uExposure;
layout(location=0) out vec4 oColor;
layout(location=1) out vec4 oId;
float shadowAt(vec4 l){
  vec3 p = l.xyz / l.w * 0.5 + 0.5;
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0 || p.z > 1.0) return 1.0;
  float s = 0.0;
  for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++)
    s += texture(uShadow, vec3(p.xy + vec2(x, y) * uShadowTexel, p.z - 0.0012));
  return s / 25.0;
}
vec3 aces(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0); }
void main(){
  if (uGhost > 0.5 && mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 4.0) > 1.0) discard;
  vec3 n = normalize(vN);
  vec3 v = normalize(uEye - vW);
  if (dot(n, v) < -0.2) n = -n;
  vec3 base = pow(uColor, vec3(2.2));
  if (uRefuse > 0.5) base = mix(base, vec3(0.78, 0.42, 0.08), 0.35);
  vec3 l = normalize(uSunDir);
  float ndl = max(dot(n, l), 0.0);
  float sh = shadowAt(vL);
  vec3 hemi = mix(uGround, uSky, n.y * 0.5 + 0.5);
  float gloss = 1.0 - uRough;
  float sp = mix(6.0, 140.0, gloss * gloss);
  vec3 h = normalize(l + v);
  float spec = pow(max(dot(n, h), 0.0), sp) * (sp + 8.0) / 25.0;
  vec3 f0 = mix(vec3(0.035), base, uMetal);
  float fres = pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 F = f0 + (1.0 - f0) * fres * gloss * 0.6;
  vec3 diffuse = base * (1.0 - uMetal) * (hemi + uSunCol * ndl * sh);
  vec3 specular = F * (uSunCol * spec * ndl * sh + hemi * (0.35 + uMetal * 0.9));
  vec3 c = aces((diffuse + specular) * uExposure);
  oColor = vec4(pow(c, vec3(1.0/2.2)), 1.0);
  oId = uId;
}`;

const GROUND_VS = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj, uLight, uModel;
out vec3 vW; out vec3 vG; out vec4 vL;
void main(){
  vec4 w = uModel * vec4(aPos,1.0);
  vW = w.xyz; vG = aPos; vL = uLight * w;
  gl_Position = uViewProj * w;
}`;

const GROUND_FS = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vW; in vec3 vG; in vec4 vL;
uniform sampler2DShadow uShadow; uniform float uShadowTexel;
uniform int uMode; uniform vec3 uSunCol; uniform vec3 uSky; uniform vec3 uSunDir; uniform vec3 uFog; uniform float uExposure;
uniform float uGrid; uniform vec3 uGridAxisX; uniform vec3 uGridAxisZ;
layout(location=0) out vec4 oColor;
layout(location=1) out vec4 oId;
float shadowAt(vec4 l){
  vec3 p = l.xyz / l.w * 0.5 + 0.5;
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0 || p.z > 1.0) return 1.0;
  float s = 0.0;
  for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++)
    s += texture(uShadow, vec3(p.xy + vec2(x, y) * uShadowTexel * 1.6, p.z - 0.0015));
  return s / 25.0;
}
float line(float c, float w){ float d = abs(fract(c - 0.5) - 0.5) / fwidth(c); return 1.0 - clamp(d - w, 0.0, 1.0); }
vec3 aces(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0); }
// Screen-space adaptive grid: a level fades out before its cells become too dense to read.
float gridLine(vec2 p, float spacing, float width){
  vec2 q = p / spacing;
  vec2 fw = max(fwidth(q), vec2(1e-5));
  vec2 d = abs(fract(q - 0.5) - 0.5) / fw;
  return 1.0 - clamp(min(d.x, d.y) - width, 0.0, 1.0);
}
float levelFade(vec2 p, float spacing){
  float px = spacing / max(fwidth(p.x), 1e-6);
  return smoothstep(4.0, 14.0, px);
}
void main(){
  float sh = shadowAt(vL);
  vec3 base;
  if (uMode == 0) {
    // Calm neutral workshop surface: crisp adaptive grid, readable at every zoom level.
    base = pow(vec3(0.75, 0.77, 0.72), vec3(2.2));
    vec2 gp = vG.xz;
    float fine = gridLine(gp, 0.01, 0.0) * levelFade(gp, 0.01);
    float minor = gridLine(gp, 0.1, 0.22) * levelFade(gp, 0.1);
    float major = gridLine(gp, 1.0, 0.55) * levelFade(gp, 1.0);
    base = mix(base, base * 0.90, clamp(fine, 0.0, 1.0) * 0.42 * uGrid);
    base = mix(base, base * 0.78, clamp(minor, 0.0, 1.0) * 0.62 * uGrid);
    base = mix(base, base * 0.58, clamp(major, 0.0, 1.0) * 0.86 * uGrid);
    float axisX = 1.0 - clamp(abs(gp.y) / max(fwidth(gp.y), 1e-6) - 0.9, 0.0, 1.0);
    float axisZ = 1.0 - clamp(abs(gp.x) / max(fwidth(gp.x), 1e-6) - 0.9, 0.0, 1.0);
    base = mix(base, pow(uGridAxisX, vec3(2.2)), axisX * 0.8 * uGrid);
    base = mix(base, pow(uGridAxisZ, vec3(2.2)), axisZ * 0.8 * uGrid);
  } else {
    float board = floor(vW.x * 7.0);
    float tone = fract(sin(board * 12.9898) * 43758.5453);
    base = pow(mix(vec3(0.64, 0.5, 0.36), vec3(0.72, 0.57, 0.41), tone), vec3(2.2));
    base *= 1.0 - line(vW.x * 7.0, 0.0) * 0.25;
  }
  float ndl = max(normalize(uSunDir).y, 0.0);
  vec3 c = base * (uSky * 0.95 + uSunCol * ndl * mix(0.35, 1.0, sh));
  c = aces(c * uExposure);
  oColor = vec4(pow(c, vec3(1.0/2.2)), 1.0);
  oId = vec4(0.0);
}`;

const SHADOW_VS = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uModel, uLight;
void main(){ gl_Position = uLight * uModel * vec4(aPos,1.0); }`;
const SHADOW_FS = `#version 300 es
precision mediump float; void main(){}`;

const COMPOSITE_VS = `#version 300 es
const vec2 P[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
out vec2 vUv;
void main(){ vec2 p = P[gl_VertexID]; vUv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uColor; uniform sampler2D uIds; uniform vec2 uTexel; uniform float uScale; uniform float uEdges;
uniform vec3 uSelect; uniform vec3 uHover; uniform vec3 uRefuseInk;
out vec4 o;
void main(){
  vec4 c = texture(uColor, vUv);
  vec4 id = texture(uIds, vUv);
  float flags = floor(id.b * 255.0 + 0.5);
  bool sel = mod(flags, 2.0) >= 1.0;
  bool hov = mod(floor(flags / 2.0), 2.0) >= 1.0;
  bool ref = mod(floor(flags / 4.0), 2.0) >= 1.0;
  float selEdge = 0.0, hovEdge = 0.0, partEdge = 0.0, refEdge = 0.0;
  for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) {
    vec2 off = vec2(float(x), float(y));
    float d = length(off);
    if (d > 2.2) continue;
    vec4 n = texture(uIds, vUv + off * uTexel * uScale);
    float nf = floor(n.b * 255.0 + 0.5);
    bool nsel = mod(nf, 2.0) >= 1.0;
    bool nhov = mod(floor(nf / 2.0), 2.0) >= 1.0;
    bool nref = mod(floor(nf / 4.0), 2.0) >= 1.0;
    if (nsel && !sel) selEdge = 1.0;
    if (nhov && !hov && !sel) hovEdge = 1.0;
    if (nref && !ref) refEdge = 1.0;
    if (d <= 1.0 && (abs(n.r - id.r) + abs(n.g - id.g)) > 0.001) partEdge = 1.0;
  }
  vec3 col = c.rgb;
  col = mix(col, vec3(0.13, 0.17, 0.15), partEdge * 0.48 * uEdges);
  col = mix(col, uHover, hovEdge * 0.92);
  // Forest Atelier Champagne contour with subtle dark graphite halo for contrast on pale finishes
  if (selEdge > 0.5) col = uSelect;
  col = mix(col, uRefuseInk, refEdge);
  o = vec4(col, 1.0);
}`;

function compile(gl, vs, fs) {
	const p = gl.createProgram();
	for (const [type, src] of [
		[gl.VERTEX_SHADER, vs],
		[gl.FRAGMENT_SHADER, fs],
	]) {
		const s = gl.createShader(type);
		gl.shaderSource(s, src);
		gl.compileShader(s);
		if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
		gl.attachShader(p, s);
	}
	gl.linkProgram(p);
	if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
	const u = {};
	const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
	for (let i = 0; i < n; i += 1) {
		const info = gl.getActiveUniform(p, i);
		u[info.name] = gl.getUniformLocation(p, info.name);
	}
	return { p, u };
}

export const LIGHTS = {
	workshop: { sun: M.v3.norm([-0.5, 0.95, 0.55]), sunCol: [2.2, 2.15, 2.02], sky: [0.60, 0.64, 0.60], ground: [0.35, 0.32, 0.27], exposure: 0.98, fog: [0.73, 0.76, 0.70] },
	world: { sun: M.v3.norm([0.75, 0.48, 0.42]), sunCol: [3.1, 2.4, 1.6], sky: [0.42, 0.5, 0.62], ground: [0.38, 0.3, 0.22], exposure: 0.95, fog: [0.82, 0.78, 0.7] },
};

export class Renderer {
	constructor(canvas) {
		this.canvas = canvas;
		const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true, alpha: false });
		if (!gl) throw new Error('WebGL2 is unavailable.');
		this.gl = gl;
		this.main = compile(gl, MAIN_VS, MAIN_FS);
		this.ground = compile(gl, GROUND_VS, GROUND_FS);
		this.shadow = compile(gl, SHADOW_VS, SHADOW_FS);
		this.composite = compile(gl, COMPOSITE_VS, COMPOSITE_FS);
		this.vaos = new WeakMap();
		this.shadowSize = 2048;
		this.shadowTex = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		this.shadowFbo = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		this.groundVao = this.#quadVao([
			[-6, 0, -6],
			[6, 0, -6],
			[6, 0, 6],
			[-6, 0, 6],
		]);
		this.emptyVao = gl.createVertexArray();
		this.width = 0;
		this.height = 0;
	}

	#quadVao(corners) {
		const gl = this.gl;
		const vao = gl.createVertexArray();
		gl.bindVertexArray(vao);
		const b = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, b);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...corners[0], ...corners[1], ...corners[2], ...corners[0], ...corners[2], ...corners[3]]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
		gl.bindVertexArray(null);
		return vao;
	}

	#meshVao(mesh) {
		let entry = this.vaos.get(mesh);
		if (entry) return entry;
		const gl = this.gl;
		const vao = gl.createVertexArray();
		gl.bindVertexArray(vao);
		const pb = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, pb);
		gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
		const nb = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, nb);
		gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
		const ib = gl.createBuffer();
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
		gl.bindVertexArray(null);
		entry = { vao, count: mesh.indices.length };
		this.vaos.set(mesh, entry);
		return entry;
	}

	resize(width, height, dpr) {
		const w = Math.max(1, Math.round(width * dpr));
		const h = Math.max(1, Math.round(height * dpr));
		this.dpr = dpr;
		if (w === this.width && h === this.height) return;
		this.width = w;
		this.height = h;
		this.canvas.width = w;
		this.canvas.height = h;
		const gl = this.gl;
		for (const t of [this.colorTex, this.idTex]) if (t) gl.deleteTexture(t);
		if (this.depthRb) gl.deleteRenderbuffer(this.depthRb);
		if (this.fbo) gl.deleteFramebuffer(this.fbo);
		const tex = () => {
			const t = gl.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, t);
			gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			return t;
		};
		this.colorTex = tex();
		this.idTex = tex();
		this.depthRb = gl.createRenderbuffer();
		gl.bindRenderbuffer(gl.RENDERBUFFER, this.depthRb);
		gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
		this.fbo = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.colorTex, 0);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.idTex, 0);
		gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depthRb);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	}

	/**
	 * frame: { viewProj, eye, focus, radius, items: [{ mesh, model, color, rough, metal, pick, flags, ghost, refuse }],
	 *          ground: 'mat' | 'world' | null, grid, light: 'workshop' | 'world', edges }
	 */
	render(frame) {
		const gl = this.gl;
		const L = LIGHTS[frame.light] || LIGHTS.workshop;
		const r = Math.max(1.2, frame.radius * 1.6);
		const lightEye = M.v3.add(frame.focus, M.v3.scale(L.sun, 6));
		const lightView = M.lookAt(lightEye, frame.focus, [0, 1, 0]);
		const lightProj = M.ortho(-r, r, -r, r, 0.5, 14);
		const light = M.multiply(lightProj, lightView);

		gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
		gl.viewport(0, 0, this.shadowSize, this.shadowSize);
		gl.enable(gl.DEPTH_TEST);
		gl.disable(gl.CULL_FACE);
		gl.clear(gl.DEPTH_BUFFER_BIT);
		gl.useProgram(this.shadow.p);
		gl.uniformMatrix4fv(this.shadow.u.uLight, false, light);
		gl.enable(gl.POLYGON_OFFSET_FILL);
		gl.polygonOffset(1.5, 3);
		for (const it of frame.items) {
			if (it.ghost) continue;
			const v = this.#meshVao(it.mesh);
			gl.uniformMatrix4fv(this.shadow.u.uModel, false, it.model);
			gl.bindVertexArray(v.vao);
			gl.drawElements(gl.TRIANGLES, v.count, gl.UNSIGNED_INT, 0);
		}
		gl.disable(gl.POLYGON_OFFSET_FILL);

		gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
		gl.viewport(0, 0, this.width, this.height);
		gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
		gl.clearBufferfv(gl.COLOR, 0, [...L.fog, 1]);
		gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
		gl.clear(gl.DEPTH_BUFFER_BIT);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);

		if (frame.ground) {
			const g = this.ground;
			gl.useProgram(g.p);
			gl.uniformMatrix4fv(g.u.uViewProj, false, frame.viewProj);
			gl.uniformMatrix4fv(g.u.uLight, false, light);
			gl.uniform1i(g.u.uShadow, 0);
			gl.uniform1f(g.u.uShadowTexel, 1 / this.shadowSize);
			gl.uniform1i(g.u.uMode, frame.ground === 'mat' ? 0 : 1);
			gl.uniform3fv(g.u.uSunCol, L.sunCol);
			gl.uniform3fv(g.u.uSky, L.sky);
			gl.uniform3fv(g.u.uSunDir, L.sun);
			gl.uniform3fv(g.u.uFog, L.fog.map((x) => Math.pow(x, 1)));
			gl.uniform1f(g.u.uExposure, L.exposure);
			gl.uniform1f(g.u.uGrid, frame.grid ?? 1);
			gl.uniformMatrix4fv(g.u.uModel, false, frame.gridFrame?.model || M.identity());
			gl.uniform3fv(g.u.uGridAxisX, frame.gridFrame?.axisX || [0.85, 0.38, 0.34]);
			gl.uniform3fv(g.u.uGridAxisZ, frame.gridFrame?.axisZ || [0.46, 0.62, 0.89]);
			gl.bindVertexArray(this.groundVao);
			gl.enable(gl.POLYGON_OFFSET_FILL);
			gl.polygonOffset(1, 1);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
			gl.disable(gl.POLYGON_OFFSET_FILL);
		}

		const m = this.main;
		gl.useProgram(m.p);
		gl.uniformMatrix4fv(m.u.uViewProj, false, frame.viewProj);
		gl.uniformMatrix4fv(m.u.uLight, false, light);
		gl.uniform1i(m.u.uShadow, 0);
		gl.uniform1f(m.u.uShadowTexel, 1 / this.shadowSize);
		gl.uniform3fv(m.u.uSunDir, L.sun);
		gl.uniform3fv(m.u.uSunCol, L.sunCol);
		gl.uniform3fv(m.u.uSky, L.sky);
		gl.uniform3fv(m.u.uGround, L.ground);
		gl.uniform3fv(m.u.uEye, frame.eye);
		gl.uniform1f(m.u.uExposure, L.exposure);
		for (const it of frame.items) {
			const v = this.#meshVao(it.mesh);
			gl.uniformMatrix4fv(m.u.uModel, false, it.model);
			gl.uniform3fv(m.u.uColor, it.color);
			gl.uniform1f(m.u.uRough, it.rough);
			gl.uniform1f(m.u.uMetal, it.metal);
			gl.uniform1f(m.u.uGhost, it.ghost ? 1 : 0);
			gl.uniform1f(m.u.uRefuse, it.refuse ? 1 : 0);
			const pick = it.pick || 0;
			gl.uniform4f(m.u.uId, (pick & 255) / 255, ((pick >> 8) & 255) / 255, (it.flags || 0) / 255, 1);
			gl.bindVertexArray(v.vao);
			gl.drawElements(gl.TRIANGLES, v.count, gl.UNSIGNED_INT, 0);
		}

		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, this.width, this.height);
		gl.disable(gl.DEPTH_TEST);
		const c = this.composite;
		gl.useProgram(c.p);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
		gl.uniform1i(c.u.uColor, 0);
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, this.idTex);
		gl.uniform1i(c.u.uIds, 1);
		gl.uniform2f(c.u.uTexel, 1 / this.width, 1 / this.height);
		gl.uniform1f(c.u.uScale, Math.max(1, this.dpr * 0.9));
		gl.uniform1f(c.u.uEdges, frame.edges ?? 1);
		gl.uniform3f(c.u.uSelect, 0.9, 0.78, 0.55);
		gl.uniform3f(c.u.uHover, 0.97, 0.95, 0.9);
		gl.uniform3f(c.u.uRefuseInk, 0.78, 0.43, 0.08);
		gl.bindVertexArray(this.emptyVao);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		gl.activeTexture(gl.TEXTURE0);
	}

	/** Identity under a CSS-pixel point, or 0 for the mat. */
	pick(x, y) {
		const gl = this.gl;
		if (!this.fbo) return 0;
		const px = Math.round(x * this.dpr);
		const py = this.height - 1 - Math.round(y * this.dpr);
		if (px < 0 || py < 0 || px >= this.width || py >= this.height) return 0;
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
		gl.readBuffer(gl.COLOR_ATTACHMENT1);
		const out = new Uint8Array(4);
		gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		return out[0] + (out[1] << 8);
	}
}
