/**
 * I2 · the production optical scene worker over I1's four bounded families.
 *
 * InstallSnapshot carries the captured V1 update as structured content whose
 * mesh bytes are transferred. Integration stages meshes in bounded batches
 * (yielding between them, abandonable until the commit), then interrupts
 * running D1/G3 work and installs atomically; the acknowledgement carries the
 * install result. RequestProduct serves the V1 query, G3 solid table, D1
 * diffuse, G3 trace and G4 caustic recipes as packed payload pages. Cancel aborts the
 * product's signal and is answered only after its work settled.
 */
import { resolveG4ExecutionMode } from '../g4/execution-mode';
import { lateField } from '../g4/packed-field';
import { lateSolveIn } from '../g4/resident-solve';
import { createDiffuseHost } from '../diffuse/host';
import {
	causticSourceCandidates,
	DEFAULT_CAUSTIC_BUDGET,
	firstLightLeaves,
	produceCaustic,
	type CausticBudget,
	type CausticOutcome,
} from '../g4/caustic-producer';
import { admitForwardSources } from '../g4/forward-source-admission';
import {
	allocateCausticProductionPlan,
	beginCausticLook,
	prepareCausticReceivers,
	openCausticContinuation,
	type CausticContinuation,
	type CausticLook,
	type OpenCausticContinuationInput,
} from '../g4/ws6-caustic-continuation';
import { createKeptLanes } from '../g4/kept-lanes';
import { createKeptOverlaps } from '../g4/kept-overlaps';
import { createDesignStore, keptDesignFor } from '../g4/kept-design';
import { createPilotRepairCache } from '../g4/pilot-repair';
import { createPlanarAhead } from '../g4/planar-ahead';
import type { Ws6ProductionPlan } from '../g4/ws6-allocation';
import {
	WS6_ALLOCATION_REPLY_CONTRACT,
	WS6_MILESTONE_REPLY_CONTRACT,
	WS6_MILESTONE_REQUEST_CONTRACT,
	type Ws6AllocationReply,
	type Ws6MilestoneReply,
	type Ws6MilestoneRequest,
	ws6PublishedReplyFlags,
	ws6BaseRequest,
	type Ws6BaseIds,
} from '../g4/ws6-delivery';
import { compactIdentity, transferableCausticReport } from '../g4/ws6-transfer-report';
import type { CausticNavigationOutcome } from '../g4/navigation-display';
import { leaveReceiverGeometry, releaseReceiverGeometry } from '../g4/receiver-geometry-cache';
import { hasGlass, prepareReceivers } from '../g4/receiver-preparation';
import {
	createCausticRelightableStore,
	relightSourceDescriptorsFromAdmitted,
} from '../g4/relightable-store';
import { worldKeyOf } from '../g4/world-objects';
import {
	createCausticGenerationStore,
	type CausticGenerationEvent,
	type CausticResidentOutcome,
	type CausticResidentPublished,
} from '../g4/resident-generation';
import { createGpuPatchRays } from '../gpu-photons/patch-rays';
import { createD1Projection } from '../gpu-photons/resident-d1-gpu';
import { createGpuTransport } from '../gpu-photons/transport-help';
import { openDevice } from '../gpu-view/device';
import { keepDevice } from './device-port';
import { closeTables } from '../gpu-view/shared-tables';
import { createGpuView } from '../gpu-view/tile-gpu';
import { createTraceHost } from '../transport/host';
import {
	createTileHelpers,
	type TileHelpers,
	type TileWorkerLike,
} from '../transport/tile-helpers';
import {
	createBoundedWorkerHost,
	serveBoundedWorkerHost,
	type BoundedProductContext,
	type BoundedSnapshotIntegration,
	type BoundedWorkerHostPort,
	type PayloadPageMeta,
} from './bounded-worker-host';
import { createSliceClock, runCooperativeBatches, runCooperativeSteps } from './cooperative';
import { yieldCooperative, yieldToAll } from './yield';
import {
	createOpticalCapacity,
	type CapacityLease,
	type CapacityLimits,
	type OpticalCapacity,
} from './capacity';
import {
	appLimits,
	OPTICAL_FLOOR_POLICY,
	workingTarget,
	readHostDeviceMemory,
} from './resource-policy';
import { decodePayload, decodePayloadSteps } from './payload';
import { queryOpticalScene } from './query';
import { OpticalScene } from './scene';
import {
	SCENE_MANIFEST_VERSION,
	SCENE_RECIPES,
	type CausticAllocateInput,
	type CausticAllocateOutput,
	type CausticGenerationInput,
	type CausticInput,
	type CausticMilestoneCandidate,
	type CausticMilestoneInput,
	type CausticMilestoneOutput,
	type CausticNavigationInput,
	type CausticStatusInput,
	type CausticWorkerExit,
	type CausticWorkerJobKind,
	type CausticWorkerStatus,
	type DiffuseInput,
	type LiveKitInput,
	type LiveKitOutput,
	type QueryInput,
	type SceneContent,
	type SolidTableInput,
	type TraceInput,
	type WorkerHeld,
} from './scene-recipes';
import { sameEpoch, uncertainty, type Epoch } from './types';
import { meshUploadBytes, planMeshUploads, POLICY_OPTICAL_UPLOAD_BYTES } from './upload-batches';

/** Optional per-host observers (qualification evidence, never behaviour). */
export type SceneHostObservers = {
	onStageBatch?: (meshes: number, bytes: number) => void;
	onJobStart?: (id: number, recipe: string) => void;
	onJobSettled?: (id: number, recipe: string, cancelled: boolean) => void;
	/** G4 producers resident in this worker after each start and release (at most one). */
	onCausticResidency?: (resident: number) => void;
	/** G4 resident generation lifecycle and resolver accounting (WS0/WS3 telemetry). */
	onCausticGeneration?: (event: CausticGenerationEvent) => void;
};

const META: PayloadPageMeta = {
	resolution: 1,
	achievedError: null,
	achievedSupport: [],
	sampleCount: 0,
	varianceCount: 0,
};

/** Emit a payload; a live token whose page cannot be sent fails, so its slot is freed. */
function emit(context: BoundedProductContext, value: unknown, final: boolean): boolean {
	if (context.emitPayload(value, META, final)) return true;
	if (!context.signal.aborted) throw new Error('payload-emit-failed');
	return false;
}

const yieldTask = yieldCooperative;

/** Cross-thread comparable instant (`timeOrigin + now`), in epoch milliseconds. */
const workerEpochMs = (): number => performance.timeOrigin + performance.now();
const CAUSTIC_RECENT_EXITS = 16;
/** A page that knows the light of its World asks for it within this time. */
const QUIET_MS = 100;
/** How long a first look waits for the solve that its plan was asked for (ms). */
const LOOK_CLAIM_MS = 5000;
/** What a page asks for once it knows the light. */
const CAUSTIC_RECIPES: ReadonlySet<string> = new Set([
	SCENE_RECIPES.caustic.name,
	SCENE_RECIPES.causticAllocate.name,
	SCENE_RECIPES.causticMilestone.name,
]);
const LIGHT_RECIPES: ReadonlySet<string> = new Set([
	SCENE_RECIPES.diffuse.name,
	SCENE_RECIPES.trace.name,
	...CAUSTIC_RECIPES,
]);

function input<T>(context: BoundedProductContext): T {
	if (context.input === undefined) throw new Error('missing-product-input');
	return decodePayload<T>(context.input, context.inputBuffers);
}

/** `input`, in tasks of a bounded length; `null` once nobody waits for the product any more. */
async function inputInTurns<T>(context: BoundedProductContext): Promise<T | null> {
	if (context.input === undefined) throw new Error('missing-product-input');
	const decoded = await runCooperativeSteps(
		decodePayloadSteps<T>(context.input, context.inputBuffers),
		createSliceClock(),
		() => context.signal.aborted,
	);
	return decoded && !context.signal.aborted ? decoded.value : null;
}

export type SceneHostOptions = {
	/** Optional initial capacity limits (defaults to tier-detected floor/sub-floor limits). */
	readonly capacityLimits?: CapacityLimits;
	/** Starts a worker that helps trace view tiles. */
	readonly spawnTileWorker?: () => TileWorkerLike;
	/** The device that everything here runs on; a device of its own otherwise. */
	readonly openDevice?: typeof openDevice;
	/** Whether the device that this worker was given is lost, and no other is there yet. */
	readonly deviceLost?: () => boolean;
};

const CAPACITY_REFUSED = 'capacity-admission-refused';

/** What `work` gives, or `null` as soon as the signal says stop, even if it said so before. */
async function untilAborted<T>(work: Promise<T | null>, signal: AbortSignal): Promise<T | null> {
	if (signal.aborted) return null;
	let stop!: () => void;
	const stopped = new Promise<null>((resolve) => (stop = () => resolve(null)));
	signal.addEventListener('abort', stop, { once: true });
	try {
		return await Promise.race([work, stopped]);
	} finally {
		signal.removeEventListener('abort', stop);
	}
}

