/**
 * S1 · BV1 trace-hit side table and imported geometry correspondence.
 *
 * The trace probes use the real optical tree on an owned draw-range
 * primitive. CPU `raycastFirst` is the independent truth for which original
 * triangle a ray reaches; the packed hit then carries only the traversal slot,
 * as the GPU result does, and the side table must answer the same triangle.
 */
import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Ray, Vector3 } from 'three';
import { buildOpticalMeshBVH, opticalBvhSlotOrder } from '$lib/render/bvh-adapter';
import {
	ownedRangeIndices,
	packTraceRecords,
	resolveTraceHit,
	type SurfaceAnswer,
	type TraceHitRecord,
	type TraceOccurrence,
} from '$lib/render/correspondence/trace-correspondence';
import {
	importedIslands,
	importedSurfaceAddress,
	importedTransition,
	primitiveIslands,
	type ImportedOccurrence,
} from '$lib/render/correspondence/import-correspondence';

/** An n×n quad grid in the XY plane, two triangles per quad sharing a diagonal. */
function grid(n: number) {
	const positions: number[] = [];
	for (let y = 0; y <= n; y += 1) for (let x = 0; x <= n; x += 1) positions.push(x, y, 0);
	const indices: number[] = [];
	const groups: number[] = [];
	for (let y = 0; y < n; y += 1)
		for (let x = 0; x < n; x += 1) {
			const a = y * (n + 1) + x;
			indices.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
			// The two triangles share the a–(a+n+2) edge but sit in different groups.
			groups.push((x + y) % 3, ((x + y) % 3) + 3);
		}
	return { positions: new Float32Array(positions), indices: new Uint32Array(indices), groups: new Int32Array(groups) };
}

const source = grid(5);
const DRAW_START = 6;
const DRAW_COUNT = 30;

function centroid(triangle: number): Vector3 {
	const point = new Vector3();
	for (let corner = 0; corner < 3; corner += 1) {
		const vertex = source.indices[triangle * 3 + corner]!;
		point.add(new Vector3().fromArray(source.positions, vertex * 3));
	}
	return point.divideScalar(3);
}

const evaluate = (triangle: number, w: readonly [number, number, number]): SurfaceAnswer => {
	const corner = (k: number) => new Vector3().fromArray(source.positions, source.indices[triangle * 3 + k]! * 3);
	const [a, b, c] = [corner(0), corner(1), corner(2)];
	const position = a.clone().multiplyScalar(w[0]).addScaledVector(b, w[1]).addScaledVector(c, w[2]);
	const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
	return {
		kind: 'persistent',
		roleKey: 'probe:plane',
		chartKind: 'world-xy',
		intrinsic: [position.x, position.y],
		position: [position.x, position.y, position.z],
		normal: [normal.x, normal.y, normal.z],
		dPda: [1, 0, 0],
		dPdb: [0, 1, 0],
	};
};

function setup() {
	const owned = ownedRangeIndices(source.indices, DRAW_START, DRAW_COUNT);
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(source.positions, 3));
	geometry.setIndex(new BufferAttribute(owned.indices, 1));
	const bvh = buildOpticalMeshBVH(geometry, { targetLeafSize: 1 });
	const triangleCount = owned.indices.length / 3;
	const slotOrder = opticalBvhSlotOrder(bvh, triangleCount);
	const occurrence = (path: string, matrix: Matrix4): TraceOccurrence => ({
		instancePath: path,
		meshRevision: 'grid@1',
		rangeStart: owned.rangeStart,
		triangleCount,
		slotOrder,
		materialGroups: source.groups,
		matrixWorld: matrix.elements,
		evaluate,
	});
	return { owned, bvh, slotOrder, triangleCount, occurrence };
}

