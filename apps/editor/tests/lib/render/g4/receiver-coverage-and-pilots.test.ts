import { describe, expect, it } from 'vitest';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { pointOn, prepareGatherCell } from '$lib/render/g4/receiver-gather';
import {
	clipPolygonToRect,
	intersectPolygonWithRectArea,
	intersectPolygonsArea,
	polygonArea,
	polygonContainsPointHalfOpen,
	polygonSignedArea,
	sharedBoundaryFragments,
	sharedBoundaryLength,
	triangulatePolygon,
} from '$lib/render/g4/chart-geometry';
import {
	createReceiverMesh,
	createReceiverMeshFromDomain,
	receiverCellCoverageInfo,
	refineReceiverMesh,
	receiverMeshLeaves,
	receiverMeshTotalCoveredArea,
	receiverLeafChartKey,
} from '$lib/render/g4/receiver-coverage';
import {
	allocateDiscoveryPilot,
	accumulateDiscoveryPilot,
	detectRefinementCandidates,
	validatePilotIndependence,
	validatePilotObservationSupport,
	type PilotObservation,
	type RefinementPilotCandidateInput,
} from '$lib/render/g4/receiver-pilots';
import { allocateBoundedRefinement } from '$lib/render/g4/receiver-refinement';
import { finiteVolumeGraphFromReceiverMesh } from '$lib/render/g4/receiver-reconstruction';
import {
	bandwidthRadiusMapForRoots,
	createDefaultBandwidthPlan,
	evaluateBandwidthSchedule,
	selectAdaptiveBandwidths,
} from '$lib/render/g4/receiver-bandwidth';
import {
	diskCapArea,
	evaluateClippedPointwiseGather,
	evaluateFinalBandwidthKde,
	progressiveSupportArea,
	rescaleSupportChange,
	runProgressiveKde,
	uniformHalfPlaneSupportArea,
	type ClippedGatherSample,
} from '$lib/render/g4/receiver-controls';
import { makeSnapshot, makeWorkedExampleDomain } from './g4-fixtures';
import { makeGridMesh, makeReceiverLeaf } from './receiver-test-helpers';

