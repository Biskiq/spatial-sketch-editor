/**
 * LF6 hit planning and primitive reconstruction: every chart hit is grouped by
 * the material that shades it and rebuilt as a world-space point on the hit
 * triangle, with the mesh's own interpolated attributes.
 */
import { describe, expect, it } from 'vitest';
import {
	BackSide,
	Color,
	DoubleSide,
	Group,
	InstancedMesh,
	type Material,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	type Side,
	Vector3,
} from 'three';
import { assembleGroup, hitBarycentric, planHits, UNSHADED } from '$lib/render/skylight/bounce-hits';
import { HIT_CHARTS, HIT_CLIP, HIT_FACING } from '$lib/render/skylight/bounce-material';
import { directions, DIRECTION_COUNT, dot } from '$lib/render/skylight/sampling';
import { acquireSurfaceVisibility } from '$lib/render/skylight/surface-field';
import { chartPosition } from '$lib/render/skylight/surface-layout';
import { SOURCE_STRIDE, snapshotSurfaces } from '$lib/render/skylight/surface-meshes';

const WORDS = DIRECTION_COUNT / 32;

/** A floor facing up and a 4 m canopy one metre above it. */
async function canopy(options: { up?: boolean; side?: Side; instanced?: boolean } = {}) {
	const group = new Group();
	const floor = new Mesh(new PlaneGeometry(2, 2), new MeshStandardMaterial());
	floor.rotation.x = -Math.PI / 2;
	const material = new MeshStandardMaterial({ side: options.side ?? BackSide });
	let top: Mesh;
	if (options.instanced) {
		const instanced = new InstancedMesh(new PlaneGeometry(4, 4), material, 1);
		instanced.setMatrixAt(0, new Matrix4().makeRotationX(Math.PI / 2));
		instanced.setColorAt(0, new Color(1, 0, 0));
		top = instanced;
	} else {
		top = new Mesh(new PlaneGeometry(4, 4), material);
		// Facing down (+π/2) unless `up`, when the floor sees its back face.
		top.rotation.x = options.up ? -Math.PI / 2 : Math.PI / 2;
	}
	top.position.y = 1;
	group.add(floor, top);
	group.updateMatrixWorld(true);
	const snapshot = (await snapshotSurfaces([group], new AbortController().signal))!;
	const { objects: _objects, sources, ...traced } = snapshot;
	const visibility = acquireSurfaceVisibility(traced);
	return { visibility, sources, triangles: snapshot.triangles, floor, top };
}

type Canopy = Awaited<ReturnType<typeof canopy>>;

function input(world: Canopy, variant: (mesh: Mesh) => Material | null = (mesh) => mesh.material as Material) {
	return {
		visibility: world.visibility,
		sources: world.sources,
		triangles: world.triangles,
		variant,
		range: () => [7, 2, 0] as const,
	};
}

/** Origin, ray and signed distance of every hit, in plan order. */
function hits(world: Canopy) {
	const { visibility } = world;
	const out: { origin: [number, number, number]; ray: readonly number[]; t: number; mesh: number }[] = [];
	for (const chart of visibility.charts) {
		if (chart.cuts === null) continue;
		for (let s = chart.offset; s < chart.offset + chart.width * chart.height; s++) {
			const within = s - chart.offset;
			const origin = chartPosition(chart, within % chart.width, Math.floor(within / chart.width));
			for (const [j, { direction }] of directions.entries()) {
				if (dot(chart.normal, direction) <= 0) continue;
				if ((visibility.escaped[s * WORDS + (j >>> 5)]! >>> (j & 31)) & 1) continue;
				const h = out.length;
				const triangle = visibility.primitives[h]!;
				out.push({
					origin: origin as [number, number, number],
					ray: direction,
					t: visibility.hits[h]!,
					mesh: world.sources.ids[SOURCE_STRIDE * triangle]!,
				});
			}
		}
	}
	return out;
}

