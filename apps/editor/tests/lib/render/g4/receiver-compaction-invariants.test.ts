import { describe, expect, it } from 'vitest';
import { freezeContract, freezeOwned } from '$lib/render/g4/contract';
import {
	createReceiverMesh,
	receiverCellCoverageInfo,
	receiverMeshAccountedBytes,
	receiverMeshLeaves,
	receiverMeshTotalCoveredArea,
	refineReceiverMesh,
	type ReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import type { DomainLeaf } from '$lib/render/g4/domain';
import { makeReceiverLeaf } from './receiver-test-helpers';

type LeafChart = DomainLeaf['chart'];

function twoCellMesh(sharedChart: LeafChart, distinctCharts = false): ReceiverMesh {
	const leaves = [
		makeReceiverLeaf({
			leafId: 'a',
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			geometricAreaM2: 1,
			coveredAreaM2: 1,
		}),
		makeReceiverLeaf({
			leafId: 'b',
			bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
			geometricAreaM2: 1,
			coveredAreaM2: 1,
		}),
	];
	const built = createReceiverMesh({
		partitionGeneration: 'ws5-part',
		coverageRevision: 'ws5-cov',
		contactRevision: 'ws5-contact',
		cells: leaves.map((leaf) => ({
			leaf: { ...leaf, chart: distinctCharts ? { ...sharedChart } : sharedChart },
		})),
	});
	expect(built.ok).toBe(true);
	if (!built.ok) throw new Error(`${built.reason}: ${built.message}`);
	return built.mesh;
}

describe('G4 WS5 receiver compaction, accounting and lifecycle invariants', () => {
	it('freezes owned graphs in place and preserves shared subtrees without cloning', () => {
		const shared = { value: 1 };
		const owned = { a: shared, b: shared, nested: { list: [1, 2, 3] } };
		const result = freezeOwned(owned);
		expect(result).toBe(owned);
		expect(result.a).toBe(result.b);
		expect(Object.isFrozen(result)).toBe(true);
		expect(Object.isFrozen(result.a)).toBe(true);
		expect(Object.isFrozen(result.nested.list)).toBe(true);
		expect(() => {
			result.a.value = 2;
		}).toThrow();

		expect(freezeOwned(5)).toBe(5);
		expect(freezeOwned(null)).toBeNull();
		expect(() => freezeOwned({ map: new Map() })).toThrow();
		expect(() => freezeOwned({ bytes: new Float32Array([1]) })).toThrow();
		expect(() => freezeOwned({ symbol: { [Symbol('k')]: 1 } })).toThrow();
		const cycle: { self?: unknown } = {};
		cycle.self = cycle;
		expect(() => freezeOwned(cycle)).toThrow(/circular/);
		const accessor: Record<string, unknown> = {};
		Object.defineProperty(accessor, 'value', { enumerable: true, get: () => 1 });
		expect(() => freezeOwned(accessor)).toThrow();
	});

	it('keeps the freezeContract clone contract for large records', () => {
		const record = Object.fromEntries(
			Array.from({ length: 2000 }, (_, index) => [`k${index}`, index]),
		);
		const frozen = freezeContract(record);
		expect(frozen).not.toBe(record);
		expect(Object.isFrozen(frozen)).toBe(true);
		expect(Object.keys(frozen)).toEqual(Object.keys(record));
		expect(frozen.k1999).toBe(1999);
	});

	it('shares chart objects, chart keys, interned points and empty child lists across cells', () => {
		const sharedChart: LeafChart = { kind: 's1-chart', chartId: 'shared-chart' };
		const mesh = twoCellMesh(sharedChart);
		const [a, b] = mesh.cells;
		expect(a).toBeDefined();
		expect(b).toBeDefined();
		if (!a || !b) return;
		expect(a.chart).toBe(b.chart);
		expect(a.chart).not.toBe(sharedChart);
		expect(Object.isFrozen(sharedChart)).toBe(false);
		expect(Object.isFrozen(a.chart)).toBe(true);
		expect(a.chartKey).toBe(b.chartKey);

		expect(a.childCellIds).toBe(b.childCellIds);
		expect(Object.isFrozen(a.childCellIds)).toBe(true);
		expect(a.polygon).not.toBe(b.polygon);
		const sharedPoints = a.polygon.filter((point) => b.polygon.includes(point));
		expect(sharedPoints).toHaveLength(2);
		for (const point of [...a.polygon, ...b.polygon]) expect(Object.isFrozen(point)).toBe(true);
		expect(Object.isFrozen(a.polygon)).toBe(true);

		expect(mesh.faceLinks).toHaveLength(1);
		const fragments = mesh.faceLinks[0]!.fragments;
		expect(fragments).toHaveLength(1);
		const fragment = fragments[0]!;
		const cellPoints = new Set([...a.polygon, ...b.polygon]);
		expect(cellPoints.has(fragment.startChart)).toBe(true);
		expect(cellPoints.has(fragment.endChart)).toBe(true);
		expect(Object.isFrozen(fragment.midpointChart)).toBe(true);
		expect(Object.isFrozen(fragments)).toBe(true);
		expect(Object.isFrozen(mesh.neighbors.a)).toBe(true);
		expect(mesh.neighbors.a).toEqual(['b']);
		expect(receiverMeshTotalCoveredArea(mesh)).toBe(2);
		expect(receiverMeshLeaves(mesh)).toHaveLength(2);
	});

	it('accounts shared objects once and agrees with the stored mesh estimate', () => {
		const sharedChart: LeafChart = { kind: 's1-chart', chartId: 'accounted-chart' };
		const shared = twoCellMesh(sharedChart, false);
		const distinct = twoCellMesh(sharedChart, true);
		expect(shared.estimatedBytes).toBe(receiverMeshAccountedBytes(shared));
		expect(distinct.estimatedBytes).toBe(receiverMeshAccountedBytes(distinct));
		expect(receiverMeshAccountedBytes(shared)).toBe(receiverMeshAccountedBytes(shared));
		// One shared chart object (24 B header + two slots) versus two clones: 40 B.
		expect(distinct.estimatedBytes - shared.estimatedBytes).toBe(40);

		const repeat = twoCellMesh(sharedChart, false);
		expect(repeat.estimatedBytes).toBe(shared.estimatedBytes);
		expect(repeat.cells.map((cell) => cell.polygon)).toEqual(
			shared.cells.map((cell) => cell.polygon),
		);
	});

	it('refines default full-cell meshes repeatedly without mutating frozen prior meshes', () => {
		const built = createReceiverMesh({
			partitionGeneration: 'ws5-refine-part',
			coverageRevision: 'ws5-refine-cov',
			contactRevision: 'ws5-refine-contact',
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'root',
						bounds: { uMin: 0, uMax: 2, vMin: 0, vMax: 2 },
						geometricAreaM2: 4,
						coveredAreaM2: 4,
					}),
				},
			],
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		const rootMesh = built.mesh;
		expect(receiverCellCoverageInfo(rootMesh, 'root')).toEqual({
			coverageMethod: 'exact-clip',
			coveragePolygons: null,
			coverageFraction: 1,
			coverageErrorM2: 0,
			geometricAreaM2: 4,
			coveredAreaM2: 4,
		});

		const first = refineReceiverMesh(rootMesh, [{ cellId: 'root', mode: 'quad' }]);
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		expect(first.mesh).not.toBe(rootMesh);
		expect(receiverMeshLeaves(rootMesh)).toHaveLength(1);
		expect(rootMesh.cells[0]!.isLeaf).toBe(true);
		expect(Object.isFrozen(rootMesh.cells[0])).toBe(true);
		expect(receiverMeshLeaves(first.mesh)).toHaveLength(4);
		expect(receiverMeshTotalCoveredArea(first.mesh)).toBeCloseTo(4, 12);
		expect(first.mesh.cells.every((cell) => Object.isFrozen(cell))).toBe(true);
		const children = receiverMeshLeaves(first.mesh);
		const q0 = children.find((cell) => cell.cellId === 'root:q0');
		const q1 = children.find((cell) => cell.cellId === 'root:q1');
		expect(q0).toBeDefined();
		expect(q1).toBeDefined();
		if (!q0 || !q1) return;
		expect(q0.polygon.filter((point) => q1.polygon.includes(point))).toHaveLength(2);
		expect(receiverCellCoverageInfo(first.mesh, 'root:q0')?.coverageFraction).toBe(1);

		// Split the last quadrant so the lowest child id, and therefore the
		// connected-component id, is unchanged for the untouched cells.
		const second = refineReceiverMesh(first.mesh, [{ cellId: 'root:q3', mode: 'binary-u' }]);
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.splitCellIds).toEqual(['root:q3']);
		expect(receiverMeshLeaves(second.mesh)).toHaveLength(5);
		expect(receiverMeshTotalCoveredArea(second.mesh)).toBeCloseTo(4, 12);
		expect(second.mesh.cells.every((cell) => Object.isFrozen(cell))).toBe(true);
		// Untouched frozen cells are reused; only the refined parent is replaced.
		const before = first.mesh.cells.find((cell) => cell.cellId === 'root:q1');
		const after = second.mesh.cells.find((cell) => cell.cellId === 'root:q1');
		expect(after).toBe(before);
		const oldParent = first.mesh.cells.find((cell) => cell.cellId === 'root:q3');
		expect(second.mesh.cells.find((cell) => cell.cellId === 'root:q3')).not.toBe(oldParent);
		expect(receiverCellCoverageInfo(second.mesh, 'root:q3:u0')?.coverageFraction).toBe(1);
		expect(receiverMeshLeaves(first.mesh)).toHaveLength(4);
	});
});