describe('G4 Stage 2b B1/B3/B5: chart geometry, receiver coverage, seams and components', () => {
	it('conserves actual covered world areas, components and chart boundaries on the worked domain', () => {
		const domain = makeWorkedExampleDomain(makeSnapshot());
		const result = createReceiverMeshFromDomain(domain);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const mesh = result.mesh;
		const leaves = receiverMeshLeaves(mesh);
		expect(leaves.map((cell) => [cell.cellId, cell.coveredAreaM2])).toEqual([
			['leaf-1', 1],
			['leaf-2', 3],
			['leaf-3', 2],
		]);
		expect(receiverMeshTotalCoveredArea(mesh)).toBeCloseTo(6, 12);
		expect(mesh.areaErrorM2).toBe(0);
		expect(mesh.components).toHaveLength(2);
		expect(mesh.components.map((component) => component.cellIds)).toEqual([
			['leaf-1', 'leaf-2'],
			['leaf-3'],
		]);
		expect(mesh.faceLinks).toHaveLength(1);
		expect([mesh.faceLinks[0]!.cellA, mesh.faceLinks[0]!.cellB]).toEqual(['leaf-1', 'leaf-2']);
		expect(mesh.faceLinks[0]!.sharedEdgeLengthM).toBeCloseTo((Math.sqrt(1) + Math.sqrt(3)) / 2, 12);
		expect(mesh.faceLinks[0]!.acrossProvedSeam).toBe(false);
		expect(mesh.faceLinks[0]!.fragments).toHaveLength(1);
		const leaf3 = leaves.find((cell) => cell.cellId === 'leaf-3')!;
		expect(leaf3.boundary).toBe(true);
		expect(mesh.excludedLeafIds).toEqual([]);
	});

	it('clips irregular coverage masks to concave footprints and conserves covered area under refinement', () => {
		// Triangle footprint area 1 chart m² * scale 2 = 2 m². Two disjoint masks cover 0.75 chart m² = 1.5 m².
		const masks = [
			[
				[0, 0],
				[1, 0],
				[1, 1],
				[0, 1],
			],
			[
				[1, 0],
				[2, 0],
				[2, 0.5],
				[1, 0.5],
			],
		] as const;
		const built = createReceiverMesh({
			partitionGeneration: 'part-tri',
			coverageRevision: 'cov-tri',
			contactRevision: 'contact-tri',
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'tri',
						bounds: { uMin: 0, uMax: 2, vMin: 0, vMax: 1 },
						geometricAreaM2: 2,
						coveredAreaM2: 1.5,
					}),
					chartAreaScaleM2: 2,
					polygon: [
						[0, 0],
						[2, 0],
						[2, 1],
					],
					coveragePolygons: masks,
				},
			],
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		const leaf = receiverMeshLeaves(built.mesh)[0]!;
		expect(leaf.coveredAreaM2).toBeCloseTo(1.5, 12);
		expect(leaf.geometricAreaM2).toBeCloseTo(2, 12);
		expect(leaf.coverageErrorM2).toBe(0);
		expect(leaf.coverageMethod).toBe('exact-clip');
		const info = receiverCellCoverageInfo(built.mesh, 'tri');
		expect(info?.coveragePolygons).toHaveLength(2);
		expect(info?.coverageFraction).toBeCloseTo(0.75, 12);

		const refined = refineReceiverMesh(built.mesh, [{ cellId: 'tri', mode: 'quad' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		expect(refined.splitCellIds).toEqual(['tri']);
		expect(receiverMeshTotalCoveredArea(refined.mesh)).toBeCloseTo(1.5, 12);
		expect(refined.mesh.areaErrorM2).toBe(0);
		const childIds = receiverMeshLeaves(refined.mesh).map((cell) => cell.cellId);
		expect(childIds).toEqual(['tri:q0', 'tri:q1']);
		expect(refined.mesh.cells.find((cell) => cell.cellId === 'tri')?.isLeaf).toBe(false);
	});

	it('reconciles bounded quadrature intervals without double-counting area error under refinement', () => {
		const classify = (rect: { uMin: number; uMax: number }) =>
			rect.uMin >= 0.6 ? 'inside' : rect.uMax <= 0.4 ? 'outside' : 'mixed';
		const built = createReceiverMesh({
			partitionGeneration: 'part-quad',
			coverageRevision: 'cov-quad',
			contactRevision: 'contact-quad',
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'q',
						geometricAreaM2: 1,
						coveredAreaM2: 0.5,
					}),
					boundedQuadrature: { classify, maxDepth: 0 },
				},
			],
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		const leaf = receiverMeshLeaves(built.mesh)[0]!;
		expect(leaf.coverageMethod).toBe('bounded-quadrature');
		expect(leaf.coveredAreaM2).toBeCloseTo(0.5, 12);
		expect(leaf.coverageErrorM2).toBeCloseTo(0.5, 12);
		expect(built.mesh.areaErrorM2).toBeCloseTo(0.5, 12);

		const refined = refineReceiverMesh(built.mesh, [{ cellId: 'q', mode: 'quad' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		const children = receiverMeshLeaves(refined.mesh);
		expect(children).toHaveLength(4);
		expect(receiverMeshTotalCoveredArea(refined.mesh)).toBeCloseTo(0.5, 12);
		expect(refined.mesh.areaErrorM2).toBeCloseTo(0.5, 12);

		const deeper = createReceiverMesh({
			partitionGeneration: 'part-quad2',
			coverageRevision: 'cov-quad2',
			contactRevision: 'contact-quad2',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'q2', coveredAreaM2: 0.5 }),
					boundedQuadrature: { classify, maxDepth: 2 },
				},
			],
		});
		expect(deeper.ok).toBe(true);
		if (deeper.ok) {
			const deepLeaf = receiverMeshLeaves(deeper.mesh)[0]!;
			expect(deepLeaf.coveredAreaM2).toBeCloseTo(0.5, 12);
			expect(deepLeaf.coverageErrorM2).toBeCloseTo(0.25, 12);
			expect(deepLeaf.coveredAreaM2 - deepLeaf.coverageErrorM2).toBeLessThanOrEqual(0.5);
			expect(deepLeaf.coveredAreaM2 + deepLeaf.coverageErrorM2).toBeGreaterThanOrEqual(0.5);
		}
	});

	it('gathers light only at points of a cell that are surface', () => {
		const classify = (rect: { uMin: number; uMax: number }) =>
			rect.uMin >= 0.5 ? 'inside' : rect.uMax <= 0.5 ? 'outside' : 'mixed';
		const built = createReceiverMesh({
			partitionGeneration: 'part-gather',
			coverageRevision: 'cov-gather',
			contactRevision: 'contact-gather',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'hole', geometricAreaM2: 1, coveredAreaM2: 0.5 }),
					boundedQuadrature: { classify, maxDepth: 3 },
				},
				{
					leaf: makeReceiverLeaf({ leafId: 'edge', geometricAreaM2: 1, coveredAreaM2: 0.5 }),
					coveragePolygons: [
						[
							[0, 0],
							[1, 0],
							[0, 1],
						],
					],
				},
				{ leaf: makeReceiverLeaf({ leafId: 'whole', geometricAreaM2: 1, coveredAreaM2: 1 }) },
			],
		});
		if (!built.ok) throw new Error(built.message);
		const frame = { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 0, 1], normal: [0, 1, 0] };
		const inside = {
			hole: ([u]: Vec3) => u >= 0.5,
			edge: ([u, , v]: Vec3) => u + v <= 1 + 1e-12,
			whole: () => true,
		};
		for (const leaf of receiverMeshLeaves(built.mesh)) {
			const cell = prepareGatherCell(built.mesh, leaf, { frame } as never);
			expect(cell.cumulativeArea.at(-1)).toBeCloseTo(leaf.coveredAreaM2, 12);
			let middle = 0;
			for (let k = 0; k < 400; k++) {
				const { position } = pointOn(cell, (k + 0.5) / 400, ((k * 7) % 400) / 400, (k % 20) / 20);
				expect(inside[leaf.cellId as keyof typeof inside](position)).toBe(true);
				middle += position[0] / 400;
			}
			const expected = { hole: 0.75, edge: 1 / 3, whole: 0.5 };
			expect(middle).toBeCloseTo(expected[leaf.cellId as keyof typeof expected], 1);
		}
	});

	it('rejects overlapping coverage masks, area disagreement and non-rectangular quadrature footprints', () => {
		const duplicateMask = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'x' }),
					coveragePolygons: [
						[
							[0, 0],
							[1, 0],
							[1, 1],
							[0, 1],
						],
						[
							[0, 0],
							[1, 0],
							[1, 1],
							[0, 1],
						],
					],
				},
			],
		});
		expect(duplicateMask.ok).toBe(false);
		if (!duplicateMask.ok) expect(duplicateMask.reason).toBe('overlapping-coverage-polygons');

		const disagree = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [{ leaf: makeReceiverLeaf({ leafId: 'x', coveredAreaM2: 0.25 }) }],
		});
		expect(disagree.ok).toBe(false);
		if (!disagree.ok) expect(disagree.reason).toBe('coverage-area-disagreement');

		const nonRect = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'x' }),
					polygon: [
						[0, 0],
						[1, 0],
						[0.5, 1],
					],
					boundedQuadrature: { classify: () => 'mixed', maxDepth: 1 },
				},
			],
		});
		expect(nonRect.ok).toBe(false);
		if (!nonRect.ok) expect(nonRect.reason).toBe('quadrature-requires-rectangular-footprint');

		const selfIntersectingCell = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'bowtie' }),
					polygon: [
						[0, 0],
						[1, 1],
						[1, 0],
						[0, 1],
					],
				},
			],
		});
		expect(selfIntersectingCell.ok).toBe(false);
		if (!selfIntersectingCell.ok) expect(selfIntersectingCell.reason).toBe('invalid-cell-polygon');

		const selfIntersectingMask = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'mask' }),
					coveragePolygons: [
						[
							[0, 0],
							[1, 1],
							[1, 0],
							[0, 1],
						],
					],
				},
			],
		});
		expect(selfIntersectingMask.ok).toBe(false);
		if (!selfIntersectingMask.ok) expect(selfIntersectingMask.reason).toBe('invalid-coverage-polygon');
	});

	it('enforces proved seams, ownership, barrier groups and 2:1 closure with hanging subfaces', () => {
		const leafA = makeReceiverLeaf({
			leafId: 'a',
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			chartId: 'chart-a',
		});
		const leafB = makeReceiverLeaf({
			leafId: 'b',
			bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
			chartId: 'chart-b',
		});
		const chartA = receiverLeafChartKey(leafA);
		const chartB = receiverLeafChartKey(leafB);
		expect(chartA).not.toBe(chartB);
		const base = (provedSeams?: readonly { chartKeyA: string; chartKeyB: string; continuousSupport: true; frameTransport: 'identity' }[], barrierB?: string) =>
			createReceiverMesh({
				partitionGeneration: 'p',
				coverageRevision: 'c',
				contactRevision: 'k',
				cells: [
					{ leaf: leafA },
					{ leaf: leafB, ...(barrierB ? { barrierGroup: barrierB } : {}) },
				],
				...(provedSeams ? { provedSeams } : {}),
			});
		const unproved = base();
		expect(unproved.ok).toBe(true);
		if (unproved.ok) {
			expect(unproved.mesh.faceLinks).toHaveLength(0);
			expect(unproved.mesh.components).toHaveLength(2);
		}
		const barrier = base(
			[{ chartKeyA: chartA, chartKeyB: chartB, continuousSupport: true, frameTransport: 'identity' }],
			'wall',
		);
		expect(barrier.ok).toBe(true);
		if (barrier.ok) expect(barrier.mesh.faceLinks).toHaveLength(0);
		const proved = base([
			{ chartKeyA: chartA, chartKeyB: chartB, continuousSupport: true, frameTransport: 'identity' },
		]);
		expect(proved.ok).toBe(true);
		if (!proved.ok) return;
		expect(proved.mesh.faceLinks).toHaveLength(1);
		expect(proved.mesh.faceLinks[0]!.acrossProvedSeam).toBe(true);
		expect(proved.mesh.faceLinks[0]!.sharedEdgeLengthM).toBeCloseTo(1, 12);
		expect(proved.mesh.components).toHaveLength(1);
		expect(proved.mesh.components[0]!.chartKeys).toEqual([chartA, chartB]);

		const refined = refineReceiverMesh(proved.mesh, [{ cellId: 'a', mode: 'quad' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		expect(refined.closureCellIds).toEqual([]);
		// Four sibling faces inside chart A plus two proved seam faces to coarse cell b.
		expect(refined.mesh.faceLinks).toHaveLength(6);
		const seamLinks = refined.mesh.faceLinks.filter((link) => link.acrossProvedSeam);
		expect(seamLinks).toHaveLength(2);
		for (const link of seamLinks) {
			expect(link.sharedEdgeLengthM).toBeCloseTo(0.5, 12);
			expect(link.cellA === 'b' || link.cellB === 'b').toBe(true);
		}
		expect(seamLinks.map((link) => (link.cellA === 'b' ? link.cellB : link.cellA))).toEqual([
			'a:q1',
			'a:q3',
		]);
		expect(refined.mesh.neighbors['b']).toEqual(['a:q1', 'a:q3']);
		expect(refined.mesh.maxDepth).toBe(1);
		// Refining a depth-1 child next to the coarse depth-0 cell must close the coarse neighbor.
		const nearNeighbor = refineReceiverMesh(refined.mesh, [{ cellId: 'a:q1', mode: 'quad' }]);
		expect(nearNeighbor.ok).toBe(true);
		if (nearNeighbor.ok) {
			expect(nearNeighbor.closureCellIds).toContain('b');
			expect(nearNeighbor.splitCellIds).toEqual(['a:q1', 'b']);
			expect(receiverMeshTotalCoveredArea(nearNeighbor.mesh)).toBeCloseTo(2, 12);
			expect(nearNeighbor.mesh.maxDepth).toBe(2);
		}

		const invalidSeams = base([
			{ chartKeyA: chartA, chartKeyB: 'chart-z', continuousSupport: false as unknown as true, frameTransport: 'identity' },
		]);
		expect(invalidSeams.ok).toBe(false);
		if (!invalidSeams.ok) expect(invalidSeams.reason).toBe('invalid-proved-seams');
		const sameChart = base([
			{ chartKeyA: chartA, chartKeyB: chartA, continuousSupport: true, frameTransport: 'identity' },
		]);
		expect(sameChart.ok).toBe(false);
		const unsupportedParity = base([
			{
				chartKeyA: chartA,
				chartKeyB: chartB,
				continuousSupport: true,
				frameTransport: 'orthonormal-parity-preserving' as unknown as 'identity',
			},
		]);
		expect(unsupportedParity.ok).toBe(false);
		if (!unsupportedParity.ok) expect(unsupportedParity.reason).toBe('invalid-proved-seams');
		const scaledLeafB = makeReceiverLeaf({
			leafId: 'b',
			bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
			geometricAreaM2: 2,
			coveredAreaM2: 2,
			chartId: 'chart-b',
		});
		const scaleMismatch = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [
				{ leaf: leafA, chartAreaScaleM2: 1 },
				{ leaf: scaledLeafB, chartAreaScaleM2: 2 },
			],
			provedSeams: [
				{ chartKeyA: chartA, chartKeyB: chartB, continuousSupport: true, frameTransport: 'identity' },
			],
		});
		expect(scaleMismatch.ok).toBe(true);
		if (scaleMismatch.ok) {
			expect(scaleMismatch.mesh.faceLinks).toHaveLength(0);
			expect(scaleMismatch.mesh.components).toHaveLength(2);
		}
		// Mirrored/overlapping charts in the same coordinates are not an identity seam.
		const overlapLeafA = makeReceiverLeaf({
			leafId: 'oa',
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			chartId: 'chart-oa',
		});
		const overlapLeafB = makeReceiverLeaf({
			leafId: 'ob',
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			chartId: 'chart-ob',
		});
		const overlappingSeam = createReceiverMesh({
			partitionGeneration: 'p2',
			coverageRevision: 'c2',
			contactRevision: 'k2',
			cells: [{ leaf: overlapLeafA }, { leaf: overlapLeafB }],
			provedSeams: [
				{
					chartKeyA: receiverLeafChartKey(overlapLeafA),
					chartKeyB: receiverLeafChartKey(overlapLeafB),
					continuousSupport: true,
					frameTransport: 'identity',
				},
			],
		});
		expect(overlappingSeam.ok).toBe(true);
		if (overlappingSeam.ok) {
			expect(overlappingSeam.mesh.faceLinks).toHaveLength(0);
			expect(overlappingSeam.mesh.components).toHaveLength(2);
		}
	});

	it('rejects refinement requests over depth, live-cell and work limits', () => {
		const mesh = makeGridMesh({ nx: 4, ny: 4 });
		const limited = refineReceiverMesh(mesh, [{ cellId: 'c-000-000', mode: 'quad' }], {
			maxLiveCells: 18,
		});
		expect(limited.ok).toBe(true);
		if (limited.ok) {
			expect(limited.splitCellIds).toEqual([]);
			expect(limited.rejected[0]?.reason).toBe('max-live-cells');
		}
		const depthLimited = refineReceiverMesh(mesh, [{ cellId: 'c-000-000', mode: 'quad' }], {
			maxDepth: 0,
		});
		expect(depthLimited.ok).toBe(true);
		if (depthLimited.ok) expect(depthLimited.rejected[0]?.reason).toBe('max-depth');
		const workLimited = refineReceiverMesh(mesh, [{ cellId: 'c-000-000', mode: 'quad' }], {
			maxWork: 0,
		});
		expect(workLimited.ok).toBe(true);
		if (workLimited.ok) expect(workLimited.rejected[0]?.reason).toBe('max-work');
	});

	it('handles concave triangulation, clipping and shared boundary maps for irregular patches', () => {
		const lShape = [
			[0, 0],
			[2, 0],
			[2, 1],
			[1, 1],
			[1, 2],
			[0, 2],
		] as const;
		expect(polygonArea(lShape)).toBeCloseTo(3, 12);
		expect(polygonSignedArea([...lShape].reverse())).toBeCloseTo(-3, 12);
		const triangles = triangulatePolygon(lShape);
		expect(triangles.length).toBeGreaterThanOrEqual(2);
		const triangleArea = triangles.reduce((sum, tri) => sum + polygonArea(tri), 0);
		expect(triangleArea).toBeCloseTo(3, 10);
		expect(
			intersectPolygonWithRectArea(lShape, { uMin: 0.5, uMax: 1.5, vMin: 0.5, vMax: 1.5 }),
		).toBeCloseTo(0.75, 10);
		expect(
			intersectPolygonsArea(lShape, [
				[0.5, 0.5],
				[1.5, 0.5],
				[1.5, 0.75],
				[0.5, 0.75],
			]),
		).toBeCloseTo(0.25, 10);
		const squareA = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1],
		] as const;
		const squareB = [
			[1, 0],
			[2, 0],
			[2, 1],
			[1, 1],
		] as const;
		expect(sharedBoundaryLength(squareA, squareB)).toBeCloseTo(1, 12);
		expect(sharedBoundaryFragments(squareA, squareB)).toHaveLength(1);
		expect(polygonContainsPointHalfOpen(squareA, [0.5, 0.5])).toBe(true);
		expect(polygonContainsPointHalfOpen(squareA, [1, 0.5])).toBe(false);
		const clipped = clipPolygonToRect(lShape, { uMin: 0.5, uMax: 2, vMin: 0, vMax: 1.5 });
		expect(polygonArea(clipped)).toBeCloseTo(1.75, 10);
		expect(() =>
			triangulatePolygon([
				[0, 0],
				[1, 1],
				[1, 0],
				[0, 1],
			]),
		).toThrow();
	});

	it('applies a consistent half-open rule on shared edges and strips hanging collinear vertices', () => {
		const square = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1],
		] as const;
		expect(polygonContainsPointHalfOpen(square, [0.5, 0.5])).toBe(true);
		expect(polygonContainsPointHalfOpen(square, [0.5, 0])).toBe(true);
		expect(polygonContainsPointHalfOpen(square, [0, 0.5])).toBe(true);
		expect(polygonContainsPointHalfOpen(square, [0.5, 1])).toBe(false);
		expect(polygonContainsPointHalfOpen(square, [1, 0.5])).toBe(false);
		expect(polygonContainsPointHalfOpen(square, [0, 0])).toBe(true);
		expect(polygonContainsPointHalfOpen(square, [1, 0])).toBe(false);
		expect(polygonContainsPointHalfOpen(square, [0, 1])).toBe(false);
		expect(polygonContainsPointHalfOpen(square, [1, 1])).toBe(false);
		const clockwise = [...square].reverse();
		expect(polygonContainsPointHalfOpen(clockwise, [0.5, 0.5])).toBe(true);
		expect(polygonContainsPointHalfOpen(clockwise, [0.5, 0])).toBe(true);
		expect(polygonContainsPointHalfOpen(clockwise, [0, 0.5])).toBe(true);
		expect(polygonContainsPointHalfOpen(clockwise, [0.5, 1])).toBe(false);
		expect(polygonContainsPointHalfOpen(clockwise, [1, 0.5])).toBe(false);
		expect(polygonContainsPointHalfOpen(clockwise, [0, 0])).toBe(true);
		expect(polygonContainsPointHalfOpen(clockwise, [0, 1])).toBe(false);

		const concave = [
			[0, 0],
			[2, 0],
			[2, 1],
			[1, 1],
			[1, 2],
			[0, 2],
		] as const;
		expect(polygonContainsPointHalfOpen(concave, [0.5, 1.5])).toBe(true);
		expect(polygonContainsPointHalfOpen(concave, [1.5, 0.5])).toBe(true);
		expect(polygonContainsPointHalfOpen(concave, [1.5, 1.5])).toBe(false);
		expect(polygonContainsPointHalfOpen(concave, [1, 1])).toBe(false);
		expect(polygonContainsPointHalfOpen(concave, [1.5, 1])).toBe(false);
		expect(polygonContainsPointHalfOpen(concave, [1, 1.5])).toBe(false);

		const triA = [
			[0, 0],
			[1, 0],
			[1, 1],
		] as const;
		const triB = [
			[0, 0],
			[1, 1],
			[0, 1],
		] as const;
		for (const t of [0.25, 0.5, 0.75]) {
			const point: [number, number] = [t, t];
			const inA = polygonContainsPointHalfOpen(triA, point);
			const inB = polygonContainsPointHalfOpen(triB, point);
			expect(Number(inA) + Number(inB)).toBe(1);
		}
		expect(polygonContainsPointHalfOpen(triA, [0.75, 0.25])).toBe(true);
		expect(polygonContainsPointHalfOpen(triB, [0.25, 0.75])).toBe(true);

		const squareWithMidpoint = [
			[0, 0],
			[0.5, 0],
			[1, 0],
			[1, 1],
			[0, 1],
		] as const;
		const triangles = triangulatePolygon(squareWithMidpoint);
		expect(triangles.length).toBeGreaterThanOrEqual(2);
		expect(triangles.reduce((sum, triangle) => sum + polygonArea(triangle), 0)).toBeCloseTo(1, 10);
	});
});

