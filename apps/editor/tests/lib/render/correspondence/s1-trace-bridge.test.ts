/**
 * S1 · the real active-range bridge on the qualified BV1 indirect tree.
 *
 * A real `BufferGeometry` carries a draw range and material groups with a
 * leading partial range, a gap and an overlap. The owned primitive is built
 * from their intersections, the optical tree is built on it, and CPU
 * `raycastFirst` is the independent truth for which owned triangle a ray
 * reaches. The packed hit then carries only the traversal slot and the
 * barycentrics recovered from the hit point, as the GPU result does.
 */
import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Ray, Triangle, Vector3 } from 'three';
import {
	packTraceRecords,
	prepareTraceOccurrence,
	resolveTraceHit,
	type SurfaceAnswer,
	type SurfaceEvaluator,
	type TraceHitRecord,
} from '$lib/render/correspondence/trace-correspondence';
import { activeTraceRanges, ownedTracePrimitive } from '$lib/render/correspondence/trace-primitive';
import { traceParticipant, type TraceParticipant } from '$lib/render/correspondence/trace-participants';

/** An n×n quad grid in the XY plane, two triangles per quad. */
function grid(n: number): BufferGeometry {
	const positions: number[] = [];
	for (let y = 0; y <= n; y += 1) for (let x = 0; x <= n; x += 1) positions.push(x, y, 0);
	const indices: number[] = [];
	for (let y = 0; y < n; y += 1)
		for (let x = 0; x < n; x += 1) {
			const a = y * (n + 1) + x;
			indices.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
		}
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
	geometry.setIndex(new BufferAttribute(new Uint32Array(indices), 1));
	return geometry;
}

/**
 * Groups: [0,18) material 0, gap [18,24), [24,42) material 1, and [30,42)
 * material 2 overlapping it. Draw range [3, 63) cuts triangle 0 and stops
 * inside the grid. Active: triangles 1–5 (m0), 8–13 (m1), 10–13 again (m2).
 */
function fixture(): BufferGeometry {
	const geometry = grid(4);
	geometry.addGroup(0, 18, 0);
	geometry.addGroup(24, 18, 1);
	geometry.addGroup(30, 12, 2);
	geometry.setDrawRange(3, 60);
	return geometry;
}
const ACTIVE = new Map<number, number[]>([
	...[1, 2, 3, 4, 5].map((t): [number, number[]] => [t, [0]]),
	...[8, 9].map((t): [number, number[]] => [t, [1]]),
	...[10, 11, 12, 13].map((t): [number, number[]] => [t, [1, 2]]),
]);

/** A planar owner: intrinsic = world XY, chart parity chosen by the caller. */
function planar(geometry: BufferGeometry, chartParity: 1 | -1 = 1): SurfaceEvaluator {
	const index = geometry.getIndex()!;
	const position = geometry.getAttribute('position');
	return (triangle, w): SurfaceAnswer => {
		const corner = (k: number) => new Vector3().fromBufferAttribute(position, index.getX(triangle * 3 + k));
		const p = corner(0).multiplyScalar(w[0]).addScaledVector(corner(1), w[1]).addScaledVector(corner(2), w[2]);
		return {
			kind: 'persistent',
			owner: 'import',
			roleKey: 'probe:plane',
			chartKind: 'world-xy',
			orientedSide: chartParity > 0 ? 'front' : 'back-charted',
			intrinsic: [p.x, p.y],
			position: [p.x, p.y, p.z],
			normal: [0, 0, 1],
			dPda: [1, 0, 0],
			dPdb: [0, chartParity, 0],
			chartParity,
			hints: { defined: [] },
		};
	};
}

function participant(matrix = new Matrix4(), chartParity: 1 | -1 = 1, geometry = fixture()) {
	const built = traceParticipant({
		instancePath: '/study/probe',
		meshRevision: 'grid@1',
		evaluator: 'test/planar/1',
		geometry,
		multiMaterial: true,
		matrixWorld: matrix.elements,
		evaluate: planar(geometry, chartParity),
	});
	if ('kind' in built) throw new Error(built.code);
	return { ...built, geometry };
}

function centroid(geometry: BufferGeometry, triangle: number): Vector3 {
	const index = geometry.getIndex()!;
	const position = geometry.getAttribute('position');
	const point = new Vector3();
	for (let k = 0; k < 3; k += 1) point.add(new Vector3().fromBufferAttribute(position, index.getX(triangle * 3 + k)));
	return point.divideScalar(3);
}

