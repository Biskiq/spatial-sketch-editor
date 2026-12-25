/**
 * The exact finite cylinder in the shared contract: intersection of its side, caps and
 * rims, admission with a cap at rest, V1 transport, D1 contact, the skylight and glass.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	CylinderGeometry,
	Euler,
	Matrix4,
	Mesh,
	MeshLambertMaterial,
	Quaternion,
	SphereGeometry,
	Vector3,
	type Material,
	type Object3D,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Vec3 } from '$lib/render/atmosphere/types';
import {
	contactSplit,
	contactUnderDielectric,
	solidOf,
	touchingSolids,
} from '$lib/render/diffuse/contact';
import { closedSolid } from '$lib/render/diffuse/faces';
import { occurrencePatches } from '$lib/render/diffuse/patches';
import { createOpticalCapture } from '$lib/render/optics/capture';
import {
	createExactSurfaceAdmission,
	registerExactCandidate,
	SURFACE_CLEARANCE,
} from '$lib/render/optics/exact-surface-admission';
import {
	cylinderPrism,
	intersectSurface,
	RIM_TOLERANCE,
	surfacePoint,
	surfaceReach,
	surfaceVolume,
	SURFACE_BOTTOM,
	SURFACE_SIDE,
	SURFACE_TOP,
	worldSurface,
	type AnalyticKind,
	type WorldCylinder,
} from '$lib/render/optics/exact-surface';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OpticalHit, RayInput } from '$lib/render/optics/types';
import { sampleSolidExitTable } from '$lib/render/optics/solid-exit-table';
import {
	applyExactSurface,
	clearExactSurface,
	exactSurfaceOf,
	surfaceProxy,
} from '$lib/render/resources/exact-surface-material';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import {
	scatterForwardDielectric,
	scatterForwardOpaqueSpecular,
} from '$lib/render/g4/forward-scattering';
import { createSurfaceOcclusion } from '$lib/render/skylight/surface-rays';
import { snapshotSurfaces } from '$lib/render/skylight/surface-meshes';
import { sampler } from '$lib/render/transport/random';

const undo: (() => void)[] = [];
afterEach(() => {
	for (const run of undo.splice(0)) run();
});

const metal = () => new MeshStandardNodeMaterial({ metalness: 1, roughness: 0.03 });
const glass = (t = 1) =>
	createOpticalSolidMaterial({
		transmittance: [t, t, t],
		distance: 0.5,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0,
	});
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) =>
	a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const unitOf = (v: readonly number[]) => v.map((c) => c / Math.hypot(...v)) as unknown as Vec3;

function solid(
	kind: AnalyticKind,
	material: MeshStandardNodeMaterial,
	at: Vec3,
	size: Vec3,
	turn: Vec3 = [0, 0, 0],
) {
	const mesh = new Mesh(
		kind === 'sphere' ? new SphereGeometry(0.5, 32, 24) : new CylinderGeometry(0.5, 0.5, 1, 48, 1),
		material as Material,
	);
	mesh.name = kind;
	mesh.position.set(...at);
	mesh.scale.set(...size);
	mesh.rotation.set(...turn);
	undo.push(
		registerExactCandidate(mesh, {
			kind,
			material: () => mesh.material as Material,
			bind(exact) {
				const drawn = mesh.material as MeshStandardNodeMaterial;
				if (exact === null) clearExactSurface(drawn);
				else applyExactSurface(drawn, exact);
			},
		}),
	);
	return mesh;
}
/** Radius 0.28 and height 0.72, standing with its base at `base`. */
const column = (material = metal(), base = 0.6, at: readonly [number, number] = [0, 0]) =>
	solid('cylinder', material, [at[0], base + 0.36, at[1]], [0.56, 0.72, 0.56]);
const box = (size: Vec3, at: Vec3) => {
	const mesh = new Mesh(new BoxGeometry(...size), new MeshLambertMaterial());
	mesh.position.set(...at);
	return mesh;
};
const plinth = () => box([0.8, 0.6, 0.8], [0, 0.3, 0]);
const isExact = (mesh: Mesh) => exactSurfaceOf(mesh.material as Material) !== null;
function decide(...roots: Object3D[]) {
	const admission = createExactSurfaceAdmission(() => true);
	admission.sync(roots);
	return admission;
}

