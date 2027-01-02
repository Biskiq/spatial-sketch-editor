/**
 * I2 · product recipes served by the production optical scene worker over the
 * four bounded message families. Inputs and outputs are structured payloads;
 * the recipe name and version identify both sides of one contract.
 */
import type { DiffuseJob, DiffuseOutcome, LiveKitOutcome, LiveKitRequest } from '../diffuse/host';
import type { CausticJob } from '../g4/caustic-producer';
import type { CausticResidentOutcome, CausticResidentPublished } from '../g4/resident-generation';
import type {
	Ws6AllocationReply,
	Ws6BaseDelivery,
	Ws6BaseIds,
	Ws6MilestoneReply,
	Ws6MilestoneRequest,
} from '../g4/ws6-delivery';
import type { Ws6ProductionPlan } from '../g4/ws6-allocation';
import type { CausticNavigationOutcome, CausticNavigationRequest } from '../g4/navigation-display';
import type { TraceJob, TraceOutcome } from '../transport/host';
import type { CapacityBytes, CapacityDemand, CapacityLimits } from './capacity';
import type { SolidExitTable } from './solid-exit-table';
import type { Epoch, Install, MeshBytes, Query, QueryResult, SolidMedium, Update } from './types';

/** Scene manifest version; a changed packing refuses an older realm's install. */
export const SCENE_MANIFEST_VERSION = 'v1-scene/2';

export const SCENE_RECIPES = {
	query: { name: 'v1-query', version: '1' },
	solidTable: { name: 'g3-solid-table', version: '1' },
	diffuse: { name: 'd1-diffuse', version: '1' },
	liveKit: { name: 'd1-live-kit', version: '1' },
	trace: { name: 'g3-trace', version: '1' },
	caustic: { name: 'g4-caustic', version: '1' },
	causticAllocate: { name: 'g4-caustic-allocate', version: '1' },
	causticMilestone: { name: 'g4-caustic-milestone', version: '1' },
	causticGeneration: { name: 'g4-caustic-generation', version: '1' },
	causticNavigation: { name: 'g4-caustic-navigation', version: '1' },
	causticStatus: { name: 'g4-caustic-status', version: '1' },
} as const;

/** Page numbers available to a streamed recipe (G3 passes publish one payload each). */
export const SCENE_PAGE_RANGE: readonly [number, number] = [0, 1 << 20];

/** InstallSnapshot content: the update without its meshes, then the transferred meshes. */
export type SceneContent = { readonly update: Update; readonly meshes: readonly MeshBytes[] };
export type SceneInstallDetail = Install;

export type QueryInput = { readonly epoch: Epoch; readonly queries: readonly Query[] };
export type QueryOutput = { readonly results: QueryResult[] };

export type SolidTableInput = {
	readonly epoch: Epoch;
	readonly mesh: string;
	readonly medium: SolidMedium;
	readonly materialIndices: readonly number[];
};
export type SolidTableOutput = { readonly table: SolidExitTable | null; readonly reason?: string };

export type DiffuseInput = { readonly epoch: Epoch; readonly job: DiffuseJob };
/** What the worker's own ledger holds, helpers included, so the page can count it. */
export type WorkerHeld = { readonly held?: CapacityBytes; readonly demand?: CapacityDemand };
export type DiffuseOutput = WorkerHeld & { readonly outcome: DiffuseOutcome };

export type LiveKitInput = { readonly epoch: Epoch; readonly job: LiveKitRequest };
export type LiveKitOutput = { readonly outcome: LiveKitOutcome };

export type TraceInput = { readonly epoch: Epoch; readonly job: TraceJob };
export type TraceOutput = WorkerHeld & { readonly outcome: TraceOutcome };

export type CausticCapacitySync = {
	readonly limits: CapacityLimits;
	/** What the job may raise them to by itself, once. */
	readonly reach?: CapacityLimits;
	readonly externalUsed: {
		readonly gpu: number;
		readonly cpu: number;
	};
};

export type CausticInput = {
	readonly epoch: Epoch;
	readonly job: CausticJob;
	/** The update whose plan is asked for next, so that a helper can start on it. */
	readonly next?: { readonly key: string; readonly job: CausticJob };
	/** Synchronized per-Canvas limits and non-caustic usage so worker enforces one joint UMA cap. */
	readonly capacitySync?: CausticCapacitySync;
};
export type CausticOutput = WorkerHeld & { readonly outcome: CausticResidentOutcome };

/** WS6 validation-pilot allocation preflight on the accepted World. */
export type CausticAllocateInput = {
	readonly epoch: Epoch;
	readonly job: CausticJob;
	/** Names the update, as `CausticInput.next` does. */
	readonly key: string;
	/** Synchronized per-Canvas capacity, as for `CausticInput`. */
	readonly capacitySync?: CausticCapacitySync;
	/**
	 * Traces the base while the plan is made, under these names. Its light comes as a reply that is
	 * not the last one, and the continuation stays for the plan to extend.
	 */
	readonly base?: Ws6BaseIds;
};
export type CausticAllocateOutput = WorkerHeld & {
	readonly reply: Ws6AllocationReply | null;
	/** Only on the reply before the last. */
	readonly base?: Ws6BaseDelivery<CausticMilestoneCandidate>;
};

