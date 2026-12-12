import {
	Vector4,
	Matrix4,
	type Camera,
	Data3DTexture,
	DataUtils,
	HalfFloatType,
	Vector3,
	type Scene,
} from 'three';
import {
	Fn,
	If,
	ceil,
	clamp,
	Loop,
	vec4,
	rtt,
	screenUV,
	fwidth,
	step,
	cameraPosition,
	exp,
	float,
	log,
	max,
	min,
	select,
	uniformArray,
	vec2,
	texture3D,
	uniform,
	vec3,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import type { FogVolume } from '@portfolio/project-model/units';
import type { WeatherBank } from './bake';

import { SvelteMap } from 'svelte/reactivity';
export const weatherScenes = new SvelteMap<
	Scene,
	{ volumes: readonly FogVolume[]; view: ReturnType<typeof fogView> }
>();
type Scalar = Node<'float'>;
type Color = Node<'vec3'>;
type Index = Node<'int'>;
type Read = (d: Scalar) => Color;
/**
 * View samples per occurrence chord, at full and broad resolution: at least
 * the first, more as the chord's own optical depth grows (one per
 * `FOG_STEP_DEPTH`), at most the second.
 */
export const FOG_CHORD_STEPS = [8, 32] as const;
export const FOG_STEP_DEPTH = 0.25;
/** E1 optical depth across the bank interval above which the broad estimate is refined. */
export const FOG_AIR_REFINE = 0.01;
function volume(data: Float32Array, n: number, layers: number) {
	const t = new Data3DTexture(
		Uint16Array.from(data, (v) => DataUtils.toHalfFloat(Math.min(65000, v))),
		n,
		n,
		n * 6 * layers,
	);
	t.type = HalfFloatType;
	t.needsUpdate = true;
	return t;
}
/**
 * `refine: 'always'` evaluates every bank pixel at full rate; qualification
 * uses it as the reference for the half-resolution reconstruction.
 */
export function fogView({
	refine = 'auto',
	steps = FOG_CHORD_STEPS,
}: {
	readonly refine?: 'auto' | 'always';
	readonly steps?: readonly [number, number];
} = {}) {
	const grid = texture3D(volume(new Float32Array(24), 1, 1));
	const rows = Array.from({ length: 96 }, () => new Vector4());
	const boxes = uniformArray(rows, 'vec4' as const);
	const count = uniform(0, 'int'),
		layers = uniform(1),
		cells = uniform(1);
	const eye = uniform(new Vector3()),
		inverse = uniform(new Matrix4());
	const frame = (k: Index) => {
		const j = k.mul(3);
		return { center: boxes.element(j), box: boxes.element(j.add(1)), s: boxes.element(j.add(2)).x };
	};
	type Frame = ReturnType<typeof frame>;
	const rotate = (f: Frame, v: Color) =>
		vec3(v.x.mul(f.box.w).sub(v.z.mul(f.s)), v.y, v.x.mul(f.s).add(v.z.mul(f.box.w)));
	// Exact chord of one oriented box, clipped to [a, b] along the ray.
	function chord(f: Frame, o: Color, dir: Color, a: Scalar, b: Scalar) {
		const p = rotate(f, o.sub(f.center.xyz)),
			d = rotate(f, dir);
		const inv = step(vec3(0), d).mul(2).sub(1).div(max(d.abs(), 1e-8));
		const t1 = f.box.xyz.negate().sub(p).mul(inv),
			t2 = f.box.xyz.sub(p).mul(inv);
		const lo = min(t1, t2),
			hi = max(t1, t2);
		return vec2(max(a, max(lo.x, max(lo.y, lo.z))), min(b, min(hi.x, min(hi.y, hi.z))));
	}
	// The occurrence's own scattering toward -dir from its six axial samples.
	function lookup(k: Index, f: Frame, p: Color, dir: Color) {
		const half = float(0.5).div(cells);
		const uvw = rotate(f, p.sub(f.center.xyz))
			.div(f.box.xyz.mul(2))
			.add(0.5)
			.clamp(half, half.oneMinus())
			.toVar();
		const base = float(k).mul(6);
		const sample = (component: Scalar, axis: number) =>
			grid
				.sample(
					vec3(
						uvw.xy,
						uvw.z
							.add(base)
							.add(select(component.greaterThanEqual(0), float(axis), float(axis + 1)))
							.div(layers.mul(6)),
					),
				)
				.level(float(0))
				.rgb.mul(component.mul(component));
		return sample(dir.x, 0).add(sample(dir.y, 2)).add(sample(dir.z, 4));
	}
	// Nested TSL loops all name their counter `i`; copy it before nesting.
	const each = (body: (k: Index) => void) => Loop(count, ({ i }) => body(i.toVar()));
	/**
	 * Front-to-back local media along [0, far]. Every occurrence chord is
	 * sampled at its own steps, so a thin or distant bank is never skipped.
	 * Optical depth from the eye is exact (sum of box chords); within a step the
	 * coincident extinction is constant at its midpoint value, with the Δ → 0
	 * limit. Returns the local in-scatter, ∫(1 − e^{−τ}) over the media and the
	 * total local optical depth with the union interval.
	 */
	function march(o: Color, dir: Color, far: Scalar, air: Read | null) {
		const S = vec3(0).toVar(),
			U = float(0).toVar(),
			tau = float(0).toVar(),
			start = far.toVar(),
			end = float(0).toVar();
		each((k) => {
			const f = frame(k);
			const span = chord(f, o, dir, float(0), far).toVar();
			If(span.y.greaterThan(span.x), () => {
				tau.addAssign(span.y.sub(span.x).mul(f.center.w));
				start.assign(min(start, span.x));
				end.assign(max(end, span.y));
				const n = clamp(
					ceil(span.y.sub(span.x).mul(f.center.w).div(FOG_STEP_DEPTH)),
					steps[0],
					steps[1],
				).toVar();
				const ds = span.y.sub(span.x).div(n).toVar();
				Loop(n.toInt(), ({ i }) => {
					const m = i.toVar();
					const a = span.x.add(ds.mul(float(m))).toVar(),
						mid = a.add(ds.mul(0.5)).toVar();
					const p = o.add(dir.mul(mid)).toVar();
					const front = float(0).toVar(),
						sigma = float(0).toVar(),
						cover = float(0).toVar();
					each((u) => {
						const g = frame(u);
						const c = chord(g, o, dir, float(0), a);
						front.addAssign(max(0, c.y.sub(c.x)).mul(g.center.w));
						const l = rotate(g, p.sub(g.center.xyz)).abs().sub(g.box.xyz);
						const inside = step(max(l.x, max(l.y, l.z)), float(0));
						sigma.addAssign(inside.mul(g.center.w));
						cover.addAssign(inside);
					});
					const e = exp(front.negate()).toVar();
					const w = select(
						sigma.mul(ds).greaterThan(1e-4),
						exp(sigma.mul(ds).negate()).oneMinus().div(max(sigma, 1e-8)),
						ds,
					).toVar();
					const through = air === null ? vec3(1) : air(mid);
					S.addAssign(through.mul(e.mul(w)).mul(lookup(k, f, p, dir)));
					U.addAssign(ds.sub(e.mul(w)).div(max(cover, 1)));
				});
			});
		});
		return { S, U, tau, start, end };
	}
	// Half-resolution estimate of whole-bank rays, without the surface behind.
	const broad =
		refine === 'always'
			? null
			: rtt(
					Fn(() => {
						const ndc = screenUV.mul(2).sub(1);
						const h = inverse.mul(vec4(ndc.x, ndc.y.negate(), 0.5, 1));
						const dir = h.xyz.div(h.w).sub(eye).normalize().toVar();
						const m = march(eye, dir, float(1e6), null);
						return vec4(m.S, exp(m.tau.negate()));
					})(),
					null,
					null,
					{ resolutionScale: 0.5, depthBuffer: false, autoUpdate: false },
				);

	return {
		updateCamera(camera: Camera) {
			camera.updateWorldMatrix(true, false);
			eye.value.setFromMatrixPosition(camera.matrixWorld);
			inverse.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
		},
		set(fog: WeatherBank['fog']) {
			count.value = fog?.volumes.length ?? 0;
			// No local media, no half-resolution pass.
			if (broad) broad.autoUpdate = count.value > 0;
			if (!fog) return;
			fog.volumes.forEach((v, i) => {
				rows[3 * i]!.set(...v.center, v.density);
				rows[3 * i + 1]!.set(...v.halfSize, Math.cos(v.yaw));
				rows[3 * i + 2]!.set(Math.sin(v.yaw), 0, 0, 0);
			});
			// Built nodes copy the rows each render; an unbuilt node reads them at setup.
			if ((boxes as unknown as { value: unknown }).value) boxes.updateBuffer();
			layers.value = fog.volumes.length;
			cells.value = fog.n;
			grid.value.dispose();
			grid.value = volume(fog.data, fog.n, fog.volumes.length);
		},
		dispose() {
			broad?.renderTarget?.dispose();
			grid.value.dispose();
		},
		/**
		 * Insert the local media into E1's composite L = T(far)·L_surface + S(far).
		 * The surface term is attenuated by the exact local depth, local in-scatter
		 * is weighted by E1 and local transmission, and E1's own in-scatter is
		 * removed where local media already attenuate it, never added twice.
		 */
		apply(dir: Color, far: Scalar, L: Color, T: Read, S: Read) {
			const result = L.toVar();
			// The broad estimate ignores the surface, so it is valid wherever the
			// surface lies beyond every bank; only its own gradient (silhouettes,
			// lamp hot spots) limits bilinear reconstruction. Derivatives stay in
			// uniform control flow, ahead of any per-pixel branch.
			const coarse = (broad?.sample(screenUV).level(float(0)) ?? vec4(0, 0, 0, 1)).toVar();
			const edge = fwidth(coarse.a)
				.greaterThan(0.01)
				.or(fwidth(coarse.rgb).length().greaterThan(coarse.rgb.length().mul(0.05)))
				.toVar();
			If(count.greaterThan(0), () => {
				const sf = S(far).toVar();
				// Union interval and exact depth to the surface; cheap, always full rate.
				const tau = float(0).toVar(),
					start = far.toVar(),
					end = float(0).toVar();
				each((k) => {
					const f = frame(k);
					const c = chord(f, cameraPosition, dir, float(0), far);
					If(c.y.greaterThan(c.x), () => {
						tau.addAssign(c.y.sub(c.x).mul(f.center.w));
						start.assign(min(start, c.x));
						end.assign(max(end, c.y));
					});
				});
				If(end.greaterThan(start), () => {
					const sa = S(start).toVar(),
						sb = S(end).toVar(),
						ta = max(T(start), vec3(1e-8)).toVar(),
						tb = max(T(end), vec3(1e-8)).toVar();
					const airDepth = log(max(ta.div(tb), vec3(1)));
					const auto = far
						.lessThanEqual(end)
						.or(edge)
						.or(cameraPosition.sub(eye).length().greaterThan(0.001))
						.or(airDepth.length().greaterThan(FOG_AIR_REFINE));
					const full = broad === null ? float(1).greaterThan(0) : auto;
					const through = exp(tau.negate()).toVar();
					If(full, () => {
						const m = march(cameraPosition, dir, far, T);
						const rate = sb.sub(sa).div(max(end.sub(start), 1e-6));
						result.assign(
							sf
								.sub(rate.mul(m.U))
								.sub(sf.sub(sb).mul(through.oneMinus()))
								.add(m.S)
								.add(L.sub(sf).mul(through)),
						);
					}).Else(() => {
						// The surface lies beyond every bank and E1 is nearly uniform across
						// them: E1 transmission at the entry stands for the interval and
						// E1's interval in-scatter is attenuated by the mean local transmission.
						result.assign(
							sa
								.add(ta.mul(coarse.rgb))
								.add(sb.sub(sa).mul(coarse.a.add(1).mul(0.5)))
								.add(sf.sub(sb).add(L.sub(sf)).mul(coarse.a)),
						);
					});
				});
			});
			return result;
		},
	};
}