const tilted = (): WorldCylinder =>
	worldSurface(
		'cylinder',
		new Matrix4().compose(
			new Vector3(0.4, 1.1, -0.3),
			new Quaternion().setFromEuler(new Euler(0.4, 0.9, -1.1)),
			new Vector3(0.5, 1.4, 0.5),
		).elements,
	) as WorldCylinder;

describe('the cylinder', () => {
	it('keeps its kind under rotation and any height, and under nothing else', () => {
		const at = (m: Matrix4) => worldSurface('cylinder', m.elements);
		expect(tilted().radius).toBeCloseTo(0.25, 14);
		expect(tilted().half).toBeCloseTo(0.7, 14);
		expect(at(new Matrix4().makeScale(1, 9, 1))).toMatchObject({ radius: 0.5, half: 4.5 });
		expect(at(new Matrix4().makeScale(1, 1, 1.001))).toBeNull();
		expect(at(new Matrix4().makeShear(0, 0.01, 0, 0, 0, 0))).toBeNull();
		expect(at(new Matrix4().makeScale(1, 0, 1))).toBeNull();
		expect(surfaceVolume(tilted())).toBeCloseTo(Math.PI * 0.25 ** 2 * 1.4, 14);
	});

	it('meets rays where its implicit form changes sign, on the part it names', () => {
		const surface = tilted();
		const { centre, axis, radius, half } = surface;
		const heightOf = (p: readonly number[]) =>
			dot(
				p.map((c, k) => c - centre[k]!),
				axis,
			);
		const acrossOf = (p: readonly number[]) => {
			const h = heightOf(p);
			return Math.hypot(...p.map((c, k) => c - centre[k]! - h * axis[k]!));
		};
		const outside = (p: readonly number[]) =>
			Math.max(Math.abs(heightOf(p)) - half, acrossOf(p) - radius);
		const reach = surfaceReach(surface);
		const random = sampler(3, 1, 4);
		const parts = [0, 0, 0];
		for (let i = 0; i < 8000; i++) {
			const inside = i % 4 === 0;
			const origin = centre.map(
				(c) => c + (random.next() - 0.5) * (inside ? 0.2 : 4),
			) as unknown as Vec3;
			const aim = centre.map((c) => c + (random.next() - 0.5) * 1.6);
			const direction = unitOf(
				inside ? aim.map((c, k) => c - centre[k]!) : aim.map((c, k) => c - origin[k]!),
			);
			const at = (t: number) => origin.map((c, k) => c + t * direction[k]!);
			const roots = intersectSurface(origin, direction, surface);
			if (!roots) {
				for (let t = -4; t <= 4; t += 0.05) expect(outside(at(t))).toBeGreaterThan(0);
				continue;
			}
			const [near, far] = roots;
			expect(far.distance).toBeGreaterThan(near.distance);
			expect(outside(at((near.distance + far.distance) / 2))).toBeLessThan(0);
			for (const [{ distance, part }, sign] of [
				[near, -1],
				[far, 1],
			] as const) {
				parts[part]!++;
				const p = at(distance);
				expect(Math.abs(outside(p))).toBeLessThan(1e-13);
				const gap = part === SURFACE_SIDE ? acrossOf(p) - radius : Math.abs(heightOf(p)) - half;
				expect(Math.abs(gap)).toBeLessThan(1e-13);
				const { position, normal } = surfacePoint(surface, part, p as unknown as Vec3)!;
				expect(Math.hypot(...position.map((c, k) => c - p[k]!))).toBeLessThan(1e-13);
				// Outward: the ray enters against the normal and leaves along it.
				expect(sign * dot(normal, direction)).toBeGreaterThan(0);
				if (part !== SURFACE_SIDE)
					expect(dot(normal, axis)).toBeCloseTo(part === SURFACE_TOP ? 1 : -1, 14);
				else expect(dot(normal, axis)).toBeCloseTo(0, 13);
				for (let k = 0; k < 3; k++)
					expect(Math.abs(position[k]! - centre[k]!)).toBeLessThanOrEqual(reach[k]! + 1e-13);
			}
		}
		for (const count of parts) expect(count).toBeGreaterThan(400);
	});

	it('orders its parts across each rim without a gap or an overlap', () => {
		const surface: WorldCylinder = {
			kind: 'cylinder',
			centre: [0, 0, 0],
			axis: [0, 1, 0],
			radius: 1,
			half: 1,
		};
		// Descending rays cross the rim at (1, 1): cap first inside it, side first outside it.
		const down = unitOf([-1, -1, 0]);
		const entry = (x: number) => intersectSurface([x + 1, 2, 0], down, surface)![0].part;
		expect(entry(1 - 1e-12)).toBe(SURFACE_TOP);
		expect(entry(1 + 1e-12)).toBe(SURFACE_SIDE);
		// Along the axis, level with a cap, and just past the side.
		expect(intersectSurface([0.3, 5, 0.2], [0, -1, 0], surface)).toEqual([
			{ distance: 4, part: SURFACE_TOP },
			{ distance: 6, part: SURFACE_BOTTOM },
		]);
		expect(intersectSurface([1 + 1e-12, 5, 0], [0, -1, 0], surface)).toBeNull();
		expect(intersectSurface([-5, 1, 0], [1, 0, 0], surface)).toBeNull();
		expect(intersectSurface([-5, 1 - 1e-12, 0], [1, 0, 0], surface)?.[0].part).toBe(SURFACE_SIDE);
		expect(intersectSurface([-5, 0, 1 + 1e-12], [1, 0, 0], surface)).toBeNull();
	});

	it('is contained by a closed outward prism within the rim tolerance', () => {
		const surface = tilted();
		const faces = cylinderPrism(surface);
		const { planes } = solidOf('prism', faces);
		expect(planes).not.toBeNull();
		let volume = 0;
		for (let f = 0; f < faces.length; f += 12) {
			const [a, b, c] = [0, 3, 6].map(
				(o) => new Vector3(faces[f + o]!, faces[f + o + 1]!, faces[f + o + 2]!),
			) as [Vector3, Vector3, Vector3];
			const n = b.clone().sub(a).cross(c.clone().sub(a));
			expect(n.normalize().dot(new Vector3().fromArray(faces, f + 9))).toBeCloseTo(1, 9);
			volume += a.dot(b.clone().cross(c)) / 6;
		}
		const excess = volume / surfaceVolume(surface) - 1;
		expect(excess).toBeGreaterThan(0);
		expect(excess).toBeLessThan((2 * RIM_TOLERANCE) / surface.radius);
	});

	it('takes a proxy only from a closed prism inscribed in it', () => {
		const proxy = surfaceProxy('cylinder', new CylinderGeometry(0.5, 0.5, 1, 48, 1))!;
		expect(proxy.scale).toBeCloseTo(1 / Math.cos(Math.PI / 48), 6);
		expect(surfaceProxy('cylinder', new CylinderGeometry(0.5, 0.5, 1, 48, 1))).toBe(proxy);
		for (const other of [
			new CylinderGeometry(0.5, 0.5, 1, 48, 1, true),
			new CylinderGeometry(0.4, 0.5, 1, 48, 1),
			new SphereGeometry(0.5, 32, 24),
			new BoxGeometry(1, 1, 1),
		])
			expect(surfaceProxy('cylinder', other)).toBeNull();
		expect(surfaceProxy('sphere', new CylinderGeometry(0.5, 0.5, 1, 48, 1))).toBeNull();
	});
});

