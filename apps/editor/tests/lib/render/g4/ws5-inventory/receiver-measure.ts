/**
 * G4 Stage 6b · WS5-inventory receiver build measurements.
 *
 * Physical heap deltas are forced-GC observations around named allocations;
 * accounted bytes are the production estimator and reported ledger. None of
 * these are peak RSS.
 */
import { serialize } from 'node:v8';
import { buildV1ReceiverGeometry, type V1ReceiverGeometryResult } from '$lib/render/g4/receiver-v1-geometry';
import * as receiverCoverage from '$lib/render/g4/receiver-coverage';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import type { OpticalScene } from '$lib/render/optics/scene';
import { heapUsed, requireGc, settleHeap, sha256, timeMedian, type Gc } from './measure-common';

export type ReceiverBuildConfig = {
	readonly label: string;
	readonly patchSizeM: number;
	readonly cellSizeM: number;
	readonly maxLeaves: number | null;
};

export type ReceiverBuildMeasurement = {
	readonly config: ReceiverBuildConfig;
	readonly ok: boolean;
	readonly reason?: string;
	readonly message?: string;
	readonly buildMs?: number;
	readonly postBuildNoGcBytes?: number;
	readonly retainedAllBytes?: number;
	readonly retainedMeshOnlyBytes?: number;
	readonly wrapperBytes?: number;
	readonly releaseDeltaBytes?: number;
	readonly leaves?: number;
	readonly cells?: number;
	readonly faceLinks?: number;
	readonly fragments?: number;
	readonly components?: number;
	readonly componentCellRefs?: number;
	readonly neighborKeys?: number;
	readonly neighborRefs?: number;
	readonly patchBindings?: number;
	readonly bindingTriangles?: number;
	readonly leafPatchKeys?: number;
	readonly coveredAreaM2?: number;
	readonly estimatedBytes?: number;
	readonly wrapperAccountedBytes?: number;
	readonly receiverAccountedBytes?: number;
	readonly meshAmplification?: number | null;
	readonly allAmplification?: number | null;
	readonly bytesPerLeaf?: number;
	readonly accountingPassMs?: number | null;
	readonly cloneMs?: number;
	readonly serialized?: {
		readonly meshBytes: number;
		readonly cellsBytes: number;
		readonly faceLinksBytes: number;
		readonly neighborsBytes: number;
		readonly bindingsBytes: number;
		readonly leafPatchKeysBytes: number;
	};
	readonly digests?: {
		readonly cells: string;
		readonly cellIdentity: string;
		readonly faceLinks: string;
		readonly neighbors: string;
		readonly bindings: string;
		readonly leafPatchKeys: string;
		readonly geometry: string;
		readonly topologyIdentity: string;
	};
};

function receiverAccountedFields(built: unknown): {
	readonly wrapperAccountedBytes?: number;
	readonly receiverAccountedBytes?: number;
} {
	const result = built as {
		readonly wrapperAccountedBytes?: number;
		readonly accountedBytes?: number;
	};
	return {
		wrapperAccountedBytes: result.wrapperAccountedBytes,
		receiverAccountedBytes: result.accountedBytes,
	};
}

function digestsOf(
	mesh: ReceiverMesh,
	built: Extract<V1ReceiverGeometryResult, { ok: true }>,
): NonNullable<ReceiverBuildMeasurement['digests']> {
	const cells = sha256(
		JSON.stringify(
			mesh.cells.map((cell) => [
				cell.cellId,
				cell.baseCellId,
				cell.domainKey,
				cell.occurrencePath,
				cell.side,
				cell.component,
				cell.chartKey,
				cell.barrierGroup,
				cell.bounds,
				cell.polygon,
				cell.chartAreaScaleM2,
				cell.geometricAreaM2,
				cell.coveredAreaM2,
				cell.supportErrorM2,
				cell.coverageErrorM2,
				cell.coverageMethod,
				cell.centroidChart,
				cell.connectedComponentId,
				cell.boundary,
				cell.isLeaf,
				cell.depth,
				cell.parentCellId,
				cell.childCellIds,
			]),
		),
	);
	const cellIdentity = sha256(
		JSON.stringify(
			mesh.cells.map((cell) => [
				cell.cellId,
				cell.baseCellId,
				cell.domainKey,
				cell.occurrencePath,
				cell.side,
				cell.component,
				cell.chartKey,
				cell.barrierGroup,
				cell.bounds,
				cell.polygon,
				cell.isLeaf,
				cell.depth,
				cell.parentCellId,
				cell.childCellIds,
			]),
		),
	);
	const faceLinks = sha256(
		JSON.stringify(
			mesh.faceLinks.map((link) => [
				link.linkId,
				link.cellA,
				link.cellB,
				link.sharedEdgeLengthM,
				link.centerToFaceA,
				link.centerToFaceB,
				link.centroidDistanceM,
				link.fragments,
				link.acrossProvedSeam,
			]),
		),
	);
	const neighbors = sha256(
		JSON.stringify(
			Object.keys(mesh.neighbors)
				.sort()
				.map((key) => [key, mesh.neighbors[key]]),
		),
	);
	const bindings = sha256(
		JSON.stringify(
			built.patchBindings.map((binding) => [
				binding.patchKey,
				binding.path,
				binding.range,
				binding.side,
				binding.parity,
				binding.material,
				binding.chartId,
				binding.chartKey,
				binding.component,
				binding.barrierGroup,
				binding.chartAreaScaleM2,
				binding.area,
				binding.triangles,
				binding.frame,
			]),
		),
	);
	const leafPatchKeys = sha256(
		JSON.stringify(
			Object.keys(built.leafPatchKeys)
				.sort()
				.map((key) => [key, built.leafPatchKeys[key]]),
		),
	);
	return {
		cells,
		cellIdentity,
		faceLinks,
		neighbors,
		bindings,
		leafPatchKeys,
		geometry: sha256([cells, faceLinks, neighbors, bindings, leafPatchKeys].join('|')),
		topologyIdentity: sha256(
			[cellIdentity, faceLinks, neighbors, bindings, leafPatchKeys].join('|'),
		),
	};
}

