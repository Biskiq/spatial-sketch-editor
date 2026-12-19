/**
 * G4 Stage 6b · WS5-inventory measurements.
 *
 * Physical heap deltas are forced-GC observations around named allocations;
 * accounted bytes are the production estimator or the reported ledger; clone
 * bytes are V8 structured-clone serialization sizes. None of these are peak
 * RSS: `postBuildNoGcBytes` is the heap immediately after a synchronous build
 * and before GC, and is reported as such.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { serialize } from 'node:v8';
import { buildV1ReceiverGeometry, type V1ReceiverGeometryResult } from '$lib/render/g4/receiver-v1-geometry';
import * as receiverCoverage from '$lib/render/g4/receiver-coverage';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import {
	DEFAULT_CAUSTIC_BUDGET,
	produceCaustic,
	type CausticOutcome,
	type CausticReleaseState,
	type CausticReport,
} from '$lib/render/g4/caustic-producer';
import {
	buildCausticPublication,
	type CausticPublication,
} from '$lib/render/g4/publication';
import { createCausticGenerationStore } from '$lib/render/g4/resident-generation';
import type { OpticalScene } from '$lib/render/optics/scene';
import type { DiffuseOutcome } from '$lib/render/diffuse/host';
import type { ProductionFixture } from './fixtures';

export type Gc = () => void;

export function requireGc(): Gc {
	const gc = (globalThis as { gc?: Gc }).gc;
	if (!gc) throw new Error('Run with NODE_OPTIONS=--expose-gc');
	return gc;
}

export function settleHeap(gc: Gc = requireGc()): number {
	for (let i = 0; i < 6; i++) gc();
	return process.memoryUsage().heapUsed;
}

export function heapUsed(): number {
	return process.memoryUsage().heapUsed;
}

export function memoryBreakdown(): {
	heapUsed: number;
	arrayBuffers: number;
	external: number;
	rss: number;
} {
	const usage = process.memoryUsage();
	return {
		heapUsed: usage.heapUsed,
		arrayBuffers: usage.arrayBuffers,
		external: usage.external,
		rss: usage.rss,
	};
}

export const MIB = 1024 * 1024;
export const mib = (bytes: number): number => +(bytes / MIB).toFixed(3);

function sha256(data: string): string {
	return createHash('sha256').update(data).digest('hex');
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

function timeMedian(fn: () => void, runs = 5): number {
	const times: number[] = [];
	for (let i = 0; i < runs; i++) {
		const t0 = performance.now();
		fn();
		times.push(performance.now() - t0);
	}
	return median(times);
}

export type ReceiverBuildConfig = {
	readonly label: string;
	readonly patchSizeM: number;
	readonly cellSizeM: number;
	readonly maxLeaves: number | null;
	readonly production: boolean;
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

function fieldDigest(field: {
	readonly cellIds: readonly string[];
	readonly cells: Readonly<Record<string, { readonly coveredAreaM2: number; readonly combinedValues: readonly number[]; readonly perSource: Readonly<Record<string, { readonly valuesBase: readonly number[]; readonly densityBase: readonly number[] }>> }>>;
}): string {
	const rows: unknown[] = [];
	for (const id of field.cellIds) {
		const cell = field.cells[id]!;
		const perSource = Object.keys(cell.perSource)
			.sort()
			.map((src) => [
				src,
				cell.perSource[src]!.valuesBase,
				cell.perSource[src]!.densityBase,
			]);
		rows.push([id, cell.coveredAreaM2, cell.combinedValues, perSource]);
	}
	return sha256(JSON.stringify(rows));
}

function modeledTraceTransfer(publication: CausticPublication): {
	readonly typedBytes: number;
	readonly jsonChars: number;
	readonly modeledBytes: number;
} {
	let typedBytes = 0;
	const text = JSON.stringify(publication.trace, (_key, value: unknown) => {
		if (ArrayBuffer.isView(value)) {
			typedBytes += value.byteLength;
			return null;
		}
		return value;
	});
	return { typedBytes, jsonChars: text.length, modeledBytes: typedBytes + text.length };
}

export type ProductionMeasurement = {
	readonly scene: string;
	readonly note: string;
	readonly defaultBudget: typeof DEFAULT_CAUSTIC_BUDGET;
	readonly d1: {
		readonly status: string;
		readonly reason?: string;
		readonly ms: number;
		/** Heap immediately after host.run resolves, before GC (excels ArrayBuffer storage). */
		readonly postRunNoGcHeapBytes?: number;
		readonly retainedWithPublicationHeapBytes?: number;
		readonly retainedWithPublicationArrayBufferBytes?: number;
		/** D1 host retained state after the returned publication buffers are dropped. */
		readonly hostRetainedHeapBytes?: number;
		readonly hostRetainedArrayBufferBytes?: number;
		readonly hostRetainedTotalBytes?: number;
		readonly memory: unknown;
		readonly quality?: string;
		readonly labels?: readonly string[];
	};
	readonly caustic: {
		readonly status: string;
		readonly reason?: string;
		readonly detail?: string | null;
		readonly ms: number;
		/** Heap immediately after produceCaustic resolves, before GC (excludes ArrayBuffers). */
		readonly postRunNoGcHeapBytes?: number;
		readonly postRunNoGcArrayBufferBytes?: number;
		readonly retainedHeapBytes?: number;
		readonly retainedArrayBufferBytes?: number;
		readonly retainedBytes?: number;
		readonly releaseDeltaHeapBytes?: number;
		readonly releaseDeltaArrayBufferBytes?: number;
		readonly releaseDeltaBytes?: number;
		readonly phasesMs: readonly { readonly phase: string; readonly ms: number }[];
		readonly released: CausticReleaseState | null;
		readonly report: Partial<CausticReport>;
		readonly fieldDigest?: string;
		readonly fieldBytes?: number;
	};
	readonly publication?: {
		readonly ok: boolean;
		readonly reason?: string;
		readonly buildMsMedian: number;
		readonly estimatedBytes: number;
		readonly traceCloneBytes: number;
		readonly traceCloneMs: number;
		readonly traceTransfer: ReturnType<typeof modeledTraceTransfer>;
		readonly serializedPublicationBytes: number;
	};
	/** WS3 resident-generation path used by production workers (descriptor + ID reference). */
	readonly resident?: {
		readonly ok: boolean;
		readonly reason?: string;
		readonly descriptorResidentBytes: number;
		readonly descriptorSerializedBytes: number;
		readonly descriptorJsonBytes: number;
		readonly referenceSerializedBytes: number;
		readonly referenceJsonBytes: number;
		readonly referenceCloneMs: number;
		readonly publicationEstimatedBytes: number;
		readonly residentAfterInstall: number;
		readonly residentAfterDispose: number;
	};
};

