/**
 * WS6 Slice 2 production integration · support forest/index in receiver mesh
 * and accepted domain creation.
 *
 * Proves that real V1 geometry and domain mesh creation register a WS6 support
 * index behind the mesh/domain handles without changing mesh fields, IDs, areas
 * or byte accounting.
 */
import { FrontSide, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { createSliceClock } from '$lib/render/optics/cooperative';
import {
	attachDomainSupportIndexes,
	acceptedDomainSteps,
	createAcceptedDomain,
	getRegisteredDomainSupportDiagnostics,
	getRegisteredDomainSupportIndexes,
	resolveDomainSupportPoint,
	type DomainPartition,
} from '$lib/render/g4/domain';
import { createSupportForest } from '$lib/render/g4/receiver-support-forest';
import { bindSupportIndexPartition, createSupportIndex } from '$lib/render/g4/support-index';
import {
	createReceiverMesh,
	createReceiverMeshFromDomain,
	getReceiverMeshSupportIndex,
	getRegisteredReceiverMeshSupport,
	refineReceiverMesh,
	type ReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import {
	buildV1ReceiverGeometry,
	buildV1ReceiverGeometryCooperative,
	getV1ReceiverGeometrySupport,
	receiverMeshCoveredArea,
} from '$lib/render/g4/receiver-v1-geometry';
import { makeSnapshot, makeSurfaceAddress, makeWorkedExampleDomain } from '../g4-fixtures';
import { makeGridMesh, makeReceiverLeaf } from '../receiver-test-helpers';

async function captureScene(roots: readonly Mesh[]): Promise<OpticalScene> {
	for (const root of roots) root.updateMatrixWorld();
	const prepared = await createOpticalCapture()(
		roots,
		{ project: 'ws6-support', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const installed = scene.install(prepared.update);
	expect(installed.status, JSON.stringify(installed)).toBe('installed');
	return scene;
}

function geometryOptions(scene: OpticalScene) {
	return {
		scene,
		partitionGeneration: 'v1-support-part',
		coverageRevision: 'v1-support-cov',
		contactRevision: 'v1-support-contact',
		patchSizeM: 1,
		cellSizeM: 0.5,
		maxLeaves: 512,
	};
}

function supportLeafArea(mesh: ReceiverMesh): number {
	const registration = getRegisteredReceiverMeshSupport(mesh);
	if (!registration) return 0;
	let total = 0;
	for (const index of registration.indexes)
		for (const leaf of index.listLeaves()) total += leaf.areaM2;
	return total;
}

function interiorPoint(bounds: {
	readonly uMin: number;
	readonly uMax: number;
	readonly vMin: number;
	readonly vMax: number;
}): [number, number] {
	return [
		bounds.uMin + 0.37 * (bounds.uMax - bounds.uMin),
		bounds.vMin + 0.61 * (bounds.vMax - bounds.vMin),
	];
}

describe('WS6 support forest/index in mesh creation', () => {
	it('registers a support index on created meshes and refines it with the mesh', () => {
		const mesh = makeGridMesh({ nx: 2, ny: 2 });
		const registration = getRegisteredReceiverMeshSupport(mesh);
		expect(registration).not.toBeNull();
		expect(registration!.diagnostics).toEqual([]);
		expect(registration!.entries).toHaveLength(1);
		expect(registration!.entries[0]!.chartKey).toContain('chart-grid');
		const index = getReceiverMeshSupportIndex(mesh);
		expect(index).toBe(registration!.indexes[0]);
		expect(index!.leafCount).toBeGreaterThanOrEqual(4);
		let resolved = 0;
		for (const cell of mesh.cells.filter((entry) => entry.isLeaf)) {
			const point = interiorPoint(cell.bounds);
			const result = index!.resolvePoint({
				pointChart: point,
				pieceId: cell.cellId,
				occurrencePath: cell.occurrencePath,
				side: cell.side,
				component: cell.component,
			});
			expect(result.ok, `${cell.cellId}: ${JSON.stringify(result)}`).toBe(true);
			if (result.ok) {
				expect(result.leaf.pieces.some((piece) => piece.pieceId === cell.cellId)).toBe(true);
				resolved += 1;
			}
		}
		expect(resolved).toBe(4);
		expect(supportLeafArea(mesh)).toBeCloseTo(
			mesh.cells
				.filter((cell) => cell.isLeaf)
				.reduce((sum, cell) => sum + cell.coveredAreaM2, 0),
			9,
		);

		const refined = refineReceiverMesh(mesh, [{ cellId: 'c-000-000' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		expect(refined.mesh).not.toBe(mesh);
		const refinedRegistration = getRegisteredReceiverMeshSupport(refined.mesh);
		expect(refinedRegistration).not.toBeNull();
		expect(refinedRegistration!.indexes.length).toBe(1);
		expect(refinedRegistration!.indexes[0]!.leafCount).toBeGreaterThan(index!.leafCount);
		const child = refined.mesh.cells.find(
			(cell) => cell.isLeaf && cell.cellId.startsWith('c-000-000:'),
		)!;
		expect(child).toBeDefined();
		const childPoint = interiorPoint(child.bounds);
		const childResolution = refinedRegistration!.indexes[0]!.resolvePoint({
			pointChart: childPoint,
			pieceId: child.cellId,
		});
		expect(childResolution.ok, JSON.stringify(childResolution)).toBe(true);
		if (childResolution.ok)
			expect(childResolution.leaf.pieces.some((piece) => piece.pieceId === child.cellId)).toBe(
				true,
			);
	});

	it('keeps tiny positive coverage slivers in the registered support index', () => {
		const tinyWidth = 5e-11;
		const tinyHeight = 0.01;
		const tinyArea = 8e-13;
		// Footprint and coverage polygons each have positive area above 1e-12;
		// their clipped intersection is a genuine positive sliver below 1e-12.
		const footprint: [number, number][] = [
			[0.5, 0],
			[0.500000001, 0],
			[0.500000001, 0.01],
			[0.5, 0.01],
		];
		const coveragePolygon: [number, number][] = [
			[0, 0],
			[0.5 + tinyWidth + 3e-11, 0],
			[0.5 + tinyWidth + 3e-11, tinyHeight],
			[0, tinyHeight],
		];
		const built = createReceiverMesh({
			partitionGeneration: 'tiny-part',
			coverageRevision: 'tiny-cov',
			contactRevision: 'tiny-contact',
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'tiny-cell',
						coveredAreaM2: tinyArea,
						geometricAreaM2: 1,
					}),
					polygon: footprint,
					coveragePolygons: [coveragePolygon],
				},
			],
		});
		expect(built.ok, JSON.stringify(built)).toBe(true);
		if (!built.ok) return;
		const registration = getRegisteredReceiverMeshSupport(built.mesh);
		expect(registration).not.toBeNull();
		expect(registration!.diagnostics).toEqual([]);
		expect(registration!.indexes).toHaveLength(1);
		const leaves = registration!.indexes[0]!.listLeaves();
		expect(leaves.length).toBeGreaterThan(0);
		const leafArea = leaves.reduce((sum, leaf) => sum + leaf.areaM2, 0);
		expect(leafArea).toBeGreaterThan(0);
		expect(leafArea).toBeLessThanOrEqual(tinyArea);
		expect(leafArea).toBeLessThan(1e-12);
	});

	it('returns null gracefully for legacy unregistered meshes and registers bounded-quadrature support', () => {
		expect(getRegisteredReceiverMeshSupport({} as ReceiverMesh)).toBeNull();
		expect(getReceiverMeshSupportIndex({} as ReceiverMesh)).toBeNull();
		const quadrature = createReceiverMesh({
			partitionGeneration: 'quad-part',
			coverageRevision: 'quad-cov',
			contactRevision: 'quad-contact',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'quad-cell' }),
					boundedQuadrature: { classify: () => 'inside', maxDepth: 0 },
				},
			],
		});
		expect(quadrature.ok).toBe(true);
		if (!quadrature.ok) return;
		const registration = getRegisteredReceiverMeshSupport(quadrature.mesh);
		expect(registration).not.toBeNull();
		expect(registration!.entries).toHaveLength(1);
		expect(registration!.diagnostics).toEqual([]);
		const quadIndex = registration!.indexes[0]!;
		expect(quadIndex.leafCount).toBeGreaterThan(0);
		expect(supportLeafArea(quadrature.mesh)).toBeCloseTo(
			quadrature.mesh.cells.find((cell) => cell.isLeaf)!.coveredAreaM2,
			9,
		);
		const quadCell = quadrature.mesh.cells.find((cell) => cell.isLeaf)!;
		const resolved = quadIndex.resolvePoint({
			pointChart: interiorPoint(quadCell.bounds),
			pieceId: 'quad-cell',
		});
		expect(resolved.ok).toBe(true);
		if (resolved.ok) expect(Number.isFinite(resolved.leaf.uncertainAreaM2)).toBe(true);
		// A mixed classifier contributes certified inside area plus half unresolved area.
		const mixed = createReceiverMesh({
			partitionGeneration: 'quad-mixed-part',
			coverageRevision: 'quad-mixed-cov',
			contactRevision: 'quad-mixed-contact',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'quad-mixed', bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 } }),
					boundedQuadrature: { classify: () => 'mixed', maxDepth: 0 },
				},
			],
		});
		expect(mixed.ok, JSON.stringify(mixed)).toBe(true);
		if (mixed.ok) {
			const mixedReg = getRegisteredReceiverMeshSupport(mixed.mesh);
			expect(mixedReg).not.toBeNull();
			expect(mixedReg!.entries).toHaveLength(1);
			const mixedIndex = mixedReg!.indexes[0]!;
			const mixedLeaf = mixedIndex.listLeaves()[0]!;
			expect(mixedLeaf.areaM2).toBeCloseTo(0.5, 9);
			expect(mixedLeaf.uncertainAreaM2).toBeCloseTo(1, 9);
		}
		expect(quadrature.mesh.leafCount).toBe(1);
	});
});