describe('LF6 hit reconstruction', { timeout: 20_000 }, () => {
	it('places barycentrics on the ray hit', () => {
		const triangle = { a: [0, 0, 0], b: [2, 0, 0], c: [0, 2, 0] } as never;
		const out: [number, number, number] = [0, 0, 0];
		hitBarycentric(triangle, [0.5, 0.25, 1], [0, 0, -1], out);
		expect(out[0]).toBeCloseTo(0.625, 9);
		expect(out[1]).toBeCloseTo(0.25, 9);
		expect(out[2]).toBeCloseTo(0.125, 9);
	});

	it('rebuilds each hit as a point on its primitive with interpolated attributes', async () => {
		const world = await canopy();
		const all = hits(world);
		const plan = await planHits(input(world), new AbortController().signal, async () => {});
		expect(plan.order.length + plan.black + plan.unshaded).toBe(all.length);
		expect(plan.unshaded).toBe(0);
		const topIndex = world.sources.meshes.findIndex(({ mesh }) => mesh === world.top);
		const inverse = world.top.matrixWorld.clone().invert();
		let checked = 0;
		const worst = { position: 0, charts: 0, facing: 0, normal: 0, uv: 0 };
		const hit = new Vector3();
		const local = new Vector3();
		for (const [group, [from, to]] of plan.spans.entries()) {
			const unit = assembleGroup(plan, input(world), group, from, to, 0, true);
			const { position, normal, uv } = unit.arrays;
			const facing = unit.arrays[HIT_FACING]!;
			const charts = unit.arrays[HIT_CHARTS]!;
			for (let k = 0; k < unit.count; k++) {
				const { origin, ray, t, mesh } = all[plan.order[from + k]!]!;
				hit.set(position![3 * k]!, position![3 * k + 1]!, position![3 * k + 2]!);
				const along = Math.hypot(
					hit.x - origin[0] - t * ray[0]!,
					hit.y - origin[1] - t * ray[1]!,
					hit.z - origin[2] - t * ray[2]!,
				);
				worst.position = Math.max(worst.position, t > 0 ? along : Infinity);
				worst.charts = Math.max(worst.charts, Math.abs(charts[3 * k]! - 7) + Math.abs(charts[3 * k + 1]! - 2));
				if (mesh !== topIndex) continue;
				checked++;
				// The canopy faces down: facing and shading normals agree.
				worst.facing = Math.max(worst.facing, Math.abs(facing[3 * k + 1]! + 1));
				worst.normal = Math.max(worst.normal, Math.abs(normal![3 * k + 1]! + 1));
				// PlaneGeometry: u = (x + 2) / 4, v = (y + 2) / 4 in the plane's frame.
				local.copy(hit).applyMatrix4(inverse);
				worst.uv = Math.max(
					worst.uv,
					Math.abs(uv![2 * k]! - (local.x + 2) / 4),
					Math.abs(uv![2 * k + 1]! - (local.y + 2) / 4),
				);
			}
			const clip = unit.arrays[HIT_CLIP]!;
			expect(clip[0]).toBeGreaterThan(-1);
			expect(clip[1]).toBeLessThan(1);
		}
		expect(worst.position).toBeLessThan(1e-4);
		expect(worst.charts).toBe(0);
		expect(worst.facing).toBeLessThan(1e-6);
		expect(worst.normal).toBeLessThan(1e-6);
		expect(worst.uv).toBeLessThan(1e-4);
		expect(checked).toBeGreaterThan(100);
	});

	it('blacks back-face arrivals unless the surface is two-sided', async () => {
		const single = await canopy({ up: true, side: undefined });
		const singleTop = single.sources.meshes.findIndex(({ mesh }) => mesh === single.top);
		const backHits = hits(single).filter(({ mesh, t }) => mesh === singleTop && t < 0).length;
		expect(backHits).toBeGreaterThan(100);
		// FrontSide material: every back arrival on the canopy is black.
		(single.top.material as MeshStandardMaterial).side = 0 as Side;
		const plan = await planHits(input(single), new AbortController().signal, async () => {});
		expect(plan.black).toBeGreaterThanOrEqual(backHits);

		const double = await canopy({ up: true, side: DoubleSide });
		const doubleTop = double.sources.meshes.findIndex(({ mesh }) => mesh === double.top);
		const all = hits(double);
		const shaded = await planHits(input(double), new AbortController().signal, async () => {});
		let flipped = 0;
		let worst = 0;
		for (const [group, [from, to]] of shaded.spans.entries()) {
			const unit = assembleGroup(shaded, input(double), group, from, to, 0, true);
			for (let k = 0; k < unit.count; k++) {
				const hit = all[shaded.order[from + k]!]!;
				if (hit.mesh !== doubleTop || hit.t >= 0) continue;
				// Arrival side: the shading normal turns toward the floor.
				worst = Math.max(
					worst,
					Math.abs(unit.arrays.normal![3 * k + 1]! + 1),
					Math.abs(unit.arrays[HIT_FACING]![3 * k + 1]! + 1),
				);
				flipped++;
			}
		}
		expect(worst).toBeLessThan(1e-6);
		expect(flipped).toBe(backHits);
	});

	it('blacks a slot without a hit variant and leaves instance colour to the witness path', async () => {
		const world = await canopy();
		const topIndex = world.sources.meshes.findIndex(({ mesh }) => mesh === world.top);
		const topHits = hits(world).filter(({ mesh }) => mesh === topIndex).length;
		const plan = await planHits(
			input(world, (mesh) => (mesh === world.top ? null : (mesh.material as Material))),
			new AbortController().signal,
			async () => {},
		);
		expect(plan.black).toBeGreaterThanOrEqual(topHits);

		const instanced = await canopy({ instanced: true });
		const all = hits(instanced);
		const unshadedHits = all.filter(({ mesh }) => mesh === -1).length;
		expect(unshadedHits).toBeGreaterThan(100);
		const left = await planHits(input(instanced), new AbortController().signal, async () => {});
		expect(left.unshaded).toBe(unshadedHits);
		const marked = all.filter(({ mesh }, h) => mesh === -1 && left.radiance[3 * h] === UNSHADED).length;
		expect(marked).toBe(unshadedHits);
	});
});