/** Raycast the tree, then pack the hit as the GPU does: slot + barycentrics. */
function probe(built: TraceParticipant, origin: Vector3) {
	const hit = built.bvh.raycastFirst(new Ray(origin.clone().setZ(1), new Vector3(0, 0, -1)), DoubleSide);
	if (hit === null) return null;
	const owned = hit.faceIndex!;
	const position = built.traced.getAttribute('position');
	const index = built.traced.getIndex()!;
	const corners = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(position, index.getX(owned * 3 + k)));
	const weights = new Triangle(corners[0], corners[1], corners[2]).getBarycoord(hit.point, new Vector3())!;
	const slot = built.occurrence.slotOrder.indexOf(owned);
	return { hit, owned, slot, barycentric: [weights.x, weights.y, weights.z] as [number, number, number] };
}

describe('S1 · active-range bridge', () => {
	it('intersects the draw range with every material group under the LF6 policy', () => {
		const geometry = fixture();
		const ranges = activeTraceRanges({ indexCount: 96, drawRange: geometry.drawRange, groups: geometry.groups });
		expect(ranges).toEqual([
			{ start: 3, count: 15, materialIndex: 0, groupIndex: 0 },
			{ start: 24, count: 18, materialIndex: 1, groupIndex: 1 },
			{ start: 30, count: 12, materialIndex: 2, groupIndex: 2 },
		]);
		const single = activeTraceRanges({ indexCount: 96, drawRange: { start: 6, count: Infinity }, groups: null });
		expect(single).toEqual([{ start: 6, count: 90, materialIndex: 0, groupIndex: -1 }]);
	});

	it('refuses an unaligned range instead of rounding it', () => {
		expect(activeTraceRanges({ indexCount: 96, drawRange: { start: 4, count: 30 }, groups: null })).toMatchObject({
			code: 'unaligned-range',
		});
		expect(
			activeTraceRanges({ indexCount: 96, drawRange: { start: 0, count: 96 }, groups: [{ start: 3, count: 7 }] }),
		).toMatchObject({ code: 'unaligned-range' });
		const geometry = fixture();
		geometry.setDrawRange(2, 60);
		const refused = traceParticipant({
			instancePath: '/x',
			meshRevision: 'grid@1',
			evaluator: 'test/planar/1',
			geometry,
			multiMaterial: true,
			matrixWorld: new Matrix4().elements,
			evaluate: planar(geometry),
		});
		expect(refused).toMatchObject({ kind: 'refused', code: 'unaligned-range' });
		expect(activeTraceRanges({ indexCount: 96, drawRange: { start: 0, count: 0 }, groups: null })).toMatchObject({
			code: 'empty-range',
		});
	});

	it('keeps original triangle and material across gaps and overlaps; draw indices stay untouched', () => {
		const geometry = fixture();
		const before = (geometry.getIndex()!.array as Uint32Array).slice();
		const built = participant(new Matrix4(), 1, geometry);
		const { primitive } = built.occurrence;
		expect(geometry.getIndex()!.array).toEqual(before);
		expect(built.traced.getIndex()!.array).not.toBe(geometry.getIndex()!.array);
		expect(primitive.triangleCount).toBe(15);
		const drawn = new Map<number, number[]>();
		for (let owned = 0; owned < primitive.triangleCount; owned += 1) {
			const source = primitive.sourceTriangle[owned]!;
			drawn.set(source, [...(drawn.get(source) ?? []), primitive.materialIndex[owned]!]);
			// The owned triangle lists the source triangle's own vertex ids in order.
			for (let k = 0; k < 3; k += 1) expect(primitive.indices[owned * 3 + k]).toBe(before[source * 3 + k]);
		}
		expect(drawn).toEqual(ACTIVE);
		for (let triangle = 0; triangle < 32; triangle += 1) {
			const reached = probe(built, centroid(geometry, triangle));
			if (!ACTIVE.has(triangle)) {
				expect(reached, `inactive triangle ${triangle}`).toBeNull();
				continue;
			}
			expect(primitive.sourceTriangle[reached!.owned]).toBe(triangle);
		}
	});

	it('resolves every slot exactly once, where a second resolution would move it', () => {
		const built = participant();
		const { occurrence } = built;
		const { primitive, slotOrder } = occurrence;
		let doubleWouldMove = 0;
		for (let owned = 0; owned < primitive.triangleCount; owned += 1) {
			const source = primitive.sourceTriangle[owned]!;
			const reached = probe(built, centroid(built.geometry, source))!;
			// Coincident overlap duplicates: the ray may reach either owned copy.
			expect(primitive.sourceTriangle[reached.owned]).toBe(source);
			const slot = slotOrder.indexOf(owned);
			const record = resolveTraceHit([occurrence], { objectIndex: 0, slot, barycentric: [1 / 3, 1 / 3, 1 / 3] });
			if ('code' in record && record.kind === 'refused') throw new Error(record.code);
			const resolved = record as TraceHitRecord;
			expect(resolved.ownedTriangle).toBe(owned);
			expect(resolved.sourceTriangle).toBe(source);
			expect(resolved.materialIndex).toBe(primitive.materialIndex[owned]);
			expect(resolved.rangeIndex).toBe(primitive.rangeIndex[owned]);
			const twice = primitive.sourceTriangle[slotOrder[slotOrder[slot]!]!];
			if (twice !== source) doubleWouldMove += 1;
		}
		expect(doubleWouldMove).toBeGreaterThan(0);
	});

	it('recovers the hit point from the slot and hit barycentrics', () => {
		const built = participant(new Matrix4().makeTranslation(10, -2, 3));
		for (const [triangle] of ACTIVE) {
			const origin = centroid(built.geometry, triangle).add(new Vector3(0.07, -0.05, 0));
			const reached = probe(built, origin)!;
			const record = resolveTraceHit([built.occurrence], {
				objectIndex: 0,
				slot: reached.slot,
				barycentric: reached.barycentric,
			}) as TraceHitRecord;
			const expected = reached.hit.point.clone().add(new Vector3(10, -2, 3));
			expect(new Vector3(...record.worldPosition!).distanceTo(expected)).toBeLessThan(1e-6);
		}
	});
});