describe('admission', () => {
	it('lets a cap rest on, hang from and overhang other surfaces', () => {
		const standing = column();
		decide(standing, plinth(), box([0.8, 0.2, 0.8], [0, 0.6 + 0.72 + 0.1, 0]));
		expect(isExact(standing)).toBe(true);
		const overhanging = column();
		decide(overhanging, box([0.2, 0.6, 0.2], [0.1, 0.3, 0]));
		expect(isExact(overhanging)).toBe(true);
	});

	it('refuses a surface at its side, one it sinks into and one that runs through it', () => {
		const alone = (other: Mesh, expected: boolean) => {
			const mesh = column();
			const admission = decide(mesh, other);
			expect(isExact(mesh)).toBe(expected);
			expect([...admission.stats().refused.values()]).toEqual(expected ? [] : ['contact']);
		};
		alone(box([0.1, 2, 2], [0.33 + SURFACE_CLEARANCE - 1e-5, 1, 0]), false);
		alone(box([0.1, 2, 2], [0.33 + SURFACE_CLEARANCE + 1e-5, 1, 0]), true);
		alone(box([0.8, 0.6, 0.8], [0, 0.3001, 0]), false);
		// A tray: the floor under the cap is allowed, its lip beside the rim is not.
		alone(box([0.02, 0.02, 0.2], [0.291, 0.605, 0]), false);
		// A shelf wider than the cylinder has no vertex and no edge near it.
		alone(box([4, 0.01, 4], [0, 0.9, 0]), false);
		// Clear past the corner of its bounding box.
		alone(box([0.1, 2, 0.1], [0.27, 1, 0.27]), true);
	});

	it('judges two exact solids by the surfaces that would meet', () => {
		const pair = (a: Mesh, b: Mesh) => {
			decide(a, b);
			return [a, b].map(isExact);
		};
		expect(pair(column(), column(metal(), 0.6 + 0.72))).toEqual([true, true]);
		expect(pair(column(glass()), column(glass(), 0.6 + 0.72))).toEqual([false, false]);
		expect(pair(column(), column(metal(), 0.6, [0.562, 0]))).toEqual([false, false]);
		expect(pair(column(), column(metal(), 0.6, [0.564, 0]))).toEqual([true, true]);
		const ball = (y: number) => solid('sphere', metal(), [0, y, 0], [0.4, 0.4, 0.4]);
		expect(pair(column(), ball(0.6 + 0.72 + 0.2))).toEqual([false, false]);
		expect(pair(column(), ball(0.6 + 0.72 + 0.204))).toEqual([true, true]);
	});
});

