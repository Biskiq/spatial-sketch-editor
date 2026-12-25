import { describe, expect, it } from 'vitest';
import {
	createReceiverMesh,
	getRegisteredReceiverMeshSupport,
	refineReceiverMesh,
	type ReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import {
	buildRestrictionOverlap,
	createSupportForest,
} from '$lib/render/g4/receiver-support-forest';
import { createSupportIndex } from '$lib/render/g4/support-index';
import { makeReceiverLeaf } from './receiver-test-helpers';

const PITCH = 0.17;

/** Cells off the tile grid, one missing, one split into four, and optionally some cut by a contact. */
function mesh(cut: boolean): ReceiverMesh {
	const cells = [];
	for (let j = 0; j < 7; j++)
		for (let i = 0; i < 9; i++) {
			if (i === 4 && j === 3) continue;
			const bounds = {
				uMin: 0.03 + i * PITCH,
				uMax: 0.03 + (i + 1) * PITCH,
				vMin: -0.4 + j * PITCH,
				vMax: -0.4 + (j + 1) * PITCH,
			};
			const partly = cut && j === 5 && i > 1 && i < 6;
			const vCut = bounds.vMin + 0.4 * PITCH;
			const area = PITCH * PITCH;
			cells.push({
				leaf: makeReceiverLeaf({
					leafId: `c-${i}-${j}`,
					bounds,
					geometricAreaM2: area,
					coveredAreaM2: partly ? 0.4 * area : area,
				}),
				chartAreaScaleM2: 1,
				...(partly
					? {
							coveragePolygons: [
								[
									[bounds.uMin, bounds.vMin],
									[bounds.uMax, bounds.vMin],
									[bounds.uMax, vCut],
									[bounds.uMin, vCut],
								] as const,
							],
						}
					: {}),
			});
		}
	const built = createReceiverMesh({
		partitionGeneration: 'p',
		coverageRevision: 'c',
		contactRevision: 'k',
		cells,
	});
	if (!built.ok) throw new Error(built.message);
	const refined = refineReceiverMesh(built.mesh, [{ cellId: 'c-2-2' }]);
	if (!refined.ok) throw new Error('refinement refused');
	return refined.mesh;
}

/** The compact chart and the explicit forest over the same cells. */
function both(cut: boolean) {
	const { entries, bytes, diagnostics } = getRegisteredReceiverMeshSupport(mesh(cut))!;
	expect(diagnostics).toEqual([]);
	expect(entries).toHaveLength(1);
	const entry = entries[0]!;
	expect(entry.index.partitionGeneration).toContain('g4-regular-support/v1');
	const forest = createSupportForest(
		entry.context,
		entry.cells.map(({ cellId, bounds, coveredAreaM2, barrierGroup }) => {
			const { uMin, uMax, vMin, vMax } = bounds;
			const full = (uMax - uMin) * (vMax - vMin);
			const top = coveredAreaM2 < 0.9 * full ? vMin + 0.4 * PITCH : vMax;
			return {
				pieceId: cellId,
				triangleIndex: 0,
				pieceIndex: 0,
				polygon: [
					[uMin, vMin],
					[uMax, vMin],
					[uMax, top],
					[uMin, top],
				] as const,
				barrierGroup,
			};
		}),
	);
	if (!forest.ok) throw new Error(forest.message);
	const index = createSupportIndex(forest.forest);
	if (!index.ok) throw new Error(index.message);
	return { entry, bytes, forest: forest.forest, explicit: index.index };
}

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

describe.each([
	['fully covered', false],
	['with contact cuts', true],
])('compact receiver support, %s', (_name, cut) => {
	it('finds the same owner as the explicit forest, at edges and corners too', () => {
		const { entry, explicit } = both(cut);
		const points: [number, number][] = [];
		for (let k = 0; k < 4000; k++) points.push([-0.05 + random() * 1.7, -0.5 + random() * 1.4]);
		for (const { bounds } of entry.cells)
			for (const du of [-1e-6, -2e-9, -5e-10, -1e-12, 0, 1e-12, 5e-10, 2e-9, 1e-6])
				for (const [u, v] of [
					[bounds.uMin, bounds.vMin],
					[bounds.uMax, bounds.vMax],
					[bounds.uMin, bounds.vMin + 0.3 * (bounds.vMax - bounds.vMin)],
					[bounds.uMax, bounds.vMin + 0.7 * (bounds.vMax - bounds.vMin)],
					[bounds.uMin + 0.2 * PITCH, bounds.vMin + 0.4 * PITCH],
				] as const)
					points.push([u + du, v], [u, v + du]);
		let resolved = 0;
		for (const pointChart of points) {
			const a = entry.index.resolvePoint({ pointChart });
			const b = explicit.resolvePoint({ pointChart });
			expect(a.ok, JSON.stringify([pointChart, a, b])).toBe(b.ok);
			if (!a.ok || !b.ok) {
				if (!a.ok && !b.ok) expect(a.reason).toBe(b.reason);
				continue;
			}
			resolved++;
			const [mine, theirs] = [a.leaf.pieces[0]!.pieceId, b.leaf.pieces[0]!.pieceId];
			if (mine === theirs) continue;
			// The explicit index reaches 1e-10 / (fragment edge length) past an edge, so beside a
			// corner its choice depends on how the fragment was triangulated. Any cell that
			// touches the corner is then a valid owner; nowhere else may the two differ.
			const [u, v] = pointChart;
			const atCorner = entry.cells.some(
				({ bounds: { uMin, uMax, vMin, vMax } }) =>
					Math.min(Math.abs(u - uMin), Math.abs(u - uMax)) < 1e-8 &&
					Math.min(Math.abs(v - vMin), Math.abs(v - vMax)) < 1e-8,
			);
			const touches = (cellId: string) => {
				const { uMin, uMax, vMin, vMax } = entry.cells.find((c) => c.cellId === cellId)!.bounds;
				return u > uMin - 1e-8 && u < uMax + 1e-8 && v > vMin - 1e-8 && v < vMax + 1e-8;
			};
			const valid = atCorner && touches(mine) && touches(theirs);
			expect(valid, JSON.stringify([pointChart, mine, theirs])).toBe(true);
		}
		expect(resolved).toBeGreaterThan(4000);
	}, 60_000);

	it('restricts onto patches with the same areas', () => {
		const { entry, forest, explicit } = both(cut);
		const patches = [];
		for (let j = 0; j < 3; j++)
			for (let i = 0; i < 4; i++) {
				const [u0, u1, v0, v1] = [0.4 * i, 0.4 * (i + 1), -0.41 + 0.4 * j, -0.41 + 0.4 * (j + 1)];
				patches.push(
					{
						patchId: `${i},${j},a`,
						polygon: [
							[u0, v0],
							[u1, v0],
							[u1, v1],
						] as const,
					},
					{
						patchId: `${i},${j},b`,
						polygon: [
							[u0, v0],
							[u1, v1],
							[u0, v1],
						] as const,
					},
				);
			}
		const options = { patches, areasOnly: true, allowUncoveredPatches: true };
		const a = buildRestrictionOverlap({
			...options,
			forest: { context: entry.context, fragments: entry.restriction().fragments },
		});
		const b = buildRestrictionOverlap({ ...options, forest });
		if (!a.ok || !b.ok) throw new Error('restriction refused');
		const cellOf = new Map(
			explicit.listLeaves().map((leaf) => [leaf.measureLeafId, leaf.pieces[0]!.pieceId]),
		);
		const areas = (result: typeof a, name: (id: string) => string) => {
			const { csr } = result;
			const out = new Map<string, number>();
			for (let p = 0; p < csr.patchIds.length; p++)
				for (let k = csr.rowOffsets[p]!; k < csr.rowOffsets[p + 1]!; k++) {
					const key = `${csr.patchIds[p]}|${name(csr.fragmentIds[csr.columnIndices[k]!]!)}`;
					out.set(key, (out.get(key) ?? 0) + csr.areasM2[k]!);
				}
			return out;
		};
		const left = areas(a, (id) => entry.restriction().cellIdOf.get(id)!);
		const right = areas(b, (id) => cellOf.get(id)!);
		expect(left.size).toBeGreaterThan(100);
		for (const key of new Set([...left.keys(), ...right.keys()]))
			expect(Math.abs((left.get(key) ?? 0) - (right.get(key) ?? 0)), key).toBeLessThan(1e-12);
	});

	it('refuses the wrong surface and a stale partition, and charges what it keeps', () => {
		const { entry, bytes } = both(cut);
		const at = entry.cells[0]!.centroidChart;
		expect(entry.index.resolvePoint({ pointChart: at, side: 'back' })).toMatchObject({
			reason: 'context-mismatch',
		});
		expect(
			entry.index.resolvePoint({ pointChart: at, expectedPartitionGeneration: 'old' }),
		).toMatchObject({ reason: 'stale-partition-generation' });
		expect(entry.index.resolvePoint({ pointChart: at, pieceId: 'other' })).toMatchObject({
			reason: 'owner-mismatch',
		});
		expect(bytes).toBeGreaterThan(40 * entry.cells.length);
	});
});
