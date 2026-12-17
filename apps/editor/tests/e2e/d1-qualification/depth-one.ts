/**
 * The LF6 depth-one differential: D1's unreflected sky plus one diffuse reflection
 * (`sky + bounceOne`) at the LF6 cards, against the independent analytic one-bounce
 * reference (tests/e2e/lf6-qualification/reference.ts). Two D1 variants separate
 * discretization from transport:
 * - `patch`: production D1, ρ H0 averaged over the 0.5 m solver patch hit;
 * - `point`: the same V1 gather rays, but ρ H0 evaluated exactly at each hit point
 *   (shadow rays and a nested 32-ray sky integral through V1), so its only
 *   difference from the reference is the V1 versus analytic intersection path.
 */
import type { Vec3 } from '$lib/render/atmosphere/types';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { classify, castRay, type PatchSet, buildPatchSet } from '$lib/render/diffuse/exchange';
import { basis, cosineDirection, stream, vec3 } from '$lib/render/diffuse/random';
import { castShadow, emptyShadow, radiometry, shadowValue, skyRadiance } from '$lib/render/diffuse/sources';
import { ESCAPE, type DiffuseOptions, type DiffuseSources, type Receiver, type ReflectanceTable } from '$lib/render/diffuse/types';
import type { OpticalScene } from '$lib/render/optics/scene';
import type { Patch } from '../lf6-qualification/specimen';

export const LUMINANCE = (rgb: ArrayLike<number>) => 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;

/** The reference's nine points per card (±0.13 m in its tangent frame). */
export function cardReceivers(card: Patch): Receiver[] {
	const n = card.normal;
	const a: Vec3 = Math.abs(n[0]) > 0.5 ? [0, 1, 0] : [1, 0, 0];
	const t = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]];
	const l = Math.hypot(t[0]!, t[1]!, t[2]!);
	const tt = t.map((v) => v / l);
	const b = [n[1] * tt[2]! - n[2] * tt[1]!, n[2] * tt[0]! - n[0] * tt[2]!, n[0] * tt[1]! - n[1] * tt[0]!];
	const out: Receiver[] = [];
	for (const s of [-0.13, 0, 0.13])
		for (const c of [-0.13, 0, 0.13])
			out.push({ position: vec3((k) => card.point[k]! + s * tt[k]! + c * b[k]!), normal: n });
	return out;
}

export async function depthOnePatch(
	scene: OpticalScene,
	cards: readonly Patch[],
	reflectance: ReflectanceTable,
	sources: DiffuseSources,
	options: Partial<DiffuseOptions>,
	gatherRays: number,
) {
	const engine = new DiffuseEngine(options);
	const receivers = cards.flatMap(cardReceivers);
	const result = await engine.update(scene, { reflectance, sources, receivers, changes: [], gatherRays });
	if (result === 'cancelled') throw new Error('cancelled');
	const readings = Object.fromEntries(
		cards.map((card, c) => {
			const rgb = [0, 0, 0];
			for (let r = c * 9; r < c * 9 + 9; r++)
				for (let k = 0; k < 3; k++) rgb[k] += (result.receivers.sky[r * 3 + k]! + result.receivers.bounceOne[r * 3 + k]!) / 9;
			return [card.name, { rgb, luminance: LUMINANCE(rgb) }];
		}),
	);
	return { readings, result };
}

/** ρ H0 evaluated exactly at a hit point (π × outgoing Lambert radiance of one reflection). */
function pointExitance(scene: OpticalScene, set: PatchSet, sources: DiffuseSources, q: Vec3, n: Vec3, rho: ArrayLike<number>, seed: string, nested: number) {
	const origin = vec3((k) => q[k]! + n[k]! * 2e-5);
	const e = [0, 0, 0];
	const work = { rays: 0, triangles: 0, uncertain: 0 };
	for (const light of sources.lights) {
		const row = emptyShadow(1, light);
		castShadow(scene, light, origin, n, row, 0, work);
		const scale = radiometry(light);
		for (let k = 0; k < 3; k++) e[k] += shadowValue(row, 0, k) * scale[k]!;
	}
	const radiance = skyRadiance(sources.sky);
	const sample = stream(7, seed);
	const frame = basis(n);
	for (let i = 0; i < nested; i++) {
		const d = cosineDirection(n, frame, sample(i, 3), sample(i, 4));
		const hit = classify(set, castRay(scene, origin, d, work));
		if (hit.target !== ESCAPE) continue;
		const l = radiance(d);
		for (let k = 0; k < 3; k++) e[k] += (Math.PI * hit.transmission[k]! * l[k]!) / nested;
	}
	return e.map((v, k) => v * rho[k]!);
}

export function depthOnePoint(
	scene: OpticalScene,
	cards: readonly Patch[],
	reflectance: ReflectanceTable,
	sources: DiffuseSources,
	{ seed = 1, rays = 1024, nested = 32 } = {},
) {
	const { set } = buildPatchSet(scene, 0.5, null);
	const radiance = skyRadiance(sources.sky);
	const work = { rays: 0, triangles: 0, uncertain: 0 };
	const readings: Record<string, { rgb: number[]; luminance: number }> = {};
	for (const card of cards) {
		const rgb = [0, 0, 0];
		for (const [r, receiver] of cardReceivers(card).entries()) {
			const sample = stream(seed, `point|${card.name}|${r}`);
			const frame = basis(receiver.normal);
			const origin = vec3((k) => receiver.position[k]! + receiver.normal[k]! * 2e-5);
			for (let i = 0; i < rays; i++) {
				const d = cosineDirection(receiver.normal, frame, sample(i, 3), sample(i, 4));
				const result = castRay(scene, origin, d, work);
				const hit = classify(set, result);
				let l: number[] = [0, 0, 0];
				if (hit.target === ESCAPE) l = radiance(d).map((v, k) => Math.PI * v * hit.transmission[k]!);
				else if (hit.target >= 0 && (result.status === 'incident') && result.hit) {
					const patch = set.patches[hit.target]!;
					const rho = reflectance.get(patch.material)?.rho ?? [0, 0, 0];
					const n = patch.normal;
					l = pointExitance(scene, set, sources, result.hit.position, n, rho, `${card.name}|${r}|${i}`, nested);
				}
				for (let k = 0; k < 3; k++) rgb[k] += l[k]! / (9 * rays);
			}
		}
		readings[card.name] = { rgb, luminance: LUMINANCE(rgb) };
	}
	return { readings, work };
}
