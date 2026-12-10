/**
 * Independent one-bounce reference with matched path depth.
 *
 * Receiver irradiance E(p) = ∫ L(ω) cos θ dω over the patch hemisphere, where
 * L is the disc-free sky (or ground) radiance on escape, and at a first hit q
 * the Lambert radiance ρ(q)/π · (E_bodies + E_practicals + E_sky,direct)(q).
 * E_sky,direct is itself a nested cosine integral of escaping sky only, so the
 * path depth is exactly one diffuse reflection. Geometry is the frozen box and
 * card description of the specimen, intersected analytically: nothing here uses
 * the GPU visibility captures, the surface hierarchy or the LF5/LF6 integrators.
 */
import { DirectionalLight, PointLight, Vector3, type Scene } from 'three';
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { cachedGeographicOpticalProduct } from '$lib/render/geographic-environment';
import type { createSpecimen, Patch } from './specimen';

type Specimen = ReturnType<typeof createSpecimen>;
type Hit = { t: number; normal: Vec3; albedo: Vec3 };
type Surface = { hit(origin: Vec3, ray: Vec3, limit: number): Hit | null };

const EPSILON = 1e-4;
const LUMINANCE = ([r, g, b]: Vec3) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function visible(object: { visible: boolean; parent: unknown }): boolean {
	for (let node: any = object; node; node = node.parent) if (!node.visible) return false;
	return true;
}

function surfaces(specimen: Specimen): Surface[] {
	const out: Surface[] = [];
	for (const entry of specimen.parts) {
		if (!visible(entry.part)) continue;
		const { min, max } = entry;
		const albedo = entry.albedo();
		out.push({
			hit(o, d, limit) {
				let enter = -Infinity;
				let exit = Infinity;
				let axis = 0;
				for (let i = 0; i < 3; i += 1) {
					if (Math.abs(d[i]!) < 1e-12) {
						if (o[i]! < min[i]! || o[i]! > max[i]!) return null;
						continue;
					}
					const a = (min[i]! - o[i]!) / d[i]!;
					const b = (max[i]! - o[i]!) / d[i]!;
					const near = Math.min(a, b);
					if (near > enter) {
						enter = near;
						axis = i;
					}
					exit = Math.min(exit, Math.max(a, b));
				}
				if (exit < enter || enter <= EPSILON || enter >= limit) return null;
				const normal: [number, number, number] = [0, 0, 0];
				normal[axis] = d[axis]! > 0 ? -1 : 1;
				return { t: enter, normal, albedo };
			},
		});
	}
	// Radiometer cards are drawn, double-sided white Lambert planes.
	for (const card of specimen.patches) {
		const n = card.normal;
		const axis = n.findIndex((v) => v !== 0);
		out.push({
			hit(o, d, limit) {
				if (Math.abs(d[axis]!) < 1e-12) return null;
				const t = (card.point[axis]! - o[axis]!) / d[axis]!;
				if (t <= EPSILON || t >= limit) return null;
				for (let i = 0; i < 3; i += 1) {
					if (i === axis) continue;
					if (Math.abs(o[i]! + t * d[i]! - card.point[i]!) > 0.25) return null;
				}
				const facing = d[axis]! * n[axis]! < 0 ? 1 : -1;
				return { t, normal: n.map((v) => v * facing) as unknown as Vec3, albedo: [1, 1, 1] };
			},
		});
	}
	return out;
}

function nearest(all: readonly Surface[], o: Vec3, d: Vec3, limit = Infinity): Hit | null {
	let best: Hit | null = null;
	for (const surface of all) {
		const hit = surface.hit(o, d, best?.t ?? limit);
		if (hit) best = hit;
	}
	return best;
}

function frame(n: Vec3): [Vec3, Vec3] {
	const a: Vec3 = Math.abs(n[0]) > 0.5 ? [0, 1, 0] : [1, 0, 0];
	const t = new Vector3(...a).cross(new Vector3(...n)).normalize();
	const b = new Vector3(...n).cross(t);
	return [[t.x, t.y, t.z], [b.x, b.y, b.z]];
}

/** Stratified cosine direction `i` of `count` about `n`, rotated by `spin`. */
function cosine(n: Vec3, [t, b]: [Vec3, Vec3], i: number, count: number, spin: number): Vec3 {
	const u = (i + 0.5) / count;
	const phi = 2 * Math.PI * ((i * 0.618033988749895 + spin) % 1);
	const r = Math.sqrt(u);
	const x = r * Math.cos(phi);
	const y = r * Math.sin(phi);
	const z = Math.sqrt(1 - u);
	return [0, 1, 2].map((k) => x * t[k]! + y * b[k]! + z * n[k]!) as unknown as Vec3;
}

type Lights = {
	directional: { direction: Vec3; irradiance: Vec3 }[];
	points: { position: Vec3; intensity: Vec3 }[];
};