async function runProduction(fixture: ProductionFixture): Promise<{
	measurement: ProductionMeasurement;
	causticBaseline: ReturnType<typeof memoryBreakdown>;
}> {
	const gc = requireGc();
	const epoch = fixture.epoch();
	const job = {
		revision: fixture.revision,
		sources: fixture.d1Job().sources,
		reflectance: fixture.reflectance,
		options: fixture.d1Job().options,
		shading: fixture.shading,
		budget: {},
	};

	// D1 settle, measured before the caustic producer reads its closure.
	settleHeap(gc);
	const d1Baseline = memoryBreakdown();
	const d1Start = performance.now();
	let d1: DiffuseOutcome = await fixture.host.run(1, epoch, fixture.d1Job());
	const d1Ms = performance.now() - d1Start;
	const d1PostRun = memoryBreakdown();
	const d1PostNoGcHeapBytes = d1PostRun.heapUsed - d1Baseline.heapUsed;
	let d1Memory: unknown = null;
	let d1Quality: string | undefined;
	let d1Labels: readonly string[] | undefined;
	if (d1.status === 'published') {
		d1Memory = d1.result.work.memory;
		d1Quality = d1.result.quality;
		d1Labels = d1.result.labels;
	}
	const d1Status = d1.status;
	const d1Reason = 'reason' in d1 ? d1.reason : undefined;
	settleHeap(gc);
	const d1WithPublication = memoryBreakdown();
	const d1RetainedWithPublicationHeapBytes = d1WithPublication.heapUsed - d1Baseline.heapUsed;
	const d1RetainedWithPublicationArrayBufferBytes =
		d1WithPublication.arrayBuffers - d1Baseline.arrayBuffers;
	d1 = { status: 'superseded', epoch, reason: 'released' };
	settleHeap(gc);
	const d1Host = memoryBreakdown();
	const d1HostRetainedHeapBytes = d1Host.heapUsed - d1Baseline.heapUsed;
	const d1HostRetainedArrayBufferBytes = d1Host.arrayBuffers - d1Baseline.arrayBuffers;
	const d1HostRetainedTotalBytes = d1HostRetainedHeapBytes + d1HostRetainedArrayBufferBytes;
	// Read-only measurement released the publication handles; D1 host state stays live.

	settleHeap(gc);
	const causticBaseline = memoryBreakdown();
	const phases: { phase: string; ms: number }[] = [];
	let lastPhaseAt = performance.now();
	const released: CausticReleaseState[] = [];
	const causticStart = performance.now();
	let outcome: CausticOutcome = await produceCaustic(
		fixture.scene,
		fixture.host,
		2,
		epoch,
		job,
		() => false,
		{
			onPhase: (phase) => {
				const now = performance.now();
				phases.push({ phase, ms: now - lastPhaseAt });
				lastPhaseAt = now;
			},
			onReleased: (state) => released.push(state),
		},
	);
	const causticMs = performance.now() - causticStart;
	const causticPostRun = memoryBreakdown();
	const causticPostNoGcHeapBytes = causticPostRun.heapUsed - causticBaseline.heapUsed;
	const causticPostNoGcArrayBufferBytes =
		causticPostRun.arrayBuffers - causticBaseline.arrayBuffers;

	let status = outcome.status;
	let reason: string | undefined = 'reason' in outcome ? outcome.reason : undefined;
	let detail: string | undefined = 'detail' in outcome ? (outcome.detail ?? undefined) : undefined;
	let report: Partial<CausticReport> = 'report' in outcome ? outcome.report : {};

	let retainedHeapBytes: number | undefined;
	let retainedArrayBufferBytes: number | undefined;
	let retainedBytes: number | undefined;
	let fieldDigest: string | undefined;
	let fieldBytes: number | undefined;
	let publication: ProductionMeasurement['publication'];
	let resident: ProductionMeasurement['resident'];
	if (outcome.status === 'published') {
		settleHeap(gc);
		const retained = memoryBreakdown();
		retainedHeapBytes = retained.heapUsed - causticBaseline.heapUsed;
		retainedArrayBufferBytes = retained.arrayBuffers - causticBaseline.arrayBuffers;
		retainedBytes = retainedHeapBytes + retainedArrayBufferBytes;
		const candidate = outcome.candidate;
		fieldDigest = fieldDigestOf(candidate.field);
		fieldBytes = serialize(candidate.field).byteLength;
		const identity = {
			sceneRevision: fixture.revision,
			dependencies: {
				lensPresent: true,
				roughness: outcome.maxCasterRoughness,
				sizeM: outcome.report.cellSizeM ?? 0.5,
				spectrumKey: outcome.sourcesKey,
				casterKey: outcome.casterKey,
			},
			expected: outcome.identity,
			reflectance: new Map(outcome.reflectance),
		};
		const presentation = {
			...identity,
			surface: 'stage' as const,
			viewKey: 'ws5-inventory-view',
			width: 480,
			height: 300,
		};
		const buildTimes: number[] = [];
		let builtPublication: CausticPublication | null = null;
		let publicationOk = false;
		let publicationReason: string | undefined;
		for (let i = 0; i < 5; i++) {
			const start = performance.now();
			const result = buildCausticPublication(candidate, presentation);
			buildTimes.push(performance.now() - start);
			if (result.ok) {
				publicationOk = true;
				builtPublication = result.publication;
			} else {
				publicationReason = result.reason;
			}
		}
		if (builtPublication) {
			const trace = builtPublication.trace;
			const cloneStart = performance.now();
			const clonedTrace = structuredClone(trace);
			const traceCloneMs = performance.now() - cloneStart;
			void clonedTrace;
			const traceCloneBytes = serialize(trace).byteLength;
			publication = {
				ok: publicationOk,
				...(publicationReason ? { reason: publicationReason } : {}),
				buildMsMedian: median(buildTimes),
				estimatedBytes: builtPublication.estimatedBytes,
				traceCloneBytes,
				traceCloneMs,
				traceTransfer: modeledTraceTransfer(builtPublication),
				serializedPublicationBytes: serialize(builtPublication).byteLength,
			};
		} else {
			publication = {
				ok: false,
				...(publicationReason ? { reason: publicationReason } : {}),
				buildMsMedian: median(buildTimes),
				estimatedBytes: 0,
				traceCloneBytes: 0,
				traceCloneMs: 0,
				traceTransfer: { typedBytes: 0, jsonChars: 0, modeledBytes: 0 },
				serializedPublicationBytes: 0,
			};
		}
		builtPublication = null;
	}
	if (outcome.status === 'published') {
		const identity = {
			sceneRevision: fixture.revision,
			dependencies: {
				lensPresent: true,
				roughness: outcome.maxCasterRoughness,
				sizeM: outcome.report.cellSizeM ?? 0.5,
				spectrumKey: outcome.sourcesKey,
				casterKey: outcome.casterKey,
			},
			expected: outcome.identity,
			reflectance: new Map(outcome.reflectance),
		};
		const presentation = {
			...identity,
			surface: 'stage' as const,
			viewKey: 'ws5-inventory-view',
			width: 480,
			height: 300,
		};
		const store = createCausticGenerationStore();
		const descriptor = store.install(outcome, fixture.epoch());
		const residentBuilt = buildCausticPublication({ generation: descriptor }, presentation);
		const installed = store.stats().resident;
		if (residentBuilt.ok) {
			const reference = residentBuilt.publication.trace;
			const referenceCloneTimes: number[] = [];
			for (let i = 0; i < 5; i++) {
				const start = performance.now();
				const cloned = structuredClone(reference);
				referenceCloneTimes.push(performance.now() - start);
				void cloned;
			}
			resident = {
				ok: true,
				descriptorResidentBytes: descriptor.residentBytes,
				descriptorSerializedBytes: serialize(descriptor).byteLength,
				descriptorJsonBytes: Buffer.byteLength(JSON.stringify(descriptor)),
				referenceSerializedBytes: serialize(reference).byteLength,
				referenceJsonBytes: Buffer.byteLength(JSON.stringify(reference)),
				referenceCloneMs: median(referenceCloneTimes),
				publicationEstimatedBytes: residentBuilt.publication.estimatedBytes,
				residentAfterInstall: installed,
				residentAfterDispose: 0,
			};
		} else {
			resident = {
				ok: false,
				reason: residentBuilt.reason,
				descriptorResidentBytes: descriptor.residentBytes,
				descriptorSerializedBytes: serialize(descriptor).byteLength,
				descriptorJsonBytes: Buffer.byteLength(JSON.stringify(descriptor)),
				referenceSerializedBytes: 0,
				referenceJsonBytes: 0,
				referenceCloneMs: 0,
				publicationEstimatedBytes: 0,
				residentAfterInstall: installed,
				residentAfterDispose: 0,
			};
		}
		store.dispose();
		resident = { ...resident, residentAfterDispose: store.stats().resident };
	}

	// The caller measures release after this frame returns: conservative stack
	// scanning can keep this frame's temporary references alive until then.
	outcome = { status: 'superseded', epoch, reason: 'released' };

	return {
		causticBaseline,
		measurement: {
			scene: fixture.name,
			note: fixture.note,
			defaultBudget: DEFAULT_CAUSTIC_BUDGET,
			d1: {
				status: d1Status,
				...(d1Reason ? { reason: d1Reason } : {}),
				ms: d1Ms,
				postRunNoGcHeapBytes: d1PostNoGcHeapBytes,
				retainedWithPublicationHeapBytes: d1RetainedWithPublicationHeapBytes,
				retainedWithPublicationArrayBufferBytes: d1RetainedWithPublicationArrayBufferBytes,
				hostRetainedHeapBytes: d1HostRetainedHeapBytes,
				hostRetainedArrayBufferBytes: d1HostRetainedArrayBufferBytes,
				hostRetainedTotalBytes: d1HostRetainedTotalBytes,
				memory: d1Memory,
				...(d1Quality ? { quality: d1Quality } : {}),
				...(d1Labels ? { labels: d1Labels } : {}),
			},
			caustic: {
				status,
				...(reason ? { reason } : {}),
				...(detail ? { detail } : {}),
				ms: causticMs,
				postRunNoGcHeapBytes: causticPostNoGcHeapBytes,
				postRunNoGcArrayBufferBytes: causticPostNoGcArrayBufferBytes,
				...(retainedHeapBytes !== undefined ? { retainedHeapBytes } : {}),
				...(retainedArrayBufferBytes !== undefined ? { retainedArrayBufferBytes } : {}),
				...(retainedBytes !== undefined ? { retainedBytes } : {}),
				phasesMs: phases,
				released: released.at(-1) ?? null,
				report,
				...(fieldDigest ? { fieldDigest } : {}),
				...(fieldBytes !== undefined ? { fieldBytes } : {}),
			},
			...(publication ? { publication } : {}),
			...(resident ? { resident } : {}),
		},
	};
}

export async function measureProduction(fixture: ProductionFixture): Promise<ProductionMeasurement> {
	const gc = requireGc();
	const { measurement, causticBaseline } = await runProduction(fixture);
	settleHeap(gc);
	const after = memoryBreakdown();
	const releaseDeltaHeapBytes = after.heapUsed - causticBaseline.heapUsed;
	const releaseDeltaArrayBufferBytes = after.arrayBuffers - causticBaseline.arrayBuffers;
	return {
		...measurement,
		caustic: {
			...measurement.caustic,
			releaseDeltaHeapBytes,
			releaseDeltaArrayBufferBytes,
			releaseDeltaBytes: releaseDeltaHeapBytes + releaseDeltaArrayBufferBytes,
		},
	};
}

function fieldDigestOf(field: Parameters<typeof fieldDigest>[0]): string {
	return fieldDigest(field);
}
