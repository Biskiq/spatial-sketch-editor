/**
 * G4 Stage 2c · progressive receiver delivery, deferred milestone reconstruction,
 * C9 full-history bandwidth re-evaluation and single capacity/lifetime authority.
 *
 * Raw unsmoothed flux accumulates across progressive chunks. Milestones rebuild
 * the deferred reconstruction from the entire retained history at the current
 * cumulative `N_i`; previously smoothed sub-batches are never blended. Every
 * allocation is admitted before typed arrays are created, and old + new
 * generations are charged together during atomic swaps.
 */
import type { OpticalCapacity, CapacityLease } from '../optics/capacity';
import { OPTICAL_CPU_TRIAL_BYTES, OPTICAL_GPU_TRIAL_BYTES } from '../optics/capacity';
import type { AllocationEntry, AllocationPlan } from './allocation';
import { basisLayoutKey, type BasisLayout } from './basis-layout';
import { compareCodeUnits, freezeContract } from './contract';
import { isRegisteredClosedRoot, type ClosedRootRecord } from './incident-history';
import {
	admitResidentHoldingInternal,
	type OwnershipLedger,
	type ResidentHoldingHandle,
} from './ownership';
import type { AcceptedSnapshot } from './snapshot';
import type { QualifiedUnitConversion, SourceUnits } from './units';
import {
	projectFunctionalVector,
	type ScopedFunctional,
	type SpectralDualMapper,
} from './measure-types';
import {
	resolveReceiverRootFragment,
	verifyRawReceiverFieldScaling,
	verifyReconstructedFieldScaling,
	type ReceiverHistoryEvent,
	type ReceiverHistoryRootScore,
	type ResolvedReceiverHistory,
} from './receiver-bridge';
import type { BandwidthPlan } from './receiver-bandwidth';
import { isRegisteredReceiverMesh, type ReceiverMesh } from './receiver-coverage';
import {
	buildDeferredReconstructionField,
	type NeumannOptions,
	type RawReceiverCellSource,
	type RawReceiverField,
	type RawReceiverFieldCell,
	type RawReceiverFieldSource,
	type ReconstructedReceiverField,
	type ReconstructionMethod,
	type SinkhornOptions,
} from './receiver-reconstruction';
import {
	evaluateWs6Progress,
	WS6_CANONICAL_COMMIT_ROOTS,
	type Ws6ProductionPlan,
	type Ws6Progress,
} from './ws6-allocation';
import type { Ws6MilestoneReplyFlags } from './ws6-delivery';

export const PROGRESSIVE_EVENT_METADATA_BYTES = 128;
export const PROGRESSIVE_ROOT_SCORE_METADATA_BYTES = 96;
export const PROGRESSIVE_CHUNK_FIXED_BYTES = 1024;

export type ProgressiveByteEstimate = {
	readonly cpu: number;
	readonly gpu: number;
	readonly typedArrayBytes: number;
	readonly metadataBytes: number;
	readonly breakdown: {
		readonly fluxArrays: number;
		readonly eventStore: number;
		readonly rootScoreTable: number;
		readonly mesh: number;
		readonly wrapper: number;
	};
};

export type ProgressiveSourceConfig = {
	readonly sourceId: string;
	readonly baseGain: number;
	/** Planned total roots N_i for this source (including misses). */
	readonly roots: number;
};

/**
 * Optional WS6-correct plan binding. When present, chunks must be canonical
 * 256-root aligned continuations of the plan's per-replicate prefix, and every
 * milestone carries an evaluated progress label (`first`/`refining`/`settled`/
 * `limited`) or refuses as withheld without overwriting prior publication.
 */
export type ProgressiveWs6PlanBinding = {
	readonly plan: Ws6ProductionPlan;
	readonly realizationKey: string;
	readonly continuationId?: string;
	/** sourceId → replicateId → plan replicate index. Required when R > 1. */
	readonly replicateIndexBySource?: Readonly<
		Record<string, Readonly<Record<string, number>>>
	>;
	readonly flags?: Ws6MilestoneReplyFlags;
};

export type ProgressiveSessionOptions = {
	readonly mesh: ReceiverMesh;
	readonly layout: BasisLayout;
	readonly sourceUnits: SourceUnits;
	readonly functional?: ScopedFunctional;
	readonly channelSignedness?: readonly boolean[];
	readonly spectralDualMap?: SpectralDualMapper;
	readonly unitConversion?: QualifiedUnitConversion;
	readonly expectedSpectrumKey?: string;
	readonly sources: readonly ProgressiveSourceConfig[];
	readonly method: ReconstructionMethod;
	readonly bandwidthPlan?: BandwidthPlan;
	readonly ownership: OwnershipLedger;
	readonly snapshot: AcceptedSnapshot;
	readonly capacity: OpticalCapacity;
	readonly capacityOwner?: string;
	readonly maxEventCount?: number;
	readonly maxRootScoreEntries?: number;
	/** Accounted receiver wrapper bytes (bindings, leaf patch keys) when held with the mesh. */
	readonly wrapperBytes?: number;
	readonly neumann?: NeumannOptions;
	readonly sinkhorn?: SinkhornOptions;
	readonly certifiedMaxCollapsedFraction?: number;
	readonly certifiedMaxInheritedCountFraction?: number;
	/** WS6-correct production plan binding and progress labels. */
	readonly ws6?: ProgressiveWs6PlanBinding;
};

export type ProgressiveSessionStatus = {
	readonly released: boolean;
	readonly releaseReason: 'store-released' | 'snapshot-released' | null;
	readonly activeChunk: {
		readonly chunkId: string;
		readonly sourceId: string;
		readonly replicateId: string;
		readonly received: number;
		readonly count: number;
		readonly cancelled: boolean;
		readonly bytes: number;
	} | null;
	readonly currentGeneration: {
		readonly generation: number;
		readonly milestoneId: string;
		readonly bytes: number;
		readonly handleId: string;
	} | null;
	readonly rootsBySource: Readonly<Record<string, number>>;
	readonly typedArrayBytes: number;
	readonly ledgerBytes: number;
	readonly sessionBytes: number;
	readonly capacity: ReturnType<OpticalCapacity['stats']>;
	readonly ownership: ReturnType<OwnershipLedger['getStatus']>;
};

export type ProgressiveChunkResult =
	| { readonly ok: true; readonly chunkId: string; readonly bytes: number }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly stage?: string;
			readonly requiredBytes?: number;
	  };