describe('G4 Stage 2b B1/B4/B6/B8: independent pilots, noise controls and bounded allocation', () => {
	it('validates pilot independence and allocates discovery roots deterministically with remote quota', () => {
		const estimation = {
			measurementEpoch: 'm-est',
			designEpoch: 'd-est',
			randomizationIds: ['r-est'],
		};
		const pilots = [
			{ purpose: 'discovery' as const, sourceId: 'A', measurementEpoch: 'm-p1', designEpoch: 'd-p1', randomizationId: 'r-p1' },
			{ purpose: 'split-a' as const, sourceId: 'A', measurementEpoch: 'm-p2', designEpoch: 'd-p2', randomizationId: 'r-p2' },
			{ purpose: 'split-b' as const, sourceId: 'A', measurementEpoch: 'm-p3', designEpoch: 'd-p3', randomizationId: 'r-p3' },
		];
		expect(validatePilotIndependence(pilots, estimation)).toEqual({ ok: true, issues: [] });
		const shared = validatePilotIndependence(
			[
				{ ...pilots[0]!, measurementEpoch: 'm-est' },
				{ ...pilots[1]!, randomizationId: 'r-est' },
			],
			estimation,
		);
		expect(shared.ok).toBe(false);
		expect(shared.issues.map((issue) => issue.code).sort()).toEqual([
			'shared-measurement-epoch',
			'shared-randomization',
		]);
		// Repeated refinement epochs need fresh pilots independent of every estimate carried forward.
		const secondEstimation = {
			measurementEpoch: 'm-est-2',
			designEpoch: 'd-est-2',
			randomizationIds: ['r-est-2'],
		};
		const freshEpochPilots = [
			{ purpose: 'discovery' as const, sourceId: 'A', measurementEpoch: 'm-p4', designEpoch: 'd-p4', randomizationId: 'r-p4' },
			{ purpose: 'split-a' as const, sourceId: 'A', measurementEpoch: 'm-p5', designEpoch: 'd-p5', randomizationId: 'r-p5' },
		];
		expect(validatePilotIndependence(freshEpochPilots, secondEstimation)).toEqual({ ok: true, issues: [] });
		const reusedEpoch = validatePilotIndependence(
			[
				...freshEpochPilots,
				{ ...pilots[0]!, measurementEpoch: 'm-est-2', randomizationId: 'r-est-2' },
			],
			secondEstimation,
		);
		expect(reusedEpoch.ok).toBe(false);
		expect(reusedEpoch.issues.map((issue) => issue.code).sort()).toContain('shared-measurement-epoch');
		expect(reusedEpoch.issues.map((issue) => issue.code).sort()).toContain('shared-randomization');
		const allocation = allocateDiscoveryPilot(
			[
				{ domainKey: 'dom-b', areaM2: 3, remote: true, minimumRoots: 3 },
				{ domainKey: 'dom-a', areaM2: 1, minimumRoots: 2 },
				{ domainKey: 'dom-c', areaM2: 1, remote: true },
			],
			{ totalRoots: 100, remoteQuotaFraction: 0.2 },
		);
		expect(allocation.ok).toBe(true);
		if (!allocation.ok) return;
		expect(allocation.totalRoots).toBe(100);
		expect(allocation.purpose).toBe('discovery');
		expect(allocation.fullSupportEmission).toBe(true);
		expect(allocation.domains.map((entry) => entry.domainKey)).toEqual(['dom-a', 'dom-b', 'dom-c']);
		expect(allocation.domains.reduce((sum, entry) => sum + entry.roots, 0)).toBe(100);
		expect(allocation.remoteQuotaRoots).toBe(20);
		expect(allocation.remoteReservedRoots).toBeGreaterThanOrEqual(20);
		expect(allocation.domains.every((entry) => entry.fullSupport)).toBe(true);
		const reversed = allocateDiscoveryPilot(
			[
				{ domainKey: 'dom-c', areaM2: 1, remote: true },
				{ domainKey: 'dom-a', areaM2: 1, minimumRoots: 2 },
				{ domainKey: 'dom-b', areaM2: 3, remote: true, minimumRoots: 3 },
			],
			{ totalRoots: 100, remoteQuotaFraction: 0.2 },
		);
		expect(reversed).toEqual(allocation);
		expect(
			allocateDiscoveryPilot([{ domainKey: 'x', areaM2: 1, minimumRoots: 5 }], { totalRoots: 4 }).ok,
		).toBe(false);
	});

	it('probes off-centre subcell concentrations independently of the coarse leaf mean', () => {
		const cell = {
			cellId: 'c',
			coveredAreaM2: 2,
			bounds: { uMin: 0, uMax: 2, vMin: 0, vMax: 1 },
			centroidChart: [1, 0.5] as const,
			chartAreaScaleM2: 1,
		};
		const spot: PilotObservation[] = Array.from({ length: 24 }, (_, index) => ({
			cellId: 'c',
			pointChart: [0.08 + 0.002 * (index % 4), 0.08 + 0.002 * Math.floor(index / 4)],
			weight: 1,
			rootId: `spot-${index}`,
		}));
		const summary = accumulateDiscoveryPilot([cell], spot, { probeDivisions: 4 });
		const entry = summary.cells[0]!;
		expect(entry.incidence).toBe('focused');
		expect(entry.occupiedProbeBins).toBe(1);
		expect(entry.peakBinFraction).toBe(1);
		expect(entry.concentrationIndex).toBeGreaterThan(0.9);
		expect(entry.firstMomentLocalM[0]).toBeLessThan(-0.8);
		expect(entry.firstMomentLocalM[1]).toBeLessThan(-0.3);
		expect(entry.secondMomentLocalM2.trace).toBeLessThan(0.02);
		expect(summary.totalMass).toBeCloseTo(24, 12);
		expect(summary.totalRoots).toBe(24);

		const uniform: PilotObservation[] = [];
		for (let i = 0; i < 4; i++)
			for (let j = 0; j < 4; j++)
				uniform.push({
					cellId: 'c',
					pointChart: [0.25 + 0.5 * i, 0.125 + 0.25 * j],
					weight: 1,
					rootId: `u-${i}-${j}`,
				});
		const smooth = accumulateDiscoveryPilot([cell], uniform).cells[0]!;
		expect(smooth.incidence).toBe('rough');
		expect(smooth.occupiedProbeBins).toBe(16);
		expect(smooth.peakBinFraction).toBeLessThan(0.1);
		expect(smooth.concentrationIndex).toBeLessThan(0.1);
		expect(smooth.firstMomentLocalM[0]).toBeCloseTo(0, 12);
		const empty = accumulateDiscoveryPilot([cell], []).cells[0]!;
		expect(empty.incidence).toBe('sparse');
		expect(empty.roots).toBe(0);
	});

	it('rejects pilot observations outside owning cell support and excludes invalid roots from counts', () => {
		const cell = {
			cellId: 'c',
			coveredAreaM2: 2,
			bounds: { uMin: 0, uMax: 2, vMin: 0, vMax: 1 },
			centroidChart: [1, 0.5] as const,
			chartAreaScaleM2: 1,
		};
		const observations = [
			{ cellId: 'c', pointChart: [0.5, 0.5] as const, weight: 1, rootId: 'ok' },
			{ cellId: 'c', pointChart: [2.5, 0.5] as const, weight: 1, rootId: 'outside' },
			{ cellId: 'c', pointChart: [0.5, 0.5] as const, weight: 0, rootId: 'zero' },
			{ cellId: 'c', pointChart: [Number.NaN, 0.5] as const, weight: 1, rootId: 'nan' },
			{ cellId: 'missing', pointChart: [0.5, 0.5] as const, weight: 1, rootId: 'unknown' },
			null as never,
		];
		const summary = accumulateDiscoveryPilot([cell], observations, { probeDivisions: 4 });
		expect(summary.totalRoots).toBe(1);
		expect(summary.totalMass).toBe(1);
		expect(summary.rejectedObservations).toBe(5);
		expect(summary.occupiedProbeBins).toBe(1);
		expect(summary.cells[0]!.occupiedProbeBins).toBe(1);
		expect(summary.cells[0]!.roots).toBe(1);
		const issues = validatePilotObservationSupport(observations, [cell]);
		expect(issues).toHaveLength(5);
		expect(issues.map((entry) => entry.code)).toEqual([
			'outside-pilot-cell-support',
			'invalid-pilot-weight',
			'invalid-pilot-point',
			'unknown-pilot-cell',
			'invalid-pilot-observation',
		]);
	});

	it('rejects pilot observations outside masked coverage polygons', () => {
		const cell = {
			cellId: 'm',
			coveredAreaM2: 1,
			bounds: { uMin: 0, uMax: 2, vMin: 0, vMax: 1 },
			centroidChart: [1, 0.5] as const,
			chartAreaScaleM2: 1,
			coveragePolygons: [[[0, 0], [1, 0], [1, 1], [0, 1]] as const],
		};
		const observations = [
			{ cellId: 'm', pointChart: [0.5, 0.5] as const, weight: 1, rootId: 'inside' },
			{ cellId: 'm', pointChart: [1.5, 0.5] as const, weight: 1, rootId: 'masked' },
		];
		const summary = accumulateDiscoveryPilot([cell], observations, { probeDivisions: 4 });
		expect(summary.totalRoots).toBe(1);
		expect(summary.rejectedObservations).toBe(1);
		const issues = validatePilotObservationSupport(observations, [cell]);
		expect(issues.map((entry) => entry.code)).toEqual(['outside-pilot-cell-support']);
	});

	const baseGridPoint = (i: number, j: number): [number, number] => [
		-0.4 + 0.4 * i,
		-0.4 + 0.4 * j,
	];
	const makeChild = (
		cellId: string,
		i: number,
		j: number,
		density: number,
		variance: number,
	) => ({
		cellId,
		areaM2: 1 / 9,
		estimate: { density, variance, roots: 20 },
		covarianceWithParent: 0,
		metricPoint: baseGridPoint(i, j),
	});
	const quadraticChildren = (
		prefix: string,
		hxx: number,
		hxy: number,
		hyy: number,
		variance = 1e-4,
	) => {
		const out = [];
		for (let i = 0; i < 3; i++) {
			for (let j = 0; j < 3; j++) {
				const [x, y] = baseGridPoint(i, j);
				const density = 1 + 0.5 * (hxx * x * x + 2 * hxy * x * y + hyy * y * y);
				out.push(makeChild(`${prefix}-${i}-${j}`, i, j, density, variance));
			}
		}
		return out;
	};

	it('detects independent split-half contrast and curvature while rejecting noise-only candidates', () => {
		const parent = { density: 1, variance: 1e-4, roots: 100 };
		const realChildren = quadraticChildren('r', -4, 0.5, -3);
		const realSplit: RefinementPilotCandidateInput = {
			candidateId: 'real',
			parentAreaM2: 0.5,
			splitA: { parent, children: realChildren },
			splitB: { parent, children: quadraticChildren('r', -4, 0.5, -3) },
		};
		// Noise control: A and B contrasts are equal and opposite with magnitude sqrt(var), so cross and corrected scores vanish.
		const noiseVar = 1;
		const noiseDensity = Math.sqrt(noiseVar);
		const noiseChildrenA = quadraticChildren('n', 0, 0, 0, 0).map((child) => ({
			...child,
			estimate: { ...child.estimate, density: 1 + noiseDensity, variance: noiseVar, roots: 20 },
		}));
		const noiseChildrenB = quadraticChildren('n', 0, 0, 0, 0).map((child) => ({
			...child,
			estimate: { ...child.estimate, density: 1 - noiseDensity, variance: noiseVar, roots: 20 },
		}));
		const noiseSplit: RefinementPilotCandidateInput = {
			candidateId: 'noise',
			parentAreaM2: 0.5,
			splitA: { parent: { density: 1, variance: 0, roots: 100 }, children: noiseChildrenA },
			splitB: { parent: { density: 1, variance: 0, roots: 100 }, children: noiseChildrenB },
		};
		const results = detectRefinementCandidates([realSplit, noiseSplit], { minRoots: 4 });
		const real = results.find((entry) => entry.candidateId === 'real')!;
		expect(real.commonSupport).toBe(true);
		expect(real.regularized).toBe(false);
		expect(real.fitA.fitOk).toBe(true);
		expect(real.fitB.fitOk).toBe(true);
		expect(real.fitA.laplacianRaw).toBeCloseTo(-7, 6);
		expect(real.fitB.laplacianRaw).toBeCloseTo(-7, 6);
		expect(real.fitA.hessian[0]).toBeCloseTo(-4, 6);
		expect(real.fitA.hessian[1]).toBeCloseTo(0.5, 6);
		expect(real.contrastPriority).toBeGreaterThan(0);
		expect(real.curvaturePriority).toBeGreaterThan(0);
		expect(real.estimatedErrorSaved).toBeGreaterThan(0);
		const noise = results.find((entry) => entry.candidateId === 'noise')!;
		expect(noise.regularized).toBe(false);
		expect(noise.noiseCorrectedScoreRaw).toBeCloseTo(0, 10);
		expect(noise.crossContrastScoreRaw).toBeLessThan(0);
		expect(noise.contrastPriority).toBe(0);
		expect(noise.estimatedErrorSaved).toBe(0);

		const missingSupport = detectRefinementCandidates(
			[
				{
					...realSplit,
					candidateId: 'missing',
					splitB: { parent, children: realSplit.splitB.children.slice(0, 8) },
				},
			],
			{ minRoots: 4 },
		)[0]!;
		expect(missingSupport.commonSupport).toBe(false);
		expect(missingSupport.regularized).toBe(true);
		expect(missingSupport.contrastPriority).toBe(0);
		expect(missingSupport.curvaturePriority).toBe(0);

		const lowCount = detectRefinementCandidates(
			[
				{
					candidateId: 'low',
					parentAreaM2: 0.5,
					splitA: {
						parent,
						children: realChildren.map((child) => ({
							...child,
							estimate: { ...child.estimate, roots: 1 },
						})),
					},
					splitB: { parent, children: realChildren },
				},
			],
			{ minRoots: 4 },
		)[0]!;
		expect(lowCount.regularized).toBe(true);
		expect(lowCount.regularizationReasons).toContain('low-count');
		expect(lowCount.estimatedErrorSaved).toBe(0);
	});

	it('suppresses independent split-half noise curvature with a measured three-sigma noise floor', () => {
		const random = (() => {
			let state = 0x12345678;
			return () => {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
				return state / 4294967296;
			};
		})();
		const normal = () => {
			const u = Math.max(1e-15, random());
			return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
		};
		const childVariance = 0.04;
		const childSd = Math.sqrt(childVariance);
		const trials = 32;
		const childrenFor = (noise: readonly number[], signal: boolean) =>
			Array.from({ length: 9 }, (_, index) => {
				const i = Math.floor(index / 3);
				const j = index % 3;
				const [x, y] = baseGridPoint(i, j);
				const base = signal ? 1 + 0.5 * (-4 * x * x + 2 * 0.5 * x * y - 3 * y * y) : 1;
				return makeChild(`q-${i}-${j}`, i, j, base + noise[index]!, childVariance);
			});
		let rawCurvaturePositive = 0;
		let falseRefinements = 0;
		let trueDetections = 0;
		for (let trial = 0; trial < trials; trial++) {
			const noiseA = Array.from({ length: 9 }, () => normal() * childSd);
			const noiseB = Array.from({ length: 9 }, () => normal() * childSd);
			const noiseCandidate = detectRefinementCandidates(
				[
					{
						candidateId: 'noise',
						parentAreaM2: 1,
						splitA: { parent: { density: 1, variance: 0, roots: 100 }, children: childrenFor(noiseA, false) },
						splitB: { parent: { density: 1, variance: 0, roots: 100 }, children: childrenFor(noiseB, false) },
					},
				],
				{ minRoots: 4 },
			)[0]!;
			expect(noiseCandidate.curvatureNoiseFloor).toBeGreaterThan(0);
			if (noiseCandidate.hessianScoreRaw > 0 || noiseCandidate.laplacianScoreRaw > 0)
				rawCurvaturePositive++;
			if (noiseCandidate.estimatedErrorSaved > 0) falseRefinements++;
			const signalCandidate = detectRefinementCandidates(
				[
					{
						candidateId: 'signal',
						parentAreaM2: 1,
						splitA: { parent: { density: 1, variance: 0, roots: 100 }, children: childrenFor(noiseA, true) },
						splitB: { parent: { density: 1, variance: 0, roots: 100 }, children: childrenFor(noiseB, true) },
					},
				],
				{ minRoots: 4 },
			)[0]!;
			if (signalCandidate.estimatedErrorSaved > 0) trueDetections++;
		}
		expect(rawCurvaturePositive).toBeGreaterThan(0);
		expect(falseRefinements).toBe(0);
		expect(trueDetections).toBeGreaterThanOrEqual(Math.ceil(0.95 * trials));
	});

	it('scales curvature noise variance with parentAreaM2 on small and large cells', () => {
		const random = (() => {
			let state = 0x12345678;
			return () => {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
				return state / 4294967296;
			};
		})();
		const normal = () => {
			const u = Math.max(1e-15, random());
			return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
		};
		const cellChildren = (
			prefix: string,
			areaM2: number,
			hxx: number,
			hxy: number,
			hyy: number,
			variance: number,
			noise: readonly number[],
		) => {
			const width = Math.sqrt(areaM2);
			return Array.from({ length: 9 }, (_, index) => {
				const i = Math.floor(index / 3);
				const j = index % 3;
				const [lx, ly] = baseGridPoint(i, j);
				const x = lx * width;
				const y = ly * width;
				const base = 1 + 0.5 * (hxx * x * x + 2 * hxy * x * y + hyy * y * y);
				return {
					cellId: `${prefix}-${i}-${j}`,
					areaM2: areaM2 / 9,
					estimate: { density: base + noise[index]!, variance, roots: 20 },
					covarianceWithParent: 0,
					metricPoint: [x, y] as const,
				};
			});
		};

		const smallArea = 1e-4;
		const smallVariance = 1e-10;
		const smallSd = Math.sqrt(smallVariance);
		let smallCurvatureDetected = 0;
		for (let trial = 0; trial < 8; trial++) {
			const noiseA = Array.from({ length: 9 }, () => normal() * smallSd);
			const noiseB = Array.from({ length: 9 }, () => normal() * smallSd);
			const candidate = detectRefinementCandidates(
				[
					{
						candidateId: 'small-real',
						parentAreaM2: smallArea,
						splitA: {
							parent: { density: 1, variance: 0, roots: 100 },
							children: cellChildren('q', smallArea, -4, 0.5, -3, smallVariance, noiseA),
						},
						splitB: {
							parent: { density: 1, variance: 0, roots: 100 },
							children: cellChildren('q', smallArea, -4, 0.5, -3, smallVariance, noiseB),
						},
					},
				],
				{ minRoots: 4 },
			)[0]!;
			expect(candidate.curvatureNoiseFloor).toBeGreaterThan(0);
			if (candidate.curvaturePriority > 0) smallCurvatureDetected++;
		}
		expect(smallCurvatureDetected).toBeGreaterThanOrEqual(7);

		const largeArea = 10;
		const largeTrials = 48;
		const largeVariance = 0.04;
		const largeSd = Math.sqrt(largeVariance);
		let largeFalseRefinements = 0;
		let largeFloorSum = 0;
		for (let trial = 0; trial < largeTrials; trial++) {
			const noiseA = Array.from({ length: 9 }, () => normal() * largeSd);
			const noiseB = Array.from({ length: 9 }, () => normal() * largeSd);
			const candidate = detectRefinementCandidates(
				[
					{
						candidateId: 'large-noise',
						parentAreaM2: largeArea,
						splitA: {
							parent: { density: 1, variance: 0, roots: 100 },
							children: cellChildren('q', largeArea, 0, 0, 0, largeVariance, noiseA),
						},
						splitB: {
							parent: { density: 1, variance: 0, roots: 100 },
							children: cellChildren('q', largeArea, 0, 0, 0, largeVariance, noiseB),
						},
					},
				],
				{ minRoots: 4 },
			)[0]!;
			largeFloorSum += candidate.curvatureNoiseFloor;
			if (candidate.estimatedErrorSaved > 0) largeFalseRefinements++;
		}
		expect(largeFloorSum / largeTrials).toBeGreaterThan(0);
		expect(largeFalseRefinements / largeTrials).toBeLessThanOrEqual(0.05);
	});

	it('allocates bounded refinement deterministically with closure, budget, hysteresis and exploration', () => {
		const mesh = makeGridMesh({ nx: 3, ny: 1 });
		// c-000-000 neighbors c-001-000; c-002-000 is disconnected by barrier group.
		const candidates = [
			{ cellId: 'c-000-000', estimatedErrorSaved: 10, incrementalBytes: 100, incrementalWork: 1, explored: true },
			{ cellId: 'c-001-000', estimatedErrorSaved: 5, incrementalBytes: 100, incrementalWork: 1, explored: false },
			{ cellId: 'c-002-000', estimatedErrorSaved: 0, incrementalBytes: 10, incrementalWork: 1 },
		];
		const options = {
			maxBytes: 1000,
			maxWork: 10,
			minPriority: 0.04,
			explorationFraction: 0.5,
			workToByteCost: 1,
		};
		const plan = allocateBoundedRefinement(mesh, candidates, options);
		const reversed = allocateBoundedRefinement(mesh, [...candidates].reverse(), options);
		expect(plan).toEqual(reversed);
		expect(plan.selected.map((entry) => entry.cellId).sort()).toEqual([
			'c-000-000',
			'c-001-000',
		]);
		expect(plan.explorationSelected).toEqual(['c-001-000']);
		expect(plan.rejected).toContainEqual({ cellId: 'c-002-000', reason: 'below-threshold' });
		expect(plan.stopReason).toBe('converged');
		expect(plan.projectedLiveCells).toBe(3 + 3 + 3);

		const budget = allocateBoundedRefinement(mesh, candidates, {
			...options,
			maxBytes: 150,
			explorationFraction: 0,
		});
		expect(budget.selected.map((entry) => entry.cellId)).toEqual(['c-000-000']);
		expect(budget.rejected).toContainEqual({ cellId: 'c-001-000', reason: 'budget' });
		expect(budget.rejected).toContainEqual({ cellId: 'c-002-000', reason: 'below-threshold' });
		expect(budget.stopReason).toBe('budget-exhausted');

		const hysteresis = allocateBoundedRefinement(
			mesh,
			[{ ...candidates[0]!, previousPriority: 0.09 }],
			{ ...options, hysteresis: 0.5, explorationFraction: 0 },
		);
		expect(hysteresis.selected).toEqual([]);
		expect(hysteresis.rejected).toContainEqual({ cellId: 'c-000-000', reason: 'hysteresis' });
	});

	it('includes 2:1 closure cells and their estimated cost in allocation', () => {
		const mesh = makeGridMesh({ nx: 3, ny: 1 });
		const refined = refineReceiverMesh(mesh, [{ cellId: 'c-000-000', mode: 'quad' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		const plan = allocateBoundedRefinement(
			refined.mesh,
			[
				{ cellId: 'c-000-000:q1', estimatedErrorSaved: 100, incrementalBytes: 100, incrementalWork: 2, explored: true },
			],
			{ defaultClosureBytes: 30, defaultClosureWork: 3, maxBytes: 1000 },
		);
		// q1 is depth 1 and touches the depth-0 neighbor c-001-000, so its split requires closing that neighbor.
		expect(plan.selected).toHaveLength(1);
		expect(plan.selected[0]!.cellId).toBe('c-000-000:q1');
		expect(plan.closureCellIds).toEqual(['c-001-000']);
		expect(plan.selected[0]!.closureCellIds).toContain('c-001-000');
		expect(plan.totalBytes).toBe(130);
		expect(plan.totalWork).toBe(5);
		expect(plan.projectedLiveCells).toBe(refined.mesh.leafCount + 3 + 3);
		const budget = allocateBoundedRefinement(
			refined.mesh,
			[{ cellId: 'c-000-000:q1', estimatedErrorSaved: 100, incrementalBytes: 100, incrementalWork: 2 }],
			{ defaultClosureBytes: 30, maxBytes: 120 },
		);
		expect(budget.selected).toEqual([]);
		expect(budget.rejected[0]?.reason).toBe('budget');
	});

	it('handles depth-limit stops, closure-cell rejection, shared-closure eligibility and bounded exploration', () => {
		const mesh = makeGridMesh({ nx: 3, ny: 1 });
		const depthPlan = allocateBoundedRefinement(
			mesh,
			[{ cellId: 'c-000-000', estimatedErrorSaved: 10, incrementalBytes: 100, incrementalWork: 1 }],
			{ maxDepth: 0 },
		);
		expect(depthPlan.selected).toEqual([]);
		expect(depthPlan.stopReason).toBe('depth-limit');

		const refined = refineReceiverMesh(mesh, [{ cellId: 'c-000-000', mode: 'quad' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		const touching = refined.mesh.cells
			.filter((cell) => cell.isLeaf && (refined.mesh.neighbors[cell.cellId] ?? []).includes('c-001-000'))
			.map((cell) => cell.cellId)
			.sort();
		expect(touching.length).toBeGreaterThanOrEqual(2);
		const firstId = touching[0]!;
		const secondId = touching[1]!;

		const closurePlan = allocateBoundedRefinement(
			refined.mesh,
			[
				{ cellId: firstId, estimatedErrorSaved: 100, incrementalBytes: 100, incrementalWork: 2 },
				{ cellId: 'c-001-000', estimatedErrorSaved: 50, incrementalBytes: 100, incrementalWork: 2 },
			],
			{ defaultClosureBytes: 30, defaultClosureWork: 3, maxBytes: 1000, maxWork: 1000 },
		);
		expect(closurePlan.selected.map((entry) => entry.cellId)).toEqual([firstId]);
		expect(closurePlan.closureCellIds).toContain('c-001-000');
		expect(closurePlan.rejected.some((entry) => entry.cellId === 'c-001-000')).toBe(false);

		const thresholdPlan = allocateBoundedRefinement(
			refined.mesh,
			[
				{ cellId: firstId, estimatedErrorSaved: 100, incrementalBytes: 100, incrementalWork: 2 },
				{ cellId: secondId, estimatedErrorSaved: 11, incrementalBytes: 100, incrementalWork: 2 },
			],
			{
				minPriority: 0.09,
				maxBytes: 1000,
				maxWork: 1000,
				defaultClosureBytes: 30,
				defaultClosureWork: 3,
			},
		);
		expect(thresholdPlan.selected.map((entry) => entry.cellId).sort()).toEqual([firstId, secondId].sort());

		const hysteresisPlan = allocateBoundedRefinement(
			refined.mesh,
			[
				{ cellId: firstId, estimatedErrorSaved: 100, incrementalBytes: 100, incrementalWork: 2 },
				{
					cellId: secondId,
					estimatedErrorSaved: 11,
					incrementalBytes: 100,
					incrementalWork: 2,
					previousPriority: 0.095,
				},
			],
			{
				minPriority: 0.05,
				hysteresis: 0.1,
				maxBytes: 1000,
				maxWork: 1000,
				defaultClosureBytes: 30,
				defaultClosureWork: 3,
			},
		);
		expect(hysteresisPlan.selected.map((entry) => entry.cellId).sort()).toEqual([firstId, secondId].sort());
		expect(hysteresisPlan.rejected.some((entry) => entry.cellId === secondId)).toBe(false);

		const unbounded = allocateBoundedRefinement(
			mesh,
			[
				{
					cellId: 'c-000-000',
					estimatedErrorSaved: 1,
					incrementalBytes: 100,
					incrementalWork: 1,
					explored: false,
				},
			],
			{ maxBytes: 1000, minPriority: 0.1, explorationFraction: 0.5 },
		);
		expect(unbounded.selected).toEqual([]);
		expect(unbounded.rejected).toContainEqual({ cellId: 'c-000-000', reason: 'below-threshold' });

		const dedupe = allocateBoundedRefinement(
			mesh,
			[
				{
					cellId: 'c-000-000',
					estimatedErrorSaved: 100,
					incrementalBytes: 100,
					incrementalWork: 1,
					explored: false,
				},
			],
			{ maxBytes: 50, maxWork: 100, minPriority: 0, explorationFraction: 0.5 },
		);
		expect(
			dedupe.rejected.filter(
				(entry) => entry.cellId === 'c-000-000' && entry.reason === 'budget',
			),
		).toHaveLength(1);
	});
});

describe('G4 Stage 2b B7/C2/C13: adaptive bandwidth, schedule and progressive KDE controls', () => {
	it('selects adaptive seeds, clamps floors/ceilings and projects neighbor ratios deterministically', () => {
		const seeds = [
			{ cellId: 'a', areaM2: 1, cellResolutionM: 1, featureScaleM: 0.5, neighborIds: ['b'] },
			{ cellId: 'b', areaM2: 1, cellResolutionM: 1, featureScaleM: 4, neighborIds: ['a'] },
			{ cellId: 'c', areaM2: 4, cellResolutionM: 1, curvature: 2, noiseVariance: 10000 },
			{ cellId: 'd', areaM2: 1, cellResolutionM: 1 },
		];
		const plan = selectAdaptiveBandwidths(seeds, {
			mode: 'feature-half',
			nRef: 100,
			neighborRatioLimit: 2,
		});
		const reversed = selectAdaptiveBandwidths([...seeds].reverse(), {
			mode: 'feature-half',
			nRef: 100,
			neighborRatioLimit: 2,
		});
		expect(plan).toEqual(reversed);
		expect(plan.projectionConverged).toBe(true);
		for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
			expect(() =>
				selectAdaptiveBandwidths(
					[{ cellId: 'bad', areaM2: 1, cellResolutionM: 1, curvature: bad }],
					{ mode: 'amse', nRef: 100 },
				),
			).toThrow(/curvature/);
			expect(() =>
				selectAdaptiveBandwidths(
					[{ cellId: 'bad', areaM2: 1, cellResolutionM: 1, noiseVariance: bad }],
					{ mode: 'amse', nRef: 100 },
				),
			).toThrow(/noiseVariance/);
		}
		const byId = Object.fromEntries(plan.cells.map((cell) => [cell.cellId, cell]));
		// a: raw 0.25 clamps to floor 0.5; b: raw 2; projection brings ratio to 2.
		expect(byId.a!.unprojectedRadiusM).toBeCloseTo(0.5, 12);
		expect(byId.b!.unprojectedRadiusM).toBeCloseTo(2, 12);
		expect(byId.a!.initialRadiusM).toBeCloseTo(Math.SQRT2 / 2, 10);
		expect(byId.b!.initialRadiusM).toBeCloseTo(Math.SQRT2, 10);
		expect(byId.a!.projectedByNeighborLimit).toBe(true);
		expect(byId.b!.projectedByNeighborLimit).toBe(true);
		expect(byId.a!.initialRadiusM / byId.b!.initialRadiusM).toBeCloseTo(0.5, 10);
		expect(byId.a!.achievedSecondMomentM2).toBeCloseTo(byId.a!.initialRadiusM ** 2 / 4, 12);
		// c: AMSE raw = (10000 / (2*2*100))^(1/6) = 25^(1/6), within floor .5 and ceiling 8.
		const amse = selectAdaptiveBandwidths(seeds, { mode: 'amse', nRef: 100 });
		const amseC = amse.cells.find((cell) => cell.cellId === 'c')!;
		expect(amseC.initialRadiusM).toBeCloseTo(25 ** (1 / 6), 8);
		const amseD = amse.cells.find((cell) => cell.cellId === 'd')!;
		expect(amseD.initialRadiusM).toBeCloseTo(amseD.ceilingRadiusM, 12);

		const fixed = selectAdaptiveBandwidths(seeds, { mode: 'fixed', nRef: 100, fixedRadiusM: 100 });
		expect(fixed.cells.find((cell) => cell.cellId === 'a')!.initialRadiusM).toBeCloseTo(8, 12);
		const feature = selectAdaptiveBandwidths(seeds, { mode: 'feature', nRef: 100, featureFraction: 0.5 });
		expect(feature.cells.find((cell) => cell.cellId === 'b')!.unprojectedRadiusM).toBeCloseTo(2, 12);
		expect(() =>
			selectAdaptiveBandwidths([{ cellId: 'x', areaM2: 1, floorRadiusM: 2, ceilingRadiusM: 1 }], {
				mode: 'fixed',
				nRef: 10,
			}),
		).toThrow();
		const ratioSweep = [1.5, 2, 4].map((limit) =>
			selectAdaptiveBandwidths(seeds, { mode: 'feature-half', nRef: 100, neighborRatioLimit: limit }),
		);
		for (let index = 0; index < ratioSweep.length; index++) {
			const sweepPlan = ratioSweep[index]!;
			const sweepById = Object.fromEntries(sweepPlan.cells.map((cell) => [cell.cellId, cell]));
			const ratio = Math.max(
				sweepById.a!.initialRadiusM / sweepById.b!.initialRadiusM,
				sweepById.b!.initialRadiusM / sweepById.a!.initialRadiusM,
			);
			expect(ratio).toBeLessThanOrEqual([1.5, 2, 4][index]! + 1e-7);
			expect(sweepPlan.projectionConverged).toBe(true);
		}
		expect(bandwidthRadiusMapForRoots(plan, 100).a).toBeCloseTo(
			byId.a!.initialRadiusM * 2 ** (-1 / 6),
			12,
		);
	});

	it('projects steep neighbour radius transitions to convergence and flags bounded non-convergence', () => {
		const features = [0.005, 0.01, 0.03, 0.1, 0.3];
		const seeds = features.map((featureScaleM, index) => ({
			cellId: `c-${index}`,
			areaM2: 0.0001,
			cellResolutionM: 0.01,
			featureScaleM,
			floorRadiusM: 0.001,
			ceilingRadiusM: 2,
			neighborIds: index < features.length - 1 ? [`c-${index + 1}`] : [],
		}));
		const maxRatio = (plan: ReturnType<typeof selectAdaptiveBandwidths>) => {
			let ratio = 1;
			for (let index = 0; index < features.length - 1; index++) {
				const left = plan.cells.find((cell) => cell.cellId === `c-${index}`)!.initialRadiusM;
				const right = plan.cells.find((cell) => cell.cellId === `c-${index + 1}`)!.initialRadiusM;
				ratio = Math.max(ratio, left / right, right / left);
			}
			return ratio;
		};
		const converged = selectAdaptiveBandwidths(seeds, {
			mode: 'feature-half',
			nRef: 1000,
			neighborRatioLimit: 2,
			maxProjectionIterations: 512,
		});
		expect(converged.projectionConverged).toBe(true);
		expect(converged.projectionIterations).toBeGreaterThan(1);
		expect(maxRatio(converged)).toBeLessThanOrEqual(2 + 1e-7);
		const bounded = selectAdaptiveBandwidths(seeds, {
			mode: 'feature-half',
			nRef: 1000,
			neighborRatioLimit: 2,
			maxProjectionIterations: 1,
		});
		expect(bounded.projectionConverged).toBe(false);
		expect(maxRatio(bounded)).toBeGreaterThan(2);
	});

	it('sweeps cumulative support area with C2 slope -1/3, radius slope -1/6 and floor binding', () => {
		const schedule = { z0M2: 0.09, zMinM2: 1e-9, nRef: 1000 };
		expect(progressiveSupportArea(schedule, 0)).toBeCloseTo(0.09, 12);
		expect(progressiveSupportArea(schedule, 1000)).toBeCloseTo(0.09 * 2 ** (-1 / 3), 12);
		const n1 = 1e6;
		const n2 = 1e8;
		const z1 = progressiveSupportArea(schedule, n1);
		const z2 = progressiveSupportArea(schedule, n2);
		const supportSlope = Math.log(z2 / z1) / Math.log((1 + n2 / schedule.nRef) / (1 + n1 / schedule.nRef));
		expect(supportSlope).toBeCloseTo(-1 / 3, 12);
		const radiusSlope =
			Math.log(Math.sqrt(z2) / Math.sqrt(z1)) /
			Math.log((1 + n2 / schedule.nRef) / (1 + n1 / schedule.nRef));
		expect(radiusSlope).toBeCloseTo(-1 / 6, 12);
		const floorSchedule = { z0M2: 0.09, zMinM2: 0.08, nRef: 1000 };
		expect(progressiveSupportArea(floorSchedule, 1000)).toBe(0.08);
		const plan = createDefaultBandwidthPlan(makeGridMesh({ nx: 1, ny: 1 }), {
			mode: 'feature-half',
			nRef: 1000,
			featureScaleByCell: { 'c-000-000': 4 },
		});
		const start = evaluateBandwidthSchedule(plan, 'c-000-000', 0);
		expect(start.radiusM).toBeCloseTo(2, 12);
		expect(start.achievedSecondMomentM2).toBeCloseTo(1, 12);
		expect(start.floorBound).toBe(false);
		const shifted = evaluateBandwidthSchedule(plan, 'c-000-000', 1000);
		expect(shifted.radiusM).toBeCloseTo(2 * 2 ** (-1 / 6), 12);
		expect(shifted.achievedSecondMomentM2).toBeCloseTo(shifted.radiusM ** 2 / 4, 12);
		const bounded = evaluateBandwidthSchedule(plan, 'c-000-000', 1e9);
		expect(bounded.floorBound).toBe(true);
		expect(bounded.radiusM).toBeCloseTo(0.5, 12);
	});

	it('evaluates scheduled bandwidths and mesh graph faces without repeated array finds', () => {
		const mesh = makeGridMesh({ nx: 2, ny: 2 });
		const plan = createDefaultBandwidthPlan(mesh, { mode: 'feature-half', nRef: 1000 });
		const originalFind = Array.prototype.find;
		let finds = 0;
		let scheduleFinds = 0;
		let graphFinds = 0;
		try {
			Array.prototype.find = function (
				this: unknown[],
				predicate: (value: unknown, index: number, obj: unknown[]) => unknown,
				thisArg?: unknown,
			) {
				finds++;
				return Reflect.apply(originalFind, this, [predicate, thisArg]);
			} as Array<unknown>['find'];
			const beforeSchedule = finds;
			evaluateBandwidthSchedule(plan, plan.cells[0]!.cellId, 100);
			scheduleFinds = finds - beforeSchedule;
			const beforeGraph = finds;
			finiteVolumeGraphFromReceiverMesh(mesh, {
				bandwidthRadiusByCell: Object.fromEntries(
					plan.cells.map((cell) => [cell.cellId, cell.initialRadiusM]),
				),
			});
			graphFinds = finds - beforeGraph;
		} finally {
			Array.prototype.find = originalFind;
		}
		expect(scheduleFinds).toBe(0);
		expect(graphFinds).toBe(0);
	});

	it('reproduces historical progressive KDE bias, cap sensitivity and uniform invariance', () => {
		const schedule = { z0M2: 0.09, zMinM2: 1e-6, nRef: 1000 };
		const sigma = 0.02;
		const fluxSpot = (_radiusM: number, supportAreaM2: number) =>
			1 - Math.exp(-(supportAreaM2 / Math.PI) / (2 * sigma * sigma));
		const merged = runProgressiveKde(schedule, 4000, [4000], fluxSpot);
		const split = runProgressiveKde(schedule, 4000, [1000, 1000, 1000, 1000], fluxSpot);
		const capped = runProgressiveKde(schedule, 4000, [4000], fluxSpot, { maxGrowthFraction: 0.05 });
		const final = evaluateFinalBandwidthKde(schedule, 4000, fluxSpot);
		expect(merged.estimate).toBeCloseTo(16.267651840127066, 8);
		expect(final.estimate).toBeCloseTo(18.99973272558118, 8);
		expect(merged.estimate / final.estimate - 1).toBeCloseTo(-0.1437957536, 5);
		expect(capped.estimate).toBeCloseTo(15.8560006837, 6);
		expect(capped.estimate / merged.estimate - 1).toBeCloseTo(-0.02529, 4);
		expect(Math.abs(split.estimate / merged.estimate - 1)).toBeLessThan(0.01);
		expect(split.cappedSubBatchCount).toBeGreaterThan(0);
		expect(capped.cappedSubBatchCount).toBeGreaterThan(merged.cappedSubBatchCount);

		const uniformFlux = (_radiusM: number, z: number) => 3.5 * z;
		for (const batches of [
			[4000],
			[0, 1000, 0, 3000],
			[1, 2, 3, 3994],
		]) {
			const uniform = runProgressiveKde(schedule, 4000, batches, uniformFlux);
			expect(uniform.estimate).toBeCloseTo(3.5, 12);
			expect(uniform.cumulativeRoots).toBeCloseTo(4000, 12);
		}
		const emptyBatches = runProgressiveKde(schedule, 100, [0, 100, 0], uniformFlux);
		expect(emptyBatches.emptyBatchCount).toBe(2);
		expect(emptyBatches.subBatchCount).toBe(1);
		expect(emptyBatches.evaluationInstants).toEqual([0, 100, 100]);

		// Support-clipped half-plane field: fixed disk density at distance a from boundary is < 1 near the edge.
		const edgeSchedule = { z0M2: 0.09, zMinM2: 0.09, nRef: 1000 };
		const clipped = evaluateFinalBandwidthKde(edgeSchedule, 0, (_radiusM, z) =>
			uniformHalfPlaneSupportArea(0.02, Math.sqrt(z / Math.PI)),
		);
		expect(clipped.estimate).toBeLessThan(1);
		expect(clipped.estimate).toBeGreaterThan(0);
		const deep = evaluateFinalBandwidthKde(edgeSchedule, 0, (_radiusM, z) => z);
		expect(deep.estimate).toBeCloseTo(1, 12);
		expect(rescaleSupportChange(2, 0.1, 0.2)).toBeCloseTo(1, 12);
		expect(rescaleSupportChange(2, 0, 0.2)).toBeNaN();
		expect(() => progressiveSupportArea({ z0M2: 0, zMinM2: 1e-6, nRef: 1000 }, 0)).toThrow(/z0M2/);
		expect(() =>
			progressiveSupportArea({ z0M2: 0.09, zMinM2: Number.NaN, nRef: 1000 }, 0),
		).toThrow(/zMinM2/);
		expect(() => progressiveSupportArea({ z0M2: 0.09, zMinM2: 1e-6, nRef: 0 }, 0)).toThrow(/nRef/);
		expect(() => progressiveSupportArea(schedule, -1)).toThrow(/roots/);
		expect(() =>
			runProgressiveKde(schedule, 4000, [4000], fluxSpot, { maxGrowthFraction: 0 }),
		).toThrow(/maxGrowthFraction/);
		expect(() =>
			runProgressiveKde(schedule, 4000, [4000], fluxSpot, {
				maxGrowthFraction: Number.NaN,
			}),
		).toThrow(/maxGrowthFraction/);
		expect(() => runProgressiveKde(schedule, 4000, [Number.NaN], fluxSpot)).toThrow(/batch roots/);
	});

	it('reproduces half-plane disk cap areas and exposes clipped pointwise gather edge bias as a control', () => {
		const R = 1;
		expect(diskCapArea(0, R)).toBeCloseTo((Math.PI * R * R) / 2, 12);
		expect(diskCapArea(R, R)).toBeCloseTo(0, 12);
		expect(uniformHalfPlaneSupportArea(0, R)).toBeCloseTo((Math.PI * R * R) / 2, 12);
		expect(uniformHalfPlaneSupportArea(R, R)).toBeCloseTo(Math.PI * R * R, 12);
		expect(uniformHalfPlaneSupportArea(2 * R, R)).toBeCloseTo(Math.PI * R * R, 12);
		expect(uniformHalfPlaneSupportArea(0.5 * R, R)).toBeCloseTo(
			Math.PI * R * R - diskCapArea(0.5 * R, R),
			12,
		);
		expect(uniformHalfPlaneSupportArea(-0.5 * R, R)).toBeCloseTo(diskCapArea(0.5 * R, R), 12);
		expect(uniformHalfPlaneSupportArea(-0.5 * R, R)).toBeLessThan((Math.PI * R * R) / 2);
		// Independent analytic check: ∫_{-R}^{R} sqrt(R²-y²) dy = πR²/2 at the edge.
		const queryPoints: [number, number][] = [
			[0, 0],
			[R, 0],
			[4 * R, 0],
		];
		const expected = [0.6931471805599453, 1.1219, 1.00006];
		const tolerances = [0.02, 0.02, 0.01];
		for (let q = 0; q < queryPoints.length; q++) {
			const [px, py] = queryPoints[q]!;
			const divisions = 80;
			const xMin = Math.max(0, px - R);
			const xMax = px + R;
			const stepX = (xMax - xMin) / divisions;
			const stepY = (2 * R) / divisions;
			const samples: ClippedGatherSample[] = [];
			for (let i = 0; i <= divisions; i++) {
				for (let j = 0; j <= divisions; j++) {
					const x = Math.min(xMax, xMin + i * stepX);
					const y = Math.max(-R, Math.min(R, py - R + j * stepY));
					const support = uniformHalfPlaneSupportArea(x, R);
					if (support > 0)
						samples.push({ point: [x, y], weight: stepX * stepY, kernelSupportAreaM2: support });
				}
			}
			const value = evaluateClippedPointwiseGather(samples, [px, py], R).value;
			expect(value).toBeCloseTo(expected[q]!, tolerances[q]!);
			if (q === 0) {
				// Negative control: pointwise normalization loses flux near a clipped boundary (0.6932 < 1).
				expect(value).toBeLessThan(0.75);
			}
			if (q === 1) expect(value).toBeGreaterThan(1.05);
		}
	});
});
