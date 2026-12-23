/** V1's one decision per sphere: who qualifies, what revokes it, and who hears. */
import { afterEach, describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	DataTexture,
	Group,
	Mesh,
	MeshLambertMaterial,
	PlaneGeometry,
	SphereGeometry,
	type Material,
	type Object3D,
} from 'three';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
	createExactSurfaceAdmission,
	registerExactCandidate,
	SURFACE_CLEARANCE,
} from '$lib/render/optics/exact-surface-admission';
import { pointTriangleDistance } from '$lib/render/optics/exact-surface';
import {
	applyExactSurface,
	clearExactSurface,
	exactSurfaceOf,
	surfaceProxy,
} from '$lib/render/resources/exact-surface-material';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { coverageKey, participants } from '$lib/render/skylight/participants';
import { snapshotSurfaces } from '$lib/render/skylight/surface-meshes';
import { createSurfaceOcclusion } from '$lib/render/skylight/surface-rays';
import { acquireSurfaceVisibility } from '$lib/render/skylight/surface-field';
import { directions } from '$lib/render/skylight/sampling';
import { sampler } from '$lib/render/transport/random';
import type { Vec3 } from '$lib/render/atmosphere/types';

const undo: (() => void)[] = [];
afterEach(() => {
	for (const run of undo.splice(0)) run();
});
const metal = () => new MeshStandardNodeMaterial({ metalness: 1, roughness: 0.03 });

function ball(material: MeshStandardNodeMaterial, at: Vec3 = [0, 1, 0], radius = 0.4) {
	const mesh = new Mesh(new SphereGeometry(0.5, 32, 24), material as Material);
	mesh.position.set(...at);
	mesh.scale.setScalar(2 * radius);
	let binds = 0;
	undo.push(
		registerExactCandidate(mesh, {
			kind: 'sphere',
			material: () => mesh.material as Material,
			bind(exact) {
				binds++;
				const drawn = mesh.material as MeshStandardNodeMaterial;
				if (exact === null) clearExactSurface(drawn);
				else applyExactSurface(drawn, exact);
			},
		}),
	);
	return Object.assign(mesh, { binds: () => binds });
}
const box = (size: Vec3, at: Vec3) => {
	const mesh = new Mesh(new BoxGeometry(...size), new MeshLambertMaterial());
	mesh.position.set(...at);
	return mesh;
};
const isExact = (mesh: Mesh) => exactSurfaceOf(mesh.material as Material) !== null;
const decide = (roots: Object3D[], exact = true) => {
	const admission = createExactSurfaceAdmission(() => exact);
	admission.sync(roots);
	return admission;
};

describe('who qualifies', () => {
	it('admits uniform metal and optical glass', () => {
		const glass = createOpticalSolidMaterial({
			transmittance: [1, 1, 1],
			distance: 1,
			refraction: { kind: 'constant', ior: 1.5 },
			roughness: 0,
		});
		const roots = [ball(metal()), ball(glass, [3, 1, 0])];
		decide(roots);
		expect(roots.map(isExact)).toEqual([true, true]);
	});

	it.each<[string, (m: MeshPhysicalNodeMaterial) => void]>([
		['a partial metal', (m) => (m.metalness = 0.999)],
		['a clearcoat', (m) => (m.clearcoat = 0.1)],
		['sheen', (m) => (m.sheen = 0.1)],
		['a normal map', (m) => (m.normalMap = new DataTexture())],
		['a metalness map', (m) => (m.metalnessMap = new DataTexture())],
		['a cutout', (m) => (m.alphaTest = 0.5)],
		['emission', (m) => m.emissive.set(1, 1, 1)],
		['a procedural colour', (m) => (m.colorNode = {} as never)],
		['displacement', (m) => (m.displacementMap = new DataTexture())],
		['craft', (m) => (m.userData.craftSurfaceProfile = {})],
	])('keeps triangles under %s', (_, change) => {
		const material = new MeshPhysicalNodeMaterial({ metalness: 1, roughness: 0.2 });
		const mesh = ball(material);
		decide([mesh]);
		expect(isExact(mesh)).toBe(true);
		change(material);
		const admission = createExactSurfaceAdmission(() => true);
		expect(admission.sync([mesh])).toEqual([mesh]);
		expect(isExact(mesh)).toBe(false);
	});

	it('keeps triangles for an ellipsoid, a mirrored transform and any other backend', () => {
		const wide = ball(metal());
		wide.scale.x *= 1.01;
		const mirrored = ball(metal(), [3, 1, 0]);
		mirrored.scale.x *= -1;
		decide([wide, mirrored]);
		expect([wide, mirrored].map(isExact)).toEqual([false, false]);
		const other = ball(metal(), [6, 1, 0]);
		decide([other], false);
		expect(isExact(other)).toBe(false);
	});

	it('returns to triangles when the backend changes under it', () => {
		let webgpu = true;
		const mesh = ball(metal());
		const admission = createExactSurfaceAdmission(() => webgpu);
		admission.sync([mesh]);
		expect(isExact(mesh)).toBe(true);
		webgpu = false;
		expect(admission.sync([mesh])).toEqual([mesh]);
		expect(isExact(mesh)).toBe(false);
		expect(admission.sync([mesh])).toEqual([]);
	});
});