export function createSceneHost(
	observers: SceneHostObservers = {},
	hostOptions: SceneHostOptions = {},
) {
	const scene = new OpticalScene();
	const initialLimits =
		hostOptions.capacityLimits ?? appLimits({ deviceMemory: readHostDeviceMemory() });
	const capacity: OpticalCapacity = createOpticalCapacity(initialLimits, {
		// The page decides, and sends its limits along with the jobs.
		ceiling: null,
		evictionHalfLifeMs: OPTICAL_FLOOR_POLICY.evictionHalfLifeMs,
	});
	/** Synchronized lease representing main-thread GPU + non-caustic CPU bytes (D1, display). */
	let externalCanvasLease: CapacityLease | null = null;
	const syncExternalCapacity = (sync: CausticInput['capacitySync']): void => {
		if (!sync) return;
		capacity.setLimits(sync.limits, sync.reach ?? null);
		const used = {
			gpu: Math.max(0, sync.externalUsed.gpu),
			cpu: Math.max(0, sync.externalUsed.cpu),
		};
		if (!externalCanvasLease || externalCanvasLease.released()) {
			externalCanvasLease = capacity.require('canvas-external', used, 'pinned-structural');
		} else {
			externalCanvasLease.commit(used);
		}
	};
	/** A reply with what this worker holds itself, for the page's count. */
	const counted = <T extends object>(value: T): T & WorkerHeld => {
		const { gpu, cpu } = capacity.held();
		const external = externalCanvasLease?.bytes() ?? { gpu: 0, cpu: 0 };
		return {
			...value,
			held: { gpu: Math.max(0, gpu - external.gpu), cpu: Math.max(0, cpu - external.cpu) },
			demand: capacity.demand(),
		};
	};
	/** WS4b: worker-owned relightable retention integrated with `capacity`. */
	const relightStore = createCausticRelightableStore(capacity);
	/** Last caustic generation delivered by token id, for cancelled-delivery cleanup. */
	const deliveredGenerations = new Map<number, string>();
	const generations = createCausticGenerationStore((event) => {
		if (event.event === 'released') {
			for (const [tokenId, generationId] of deliveredGenerations) {
				if (generationId === event.generationId) deliveredGenerations.delete(tokenId);
			}
			// WS4b: release an old retained entry once its last generation goes.
			relightStore.detachGeneration(event.generationId);
		}
		observers.onCausticGeneration?.(event);
	});
	/** One device for all that runs on the GPU here; opened anew after it was lost. */
	const device = keepDevice(hostOptions.openDevice ?? openDevice);
	/**
	 * A solve that was meant for the GPU is not done without it while its device is being replaced: the
	 * host has no room for all of it. Where the Canvas never had one, the host's own solve is meant.
	 */
	const deviceLost = () =>
		resolveG4ExecutionMode() !== 'incumbent' && (hostOptions.deviceLost?.() ?? false);
	const CAUSTIC_TAG_PREFIX = 'caustic:';
	const causticTag = (tokenId: number): string => `${CAUSTIC_TAG_PREFIX}${tokenId}`;
	/** Active caustic solve token scope for explicit `job-scratch` ownership attribution. */
	let activeCausticTag: string | null = null;
	/** Fallback tag for background `traceAhead` work running between `allocate`/`milestone` steps. */
	let lookOwnerTag: string | null = null;
	const fallbackCausticTag = (): string | null => {
		if (lookOwnerTag) return lookOwnerTag;
		for (const cont of activeContinuations.values()) return cont.ownerTag;
		return null;
	};
	const causticCapacity = capacity.scoped(() => activeCausticTag ?? fallbackCausticTag());
	const gpuPhotons = hostOptions.spawnTileWorker
		? createGpuTransport({ capacity: causticCapacity, device })
		: null;
	const tileHelpers = hostOptions.spawnTileWorker
		? createTileHelpers({
				spawn: hostOptions.spawnTileWorker,
				capacity,
				...(gpuPhotons ? { photons: gpuPhotons } : {}),
			})
		: null;
	const gpuRays = hostOptions.spawnTileWorker ? createGpuPatchRays({ capacity, device }) : null;
	const gpuD1 = hostOptions.spawnTileWorker ? createD1Projection(device, causticCapacity) : null;
	const diffuse = createDiffuseHost(
		scene,
		tileHelpers && gpuRays
			? () => gpuRays.begin(scene, () => tileHelpers.beginPoints(scene))
			: undefined,
		capacity,
	);
	const designs = createDesignStore(capacity);
	const pilotRepair = createPilotRepairCache(capacity);
	const planarAhead = createPlanarAhead();
	const lanes = createKeptLanes(capacity);
	const overlaps = createKeptOverlaps(capacity);
	const gpuProjectQToPatches: import('../g4/caustic-rhs').GpuProjectQToPatches | undefined = gpuD1
		? async (asked) => (resolveG4ExecutionMode() === 'incumbent' ? null : gpuD1.project(asked))
		: undefined;
	const producing = {
		capacity: causticCapacity,
		relightable: relightStore,
		designs,
		pilotRepair,
		planarAhead,
		...(tileHelpers ? { planarHelp: tileHelpers } : {}),
		lanes,
		overlaps,
		...(gpuProjectQToPatches ? { projectQToPatches: gpuProjectQToPatches } : {}),
		...(gpuPhotons ? { paths: gpuPhotons } : {}),
		...(tileHelpers ? { helpers: tileHelpers } : {}),
	};
	const gpuView = hostOptions.spawnTileWorker ? createGpuView({ capacity, device }) : null;
	void gpuView?.warm();
	gpuPhotons?.warm();
	gpuRays?.warm();
	const trace = createTraceHost(scene, (epoch, sources) => diffuse.closure(epoch, sources), {
		resolveCausticReference: (reference, epoch) => generations.resolve(reference, epoch),
		...(tileHelpers ? { helpers: tileHelpers } : {}),
		...(gpuView ? { gpu: gpuView } : {}),
	});
	/** The plan that a helper makes of the solve that is to follow first light. */
	let designing:
		| ({ readonly key: string; readonly epoch: Epoch } & ReturnType<TileHelpers['beginDesign']>)
		| null = null;
	/** The first look of the plan that is being made, or that was made last and is not opened yet. */
	let look: CausticLook | null = null;
	let unclaimed: ReturnType<typeof setTimeout> | null = null;
	const takeLook = (): { readonly look: CausticLook; readonly ownerTag: string | null } | null => {
		if (unclaimed !== null) clearTimeout(unclaimed);
		unclaimed = null;
		const taken = look;
		const ownerTag = lookOwnerTag;
		look = null;
		lookOwnerTag = null;
		return taken ? { look: taken, ownerTag } : null;
	};
	/** Settles once every look that was ended has let go, whoever ended it. */
	let looksGone: Promise<unknown> = Promise.resolve();
	const endLook = () => {
		const taken = takeLook();
		if (taken) looksGone = Promise.all([looksGone, taken.look.end()]);
		return looksGone;
	};
	/** Planar light that nobody wants any more, until the helpers have let go of it too. */
	const endPlanarAhead = () => {
		planarAhead.drop();
		return planarAhead.gone();
	};
	const dropDesign = () => {
		designing?.end();
		designing = null;
	};
	let quiet: ReturnType<typeof setTimeout> | null = null;
	/** Whether a solve with receivers was asked for since the receivers began to be built ahead of it. */
	let asked = false;
	const endQuiet = () => {
		if (quiet !== null) clearTimeout(quiet);
		quiet = null;
	};
	/**
	 * A World that is opened comes before its light. While nobody asks for anything, the receivers of
	 * both solves that light starts are built, here and with the planner. The later ones make way for
	 * whatever is asked meanwhile. After an edit the light is known, and asked for at once.
	 */
	const awaitLight = () => {
		endQuiet();
		if (!tileHelpers || !hasGlass(scene)) return;
		quiet = setTimeout(() => {
			quiet = null;
			const { maxLeaves } = DEFAULT_CAUSTIC_BUDGET;
			// Only the incumbent overlaps a tile-worker planner with GEN 1 first-light; resident modes
			// plan directly on the Canvas device via `gpuPhotons` with shared `pilotRepair`.
			if (resolveG4ExecutionMode() === 'incumbent') {
				tileHelpers.expectDesign(scene, DEFAULT_CAUSTIC_BUDGET);
			}
			const epoch = scene.epoch();
			asked = false;
			const prepare = (budget: CausticBudget, looksUp: boolean, behind: () => Promise<void>) =>
				prepareReceivers({ scene, budget, capacity, behind, looksUp });
			if (resolveG4ExecutionMode() !== 'incumbent') {
				void prepare(DEFAULT_CAUSTIC_BUDGET, true, yieldTask);
				return;
			}
			const first = { ...DEFAULT_CAUSTIC_BUDGET, coarsenAbove: firstLightLeaves(maxLeaves) };
			void prepare(first, true, yieldTask).then(() => {
				// A solve that asked meanwhile builds its own.
				if (!asked && epoch && scene.current(epoch))
					void prepare(DEFAULT_CAUSTIC_BUDGET, false, yieldToAll);
			});
		}, QUIET_MS);
	};
	/** The running G4 caustic update (one at a time; a newer one stops it). */
	type CausticToken = {
		id: number;
		stopped: boolean;
		stopObservedAtMs: number | null;
		settled: Promise<void>;
	};
	let causticRunning: CausticToken | null = null;
	let causticResident = 0;
	/** WS6: live single-continuation producer sessions keyed by continuation id. */
	type ActiveContinuation = {
		readonly continuationId: string;
		readonly epoch: Epoch;
		/** A base's plan, until the whole plan has extended it. */
		plan: Ws6ProductionPlan;
		planKey: string;
		/** Its first step was traced as a base: nothing of it is final before it is extended. */
		provisional?: boolean;
		readonly physicalKey: string;
		readonly realizationKey: string;
		readonly epochKey: string;
		readonly captureKey: string;
		readonly continuation: CausticContinuation;
		/** Explicit capacity ownership tag for continuation-lived `job-scratch` leases. */
		ownerTag: string;
		step: number;
		stopped: boolean;
		stopReason: string | null;
		busy: boolean;
		token: CausticToken | null;
	};
	const activeContinuations = new Map<string, ActiveContinuation>();
	const MAX_ACTIVE_CONTINUATIONS = 4;
	/** Worker-side `produceCaustic` lifecycle telemetry (qualification; never behaviour). */
	let causticActive: {
		tokenId: number;
		epoch: Epoch;
		kind: CausticWorkerJobKind;
		startedAtMs: number;
		token: CausticToken;
	} | null = null;
	let causticLastExit: CausticWorkerExit | null = null;
	let causticExits = 0;
	/** Bounded history so a poller cannot miss an exit overwritten by later jobs. */
	const causticRecentExits: CausticWorkerExit[] = [];
	const stopCausticToken = (token: CausticToken): void => {
		if (!token.stopped) token.stopObservedAtMs ??= workerEpochMs();
		token.stopped = true;
	};
	const recordCausticExit = (
		token: CausticToken,
		epoch: Epoch,
		aborted: boolean,
		kind: CausticWorkerJobKind,
	): void => {
		const exitedAtMs = workerEpochMs();
		const stats = capacity.stats();
		const own = capacity.scratchFor(causticTag(token.id));
		causticExits += 1;
		causticLastExit = {
			serial: causticExits,
			tokenId: token.id,
			epoch,
			kind,
			aborted,
			stopObservedAtMs: token.stopObservedAtMs ?? (aborted ? exitedAtMs : null),
			producerExitedAtMs: exitedAtMs,
			jobScratchAtExit: {
				gpu: stats.byClass['job-scratch'].gpu,
				cpu: stats.byClass['job-scratch'].cpu,
			},
			scratchOwnersAtExit: stats.scratchOwners,
			tokenScratchAtExit: { gpu: own.gpu, cpu: own.cpu },
			tokenScratchOwnersAtExit: own.owners,
		};
		causticRecentExits.push(causticLastExit);
		if (causticRecentExits.length > CAUSTIC_RECENT_EXITS) causticRecentExits.shift();
		causticActive = null;
		activeCausticTag = null;
	};
	function causticStatus(): CausticWorkerStatus {
		const stats = capacity.stats();
		const activeOwn =
			causticActive === null ? null : capacity.scratchFor(causticTag(causticActive.tokenId));
		const pendingRetirement: Record<number, { gpu: number; cpu: number }> = {};
		for (const [tag, bytes] of Object.entries(capacity.scratchByTag())) {
			if (!tag.startsWith(CAUSTIC_TAG_PREFIX)) continue;
			const tokenId = Number(tag.slice(CAUSTIC_TAG_PREFIX.length));
			if (!Number.isFinite(tokenId)) continue;
			if (causticActive !== null && tokenId === causticActive.tokenId) continue;
			pendingRetirement[tokenId] = { gpu: bytes.gpu, cpu: bytes.cpu };
		}
		return {
			active:
				causticActive === null
					? null
					: {
							tokenId: causticActive.tokenId,
							epoch: causticActive.epoch,
							kind: causticActive.kind,
							startedAtMs: causticActive.startedAtMs,
							stopObservedAtMs: causticActive.token.stopObservedAtMs,
							scratch: { gpu: activeOwn!.gpu, cpu: activeOwn!.cpu },
							scratchOwners: activeOwn!.owners,
						},
			jobScratch: {
				gpu: stats.byClass['job-scratch'].gpu,
				cpu: stats.byClass['job-scratch'].cpu,
			},
			scratchOwners: stats.scratchOwners,
			pendingRetirement,
			lastExit: causticLastExit,
			recentExits: causticRecentExits.slice(),
			exits: causticExits,
			sampledAtMs: workerEpochMs(),
		};
	}

	async function integrateSnapshot({ snapshot, buffers, signal }: BoundedSnapshotIntegration) {
		if (snapshot.manifest.version !== SCENE_MANIFEST_VERSION)
			throw new Error('unsupported-manifest-version');
		if (snapshot.content === undefined) throw new Error('missing-snapshot-content');
		const content = decodePayload<SceneContent>(snapshot.content, buffers);
		const epoch: Epoch = content.update.epoch;
		if (!sameEpoch(epoch, snapshot.epoch)) throw new Error('content-epoch-mismatch');
		scene.discardStaged();
		const abandoned = () => {
			scene.discardStaged();
			return new Error('cancelled');
		};
		// Bound the integration work per scheduling turn using the WS5 policy upload cap (C25).
		for (const batch of planMeshUploads(content.meshes, POLICY_OPTICAL_UPLOAD_BYTES).batches) {
			if (signal.aborted) throw abandoned();
			const staged = scene.stageMeshes(batch);
			if (!staged.ok) {
				scene.discardStaged();
				throw new Error(staged.reason);
			}
			observers.onStageBatch?.(
				batch.length,
				batch.reduce((sum, mesh) => sum + meshUploadBytes(mesh), 0),
			);
			await yieldTask();
		}
		if (signal.aborted) throw abandoned();
		// Commit: nothing below observes the abandonment signal.
		diffuse.interrupt();
		trace.interrupt();
		tileHelpers?.release();
		gpuView?.release();
		if (causticRunning) stopCausticToken(causticRunning);
		planarAhead.drop();
		releaseAllContinuations('snapshot-installed');
		const result = scene.install(
			{ ...content.update, meshes: [] },
			{ keys: content.meshes.map((mesh) => mesh.key) },
		);
		scene.discardStaged();
		if (result.status !== 'installed') {
			diffuse.reset();
			throw new Error(result.reason);
		}
		// The commit mutates the optical scene in place: retained receiver geometry
		// belongs to the previous snapshot and serves no other World than that one,
		// and every earlier resident generation is invalidated immediately.
		leaveReceiverGeometry(scene);
		generations.releaseAll('snapshot-installed');
		diffuse.installed(result.bounds);
		awaitLight();
		return { detail: result };
	}

	async function query(context: BoundedProductContext): Promise<void> {
		const { epoch, queries } = input<QueryInput>(context);
		const ids = queries.map((_, index) => index);
		const { values, stopped } = await runCooperativeBatches(
			ids,
			(index) => queryOpticalScene(scene, queries[index]!),
			() => context.signal.aborted || !scene.current(epoch),
			yieldTask,
			{ min: 32, max: 128, budgetMs: 4 },
		);
		if (context.signal.aborted) return;
		const results =
			stopped || values.length !== queries.length
				? queries.map(() => uncertainty('superseded'))
				: values;
		emit(context, { results }, true);
	}

	async function solidTable(context: BoundedProductContext): Promise<void> {
		const request = input<SolidTableInput>(context);
		await yieldTask();
		if (context.signal.aborted) return;
		if (!scene.current(request.epoch)) {
			emit(context, { table: null, reason: 'superseded' }, true);
			return;
		}
		let output: { table: unknown; reason?: string };
		try {
			const table = await scene.solidExitTableCooperative(
				request.mesh,
				request.medium,
				request.materialIndices,
				{ cancelled: () => context.signal.aborted || !scene.current(request.epoch), sliceMs: 6 },
			);
			if (context.signal.aborted) return;
			output = scene.current(request.epoch) ? { table } : { table: null, reason: 'superseded' };
		} catch (error) {
			output = {
				table: null,
				reason: error instanceof Error ? error.message : 'solid-table-error',
			};
		}
		emit(context, output, true);
	}

	async function diffuseProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job } = input<DiffuseInput>(context);
		const id = context.token.id;
		const stop = () => diffuse.cancel(id);
		context.signal.addEventListener('abort', stop, { once: true });
		try {
			const outcome = await diffuse.run(id, epoch, job).catch(() => ({
				status: 'cancelled' as const,
				epoch,
				reason: 'worker-diffuse-error',
			}));
			if (!context.signal.aborted) emit(context, counted({ outcome }), true);
		} finally {
			context.signal.removeEventListener('abort', stop);
		}
	}

	/** The solve on screen, for a page that carries it through an edit. */
	async function liveKitProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job } = input<LiveKitInput>(context);
		await yieldTask();
		const outcome = await diffuse.live(epoch, job, () => context.signal.aborted);
		if (!context.signal.aborted) emit(context, { outcome } satisfies LiveKitOutput, true);
	}

	async function traceProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job } = input<TraceInput>(context);
		// Only an update is followed by a solve, so nobody will ask for its plan any more.
		if (!job.interim) dropDesign();
		const id = context.token.id;
		const stop = () => trace.cancel(id);
		context.signal.addEventListener('abort', stop, { once: true });
		try {
			const outcome = await trace
				.run(id, epoch, job, (pass) => {
					emit(context, counted({ outcome: pass }), false);
				})
				.catch(() => ({
					status: 'cancelled' as const,
					epoch,
					reason: 'worker-trace-error',
				}));
			// The picture is settled: what is kept only to make the next one sooner may go.
			if (!job.interim) capacity.trim(workingTarget(capacity.limits()));
			if (!context.signal.aborted) emit(context, counted({ outcome }), true);
		} finally {
			context.signal.removeEventListener('abort', stop);
		}
	}

	function releaseEntry(entry: ActiveContinuation, reason: string): void {
		if (activeContinuations.get(entry.continuationId) === entry)
			activeContinuations.delete(entry.continuationId);
		entry.stopped = true;
		entry.token = null;
		if (!entry.continuation.released) {
			try {
				entry.continuation.release(reason);
			} catch {
				// Releasing a continuation must not fail worker cleanup.
			}
		}
	}

	function requestStopContinuation(entry: ActiveContinuation, reason: string): void {
		entry.stopped = true;
		entry.stopReason = reason;
		if (entry.token) {
			stopCausticToken(entry.token);
			diffuse.cancel(entry.token.id);
		}
		if (!entry.busy) releaseEntry(entry, reason);
	}

	function releaseAllContinuations(reason: string): void {
		void endLook();
		for (const entry of [...activeContinuations.values()]) requestStopContinuation(entry, reason);
	}

	/** A field that was handed over and that nothing here will hold. */
	function letFieldGo(outcome: CausticOutcome): void {
		if (outcome.status === 'published') lateField(outcome.candidate.field)?.letGo();
	}

	function installPublishedOutcome(produced: Extract<CausticOutcome, { status: 'published' }>) {
		try {
			return installHanded(produced);
		} finally {
			// Whoever keeps it has taken a hold of its own.
			letFieldGo(produced);
		}
	}
	function installHanded(produced: Extract<CausticOutcome, { status: 'published' }>):
		| { readonly ok: true; readonly published: CausticResidentPublished }
		| {
				readonly ok: false;
				readonly outcome: Exclude<CausticResidentOutcome, { status: 'published' }>;
		  } {
		const sent = transferableCausticReport(produced.report);
		if (!sent.ok) {
			const { epoch, sourcesKey } = produced;
			return {
				ok: false,
				outcome: {
					status: 'withheld',
					epoch,
					sourcesKey,
					reason: sent.reason,
					report: sent.report,
				},
			};
		}
		let effective = { ...produced, report: sent.report };
		const retentionId = effective.candidate.retentionId;
		const retentionPinned = retentionId !== undefined && relightStore.pinEntry(retentionId);
		if (retentionId !== undefined && !retentionPinned) {
			const {
				retentionId: _detachedRetentionId,
				retainedFieldBytes: _detachedSharedBytes,
				...fullCandidate
			} = effective.candidate;
			effective = { ...effective, candidate: fullCandidate };
		}
		let installed: ReturnType<typeof generations.installAtomic>;
		try {
			installed = generations.installAtomic(effective, produced.epoch, { capacity });
		} catch (error) {
			if (retentionPinned && retentionId !== undefined) relightStore.unpinEntry(retentionId);
			throw error;
		}
		if (!installed.ok) {
			if (retentionPinned && retentionId !== undefined) relightStore.unpinEntry(retentionId);
			return {
				ok: false,
				outcome: {
					status: 'withheld',
					epoch: effective.epoch,
					sourcesKey: effective.sourcesKey,
					reason: 'capacity-admission-refused',
					report: {
						...effective.report,
						labels: [...effective.report.labels, 'capacity-admission-refused'].sort(),
						detail: `phase=${installed.refusal.phase} domain=${installed.refusal.domain} deficit=${installed.refusal.deficitBytes}B`,
					},
				},
			};
		}
		const descriptor = installed.descriptor;
		// Should this view end, the next one goes on with this light.
		lateSolveIn(effective.candidate.field)?.light.takeAlong();
		if (retentionPinned && retentionId !== undefined) {
			const attached = relightStore.attachGeneration(retentionId, descriptor.generationId);
			relightStore.unpinEntry(retentionId);
			if (!attached) {
				generations.release(descriptor.generationId, 'retention-attachment-lost');
				return {
					ok: false,
					outcome: {
						status: 'withheld',
						epoch: effective.epoch,
						sourcesKey: effective.sourcesKey,
						reason: 'retention-attachment-lost',
						report: {
							...effective.report,
							labels: [...effective.report.labels, 'relight-retention-attachment-lost'].sort(),
							detail: 'retained entry was not live at generation attachment',
						},
					},
				};
			}
		}
		return {
			ok: true,
			published: {
				status: 'published',
				epoch: effective.epoch,
				sourcesKey: effective.sourcesKey,
				generation: descriptor,
				identity: effective.identity,
				casterKey: effective.casterKey,
				maxCasterRoughness: effective.maxCasterRoughness,
				report: effective.report,
			},
		};
	}

	/**
	 * G4 Stage 6a: the caustic producer shares this worker's scene and its one
	 * D1 host. An install or a superseding D1 job stops it; its token's abort
	 * cancels it between bounded units, and it holds nothing once settled.
	 */
	async function causticProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job, next, capacitySync } = input<CausticInput>(context);
		syncExternalCapacity(capacitySync);
		dropDesign();
		if (
			next &&
			scene.current(epoch) &&
			relightStore.stats().entries > 0 &&
			relightStore.answers(
				worldKeyOf(scene),
				relightSourceDescriptorsFromAdmitted(
					admitForwardSources(causticSourceCandidates(next.job.sources).candidates).admitted.filter(
						(source) => source.storedGain > 0,
					),
				),
			)
		) {
			// Finished light for this world is at hand: a first look at it would only take time.
			const outcome: CausticResidentOutcome = {
				status: 'cancelled',
				epoch,
				reason: 'relight-ready',
			};
			emit(context, { outcome }, true);
			return;
		}
		if (next && scene.current(epoch) && keptDesignFor(designs, scene, next.job)) {
			// A first look would come 11 s sooner than the light and make that 8 to 10 s later. Without one,
			// only caustics are missing until then: indirect light is shown as soon as it is known.
			const outcome: CausticResidentOutcome = {
				status: 'cancelled',
				epoch,
				reason: 'design-ready',
			};
			emit(context, { outcome }, true);
			return;
		}
		// Neither finished light nor a design is at hand:
		// In resident modes with GPU workers, skip disposable GEN 1 and plan directly on the Canvas device in
		// `causticAllocateProduct` (zero relay IPC, shared `receiverGeometryCache` + `pilotRepair`).
		if (
			next &&
			tileHelpers &&
			scene.current(epoch) &&
			resolveG4ExecutionMode() !== 'incumbent' &&
			job.designEpochTag === 'first-light'
		) {
			const outcome: CausticResidentOutcome = {
				status: 'cancelled',
				epoch,
				reason: 'design-ready',
			};
			emit(context, { outcome }, true);
			return;
		}
		if (next && tileHelpers && scene.current(epoch)) {
			designing = {
				key: next.key,
				epoch,
				...tileHelpers.beginDesign(scene, {
					epoch,
					job: next.job,
					aims: designs.aims(),
				}),
			};
		}
		releaseAllContinuations('superseded');
		const previous = causticRunning;
		if (previous) {
			stopCausticToken(previous);
			diffuse.cancel(previous.id);
		}
		let settle!: () => void;
		const token: CausticToken = {
			id: context.token.id,
			stopped: false,
			stopObservedAtMs: null,
			settled: new Promise<void>((resolve) => (settle = resolve)),
		};
		causticRunning = token;
		const stop = () => {
			stopCausticToken(token);
			diffuse.cancel(token.id);
		};
		context.signal.addEventListener('abort', stop, { once: true });
		try {
			// WS5/C26: on an optical-epoch change, detach and release the old
			// generation before reserving memory; on a same-epoch refinement, keep
			// the prior generation live until `installAtomic` swaps atomically.
			const nextEpochKey = `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
			const residentStats = generations.stats();
			if (residentStats.epochKey !== null && residentStats.epochKey !== nextEpochKey) {
				generations.releaseAll('obsolete-epoch');
			}
			if (previous) await previous.settled;
			causticResident += 1;
			observers.onCausticResidency?.(causticResident);
			let produced: CausticOutcome;
			activeCausticTag = causticTag(token.id);
			causticActive = {
				tokenId: token.id,
				epoch,
				kind: 'caustic',
				startedAtMs: workerEpochMs(),
				token,
			};
			try {
				produced = await produceCaustic(
					scene,
					diffuse,
					token.id,
					epoch,
					job,
					() => token.stopped || context.signal.aborted,
					producing,
				);
			} catch (error) {
				// A producer fault is reported as failed, never light: the controller
				// fails closed and retries on D1 resettlement or a key change, not hot.
				produced = {
					status: 'failed',
					epoch,
					reason: 'worker-caustic-error',
					detail: error instanceof Error ? error.message : String(error),
				};
			} finally {
				// `produceCaustic` has returned (its `finally` released the job-scratch
				// lease); a replacement job cannot start until `token.settled`.
				recordCausticExit(token, epoch, token.stopped || context.signal.aborted, 'caustic');
				causticResident -= 1;
				observers.onCausticResidency?.(causticResident);
			}
			const obsolete =
				token.stopped ||
				context.signal.aborted ||
				!scene.current(epoch) ||
				!sameEpoch(produced.epoch, epoch);
			if (obsolete) {
				letFieldGo(produced);
				if (!context.signal.aborted)
					emit(
						context,
						{
							outcome: {
								status: 'cancelled',
								epoch,
								reason: 'superseded',
							} satisfies CausticResidentOutcome,
						},
						true,
					);
				return;
			}
			let outcome: CausticResidentOutcome;
			if (produced.status === 'published') {
				// WS5/C26: atomic dual-slot swap charges old + new simultaneously on
				// same-epoch updates, detaches old first on epoch changes, and keeps
				// the committed generation charged in `committed-optical` after
				// produceCaustic's scratch lease releases.
				const installed = installPublishedOutcome(produced);
				if (!installed.ok) {
					emit(context, { outcome: installed.outcome }, true);
					return;
				}
				const published = installed.published;
				const descriptor = published.generation;
				if (context.signal.aborted || token.stopped || !scene.current(epoch)) {
					generations.release(descriptor.generationId, 'delivery-obsolete');
					return;
				}
				outcome = published;
				let delivered = false;
				try {
					delivered = emit(context, counted({ outcome: published }), true);
				} finally {
					if (delivered) deliveredGenerations.set(token.id, descriptor.generationId);
					else generations.release(descriptor.generationId, 'delivery-failed');
				}
				return;
			}
			// A deterministic refusal/absence on a new key supersedes any stale generation.
			if (produced.status === 'absent' || produced.status === 'withheld') {
				generations.releaseAll('superseded');
				outcome = { ...produced, report: transferableCausticReport(produced.report).report };
			} else outcome = produced;
			emit(context, { outcome }, true);
		} catch (error) {
			if (!context.signal.aborted)
				emit(
					context,
					{
						outcome: {
							status: 'failed',
							epoch,
							reason: 'worker-caustic-error',
							detail: `resident-install-failed: ${error instanceof Error ? error.message : String(error)}`,
						} satisfies CausticResidentOutcome,
					},
					true,
				);
		} finally {
			context.signal.removeEventListener('abort', stop);
			if (causticRunning === token) causticRunning = null;
			settle();
		}
	}

	function milestoneEpochKey(epoch: Epoch): string {
		return `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
	}

	function withheldMilestoneReply(
		request: Ws6MilestoneRequest,
		plan: Ws6ProductionPlan,
		reason: string,
		detail?: string,
	): Ws6MilestoneReply<CausticMilestoneCandidate> {
		const flags: { failedPhysicalLaw?: boolean; invalidSolver?: boolean } = {};
		if (reason.includes('failed-physical-law')) flags.failedPhysicalLaw = true;
		if (reason.includes('invalid-solver')) flags.invalidSolver = true;
		// Refusals report truthfully that nothing was sealed: no ranges and zero
		// committed roots per source.
		const sealedBySource: Record<string, number[]> = {};
		for (const source of plan.sources)
			sealedBySource[source.sourceId] = new Array<number>(plan.replicateCount).fill(0);
		return {
			contract: WS6_MILESTONE_REPLY_CONTRACT,
			continuationId: request.continuationId,
			tokenId: request.tokenId,
			physicalKey: request.physicalKey,
			realizationKey: request.realizationKey,
			planKey: request.planKey,
			epochKey: request.epochKey,
			captureKey: request.captureKey,
			step: request.step,
			finalSeal: request.finalSeal,
			sealedRanges: [],
			sealedBySource,
			outcome: 'withheld',
			...(Object.keys(flags).length > 0 ? { flags } : {}),
			reason,
			...(detail ? { detail } : {}),
		};
	}

	/**
	 * WS6-correct · validation-pilot allocation preflight. Runs the shared
	 * production kernel in allocation mode and returns the canonical plan; no
	 * generation is installed and no continuation is opened.
	 */
	async function causticAllocateProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job, key, capacitySync, base } = input<CausticAllocateInput>(context);
		syncExternalCapacity(capacitySync);
		releaseAllContinuations('superseded');
		const id = context.token.id;
		const previous = causticRunning;
		if (previous) {
			stopCausticToken(previous);
			diffuse.cancel(previous.id);
		}
		let settle!: () => void;
		const token: CausticToken = {
			id,
			stopped: false,
			stopObservedAtMs: null,
			settled: new Promise<void>((resolve) => (settle = resolve)),
		};
		causticRunning = token;
		let resident = false;
		let reply: Ws6AllocationReply | null = null;
		const stop = () => {
			stopCausticToken(token);
			diffuse.cancel(token.id);
		};
		context.signal.addEventListener('abort', stop, { once: true });
		/** The base, once its first look began; it answers why it has no light, if it has none. */
		let tracing: Promise<string | null> | null = null;
		try {
			if (previous) await previous.settled;
			// Release any unclaimed early look from a prior naturally completed allocation before starting anew.
			await endLook();
			if (deviceLost()) {
				// Not a failure of the solve, which would have the next one do with less.
				reply = {
					contract: WS6_ALLOCATION_REPLY_CONTRACT,
					ok: false,
					outcome: { status: 'cancelled', epoch, reason: 'gpu-device-lost' },
				};
			} else if (!token.stopped && !context.signal.aborted && scene.current(epoch)) {
				causticResident += 1;
				resident = true;
				observers.onCausticResidency?.(causticResident);
				activeCausticTag = causticTag(id);
				causticActive = {
					tokenId: id,
					epoch,
					kind: 'allocate',
					startedAtMs: workerEpochMs(),
					token,
				};
				try {
					const planning = {
						scene,
						d1: diffuse,
						id,
						epoch,
						job,
						stopped: () => token.stopped || context.signal.aborted,
						observers: producing,
					};
					const design =
						designing && designing.key === key && sameEpoch(designing.epoch, epoch)
							? designing
							: null;
					// The solve needs its receivers whatever the plan says of its paths.
					if (design) await prepareCausticReceivers(planning);
					// The plan is still counted out when its cells are known already.
					const partition = design && (await untilAborted(design.partition, context.signal));
					if (partition && !planning.stopped()) await prepareCausticReceivers(planning, partition);
					const planned = design && (await untilAborted(design.result, context.signal));
					// A newer solve may have one of its own by now.
					if (design && designing === design) dropDesign();
					// Without room for a helper's plan, this worker makes one within what is left.
					const refused = planned && !planned.ok && planned.outcome.reason === CAPACITY_REFUSED;
					const result = planning.stopped()
						? null
						: planned && !refused
							? planned
							: await allocateCausticProductionPlan({
									...planning,
									observers: {
										...producing,
										beginLook(plan) {
											void endLook();
											lookOwnerTag = causticTag(id);
											look = beginCausticLook({ ...planning, plan });
											if (!base) return;
											const early = takeLook();
											// The continuation that follows is named by its own entry.
											if (early) tracing = traceBase(context, early, planning, token, plan, base);
										},
									},
								});
					if (
						result &&
						!token.stopped &&
						!context.signal.aborted &&
						scene.current(epoch) &&
						sameEpoch(result.ok ? epoch : result.outcome.epoch, epoch)
					) {
						if (result.ok) {
							reply = {
								contract: WS6_ALLOCATION_REPLY_CONTRACT,
								ok: true,
								plan: result.plan,
								allocation: result.allocation,
								guideKey: result.guideKey && compactIdentity(result.guideKey),
								labels: result.labels,
							};
						} else {
							reply = {
								contract: WS6_ALLOCATION_REPLY_CONTRACT,
								ok: false,
								outcome:
									'report' in result.outcome && result.outcome.report
										? {
												...result.outcome,
												report: transferableCausticReport(result.outcome.report).report,
											}
										: result.outcome,
							};
						}
					}
				} catch (error) {
					if (!token.stopped && !context.signal.aborted)
						reply = {
							contract: WS6_ALLOCATION_REPLY_CONTRACT,
							ok: false,
							outcome: {
								status: 'failed',
								epoch,
								reason: 'worker-caustic-error',
								detail: `caustic allocation: ${error instanceof Error ? error.message : String(error)}`,
							},
						};
				} finally {
					// Nor before its base has: both are this job, and what stops one stops the other.
					const refused = await tracing;
					if (refused && reply?.ok)
						reply = { ...reply, labels: [...reply.labels, `ws6-base-refused:${refused}`] };
					// A stopped plan has not left before the look it began has given back its memory.
					const over = token.stopped || context.signal.aborted;
					if (over || !reply?.ok) await endLook();
					if (over) await endPlanarAhead();
					// Nor before its base has: what no plan will come for is held by nobody else.
					if (over)
						for (const entry of [...activeContinuations.values()])
							if (entry.provisional && entry.ownerTag === causticTag(id)) {
								releaseEntry(entry, 'cancelled');
								await entry.continuation.drain?.();
							}
					recordCausticExit(token, epoch, token.stopped || context.signal.aborted, 'allocate');
				}
			}
		} finally {
			if (resident) {
				causticResident -= 1;
				observers.onCausticResidency?.(causticResident);
			}
			if (causticRunning === token) causticRunning = null;
			context.signal.removeEventListener('abort', stop);
			settle();
		}
		if (context.signal.aborted || !reply?.ok) await endLook();
		// Whoever asked for the plan opens it at once, or not at all.
		else if (look) unclaimed = setTimeout(endLook, LOOK_CLAIM_MS);
		if (!context.signal.aborted)
			emit(context, counted({ reply }) satisfies CausticAllocateOutput, true);
	}

	/**
	 * Walks one step of a live continuation and installs what it publishes. The entry is let go where
	 * the step was stopped, refused or the last.
	 */
	async function walkStep(
		context: BoundedProductContext,
		entry: ActiveContinuation,
		token: CausticToken,
		epoch: Epoch,
		request: Ws6MilestoneRequest,
		plan: Ws6ProductionPlan,
	): Promise<{
		readonly reply: Ws6MilestoneReply<CausticMilestoneCandidate> | null;
		readonly deliveredGenerationId: string | null;
	}> {
		let reply: Ws6MilestoneReply<CausticMilestoneCandidate> | null = null;
		let deliveredGenerationId: string | null = null;
		const stopped = () => entry.stopped || token.stopped || context.signal.aborted;
		entry.busy = true;
		entry.token = token;
		let outcome: CausticOutcome;
		try {
			outcome = await entry.continuation.runStep({
				step: request.step,
				ranges: request.ranges,
				finalSeal: request.finalSeal,
				d1Id: token.id,
				stopped,
			});
		} catch (error) {
			outcome = {
				status: 'failed',
				epoch,
				reason: 'worker-caustic-error',
				detail: error instanceof Error ? error.message : String(error),
			};
		}
		entry.busy = false;
		entry.token = null;
		if (stopped()) {
			letFieldGo(outcome);
			releaseEntry(entry, entry.stopReason ?? 'cancelled');
		} else if (outcome.status === 'cancelled' || outcome.status === 'superseded') {
			releaseEntry(entry, outcome.reason);
		} else if (outcome.status === 'published') {
			const sealedRanges = entry.continuation.sealedRanges;
			const sealedBySource = entry.continuation.sealedBySource;
			const installed = installPublishedOutcome(outcome);
			if (!installed.ok) {
				releaseEntry(entry, 'install-refused');
				const detail = 'detail' in installed.outcome ? installed.outcome.detail : undefined;
				reply = withheldMilestoneReply(request, plan, installed.outcome.reason, detail);
			} else {
				const published = installed.published;
				const progressFlags = ws6PublishedReplyFlags(outcome.report);
				reply = {
					contract: WS6_MILESTONE_REPLY_CONTRACT,
					continuationId: request.continuationId,
					tokenId: request.tokenId,
					physicalKey: request.physicalKey,
					realizationKey: request.realizationKey,
					planKey: request.planKey,
					epochKey: request.epochKey,
					captureKey: request.captureKey,
					step: request.step,
					finalSeal: request.finalSeal,
					sealedRanges,
					sealedBySource,
					outcome: 'publication',
					...(progressFlags ? { flags: progressFlags } : {}),
					candidate: published,
				};
				deliveredGenerationId = published.generation.generationId;
				if (request.finalSeal) releaseEntry(entry, 'sealed');
				else entry.step = request.step + 1;
			}
		} else {
			releaseEntry(entry, 'withheld');
			const detail = 'detail' in outcome ? outcome.detail : undefined;
			const reportLabels =
				outcome.status === 'withheld' || outcome.status === 'absent' ? outcome.report.labels : [];
			reply = withheldMilestoneReply(request, plan, outcome.reason, detail);
			if (reportLabels.includes('failed-physical-law') || reportLabels.includes('invalid-solver')) {
				reply = {
					...reply,
					flags: {
						...(reportLabels.includes('failed-physical-law') ? { failedPhysicalLaw: true } : {}),
						...(reportLabels.includes('invalid-solver') ? { invalidSolver: true } : {}),
					},
				};
			}
		}
		return { reply, deliveredGenerationId };
	}

	/**
	 * Traces the base of the plan that is being made, from its first look, and sends its light ahead of
	 * the plan. The continuation that it leaves is what the plan will extend. Where it cannot, nothing
	 * is sent and the whole plan is traced as a whole; what it answers with says why.
	 */
	async function traceBase(
		context: BoundedProductContext,
		early: { readonly look: CausticLook },
		planning: Omit<
			OpenCausticContinuationInput,
			'continuationId' | 'plan' | 'physicalKey' | 'realizationKey' | 'captureKey' | 'epochKey'
		>,
		token: CausticToken,
		look: Ws6ProductionPlan,
		ids: Ws6BaseIds,
	): Promise<string | null> {
		const { epoch } = planning;
		const request = ws6BaseRequest(ids, look);
		let entry: ActiveContinuation | null = null;
		const stopped = () => planning.stopped() || entry?.stopped === true;
		try {
			const opened = await early.look.adopt({
				...planning,
				...ids,
				plan: look,
				stopped,
				provisional: true,
			});
			if (!opened) {
				await early.look.end();
				return stopped() ? null : 'ws6-base-not-opened';
			}
			if (!opened.ok) return opened.outcome.reason;
			entry = {
				continuationId: ids.continuationId,
				epoch,
				plan: look,
				planKey: look.planKey,
				physicalKey: ids.physicalKey,
				realizationKey: ids.realizationKey,
				epochKey: ids.epochKey,
				captureKey: ids.captureKey,
				continuation: opened.continuation,
				ownerTag: causticTag(token.id),
				step: 0,
				stopped: false,
				stopReason: null,
				busy: false,
				token: null,
				provisional: true,
			};
			activeContinuations.set(entry.continuationId, entry);
			const walked = await walkStep(context, entry, token, epoch, request, look);
			const { reply, deliveredGenerationId } = walked;
			if (reply?.outcome !== 'publication') return reply?.reason ?? null;
			const sent =
				!token.stopped &&
				!context.signal.aborted &&
				scene.current(epoch) &&
				emit(context, counted({ reply: null, base: { plan: look, reply } }), false);
			if (sent && deliveredGenerationId) deliveredGenerations.set(token.id, deliveredGenerationId);
			if (!sent) {
				if (deliveredGenerationId) generations.release(deliveredGenerationId, 'delivery-obsolete');
				releaseEntry(entry, 'delivery-obsolete');
			}
			return null;
		} catch (error) {
			if (entry) releaseEntry(entry, 'worker-milestone-error');
			return `ws6-base-error: ${error instanceof Error ? error.message : String(error)}`;
		}
	}

	/**
	 * WS6-correct · one bounded milestone on the single live continuation. The
	 * worker owns the persistent accumulation prefix between requests; only a
	 * fully verified step installs a resident generation atomically.
	 */
	async function causticMilestoneProduct(context: BoundedProductContext): Promise<void> {
		// It brings the whole plan, which takes long enough to copy that others get a turn meanwhile.
		const requestInput = await inputInTurns<CausticMilestoneInput>(context);
		if (!requestInput) return;
		const { epoch, job, request, plan, capacitySync } = requestInput;
		syncExternalCapacity(capacitySync);
		const id = context.token.id;
		let reply: Ws6MilestoneReply<CausticMilestoneCandidate> | null = null;
		let deliveredGenerationId: string | null = null;
		if (
			!plan ||
			typeof plan !== 'object' ||
			!request ||
			typeof request !== 'object' ||
			plan.planKey !== request.planKey
		) {
			if (!context.signal.aborted)
				emit(context, { reply: null } satisfies CausticMilestoneOutput, true);
			return;
		}
		const protocolFailure = (reason: string, detail?: string) => {
			reply = withheldMilestoneReply(request, plan, `ws6-protocol-${reason}`, detail);
		};
		if (
			request.contract !== WS6_MILESTONE_REQUEST_CONTRACT ||
			typeof request.continuationId !== 'string' ||
			request.continuationId.length === 0 ||
			!Number.isSafeInteger(request.step) ||
			request.step < 0 ||
			request.epochKey !== milestoneEpochKey(epoch) ||
			typeof request.physicalKey !== 'string' ||
			request.physicalKey.length === 0 ||
			typeof request.realizationKey !== 'string' ||
			request.realizationKey.length === 0 ||
			typeof request.captureKey !== 'string' ||
			request.captureKey.length === 0 ||
			!Array.isArray(request.ranges)
		) {
			protocolFailure('invalid-request');
			if (!context.signal.aborted) emit(context, { reply } satisfies CausticMilestoneOutput, true);
			return;
		}
		if (!scene.current(epoch)) {
			const existing = activeContinuations.get(request.continuationId);
			if (existing) {
				if (existing.busy) requestStopContinuation(existing, 'obsolete-acceptance');
				else releaseEntry(existing, 'obsolete-acceptance');
			}
			if (!context.signal.aborted)
				emit(context, { reply: null } satisfies CausticMilestoneOutput, true);
			return;
		}
		const nextEpochKey = milestoneEpochKey(epoch);
		const residentStats = generations.stats();
		if (residentStats.epochKey !== null && residentStats.epochKey !== nextEpochKey)
			generations.releaseAll('obsolete-epoch');
		let entry = activeContinuations.get(request.continuationId);
		if (entry) {
			const identityMismatch =
				request.expectedContinuationId !== entry.continuationId ||
				request.step !== entry.step ||
				(entry.provisional
					? request.extendsPlanKey !== entry.planKey
					: request.planKey !== entry.planKey) ||
				request.physicalKey !== entry.physicalKey ||
				request.realizationKey !== entry.realizationKey ||
				request.epochKey !== entry.epochKey ||
				request.captureKey !== entry.captureKey ||
				!sameEpoch(entry.epoch, epoch);
			if (entry.stopped || identityMismatch) {
				// Never pull the store/lease of a step that is still tracing.
				if (entry.busy) requestStopContinuation(entry, 'protocol-mismatch');
				else releaseEntry(entry, 'protocol-mismatch');
				protocolFailure('continuation-mismatch');
				if (!context.signal.aborted)
					emit(context, { reply } satisfies CausticMilestoneOutput, true);
				return;
			}
			if (entry.busy) {
				requestStopContinuation(entry, 'continuation-busy');
				protocolFailure('continuation-busy');
				if (!context.signal.aborted)
					emit(context, { reply } satisfies CausticMilestoneOutput, true);
				return;
			}
		} else {
			if (request.step !== 0 || request.expectedContinuationId !== undefined) {
				protocolFailure('missing-continuation');
				if (!context.signal.aborted)
					emit(context, { reply } satisfies CausticMilestoneOutput, true);
				return;
			}
			// One live continuation per producer: a new continuation supersedes
			// any previous one before it traces roots.
			for (const existing of [...activeContinuations.values()])
				requestStopContinuation(existing, 'superseded');
			if (activeContinuations.size >= MAX_ACTIVE_CONTINUATIONS) {
				const oldest = activeContinuations.values().next().value as ActiveContinuation | undefined;
				if (oldest) requestStopContinuation(oldest, 'continuation-limit');
			}
		}
		const previous = causticRunning;
		if (previous) {
			stopCausticToken(previous);
			diffuse.cancel(previous.id);
		}
		let settle!: () => void;
		const token: CausticToken = {
			id,
			stopped: false,
			stopObservedAtMs: null,
			settled: new Promise<void>((resolve) => (settle = resolve)),
		};
		causticRunning = token;
		const stop = () => {
			stopCausticToken(token);
			diffuse.cancel(token.id);
		};
		context.signal.addEventListener('abort', stop, { once: true });
		let addedEntry = false;
		let resident = false;
		let entryRef: ActiveContinuation | null = entry ?? null;
		const heldBefore = generations.stats().generationId;
		try {
			if (previous) await previous.settled;
			// No reply says that it was cancelled.
			if (!context.signal.aborted && !token.stopped && scene.current(epoch) && !deviceLost()) {
				causticResident += 1;
				resident = true;
				observers.onCausticResidency?.(causticResident);
				activeCausticTag = causticTag(id);
				causticActive = {
					tokenId: id,
					epoch,
					kind: 'milestone',
					startedAtMs: workerEpochMs(),
					token,
				};
				if (!entry) {
					const opening: OpenCausticContinuationInput = {
						scene,
						d1: diffuse,
						id,
						epoch,
						job,
						stopped: () => token.stopped || context.signal.aborted || entryRef?.stopped === true,
						observers: producing,
						continuationId: request.continuationId,
						plan,
						physicalKey: request.physicalKey,
						realizationKey: request.realizationKey,
						epochKey: request.epochKey,
						captureKey: request.captureKey,
					};
					const early = takeLook();
					const adopted =
						early && sameEpoch(early.look.epoch, epoch) ? await early.look.adopt(opening) : null;
					if (adopted && early?.ownerTag) {
						capacity.retag(early.ownerTag, causticTag(id), {
							onlyJobScratch: true,
							onlyWithCpu: true,
						});
					}
					if (early && !adopted) await early.look.end();
					const opened = adopted ?? (await openCausticContinuation(opening));
					if (!opened.ok) {
						const outcome = opened.outcome;
						if (outcome.status === 'cancelled' || outcome.status === 'superseded') reply = null;
						else {
							const detail = 'detail' in outcome ? outcome.detail : undefined;
							const flags =
								outcome.status === 'absent' || outcome.status === 'withheld'
									? outcome.report.labels
									: [];
							reply = withheldMilestoneReply(request, plan, outcome.reason, detail);
							if (flags.includes('failed-physical-law') || flags.includes('invalid-solver')) {
								reply = {
									...reply,
									flags: {
										...(flags.includes('failed-physical-law') ? { failedPhysicalLaw: true } : {}),
										...(flags.includes('invalid-solver') ? { invalidSolver: true } : {}),
									},
								};
							}
						}
					} else {
						entry = {
							continuationId: request.continuationId,
							epoch,
							plan,
							planKey: plan.planKey,
							physicalKey: request.physicalKey,
							realizationKey: request.realizationKey,
							epochKey: request.epochKey,
							captureKey: request.captureKey,
							continuation: opened.continuation,
							ownerTag: causticTag(id),
							step: 0,
							stopped: false,
							stopReason: null,
							busy: false,
							token: null,
						};
						activeContinuations.set(entry.continuationId, entry);
						entryRef = entry;
						addedEntry = true;
					}
				} else if (entry.ownerTag !== causticTag(id)) {
					// Transfer continuation-lived CPU scratch ownership from the previous
					// milestone token to this active milestone token so leaks cannot hide
					// under a prior token's tag.
					capacity.retag(entry.ownerTag, causticTag(id), {
						onlyJobScratch: true,
						onlyWithCpu: true,
					});
					entry.ownerTag = causticTag(id);
				}
				if (entry && reply === null && request.extendsPlanKey !== undefined && entry.provisional) {
					entry.busy = true;
					entry.token = token;
					const refused = await entry.continuation.extend({
						scene,
						d1: diffuse,
						id,
						epoch,
						job,
						stopped: () => entry!.stopped || token.stopped || context.signal.aborted,
						observers: producing,
						continuationId: request.continuationId,
						plan,
						physicalKey: request.physicalKey,
						realizationKey: request.realizationKey,
						epochKey: request.epochKey,
						captureKey: request.captureKey,
					});
					entry.busy = false;
					entry.token = null;
					if (refused === null) {
						entry.plan = plan;
						entry.planKey = plan.planKey;
						entry.provisional = false;
					} else if ('status' in refused) {
						const stopped = entry.stopped || token.stopped || context.signal.aborted;
						releaseEntry(entry, stopped ? (entry.stopReason ?? 'cancelled') : refused.reason);
						await entry.continuation.drain?.();
						reply =
							stopped || refused.status === 'cancelled' || refused.status === 'superseded'
								? null
								: withheldMilestoneReply(
										request,
										plan,
										refused.reason,
										'detail' in refused ? refused.detail : undefined,
									);
						entry = undefined;
					}
				}
				if (entry && reply === null) {
					const walked = await walkStep(context, entry, token, epoch, request, plan);
					reply = walked.reply;
					deliveredGenerationId = walked.deliveredGenerationId;
				}
			} else {
				reply = null;
				if (entry) releaseEntry(entry, 'cancelled');
			}
			if (!context.signal.aborted) {
				if (deliveredGenerationId && (token.stopped || !scene.current(epoch))) {
					generations.release(deliveredGenerationId, 'delivery-obsolete');
					if (entryRef) releaseEntry(entryRef, 'delivery-obsolete');
					deliveredGenerationId = null;
					reply = null;
				}
				const delivered = emit(context, counted({ reply }) satisfies CausticMilestoneOutput, true);
				if (deliveredGenerationId) {
					if (delivered) deliveredGenerations.set(id, deliveredGenerationId);
					else generations.release(deliveredGenerationId, 'delivery-failed');
				}
			}
		} catch (error) {
			if (entryRef) releaseEntry(entryRef, 'worker-milestone-error');
			// Once installed, this look has replaced the one before it, which the view must then not keep.
			const heldNow = generations.stats().generationId;
			const replaced = heldNow !== heldBefore;
			if (replaced && heldNow) generations.release(heldNow, 'delivery-failed');
			if (!context.signal.aborted)
				emit(
					context,
					{
						reply: withheldMilestoneReply(
							request,
							plan,
							replaced ? 'worker-delivery-error' : 'worker-caustic-error',
							`resident-install-failed: ${error instanceof Error ? error.message : String(error)}`,
						),
					} satisfies CausticMilestoneOutput,
					true,
				);
		} finally {
			context.signal.removeEventListener('abort', stop);
			if (token.stopped || context.signal.aborted) {
				await endPlanarAhead();
				await entryRef?.continuation.drain?.();
			} else if (entryRef?.continuation.released) {
				await entryRef.continuation.drain?.();
			}
			if (causticRunning === token) causticRunning = null;
			if (resident) {
				recordCausticExit(token, epoch, token.stopped || context.signal.aborted, 'milestone');
				causticResident -= 1;
				observers.onCausticResidency?.(causticResident);
			}
			settle();
			if (addedEntry && entryRef) entryRef.token = null;
		}
	}

	/** Explicit release of a generation by ID, or of a live WS6 continuation. */
	async function causticGenerationProduct(context: BoundedProductContext): Promise<void> {
		const request = input<CausticGenerationInput>(context);
		if (request.operation === 'release-continuation') {
			if (typeof request.continuationId !== 'string' || request.continuationId.length === 0)
				throw new Error('invalid-caustic-generation-request');
			const entry = activeContinuations.get(request.continuationId);
			let released = false;
			if (entry) {
				const token = entry.token;
				requestStopContinuation(entry, 'controller-release');
				if (token) await token.settled;
				if (activeContinuations.get(entry.continuationId) === entry)
					releaseEntry(entry, 'controller-release');
				released = entry.continuation.released;
			}
			emit(
				context,
				{
					released,
					continuationId: request.continuationId,
					stats: generations.stats(),
				},
				true,
			);
			return;
		}
		if (
			request.operation !== 'release' ||
			typeof request.generationId !== 'string' ||
			request.generationId.length === 0
		)
			throw new Error('invalid-caustic-generation-request');
		const released = generations.release(request.generationId, 'controller-release');
		emit(
			context,
			{
				released,
				generationId: request.generationId,
				stats: generations.stats(),
			},
			true,
		);
	}

	/**
	 * WS2 · raster navigation term. It resolves the resident generation and
	 * evaluates the navigation bank from retained D1 display rays; no solve, no
	 * tracing, no world sampling. Any unqualified or released generation fails
	 * closed.
	 */
	async function causticNavigationProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job } = input<CausticNavigationInput>(context);
		if (
			!job ||
			typeof job !== 'object' ||
			typeof job.generationId !== 'string' ||
			typeof job.epochKey !== 'string' ||
			!Array.isArray(job.sites)
		)
			throw new Error('invalid-caustic-navigation-request');
		await yieldTask();
		if (context.signal.aborted) return;
		const resolved = generations.resolveNavigation(job.generationId, job.epochKey, epoch);
		if (!resolved.ok) {
			emit(
				context,
				{
					outcome: {
						status: 'withheld',
						epoch,
						reason: resolved.reason,
						labels: [resolved.reason, 'g4-caustic-navigation'].sort(),
					} satisfies CausticNavigationOutcome,
				},
				true,
			);
			return;
		}
		let outcome: CausticNavigationOutcome;
		try {
			outcome = await diffuse.causticNavigation(
				epoch,
				job,
				{ payload: resolved.payload, isLive: resolved.isLive },
				() => context.signal.aborted || !scene.current(epoch),
			);
		} catch {
			outcome = {
				status: 'withheld',
				epoch,
				reason: 'caustic-navigation-worker-error',
				labels: ['caustic-navigation-worker-error', 'g4-caustic-navigation'],
			};
		}
		if (context.signal.aborted) return;
		if (outcome.status === 'published' && !resolved.isLive())
			outcome = {
				status: 'withheld',
				epoch,
				reason: 'generation-released',
				labels: ['generation-released', 'g4-caustic-navigation'],
			};
		if (!scene.current(epoch))
			outcome = { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
		emit(context, { outcome }, true);
	}

	/** Lightweight worker-side caustic lifecycle/scratch status (no solver work). */
	async function causticStatusProduct(context: BoundedProductContext): Promise<void> {
		input<CausticStatusInput>(context);
		emit(context, { status: causticStatus() }, true);
	}

	const recipes: Record<string, (context: BoundedProductContext) => Promise<void>> = {
		[SCENE_RECIPES.query.name]: query,
		[SCENE_RECIPES.solidTable.name]: solidTable,
		[SCENE_RECIPES.diffuse.name]: diffuseProduct,
		[SCENE_RECIPES.liveKit.name]: liveKitProduct,
		[SCENE_RECIPES.trace.name]: traceProduct,
		[SCENE_RECIPES.caustic.name]: causticProduct,
		[SCENE_RECIPES.causticAllocate.name]: causticAllocateProduct,
		[SCENE_RECIPES.causticMilestone.name]: causticMilestoneProduct,
		[SCENE_RECIPES.causticGeneration.name]: causticGenerationProduct,
		[SCENE_RECIPES.causticNavigation.name]: causticNavigationProduct,
		[SCENE_RECIPES.causticStatus.name]: causticStatusProduct,
	};

	async function requestProduct(context: BoundedProductContext): Promise<void> {
		const run = recipes[context.recipe.name];
		if (run === undefined) throw new Error('unknown-recipe');
		const id = context.token.id;
		if (LIGHT_RECIPES.has(context.recipe.name)) {
			endQuiet();
			asked ||= CAUSTIC_RECIPES.has(context.recipe.name);
		}
		observers.onJobStart?.(id, context.recipe.name);
		try {
			await run(context);
		} finally {
			observers.onJobSettled?.(id, context.recipe.name, context.signal.aborted);
		}
	}

	const onCompletedTokenCancelled = (tokenId: number): void => {
		const generationId = deliveredGenerations.get(tokenId);
		if (generationId !== undefined) generations.release(generationId, 'delivery-cancelled');
	};
	const options = { integrateSnapshot, requestProduct, onCompletedTokenCancelled } as const;
	/** Let go of everything that this host holds. */
	const release = (): void => {
		releaseAllContinuations('worker-disposed');
		endQuiet();
		dropDesign();
		tileHelpers?.release();
		gpuView?.release();
		gpuPhotons?.release();
		void device.opened()?.then((held) => held && closeTables(held));
		gpuD1?.release();
		releaseReceiverGeometry(scene);
		generations.dispose();
		relightStore.releaseAll();
		designs.release();
		pilotRepair.release();
		planarAhead.drop();
		diffuse.release();
		lanes.release();
		overlaps.release();
		externalCanvasLease?.release();
		externalCanvasLease = null;
	};
	return {
		options,
		host: () => {
			const host = createBoundedWorkerHost(options);
			return {
				...host,
				dispose() {
					release();
					host.dispose();
				},
			};
		},
		scene,
		diffuse,
		generations,
		capacity,
		relightStore,
		designs,
		lanes,
		overlaps,
		tileHelpers,
		gpuView,
		/** In-process read of the same status the `g4-caustic-status` recipe serves. */
		causticStatus,
		release,
		causticContinuationCount: () => activeContinuations.size,
		releaseCausticContinuations: (reason: string) => releaseAllContinuations(reason),
	} as const;
}

/** Attach the production scene host to a worker global. */
export function serveSceneHost(
	port: BoundedWorkerHostPort,
	observers: SceneHostObservers = {},
	hostOptions: SceneHostOptions = {},
) {
	const sceneHost = createSceneHost(observers, hostOptions);
	const served = serveBoundedWorkerHost(port, sceneHost.options);
	return {
		...served,
		dispose() {
			sceneHost.release();
			served.dispose();
		},
	};
}