describe('WS6 support index in accepted domain creation', () => {
	it('attaches matching mesh support indexes and resolves a real support point', () => {
		const snapshot = makeSnapshot();
		const sourceDomain = makeWorkedExampleDomain(snapshot);
		const built = createReceiverMeshFromDomain(sourceDomain);
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		const registration = getRegisteredReceiverMeshSupport(built.mesh);
		expect(registration).not.toBeNull();
		expect(registration!.entries.length).toBeGreaterThan(0);
		const partition: DomainPartition = {
			identityVersion: 1,
			partitionGeneration: sourceDomain.partitionGeneration,
			snapshotKey: sourceDomain.snapshotKey,
			coverageRevision: snapshot.coverage.revision,
			contactRevision: snapshot.coverage.contactRevision,
			leaves: sourceDomain.listLeaves(),
		};
		const domain = createAcceptedDomain(snapshot, partition, {
			supportIndexes: registration!.indexes,
		});
		expect(getRegisteredDomainSupportIndexes(domain)).toHaveLength(registration!.indexes.length);
		expect(getRegisteredDomainSupportDiagnostics(domain)).toEqual([]);
		const resolution = resolveDomainSupportPoint(domain, {
			pointChart: [0.3, 0.3],
			pieceId: 'leaf-1',
			occurrencePath: '/floor',
			side: 'front',
			component: 'comp-main',
		});
		expect(resolution.ok, JSON.stringify(resolution)).toBe(true);
		if (resolution.ok) {
			expect(resolution.leaf.pieces.some((piece) => piece.pieceId === 'leaf-1')).toBe(true);
		}
		expect(
			resolveDomainSupportPoint(domain, {
				pointChart: [0.3, 0.3],
				expectedPartitionGeneration: 'wrong-generation',
			}),
		).toMatchObject({ ok: false, reason: 'stale-partition-generation' });
	});

	it('builds the same domain in steps, pausing every few leaves', () => {
		const snapshot = makeSnapshot();
		const example = makeWorkedExampleDomain(snapshot);
		const first = example.listLeaves()[0]!;
		const leaves = Array.from({ length: 512 }, (_, i) => ({
			...first,
			leafId: `leaf-${String(i).padStart(3, '0')}`,
			bounds: { uMin: i, uMax: i + 1, vMin: 0, vMax: 1 },
		}));
		const partition: DomainPartition = {
			identityVersion: 1,
			partitionGeneration: example.partitionGeneration,
			snapshotKey: example.snapshotKey,
			coverageRevision: snapshot.coverage.revision,
			contactRevision: snapshot.coverage.contactRevision,
			leaves,
		};
		const steps = acceptedDomainSteps(snapshot, partition);
		let pauses = 0;
		let step = steps.next();
		while (!step.done) {
			pauses += 1;
			step = steps.next();
		}
		// Validation, freezing and grouping each walk every leaf.
		expect(pauses).toBeGreaterThanOrEqual(3 * Math.floor(leaves.length / 64));
		expect(step.value.listLeaves()).toEqual(createAcceptedDomain(snapshot, partition).listLeaves());
		// An overlap is still refused.
		expect(() =>
			createAcceptedDomain(snapshot, {
				...partition,
				leaves: [...leaves, { ...leaves[300]!, leafId: 'overlap' }],
			}),
		).toThrow();
	});

	it('makes the attached support index authoritative for AcceptedDomain.resolvePoint', () => {
		const snapshot = makeSnapshot();
		const partition: DomainPartition = {
			identityVersion: 1,
			partitionGeneration: 'part-gen-1',
			snapshotKey: makeWorkedExampleDomain(snapshot).snapshotKey,
			coverageRevision: snapshot.coverage.revision,
			contactRevision: snapshot.coverage.contactRevision,
			leaves: [
				{
					leafId: 'leaf-1',
					domainKey: 'dom-a',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 's1-chart', chartId: 'chart-0' },
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 1,
					coveredAreaM2: 1,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
				{
					leafId: 'leaf-2',
					domainKey: 'dom-a',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 's1-chart', chartId: 'chart-1' },
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 1,
					coveredAreaM2: 1,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
			],
		};
		// Support covers only the lower-left triangle of the leaf box.
		const forest = createSupportForest(
			{
				geometryKey: 'geo-domain-consumer',
				supportRevision: 'sup-domain-consumer',
				domainKey: 'dom-a',
				occurrencePath: '/floor',
				meshRevision: 'mesh-v1',
				side: 'front',
				component: 'comp-main',
				chartId: 'chart-0',
				barrierGroup: 'barrier-1',
				basePitchM: 1,
				gridMode: 'v1-dyadic',
				maxDepth: 8,
				frame: { lengthScaleM: 1, worldAreaJacobian: 1 },
			},
			[
				{
					pieceId: 'leaf-1',
					triangleIndex: 0,
					pieceIndex: 0,
					polygon: [
						[0, 0],
						[1, 0],
						[0, 1],
					],
				},
			],
		);
		expect(forest.ok, forest.ok ? '' : forest.message).toBe(true);
		if (!forest.ok) return;
		const builtIndex = createSupportIndex(forest.forest);
		expect(builtIndex.ok, builtIndex.ok ? '' : builtIndex.message).toBe(true);
		if (!builtIndex.ok) return;
		expect(bindSupportIndexPartition(builtIndex.index, partition.partitionGeneration)).toBe(true);
		// A second index in the same occurrence context, with a different chart,
		// must only serve that chart through the precomputed context map.
		const forestOther = createSupportForest(
			{
				geometryKey: 'geo-domain-consumer',
				supportRevision: 'sup-domain-consumer',
				domainKey: 'dom-a',
				occurrencePath: '/floor',
				meshRevision: 'mesh-v1',
				side: 'front',
				component: 'comp-main',
				chartId: 'chart-1',
				barrierGroup: 'barrier-1',
				basePitchM: 1,
				gridMode: 'v1-dyadic',
				maxDepth: 8,
				frame: { lengthScaleM: 1, worldAreaJacobian: 1 },
			},
			[
				{
					pieceId: 'leaf-2',
					triangleIndex: 0,
					pieceIndex: 0,
					polygon: [
						[0, 0],
						[1, 0],
						[1, 1],
						[0, 1],
					],
				},
			],
		);
		expect(forestOther.ok, forestOther.ok ? '' : forestOther.message).toBe(true);
		if (!forestOther.ok) return;
		const builtOther = createSupportIndex(forestOther.forest);
		expect(builtOther.ok, builtOther.ok ? '' : builtOther.message).toBe(true);
		if (!builtOther.ok) return;
		expect(bindSupportIndexPartition(builtOther.index, partition.partitionGeneration)).toBe(true);
		const domain = createAcceptedDomain(snapshot, partition, {
			supportIndexes: [builtIndex.index, builtOther.index],
		});
		// Inside certified support: resolved through the index to the domain leaf.
		const inside = domain.resolvePoint(
			makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } }),
			'dom-a',
		);
		expect(inside.ok, JSON.stringify(inside)).toBe(true);
		if (inside.ok) expect(inside.support.leafId).toBe('leaf-1');
		// Inside the leaf rectangle but outside certified support: a proven
		// exclusion that names the leaf; the old rectangle scan would have
		// accepted this point. A point in no leaf stays failed correspondence.
		const outside = domain.resolvePoint(
			makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.85, v: 0.85 } }),
			'dom-a',
		);
		expect(outside).toMatchObject({
			ok: false,
			reason: 'ineligible-support',
			coverageStatus: 'excluded',
			leafId: 'leaf-1',
		});
		const nowhere = domain.resolvePoint(
			makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 1.5, v: 0.5 } }),
			'dom-a',
		);
		expect(nowhere).toMatchObject({ ok: false, reason: 'outside-domain-support' });
		const otherChart = domain.resolvePoint(
			makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-1', u: 0.85, v: 0.85 } }),
			'dom-a',
		);
		expect(otherChart.ok, JSON.stringify(otherChart)).toBe(true);
		if (otherChart.ok) expect(otherChart.support.leafId).toBe('leaf-2');
	});

	it('refuses stale or unregistered indexes as diagnostics without attaching them', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		expect(
			resolveDomainSupportPoint(domain, { pointChart: [0.3, 0.3] }),
		).toMatchObject({ ok: false, reason: 'no-support-index' });
		const otherMesh = makeGridMesh({ nx: 1, ny: 1 });
		const otherRegistration = getRegisteredReceiverMeshSupport(otherMesh)!;
		const registration = attachDomainSupportIndexes(domain, [
			...otherRegistration.indexes,
			{} as never,
		]);
		expect(registration).not.toBeNull();
		expect(registration!.indexes).toHaveLength(0);
		expect(registration!.diagnostics.map((entry) => entry.reason).sort()).toEqual([
			'stale-partition-generation',
			'unregistered-support-index',
		]);
		expect(getRegisteredDomainSupportIndexes(domain)).toEqual([]);
	});
});