async function install(...roots: Mesh[]) {
	const admission = decide(...roots);
	for (const root of roots) root.updateMatrixWorld();
	const { update } = await createOpticalCapture()(
		roots,
		{ project: 'cylinder', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	expect(scene.install(update).status).toBe('installed');
	const occurrence = [...scene.occurrences.values()].find((o) => o.exact)!;
	return { scene, occurrence, admission };
}
function hitOf(scene: OpticalScene, ray: Omit<RayInput, 'mip'>): OpticalHit | null {
	const result = queryOpticalScene(scene, { kind: 'nearest', ray: { ...ray, mip: 0 } });
	if (result.status === 'hit') return result.hit;
	expect(result.status).toBe('clear');
	return null;
}

/** Follow one ray until it leaves the exact solid; sums the energy a clear one keeps. */
function walk(
	scene: OpticalScene,
	origin: Vec3,
	direction: Vec3,
	next: () => number,
	wavelengthNm: number | null = null,
) {
	let ray: Omit<RayInput, 'mip'> = { origin, direction };
	let stack: readonly unknown[] = [];
	let weight = 1;
	const parts: number[] = [];
	for (let step = 0; step < 96; step++) {
		const hit = hitOf(scene, ray);
		if (!hit || !/\|(cylinder|sphere)\//.test(hit.meshRevision))
			return {
				end: 'out' as const,
				weight,
				direction: ray.direction,
				parts,
				hit,
				medium: stack.length,
			};
		parts.push(hit.sourceTriangle);
		const d = ray.direction as Vec3;
		const result =
			hit.mediumInterface.kind === 'dielectric'
				? scatterForwardDielectric(
						hit,
						hit.mediumInterface.medium,
						d,
						stack as never,
						wavelengthNm,
						next(),
						next(),
						next(),
					)
				: scatterForwardOpaqueSpecular(
						hit,
						{
							rho: [0, 0, 0],
							f0: [1, 1, 1],
							roughness: 0,
							metalness: 1,
							emission: [0, 0, 0],
							labels: [],
						},
						d,
						550,
						next(),
						next(),
						next(),
						next(),
					);
		if (result.outcome === 'scatter') {
			weight *= result.weight;
			stack = result.nextStack;
		} else if (result.outcome === 'continue-specular') weight *= result.weight[0];
		else return { end: 'stopped' as const, reason: JSON.stringify(result), weight, parts };
		ray = {
			origin: hit.position,
			direction: result.outgoingDirection,
			from: { position: hit.position, normal: hit.normal, positionError: hit.positionError },
		};
	}
	return { end: 'trapped' as const, weight, parts };
}

describe('light on the exact cylinder', () => {
	it('installs as a solid with its own volume, bounds and representation key', async () => {
		const { scene, occurrence } = await install(column(glass()), plinth());
		expect(occurrence.exact).toMatchObject({ kind: 'cylinder', radius: 0.28 });
		expect(occurrence.record.mesh).toContain('|cylinder/1');
		const { solid: admitted } = occurrence;
		if (admitted?.status !== 'qualified') throw new Error('unqualified');
		expect(admitted.volume).toBeCloseTo(Math.PI * 0.28 ** 2 * 0.72, 12);
		expect(occurrence.bounds.max.x).toBeCloseTo(0.28, 12);
		expect(occurrence.bounds.max.y).toBeCloseTo(1.32, 12);
		const top = hitOf(scene, { origin: [0.1, 3, 0], direction: [0, -1, 0] })!;
		expect(top).toMatchObject({ sourceTriangle: SURFACE_TOP, side: 'front', normal: [0, 1, 0] });
		const side = hitOf(scene, { origin: [2, 1, 0], direction: [-1, 0, 0] })!;
		expect(side.sourceTriangle).toBe(SURFACE_SIDE);
		expect(side.normal[0]).toBeCloseTo(1, 15);
	});

	it('never refuses a mirror path for a shading leak, rims included', async () => {
		const { scene } = await install(column(), plinth());
		const random = sampler(5, 5, 0);
		const seen = new Set<number>();
		let sum = 0;
		let count = 0;
		for (let i = 0; i < 8000; i++) {
			// Half the rays aim within a hair of a rim.
			const angle = 2 * Math.PI * random.next();
			const rim = i % 2 === 0;
			const reach = rim ? 0.28 + (random.next() - 0.5) * 1e-6 : 0.28 * Math.sqrt(random.next());
			const height = rim ? 1.32 + (random.next() - 0.5) * 1e-6 : 0.6 + 0.72 * random.next();
			const aim: Vec3 = [reach * Math.cos(angle), height, reach * Math.sin(angle)];
			const origin: Vec3 = [4 * random.next() - 2, 1.4 + 2 * random.next(), 4 * random.next() - 2];
			const direction = unitOf(aim.map((c, k) => c - origin[k]!));
			const path = walk(scene, origin, direction, () => random.next());
			for (const part of path.parts) seen.add(part);
			if (path.parts.length === 0) continue;
			count++;
			if (path.end === 'stopped') expect(path.reason).not.toContain('shading-leak');
			else sum += path.weight;
		}
		expect(count).toBeGreaterThan(4000);
		expect(seen).toEqual(new Set([SURFACE_SIDE, SURFACE_TOP]));
		expect(sum / count).toBeLessThanOrEqual(1);
		expect(sum / count).toBeGreaterThan(0.95);
	});

	it('bends a level ray by the lens formula and keeps its height', async () => {
		const { scene } = await install(column(glass()), plinth());
		for (const b of [0.1, 0.5, 0.9]) {
			const random = sampler(7, Math.round(b * 10), 0);
			let path;
			do path = walk(scene, [b * 0.28, 1, 3], [0, 0, -1], () => random.next());
			while (path.end !== 'out' || path.parts.length !== 2 || path.direction[2]! > 0);
			const turn = 2 * (Math.asin(b) - Math.asin(b / 1.5));
			expect(path.direction[0]).toBeCloseTo(-Math.sin(turn), 12);
			expect(path.direction[1]).toBeCloseTo(0, 14);
			expect(path.direction[2]).toBeCloseTo(-Math.cos(turn), 12);
		}
	});

	for (const kind of ['cylinder', 'sphere'] as const)
		it(`splits white light through a dispersive ${kind} by the lens formula of each colour`, async () => {
			const [a, b] = [1.5, 0.012];
			const flint = createOpticalSolidMaterial({
				transmittance: [1, 1, 1],
				distance: 0.5,
				refraction: { kind: 'cauchy', a, b },
				roughness: 0,
			});
			const { scene } = await install(solid(kind, flint, [0, 1, 0], [0.56, 0.56, 0.56]));
			const offset = 0.7;
			const turns = [420, 550, 680].map((wavelengthNm) => {
				const random = sampler(13, wavelengthNm, 0);
				let path;
				do
					path = walk(scene, [offset * 0.28, 1, 3], [0, 0, -1], () => random.next(), wavelengthNm);
				while (path.end !== 'out' || path.parts.length !== 2 || path.direction[2]! > 0);
				const index = a + b / (wavelengthNm / 1000) ** 2;
				const turn = 2 * (Math.asin(offset) - Math.asin(offset / index));
				expect(path.direction[0]).toBeCloseTo(-Math.sin(turn), 12);
				expect(path.direction[2]).toBeCloseTo(-Math.cos(turn), 12);
				return turn;
			});
			// Blue bends most, and by far more than the tolerance above.
			expect(turns[0]! - turns[1]!).toBeGreaterThan(0.01);
			expect(turns[1]! - turns[2]!).toBeGreaterThan(0.005);
		});

	it('keeps every ray of a clear glass column or traps it, and closes its media', async () => {
		const { scene } = await install(column(glass(), 1));
		const random = sampler(11, 2, 0);
		let trapped = 0;
		for (let i = 0; i < 6000; i++) {
			const origin: Vec3 = [4 * random.next() - 2, 3 * random.next(), 4 * random.next() - 2];
			if (Math.hypot(origin[0], origin[2]) < 0.3) continue;
			const aim: Vec3 = [0.4 * random.next() - 0.2, 1 + 0.72 * random.next(), 0];
			const direction = unitOf(aim.map((c, k) => c - origin[k]!));
			const path = walk(scene, origin, direction, () => random.next());
			if (path.end === 'stopped') throw new Error(path.reason);
			expect(path.weight).toBeCloseTo(1, 9);
			if (path.end === 'trapped') trapped++;
			else expect(path.medium).toBe(0);
		}
		// A chord between caps and side can circle by total reflection for ever.
		expect(trapped / 6000).toBeLessThan(0.05);
	});
});

describe('contact', () => {
	const cutTop = async (material: MeshStandardNodeMaterial) => {
		const { scene, occurrence } = await install(plinth(), column(material));
		const { closed, solid: faces } = closedSolid(occurrence);
		expect(closed).toBe(true);
		const cutter = solidOf(occurrence.record.path, faces!);
		const other = [...scene.occurrences.values()].find((o) => !o.exact)!;
		const cut = { whole: 0, exposed: 0, under: 0 };
		for (const patch of occurrencePatches(other, 0.25).patches) {
			if (patch.normals[1]! < 0.5) {
				expect(contactSplit(patch, touchingSolids(patch, [cutter]))).toBeNull();
				continue;
			}
			cut.whole += patch.area;
			const touching = touchingSolids(patch, [cutter]);
			const split = contactSplit(patch, touching);
			cut.exposed += split ? split.patches.reduce((sum, p) => sum + p.area, 0) : patch.area;
			for (const part of contactUnderDielectric(patch, [], touching)) cut.under += part.area;
		}
		return { cut, occurrence };
	};

	it('buries the disc under a cap at rest and nothing else', async () => {
		const { cut, occurrence } = await cutTop(metal());
		const disc = Math.PI * 0.28 ** 2;
		expect(cut.whole).toBeCloseTo(0.64, 6);
		expect(cut.whole - cut.exposed).toBeGreaterThan(disc);
		expect(cut.whole - cut.exposed - disc).toBeLessThan(2 * Math.PI * 0.28 * RIM_TOLERANCE);
		expect(occurrencePatches(occurrence, 0.25).patches).toHaveLength(0);
	});

	it('keeps the disc under glass as a receiver of its own', async () => {
		const { cut } = await cutTop(glass());
		expect(cut.exposed + cut.under).toBeCloseTo(cut.whole, 6);
	});
});

describe('the skylight', () => {
	it('reads the same cylinder, one primitive for three faces', async () => {
		const mesh = column();
		const roots = [plinth(), mesh];
		decide(...roots);
		const snapshot = (await snapshotSurfaces(roots, new AbortController().signal))!;
		const index = snapshot.triangles.findIndex((t) => t.exact);
		expect(snapshot.triangles).toHaveLength(13);
		expect(snapshot.provisional).toBe(0);
		const surface = snapshot.triangles[index]!.exact!;
		const { closest } = createSurfaceOcclusion(snapshot.triangles);
		const random = sampler(9, 1, 0);
		const parts = [0, 0, 0];
		for (let i = 0; i < 8000; i++) {
			const o: Vec3 = [3 * random.next() - 1.5, 0.61 + 2 * random.next(), 3 * random.next() - 1.5];
			const d = unitOf([
				(random.next() - 0.5) * 0.5 - o[0],
				0.7 + 0.6 * random.next() - o[1],
				(random.next() - 0.5) * 0.5 - o[2],
			]);
			const roots = intersectSurface(o, d, surface);
			const first = roots?.find((root) => root.distance > 1e-4);
			if (!roots || !first) continue;
			const facing: [number, number, number] = [0, 0, 0];
			const primitive = { index: -1 };
			const distance = closest(o, d, d.map((v) => 1 / v) as never, facing, primitive);
			if (primitive.index !== index) continue;
			parts[first.part]!++;
			const front = first === roots[0];
			expect(distance).toBe(front ? first.distance : -first.distance);
			const at = o.map((c, k) => c + first.distance * d[k]!) as unknown as Vec3;
			const { normal } = surfacePoint(surface, first.part, at)!;
			for (let k = 0; k < 3; k++) expect(facing[k]).toBeCloseTo((front ? 1 : -1) * normal[k]!, 12);
		}
		expect(parts[SURFACE_SIDE]).toBeGreaterThan(1000);
		expect(parts[SURFACE_TOP]).toBeGreaterThan(300);
	});

	it('cuts the chart it stands on along its outline', async () => {
		const { chartCuts } = await import('$lib/render/skylight/surface-cuts');
		const roots = [plinth(), column()];
		decide(...roots);
		const snapshot = (await snapshotSurfaces(roots, new AbortController().signal))!;
		const { visit } = createSurfaceOcclusion(snapshot.triangles);
		const chart = {
			anchor: [-0.4, 0.6, -0.4],
			normal: [0, 1, 0],
			edgeU: [0.8, 0, 0],
			edgeV: [0, 0, 0.8],
			inverseU: [1.25, 0, 0],
			inverseV: [0, 0, 1.25],
			rectangle: true,
		};
		const { cuts, trimmed } = chartCuts(chart as never, visit);
		expect(trimmed).toBe(false);
		expect(cuts).toHaveLength(12);
		for (const [u0, v0, u1, v1] of cuts)
			for (const [u, v] of [
				[u0, v0],
				[u1, v1],
			])
				expect(Math.hypot(u! - 0.5, v! - 0.5) * 0.8).toBeCloseTo(0.28 / Math.cos(Math.PI / 12), 6);
	});
});

describe('the glass exit table', () => {
	it('is built from the exact solid, not its triangles', async () => {
		const { scene, occurrence } = await install(column(glass()));
		const { solid: admitted } = occurrence;
		if (admitted?.status !== 'qualified') throw new Error('unqualified');
		const table = scene.solidExitTable(admitted.mesh!, admitted.medium, admitted.materialIndices)!;
		expect(table.analytic).toBeUndefined();
		// Down through both caps, off the lattice of the 48-sided mesh.
		const through = sampleSolidExitTable(table, [0.1, 0.5, 0.05], [0, 1, 0], [0, -1, 0]);
		expect(through.valid).toBe(true);
		expect(through.distance).toBeCloseTo(1, 2);
		expect(through.normal[1]).toBeCloseTo(-1, 6);
	});
});
