/**
 * The `spatial-v1` shoulder as a TSL node function, and the one registration of it.
 *
 * Three's output pass calls the function registered for `CustomToneMapping` with
 * the shaded colour and the renderer's `toneMappingExposure`. The product sets
 * that exposure to `2^EV`, so a display-exposure edit is a uniform write: no
 * material, shadow map, PMREM or optical product is touched.
 *
 * The same function grades a mixed Stage frame (`mixed-frame.ts`), so there is one
 * implementation of the curve on the GPU and one reference on the CPU
 * (`reproduction.ts`).
 */
import { CustomToneMapping } from 'three';
import { Fn, float, max, select, vec3, vec4 } from 'three/tsl';
import type { WebGPURenderer } from 'three/webgpu';
import { SPATIAL_V1_KNEE } from './reproduction';

/** `rgb`: scene-linear, `exposure`: the linear gain `2^EV`. */
export const spatialShoulder = Fn(
	([color, exposure]: [never, never]) => {
		const x = (color as unknown as ReturnType<typeof vec3>).max(0).mul(exposure);
		const m = max(max(x.r, x.g), x.b);
		const knee = float(SPATIAL_V1_KNEE);
		const d = m.sub(knee);
		const s = knee.add(d.mul(1 - SPATIAL_V1_KNEE).div(d.add(1 - SPATIAL_V1_KNEE)));
		// Guard the division on the unselected branch only; below the knee the scale is 1.
		const scale = select(m.greaterThan(knee), s.div(max(m, 1e-6)), float(1));
		return x.mul(scale);
		// biome-ignore lint/suspicious/noExplicitAny: TSL's Fn typing is structural.
	},
	{ color: 'vec3', exposure: 'float', return: 'vec3' } as any,
);

/**
 * Grade a premultiplied colour: unassociate by non-zero coverage, shoulder,
 * reassociate. Alpha is untouched and zero coverage stays zero.
 */
export const spatialShoulderPremultiplied = Fn(
	([rgba, exposure]: [never, never]) => {
		const c = rgba as unknown as ReturnType<typeof vec4>;
		const a = c.a;
		const covered = a.greaterThan(1e-6);
		const straight = select(covered, c.rgb.div(max(a, 1e-6)), vec3(0));
		const graded = (
			spatialShoulder as unknown as (c: unknown, e: unknown) => ReturnType<typeof vec3>
		)(straight, exposure);
		return vec4(select(covered, graded.mul(a), vec3(0)), a);
		// biome-ignore lint/suspicious/noExplicitAny: TSL's Fn typing is structural.
	},
	{ rgba: 'vec4', exposure: 'float', return: 'vec4' } as any,
);

type LibraryHost = {
	library: { addToneMapping(fn: unknown, toneMapping: number): void };
};

const registered = new WeakSet<object>();

/**
 * Register the named mapping on one generation's real renderer, once. A fresh
 * generation is a fresh renderer and registers again; the registration is part
 * of the single factory, never a global.
 */
export function registerSpatialToneMapping(renderer: WebGPURenderer): void {
	if (registered.has(renderer)) return;
	(renderer as unknown as LibraryHost).library.addToneMapping(spatialShoulder, CustomToneMapping);
	registered.add(renderer);
}

/** The mapping constant a Canvas names for a Spatial World. */
export const SPATIAL_TONE_MAPPING = CustomToneMapping;