describe('S1 · trace input validity', () => {
	it('refuses extrapolated or invalid barycentrics, slots and occurrences', () => {
		const { occurrence } = participant();
		const refuse = (hit: Parameters<typeof resolveTraceHit>[1]) =>
			(resolveTraceHit([occurrence], hit) as { code?: string }).code;
		expect(refuse({ objectIndex: 0, slot: 0, barycentric: [2, -1, 0] })).toBe('bad-barycentric');
		expect(refuse({ objectIndex: 0, slot: 0, barycentric: [0.5, 0.5, 0.5] })).toBe('bad-barycentric');
		expect(refuse({ objectIndex: 0, slot: 0, barycentric: [Number.NaN, 0.5, 0.5] })).toBe('bad-barycentric');
		expect(refuse({ objectIndex: 0, slot: 15, barycentric: [1, 0, 0] })).toBe('slot-out-of-range');
		expect(refuse({ objectIndex: 0, slot: 1.5, barycentric: [1, 0, 0] })).toBe('slot-out-of-range');
		expect(refuse({ objectIndex: 1, slot: 0, barycentric: [1, 0, 0] })).toBe('unknown-occurrence');
		expect(refuse({ objectIndex: 0.5, slot: 0, barycentric: [1, 0, 0] })).toBe('unknown-occurrence');
		expect(refuse({ objectIndex: 0, slot: 0, barycentric: [1 + 5e-7, -5e-7, 0] })).toBeUndefined();
	});

	it('refuses invalid permutations and singular or invalid transforms', () => {
		const { occurrence } = participant();
		const base = { ...occurrence };
		const order = occurrence.slotOrder.slice();
		order[1] = order[0]!;
		expect(prepareTraceOccurrence({ ...base, slotOrder: order })).toMatchObject({ code: 'invalid-slot-order' });
		expect(prepareTraceOccurrence({ ...base, slotOrder: occurrence.slotOrder.subarray(1) })).toMatchObject({
			code: 'invalid-slot-order',
		});
		const outOfRange = occurrence.slotOrder.slice();
		outOfRange[0] = 99;
		expect(prepareTraceOccurrence({ ...base, slotOrder: outOfRange })).toMatchObject({ code: 'invalid-slot-order' });
		const transforms = [
			new Matrix4().makeScale(1, 0, 1).elements,
			new Matrix4().makeScale(1e-6, 1e-6, 1e-6).elements.map((v, i) => (i === 10 ? 1e-30 : v)),
			new Matrix4().elements.map((v, i) => (i === 12 ? Number.NaN : v)),
			new Matrix4().elements.map((v, i) => (i === 3 ? 0.5 : v)),
			new Matrix4().elements.slice(0, 12),
		];
		for (const matrixWorld of transforms)
			expect(prepareTraceOccurrence({ ...base, matrixWorld })).toMatchObject({ code: 'invalid-transform' });
		expect(prepareTraceOccurrence({ ...base, matrixWorld: new Matrix4().makeScale(1e-3, 1e-3, 1e-3).elements })).not.toHaveProperty(
			'code',
		);
	});

	it('builds an owned primitive for non-indexed geometry from the same ranges', () => {
		const primitive = ownedTracePrimitive(null, [{ start: 6, count: 6, materialIndex: 3, groupIndex: 0 }]);
		expect([...primitive.indices]).toEqual([6, 7, 8, 9, 10, 11]);
		expect([...primitive.sourceTriangle]).toEqual([2, 3]);
		expect([...primitive.materialIndex]).toEqual([3, 3]);
	});
});

