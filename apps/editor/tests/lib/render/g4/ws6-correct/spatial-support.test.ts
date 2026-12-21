import { describe, expect, it } from 'vitest';
import {
	applySplitClosure,
	buildRefinementRequestSet,
	buildRestrictionOverlap,
	buildSupportAdjacency,
	childAddress,
	childAddresses,
	computeSplitClosure,
	coarsenWholeSiblings,
	createSupportForest,
	deriveChildPath,
	evaluateBoxContrast,
	integrateRestrictionRhs,
	mapIntrinsicBarycentricToChart,
	parentAddress,
	poolSliverQuadrants,
	quantizeGridLine,
	reconcileSplitMeasure,
	selectDiscoveryVotes,
	symmetricFaceConductance,
	tileKeyFor,
	tilePitchAtLevel,
	tileRectFor,
	verifySupportBalance,
	type DiscoveryObservation,
	type SupportFaceInput,
	type SupportForest,
	type SupportForestContext,
} from '$lib/render/g4/receiver-support-forest';
import {
	aggregateSupportLeavesByPiece,
	createSupportIndex,
	isRegisteredSupportIndex,
} from '$lib/render/g4/support-index';
import type { Point2, Polygon2 } from '$lib/render/g4/chart-geometry';

function context(overrides: Partial<SupportForestContext> = {}): SupportForestContext {
	return {
		geometryKey: 'geo-1',
		supportRevision: 'sup-1',
		domainKey: 'domain-1',
		occurrencePath: 'occ/1',
		meshRevision: 'mesh-1',
		side: 'front',
		component: 'comp-1',
		chartId: 'chart-1',
		barrierGroup: 'barrier-1',
		basePitchM: 1,
		gridMode: 'v1-dyadic',
		maxDepth: 12,
		frame: { lengthScaleM: 1, worldAreaJacobian: 1 },
		...overrides,
	};
}

function rectPolygon(minU: number, minV: number, maxU: number, maxV: number): Polygon2 {
	return [
		[minU, minV],
		[maxU, minV],
		[maxU, maxV],
		[minU, maxV],
	];
}

function face(
	pieceId: string,
	triangleIndex: number,
	polygon: Polygon2,
	extra: Partial<SupportFaceInput> = {},
): SupportFaceInput {
	return { pieceId, triangleIndex, pieceIndex: triangleIndex, polygon, ...extra };
}

function totalLeafArea(forest: SupportForest): number {
	return forest.fragments
		.filter((fragment) => fragment.isLeaf)
		.reduce((sum, fragment) => sum + fragment.areaM2, 0);
}

function leafAt(
	forest: SupportForest,
	level: number,
	i: number,
	j: number,
): ReturnType<typeof Array.prototype.find> {
	return forest.fragments.find(
		(fragment) =>
			fragment.isLeaf && fragment.level === level && fragment.i === i && fragment.j === j,
	);
}

function buildSquare(pitch = 1, size = 2, overrides: Partial<SupportForestContext> = {}): SupportForest {
	const result = createSupportForest(context({ basePitchM: pitch, ...overrides }), [
		face('square', 0, rectPolygon(0, 0, size, size)),
	]);
	if (!result.ok) throw new Error(result.message);
	return result.forest;
}

describe('WS6 support grid addressing', () => {
	it('uses chart origin, q0..q3 children and canonical child paths', () => {
		expect(childAddresses({ level: 0, i: 0, j: 0 })).toEqual([
			{ level: 1, i: 0, j: 0 },
			{ level: 1, i: 1, j: 0 },
			{ level: 1, i: 0, j: 1 },
			{ level: 1, i: 1, j: 1 },
		]);
		expect(childAddress({ level: 1, i: 2, j: 3 }, 3)).toEqual({ level: 2, i: 5, j: 7 });
		expect(deriveChildPath({ level: 0, i: 2, j: 0 })).toEqual({
			rootI: 2,
			rootJ: 0,
			childPath: [],
		});
		expect(deriveChildPath({ level: 2, i: 3, j: 2 })).toEqual({
			rootI: 0,
			rootJ: 0,
			childPath: [3, 1],
		});
		expect(parentAddress({ level: 2, i: 3, j: 2 })).toEqual({ level: 1, i: 1, j: 1 });
		expect(parentAddress({ level: 0, i: 0, j: 0 })).toBeNull();
	});

	it('quantizes V1 dyadic grid lines and preserves shared edges', () => {
		const ok = quantizeGridLine(3 / 2 ** 30, 'v1-dyadic');
		expect(ok.ok).toBe(true);
		if (ok.ok) expect(ok.value).toBe(3 / 2 ** 30);
		expect(quantizeGridLine(0.1, 'v1-dyadic').ok).toBe(false);
		expect(quantizeGridLine(Number.NaN, 'general').ok).toBe(false);
		const ctx = context({ basePitchM: 0.125, gridMode: 'v1-dyadic' });
		const left = tileRectFor(ctx, { level: 0, i: -1, j: 2 });
		const right = tileRectFor(ctx, { level: 0, i: 0, j: 2 });
		expect(left.ok && right.ok).toBe(true);
		if (left.ok && right.ok) {
			expect(left.rect.uMax).toBe(right.rect.uMin);
			expect(left.rect.uMax - left.rect.uMin).toBe(0.125);
		}
		expect(tilePitchAtLevel(1, 3)).toBe(0.125);
		expect(tileRectFor(context({ basePitchM: 1 / 3, gridMode: 'general' }), {
			level: 0,
			i: 0,
			j: 0,
		}).ok).toBe(true);
	});

	it('binds tile keys to the full context and child path and limits depth', () => {
		const ctx = context();
		const base = tileKeyFor(ctx, { level: 0, i: 2, j: 1 });
		const child = tileKeyFor(ctx, { level: 1, i: 4, j: 2 });
		const other = tileKeyFor(context({ geometryKey: 'geo-2' }), { level: 0, i: 2, j: 1 });
		expect(base.ok && child.ok && other.ok).toBe(true);
		if (base.ok && child.ok && other.ok) {
			expect(base.tileKey).not.toBe(child.tileKey);
			expect(base.tileKey).not.toBe(other.tileKey);
		}
		expect(tileKeyFor(ctx, { level: 13, i: 0, j: 0 }).ok).toBe(false);
		expect(tileKeyFor(ctx, { level: 0, i: Number.MAX_SAFE_INTEGER, j: 0 }).ok).toBe(false);
		expect(tileKeyFor(ctx, { level: 0, i: 1.5, j: 0 }).ok).toBe(false);
	});
});

