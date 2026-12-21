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
import { createDiffuseHost } from '../diffuse/host';
import { produceCaustic, type CausticOutcome } from '../g4/caustic-producer';
import type { CausticNavigationOutcome } from '../g4/navigation-display';
import { releaseReceiverGeometry } from '../g4/receiver-geometry-cache';
import { createCausticRelightableStore } from '../g4/relightable-store';
import {
	createCausticGenerationStore,
	type CausticGenerationEvent,
	type CausticResidentOutcome,
} from '../g4/resident-generation';
import { createTraceHost } from '../transport/host';
import {
	createBoundedWorkerHost,
	serveBoundedWorkerHost,
	type BoundedProductContext,
	type BoundedSnapshotIntegration,
	type BoundedWorkerHostPort,
	type PayloadPageMeta,
} from './bounded-worker-host';
import { runCooperativeBatches } from './cooperative';
import { yieldCooperative } from './yield';
import {
	createOpticalCapacity,
	type CapacityLease,
	type CapacityLimits,
	type OpticalCapacity,
} from './capacity';
import {
	detectOpticalTier,
	limitsForTier,
	OPTICAL_FLOOR_POLICY,
	readHostDeviceMemory,
} from './resource-policy';
import { decodePayload } from './payload';
import { queryOpticalScene } from './query';
import { OpticalScene } from './scene';
import {
	SCENE_MANIFEST_VERSION,
	SCENE_RECIPES,
	type CausticGenerationInput,
	type CausticInput,
	type CausticNavigationInput,
	type CausticStatusInput,
	type CausticWorkerExit,
	type CausticWorkerStatus,
	type DiffuseInput,
	type QueryInput,
	type SceneContent,
	type SolidTableInput,
	type TraceInput,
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

function input<T>(context: BoundedProductContext): T {
	if (context.input === undefined) throw new Error('missing-product-input');
	return decodePayload<T>(context.input, context.inputBuffers);
}

export type SceneHostOptions = {
	/** Optional initial capacity limits (defaults to tier-detected floor/sub-floor limits). */
	readonly capacityLimits?: CapacityLimits;
};

export function createSceneHost(
	observers: SceneHostObservers = {},
	hostOptions: SceneHostOptions = {},
) {
	const scene = new OpticalScene();
	const detectedTier = detectOpticalTier({ deviceMemory: readHostDeviceMemory() });
	const initialLimits =
		hostOptions.capacityLimits ?? limitsForTier(OPTICAL_FLOOR_POLICY, detectedTier.tier);
	const capacity: OpticalCapacity = createOpticalCapacity(initialLimits, {
		ceiling: OPTICAL_FLOOR_POLICY.limits,
		evictionHalfLifeMs: OPTICAL_FLOOR_POLICY.evictionHalfLifeMs,
	});
	/** Synchronized lease representing main-thread GPU + non-caustic CPU bytes (D1, display). */
	let externalCanvasLease: CapacityLease | null = null;
	const syncExternalCapacity = (sync: CausticInput['capacitySync']): void => {
		if (!sync) return;
		capacity.setLimits(sync.limits);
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
	const diffuse = createDiffuseHost(scene);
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
	const trace = createTraceHost(scene, (epoch, sources) => diffuse.closure(epoch, sources), {
		resolveCausticReference: (reference, epoch) => generations.resolve(reference, epoch),
	});
	/** The running G4 caustic update (one at a time; a newer one stops it). */
	type CausticToken = {
		id: number;
		stopped: boolean;
		stopObservedAtMs: number | null;
		settled: Promise<void>;
	};
	let causticRunning: CausticToken | null = null;
	let causticResident = 0;
	/** Worker-side `produceCaustic` lifecycle telemetry (qualification; never behaviour). */
	let causticActive: {
		tokenId: number;
		epoch: Epoch;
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
	const jobScratchNow = (): { gpu: number; cpu: number } => {
		const bytes = capacity.stats().byClass['job-scratch'];
		return { gpu: bytes.gpu, cpu: bytes.cpu };
	};
	function causticStatus(): CausticWorkerStatus {
		return {
			active:
				causticActive === null
					? null
					: {
							tokenId: causticActive.tokenId,
							epoch: causticActive.epoch,
							startedAtMs: causticActive.startedAtMs,
							stopObservedAtMs: causticActive.token.stopObservedAtMs,
						},
			jobScratch: jobScratchNow(),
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
		if (causticRunning) stopCausticToken(causticRunning);
		const result = scene.install(
			{ ...content.update, meshes: [] },
			{ keys: content.meshes.map((mesh) => mesh.key) },
		);
		scene.discardStaged();
		if (result.status !== 'installed') {
			diffuse.reset();
			throw new Error(result.reason);
		}
		// The commit mutates the optical scene in place: any retained receiver
		// geometry belongs to the previous snapshot and must be released, and
		// every earlier resident generation is invalidated immediately.
		releaseReceiverGeometry(scene);
		generations.releaseAll('snapshot-installed');
		// Every retained relight entry belongs to the previous snapshot epoch.
		relightStore.releaseAll();
		diffuse.installed(result.bounds);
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
			if (!context.signal.aborted) emit(context, { outcome }, true);
		} finally {
			context.signal.removeEventListener('abort', stop);
		}
	}

	async function traceProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job } = input<TraceInput>(context);
		const id = context.token.id;
		const stop = () => trace.cancel(id);
		context.signal.addEventListener('abort', stop, { once: true });
		try {
			const outcome = await trace
				.run(id, epoch, job, (pass) => {
					emit(context, { outcome: pass }, false);
				})
				.catch(() => ({
					status: 'cancelled' as const,
					epoch,
					reason: 'worker-trace-error',
				}));
			if (!context.signal.aborted) emit(context, { outcome }, true);
		} finally {
			context.signal.removeEventListener('abort', stop);
		}
	}

	/**
	 * G4 Stage 6a: the caustic producer shares this worker's scene and its one
	 * D1 host. An install or a superseding D1 job stops it; its token's abort
	 * cancels it between bounded units, and it holds nothing once settled.
	 */
	async function causticProduct(context: BoundedProductContext): Promise<void> {
		const { epoch, job, capacitySync } = input<CausticInput>(context);
		syncExternalCapacity(capacitySync);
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
			causticActive = { tokenId: token.id, epoch, startedAtMs: workerEpochMs(), token };
			try {
				produced = await produceCaustic(
					scene,
					diffuse,
					token.id,
					epoch,
					job,
					() => token.stopped || context.signal.aborted,
					{ capacity, relightable: relightStore },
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
				const exitedAtMs = workerEpochMs();
				causticExits += 1;
				causticLastExit = {
					serial: causticExits,
					tokenId: token.id,
					epoch,
					aborted: token.stopped || context.signal.aborted,
					stopObservedAtMs: token.stopObservedAtMs ?? (context.signal.aborted ? exitedAtMs : null),
					producerExitedAtMs: exitedAtMs,
					jobScratchAtExit: jobScratchNow(),
				};
				causticRecentExits.push(causticLastExit);
				if (causticRecentExits.length > CAUSTIC_RECENT_EXITS) causticRecentExits.shift();
				causticActive = null;
				causticResident -= 1;
				observers.onCausticResidency?.(causticResident);
			}
			const obsolete =
				token.stopped ||
				context.signal.aborted ||
				!scene.current(epoch) ||
				!sameEpoch(produced.epoch, epoch);
			if (obsolete) {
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
				// Hold the retained entry across the admission→install→attach handoff.
				// If it is no longer live, the candidate must charge the full field
				// (clear the shared-byte deduction) instead of borrowing a dead lease.
				const retentionId = produced.candidate.retentionId;
				const retentionPinned = retentionId !== undefined && relightStore.pinEntry(retentionId);
				if (retentionId !== undefined && !retentionPinned) {
					const {
						retentionId: _detachedRetentionId,
						retainedFieldBytes: _detachedSharedBytes,
						...fullCandidate
					} = produced.candidate;
					produced = { ...produced, candidate: fullCandidate };
				}
				const installed = generations.installAtomic(produced, epoch, { capacity });
				if (!installed.ok) {
					if (retentionPinned && retentionId !== undefined) relightStore.unpinEntry(retentionId);
					outcome = {
						status: 'withheld',
						epoch: produced.epoch,
						sourcesKey: produced.sourcesKey,
						reason: 'capacity-admission-refused',
						report: {
							...produced.report,
							labels: [...produced.report.labels, 'capacity-admission-refused'].sort(),
							detail: `phase=${installed.refusal.phase} domain=${installed.refusal.domain} deficit=${installed.refusal.deficitBytes}B`,
						},
					};
					emit(context, { outcome }, true);
					return;
				}
				const descriptor = installed.descriptor;
				// Attach the live generation to the retained entry (shares the charged
				// per-source arrays; the entry cannot be evicted until it releases).
				if (retentionPinned && retentionId !== undefined) {
					const attached = relightStore.attachGeneration(retentionId, descriptor.generationId);
					relightStore.unpinEntry(retentionId);
					if (!attached) {
						generations.release(descriptor.generationId, 'retention-attachment-lost');
						outcome = {
							status: 'withheld',
							epoch: produced.epoch,
							sourcesKey: produced.sourcesKey,
							reason: 'retention-attachment-lost',
							report: {
								...produced.report,
								labels: [...produced.report.labels, 'relight-retention-attachment-lost'].sort(),
								detail: 'retained entry was not live at generation attachment',
							},
						};
						emit(context, { outcome }, true);
						return;
					}
				}
				if (context.signal.aborted || token.stopped || !scene.current(epoch)) {
					generations.release(descriptor.generationId, 'delivery-obsolete');
					return;
				}
				outcome = {
					status: 'published',
					epoch: produced.epoch,
					sourcesKey: produced.sourcesKey,
					generation: descriptor,
					identity: produced.identity,
					casterKey: produced.casterKey,
					maxCasterRoughness: produced.maxCasterRoughness,
					report: produced.report,
					...(produced.spectralFirst ? { spectralFirst: true } : {}),
				};
				let delivered = false;
				try {
					delivered = emit(context, { outcome }, true);
				} finally {
					if (delivered) deliveredGenerations.set(token.id, descriptor.generationId);
					else generations.release(descriptor.generationId, 'delivery-failed');
				}
				return;
			}
			// A deterministic refusal/absence on a new key supersedes any stale generation.
			if (produced.status === 'absent' || produced.status === 'withheld') {
				generations.releaseAll('superseded');
			}
			outcome = produced;
			emit(context, { outcome }, true);
		} catch {
			if (!context.signal.aborted)
				emit(
					context,
					{
						outcome: {
							status: 'failed',
							epoch,
							reason: 'worker-caustic-error',
							detail: 'resident-install-failed',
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

	/** Explicit release of a generation by ID; late releases of replaced IDs are harmless. */
	async function causticGenerationProduct(context: BoundedProductContext): Promise<void> {
		const request = input<CausticGenerationInput>(context);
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
		[SCENE_RECIPES.trace.name]: traceProduct,
		[SCENE_RECIPES.caustic.name]: causticProduct,
		[SCENE_RECIPES.causticGeneration.name]: causticGenerationProduct,
		[SCENE_RECIPES.causticNavigation.name]: causticNavigationProduct,
		[SCENE_RECIPES.causticStatus.name]: causticStatusProduct,
	};

	async function requestProduct(context: BoundedProductContext): Promise<void> {
		const run = recipes[context.recipe.name];
		if (run === undefined) throw new Error('unknown-recipe');
		const id = context.token.id;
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
	return {
		options,
		host: () => {
			const host = createBoundedWorkerHost(options);
			return {
				...host,
				dispose() {
					releaseReceiverGeometry(scene);
					generations.dispose();
					relightStore.releaseAll();
					externalCanvasLease?.release();
					externalCanvasLease = null;
					host.dispose();
				},
			};
		},
		scene,
		generations,
		capacity,
		relightStore,
		/** In-process read of the same status the `g4-caustic-status` recipe serves. */
		causticStatus,
	} as const;
}

/** Attach the production scene host to a worker global. */
export function serveSceneHost(port: BoundedWorkerHostPort, observers: SceneHostObservers = {}) {
	const sceneHost = createSceneHost(observers);
	const served = serveBoundedWorkerHost(port, sceneHost.options);
	return {
		...served,
		dispose() {
			releaseReceiverGeometry(sceneHost.scene);
			sceneHost.generations.dispose();
			sceneHost.relightStore.releaseAll();
			served.dispose();
		},
	};
}
