/**
 * G4 Stage 6b · WS5-inventory production D1 + caustic path measurements.
 *
 * Physical heap/ArrayBuffer deltas are forced-GC observations around named
 * allocations; modeled bytes and payload sizes come from the production
 * reports, ledger and V8 serialization.
 */
import { Buffer } from 'node:buffer';
import { serialize } from 'node:v8';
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
import type { DiffuseOutcome } from '$lib/render/diffuse/host';
import type { ProductionFixture } from './fixtures';
import { median, memoryBreakdown, requireGc, settleHeap, sha256 } from './measure-common';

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