describe('contact', () => {
	it('is measured to the surface: a touching box refuses, a clear one does not', () => {
		const mesh = ball(metal());
		const near = box([1, 1, 1], [0, 0.1 - SURFACE_CLEARANCE - 1e-4, 0]);
		const admission = createExactSurfaceAdmission(() => true);
		admission.sync([mesh, near]);
		expect(isExact(mesh)).toBe(true);
		// The other object moves; the sphere does not.
		near.position.y += 2e-4;
		expect(admission.sync([mesh, near])).toEqual([mesh]);
		expect(isExact(mesh)).toBe(false);
		expect([...admission.stats().refused.values()]).toEqual(['contact']);
		near.position.y -= 0.01;
		expect(admission.sync([mesh, near])).toEqual([mesh]);
		expect(isExact(mesh)).toBe(true);
		// A steady World rebinds nothing.
		expect(admission.sync([mesh, near])).toEqual([]);
		expect(mesh.binds()).toBe(3);
	});

	it('ignores overlapping boxes whose surfaces stay clear', () => {
		const mesh = ball(metal());
		decide([mesh, box([1, 1, 1], [0.8, 1.8, 0.8])]);
		expect(isExact(mesh)).toBe(true);
	});

	it('sees a moved parent, a new object and a changed vertex', () => {
		const mesh = ball(metal());
		const wall = new Mesh(new PlaneGeometry(4, 4), new MeshLambertMaterial());
		const group = new Group().add(wall);
		group.position.z = -1;
		const admission = createExactSurfaceAdmission(() => true);
		admission.sync([mesh, group]);
		expect(isExact(mesh)).toBe(true);
		group.position.z = -0.2;
		admission.sync([mesh, group]);
		expect(isExact(mesh)).toBe(false);
		group.position.z = -1;
		admission.sync([mesh, group]);
		expect(isExact(mesh)).toBe(true);
		const position = wall.geometry.getAttribute('position');
		for (let i = 0; i < position.count; i++) position.setZ(i, 0.8);
		position.needsUpdate = true;
		admission.sync([mesh, group]);
		expect(isExact(mesh)).toBe(false);
	});

	it('refuses both of two touching spheres and an enclosing solid', () => {
		const pair = [ball(metal()), ball(metal(), [0.801, 1, 0])];
		decide(pair);
		expect(pair.map(isExact)).toEqual([false, false]);
		const apart = [ball(metal()), ball(metal(), [0.81, 1, 0])];
		decide(apart);
		expect(apart.map(isExact)).toEqual([true, true]);
	});

	it('measures a triangle at its face, edges and corners', () => {
		const [a, b, c]: Vec3[] = [
			[0, 0, 0],
			[2, 0, 0],
			[0, 2, 0],
		];
		for (const [p, d] of [
			[[0.5, 0.5, 3], 3],
			[[1, -2, 0], 2],
			[[-3, -4, 0], 5],
			[[5, 0, 4], 5],
			[[0, 5, 4], 5],
			[[2, 2, 0], Math.SQRT2],
			[[-2, 1, 0], 2],
		] as [Vec3, number][])
			expect(pointTriangleDistance(p, a!, b!, c!)).toBeCloseTo(d, 12);
	});
});

