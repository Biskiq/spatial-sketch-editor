/**
 * The exact sphere in V1 and everything that casts through it: intersection, identity,
 * medium, energy, concentration, reciprocity, D1 and the glass exit table.
 */
import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	Mesh,
	MeshLambertMaterial,
	SphereGeometry,
	type BufferGeometry,
	type Material,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { occurrencePatches, patchOfHit } from '$lib/render/diffuse/patches';
import { OCCLUDED } from '$lib/render/diffuse/types';
import { closedSolid } from '$lib/render/diffuse/faces';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { intersectSurface, worldSurface } from '$lib/render/optics/exact-surface';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OpticalHit, RayInput } from '$lib/render/optics/types';
import {
	applyExactSurface,
	clearExactSurface,
	surfaceProxy,
} from '$lib/render/resources/exact-surface-material';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import {
	scatterForwardDielectric,
	scatterForwardOpaqueSpecular,
} from '$lib/render/g4/forward-scattering';
import { sampler } from '$lib/render/transport/random';

const R = 0.34;
const CENTRE: Vec3 = [0.2, 0.9, -0.1];
const unit = () => new SphereGeometry(0.5, 32, 24);
const glass = (t: number) =>
	createOpticalSolidMaterial({
		transmittance: [t, t, t],
		distance: 0.5,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0,
	});
const metal = () => new MeshStandardNodeMaterial({ metalness: 1, roughness: 0.03 });

function mesh(name: string, geometry: BufferGeometry, material: Material, at: Vec3, scale = 1) {
	const result = new Mesh(geometry, material);
	result.uuid = name;
	result.position.set(...at);
	result.scale.setScalar(scale);
	result.updateMatrixWorld();
	return result;
}

