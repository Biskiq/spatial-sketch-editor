/**
 * Stage 6a · in-process production worker harness shared by the integration
 * test and the evidence runner. The worker endpoint runs the production scene
 * host (payloads encoded and decoded as across a real worker); the client,
 * coordinator, caustic controller and publication binding are the production
 * ones. Nothing here is imported by runtime code.
 */
import {
	DoubleSide,
	Group,
	Mesh,
	MeshLambertMaterial,
	MeshStandardMaterial,
	PlaneGeometry,
} from 'three';
import { createOpticalCoordinator } from '$lib/render/optics/coordinator';
import { createWorldOpticalQueries } from '$lib/render/optics/client';
import { drawableIdOf } from '$lib/render/optics/drawable-id';
import type { GpuRetirement } from '$lib/render/optics/gpu-completion';
import type { WorldShelf } from '$lib/render/optics/world-shelf';
import type { DeviceMessage } from '$lib/render/optics/device-port';
import type { GpuDevice } from '$lib/render/gpu-view/device';
import type { BoundedWorkerRequest, BoundedWorkerResponse } from '$lib/render/optics/bounded-protocol';
import type { BoundedWorkerHost } from '$lib/render/optics/bounded-worker-host';
import { createSceneHost } from '$lib/render/optics/scene-host';
import type { DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { PRODUCTION_DIFFUSE_OPTIONS, type D1Settled } from '$lib/render/skylight/bounce-d1';
import { createCausticController } from '$lib/render/g4/caustic-controller';
import type { CausticBudget } from '$lib/render/g4/caustic-producer';
import type { CausticGenerationEvent } from '$lib/render/g4/resident-generation';
import { createCausticPublicationBinding } from '$lib/render/g4/publication-binding';
import type { OpticalCapacity } from '$lib/render/optics/capacity';
import { createWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import { openWs6TerminalTargetsSteps } from '$lib/render/g4/ws6-terminal-checks';
import { drainSteps } from '$lib/render/optics/cooperative';
import { lambert } from '../diffuse/fixtures';

const COS45 = Math.SQRT1_2;
export const SMALL_BUDGET = { replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 } as const;

export class SceneWorker {
	static residency: number[] = [];
	static generationEvents: CausticGenerationEvent[] = [];
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	/** Whether the device of every worker here is lost, and none has taken its place. */
	static deviceLost = false;
	terminated = false;
	causticRequests = 0;
	/** Where the page serves the device that it gave this worker last. */
	devicePort: MessagePort | null = null;
	private readonly host: BoundedWorkerHost;
	private readonly sceneHost: ReturnType<typeof createSceneHost>;

	constructor() {
		this.sceneHost = createSceneHost({
			onCausticResidency: (resident) => SceneWorker.residency.push(resident),
			onCausticGeneration: (event) => SceneWorker.generationEvents.push(event),
		}, { deviceLost: () => SceneWorker.deviceLost });
		this.host = this.sceneHost.host();
	}

	/** In-process test/evidence inspection of a worker-resident generation. */
	inspectGeneration(generationId: string) {
		return this.sceneHost.generations.inspect(generationId);
	}

	/** WS4b inspection: retained relightable cache and shared capacity stats. */
	relightStats() {
		return this.sceneHost.relightStore.stats();
	}
	capacityStats() {
		return this.sceneHost.capacity.stats();
	}
	releaseRelight() {
		return this.sceneHost.relightStore.releaseAll();
	}

	postMessage(message: BoundedWorkerRequest | DeviceMessage): void {
		if ('kind' in message && message.kind === 'gpu-device') {
			this.devicePort = message.port;
			return;
		}
		message = message as BoundedWorkerRequest;
		if (message.family === 'request-product' && message.token.producer === 'g4-caustic')
			this.causticRequests++;
		queueMicrotask(() => {
			if (this.terminated) return;
			void this.host.receive(message as BoundedWorkerRequest, (response: BoundedWorkerResponse) => {
				if (!this.terminated) this.onmessage?.({ data: response } as MessageEvent<unknown>);
			});
		});
	}

	terminate(): void {
		this.terminated = true;
		this.host.dispose();
	}
}

function world(deterministicMaterials = false, diffuseWall = false, glossyFloor = false) {
	const root = new Group();
	const floorMaterial = glossyFloor
		? new MeshStandardMaterial({ roughness: 1, side: DoubleSide })
		: lambert(0.5, DoubleSide);
	if (deterministicMaterials) {
		(floorMaterial as unknown as { uuid: string }).uuid = 'floor-material-fixed';
	}
	const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
	floor.uuid = 'floor';
	floor.rotation.x = -Math.PI / 2;
	const mirrorMaterial = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
	if (deterministicMaterials) {
		(mirrorMaterial as unknown as { uuid: string }).uuid = 'mirror-material-fixed';
	}
	const mirror = new Mesh(new PlaneGeometry(1, 1), mirrorMaterial);
	mirror.uuid = 'mirror';
	mirror.position.set(-1, 1, 0);
	mirror.rotation.y = Math.PI / 2;
	root.add(floor, mirror);
	let wall: Mesh | null = null;
	let wallMaterial: MeshLambertMaterial | null = null;
	if (diffuseWall) {
		// A second diffuse surface that receives the caustic-lit floor's bounce:
		// its patch return is nonzero while its first caustic response is zero.
		wallMaterial = lambert(0.8);
		if (deterministicMaterials) {
			(wallMaterial as unknown as { uuid: string }).uuid = 'wall-material-fixed';
		}
		wall = new Mesh(new PlaneGeometry(4, 2), wallMaterial);
		wall.uuid = 'wall';
		wall.position.set(0, 1, -2);
		root.add(wall);
	}
	root.updateMatrixWorld(true);
	const sources = {
		sky: null,
		lights: [{ kind: 'distant', key: 'sun', direction: [COS45, COS45, 0], irradiance: [10, 10, 10] }],
		key: 'sun',
	} as unknown as DiffuseSources & D1Settled['sources'];
	const reflectance: D1Settled['reflectance'] = [
		[floorMaterial.uuid, { rho: [0.5, 0.5, 0.5], labels: [] }],
		[mirrorMaterial.uuid, { rho: [0, 0, 0], labels: [] }],
	];
	if (wallMaterial) reflectance.push([wallMaterial.uuid, { rho: [0.8, 0.8, 0.8], labels: [] }]);
	return {
		root,
		floor,
		floorMaterial,
		mirror,
		mirrorMaterial,
		wall,
		wallMaterial,
		sources,
		reflectance,
	};
}

export type WorkerHarnessOptions = {
	/** Explicit studio/no-D1 lighting resolver; absent keeps the D1-coupled route. */
	readonly studio?: () => {
		readonly sources: DiffuseSources;
		readonly reflectance: D1Settled['reflectance'];
	} | null;
	/** Fixed material/drawable UUIDs so two independent harnesses are bit-comparable. */
	readonly deterministicMaterials?: boolean;
	/** Adds a diffuse wall behind the mirror/floor scene for nonzero patch return. */
	readonly diffuseWall?: boolean;
	/** Rough dielectric floor whose interface lobe can bounce sun roots into the mirror. */
	readonly glossyFloor?: boolean;
	/** Optional optical capacity shared with the publication binding. */
	readonly capacity?: OpticalCapacity;
	/** Explicit spectral policy override; production default is spectral-first. */
	readonly spectral?: 'spectral-first' | 'rgb-control';
	/** Test-only canonical production-plan exponent override after real allocation. */
	readonly allocationPlanExponent?: number;
	/** Where views leave a solved world for each other. */
	readonly shelf?: WorldShelf;
	/** The device of the Canvas of this view. */
	readonly canvasDevice?: () => Promise<GpuDevice | null>;
	/** What this Canvas may hold, and when its GPU is done with a group. */
	readonly canvasCapacity?: OpticalCapacity;
	readonly gpuCompletion?: () => Promise<GpuRetirement>;
};

export function setup(
	budget: Partial<CausticBudget> = SMALL_BUDGET,
	options: WorkerHarnessOptions = {},
) {
	const scene = world(options.deterministicMaterials === true, options.diffuseWall === true, options.glossyFloor === true);
	const workers: SceneWorker[] = [];
	class StubWorker extends SceneWorker {
		constructor() {
			super();
			workers.push(this);
		}
	}
	const previousWorker = (globalThis as { Worker?: unknown }).Worker;
	(globalThis as { Worker?: unknown }).Worker = StubWorker;
	SceneWorker.residency = [];
	SceneWorker.generationEvents = [];
	const coordinator = createOpticalCoordinator({
		interactionTargetMs: 24,
		idleResumeMs: 80,
		...(options.gpuCompletion ? { gpuCompletion: options.gpuCompletion } : {}),
	});
	coordinator.setDeviceGeneration(1);
	const queries = createWorldOpticalQueries(
		() => [scene.root],
		() => false,
		() => null,
		coordinator,
		() => new StubWorker() as unknown as Worker,
		options.canvasCapacity,
		options.shelf,
		options.canvasDevice,
	);
	/** The table under the names that the capture has, as `participantReflectance` makes it. */
	const materials = [scene.floorMaterial, scene.mirrorMaterial, scene.wallMaterial];
	const reflectanceNow = (): D1Settled['reflectance'] =>
		scene.reflectance.map(([id, entry]) => {
			const material = materials.find((candidate) => candidate?.uuid === id);
			return [material ? drawableIdOf(material) : id, entry];
		});
	let settled: D1Settled | null = null;
	let serial = 0;
	let invalidations = 0;
	/** Settle D1 on the worker exactly as the skylight driver does. */
	const settle = async (overrides: { readonly display?: DiffuseJob['display'] } = {}) => {
		const job: DiffuseJob = {
			options: PRODUCTION_DIFFUSE_OPTIONS,
			reflectance: reflectanceNow() as DiffuseJob['reflectance'],
			sources: scene.sources,
			receivers: [],
			gatherRays: 0,
			...(overrides.display ? { display: overrides.display } : {}),
		};
		const outcome = await queries.diffuse(job);
		if (outcome.status !== 'published') throw new Error(`D1 did not settle: ${outcome.status}`);
		settled = { serial: ++serial, sources: scene.sources, reflectance: reflectanceNow(), labels: [] };
		return outcome;
	};
	const unsettle = () => {
		settled = null;
	};
	const controllerClient =
		options.allocationPlanExponent === undefined
			? queries
			: {
					...queries,
					causticAllocate: async (job: Parameters<NonNullable<typeof queries.causticAllocate>>[0]) => {
						const real = await queries.causticAllocate(job, 'ws6-integration');
						if (!real?.ok) return real;
						const exponent = options.allocationPlanExponent!;
						const targetRoots = 32768 * 2 ** exponent;
						const created = createWs6ProductionPlan({
							sources: real.plan.sources.map((source) => ({
								sourceId: source.sourceId,
								targetRoots,
								exponent,
								sparse: source.sparse,
								unresolvedFlags: source.unresolvedFlags,
								planReasons: source.planReasons,
							})),
							replicateCount: real.plan.replicateCount,
							unresolvedFlags: real.plan.unresolvedFlags,
							planReasons: real.plan.planReasons,
							...(real.plan.terminalTargets
								? {
										terminalTargets: drainSteps(
											openWs6TerminalTargetsSteps(real.plan.terminalTargets),
										),
									}
								: {}),
							...(real.plan.partitionRefinement
								? { partitionRefinement: real.plan.partitionRefinement }
								: {}),
						});
						if (!created.ok) return real;
						const bySource = new Map(
							created.plan.sources.map((source) => [source.sourceId, source] as const),
						);
						return {
							...real,
							plan: created.plan,
							allocation: {
								...real.allocation,
								planKey: created.plan.planKey,
								budgetCapped: false,
								sources: real.allocation.sources.map((source) => {
									const planned = bySource.get(source.sourceId)!;
									return {
										...source,
										allocatedRoots: planned.targetRoots,
										actualRootsPerReplicate: planned.targetPerReplicate,
										budgetCapped: false,
									};
								}),
							},
						};
					},
			  };
	const controller = createCausticController({
		client: controllerClient,
		settled: () => settled,
		...(options.studio ? { studio: options.studio } : {}),
		...(options.spectral ? { spectral: options.spectral } : {}),
		roots: () => [scene.root],
		invalidate: () => invalidations++,
		budget,
	});
	const installs: string[] = [];
	const clears: string[] = [];
	const binding = createCausticPublicationBinding({
		surface: 'stage',
		...(options.capacity ? { capacity: options.capacity } : {}),
		consumer: {
			install: (publication) => installs.push(publication.version),
			clear: (reason) => clears.push(reason),
		},
	});
	/** One presentation frame, as the G3 stage runs it. */
	const frame = (view = 'view-a') => {
		binding.setView({ key: view, width: 48, height: 32 });
		binding.publish(controller.read());
		binding.observeFrame();
		return binding.status();
	};
	return {
		...scene,
		queries,
		coordinator,
		controller,
		binding,
		settle,
		settledNow: () => settled !== null,
		d1Settled: () => settled,
		unsettle,
		/** Install the accepted optical capture without running a D1 solve. */
		accept: () => queries.accept(),
		frame,
		installs,
		clears,
		generationEvents: () => SceneWorker.generationEvents,
		worker: () => workers.at(-1)!,
		workers,
		relightStats: () => workers.at(-1)?.relightStats() ?? null,
		capacityStats: () => workers.at(-1)?.capacityStats() ?? null,
		invalidations: () => invalidations,
		dispose() {
			controller.dispose();
			binding.release();
			queries.dispose();
			coordinator.dispose();
			(globalThis as { Worker?: unknown }).Worker = previousWorker;
		},
	};
}

export async function until(
	check: () => boolean,
	label: string,
	timeoutMs = 30_000,
	/** Optional state snapshot appended to the timeout error, so a CI-only timeout is attributable. */
	describe?: () => unknown,
): Promise<void> {
	const started = performance.now();
	while (!check()) {
		if (performance.now() - started > timeoutMs) {
			let detail = '';
			if (describe) {
				try {
					detail = ` ${JSON.stringify(describe()).slice(0, 12_000)}`;
				} catch (error) {
					detail = ` (describe failed: ${error instanceof Error ? error.message : String(error)})`;
				}
			}
			throw new Error(`timeout: ${label}${detail}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
}

/** Controller, coordinator and worker-residency snapshot for `until` timeouts. */
export function describeCausticLifecycle(state: ReturnType<typeof setup>): unknown {
	const { lastReport, ...stats } = state.controller.stats();
	return {
		residency: SceneWorker.residency.slice(-8),
		causticRequests: state.workers.at(-1)?.causticRequests ?? null,
		coordinator: state.coordinator.stats(),
		controller: stats,
		lastReport: lastReport ? { labels: lastReport.labels, lifecycle: lastReport.lifecycle } : null,
	};
}

