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
	createAcceptedDomain,
	getRegisteredDomainSupportDiagnostics,
	getRegisteredDomainSupportIndexes,
	resolveDomainSupportPoint,
	type DomainPartition,
} from '$lib/render/g4/domain';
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
import { makeSnapshot, makeWorkedExampleDomain } from '../g4-fixtures';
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

	it('returns null gracefully for legacy unregistered meshes and records quadrature diagnostics', () => {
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
		expect(registration!.entries).toHaveLength(0);
		expect(registration!.diagnostics.map((entry) => entry.reason)).toContain(
			'quadrature-support-unavailable',
		);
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