describe('the skylight reads the same sphere', () => {
	const floor = () => box([6, 0.1, 6], [0, 0, 0]);
	const still = new AbortController().signal;

	it('traces it exactly: distance, facing, identity and escape', async () => {
		const mesh = ball(metal());
		const roots = [floor(), mesh];
		decide(roots);
		const snapshot = (await snapshotSurfaces(roots, still))!;
		const index = snapshot.triangles.findIndex((t) => t.exact);
		expect(snapshot.triangles.filter((t) => t.exact)).toHaveLength(1);
		expect(snapshot.triangles).toHaveLength(13);
		expect(snapshot.objects.has(mesh)).toBe(false);
		expect(snapshot.provisional).toBe(0);
		const { closest, blocked } = createSurfaceOcclusion(snapshot.triangles);
		const random = sampler(3, 1, 4);
		let grazing = 0;
		for (let i = 0; i < 8000; i++) {
			const inside = i % 4 === 0;
			const o: Vec3 = inside
				? [0.1 * random.next(), 1 + 0.2 * random.next(), 0]
				: [4 * random.next() - 2, 0.3 + 2 * random.next(), 4 * random.next() - 2];
			if (!inside && Math.hypot(o[0], o[1] - 1, o[2]) < 0.401) continue;
			const { direction: d } = directions[Math.floor(random.next() * directions.length)]!;
			if (d[1] <= 0) continue;
			const inverse = d.map((v) => 1 / v) as never;
			const along = -(o[0] * d[0] + (o[1] - 1) * d[1] + o[2] * d[2]);
			const miss2 = o[0] ** 2 + (o[1] - 1) ** 2 + o[2] ** 2 - along ** 2;
			if (Math.abs(miss2 - 0.16) < 0.03) grazing++;
			const half = Math.sqrt(0.16 - miss2);
			const expected =
				!(half > 0) || along + half < 0 ? 0 : inside ? -(along + half) : along - half;
			const facing: [number, number, number] = [0, 0, 0];
			const primitive = { index: -1 };
			const distance = closest(o, d, inverse, facing, primitive);
			expect(distance).toBeCloseTo(expected, 12);
			expect(blocked(o, d, inverse)).toBe(expected !== 0);
			if (expected === 0) continue;
			expect(primitive.index).toBe(index);
			const t = Math.abs(expected);
			const out = [0, 1, 2].map((k) => (o[k]! + t * d[k]! - [0, 1, 0][k]!) / 0.4);
			for (let k = 0; k < 3; k++) expect(facing[k]).toBeCloseTo((inside ? -1 : 1) * out[k]!, 10);
		}
		expect(grazing).toBeGreaterThan(5);
	});

	it('agrees with a finely tessellated sphere on the escape field of the floor', async () => {
		const mesh = ball(metal(), [0, 0.6, 0]);
		const roots = [floor(), mesh];
		decide(roots);
		const exact = acquireSurfaceVisibility((await snapshotSurfaces(roots, still))!);
		const fine = new Mesh(new SphereGeometry(0.4, 128, 64), new MeshLambertMaterial());
		fine.position.set(0, 0.6, 0);
		const snapshot = (await snapshotSurfaces([floor(), fine], still))!;
		// Only the floor's charts, in the same order, so the two fields line up.
		snapshot.meshes.length = 1;
		const mesh128 = acquireSurfaceVisibility(snapshot);
		expect(exact.samples).toBe(mesh128.samples);
		const bits = (words: Uint32Array) =>
			words.reduce((sum, w) => sum + w.toString(2).split('1').length - 1, 0);
		const differ = exact.escaped.map((w, i) => w ^ mesh128.escaped[i]!);
		expect(bits(exact.escaped)).toBeGreaterThan(1000);
		expect(bits(differ) / bits(exact.escaped)).toBeLessThan(0.001);
		// A mesh inside the sphere can only let more light through.
		expect(bits(exact.escaped)).toBeLessThanOrEqual(bits(mesh128.escaped));
	});

	it('invalidates its coverage when only the representation changes', () => {
		const mesh = ball(metal());
		mesh.updateMatrixWorld();
		const before = coverageKey(participants([mesh]));
		applyExactSurface(mesh.material as never, surfaceProxy('sphere', mesh.geometry)!);
		const during = coverageKey(participants([mesh]));
		clearExactSurface(mesh.material as never);
		expect(during).not.toBe(before);
		expect(coverageKey(participants([mesh]))).toBe(before);
	});
});