export function measureReceiverBuild(
	scene: OpticalScene,
	config: ReceiverBuildConfig,
	gc: Gc = requireGc(),
): ReceiverBuildMeasurement {
	const baseline = settleHeap(gc);
	const t0 = performance.now();
	let built: V1ReceiverGeometryResult = buildV1ReceiverGeometry({
		scene,
		partitionGeneration: `ws5-inventory:${config.label}`,
		coverageRevision: 'ws5-inventory',
		contactRevision: 'ws5-inventory',
		patchSizeM: config.patchSizeM,
		cellSizeM: config.cellSizeM,
		...(config.maxLeaves !== null ? { maxLeaves: config.maxLeaves } : {}),
	});
	const buildMs = performance.now() - t0;
	const postBuildNoGcBytes = heapUsed() - baseline;
	if (!built.ok) {
		const result: ReceiverBuildMeasurement = {
			config,
			ok: false,
			reason: built.reason,
			message: built.message,
			buildMs,
			postBuildNoGcBytes,
		};
		built = null as unknown as V1ReceiverGeometryResult;
		settleHeap(gc);
		return result;
	}

	let retainedAllBytes = 0;
	let retainedMeshOnlyBytes = 0;
	let leafCount = 0;
	let cellCount = 0;
	let faceLinkCount = 0;
	let bindingCount = 0;
	let leafPatchKeyCount = 0;
	let coveredAreaM2 = 0;
	let estimatedBytes = 0;
	let wrapperAccountedBytes: number | undefined;
	let receiverAccountedBytes: number | undefined;
	let accountingPassMs: number | null = null;
	let cloneMs = 0;
	let serialized: ReceiverBuildMeasurement['serialized'];
	let digests: ReceiverBuildMeasurement['digests'];
	let fragmentCount = 0;
	let componentCount = 0;
	let componentCellRefs = 0;
	let neighborKeys = 0;
	let neighborRefs = 0;
	let bindingTriangles = 0;

	// Heap windows are scoped so temporary clones and wrapper references are
	// unreachable before the mesh-only and release deltas are read.
	{
		let wrapper: Extract<V1ReceiverGeometryResult, { ok: true }> | null = built;
		let mesh: ReceiverMesh = wrapper.mesh;
		const leafCells = mesh.cells.filter((cell) => cell.isLeaf);
		leafCount = leafCells.length;
		cellCount = mesh.cells.length;
		faceLinkCount = mesh.faceLinks.length;
		bindingCount = wrapper.patchBindings.length;
		leafPatchKeyCount = Object.keys(wrapper.leafPatchKeys).length;
		coveredAreaM2 = leafCells.reduce((sum, cell) => sum + cell.coveredAreaM2, 0);
		estimatedBytes = mesh.estimatedBytes;
		// Keep only primitive numbers: a live reference to the wrapper result
		// would keep the wrapper reachable during the mesh-only heap window.
		const accountedFields = receiverAccountedFields(built);
		wrapperAccountedBytes = accountedFields.wrapperAccountedBytes;
		receiverAccountedBytes = accountedFields.receiverAccountedBytes;
		retainedAllBytes = settleHeap(gc) - baseline;

		fragmentCount = mesh.faceLinks.reduce((sum, link) => sum + link.fragments.length, 0);
		componentCount = mesh.components.length;
		componentCellRefs = mesh.components.reduce((sum, component) => sum + component.cellIds.length, 0);
		neighborKeys = Object.keys(mesh.neighbors).length;
		neighborRefs = Object.values(mesh.neighbors).reduce((sum, list) => sum + list.length, 0);
		bindingTriangles = wrapper.patchBindings.reduce((sum, binding) => sum + binding.triangles.length, 0);

		serialized = {
			meshBytes: serialize(mesh).byteLength,
			cellsBytes: serialize(mesh.cells).byteLength,
			faceLinksBytes: serialize(mesh.faceLinks).byteLength,
			neighborsBytes: serialize(mesh.neighbors).byteLength,
			bindingsBytes: serialize(wrapper.patchBindings).byteLength,
			leafPatchKeysBytes: serialize(wrapper.leafPatchKeys).byteLength,
		};
		digests = digestsOf(mesh, wrapper);
		// The calibrated traversal helper exists only after the WS5 change; the
		// baseline estimator is read through the same `mesh.estimatedBytes` field.
		const account = (receiverCoverage as { receiverMeshAccountedBytes?: (mesh: ReceiverMesh) => number }).receiverMeshAccountedBytes;
		if (typeof account === 'function') {
			accountingPassMs = timeMedian(() => {
				account(mesh);
			});
		}
		// Drop the wrapper (patch bindings, summaries, leafPatchKeys) but keep the mesh.
		built = null as unknown as V1ReceiverGeometryResult;
		wrapper = null;
		retainedMeshOnlyBytes = settleHeap(gc) - baseline;

		// Clone timing happens after both heap windows so the clone cannot
		// contaminate the retained mesh observation. The caller measures release
		// after this frame is gone (conservative stack scanning keeps dead locals).
		{
			const cloneStart = performance.now();
			const cloned = structuredClone(mesh);
			cloneMs = performance.now() - cloneStart;
			void cloned;
		}
		mesh = null as unknown as ReceiverMesh;
	}

	return {
		config,
		ok: true,
		buildMs,
		postBuildNoGcBytes,
		retainedAllBytes,
		retainedMeshOnlyBytes,
		wrapperBytes: Math.max(0, retainedAllBytes - retainedMeshOnlyBytes),
		leaves: leafCount,
		cells: cellCount,
		faceLinks: faceLinkCount,
		fragments: fragmentCount,
		components: componentCount,
		componentCellRefs,
		neighborKeys,
		neighborRefs,
		patchBindings: bindingCount,
		bindingTriangles,
		leafPatchKeys: leafPatchKeyCount,
		coveredAreaM2,
		estimatedBytes,
		...(wrapperAccountedBytes !== undefined ? { wrapperAccountedBytes } : {}),
		...(receiverAccountedBytes !== undefined ? { receiverAccountedBytes } : {}),
		meshAmplification: estimatedBytes > 0 ? retainedMeshOnlyBytes / estimatedBytes : null,
		allAmplification: estimatedBytes > 0 ? retainedAllBytes / estimatedBytes : null,
		bytesPerLeaf: leafCount > 0 ? retainedAllBytes / leafCount : undefined,
		accountingPassMs,
		cloneMs,
		serialized,
		digests,
	};
}


