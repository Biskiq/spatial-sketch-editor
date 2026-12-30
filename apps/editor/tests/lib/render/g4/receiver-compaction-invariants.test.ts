import { describe, expect, it } from 'vitest';
import { freezeContract, freezeOwned } from '$lib/render/g4/contract';
import {
	createReceiverMesh,
	plainDataAccountedBytes,
	receiverCellCoverageInfo,
	receiverLeafChartKey,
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

		// Both freeze boundaries apply the same validator rules and error labels.
		for (const [name, freeze] of [
			['freezeContract', freezeContract],
			['freezeOwned', freezeOwned],
		] as const) {
			expect(() => freeze(new Map())).toThrow(`${name} rejects borrowed buffers`);
			expect(() => freeze(new Float32Array([1]))).toThrow(`${name} rejects borrowed buffers`);
			expect(() => freeze(accessor)).toThrow(`${name} rejects non-plain object instance`);
			expect(() => freeze(cycle)).toThrow(`${name} rejects circular reference`);
			class CustomRecord {
				value = 1;
			}
			expect(() => freeze(new CustomRecord())).toThrow(`${name} rejects non-plain object instance`);
			expect(() => freeze(() => 1)).toThrow(`${name} rejects non-data value`);
		}
	});

	it('rejects non-enumerable accessors and freezes non-enumerable nested data in place', () => {
		for (const [name, freeze] of [
			['freezeContract', freezeContract],
			['freezeOwned', freezeOwned],
		] as const) {
			const hiddenAccessor: Record<string, unknown> = {};
			Object.defineProperty(hiddenAccessor, 'hidden', {
				enumerable: false,
				get: () => 1,
			});
			expect(() => freeze(hiddenAccessor)).toThrow(`${name} rejects non-plain object instance`);
		}

		const nested = { value: 1 };
		const owner: Record<string, unknown> = {};
		Object.defineProperty(owner, 'hidden', {
			value: nested,
			enumerable: false,
			writable: true,
			configurable: true,
		});
		const frozen = freezeOwned(owner);
		expect(frozen).toBe(owner);
		expect(Object.isFrozen(frozen)).toBe(true);
		expect(Object.isFrozen(frozen.hidden)).toBe(true);
		expect(Object.getOwnPropertyDescriptor(frozen, 'hidden')?.enumerable).toBe(false);
		expect(() => {
			nested.value = 2;
		}).toThrow();

		const list = [1, 2];
		const array: unknown[] = [1];
		Object.defineProperty(array, 'hidden', {
			value: list,
			enumerable: false,
			writable: true,
			configurable: true,
		});
		freezeOwned(array);
		expect(Object.isFrozen(list)).toBe(true);
		expect(() => {
			list.push(3);
		}).toThrow();

		const hiddenArrayAccessor: unknown[] = [1];
		Object.defineProperty(hiddenArrayAccessor, 'hidden', {
			enumerable: false,
			get: () => 1,
		});
		expect(() => freezeOwned(hiddenArrayAccessor)).toThrow(/freezeOwned rejects accessor element/);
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
		// Links are stored packed: a link is a view, and its ends are exact cell corners.
		expect(mesh.faceLinks[0]).not.toBe(mesh.faceLinks[0]);
		expect([...cellPoints]).toContainEqual(fragment.startChart);
		expect([...cellPoints]).toContainEqual(fragment.endChart);
		expect(mesh.neighbors.a).toEqual(['b']);
		expect(receiverMeshTotalCoveredArea(mesh)).toBe(2);
		expect(receiverMeshLeaves(mesh)).toHaveLength(2);
	});

	it('accounts shared objects once and agrees with the stored mesh estimate', () => {
		const sharedChart: LeafChart = { kind: 's1-chart', chartId: 'accounted-chart' };
		const shared = twoCellMesh(sharedChart, false);
		const distinct = twoCellMesh(sharedChart, true);
		// Clones of a chart count alike: which cells an earlier mesh lent must not show.
		expect(distinct.estimatedBytes).toBe(shared.estimatedBytes);
		for (const mesh of [shared, distinct]) {
			const walked = receiverMeshAccountedBytes(mesh);
			expect(mesh.estimatedBytes).toBeGreaterThanOrEqual(walked);
			// The list of the cells of each chart, a chart per cell, and names once per chart.
			expect(mesh.estimatedBytes).toBeLessThan(walked + 200);
		}

		const repeat = twoCellMesh(sharedChart, false);
		expect(repeat.estimatedBytes).toBe(shared.estimatedBytes);
		expect(repeat.cells.map((cell) => cell.polygon)).toEqual(
			shared.cells.map((cell) => cell.polygon),
		);
	});

	it('counts shared objects, strings and heap numbers with the calibrated shape model', () => {
		expect(plainDataAccountedBytes({})).toBe(24);
		expect(plainDataAccountedBytes([])).toBe(48);
		expect(plainDataAccountedBytes('x'.repeat(100))).toBe(22 + 100);
		expect(plainDataAccountedBytes(7)).toBe(0);
		expect(plainDataAccountedBytes(2 ** 40)).toBe(16);

		const text = 'x'.repeat(200);
		const shared = { value: 1, text, big: 2 ** 40 };
		const once = plainDataAccountedBytes({ a: shared, b: shared });
		const twice = plainDataAccountedBytes({ a: shared, b: { ...shared } });
		// Root object 24 + 2 slots = 40; one shared object 24 + 3 slots = 48;
		// string 22 + 200 once; one HeapNumber 16 per numeric slot.
		expect(once).toBe(40 + 48 + 222 + 16);
		expect(twice).toBe(40 + 96 + 222 + 32);
		expect(twice - once).toBe(64);
	});

	it('rejects a supplied chartKey that disagrees with the leaf chart identity', () => {
		const leaf = makeReceiverLeaf({ leafId: 'ck', bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 } });
		const chartKey = receiverLeafChartKey(leaf);
		const matching = createReceiverMesh({
			partitionGeneration: 'ws5-ck',
			coverageRevision: 'ws5-ck',
			contactRevision: 'ws5-ck',
			cells: [{ leaf, chartKey }],
		});
		expect(matching.ok).toBe(true);
		if (matching.ok) expect(matching.mesh.cells[0]!.chartKey).toBe(chartKey);

		const mismatched = createReceiverMesh({
			partitionGeneration: 'ws5-ck',
			coverageRevision: 'ws5-ck',
			contactRevision: 'ws5-ck',
			cells: [{ leaf, chartKey: `${chartKey}-wrong` }],
		});
		expect(mismatched).toMatchObject({ ok: false, reason: 'chart-key-mismatch' });

		// Reusing one claimed key across different chart identities also fails.
		const otherLeaf = makeReceiverLeaf({
			leafId: 'ck2',
			chartId: 'other-chart',
			bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
		});
		const reused = createReceiverMesh({
			partitionGeneration: 'ws5-ck',
			coverageRevision: 'ws5-ck',
			contactRevision: 'ws5-ck',
			cells: [
				{ leaf, chartKey },
				{ leaf: otherLeaf, chartKey },
			],
		});
		expect(reused).toMatchObject({ ok: false, reason: 'chart-key-mismatch' });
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