describe('S1 · BV1 trace side table', () => {
	it('resolves a packed slot exactly once through a non-identity order', () => {
		const { bvh, slotOrder, triangleCount, occurrence, owned } = setup();
		// The probe is only meaningful when the order is not the identity and a
		// second resolution would move at least one slot.
		expect([...slotOrder].some((original, slot) => original !== slot)).toBe(true);
		expect([...slotOrder].some((original, slot) => slotOrder[original] !== original && slot !== original)).toBe(true);
		const occurrences = [occurrence('/study/grid', new Matrix4())];
		let doubleResolveWouldFail = 0;
		for (let local = 0; local < triangleCount; local += 1) {
			const triangle = owned.rangeStart + local;
			const c = centroid(triangle);
			const hit = bvh.raycastFirst(new Ray(c.clone().setZ(1), new Vector3(0, 0, -1)), DoubleSide);
			expect(hit?.faceIndex).toBe(local);
			const slot = slotOrder.indexOf(local);
			const record = resolveTraceHit(occurrences, { objectIndex: 0, slot, barycentric: [1 / 3, 1 / 3, 1 / 3] });
			if ('kind' in record) throw new Error(record.code);
			expect(record.sourceTriangle).toBe(triangle);
			expect(record.materialGroup).toBe(source.groups[triangle]);
			expect(new Vector3(...record.worldPosition!).distanceTo(c)).toBeLessThan(1e-12);
			if (slotOrder[slotOrder[slot]!] !== local) doubleResolveWouldFail += 1;
		}
		expect(doubleResolveWouldFail).toBeGreaterThan(0);
	});

	it('weights barycentrics in index order: one-hot corners land on their own vertices', () => {
		const { slotOrder, occurrence, owned } = setup();
		const occurrences = [occurrence('/study/grid', new Matrix4())];
		for (const slot of [0, 3, 7]) {
			const triangle = owned.rangeStart + slotOrder[slot]!;
			for (let corner = 0; corner < 3; corner += 1) {
				const weights = [0, 0, 0] as [number, number, number];
				weights[corner] = 1;
				const record = resolveTraceHit(occurrences, { objectIndex: 0, slot, barycentric: weights }) as TraceHitRecord;
				const vertex = source.indices[triangle * 3 + corner]!;
				expect(record.worldPosition).toEqual([...source.positions.subarray(vertex * 3, vertex * 3 + 3)]);
			}
		}
	});

	it('separates two occurrences of one tree and mirrors parity and normals', () => {
		const { slotOrder, occurrence, owned } = setup();
		const moved = new Matrix4().makeTranslation(10, 0, 0);
		const mirrored = new Matrix4().makeScale(1, 1, -1).premultiply(new Matrix4().makeTranslation(0, 0, 5));
		const occurrences = [occurrence('/a', moved), occurrence('/b', mirrored)];
		const slot = 4;
		const triangle = owned.rangeStart + slotOrder[slot]!;
		const [a, b] = [0, 1].map(
			(objectIndex) => resolveTraceHit(occurrences, { objectIndex, slot, barycentric: [0.2, 0.3, 0.5] }) as TraceHitRecord,
		);
		expect(a!.instancePath).toBe('/a');
		expect(b!.instancePath).toBe('/b');
		expect(a!.sourceTriangle).toBe(triangle);
		expect(b!.sourceTriangle).toBe(triangle);
		expect(a!.parity).toBe(1);
		expect(b!.parity).toBe(-1);
		expect(a!.worldNormal![2]).toBeCloseTo(1, 12);
		// The mirrored surface faces −Z in world; winding parity records the flip.
		expect(b!.worldNormal![2]).toBeCloseTo(-1, 12);
		expect(b!.worldPosition![2]).toBeCloseTo(5, 12);
		const packed = packTraceRecords([a!, b!, a!]);
		expect(packed.instances).toEqual(['/a@grid@1', '/b@grid@1']);
		expect([...packed.instance]).toEqual([0, 1, 0]);
		expect(packed.roles).toEqual(['probe:plane']);
		expect([...packed.parity]).toEqual([1, -1, 1]);
	});

	it('keeps the draw indices intact and never reaches a triangle outside the range', () => {
		const before = source.indices.slice();
		const { bvh, owned, triangleCount, occurrence } = setup();
		expect(source.indices).toEqual(before);
		expect(owned.rangeStart).toBe(DRAW_START / 3);
		expect(triangleCount).toBe(DRAW_COUNT / 3);
		for (const outside of [0, 1, owned.rangeStart + triangleCount, source.indices.length / 3 - 1]) {
			const c = centroid(outside);
			expect(bvh.raycastFirst(new Ray(c.clone().setZ(1), new Vector3(0, 0, -1)), DoubleSide)).toBeNull();
		}
		const occurrences = [occurrence('/study/grid', new Matrix4())];
		expect(resolveTraceHit(occurrences, { objectIndex: 0, slot: triangleCount, barycentric: [1, 0, 0] })).toEqual({
			kind: 'refused',
			code: 'slot-out-of-range',
		});
		expect(resolveTraceHit(occurrences, { objectIndex: 2, slot: 0, barycentric: [1, 0, 0] })).toMatchObject({
			code: 'unknown-occurrence',
		});
		expect(resolveTraceHit(occurrences, { objectIndex: 0, slot: 0, barycentric: [0.5, 0.5, 0.5] })).toMatchObject({
			code: 'bad-barycentric',
		});
	});
});

