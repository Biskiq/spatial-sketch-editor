import {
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
	Loop,
	vec4,
	rtt,
	screenUV,
	fwidth,
	normalWorldGeometry,
	step,
	mix,
	cameraPosition,
	exp,
	float,
	log,
	max,
	min,
	select,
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
type Read = (d: Scalar) => Color;
function volume(data: Float32Array, n: number) {
	const t = new Data3DTexture(
		Uint16Array.from(data, (v) => DataUtils.toHalfFloat(Math.min(65000, v))),
		n,
		n,
		n * 6,
	);
	t.type = HalfFloatType;
	t.needsUpdate = true;
	return t;
}
export function fogView() {
	const grid = texture3D(volume(new Float32Array(24), 1));
	const lo = uniform(new Vector3()),
		extent = uniform(new Vector3(1, 1, 1));
	const enabled = uniform(0);
	const eye = uniform(new Vector3()),
		inverse = uniform(new Matrix4());
	function lookup(p: Color, dir: Color) {
		const uv = p.sub(lo).div(extent).clamp(0, 0.999999).toVar();
		const sample = (component: Scalar, axis: number) =>
			grid
				.sample(
					vec3(
						uv.xy,
						uv.z.add(select(component.greaterThanEqual(0), float(axis), float(axis + 1))).div(6),
					),
				)
				.level(float(0))
				.mul(component.mul(component));
		const cell = sample(dir.x, 0).add(sample(dir.y, 2)).add(sample(dir.z, 4)).toVar();

		return cell;
	}
	// Only whole-bank rays share a half-resolution estimate. Accumulate the
	// local source and optical depth independently of the surface behind it.
	const broad = rtt(
		Fn(() => {
			const ndc = screenUV.mul(2).sub(1);
			const h = inverse.mul(vec4(ndc.x, ndc.y.negate(), 0.5, 1));
			const dir = h.xyz.div(h.w).sub(eye).normalize().toVar();
			const inv = step(vec3(0), dir).mul(2).sub(1).div(max(dir.abs(), 1e-7));
			const a = lo.sub(eye).mul(inv),
				b = lo.add(extent).sub(eye).mul(inv);
			const low = min(a, b),
				high = max(a, b);
			const start = max(0, max(low.x, max(low.y, low.z))).toVar();
			const ds = max(0, min(high.x, min(high.y, high.z)).sub(start))
				.div(24)
				.toVar();
			const light = vec3(0).toVar(),
				tr = float(1).toVar();
			Loop(24, ({ i }) => {
				const p = eye.add(dir.mul(start.add(ds.mul(float(i).add(0.5)))));
				const cell = lookup(p, dir);
				const t = exp(cell.a.mul(ds).negate()).toVar();
				light.addAssign(cell.rgb.mul(tr).mul(t.oneMinus()).div(max(cell.a, 1e-8)));
				tr.mulAssign(t);
			});
			return vec4(light, tr);
		})(),
		null,
		null,
		{ resolutionScale: 0.5, depthBuffer: false },
	);

	return {
		updateCamera(camera: Camera) {
			camera.updateWorldMatrix(true, false);
			eye.value.setFromMatrixPosition(camera.matrixWorld);
			inverse.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
		},
		set(fog: WeatherBank['fog']) {
			enabled.value = fog ? 1 : 0;
			if (fog) {
				lo.value.fromArray(fog.min);
				extent.value.fromArray(fog.size);
				grid.value.dispose();
				grid.value = volume(fog.data, fog.n);
			}
		},
		dispose() {
			broad.renderTarget?.dispose();
			grid.value.dispose();
		},
		// Clip to the bank. Convert E1's cumulative samples to coefficients over
		// that interval, adding them only once alongside the local coefficients.
		apply(dir: Color, far: Scalar, L: Color, T: Read, S: Read) {
			const inv = step(vec3(0), dir).mul(2).sub(1).div(max(dir.abs(), 1e-7));
			const a = lo.sub(cameraPosition).mul(inv),
				b = lo.add(extent).sub(cameraPosition).mul(inv);
			const low = min(a, b),
				high = max(a, b);
			const start = min(far, max(0, max(low.x, max(low.y, low.z)))).toVar();
			const end = max(start, min(far, min(high.x, min(high.y, high.z)))).toVar();
			const ds = end.sub(start).div(24).toVar();
			const ta = max(T(start), vec3(1e-8)).toVar(),
				tb = max(T(end), vec3(1e-8)).toVar();
			const sa = S(start).toVar(),
				sb = S(end).toVar();
			const tau = log(max(ta.div(tb), vec3(1))).toVar();
			const air = tau.div(max(ds.mul(24), 1e-6)).toVar();
			const j = sb
				.sub(sa)
				.div(ta)
				.mul(max(tau, vec3(1e-5)).div(max(vec3(1).sub(exp(tau.negate())), vec3(1e-5))))
				.div(max(ds.mul(24), 1e-6))
				.toVar();
			const result = sa.toVar(),
				through = ta.toVar();
			const coarse = broad.sample(screenUV).level(float(0)).toVar();
			const full = far
				.lessThanEqual(min(high.x, min(high.y, high.z)))
				.or(fwidth(far).greaterThan(far.mul(0.01)))
				.or(fwidth(normalWorldGeometry).length().greaterThan(0.02))
				.or(fwidth(coarse.a).greaterThan(0.01))
				.or(fwidth(coarse.rgb).length().greaterThan(coarse.rgb.length().mul(0.05)))
				.or(cameraPosition.sub(eye).length().greaterThan(0.001))
				.or(tau.length().greaterThan(0.001));
			If(full, () => {
				Loop(24, ({ i }) => {
					const p = cameraPosition.add(dir.mul(start.add(ds.mul(float(i).add(0.5)))));
					const cell = lookup(p, dir);
					const sigma = air.add(cell.a);
					const t = exp(sigma.mul(ds).negate()).toVar();
					const length = mix(
						vec3(ds),
						vec3(1)
							.sub(t)
							.div(max(sigma, vec3(1e-8))),
						step(vec3(0.0001), sigma.mul(ds)),
					);
					result.addAssign(through.mul(length).mul(j.add(cell.rgb)));
					through.mulAssign(t);
				});
			}).Else(() => {
				// E1 varies little across this interval. Retain its integrated source,
				// attenuated by mean local transmission. The far term already includes E1.
				result.addAssign(ta.mul(coarse.rgb).add(sb.sub(sa).mul(coarse.a.add(1).mul(0.5))));
				through.assign(tb.mul(coarse.a));
			});
			return select(
				enabled.greaterThan(0).and(end.greaterThan(start)),
				result.add(through.mul(L.sub(sb).div(tb))),
				L,
			);
		},
	};
}