async function install(ball: Mesh, capture = createOpticalCapture()) {
	const floor = mesh('floor', new BoxGeometry(12, 0.04, 12), new MeshLambertMaterial(), [0, 0, 0]);
	const { update } = await capture(
		[floor, ball],
		{ project: 'sphere', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const result = scene.install(update);
	expect(result.status).toBe('installed');
	const [path, occurrence] = [...scene.occurrences].find(([key]) => key.includes('ball'))!;
	return { scene, path, occurrence, result };
}

function exact<T extends MeshStandardNodeMaterial>(material: T): T {
	applyExactSurface(material, surfaceProxy('sphere', unit())!);
	return material;
}
const exactBall = (material: MeshStandardNodeMaterial) =>
	install(mesh('ball', unit(), exact(material), CENTRE, 2 * R));

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3): Vec3 => a.map((v) => v / Math.hypot(...a)) as unknown as Vec3;

function hitOf(scene: OpticalScene, ray: Omit<RayInput, 'mip'>): OpticalHit | null {
	const result = queryOpticalScene(scene, { kind: 'nearest', ray: { ...ray, mip: 0 } });
	if (result.status === 'hit') return result.hit;
	expect(result.status).toBe('clear');
	return null;
}
const restart = (hit: OpticalHit) => ({
	origin: hit.position,
	from: { position: hit.position, normal: hit.normal, positionError: hit.positionError },
});

describe('the accepted sphere', () => {
	it('is the one the transform places, and only under a similarity', () => {
		const placed = mesh('m', unit(), metal(), CENTRE, 2 * R);
		placed.rotation.set(0.3, 1.1, -0.7);
		placed.updateMatrixWorld();
		const sphere = worldSurface('sphere', placed.matrixWorld.elements)!;
		expect(sphere.radius).toBeCloseTo(R, 14);
		placed.scale.y *= 1.0001;
		placed.updateMatrixWorld();
		expect(worldSurface('sphere', placed.matrixWorld.elements)).toBeNull();
	});

	it('keeps its precision for a small sphere far away and at grazing incidence', () => {
		const sphere = { kind: 'sphere', centre: [0, 0, -5000], radius: 0.01 } as const;
		for (const b of [0, 0.5, 0.99, 0.999999]) {
			const [near, far] = intersectSurface([0.01 * b, 0, 0], [0, 0, -1], sphere)!;
			const half = 0.01 * Math.sqrt(1 - b * b);
			expect(Math.abs(near.distance - (5000 - half))).toBeLessThan(2e-12);
			expect(Math.abs(far.distance - (5000 + half))).toBeLessThan(2e-12);
		}
		expect(intersectSurface([0.01 * 1.000001, 0, 0], [0, 0, -1], sphere)).toBeNull();
		expect(intersectSurface([0.01, 0, 0], [0, 0, -1], sphere)).toBeNull();
	});

	it('gives V1 exact distance, facing, normal and bounds from outside and inside', async () => {
		const { scene, occurrence } = await exactBall(glass(1));
		const random = sampler(1, 2, 3);
		let hits = 0;
		for (let i = 0; i < 2000; i++) {
			const direction = norm([random.next() - 0.5, random.next() - 0.5, random.next() - 0.5]);
			const inside = i % 2 === 0;
			const spread = inside ? 0.5 * R : 1.4 * R;
			const near = [0, 1, 2].map((k) => CENTRE[k]! + (random.next() - 0.5) * spread) as never;
			const origin = inside
				? (near as Vec3)
				: ((near as Vec3).map((c, k) => c - 1.5 * R * direction[k]!) as never as Vec3);
			const hit = hitOf(scene, { origin, direction });
			const roots = intersectSurface(origin, direction, {
				kind: 'sphere',
				centre: CENTRE,
				radius: R,
			})?.map((root) => root.distance) as [number, number] | undefined;
			if (!roots || roots[1] < 0) {
				expect(hit?.instancePath.includes('ball') ?? false).toBe(false);
				continue;
			}
			hits++;
			expect(hit!.side).toBe(roots[0] >= 0 ? 'front' : 'back');
			expect(hit!.distance).toBeCloseTo(roots[0] >= 0 ? roots[0] : roots[1], 13);
			expect(Math.abs(Math.hypot(...sub(hit!.position, CENTRE)) - R)).toBeLessThan(1e-15 * 8);
			expect(dot(hit!.normal, norm(sub(hit!.position, CENTRE)))).toBeCloseTo(1, 14);
			// One surface: the shading normal can never leak past the geometric one.
			expect(Math.abs(dot(hit!.shading.normal, hit!.normal))).toBeCloseTo(1, 14);
			for (let k = 0; k < 3; k++) {
				expect(hit!.position[k]!).toBeGreaterThanOrEqual(occurrence.bounds.min.getComponent(k));
				expect(hit!.position[k]!).toBeLessThanOrEqual(occurrence.bounds.max.getComponent(k));
			}
		}
		expect(hits).toBeGreaterThan(1000);
	});

	it('names its representation in the mesh key and reads it back both ways', async () => {
		const capture = createOpticalCapture();
		const material = metal();
		const ball = mesh('ball', unit(), material, CENTRE, 2 * R);
		const before = await install(ball, capture);
		exact(material);
		const during = await install(ball, capture);
		clearExactSurface(material);
		const after = await install(ball, capture);
		expect(before.occurrence.exact).toBeNull();
		expect(during.occurrence.exact).toMatchObject({ radius: R });
		expect(after.occurrence.exact).toBeNull();
		expect(during.occurrence.record.mesh).not.toBe(before.occurrence.record.mesh);
		expect(after.occurrence.record.mesh).toBe(before.occurrence.record.mesh);
	});

	it('is an exact qualified solid with the sphere volume and one exit-table surface', async () => {
		const { scene, occurrence } = await exactBall(glass(0.5));
		const solid = occurrence.solid!;
		if (solid.status !== 'qualified') throw new Error(solid.reason);
		expect(solid.volume).toBeCloseTo((4 / 3) * Math.PI * R ** 3, 14);
		const table = scene.solidExitTable(solid.mesh!, solid.medium, solid.materialIndices)!;
		expect(table.analytic).toEqual({ kind: 'sphere', center: [0, 0, 0], radius: 0.5 });
	});
});

/** Trace one ray through the ball; `event` forces reflection or transmission per hit. */
function walk(
	scene: OpticalScene,
	kind: 'glass' | 'metal',
	origin: Vec3,
	direction: Vec3,
	next: () => number,
	force?: 'transmission',
	absorb = 1,
) {
	let from: { origin: Vec3; from?: RayInput['from'] } = { origin };
	let d = direction;
	let stack: readonly unknown[] = [];
	let weight = 1;
	let touched = 0;
	for (let step = 0; step < 64; step++) {
		const hit = hitOf(scene, { ...from, direction: d });
		if (!hit || hit.instancePath.includes('floor'))
			return { end: 'out' as const, weight, direction: d, hit, touched, from };
		if (stack.length) weight *= absorb ** (hit.distance / 0.5);
		touched++;
		let result;
		if (kind === 'metal') {
			result = scatterForwardOpaqueSpecular(
				hit,
				{ rho: [0, 0, 0], f0: [1, 1, 1], roughness: 0, metalness: 1, emission: [0, 0, 0], labels: [] },
				d,
				550,
				next(),
				next(),
				next(),
				next(),
			);
			if (result.outcome !== 'continue-specular')
				return { end: 'refused' as const, reason: JSON.stringify(result), touched };
			weight *= result.weight[0];
		} else {
			if (hit.mediumInterface.kind !== 'dielectric') throw new Error('not glass');
			let attempts = 0;
			do {
				result = scatterForwardDielectric(
					hit,
					hit.mediumInterface.medium,
					d,
					stack as never,
					null,
					next(),
					next(),
					next(),
				);
				if (result.outcome !== 'scatter')
					return { end: 'refused' as const, reason: JSON.stringify(result), touched };
			} while (
				force &&
				attempts++ < 400 &&
				dot(result.outgoingDirection, hit.normal) * dot(d, hit.normal) < 0
			);
			weight *= result.weight;
			stack = result.nextStack;
		}
		d = result.outgoingDirection;
		from = restart(hit);
	}
	return { end: 'trapped' as const, weight, touched };
}

describe('light through and off the exact sphere', () => {
	const sun: Vec3 = [0, -1, 0];
	/** Stratified rays over the disc that the sphere intercepts. */
	function* beam(side: number, seed: number) {
		for (let i = 0; i < side * side; i++) {
			const random = sampler(seed, i, 0);
			const r = R * Math.sqrt((Math.floor(i / side) + random.next()) / side);
			const phi = (2 * Math.PI * ((i % side) + random.next())) / side;
			const x = r * Math.cos(phi);
			const z = r * Math.sin(phi);
			yield { r, random, origin: [CENTRE[0] + x, 3, CENTRE[2] + z] as Vec3 };
		}
	}
	const fresnel = (b: number) => {
		const ci = Math.sqrt(1 - b * b);
		const ct = Math.sqrt(1 - (b / 1.5) ** 2);
		const s = (ci - 1.5 * ct) / (ci + 1.5 * ct);
		const p = (1.5 * ci - ct) / (1.5 * ci + ct);
		return { f: (s * s + p * p) / 2, chord: 2 * R * ct };
	};

	it('conserves the flux of a clear ball exactly, with no refusal', async () => {
		const { scene } = await exactBall(glass(1));
		let sum = 0;
		let count = 0;
		for (const { origin, random } of beam(100, 5)) {
			const path = walk(scene, 'glass', origin, sun, () => random.next());
			if (path.end === 'refused') throw new Error(path.reason);
			count++;
			sum += path.weight;
		}
		expect(sum / count).toBeCloseTo(1, 6);
	});

	it('never refuses a mirror path for a shading leak, and never gains energy', async () => {
		const { scene } = await exactBall(metal());
		let sum = 0;
		let count = 0;
		for (const { origin, random } of beam(100, 5)) {
			const path = walk(scene, 'metal', origin, sun, () => random.next());
			count++;
			// Microfacet sampling below the horizon absorbs; it is not a geometry refusal.
			if (path.end === 'refused') expect(path.reason).not.toContain('shading-leak');
			else sum += path.weight!;
		}
		expect(sum / count).toBeLessThanOrEqual(1);
		expect(sum / count).toBeGreaterThan(0.98);
	});

	it('leaves the absorbing ball with the closed-form flux', async () => {
		const { scene } = await exactBall(glass(0.5));
		let sum = 0;
		let square = 0;
		let count = 0;
		for (const { origin, random } of beam(150, 6)) {
			const path = walk(scene, 'glass', origin, sun, () => random.next(), undefined, 0.5);
			if (path.end !== 'out') throw new Error(path.end);
			sum += path.weight;
			square += path.weight ** 2;
			count++;
		}
		// Every internal bounce repeats one angle and one chord: a geometric series.
		let truth = 0;
		const n = 20000;
		for (let i = 0; i < n; i++) {
			const { f, chord } = fresnel(Math.sqrt((i + 0.5) / n));
			const a = 0.5 ** (chord / 0.5);
			truth += (f + ((1 - f) ** 2 * a) / (1 - f * a)) / n;
		}
		const mean = sum / count;
		const error = Math.sqrt((square / count - mean ** 2) / count);
		expect(Math.abs(mean - truth)).toBeLessThan(4 * error);
		expect(error / truth).toBeLessThan(0.003);
	});

	it('concentrates each ray where the ball lens sends it, and sends it back again', async () => {
		const { scene } = await exactBall(glass(1));
		for (const b of [1e-4, 0.1, 0.35, 0.6, 0.85, 0.99]) {
			for (const phi of [0.3, 2, 4.4]) {
				const radial: Vec3 = [Math.cos(phi), 0, Math.sin(phi)];
				const origin: Vec3 = [
					CENTRE[0] + b * R * radial[0],
					3,
					CENTRE[2] + b * R * radial[2],
				];
				const random = sampler(7, Math.round(b * 1e4), Math.round(phi * 10));
				const path = walk(scene, 'glass', origin, sun, () => random.next(), 'transmission');
				if (path.end !== 'out' || !path.hit) throw new Error('lost');
				expect(path.touched).toBe(2);
				// Deviation 2(θi − θt); the exit sits at polar angle π + θi − 2θt from the top.
				const ti = Math.asin(b);
				const tt = Math.asin(b / 1.5);
				const turn = 2 * (ti - tt);
				expect(dot(path.direction, radial)).toBeCloseTo(-Math.sin(turn), 12);
				expect(path.direction[1]).toBeCloseTo(-Math.cos(turn), 12);
				const at = ti - 2 * tt;
				const exit = [-R * Math.sin(at), -R * Math.cos(at)] as const;
				// The floor's height is stored in float32.
				const drop = CENTRE[1] + exit[1] - path.hit.position[1];
				const landing = exit[0] - drop * Math.tan(turn);
				const offset = sub(path.hit.position, CENTRE);
				expect(offset[0] * radial[0] + offset[2] * radial[2]).toBeCloseTo(landing, 10);

				const reverse = walk(
					scene,
					'glass',
					path.hit.position,
					path.direction.map((v) => -v) as never,
					() => random.next(),
					'transmission',
				);
				if (reverse.end !== 'out') throw new Error('irreversible');
				expect(reverse.direction[1]).toBeCloseTo(1, 12);
				const { origin: last } = reverse.from;
				expect(last[0]).toBeCloseTo(origin[0], 10);
				expect(last[2]).toBeCloseTo(origin[2], 10);
			}
		}
	});

	it('reflects through exactly twice the incidence angle', async () => {
		const { scene } = await exactBall(metal());
		for (const b of [0.05, 0.4, 0.7, 0.95, 0.9999]) {
			const hit = hitOf(scene, { origin: [CENTRE[0] + b * R, 3, CENTRE[2]], direction: sun })!;
			const n = hit.shading.normal;
			const k = 2 * dot(sun, n);
			const turn = 2 * Math.asin(b);
			expect(sun[0] - k * n[0]).toBeCloseTo(Math.sin(turn), 12);
			expect(sun[1] - k * n[1]).toBeCloseTo(Math.cos(turn), 12);
		}
	});
});

describe('the exact sphere in D1', () => {
	it('blocks without receiving, and buries no receiver', async () => {
		const { scene, occurrence, path } = await exactBall(metal());
		const patches = occurrencePatches(occurrence, 0.25);
		expect(patches.patches).toHaveLength(0);
		const hit = hitOf(scene, { origin: [CENTRE[0], 3, CENTRE[2]], direction: [0, -1, 0] })!;
		expect(hit.instancePath).toBe(path);
		expect(patchOfHit(patches, hit)).toBe(OCCLUDED);
		expect(closedSolid(occurrence)).toEqual({ closed: true, solid: null });
	});

	it('shadows a segment to the silhouette and no further', async () => {
		const { scene } = await exactBall(metal());
		const visible = (x: number) => {
			const result = queryOpticalScene(scene, {
				kind: 'segment',
				start: [CENTRE[0] + x, 0.02 + 1e-6, CENTRE[2]],
				end: [CENTRE[0] + x, 3, CENTRE[2]],
				mip: 0,
			});
			if (result.status !== 'segment') throw new Error(result.status);
			return result.termination === 'endpoint';
		};
		expect(visible(R * (1 - 1e-9))).toBe(false);
		expect(visible(R * (1 + 1e-9))).toBe(true);
	});
});