describe('S1 · imported geometry', () => {
	// Two separate quads, plus a triangle glued to the second quad with the
	// same directed edge (inconsistent winding): it is its own oriented island.
	const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 5, 6, 8];
	const occurrence = (pin: string, matrix: Matrix4): ImportedOccurrence => ({
		pin,
		matrixWorld: matrix.elements,
		primitives: [{ mesh: 0, primitive: 1, indices, materialGroups: [0, 0, 2, 2, 5] }],
	});

	it('splits primitives into connected oriented islands', () => {
		expect([...primitiveIslands(indices)]).toEqual([0, 0, 1, 1, 2]);
		const islands = importedIslands(occurrence('sha256:a', new Matrix4()));
		expect(islands.roles.size).toBe(3);
		expect(islands.roleKey(0, 1, 3)).toBe(islands.roleKey(0, 1, 2));
		expect(islands.roleKey(0, 1, 4)).not.toBe(islands.roleKey(0, 1, 2));
		expect(islands.roleKey(0, 9, 0)).toBeNull();
	});

	it('keeps every address under a byte-identical pin and classifies the motion', () => {
		const pin = 'sha256:a';
		const rigid = new Matrix4().makeRotationY(0.7).setPosition(3, 0, -2);
		const address = importedSurfaceAddress(occurrence(pin, new Matrix4()), 0, 1, 2, [0.2, 0.3, 0.5])!;
		expect(address.materialGroup).toBe(2);
		const moved = importedTransition(occurrence(pin, new Matrix4()), occurrence(pin, rigid));
		expect(moved.class).toBe('isometry');
		expect(moved.toNew(address)).toEqual(address);
		const stretched = importedTransition(occurrence(pin, new Matrix4()), occurrence(pin, new Matrix4().makeScale(2, 1, 1)));
		expect(stretched.class).toBe('deformation');
		expect(stretched.toNew(address)).toEqual(address);
		const flipped = importedTransition(occurrence(pin, new Matrix4()), occurrence(pin, new Matrix4().makeScale(-1, 1, 1)));
		expect(flipped).toMatchObject({ class: 'ambiguous', reason: 'handedness-changed' });
		expect(flipped.toNew(address)).toBeNull();
	});

	it('gives a replaced or re-exported source no point correspondence', () => {
		const replaced = importedTransition(occurrence('sha256:a', new Matrix4()), occurrence('sha256:b', new Matrix4()));
		expect(replaced).toMatchObject({ class: 'ambiguous', reason: 'source-replaced' });
		expect(replaced.births).toHaveLength(3);
		expect(replaced.deaths).toHaveLength(3);
		const address = importedSurfaceAddress(occurrence('sha256:a', new Matrix4()), 0, 1, 0, [1, 0, 0])!;
		expect(replaced.toNew(address)).toBeNull();
	});
});