describe('WS6 base support clipping and conservation', () => {
	it('clips a 4x4 square into 16 base tiles with exact area and first moment', () => {
		const result = createSupportForest(context({ basePitchM: 1 }), [
			face('square', 0, rectPolygon(0, 0, 4, 4)),
		]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const forest = result.forest;
		const leaves = forest.fragments.filter((fragment) => fragment.isLeaf);
		expect(leaves).toHaveLength(16);
		expect(totalLeafArea(forest)).toBeCloseTo(16, 12);
		let mu = 0;
		let mv = 0;
		for (const leaf of leaves) {
			expect(leaf.areaM2).toBeGreaterThan(0);
			mu += leaf.firstMomentChart[0];
			mv += leaf.firstMomentChart[1];
		}
		expect(mu / 16).toBeCloseTo(2, 10);
		expect(mv / 16).toBeCloseTo(2, 10);
		expect(forest.fragments.every((fragment) => fragment.partitionGeneration === forest.partitionGeneration)).toBe(true);
	});

	it('reproduces deterministic fragment ids and partition generation for shuffled faces', () => {
		const ctx = context({ basePitchM: 1 });
		const faces = [
			face('a', 0, rectPolygon(0, 0, 1, 1)),
			face('b', 1, rectPolygon(1, 0, 2, 1)),
		];
		const first = createSupportForest(ctx, faces);
		const second = createSupportForest(ctx, [...faces].reverse());
		expect(first.ok && second.ok).toBe(true);
		if (!first.ok || !second.ok) return;
		expect(first.forest.partitionGeneration).toBe(second.forest.partitionGeneration);
		expect(first.forest.leafFragmentIds).toEqual(second.forest.leafFragmentIds);
		const changed = createSupportForest(context({ basePitchM: 1, supportRevision: 'sup-2' }), faces);
		expect(changed.ok).toBe(true);
		if (changed.ok) expect(changed.forest.partitionGeneration).not.toBe(first.forest.partitionGeneration);
	});

	it('handles negative coordinates, curved polygons and mirrored faces', () => {
		const negative = createSupportForest(context({ basePitchM: 1 }), [
			face('neg', 0, rectPolygon(-2, -3, 0, -1)),
		]);
		expect(negative.ok).toBe(true);
		if (negative.ok) {
			expect(totalLeafArea(negative.forest)).toBeCloseTo(4, 12);
			const leaf = negative.forest.fragments.find((f) => f.isLeaf)!;
			expect(leaf.i).toBeLessThanOrEqual(-1);
			expect(leaf.j).toBeLessThanOrEqual(-2);
		}
		// Mirrored winding triangle.
		const mirrored: Polygon2 = [
			[0, 0],
			[1, 0],
			[0, 1],
		];
		const reversed: Polygon2 = [...mirrored].reverse();
		const result = createSupportForest(context({ basePitchM: 1 }), [
			face('mirror', 4, reversed, {
				intrinsicFrame: {
					triangle: [
						[0, 0],
						[1, 0],
						[0, 1],
					],
					activeRange: 2,
					group: 3,
					triangleIndex: 4,
				},
			}),
		]);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(totalLeafArea(result.forest)).toBeCloseTo(0.5, 12);
			const leaf = result.forest.fragments.find((f) => f.isLeaf)!;
			expect(leaf.intrinsicFrame?.activeRange).toBe(2);
			expect(leaf.intrinsicFrame?.group).toBe(3);
			expect(leaf.centroidChart[0]).toBeCloseTo(1 / 3, 10);
			expect(leaf.centroidChart[1]).toBeCloseTo(1 / 3, 10);
		}
		// Convex curved approximation clipped across tiles preserves area.
		const curved: [number, number][] = [];
		for (let k = 0; k < 24; k++) {
			const angle = (2 * Math.PI * k) / 24;
			curved.push([1 + 0.8 * Math.cos(angle), 1 + 0.8 * Math.sin(angle)]);
		}
		const circle = createSupportForest(context({ basePitchM: 0.5 }), [face('circle', 0, curved)]);
		expect(circle.ok).toBe(true);
		if (circle.ok) {
			expect(totalLeafArea(circle.forest)).toBeGreaterThan(1.7);
			expect(totalLeafArea(circle.forest)).toBeLessThan(2.1);
		}
	});

	it('keeps holes, cutouts, tiny slivers and thin walls without flooring positive area', () => {
		// Frame around a 1x1 hole inside a 3x3 support square.
		const frameFaces = [
			face('bottom', 0, rectPolygon(0, 0, 3, 1)),
			face('top', 1, rectPolygon(0, 2, 3, 3)),
			face('left', 2, rectPolygon(0, 1, 1, 2)),
			face('right', 3, rectPolygon(2, 1, 3, 2)),
		];
		const framed = createSupportForest(context({ basePitchM: 1 }), frameFaces);
		expect(framed.ok).toBe(true);
		if (!framed.ok) return;
		expect(totalLeafArea(framed.forest)).toBeCloseTo(8, 12);
		const index = createSupportIndex(framed.forest);
		expect(index.ok).toBe(true);
		if (!index.ok) return;
		expect(index.index.resolvePoint({ pointChart: [1.5, 1.5] }).ok).toBe(false);
		const leftLeaf = index.index.resolvePoint({ pointChart: [0.5, 1.5] });
		expect(leftLeaf.ok).toBe(true);
		if (leftLeaf.ok) expect(leftLeaf.leaf.pieces[0]?.pieceId).toBe('left');

		// Tiny positive sliver: area must stay positive and not be floored away.
		const sliverArea = 1e-5 * 1e-4;
		const sliver = createSupportForest(context({ basePitchM: 0.001, gridMode: 'general' }), [
			face('sliver', 0, rectPolygon(0, 0, 1e-5, 1e-4)),
		]);
		expect(sliver.ok).toBe(true);
		if (sliver.ok) {
			expect(totalLeafArea(sliver.forest)).toBeCloseTo(sliverArea, 15);
			expect(totalLeafArea(sliver.forest)).toBeGreaterThan(0);
		}

		// Thin wall crossing tiles.
		const wall = createSupportForest(context({ basePitchM: 0.5, gridMode: 'general' }), [
			face('wall', 0, rectPolygon(0.25, 0.25, 0.2501, 1.25)),
		]);
		expect(wall.ok).toBe(true);
		if (wall.ok) {
			expect(totalLeafArea(wall.forest)).toBeCloseTo(1e-4, 12);
			expect(totalLeafArea(wall.forest)).toBeGreaterThan(0);
		}
	});

	it('resolves an unsplit leaf on a mixed tile that also holds a split fragment', () => {
		const built = createSupportForest(context({ basePitchM: 1 }), [
			face('left', 0, rectPolygon(0, 0, 0.5, 1)),
			face('right', 1, rectPolygon(0.5, 0, 1, 1)),
		]);
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		const left = built.forest.fragments.find(
			(fragment) => fragment.isLeaf && fragment.pieces[0]?.pieceId === 'left',
		)!;
		const right = built.forest.fragments.find(
			(fragment) => fragment.isLeaf && fragment.pieces[0]?.pieceId === 'right',
		)!;
		expect(left).toBeDefined();
		expect(right).toBeDefined();
		const split = applySplitClosure(built.forest, [left.fragmentId]);
		expect(split.ok).toBe(true);
		if (!split.ok) return;
		// The base tile now has an internal left tree and the unsplit right leaf.
		expect(split.forest.fragments.some((fragment) => !fragment.isLeaf && fragment.level === 0)).toBe(true);
		expect(split.forest.fragments.some((fragment) => fragment.isLeaf && fragment.pieces[0]?.pieceId === 'right')).toBe(true);
		const indexed = createSupportIndex(split.forest);
		expect(indexed.ok, indexed.ok ? '' : indexed.message).toBe(true);
		if (!indexed.ok) return;
		const hit = indexed.index.resolvePoint({ pointChart: [0.75, 0.5] });
		expect(hit.ok, JSON.stringify(hit)).toBe(true);
		if (hit.ok) {
			expect(hit.leaf.pieces.some((piece) => piece.pieceId === 'right')).toBe(true);
		}
	});

	it('preserves multi-piece provenance and area accounting across splits', () => {
		const built = createSupportForest(context({ basePitchM: 1 }), [
			face('base', 0, rectPolygon(0, 0, 1, 1)),
		]);
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		const root = built.forest.fragments.find((fragment) => fragment.isLeaf)!;
		const pieces = [
			{ pieceId: 'piece-a', triangleIndex: 0, pieceIndex: 0 },
			{ pieceId: 'piece-b', triangleIndex: 1, pieceIndex: 1 },
		];
		const multiPieceForest: SupportForest = {
			...built.forest,
			fragments: built.forest.fragments.map((fragment) =>
				fragment.fragmentId === root.fragmentId ? { ...fragment, pieces } : fragment,
			),
		};
		const split = applySplitClosure(multiPieceForest, [root.fragmentId]);
		expect(split.ok).toBe(true);
		if (!split.ok) return;
		const childLeaves = split.forest.fragments.filter((fragment) => fragment.isLeaf);
		expect(childLeaves.length).toBeGreaterThan(1);
		for (const child of childLeaves) {
			expect(child.pieces.map((piece) => piece.pieceId).sort()).toEqual(['piece-a', 'piece-b']);
		}
		const indexed = createSupportIndex(split.forest);
		expect(indexed.ok, indexed.ok ? '' : JSON.stringify(indexed.issues)).toBe(true);
		if (!indexed.ok) return;
		const aggregated = aggregateSupportLeavesByPiece(indexed.index);
		expect(aggregated.map((entry) => entry.pieceId).sort()).toEqual(['piece-a', 'piece-b']);
		for (const entry of aggregated) {
			expect(entry.areaM2).toBeCloseTo(0.5, 12);
			expect(entry.measureLeafIds.length).toBe(indexed.index.leafCount);
		}
	});

	it('carries unresolved uncertain area separately and reconciles split measures', () => {
		const result = createSupportForest(context({ basePitchM: 1 }), [
			face('uncertain', 0, rectPolygon(0, 0, 1, 1), { uncertainAreaM2: 1e-6 }),
		]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const leaf = result.forest.fragments.find((fragment) => fragment.isLeaf)!;
		expect(leaf.uncertainAreaM2).toBeCloseTo(1e-6, 15);
		expect(leaf.areaRadiusM2).toBeCloseTo(5e-7, 15);
		const exact = reconcileSplitMeasure(
			{ areaM2: 1, uncertainAreaM2: 0, triangles: [], centroidChart: [0.5, 0.5], rect: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 } },
			[
				{ areaM2: 0.25, uncertainAreaM2: 0, centroidChart: [0.25, 0.25], rect: { uMin: 0, uMax: 0.5, vMin: 0, vMax: 0.5 } },
				{ areaM2: 0.25, uncertainAreaM2: 0, centroidChart: [0.75, 0.25], rect: { uMin: 0.5, uMax: 1, vMin: 0, vMax: 0.5 } },
				{ areaM2: 0.25, uncertainAreaM2: 0, centroidChart: [0.25, 0.75], rect: { uMin: 0, uMax: 0.5, vMin: 0.5, vMax: 1 } },
				{ areaM2: 0.25, uncertainAreaM2: 0, centroidChart: [0.75, 0.75], rect: { uMin: 0.5, uMax: 1, vMin: 0.5, vMax: 1 } },
			],
			{ lengthScaleM: 1, worldAreaJacobian: 1 },
		);
		expect(exact.ok).toBe(true);
		const bad = reconcileSplitMeasure(
			{ areaM2: 1, uncertainAreaM2: 0, triangles: [], centroidChart: [0.5, 0.5], rect: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 } },
			[
				{ areaM2: 0.24, uncertainAreaM2: 0, centroidChart: [0.24, 0.25], rect: { uMin: 0, uMax: 0.5, vMin: 0, vMax: 0.5 } },
				{ areaM2: 0.24, uncertainAreaM2: 0, centroidChart: [0.76, 0.25], rect: { uMin: 0.5, uMax: 1, vMin: 0, vMax: 0.5 } },
				{ areaM2: 0.24, uncertainAreaM2: 0, centroidChart: [0.24, 0.75], rect: { uMin: 0, uMax: 0.5, vMin: 0.5, vMax: 1 } },
				{ areaM2: 0.24, uncertainAreaM2: 0, centroidChart: [0.76, 0.75], rect: { uMin: 0.5, uMax: 1, vMin: 0.5, vMax: 1 } },
			],
			{ lengthScaleM: 1, worldAreaJacobian: 1 },
		);
		expect(bad.ok).toBe(false);
		expect(bad.unresolved).toBe(true);
	});
});