export type ProgressiveRootResult =
	| { readonly ok: true; readonly received: number; readonly count: number }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type ProgressiveSettleResult =
	| {
			readonly ok: true;
			readonly status: 'committed' | 'cancelled';
			readonly committed: boolean;
			readonly rootsBySource: Readonly<Record<string, number>>;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type ProgressiveMilestoneResult =
	| {
			readonly ok: true;
			readonly generation: number;
			readonly milestoneId: string;
			readonly rawField: RawReceiverField;
			readonly field: ReconstructedReceiverField;
			readonly rootsBySource: Readonly<Record<string, number>>;
			readonly generationBytes: number;
			readonly swapPeakBytes: number;
			readonly coexistenceBytes: number;
			/** Present when the session is bound to a WS6 production plan. */
			readonly ws6Progress?: Ws6Progress;
	  }
	| {
			readonly ok: false;
			readonly status?: 'withheld' | 'unavailable';
			readonly reason: string;
			readonly message: string;
			readonly stage?: string;
			readonly requiredBytes?: number;
	  };

export type ProgressiveReadResult =
	| {
			readonly ok: true;
			readonly generation: number;
			readonly milestoneId: string;
			readonly rawField: RawReceiverField;
			readonly field: ReconstructedReceiverField;
			readonly rootsBySource: Readonly<Record<string, number>>;
			readonly bytes: number;
			readonly ws6Progress?: Ws6Progress;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type ProgressiveActiveHandles = {
	readonly activeChunk: ResidentHoldingHandle | null;
	readonly currentGeneration: ResidentHoldingHandle | null;
};

export type ProgressiveSession = {
	readonly contract: 'g4-progressive-receiver-session/v1';
	readonly sessionId: string;
	readonly estimate: ProgressiveByteEstimate;
	readonly residentHandle: ResidentHoldingHandle;
	beginChunk(input: {
		readonly sourceId: string;
		readonly replicateId: string;
		readonly firstOrdinal: number;
		readonly count: number;
	}): ProgressiveChunkResult;
	addRoot(root: ClosedRootRecord): ProgressiveRootResult;
	cancelChunk(): { readonly ok: boolean; readonly status: string };
	settleChunk(): ProgressiveSettleResult;
	dropWorker(): { readonly ok: true; readonly dropped: boolean; readonly releasedBytes: number };
	publishMilestone(input?: { readonly milestoneId?: string }): ProgressiveMilestoneResult;
	readCurrent(): ProgressiveReadResult;
	readHistory():
		| { readonly ok: true; readonly history: ResolvedReceiverHistory }
		| { readonly ok: false; readonly reason: string; readonly message: string };
	getStatus(): ProgressiveSessionStatus;
	/** Actual registered handles for external ownership release/diagnostics. */
	getActiveHandles(): ProgressiveActiveHandles;
	release(): { readonly ok: boolean; readonly status?: string; readonly reason?: string };
};

export function estimateProgressiveSessionBytes(input: {
	readonly mesh: ReceiverMesh;
	readonly dimension: number;
	readonly sourceCount: number;
	readonly plannedRootsTotal: number;
	readonly maxEventCount?: number;
	readonly maxRootScoreEntries?: number;
	readonly wrapperBytes?: number;
}): ProgressiveByteEstimate {
	const leaves = input.mesh.cells.filter((cell) => cell.isLeaf).length;
	const dimension = Math.max(1, input.dimension);
	const sourceCount = Math.max(1, input.sourceCount);
	const plannedRootsTotal = Math.max(1, input.plannedRootsTotal);
	const maxEvents = Math.max(1, input.maxEventCount ?? plannedRootsTotal);
	const maxRootScores = Math.max(
		1,
		input.maxRootScoreEntries ?? plannedRootsTotal * Math.min(Math.max(1, leaves), 4),
	);
	const fluxArrays = sourceCount * leaves * dimension * 8 * 2;
	const eventArrayBytes = maxEvents * dimension * 8;
	const eventMetadataBytes = maxEvents * PROGRESSIVE_EVENT_METADATA_BYTES;
	const eventStore = eventArrayBytes + eventMetadataBytes;
	const rootArrayBytes = maxRootScores * dimension * 8;
	const rootMetadataBytes = maxRootScores * PROGRESSIVE_ROOT_SCORE_METADATA_BYTES;
	const rootScoreTable = rootArrayBytes + rootMetadataBytes;
	const mesh = Math.max(0, Math.ceil(input.mesh.estimatedBytes));
	const wrapper = Math.max(0, Math.ceil(input.wrapperBytes ?? 0));
	const typedArrayBytes = fluxArrays + eventArrayBytes + rootArrayBytes;
	const metadataBytes = eventMetadataBytes + rootMetadataBytes + mesh + wrapper;
	const cpu = fluxArrays + eventStore + rootScoreTable + mesh + wrapper;
	return freezeContract({
		cpu,
		gpu: 0,
		typedArrayBytes,
		metadataBytes,
		breakdown: { fluxArrays, eventStore, rootScoreTable, mesh, wrapper },
	});
}

export function estimateGenerationBytes(input: {
	readonly leafCount: number;
	readonly sourceCount: number;
	readonly dimension: number;
}): { readonly cpu: number; readonly gpu: number; readonly metadataBytes: number } {
	const leaves = Math.max(1, input.leafCount);
	const sources = Math.max(1, input.sourceCount);
	const dimension = Math.max(1, input.dimension);
	const rawBytes = leaves * sources * (3 * dimension * 8 + 160) + leaves * 96 + sources * 96;
	const reconstructedBytes =
		leaves * sources * (2 * dimension * 8 + 160) +
		leaves * (dimension * 8 + 192) +
		sources * (3 * dimension * 8 + leaves * 24 + 224);
	const cpu = rawBytes + reconstructedBytes;
	return freezeContract({ cpu, gpu: 0, metadataBytes: cpu });
}

export function estimateScratchBytes(input: {
	readonly leafCount: number;
	readonly sourceCount: number;
	readonly dimension: number;
}): number {
	const leaves = Math.max(1, input.leafCount);
	const sources = Math.max(1, input.sourceCount);
	const dimension = Math.max(1, input.dimension);
	return leaves * sources * dimension * 8 * 8 + leaves * 512 + 4096;
}

function makePlan(planId: string, entries: readonly AllocationEntry[]): AllocationPlan {
	return freezeContract({
		planVersion: 2 as const,
		planId,
		phases: [
			{ name: 'stage', active: true, entryIds: entries.map((entry) => entry.id) },
			{ name: 'commit', active: true, entryIds: entries.map((entry) => entry.id) },
		],
		entries,
		ceilings: { cpu: OPTICAL_CPU_TRIAL_BYTES, gpu: OPTICAL_GPU_TRIAL_BYTES },
		headroomBytes: 0,
		sharedHeadroomOwner: 'g4-ledger',
		streaming: true,
	});
}

function entry(input: {
	readonly id: string;
	readonly category: AllocationEntry['category'];
	readonly bytes: number;
	readonly generationKey: string;
	readonly generationState: AllocationEntry['generationState'];
	readonly provenance: string;
}): AllocationEntry {
	return freezeContract({
		id: input.id,
		domain: 'cpu' as const,
		category: input.category,
		kind: 'independent' as const,
		bytes: input.bytes,
		generationKey: input.generationKey,
		generationState: input.generationState,
		provenance: input.provenance,
		live: true,
	});
}

type ActiveChunk = {
	readonly chunkId: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	received: number;
	cancelled: boolean;
	readonly stagedFlux: Map<string, Float64Array>;
	readonly stagedAbs: Map<string, Float64Array>;
	readonly stagedEvents: ReceiverHistoryEvent[];
	readonly stagedRootScores: Map<string, Map<string, Float64Array>>;
	readonly stagedRootIds: Set<string>;
	stagedRootScoreEntries: number;
	stagedMisses: number;
	stagedOmittedMassBound: number;
	readonly lease: CapacityLease;
	readonly handle: ResidentHoldingHandle;
	readonly bytes: number;
	released: boolean;
};

type PublishedGeneration = {
	readonly generation: number;
	readonly milestoneId: string;
	rawField: RawReceiverField | null;
	field: ReconstructedReceiverField | null;
	readonly handle: ResidentHoldingHandle;
	readonly lease: CapacityLease;
	readonly bytes: number;
	readonly rootsBySource: Readonly<Record<string, number>>;
	readonly ws6Progress?: Ws6Progress;
	released: boolean;
};

let sessionSequence = 0;

export function createProgressiveReceiverSession(options: ProgressiveSessionOptions):
	| { readonly ok: true; readonly session: ProgressiveSession }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly stage?: string;
			readonly requiredBytes?: number;
			readonly refusal?: unknown;
	  } {
	const { mesh, layout, ownership, snapshot, capacity } = options;
	if (!isRegisteredReceiverMesh(mesh))
		return {
			ok: false,
			reason: 'unregistered-receiver-mesh',
			message: 'Progressive session requires a registered ReceiverMesh.',
		};
	if (!layout || !Number.isInteger(layout.dimension) || layout.dimension <= 0)
		return {
			ok: false,
			reason: 'invalid-basis-layout',
			message: 'Progressive session requires a valid BasisLayout.',
		};
	if (!Array.isArray(options.sources) || options.sources.length === 0)
		return {
			ok: false,
			reason: 'empty-sources',
			message: 'Progressive session requires at least one source.',
		};
	const sourceIds = options.sources.map((source) => source.sourceId);
	if (new Set(sourceIds).size !== sourceIds.length)
		return {
			ok: false,
			reason: 'duplicate-source',
			message: 'Progressive session source ids must be unique.',
		};
	for (const source of options.sources) {
		if (
			typeof source.sourceId !== 'string' ||
			source.sourceId.length === 0 ||
			!Number.isInteger(source.roots) ||
			source.roots <= 0 ||
			!Number.isFinite(source.baseGain) ||
			source.baseGain < 0
		)
			return {
				ok: false,
				reason: 'invalid-source-config',
				message: `Source ${String(source.sourceId)} needs positive integer roots and a finite nonnegative base gain.`,
			};
	}
	const ws6 = options.ws6;
	const ws6CommittedBySource: Record<string, number[]> | null = ws6 ? {} : null;
	if (ws6) {
		if (ws6.plan.contract !== 'g4-ws6-production-plan/v1')
			return {
				ok: false,
				reason: 'ws6-invalid-plan',
				message: 'Progressive session requires a WS6 production plan contract.',
			};
		const planIds = ws6.plan.sources.map((source) => source.sourceId).sort(compareCodeUnits);
		const configIds = [...sourceIds].sort(compareCodeUnits);
		if (
			planIds.length !== configIds.length ||
			planIds.some((id, i) => id !== configIds[i])
		)
			return {
				ok: false,
				reason: 'ws6-source-mismatch',
				message: 'WS6 plan sources must match the configured progressive sources exactly.',
			};
		for (const source of ws6.plan.sources) {
			const config = options.sources.find((c) => c.sourceId === source.sourceId)!;
			if (config.roots !== source.targetRoots)
				return {
					ok: false,
					reason: 'ws6-plan-mismatch',
					message: `WS6 plan target ${source.targetRoots} differs from configured roots ${config.roots} for ${source.sourceId}.`,
				};
			ws6CommittedBySource![source.sourceId] = new Array<number>(ws6.plan.replicateCount).fill(0);
		}
	}
	if (!ownership.isCurrentSnapshot(snapshot))
		return {
			ok: false,
			reason: 'snapshot-released',
			message: 'Snapshot is not current for this ownership ledger.',
		};
	const leaves = mesh.cells.filter((cell) => cell.isLeaf);
	if (leaves.length === 0)
		return {
			ok: false,
			reason: 'empty-mesh',
			message: 'Progressive session requires receiver leaf cells.',
		};
	const functional: ScopedFunctional = options.functional ?? { kind: 'basis-channels' };
	const unitsProbe = projectFunctionalVector(
		new Array(layout.dimension).fill(0),
		layout,
		functional,
	);
	if (!unitsProbe.ok)
		return {
			ok: false,
			reason: 'invalid-functional',
			message: 'Functional projection is invalid for this basis layout.',
		};
	const dimension = unitsProbe.value.values.length;
	const channelUnits = unitsProbe.value.units;
	const channelSignedness =
		options.channelSignedness !== undefined
			? [...options.channelSignedness]
			: functional.kind === 'basis-channels'
				? layout.channels.map((channel) => channel.signed === true)
				: new Array<boolean>(dimension).fill(false);
	const plannedRootsTotal = options.sources.reduce((sum, source) => sum + source.roots, 0);
	const estimate = estimateProgressiveSessionBytes({
		mesh,
		dimension,
		sourceCount: options.sources.length,
		plannedRootsTotal,
		...(options.maxEventCount !== undefined ? { maxEventCount: options.maxEventCount } : {}),
		...(options.maxRootScoreEntries !== undefined
			? { maxRootScoreEntries: options.maxRootScoreEntries }
			: {}),
		...(options.wrapperBytes !== undefined ? { wrapperBytes: options.wrapperBytes } : {}),
	});
	const owner = options.capacityOwner ?? 'g4-receiver-progressive';
	const ownerToken = { owner };
	const sessionId = `g4-progressive-${++sessionSequence}`;
	const capacityLease = capacity.reserve(owner, { cpu: estimate.cpu, gpu: 0 });
	if (!capacityLease)
		return {
			ok: false,
			reason: 'allocation-refused',
			message: `Capacity refused ${estimate.cpu} CPU bytes before allocation.`,
			stage: 'capacity',
			requiredBytes: estimate.cpu,
		};
	const sessionPlan = makePlan(`plan-${sessionId}`, [
		entry({
			id: `${sessionId}-flux`,
			category: 'retained-generation',
			bytes: estimate.breakdown.fluxArrays,
			generationKey: sessionId,
			generationState: 'current',
			provenance: 'g4-progressive-flux',
		}),
		entry({
			id: `${sessionId}-events`,
			category: 'retained-generation',
			bytes: estimate.breakdown.eventStore,
			generationKey: sessionId,
			generationState: 'current',
			provenance: 'g4-progressive-events',
		}),
		entry({
			id: `${sessionId}-root-scores`,
			category: 'retained-generation',
			bytes: estimate.breakdown.rootScoreTable,
			generationKey: sessionId,
			generationState: 'current',
			provenance: 'g4-progressive-root-scores',
		}),
		entry({
			id: `${sessionId}-mesh`,
			category: 'domain-support',
			bytes: estimate.breakdown.mesh,
			generationKey: sessionId,
			generationState: 'current',
			provenance: 'g4-progressive-mesh',
		}),
		...(estimate.breakdown.wrapper > 0
			? [
					entry({
						id: `${sessionId}-wrapper`,
						category: 'domain-support',
						bytes: estimate.breakdown.wrapper,
						generationKey: sessionId,
						generationState: 'current',
						provenance: 'g4-progressive-wrapper',
					}),
				]
			: []),
	]);
	let released = false;
	let releaseReason: 'store-released' | 'snapshot-released' | null = null;
	let activeChunk: ActiveChunk | null = null;
	let currentGeneration: PublishedGeneration | null = null;
	let generationSequence = 0;
	let chunkSequence = 0;
	let milestoneSequence = 0;
	let typedArrayBytes = 0;
	const fluxBySource = new Map<string, Float64Array>();
	const absBySource = new Map<string, Float64Array>();
	const events: ReceiverHistoryEvent[] = [];
	const rootScores = new Map<string, Map<string, Map<string, Float64Array>>>();
	const rootsBySource: Record<string, number> = {};
	const missesBySource: Record<string, number> = {};
	const committedRootIds = new Set<string>();
	let omittedMassBound = 0;
	const sourceGains: Record<string, number> = {};
	for (const source of options.sources) sourceGains[source.sourceId] = source.baseGain;
	const maxEventCount = Math.max(1, options.maxEventCount ?? plannedRootsTotal);
	const maxRootScoreEntries = Math.max(
		1,
		options.maxRootScoreEntries ?? plannedRootsTotal * Math.min(leaves.length, 4),
	);
	let rootScoreEntryCount = 0;

	const ws6ReplicateIndex = (sourceId: string, replicateId: string): number | null => {
		if (!ws6 || !ws6CommittedBySource) return null;
		if (ws6.plan.replicateCount === 1) return 0;
		const mapped = ws6.replicateIndexBySource?.[sourceId]?.[replicateId];
		return mapped !== undefined && Number.isInteger(mapped) &&
			mapped >= 0 && mapped < ws6.plan.replicateCount
			? mapped
			: null;
	};

	const evaluateWs6AtMilestone = ():
		| { readonly ok: true; readonly progress?: Ws6Progress }
		| { readonly ok: false; readonly reason: string; readonly message: string } => {
		if (!ws6 || !ws6CommittedBySource) return { ok: true };
		const flags = ws6.flags ?? {};
		const evaluated = evaluateWs6Progress({
			plan: ws6.plan,
			committedBySource: ws6CommittedBySource,
			realizationKey: ws6.realizationKey,
			...(ws6.continuationId !== undefined ? { continuationId: ws6.continuationId } : {}),
			...(flags.pilotRootsBySource ? { pilotRootsBySource: flags.pilotRootsBySource } : {}),
			...(flags.droppedCandidates !== undefined ? { droppedCandidates: flags.droppedCandidates } : {}),
			...(flags.unresolvedStrata !== undefined ? { unresolvedStrata: flags.unresolvedStrata } : {}),
			...(flags.coverageKey ? { coverageKey: flags.coverageKey } : {}),
			...(flags.unresolvedDiscovery !== undefined ? { unresolvedDiscovery: flags.unresolvedDiscovery } : {}),
			...(flags.unsupportedUncertainty !== undefined ? { unsupportedUncertainty: flags.unsupportedUncertainty } : {}),
			...(flags.unqualifiedCoverage !== undefined ? { unqualifiedCoverage: flags.unqualifiedCoverage } : {}),
			...(flags.missingSampledStrata !== undefined ? { missingSampledStrata: flags.missingSampledStrata } : {}),
			...(flags.unboundedTails !== undefined ? { unboundedTails: flags.unboundedTails } : {}),
			...(flags.failedPhysicalLaw !== undefined ? { failedPhysicalLaw: flags.failedPhysicalLaw } : {}),
			...(flags.invalidSolver !== undefined ? { invalidSolver: flags.invalidSolver } : {}),
			...(flags.inadmissibleGeneration !== undefined ? { inadmissibleGeneration: flags.inadmissibleGeneration } : {}),
			...(flags.terminalLinearSeChecks ? { terminalLinearSeChecks: flags.terminalLinearSeChecks } : {}),
		});
		if (!evaluated.ok)
			return { ok: false, reason: evaluated.reason, message: evaluated.message };
		if (evaluated.disposition === 'withheld')
			return {
				ok: false,
				reason: evaluated.reasons[0] ?? 'ws6-withheld',
				message: `WS6 progress withheld: ${evaluated.reasons.join(', ')}.`,
			};
		return { ok: true, progress: evaluated.progress };
	};

	const releaseChunkResources = (chunk: ActiveChunk) => {
		if (activeChunk === chunk) activeChunk = null;
		if (chunk.released) return;
		chunk.released = true;
		for (const array of chunk.stagedFlux.values()) {
			array.fill(0);
			typedArrayBytes -= array.byteLength;
		}
		for (const array of chunk.stagedAbs.values()) {
			array.fill(0);
			typedArrayBytes -= array.byteLength;
		}
		for (const byRoot of chunk.stagedRootScores.values())
			for (const array of byRoot.values()) {
				array.fill(0);
				typedArrayBytes -= array.byteLength;
			}
		chunk.stagedFlux.clear();
		chunk.stagedAbs.clear();
		chunk.stagedRootScores.clear();
		chunk.stagedEvents.length = 0;
		chunk.stagedRootIds.clear();
		rootScoreEntryCount = Math.max(0, rootScoreEntryCount - chunk.stagedRootScoreEntries);
		chunk.stagedRootScoreEntries = 0;
		if (ownership.isResidentLive(chunk.handle)) ownership.releaseResident(chunk.handle);
		if (!chunk.lease.released()) chunk.lease.release();
	};

	const releaseGenerationResources = (generation: PublishedGeneration) => {
		if (currentGeneration === generation) currentGeneration = null;
		if (generation.released) return;
		generation.released = true;
		generation.rawField = null;
		generation.field = null;
		if (ownership.isResidentLive(generation.handle)) ownership.releaseResident(generation.handle);
		if (!generation.lease.released()) generation.lease.release();
	};

	const releaseAll = (reason: 'store-released' | 'snapshot-released') => {
		if (released) return;
		released = true;
		releaseReason = reason;
		if (activeChunk) {
			releaseChunkResources(activeChunk);
			activeChunk = null;
		}
		if (currentGeneration) {
			releaseGenerationResources(currentGeneration);
			currentGeneration = null;
		}
		for (const array of fluxBySource.values()) array.fill(0);
		for (const array of absBySource.values()) array.fill(0);
		fluxBySource.clear();
		absBySource.clear();
		for (const bySource of rootScores.values())
			for (const byRoot of bySource.values()) for (const array of byRoot.values()) array.fill(0);
		rootScores.clear();
		committedRootIds.clear();
		events.length = 0;
		typedArrayBytes = 0;
		rootScoreEntryCount = 0;
		if (!capacityLease.released()) capacityLease.release();
	};

	const residentAdmission = admitResidentHoldingInternal(
		ownership,
		snapshot,
		'retained-generation',
		sessionPlan,
		{
			token: ownerToken,
			onRelease: () => {
				const reason = ownership.isCurrentSnapshot(snapshot)
					? 'store-released'
					: 'snapshot-released';
				releaseAll(reason);
			},
		},
	);
	if (!residentAdmission.ok) {
		capacityLease.release();
		return {
			ok: false,
			reason: 'allocation-refused',
			message: residentAdmission.message,
			stage: 'ownership',
			requiredBytes: estimate.cpu,
			refusal: residentAdmission.refusal,
		};
	}
	const sessionHandle = residentAdmission.handle;
	for (const sourceId of sourceIds) {
		const flux = new Float64Array(leaves.length * dimension);
		const abs = new Float64Array(leaves.length * dimension);
		fluxBySource.set(sourceId, flux);
		absBySource.set(sourceId, abs);
		typedArrayBytes += flux.byteLength + abs.byteLength;
	}

	const ensureLive = ():
		| { readonly ok: true }
		| { readonly ok: false; readonly reason: string; readonly message: string } => {
		if (released)
			return {
				ok: false,
				reason: releaseReason ?? 'store-released',
				message:
					releaseReason === 'snapshot-released'
						? 'Progressive session snapshot is no longer current.'
						: 'Progressive session was released.',
			};
		if (!ownership.isResidentLive(sessionHandle)) {
			releaseAll('store-released');
			return {
				ok: false,
				reason: 'store-released',
				message: 'Progressive session resident holding was released.',
			};
		}
		if (!ownership.isCurrentSnapshot(snapshot)) {
			releaseAll('snapshot-released');
			return {
				ok: false,
				reason: 'snapshot-released',
				message: 'Progressive session snapshot is no longer current.',
			};
		}
		return { ok: true };
	};

	const leafIndex = new Map<string, number>();
	for (let index = 0; index < leaves.length; index++) leafIndex.set(leaves[index]!.cellId, index);

	const buildRawFieldFromAccumulator = (generation: number): RawReceiverField => {
		const activeSources = sourceIds
			.filter((sourceId) => (rootsBySource[sourceId] ?? 0) > 0)
			.sort(compareCodeUnits);
		const sources: Record<string, RawReceiverFieldSource> = {};
		for (const sourceId of activeSources) {
			sources[sourceId] = freezeContract({
				sourceId,
				baseGain: sourceGains[sourceId]!,
				roots: rootsBySource[sourceId]!,
				misses: missesBySource[sourceId] ?? 0,
			});
		}
		const cells: Record<string, RawReceiverFieldCell> = {};
		for (const cell of leaves) {
			const index = leafIndex.get(cell.cellId)!;
			const perSource: Record<string, RawReceiverCellSource> = {};
			for (const sourceId of activeSources) {
				const roots = rootsBySource[sourceId]!;
				const fluxArray = fluxBySource.get(sourceId)!;
				const absArray = absBySource.get(sourceId)!;
				const offset = index * dimension;
				const flux: number[] = [];
				const abs: number[] = [];
				const density: number[] = [];
				for (let channel = 0; channel < dimension; channel++) {
					const value = fluxArray[offset + channel]!;
					flux.push(value);
					abs.push(absArray[offset + channel]!);
					density.push(value / (roots * Math.max(cell.coveredAreaM2, 1e-30)));
				}
				perSource[sourceId] = freezeContract({
					sourceId,
					roots,
					fluxBase: flux,
					densityBase: density,
					absFluxBase: abs,
					inheritedCount: 0,
					collapsedFraction: 0,
				});
			}
			cells[cell.cellId] = freezeContract({
				cellId: cell.cellId,
				supportLeafId: cell.measureLeafId,
				coveredAreaM2: cell.coveredAreaM2,
				perSource,
			});
		}
		return freezeContract({
			contract: 'g4-raw-receiver-field/v1' as const,
			generation,
			status: 'measured' as const,
			basisKey: basisLayoutKey(layout),
			dimension,
			channelSignedness,
			channelUnits,
			sources,
			cells,
			omittedMassBound,
		});
	};

	const buildHistory = (generation: number): ResolvedReceiverHistory => {
		const rawField = buildRawFieldFromAccumulator(generation);
		const frozenRootScores: Record<
			string,
			Record<string, readonly ReceiverHistoryRootScore[]>
		> = {};
		for (const cellId of [...rootScores.keys()].sort(compareCodeUnits)) {
			const bySource = rootScores.get(cellId)!;
			const sourceOut: Record<string, readonly ReceiverHistoryRootScore[]> = {};
			for (const sourceId of [...bySource.keys()].sort(compareCodeUnits)) {
				const byRoot = bySource.get(sourceId)!;
				sourceOut[sourceId] = Object.freeze(
					[...byRoot.keys()].sort(compareCodeUnits).map((rootId) =>
						freezeContract({
							rootId,
							scoreBase: Array.from(byRoot.get(rootId)!),
						}),
					),
				);
			}
			frozenRootScores[cellId] = freezeContract(sourceOut);
		}
		return freezeContract({
			rawField,
			events: Object.freeze([...events]),
			rootScoresByCell: freezeContract(frozenRootScores),
			rootsBySource: freezeContract({ ...rootsBySource }),
			missesBySource: freezeContract({ ...missesBySource }),
			sourceBaseGains: freezeContract({ ...sourceGains }),
			omittedMassBound,
			generation,
		});
	};

	const session: ProgressiveSession = {
		contract: 'g4-progressive-receiver-session/v1',
		sessionId,
		estimate,
		residentHandle: sessionHandle,
		beginChunk(input) {
			const live = ensureLive();
			if (!live.ok) return live;
			if (activeChunk)
				return {
					ok: false,
					reason: 'chunk-in-flight',
					message: 'A progressive chunk is already active.',
				};
			const source = options.sources.find((candidate) => candidate.sourceId === input.sourceId);
			if (!source)
				return {
					ok: false,
					reason: 'unknown-source',
					message: `Unknown progressive source ${input.sourceId}.`,
				};
			if (
				typeof input.replicateId !== 'string' ||
				input.replicateId.length === 0 ||
				!Number.isInteger(input.firstOrdinal) ||
				input.firstOrdinal < 0 ||
				!Number.isInteger(input.count) ||
				input.count <= 0
			)
				return {
					ok: false,
					reason: 'invalid-chunk',
					message: 'Chunk requires a replicate id, nonnegative first ordinal and positive count.',
				};
			const already = rootsBySource[input.sourceId] ?? 0;
			if (already + input.count > source.roots)
				return {
					ok: false,
					reason: 'root-budget-exceeded',
					message: `Chunk would exceed planned roots ${source.roots} for source ${input.sourceId}.`,
				};
			if (ws6 && ws6CommittedBySource) {
				if (input.count % WS6_CANONICAL_COMMIT_ROOTS !== 0)
					return {
						ok: false,
						reason: 'ws6-block-unaligned',
						message: `WS6 chunks must be multiples of ${WS6_CANONICAL_COMMIT_ROOTS} roots.`,
					};
				const replicateIndex = ws6ReplicateIndex(input.sourceId, input.replicateId);
				if (replicateIndex === null)
					return {
						ok: false,
						reason: 'ws6-unknown-replicate',
						message: `WS6 plan has no replicate mapping for ${input.sourceId}/${input.replicateId}.`,
					};
				const planSource = ws6.plan.sources.find((s) => s.sourceId === input.sourceId)!;
				const committed = ws6CommittedBySource[input.sourceId]![replicateIndex]!;
				if (input.firstOrdinal !== committed)
					return {
						ok: false,
						reason: 'ws6-prefix-gap',
						message: `WS6 chunk must start at committed ordinal ${committed} for ${input.sourceId}/${input.replicateId}.`,
					};
				if (committed + input.count > planSource.targetPerReplicate)
					return {
						ok: false,
						reason: 'ws6-target-exceeded',
						message: `WS6 chunk would exceed the frozen per-replicate target ${planSource.targetPerReplicate}.`,
					};
			}
			const stagingFluxBytes = leaves.length * dimension * 8 * 2;
			const stagingRootBytes =
				Math.min(maxRootScoreEntries, input.count * leaves.length) * dimension * 8;
			const chunkBytes =
				input.count * (dimension * 8 + PROGRESSIVE_EVENT_METADATA_BYTES) +
				input.count * (dimension * 8 + PROGRESSIVE_ROOT_SCORE_METADATA_BYTES) +
				stagingFluxBytes +
				stagingRootBytes +
				PROGRESSIVE_CHUNK_FIXED_BYTES;
			const chunkId = `${sessionId}-chunk-${++chunkSequence}`;
			const lease = capacity.reserve(`${owner}:chunk`, { cpu: chunkBytes, gpu: 0 });
			if (!lease)
				return {
					ok: false,
					reason: 'allocation-refused',
					message: `Capacity refused ${chunkBytes} CPU bytes for chunk staging.`,
					stage: 'capacity',
					requiredBytes: chunkBytes,
				};
			const plan = makePlan(`plan-${chunkId}`, [
				entry({
					id: `${chunkId}-staging`,
					category: 'staged-roots',
					bytes: chunkBytes,
					generationKey: chunkId,
					generationState: 'incoming',
					provenance: 'g4-progressive-chunk',
				}),
			]);
			let chunkRecord: ActiveChunk | null = null;
			const admission = admitResidentHoldingInternal(
				ownership,
				snapshot,
				'retained-generation',
				plan,
				{
					token: { owner, chunkId },
					onRelease: () => {
						if (chunkRecord) releaseChunkResources(chunkRecord);
						if (!lease.released()) lease.release();
					},
				},
			);
			if (!admission.ok) {
				lease.release();
				return {
					ok: false,
					reason: 'allocation-refused',
					message: admission.message,
					stage: 'ownership',
					requiredBytes: chunkBytes,
				};
			}
			chunkRecord = {
				chunkId,
				sourceId: input.sourceId,
				replicateId: input.replicateId,
				firstOrdinal: input.firstOrdinal,
				count: input.count,
				received: 0,
				cancelled: false,
				stagedFlux: new Map(),
				stagedAbs: new Map(),
				stagedEvents: [],
				stagedRootScores: new Map(),
				stagedRootIds: new Set(),
				stagedRootScoreEntries: 0,
				stagedMisses: 0,
				stagedOmittedMassBound: 0,
				lease,
				handle: admission.handle,
				bytes: chunkBytes,
				released: false,
			};
			activeChunk = chunkRecord;
			return { ok: true, chunkId, bytes: chunkBytes };
		},
		addRoot(root) {
			const live = ensureLive();
			if (!live.ok) return live;
			const chunk = activeChunk;
			if (!chunk)
				return {
					ok: false,
					reason: 'no-active-chunk',
					message: 'addRoot requires an active chunk.',
				};
			if (chunk.cancelled)
				return {
					ok: false,
					reason: 'chunk-cancelled',
					message: 'Chunk was cancelled before settlement; progress is dropped.',
				};
			if (chunk.received >= chunk.count)
				return {
					ok: false,
					reason: 'chunk-full',
					message: 'Chunk already received its declared root count.',
				};
			if (!isRegisteredClosedRoot(root))
				return {
					ok: false,
					reason: 'unregistered-closed-root',
					message: 'Progressive roots must be admitted Stage 2a closed roots.',
				};
			const expectedOrdinal = chunk.firstOrdinal + chunk.received;
			if (
				root.draw.sourceId !== chunk.sourceId ||
				root.draw.replicateId !== chunk.replicateId ||
				root.draw.ordinal !== expectedOrdinal
			)
				return {
					ok: false,
					reason: 'chunk-root-order-mismatch',
					message: `Expected ${chunk.sourceId}/${chunk.replicateId}/${expectedOrdinal}.`,
				};
			const rootId = `${chunk.sourceId}|${chunk.replicateId}|${root.draw.ordinal}`;
			if (committedRootIds.has(rootId) || chunk.stagedRootIds.has(rootId))
				return {
					ok: false,
					reason: 'duplicate-root',
					message: `Duplicate root ${rootId} in chunk or retained history.`,
				};
			const resolved = resolveReceiverRootFragment({
				mesh,
				root,
				layout,
				sourceUnits: options.sourceUnits,
				sourceBaseGains: sourceGains,
				functional,
				channelSignedness,
				...(options.spectralDualMap ? { spectralDualMap: options.spectralDualMap } : {}),
				...(options.unitConversion ? { unitConversion: options.unitConversion } : {}),
				...(options.expectedSpectrumKey
					? { expectedSpectrumKey: options.expectedSpectrumKey }
					: {}),
				generation: 0,
			});
			if (!resolved.ok)
				return {
					ok: false,
					reason: resolved.reason,
					message: resolved.message,
				};
			const fragment = resolved.history;
			if (events.length + chunk.stagedEvents.length + fragment.events.length > maxEventCount)
				return {
					ok: false,
					reason: 'event-budget-exceeded',
					message: 'Retained raw event store budget is exhausted.',
				};
			const newRootScoreEntries = fragment.cells.length;
			if (rootScoreEntryCount + newRootScoreEntries > maxRootScoreEntries)
				return {
					ok: false,
					reason: 'root-score-budget-exceeded',
					message: 'Per-root score table budget is exhausted.',
				};
			for (const cellEntry of fragment.cells) {
				const cellId = cellEntry.cellId;
				const index = leafIndex.get(cellId);
				if (index === undefined)
					return {
						ok: false,
						reason: 'unknown-receiver-cell',
						message: `History references unknown receiver cell ${cellId}.`,
					};
				let stagedFlux = chunk.stagedFlux.get(cellId);
				if (!stagedFlux) {
					stagedFlux = new Float64Array(dimension);
					chunk.stagedFlux.set(cellId, stagedFlux);
					typedArrayBytes += stagedFlux.byteLength;
				}
				let stagedAbs = chunk.stagedAbs.get(cellId);
				if (!stagedAbs) {
					stagedAbs = new Float64Array(dimension);
					chunk.stagedAbs.set(cellId, stagedAbs);
					typedArrayBytes += stagedAbs.byteLength;
				}
				for (let channel = 0; channel < dimension; channel++) {
					stagedFlux[channel] = stagedFlux[channel]! + (cellEntry.fluxBase[channel] ?? 0);
					stagedAbs[channel] = stagedAbs[channel]! + (cellEntry.absFluxBase[channel] ?? 0);
				}
				const cellRoots = chunk.stagedRootScores.get(cellId) ?? new Map<string, Float64Array>();
				chunk.stagedRootScores.set(cellId, cellRoots);
				let rootVector = cellRoots.get(rootId);
				if (!rootVector) {
					rootVector = new Float64Array(dimension);
					cellRoots.set(rootId, rootVector);
					typedArrayBytes += rootVector.byteLength;
				}
				for (let channel = 0; channel < dimension; channel++)
					rootVector[channel] = rootVector[channel]! + (cellEntry.rootScoreBase[channel] ?? 0);
			}
			for (const event of fragment.events) chunk.stagedEvents.push(event);
			chunk.stagedRootIds.add(rootId);
			chunk.stagedMisses += root.isAllMiss ? 1 : 0;
			chunk.stagedOmittedMassBound += root.omittedMassBound;
			chunk.received += 1;
			chunk.stagedRootScoreEntries += newRootScoreEntries;
			rootScoreEntryCount += newRootScoreEntries;
			return { ok: true, received: chunk.received, count: chunk.count };
		},
		cancelChunk() {
			if (released) return { ok: false, status: releaseReason ?? 'store-released' };
			if (!activeChunk) return { ok: false, status: 'no-active-chunk' };
			activeChunk.cancelled = true;
			return { ok: true, status: 'cancelling' };
		},
		settleChunk() {
			const live = ensureLive();
			if (!live.ok) return live;
			const chunk = activeChunk;
			if (!chunk)
				return {
					ok: false,
					reason: 'no-active-chunk',
					message: 'settleChunk requires an active chunk.',
				};
			if (chunk.cancelled) {
				releaseChunkResources(chunk);
				activeChunk = null;
				return {
					ok: true,
					status: 'cancelled',
					committed: false,
					rootsBySource: { ...rootsBySource },
				};
			}
			if (chunk.received !== chunk.count)
				return {
					ok: false,
					reason: 'chunk-incomplete',
					message: `Chunk received ${chunk.received} of ${chunk.count} roots.`,
				};
			const sourceId = chunk.sourceId;
			const fluxArray = fluxBySource.get(sourceId)!;
			const absArray = absBySource.get(sourceId)!;
			for (const [cellId, staged] of chunk.stagedFlux) {
				const index = leafIndex.get(cellId)!;
				const offset = index * dimension;
				const stagedAbs = chunk.stagedAbs.get(cellId)!;
				for (let channel = 0; channel < dimension; channel++) {
					fluxArray[offset + channel] = fluxArray[offset + channel]! + staged[channel]!;
					absArray[offset + channel] = absArray[offset + channel]! + stagedAbs[channel]!;
				}
			}
			for (const event of chunk.stagedEvents) events.push(event);
			for (const [cellId, byRoot] of chunk.stagedRootScores) {
				let cellRoots = rootScores.get(cellId);
				if (!cellRoots) {
					cellRoots = new Map();
					rootScores.set(cellId, cellRoots);
				}
				let sourceRoots = cellRoots.get(sourceId);
				if (!sourceRoots) {
					sourceRoots = new Map();
					cellRoots.set(sourceId, sourceRoots);
				}
				for (const [rootId, vector] of byRoot) {
					const existing = sourceRoots.get(rootId);
					if (existing) {
						for (let channel = 0; channel < dimension; channel++)
							existing[channel] = existing[channel]! + vector[channel]!;
					} else {
						const copy = new Float64Array(dimension);
						copy.set(vector);
						sourceRoots.set(rootId, copy);
						typedArrayBytes += copy.byteLength;
					}
				}
			}
			rootsBySource[sourceId] = (rootsBySource[sourceId] ?? 0) + chunk.count;
			missesBySource[sourceId] = (missesBySource[sourceId] ?? 0) + chunk.stagedMisses;
			if (ws6 && ws6CommittedBySource) {
				const replicateIndex = ws6ReplicateIndex(sourceId, chunk.replicateId)!;
				ws6CommittedBySource[sourceId]![replicateIndex] =
					ws6CommittedBySource[sourceId]![replicateIndex]! + chunk.count;
			}
			for (const rootId of chunk.stagedRootIds) committedRootIds.add(rootId);
			omittedMassBound += chunk.stagedOmittedMassBound;
			chunk.stagedRootScoreEntries = 0;
			releaseChunkResources(chunk);
			activeChunk = null;
			return {
				ok: true,
				status: 'committed',
				committed: true,
				rootsBySource: { ...rootsBySource },
			};
		},
		dropWorker() {
			if (released) return { ok: true, dropped: false, releasedBytes: 0 };
			if (!activeChunk) return { ok: true, dropped: false, releasedBytes: 0 };
			const chunk = activeChunk;
			const releasedBytes = chunk.bytes;
			releaseChunkResources(chunk);
			activeChunk = null;
			return { ok: true, dropped: true, releasedBytes };
		},
		publishMilestone(input) {
			const live = ensureLive();
			if (!live.ok) return live;
			if (activeChunk)
				return {
					ok: false,
					reason: 'chunk-in-flight',
					message: 'Cannot publish a milestone while a chunk is active.',
				};
			const activeSources = sourceIds.filter((sourceId) => (rootsBySource[sourceId] ?? 0) > 0);
			if (activeSources.length === 0)
				return {
					ok: false,
					status: 'unavailable',
					reason: 'no-roots',
					message: 'Cannot publish a milestone before any roots are committed.',
				};
			let ws6Progress: Ws6Progress | undefined;
			if (ws6) {
				const evaluated = evaluateWs6AtMilestone();
				if (!evaluated.ok)
					return {
						ok: false,
						status: 'withheld',
						reason: evaluated.reason,
						message: evaluated.message,
					};
				ws6Progress = evaluated.progress;
			}
			const generation = ++generationSequence;
			const milestoneId = input?.milestoneId ?? `milestone-${milestoneSequence + 1}`;
			const genEstimate = estimateGenerationBytes({
				leafCount: leaves.length,
				sourceCount: activeSources.length,
				dimension,
			});
			const scratchBytes = estimateScratchBytes({
				leafCount: leaves.length,
				sourceCount: activeSources.length,
				dimension,
			});
			const scratchLease = capacity.reserve(`${owner}:scratch`, {
				cpu: scratchBytes,
				gpu: 0,
			});
			if (!scratchLease)
				return {
					ok: false,
					reason: 'allocation-refused',
					message: `Capacity refused ${scratchBytes} CPU bytes for reconstruction scratch.`,
					stage: 'capacity-scratch',
					requiredBytes: scratchBytes,
				};
			const scratchId = `${sessionId}-scratch-${generation}`;
			const scratchAdmission = admitResidentHoldingInternal(
				ownership,
				snapshot,
				'retained-generation',
				makePlan(`plan-${scratchId}`, [
					entry({
						id: `${scratchId}-scratch`,
						category: 'scratch',
						bytes: scratchBytes,
						generationKey: scratchId,
						generationState: 'incoming',
						provenance: 'g4-progressive-scratch',
					}),
				]),
				{
					token: { owner, scratchId },
					onRelease: () => {
						if (!scratchLease.released()) scratchLease.release();
					},
				},
			);
			if (!scratchAdmission.ok) {
				scratchLease.release();
				return {
					ok: false,
					reason: 'allocation-refused',
					message: scratchAdmission.message,
					stage: 'ownership-scratch',
					requiredBytes: scratchBytes,
				};
			}
			const genLease = capacity.reserve(`${owner}:generation`, {
				cpu: genEstimate.cpu,
				gpu: 0,
			});
			if (!genLease) {
				ownership.releaseResident(scratchAdmission.handle);
				return {
					ok: false,
					reason: 'allocation-refused',
					message: `Capacity refused ${genEstimate.cpu} CPU bytes for generation ${generation} while the prior generation is resident.`,
					stage: 'capacity-generation',
					requiredBytes: genEstimate.cpu,
				};
			}
			const genId = `${sessionId}-gen-${generation}`;
			let genRecord: PublishedGeneration | null = null;
			const genAdmission = admitResidentHoldingInternal(
				ownership,
				snapshot,
				'retained-generation',
				makePlan(`plan-${genId}`, [
					entry({
						id: `${genId}-fields`,
						category: 'retained-generation',
						bytes: genEstimate.cpu,
						generationKey: genId,
						generationState: 'incoming',
						provenance: 'g4-progressive-generation',
					}),
				]),
				{
					token: { owner, genId },
					onRelease: () => {
						if (genRecord) releaseGenerationResources(genRecord);
						if (!genLease.released()) genLease.release();
					},
				},
			);
			if (!genAdmission.ok) {
				genLease.release();
				ownership.releaseResident(scratchAdmission.handle);
				return {
					ok: false,
					reason: 'allocation-refused',
					message: genAdmission.message,
					stage: 'ownership-generation',
					requiredBytes: genEstimate.cpu,
				};
			}
			const rawField = buildRawFieldFromAccumulator(generation);
			const rawScaling = verifyRawReceiverFieldScaling(rawField);
			if (!rawScaling.ok) {
				ownership.releaseResident(genAdmission.handle);
				ownership.releaseResident(scratchAdmission.handle);
				return {
					ok: false,
					status: 'withheld',
					reason: 'raw-field-scaling-mismatch',
					message: `Raw field violates the factor-of-N invariant: ${rawScaling.issues[0] ?? 'unknown'}.`,
				};
			}
			const reconstructed = buildDeferredReconstructionField({
				mesh,
				rawField,
				gains: sourceGains,
				sourceFilter: null,
				method: options.method,
				...(options.bandwidthPlan ? { bandwidthPlan: options.bandwidthPlan } : {}),
				...(options.neumann ? { neumann: options.neumann } : {}),
				...(options.sinkhorn ? { sinkhorn: options.sinkhorn } : {}),
				...(options.certifiedMaxCollapsedFraction !== undefined
					? { certifiedMaxCollapsedFraction: options.certifiedMaxCollapsedFraction }
					: {}),
				...(options.certifiedMaxInheritedCountFraction !== undefined
					? { certifiedMaxInheritedCountFraction: options.certifiedMaxInheritedCountFraction }
					: {}),
			});
			if (!reconstructed.ok) {
				ownership.releaseResident(genAdmission.handle);
				ownership.releaseResident(scratchAdmission.handle);
				return reconstructed;
			}
			const fieldScaling = verifyReconstructedFieldScaling(rawField, reconstructed.field);
			if (!fieldScaling.ok) {
				ownership.releaseResident(genAdmission.handle);
				ownership.releaseResident(scratchAdmission.handle);
				return {
					ok: false,
					status: 'withheld',
					reason: 'reconstructed-field-scaling-mismatch',
					message: `Reconstructed field violates the per-root mean invariant: ${fieldScaling.issues[0] ?? 'unknown'}.`,
				};
			}
			const oldGeneration = currentGeneration;
			const oldBytes = oldGeneration?.bytes ?? 0;
			const coexistenceBytes = oldBytes + scratchBytes + genEstimate.cpu;
			const swapPeakBytes = capacity.stats().peak.cpu;
			const published: PublishedGeneration = {
				generation,
				milestoneId,
				rawField,
				field: reconstructed.field,
				handle: genAdmission.handle,
				lease: genLease,
				bytes: genEstimate.cpu,
				rootsBySource: freezeContract({ ...rootsBySource }),
				...(ws6Progress ? { ws6Progress } : {}),
				released: false,
			};
			genRecord = published;
			currentGeneration = published;
			milestoneSequence += 1;
			if (oldGeneration) releaseGenerationResources(oldGeneration);
			ownership.releaseResident(scratchAdmission.handle);
			return {
				ok: true,
				generation,
				milestoneId,
				rawField,
				field: reconstructed.field,
				rootsBySource: { ...rootsBySource },
				generationBytes: genEstimate.cpu,
				swapPeakBytes,
				coexistenceBytes,
				...(ws6Progress ? { ws6Progress } : {}),
			};
		},
		readCurrent() {
			const live = ensureLive();
			if (!live.ok) return live;
			const generation = currentGeneration;
			if (!generation || !generation.rawField || !generation.field)
				return {
					ok: false,
					reason: 'no-published-generation',
					message: 'No progressive milestone has been published.',
				};
			return {
				ok: true,
				generation: generation.generation,
				milestoneId: generation.milestoneId,
				rawField: generation.rawField,
				field: generation.field,
				rootsBySource: generation.rootsBySource,
				bytes: generation.bytes,
				...(generation.ws6Progress ? { ws6Progress: generation.ws6Progress } : {}),
			};
		},
		readHistory() {
			const live = ensureLive();
			if (!live.ok) return live;
			return {
				ok: true,
				history: buildHistory(currentGeneration?.generation ?? 0),
			};
		},
		getStatus() {
			const currentBytes = currentGeneration?.lease.bytes().cpu ?? 0;
			const chunkBytes = activeChunk?.lease.bytes().cpu ?? 0;
			return freezeContract({
				released,
				releaseReason,
				activeChunk: activeChunk
					? {
							chunkId: activeChunk.chunkId,
							sourceId: activeChunk.sourceId,
							replicateId: activeChunk.replicateId,
							received: activeChunk.received,
							count: activeChunk.count,
							cancelled: activeChunk.cancelled,
							bytes: activeChunk.bytes,
						}
					: null,
				currentGeneration: currentGeneration
					? {
							generation: currentGeneration.generation,
							milestoneId: currentGeneration.milestoneId,
							bytes: currentGeneration.bytes,
							handleId: currentGeneration.handle.holdingId,
						}
					: null,
				rootsBySource: { ...rootsBySource },
				typedArrayBytes,
				ledgerBytes: capacityLease.bytes().cpu + currentBytes + chunkBytes,
				sessionBytes: estimate.cpu,
				capacity: capacity.stats(),
				ownership: ownership.getStatus(),
			});
		},
		getActiveHandles() {
			return {
				activeChunk: activeChunk?.handle ?? null,
				currentGeneration: currentGeneration?.handle ?? null,
			};
		},
		release() {
			if (released) return { ok: true, status: 'already-released' };
			if (ownership.isResidentLive(sessionHandle)) {
				const result = ownership.releaseResident(sessionHandle);
				if (!result.ok) return { ok: false, reason: result.reason };
				return { ok: true, status: result.status };
			}
			releaseAll('store-released');
			return { ok: true, status: 'released' };
		},
	};
	return { ok: true, session };
}