describe('WS6 support index in V1 receiver geometry', () => {
	it('registers support for sync and cooperative V1 geometry with matching mesh area', async () => {
		const floor = new Mesh(
			new PlaneGeometry(2, 2),
			new MeshBasicMaterial({ side: FrontSide }),
		);
		floor.uuid = 'support-floor';
		floor.rotation.x = -Math.PI / 2;
		const scene = await captureScene([floor]);
		const options = geometryOptions(scene);
		const sync = buildV1ReceiverGeometry(options);
		expect(sync.ok, JSON.stringify(sync)).toBe(true);
		if (!sync.ok) return;
		const syncSupport = getV1ReceiverGeometrySupport(sync.mesh);
		expect(syncSupport).not.toBeNull();
		expect(syncSupport!.entries.length).toBeGreaterThan(0);
		expect(syncSupport!.diagnostics).toEqual([]);
		const syncLeaves = sync.mesh.cells.filter((cell) => cell.isLeaf);
		expect(syncLeaves.length).toBeGreaterThan(1);
		expect(syncSupport!.indexes[0]!.leafCount).toBeGreaterThanOrEqual(syncLeaves.length);
		expect(supportLeafArea(sync.mesh)).toBeCloseTo(receiverMeshCoveredArea(sync.mesh), 6);
		for (const cell of syncLeaves) {
			const point = interiorPoint(cell.bounds);
			const result = syncSupport!.indexes[0]!.resolvePoint({
				pointChart: point,
				pieceId: cell.cellId,
				occurrencePath: cell.occurrencePath,
				side: cell.side,
				component: cell.component,
				meshRevision: cell.meshRevision,
				domainKey: cell.domainKey,
			});
			expect(result.ok, `${cell.cellId}: ${JSON.stringify(result)}`).toBe(true);
			if (result.ok) {
				expect(result.leaf.pieces.some((piece) => piece.pieceId === cell.cellId)).toBe(true);
			}
		}

		const clock = createSliceClock({ softBudgetMs: 8, watchdogMs: 16 });
		const coop = await buildV1ReceiverGeometryCooperative(options, clock);
		expect(coop.ok, JSON.stringify(coop)).toBe(true);
		if (!coop.ok) return;
		const coopSupport = getV1ReceiverGeometrySupport(coop.mesh);
		expect(coopSupport).not.toBeNull();
		expect(coopSupport!.entries.length).toBe(syncSupport!.entries.length);
		expect(coopSupport!.diagnostics).toEqual([]);
		expect(coopSupport!.indexes[0]!.leafCount).toBe(syncSupport!.indexes[0]!.leafCount);
		expect(coopSupport!.indexes[0]!.listLeaves().map((leaf) => leaf.pieces[0]?.pieceId)).toEqual(
			syncSupport!.indexes[0]!.listLeaves().map((leaf) => leaf.pieces[0]?.pieceId),
		);
		expect(supportLeafArea(coop.mesh)).toBeCloseTo(receiverMeshCoveredArea(coop.mesh), 6);
	});
});