function lights(scene: Scene): Lights {
	const out: Lights = { directional: [], points: [] };
	scene.updateMatrixWorld(true);
	scene.traverse((object) => {
		if (!visible(object)) return;
		if (object instanceof DirectionalLight && object.intensity > 0) {
			const from = object.getWorldPosition(new Vector3());
			const to = object.target.getWorldPosition(new Vector3());
			const d = from.sub(to).normalize();
			const c = object.color;
			out.directional.push({
				direction: [d.x, d.y, d.z],
				irradiance: [c.r * object.intensity, c.g * object.intensity, c.b * object.intensity],
			});
		} else if (object instanceof PointLight && object.intensity > 0) {
			const p = object.getWorldPosition(new Vector3());
			const c = object.color;
			out.points.push({
				position: [p.x, p.y, p.z],
				intensity: [c.r * object.intensity, c.g * object.intensity, c.b * object.intensity],
			});
		}
	});
	return out;
}

export function referencePatches(
	specimen: Specimen,
	scene: Scene,
	sky: SceneGeographicSky,
	{ primary = 1024, nested = 32, rotations = [0, 0.543, 0.137], cards = specimen.patches } = {},
) {
	const product = cachedGeographicOpticalProduct(sky);
	if (product === undefined) return null;
	const all = surfaces(specimen);
	const sources = lights(scene);
	const skyRadiance = (d: Vec3): Vec3 =>
		(d[1] < 0 ? product.groundRadiance : product.field.sample(d)) as Vec3;

	function hitRadiance(q: Vec3, m: Vec3, albedo: Vec3, seed: number): Vec3 {
		const o: Vec3 = [q[0] + m[0] * 1e-3, q[1] + m[1] * 1e-3, q[2] + m[2] * 1e-3];
		const e: [number, number, number] = [0, 0, 0];
		for (const { direction, irradiance } of sources.directional) {
			const c = m[0] * direction[0] + m[1] * direction[1] + m[2] * direction[2];
			if (c <= 0 || nearest(all, o, direction)) continue;
			for (let k = 0; k < 3; k += 1) e[k] += irradiance[k]! * c;
		}
		for (const { position, intensity } of sources.points) {
			const v: Vec3 = [position[0] - q[0], position[1] - q[1], position[2] - q[2]];
			const d2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
			const d = Math.sqrt(d2);
			const l: Vec3 = [v[0] / d, v[1] / d, v[2] / d];
			const c = m[0] * l[0] + m[1] * l[1] + m[2] * l[2];
			if (c <= 0 || nearest(all, o, l, d)) continue;
			for (let k = 0; k < 3; k += 1) e[k] += (intensity[k]! * c) / Math.max(d2, 0.01);
		}
		const basis = frame(m);
		const skyDirect: [number, number, number] = [0, 0, 0];
		for (let i = 0; i < nested; i += 1) {
			const d = cosine(m, basis, i, nested, seed);
			if (nearest(all, o, d)) continue;
			const l = skyRadiance(d);
			for (let k = 0; k < 3; k += 1) skyDirect[k] += l[k]!;
		}
		for (let k = 0; k < 3; k += 1) e[k] += (Math.PI * skyDirect[k]!) / nested;
		return e.map((v, k) => (albedo[k]! * v) / Math.PI) as unknown as Vec3;
	}

	function patch(card: Patch) {
		const n = card.normal;
		const [t, b] = frame(n);
		const values = rotations.map((spin) => {
			const total: [number, number, number] = [0, 0, 0];
			let points = 0;
			for (const a of [-0.13, 0, 0.13]) {
				for (const c of [-0.13, 0, 0.13]) {
					points += 1;
					const p: Vec3 = [0, 1, 2].map(
						(k) => card.point[k]! + a * t[k]! + c * b[k]! + n[k]! * 1e-3,
					) as unknown as Vec3;
					for (let i = 0; i < primary; i += 1) {
						const d = cosine(n, [t, b], i, primary, spin);
						const hit = nearest(all, p, d);
						const l = hit
							? hitRadiance(
									[p[0] + hit.t * d[0], p[1] + hit.t * d[1], p[2] + hit.t * d[2]],
									hit.normal,
									hit.albedo,
									(i * 0.7548776662466927 + spin) % 1,
								)
							: skyRadiance(d);
						for (let k = 0; k < 3; k += 1) total[k] += l[k]!;
					}
				}
			}
			return total.map((v) => (Math.PI * v) / (points * primary)) as unknown as Vec3;
		});
		const rgb = [0, 1, 2].map(
			(k) => values.reduce((sum, value) => sum + value[k]!, 0) / values.length,
		) as unknown as Vec3;
		const lums = values.map(LUMINANCE);
		return { mean: LUMINANCE(rgb), rgb, repeatRange: Math.max(...lums) - Math.min(...lums) };
	}

	return {
		lights: sources,
		patches: Object.fromEntries(cards.map((card) => [card.name, patch(card)])),
	};
}