export type RepeatedBuildRow = {
	readonly cycle: number;
	readonly ok: boolean;
	readonly reason?: string;
	readonly buildMs: number;
	readonly retainedBytes: number;
	readonly releasedDeltaBytes: number;
	readonly leaves: number;
};

export function measureRepeatedBuilds(
	scene: OpticalScene,
	config: ReceiverBuildConfig,
	cycles = 5,
	gc: Gc = requireGc(),
): {
	readonly cycles: number;
	readonly rows: readonly RepeatedBuildRow[];
	readonly retainedTrendBytes: number;
	readonly maxReleasedDeltaBytes: number;
} {
	const baseline = settleHeap(gc);
	const rows: RepeatedBuildRow[] = [];
	for (let cycle = 0; cycle < cycles; cycle++) {
		const t0 = performance.now();
		let built: V1ReceiverGeometryResult = buildV1ReceiverGeometry({
			scene,
			partitionGeneration: `ws5-repeat:${config.label}`,
			coverageRevision: 'ws5-inventory',
			contactRevision: 'ws5-inventory',
			patchSizeM: config.patchSizeM,
			cellSizeM: config.cellSizeM,
			...(config.maxLeaves !== null ? { maxLeaves: config.maxLeaves } : {}),
		});
		const buildMs = performance.now() - t0;
		if (!built.ok) {
			rows.push({ cycle, ok: false, reason: built.reason, buildMs, retainedBytes: 0, releasedDeltaBytes: 0, leaves: 0 });
			settleHeap(gc);
			continue;
		}
		const leaves = built.mesh.leafCount;
		const retainedBytes = settleHeap(gc) - baseline;
		built = null as unknown as V1ReceiverGeometryResult;
		const releasedDeltaBytes = settleHeap(gc) - baseline;
		rows.push({ cycle, ok: true, buildMs, retainedBytes, releasedDeltaBytes, leaves });
	}
	const okRows = rows.filter((row) => row.ok);
	return {
		cycles,
		rows,
		retainedTrendBytes:
			okRows.length >= 2 ? okRows[okRows.length - 1]!.retainedBytes - okRows[0]!.retainedBytes : 0,
		maxReleasedDeltaBytes: okRows.reduce((max, row) => Math.max(max, row.releasedDeltaBytes), 0),
	};
}
