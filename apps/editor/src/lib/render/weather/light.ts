import { Vector3 } from 'three';
import { cos, exp, float, max, positionWorld, sin, uniform } from 'three/tsl';
import type { CloudLayer } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import { triple } from './clouds';

// Convolution along the layer ray preserves the three horizontal Fourier
// modes. Integrate complex amplitudes once per body edit instead of marching
// from every shaded fragment. The projected intercept uses world metres.
export function projectedModes(c: CloudLayer, d: Vec3) {
	const k = (2 * Math.PI) / 4096;
	const seed = (Math.imul(c.seed, 0x9e3779b1) * Math.PI) / 2147483648;
	const dy = Math.max(0.0001, d[1]);
	const scale = c.opticalDepth / dy;
	const amplitudes = [0.55, 0.3, 0.15];
	const frequencies = [
		[3, 1],
		[2, -5],
		[9, 7],
	];
	const phases = [seed, 2 * seed - Math.PI / 2, -3 * seed];
	let base = 0;
	const real = [0, 0, 0],
		imag = [0, 0, 0];
	for (let i = 0; i < 32; i++) {
		const t = (i + 0.5) / 32,
			y = c.base + (c.top - c.base) * t;
		const weight = (30 * t * t * (1 - t) * (1 - t) * scale) / 32;
		base += weight * c.coverage;
		frequencies.forEach(([a, b], j) => {
			const phase =
				phases[j]! +
				k *
					(a! * ((y * d[0]) / dy - c.originX - c.phaseX) +
						b! * ((y * d[2]) / dy - c.originZ - c.phaseZ));
			const w = weight * amplitudes[j]! * Math.min(c.coverage, 1 - c.coverage);
			real[j] += w * Math.cos(phase);
			imag[j] -= w * Math.sin(phase);
		});
	}
	return {
		base,
		real,
		imag,
		x: triple((i) => k * frequencies[i]![0]!),
		z: triple((i) => k * frequencies[i]![1]!),
		slope: [d[0] / dy, d[2] / dy] as const,
	};
}
export function cloudLight() {
	const base = uniform(0),
		real = uniform(new Vector3()),
		imag = uniform(new Vector3()),
		radiant = uniform(new Vector3());
	const sx = uniform(0),
		sz = uniform(0);
	const k = (2 * Math.PI) / 4096;
	const x = positionWorld.x.sub(positionWorld.y.mul(sx)).mul(k);
	const z = positionWorld.z.sub(positionWorld.y.mul(sz)).mul(k);
	const phase = float(0).add(x).mul(3).add(z);
	const wave = (p: typeof phase, a: typeof real.x, b: typeof imag.x) =>
		cos(p).mul(a).add(sin(p).mul(b));
	const depth = base
		.add(wave(phase, real.x, imag.x))
		.add(wave(x.mul(2).sub(z.mul(5)), real.y, imag.y))
		.add(wave(x.mul(9).add(z.mul(7)), real.z, imag.z));
	return {
		node: radiant.mul(exp(max(depth, 0).negate())),
		update(c: CloudLayer | undefined, d: Vec3, rgb: Vec3) {
			if (!c) {
				base.value = 0;
				real.value.setScalar(0);
				imag.value.setScalar(0);
				radiant.value.fromArray(rgb);
				return;
			}
			const m = projectedModes(c, d);
			base.value = m.base;
			real.value.fromArray(m.real);
			imag.value.fromArray(m.imag);
			sx.value = m.slope[0];
			sz.value = m.slope[1];
			radiant.value.fromArray(rgb);
		},
	};
}

const bindings = new WeakMap<import('three').DirectionalLight, ReturnType<typeof cloudLight>>();
export function bindCloud(
	light: import('three').DirectionalLight,
	layer: CloudLayer | undefined,
	direction: Vec3,
) {
	if (!layer && !bindings.has(light)) return;
	const binding = bindings.get(light) ?? cloudLight();
	bindings.set(light, binding);
	Object.assign(light, { colorNode: binding.node });
	binding.update(layer, direction, [
		light.color.r * light.intensity,
		light.color.g * light.intensity,
		light.color.b * light.intensity,
	]);
}