describe('S1 · transform parity versus chart-frame parity', () => {
	const world = (record: TraceHitRecord) => {
		const [a, b, n] = [record.worldDPda!, record.worldDPdb!, record.worldNormal!].map((v) => new Vector3(...v));
		return Math.sign(a!.clone().cross(b!).dot(n!));
	};

	it('a mirrored occurrence flips transform parity, winding and chart-frame parity together', () => {
		const mirror = new Matrix4().makeScale(1, 1, -1).premultiply(new Matrix4().makeTranslation(0, 0, 5));
		const plain = participant();
		const mirrored = participant(mirror);
		const hit = { objectIndex: 0, slot: 4, barycentric: [0.2, 0.3, 0.5] as [number, number, number] };
		const a = resolveTraceHit([plain.occurrence], hit) as TraceHitRecord;
		const b = resolveTraceHit([mirrored.occurrence], hit) as TraceHitRecord;
		expect([a.transformParity, b.transformParity]).toEqual([1, -1]);
		expect([a.worldChartParity, b.worldChartParity]).toEqual([1, -1]);
		expect([world(a), world(b)]).toEqual([1, -1]);
		// The outward normal follows the inverse transpose; world winding reverses.
		expect(b.worldNormal![2]).toBeCloseTo(-1, 12);
		const corners = [0, 1, 2].map((k) =>
			new Vector3()
				.fromBufferAttribute(mirrored.traced.getAttribute('position'), mirrored.traced.getIndex()!.getX(b.ownedTriangle * 3 + k))
				.applyMatrix4(mirror),
		);
		const winding = corners[1]!.clone().sub(corners[0]!).cross(corners[2]!.clone().sub(corners[0]!));
		expect(Math.sign(winding.dot(new Vector3(...b.worldNormal!)))).toBe(-1);
	});

	it('a mirrored chart under an identity transform keeps transform parity +1', () => {
		const built = participant(new Matrix4(), -1);
		const record = resolveTraceHit([built.occurrence], { objectIndex: 0, slot: 2, barycentric: [0.2, 0.3, 0.5] }) as TraceHitRecord;
		expect(record.transformParity).toBe(1);
		expect(record.worldChartParity).toBe(-1);
		expect(world(record)).toBe(-1);
	});

	it('packs material, barycentrics, frames and both parities', () => {
		const mirror = new Matrix4().makeScale(-1, 1, 1);
		const a = participant();
		const b = participant(mirror);
		const hit = { objectIndex: 0, slot: 3, barycentric: [0.2, 0.3, 0.5] as [number, number, number] };
		const records = [
			resolveTraceHit([a.occurrence], hit) as TraceHitRecord,
			resolveTraceHit([b.occurrence, a.occurrence], { ...hit, objectIndex: 0 }) as TraceHitRecord,
		];
		const packed = packTraceRecords(records);
		expect(packed.evaluators).toEqual(['test/planar/1']);
		expect(packed.chartKinds).toEqual(['world-xy']);
		expect(packed.sides).toEqual(['front']);
		expect([...packed.material]).toEqual(records.map((record) => record.materialIndex));
		expect([...packed.barycentric.subarray(0, 3)]).toEqual([0.2, 0.3, 0.5]);
		expect([...packed.transformParity]).toEqual([1, -1]);
		expect([...packed.chartParity]).toEqual([1, -1]);
		expect([...packed.dPda.subarray(3, 6)]).toEqual([-1, 0, 0]);
		expect([...packed.kind]).toEqual([0, 0]);
	});
});