describe('WS6 split closure, balance, hysteresis coarsening and index', () => {
	it('splits a leaf, preserves area/generation and verifies 2:1 balance', () => {
		const forest = buildSquare(1, 2);
		const leaf = leafAt(forest, 0, 0, 0)!;
		const beforeArea = totalLeafArea(forest);
		const result = applySplitClosure(forest, [leaf.fragmentId]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(totalLeafArea(result.forest)).toBeCloseTo(beforeArea, 12);
		expect(result.forest.partitionGeneration).not.toBe(forest.partitionGeneration);
		expect(result.newFragmentIds).toHaveLength(4);
		const parent = result.forest.fragments.find((f) => f.fragmentId === leaf.fragmentId)!;
		expect(parent.isLeaf).toBe(false);
		expect(parent.childIds).toHaveLength(4);
		for (const childId of parent.childIds) {
			const child = result.forest.fragments.find((f) => f.fragmentId === childId)!;
			expect(child.isLeaf).toBe(true);
			expect(child.parentFragmentId).toBe(leaf.fragmentId);
			expect(child.level).toBe(1);
		}
		expect(verifySupportBalance(result.forest).ok).toBe(true);
		const index = createSupportIndex(result.forest);
		expect(index.ok).toBe(true);
		if (index.ok) expect(index.index.leafCount).toBe(forest.leafFragmentIds.length + 3);
	});

	it('computes a hanging-edge 2:1 closure and closes coarser neighbours', () => {
		const forest = buildSquare(1, 2);
		const first = applySplitClosure(forest, [leafAt(forest, 0, 0, 0)!.fragmentId]);
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		// Split the level-1 child next to base tile (1,0); its level-2 children
		// touch a level-0 neighbour, so closure must split that neighbour.
		const child = leafAt(first.forest, 1, 1, 0)!;
		const closure = computeSplitClosure(first.forest, [child.fragmentId]);
		expect(closure.ok).toBe(true);
		if (!closure.ok) return;
		const rightBase = leafAt(first.forest, 0, 1, 0)!;
		expect(closure.closureLeafIds).toContain(rightBase.fragmentId);
		const applied = applySplitClosure(first.forest, [child.fragmentId]);
		expect(applied.ok).toBe(true);
		if (applied.ok) {
			expect(verifySupportBalance(applied.forest).ok).toBe(true);
			expect(totalLeafArea(applied.forest)).toBeCloseTo(4, 12);
			expect(leafAt(applied.forest, 0, 1, 0)).toBeUndefined();
		}
	});

	it('coarsens whole siblings bottom-up unless a required descendant exists', () => {
		const base = buildSquare(1, 1);
		const split = applySplitClosure(base, [base.fragments.find((f) => f.isLeaf)!.fragmentId]);
		expect(split.ok).toBe(true);
		if (!split.ok) return;
		const parent = split.forest.fragments.find((f) => !f.isLeaf)!;
		const coarsened = coarsenWholeSiblings(split.forest);
		expect(coarsened.mergedParentIds).toContain(parent.fragmentId);
		expect(totalLeafArea(coarsened.forest)).toBeCloseTo(1, 12);
		expect(verifySupportBalance(coarsened.forest).ok).toBe(true);
		const protectedResult = coarsenWholeSiblings(split.forest, {
			requiredLeafIds: parent.childIds,
		});
		expect(protectedResult.mergedParentIds).toHaveLength(0);
	});

	it('builds immutable registered support index with one leaf per terminal fragment', () => {
		const forest = buildSquare(0.5, 1);
		const result = createSupportIndex(forest);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const { index } = result;
		expect(isRegisteredSupportIndex(index)).toBe(true);
		expect(index.partitionGeneration).toBe(forest.partitionGeneration);
		expect(index.leafCount).toBe(forest.leafFragmentIds.length);
		const leaves = index.listLeaves();
		for (const leaf of leaves) {
			expect(leaf.measureLeafId).toBe(leaf.cellId);
			expect(leaf.measureLeafId).toBe(leaf.fragmentId);
			expect(index.getLeaf(leaf.measureLeafId)).toEqual(leaf);
		}
		expect(Object.isFrozen(index)).toBe(true);
		expect(Object.isFrozen(leaves)).toBe(true);
	});

	it('refuses overlapping coverage during index admission', () => {
		const result = createSupportForest(context({ basePitchM: 1 }), [
			face('a', 0, rectPolygon(0, 0, 1.5, 1)),
			face('b', 1, rectPolygon(0.5, 0, 2, 1)),
		]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const index = createSupportIndex(result.forest);
		expect(index.ok).toBe(false);
		if (!index.ok) expect(index.reason).toBe('support-index-validation-failed');
	});
});

describe('WS6 adjacency, hanging edges and restriction', () => {
	it('sweeps shared faces exactly once and splits hanging edges at endpoints', () => {
		const forest = buildSquare(1, 2);
		const adjacency = buildSupportAdjacency(forest);
		expect(adjacency.ok).toBe(true);
		// Interior grid lines: 4 shared unit edges (2 vertical + 2 horizontal).
		expect(adjacency.faces).toHaveLength(4);
		for (const faceEntry of adjacency.faces) {
			expect(faceEntry.lengthM).toBeCloseTo(1, 12);
			expect(faceEntry.distanceA).toBeCloseTo(0.5, 12);
			expect(faceEntry.distanceB).toBeCloseTo(0.5, 12);
			expect(symmetricFaceConductance(faceEntry, 0.25, 0.25)).toBeGreaterThan(0);
		}
		// Split the right-hand base tile and check two half-length hanging faces.
		const right = leafAt(forest, 0, 1, 0)!;
		const split = applySplitClosure(forest, [right.fragmentId]);
		expect(split.ok).toBe(true);
		if (!split.ok) return;
		const hanging = buildSupportAdjacency(split.forest);
		expect(hanging.ok).toBe(true);
		const leftId = leafAt(split.forest, 0, 0, 0)!.fragmentId;
		const faces = hanging.faces.filter(
			(entry) => entry.fragmentA === leftId || entry.fragmentB === leftId,
		);
		// Left tile touches base tile (1,1) with length 1 and two right children with 0.5 each.
		expect(faces.filter((entry) => entry.lengthM < 0.75)).toHaveLength(2);
		expect(faces.filter((entry) => entry.lengthM < 0.75).every((entry) => Math.abs(entry.lengthM - 0.5) < 1e-9)).toBe(true);
	});

	it('keeps barrier groups impermeable and refused distances explicit', () => {
		const contextValue = context({ basePitchM: 1 });
		const faces = [
			face('left', 0, rectPolygon(0, 0, 1, 1), { barrierGroup: 'barrier-a' }),
			face('right', 1, rectPolygon(1, 0, 2, 1), { barrierGroup: 'barrier-b' }),
		];
		const forest = createSupportForest(contextValue, faces);
		expect(forest.ok).toBe(true);
		if (!forest.ok) return;
		const adjacency = buildSupportAdjacency(forest.forest);
		expect(adjacency.faces).toHaveLength(0);
		const sameBarrier = createSupportForest(contextValue, [
			face('left', 0, rectPolygon(0, 0, 1, 1), { barrierGroup: 'barrier-a' }),
			face('right', 1, rectPolygon(1, 0, 2, 1), { barrierGroup: 'barrier-a' }),
		]);
		expect(sameBarrier.ok).toBe(true);
		if (sameBarrier.ok) expect(buildSupportAdjacency(sameBarrier.forest).faces).toHaveLength(1);
	});

	it('builds both-margin CSR restriction and product-integrated RHS with separate channels', () => {
		const forest = buildSquare(0.5, 1);
		const patches = [
			{
				patchId: 'p-left',
				polygon: rectPolygon(0, 0, 0.3, 1),
				coveredAreaM2: 0.3,
			},
			{
				patchId: 'p-right',
				polygon: rectPolygon(0.3, 0, 1, 1),
				coveredAreaM2: 0.7,
			},
		];
		const overlap = buildRestrictionOverlap({ forest, patches });
		expect(overlap.ok).toBe(true);
		if (!overlap.ok) return;
		// Row margins: each patch over fragments sums to covered area.
		expect(overlap.csr.rowOffsets).toHaveLength(3);
		const incident: Record<string, number> = {};
		for (const id of overlap.csr.fragmentIds) incident[id] = 2;
		const rhs = integrateRestrictionRhs({
			forest,
			patches,
			overlap,
			sourceIncident: incident,
			response: (patchId) => (patchId === 'p-left' ? 0.25 : 0.75),
		});
		expect(rhs.ok).toBe(true);
		if (!rhs.ok) return;
		const left = rhs.patches.find((entry) => entry.patchId === 'p-left')!;
		const right = rhs.patches.find((entry) => entry.patchId === 'p-right')!;
		expect(left.incidentChannel).toBeCloseTo(2, 12);
		expect(left.exitanceChannel).toBeCloseTo(0.5, 12);
		expect(right.incidentChannel).toBeCloseTo(2, 12);
		expect(right.exitanceChannel).toBeCloseTo(1.5, 12);
	});

	it('integrates spatially varying destination response on exact intersections and fails closed', () => {
		const forest = createSupportForest(context({ basePitchM: 1 }), [
			face('f', 0, rectPolygon(0, 0, 1, 2)),
		]);
		expect(forest.ok).toBe(true);
		if (!forest.ok) return;
		const patches = [
			{ patchId: 'p', polygon: rectPolygon(0, 0, 1, 2), coveredAreaM2: 2 },
		];
		const overlap = buildRestrictionOverlap({ forest: forest.forest, patches });
		expect(overlap.ok).toBe(true);
		if (!overlap.ok) return;
		const incident: Record<string, number> = {};
		for (const id of overlap.csr.fragmentIds) incident[id] = 1;
		const rhs = integrateRestrictionRhs({
			forest: forest.forest,
			patches,
			overlap,
			sourceIncident: incident,
			response: (_patchId, point) => point[1],
		});
		expect(rhs.ok).toBe(true);
		if (rhs.ok) {
			// Mean of y over [0,2] is 1.
			expect(rhs.patches[0]!.exitanceChannel).toBeCloseTo(1, 9);
			expect(rhs.patches[0]!.incidentChannel).toBeCloseTo(1, 12);
		}
		// Wrong covered patch area must fail closed, never renormalize.
		const failing = buildRestrictionOverlap({
			forest: forest.forest,
			patches: [{ patchId: 'bad', polygon: rectPolygon(0, 0, 1, 2), coveredAreaM2: 2.1 }],
		});
		expect(failing.ok).toBe(false);
		if (!failing.ok) expect(failing.reason).toBe('restriction-margin-violation');
		// Excluded terms are separated before margin checking.
		const excluded = buildRestrictionOverlap({
			forest: forest.forest,
			patches,
			excludedFragmentIds: forest.forest.leafFragmentIds,
		});
		expect(excluded.ok).toBe(false); // patch has zero overlap against excluded fragment set
		const explicitZero = buildRestrictionOverlap({
			forest: forest.forest,
			patches: [{ ...patches[0]!, excluded: true }],
			excludedFragmentIds: forest.forest.leafFragmentIds,
		});
		expect(explicitZero.ok).toBe(true);
	});
});

describe('WS6 blind box discovery contrast selector', () => {
	function gaussianStream(
		seed: number,
		side: number,
		count: number,
		sigma: number,
		probability = 1,
	): DiscoveryObservation[] {
		let state = seed >>> 0;
		const uniform = (): number => {
			state = (state * 1664525 + 1013904223) >>> 0;
			return (state + 0.5) / 4294967296;
		};
		const normal = (): number =>
			Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
		const out: DiscoveryObservation[] = [];
		for (let i = 0; i < count; i++) {
			if (uniform() >= probability) continue;
			const u = 2 + sigma * normal();
			const v = 2 + sigma * normal();
			if (u < 0 || u >= side || v < 0 || v >= side) continue;
			out.push({ u, v, weight: 1, rootId: `r${i}` });
		}
		return out;
	}

	it('votes for concentrated independent A/B streams and not for blind or zero streams', () => {
		const side = 4;
		const a = gaussianStream(11, side, 32768, 0.04);
		const b = gaussianStream(29, side, 32768, 0.04);
		const votes = selectDiscoveryVotes({
			sideM: side,
			baseResolution: 32,
			probeLevels: [32, 64, 128, 256],
			streamsA: a,
			streamsB: b,
			rootsA: 32768,
			rootsB: 32768,
		});
		expect(votes.length).toBeGreaterThan(0);
		expect(votes.every((vote) => vote.e > 0 && vote.J > 0 && vote.G > 0)).toBe(true);
		const blind = selectDiscoveryVotes({
			sideM: side,
			baseResolution: 32,
			probeLevels: [32, 64, 128, 256],
			streamsA: [],
			streamsB: [],
			rootsA: 32768,
			rootsB: 32768,
		});
		expect(blind).toHaveLength(0);
		// A blind p=0.00111 first wave yields no votes; an independent retry finds support.
		const sparse = selectDiscoveryVotes({
			sideM: side,
			baseResolution: 32,
			probeLevels: [32, 64, 128, 256],
			streamsA: gaussianStream(101, side, 32768, 0.04, 0.00111),
			streamsB: gaussianStream(103, side, 32768, 0.04, 0.00111),
			rootsA: 32768,
			rootsB: 32768,
		});
		expect(sparse).toHaveLength(0);
		const retry = selectDiscoveryVotes({
			sideM: side,
			baseResolution: 32,
			probeLevels: [32, 64, 128, 256],
			streamsA: gaussianStream(201, side, 32768, 0.04, 0.55),
			streamsB: gaussianStream(203, side, 32768, 0.04, 0.55),
			rootsA: 32768,
			rootsB: 32768,
		});
		expect(retry.length).toBeGreaterThan(0);
	});

	it('applies the exact vote rule thresholds and zero-denominator insufficiency', () => {
		// Strong contrast in child q0 with uniform child fractions and high ESS.
		const strong = evaluateBoxContrast({
			areaM2: 1,
			childFractions: [0.5, 0.5],
			rootsA: 1000,
			rootsB: 1000,
			childSumsA: [80, 20],
			childSumsB: [80, 20],
			rootSquaresA: 100,
			rootSquaresB: 100,
		});
		expect(strong.vote).toBe(true);
		expect(strong.e).toBeCloseTo(100, 12);
		expect(strong.J).toBeCloseTo(0.36, 12);
		expect(strong.e * strong.J).toBeGreaterThanOrEqual(20);
		// Uniform scores: contrast J=0, no vote.
		const uniform = evaluateBoxContrast({
			areaM2: 1,
			childFractions: [0.5, 0.5],
			rootsA: 1000,
			rootsB: 1000,
			childSumsA: [50, 50],
			childSumsB: [50, 50],
			rootSquaresA: 100,
			rootSquaresB: 100,
		});
		expect(uniform.vote).toBe(false);
		expect(uniform.J).toBeCloseTo(0, 12);
		// Weak ESS below 64 rejects even a strong contrast.
		const lowEss = evaluateBoxContrast({
			areaM2: 1,
			childFractions: [0.5, 0.5],
			rootsA: 1000,
			rootsB: 1000,
			childSumsA: [80, 20],
			childSumsB: [80, 20],
			rootSquaresA: 250,
			rootSquaresB: 250,
		});
		expect(lowEss.e).toBeCloseTo(40, 12);
		expect(lowEss.vote).toBe(false);
		// Zero denominator is insufficient evidence, not absence.
		const zero = evaluateBoxContrast({
			areaM2: 1,
			childFractions: [0.5, 0.5],
			rootsA: 1000,
			rootsB: 1000,
			childSumsA: [0, 0],
			childSumsB: [0, 0],
			rootSquaresA: 0,
			rootSquaresB: 0,
		});
		expect(zero.status).toBe('insufficient');
		expect(zero.vote).toBe(false);
	});

	it('pools sub-1/64 child slivers into the nearest positive sibling by q-order', () => {
		const pooled = poolSliverQuadrants(
			[0.001, 0.333, 0.333, 0.333],
			[10, 1, 1, 1],
			[10, 1, 1, 1],
		);
		expect(pooled.pooled).toBe(true);
		expect(pooled.fractions[0]).toBe(0);
		expect(pooled.fractions[1]).toBeCloseTo(0.334, 12);
		expect(pooled.sumsA[1]).toBe(11);
		expect(pooled.sumsB[1]).toBe(11);
		// All fractions below 1/64: keep parent score and flag the concentrated sliver.
		const concentrated = poolSliverQuadrants([0.01, 0.01], [5, 1], [5, 1]);
		expect(concentrated.pooled).toBe(false);
		expect(concentrated.sliverConcentrated).toBe(true);
	});

	it('requests a haloed 4x4 interior clipped to reachable boxes with ancestor max priority', () => {
		const votes = [
			{ level: 32, i: 8, j: 8, areaM2: 1, e: 100, J: 0.5, G: 10, priority: 10 },
		];
		const requests = buildRefinementRequestSet(votes, {
			baseResolution: 32,
			maxLevel: 256,
		});
		const childPitch = 128;
		const strongChildren = requests.filter(
			(entry) =>
				entry.level === childPitch &&
				entry.i >= 4 * 8 - 2 &&
				entry.i < 4 * 8 + 6 &&
				entry.j >= 4 * 8 - 2 &&
				entry.j < 4 * 8 + 6,
		);
		// Interior 4x4 plus halo is clipped to 8x8 minus corners? All indices inside 0..127.
		expect(strongChildren.length).toBe(64);
		expect(strongChildren.every((entry) => Math.abs(entry.priority - 10 / 64) < 1e-12)).toBe(true);
		// Reachable clipping removes unreachable child requests.
		const reachable = buildRefinementRequestSet(votes, {
			baseResolution: 32,
			maxLevel: 256,
			reachableBoxes: [{ level: childPitch, i: 32, j: 32 }],
		});
		expect(reachable.some((entry) => entry.level === childPitch && entry.i === 32 && entry.j === 32)).toBe(true);
		expect(reachable.some((entry) => entry.level === childPitch && entry.i === 33 && entry.j === 32)).toBe(false);
	});
});

describe('WS6 support index resolution and tie rules', () => {
	function resolved(forest: SupportForest, pointChart: Point2, extra = {}) {
		const index = createSupportIndex(forest);
		if (!index.ok) throw new Error(index.message);
		return index.index.resolvePoint({ pointChart, ...extra });
	}

	it('resolves interior points, rejects outside points and refuses stale/context-mismatched queries', () => {
		const forest = buildSquare(0.5, 1);
		const inside = resolved(forest, [0.33, 0.71]);
		expect(inside.ok).toBe(true);
		if (inside.ok) {
			expect(inside.leaf.measureLeafId).toBe(inside.cellId);
		}
		expect(resolved(forest, [1.5, 0.5]).ok).toBe(false);
		expect(resolved(forest, [-0.1, 0.5]).ok).toBe(false);
		expect(resolved(forest, [0.5, 0.5], { expectedPartitionGeneration: 'stale' }).ok).toBe(false);
		expect(resolved(forest, [0.5, 0.5], { occurrencePath: 'other' }).ok).toBe(false);
		expect(resolved(forest, [0.5, 0.5], { pieceId: 'wrong-piece' }).ok).toBe(false);
		expect(resolved(forest, [0.5, 0.5], { triangleIndex: 99 }).ok).toBe(false);
	});

	it('owns shared tile/outer edges with half-open lower-inclusive edges and canonical ties', () => {
		const forest = createSupportForest(context({ basePitchM: 1 }), [
			face('a', 0, rectPolygon(0, 0, 2, 1)),
		]);
		expect(forest.ok).toBe(true);
		if (!forest.ok) return;
		// Interior seam u=1 belongs to the tile to the right (higher index) under
		// half-open resolution; outside seam u=2 (upper end) is excluded.
		const seam = resolved(forest.forest, [1, 0.5]);
		expect(seam.ok).toBe(true);
		if (seam.ok) expect(seam.leaf.i).toBe(1);
		const upperCorner = resolved(forest.forest, [2, 1]);
		expect(upperCorner.ok).toBe(false);
		// Lower corner (0,0) is included (lower-inclusive).
		const lowerCorner = resolved(forest.forest, [0, 0]);
		expect(lowerCorner.ok).toBe(true);
		// Lower boundary midpoint: owned by the strip at y in [0,1).
		const lowerEdge = resolved(forest.forest, [0.5, 0]);
		expect(lowerEdge.ok).toBe(true);
		if (lowerEdge.ok) expect(lowerEdge.leaf.j).toBe(0);
	});

	it('breaks coincident shared-edge ties by canonical piece ID', () => {
		// Two mirrored pieces sharing the same diagonal edge; boundary query on
		// the diagonal resolves deterministically to the smaller canonical piece.
		const forest = createSupportForest(context({ basePitchM: 1 }), [
			face('piece-z', 0, [
				[0, 0],
				[1, 0],
				[0, 1],
			]),
			face('piece-a', 1, [
				[1, 0],
				[1, 1],
				[0, 1],
			]),
		]);
		expect(forest.ok).toBe(true);
		if (!forest.ok) return;
		const diag = resolved(forest.forest, [0.5, 0.5]);
		expect(diag.ok).toBe(true);
		if (diag.ok) {
			expect(diag.leaf.pieces[0]!.pieceId).toBe('piece-a');
			const first = resolved(forest.forest, [0.5, 0.5]);
			if (first.ok) expect(first.leaf.fragmentId).toBe(diag.leaf.fragmentId);
		}
	});

	it('matches exhaustive double-precision point-in-support near seams and mirrored edges', () => {
		const ctx = context({ basePitchM: 0.25, gridMode: 'v1-dyadic' });
		const forestResult = createSupportForest(ctx, [
			face('rect', 0, rectPolygon(0, 0, 1.25, 0.75)),
			face('mirror', 1, [
				[0.25, 0.75],
				[1.25, 0.75],
				[0.75, 1.25],
			]),
		]);
		expect(forestResult.ok).toBe(true);
		if (!forestResult.ok) return;
		const forest = forestResult.forest;
		const indexResult = createSupportIndex(forest);
		expect(indexResult.ok).toBe(true);
		if (!indexResult.ok) return;
		const index = indexResult.index;
		const leaves = index.listLeaves();
		let checked = 0;
		for (let i = 0; i < 51; i++) {
			for (let j = 0; j < 51; j++) {
				const u = -0.1 + (i / 50) * 1.5;
				const v = -0.1 + (j / 50) * 1.5;
				// Closed exhaustive support membership (sampling excludes exact outer
				// upper boundary where the half-open resolver intentionally refuses).
				const inSupport = leaves.some((leaf) =>
					leaf.triangles.some((tri) => {
						const s = (p: Point2, q: Point2, r: Point2) =>
							(q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
						const o1 = s(tri[0], tri[1], [u, v]);
						const o2 = s(tri[1], tri[2], [u, v]);
						const o3 = s(tri[2], tri[0], [u, v]);
						return (o1 >= -1e-12 && o2 >= -1e-12 && o3 >= -1e-12) || (o1 <= 1e-12 && o2 <= 1e-12 && o3 <= 1e-12);
					}),
				);
				const result = index.resolvePoint({ pointChart: [u, v] });
				if (result.ok) {
					checked++;
					const leaf = result.leaf;
					const ownerMatches = leaf.pieces.every((piece) => piece.pieceId === 'rect' || piece.pieceId === 'mirror');
					expect(ownerMatches).toBe(true);
					expect(leaf.triangles.length).toBeGreaterThan(0);
				} else {
					expect(['outside-domain-support']).toContain(result.reason);
				}
				if (!inSupport) expect(result.ok).toBe(false);
			}
		}
		expect(checked).toBeGreaterThan(500);
	});

	it('resolves surface addresses through the same index', () => {
		const forest = buildSquare(0.5, 1);
		const result = createSupportIndex(forest);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const address = {
			identityVersion: 1,
			occurrencePath: 'occ/1',
			meshRevision: 'mesh-1',
			activeRange: 0,
			group: 0,
			triangle: 0,
			side: 'front',
			component: 'comp-1',
			chart: { kind: 's1-chart', chartId: 'chart-1', u: 0.3, v: 0.6 },
			position: [0, 0, 0],
			geometricNormal: [0, 1, 0],
			shadingNormal: [0, 1, 0],
			frame: {
				normal: [0, 1, 0],
				tangent: [1, 0, 0],
				bitangent: [0, 0, -1],
			},
			parity: 1,
			coverageRevision: 'cov-1',
		};
		const resolvedAddress = result.index.resolveSurfaceAddress(address);
		expect(resolvedAddress.ok).toBe(true);
		if (resolvedAddress.ok) expect(resolvedAddress.coverage).not.toBe('interior' as never);
		if (resolvedAddress.ok) expect(resolvedAddress.leaf.measureLeafId).toBeTruthy();
		// Mismatched barycentric chart addresses are refused; a matching index resolves them.
		expect(
			result.index.resolveSurfaceAddress({ ...address, chart: { kind: 'triangle-barycentric', barycentric: [1, 0, 0] } }).ok,
		).toBe(false);
		const triForest = createSupportForest(
			context({
				basePitchM: 1,
				chartId: 'triangle-barycentric:0:0:0',
			}),
			[
				face('tri', 0, [
					[0, 0],
					[1, 0],
					[0, 1],
				], {
					intrinsicFrame: {
						triangle: [
							[0, 0],
							[1, 0],
							[0, 1],
						],
						activeRange: 0,
						group: 0,
						triangleIndex: 0,
					},
				}),
			],
		);
		expect(triForest.ok).toBe(true);
		if (triForest.ok) {
			const triIndex = createSupportIndex(triForest.forest);
			expect(triIndex.ok).toBe(true);
			if (triIndex.ok) {
				const resolvedTriangle = triIndex.index.resolveSurfaceAddress({
					...address,
					triangle: 0,
					chart: { kind: 'triangle-barycentric', barycentric: [0.2, 0.3, 0.5] },
				});
				expect(resolvedTriangle.ok).toBe(true);
				if (resolvedTriangle.ok) expect(resolvedTriangle.leaf.pieces[0]!.pieceId).toBe('tri');
			}
		}
		const aggregated = aggregateSupportLeavesByPiece(result.index);
		expect(aggregated).toHaveLength(1);
		expect(aggregated[0]!.areaM2).toBeCloseTo(1, 12);
		expect(aggregated[0]!.measureLeafIds).toHaveLength(result.index.leafCount);
		const mapped = mapIntrinsicBarycentricToChart(
			{
				triangle: [
					[0, 0],
					[1, 0],
					[0, 1],
				],
				activeRange: 2,
				group: 3,
				triangleIndex: 4,
			},
			[0.25, 0.5, 0.25],
		);
		expect(mapped.ok).toBe(true);
		if (mapped.ok) {
			expect(mapped.pointChart[0]).toBeCloseTo(0.5, 12);
			expect(mapped.pointChart[1]).toBeCloseTo(0.25, 12);
			expect(mapped.activeRange).toBe(2);
			expect(mapped.group).toBe(3);
			expect(mapped.triangleIndex).toBe(4);
		}
	});
});