/** One WS6 single-continuation milestone request on the accepted World. */
export type CausticMilestoneInput = {
	readonly epoch: Epoch;
	readonly job: CausticJob;
	readonly request: Ws6MilestoneRequest;
	readonly plan: Ws6ProductionPlan;
	/** Synchronized per-Canvas capacity, as for `CausticInput`. */
	readonly capacitySync?: CausticCapacitySync;
};
export type CausticMilestoneCandidate = CausticResidentPublished;
export type CausticMilestoneOutput = WorkerHeld & {
	readonly reply: Ws6MilestoneReply<CausticMilestoneCandidate> | null;
};

export type CausticGenerationInput =
	| {
			readonly epoch: Epoch;
			readonly operation: 'release';
			readonly generationId: string;
	  }
	| {
			readonly epoch: Epoch;
			readonly operation: 'release-continuation';
			readonly continuationId: string;
	  };
export type CausticGenerationOutput = {
	readonly released: boolean;
	readonly generationId?: string;
	readonly continuationId?: string;
};

export type CausticNavigationInput = {
	readonly epoch: Epoch;
	readonly job: CausticNavigationRequest;
};
export type CausticNavigationOutput = { readonly outcome: CausticNavigationOutcome };

/** Worker-clock instant as epoch milliseconds (`timeOrigin + now`), comparable across threads. */
export type WorkerEpochMs = number;

export type CausticWorkerJobKind = 'caustic' | 'allocate' | 'milestone';

/**
 * Worker-side `produceCaustic` lifecycle telemetry (WS5 cancellation
 * qualification). `jobScratch` is the worker's own `OpticalCapacity`
 * `job-scratch` class: the main-thread ledger never holds it.
 */
export type CausticWorkerExit = {
	/** Monotonic per-worker exit serial (1-based). */
	readonly serial: number;
	readonly tokenId: number;
	readonly epoch: Epoch;
	readonly kind?: CausticWorkerJobKind;
	/** The job stopped because of an abort, supersession or snapshot install. */
	readonly aborted: boolean;
	/** When the worker first observed the stop request; null if it ran to completion. */
	readonly stopObservedAtMs: WorkerEpochMs | null;
	/** When `produceCaustic` returned or threw (its `finally` already released its lease). */
	readonly producerExitedAtMs: WorkerEpochMs;
	/** Worker-wide `job-scratch` bytes sampled at that instant, before any replacement job starts. */
	readonly jobScratchAtExit: { readonly gpu: number; readonly cpu: number };
	/** Whose they are. Another product's work, such as live light, may hold some of its own. */
	readonly scratchOwnersAtExit?: Readonly<
		Record<string, { readonly gpu: number; readonly cpu: number }>
	>;
	/** `job-scratch` bytes explicitly owned by `tokenId` at exit. */
	readonly tokenScratchAtExit?: { readonly gpu: number; readonly cpu: number };
	/** Per-owner breakdown of `tokenScratchAtExit`. */
	readonly tokenScratchOwnersAtExit?: Readonly<
		Record<string, { readonly gpu: number; readonly cpu: number }>
	>;
};

export type CausticWorkerStatus = {
	/** The caustic recipe executing right now, or null. */
	readonly active: {
		readonly tokenId: number;
		readonly epoch: Epoch;
		readonly kind?: CausticWorkerJobKind;
		readonly startedAtMs: WorkerEpochMs;
		/** Set once a stop was requested for this job and it has not yet exited. */
		readonly stopObservedAtMs: WorkerEpochMs | null;
		/** Live `job-scratch` bytes explicitly owned by this active token. */
		readonly scratch?: { readonly gpu: number; readonly cpu: number };
		/** Per-owner breakdown of `scratch`. */
		readonly scratchOwners?: Readonly<
			Record<string, { readonly gpu: number; readonly cpu: number }>
		>;
	} | null;
	/** Live worker-wide `job-scratch` residency at `sampledAtMs`. */
	readonly jobScratch: { readonly gpu: number; readonly cpu: number };
	/** Per-owner breakdown of worker-wide `jobScratch` at `sampledAtMs`. */
	readonly scratchOwners?: Readonly<Record<string, { readonly gpu: number; readonly cpu: number }>>;
	/**
	 * Live `job-scratch` bytes still held by exited caustic tokens awaiting GPU
	 * retirement (keyed by tokenId). Independently observable after replacement
	 * jobs start.
	 */
	readonly pendingRetirement?: Readonly<
		Record<number, { readonly gpu: number; readonly cpu: number }>
	>;
	readonly lastExit: CausticWorkerExit | null;
	/** The most recent exits, oldest first (bounded; includes `lastExit`). */
	readonly recentExits: readonly CausticWorkerExit[];
	readonly exits: number;
	readonly sampledAtMs: WorkerEpochMs;
};

export type CausticStatusInput = { readonly epoch: Epoch };
export type CausticStatusOutput = { readonly status: CausticWorkerStatus };
