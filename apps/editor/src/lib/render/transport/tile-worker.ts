/**
 * G4 Stage 6b WS8 · a worker that computes blocks for the optical scene worker: of view tiles, of
 * the light that receivers gather, and of photons.
 *
 * It holds a copy of what eye paths read: the scene, D1's solved light, the caustic light and its
 * solution. It gets them in parts, each replacing what it had of the kind, and never decides
 * anything: which pixels or cells, which samples and what becomes of them is up to the host.
 */
import { joinClosure, type ClosurePart } from '../diffuse/closure';
import type { DiffuseClosure } from '../diffuse/engine-types';
import type { OccurrenceEntry } from '../diffuse/exchange';
import { pointBlockSteps, type PointBlock, type PointRequest } from '../diffuse/point-blocks';
import {
	rowBlockBuffers,
	rowBlockSteps,
	type RowBlock,
	type RowRequest,
} from '../diffuse/row-blocks';
import {
	shadowBlockBuffers,
	shadowBlockSteps,
	type ShadowBlock,
	type ShadowRequest,
} from '../diffuse/shadow-blocks';
import type { DiffuseSources } from '../diffuse/types';
import {
	openCausticPatches,
	solvedCausticOf,
	type CausticPatches,
	type PatchAim,
	type PatchPaths,
	type PatchReadings,
	type SolvedCaustic,
} from '../g4/caustic-closure';
import { PLANNING_AHEAD_BYTES } from '../g4/solve-help';
import type { GpuDevice } from '../gpu-view/device';
import { createGpuPhotonTracer, type GpuPhotonTracer } from '../gpu-photons/photon-tracer';
import { createOpticalCapacity } from '../optics/capacity';
import { blockBuffers, type ForwardBlock, type ForwardBlockTracer } from '../g4/forward-blocks';
import {
	openGatherBlocks,
	type GatherBlock,
	type GatherBlocks,
	type GatherRequest,
	type GatherSetup,
} from '../g4/gather-block';
import { openPlanarBlocks } from '../g4/planar-ahead';
import {
	planarBlockBuffers,
	type PlanarBlock,
	type PlanarBlockRequest,
	type PlanarReceivers,
	type PlanarSetup,
} from '../g4/planar-integrator';
import type { ReceiverMesh } from '../g4/receiver-coverage';
import { buildCausticTraceRuntime, eyeSourceOf, type CausticTraceRuntime } from '../g4/publication';
import { gatherSheetsSteps } from '../g4/receiver-gather';
import { joinTraceShare, type TraceSharePart } from '../g4/trace-share';
import type { OrderedRootRange } from '../g4/measure-types';
import type { UReceiverStoreIdentity } from '../g4/u-receiver-types';
import {
	designCausticProduction,
	openForwardTracer,
	type AllocateCausticProductionPlanResult,
	type CausticDesignSetup,
	type ForwardTracerSetup,
} from '../g4/ws6-caustic-continuation';
import type { CausticBudget } from '../g4/caustic-producer';
import { prepareReceivers } from '../g4/receiver-preparation';
import { drainSteps } from '../optics/cooperative';
import { flatSheets } from '../optics/flat-sheet';
import { OpticalScene } from '../optics/scene';
import type { SurfaceShading, Update } from '../optics/types';
import { createBroadGuide, type BroadGuide, type GuideTargets } from './broad-guide';
import { ownershipSteps, type OwnershipBlock, type OwnershipView } from './ownership';
import { KEPT_OPERATORS } from '../g4/shared-lanes';
import type { Ws6PartitionRefinement } from '../g4/ws6-allocation';
import {
	createWs6LaneSolver,
	type Ws6LaneExtensiveInput,
	type Ws6LaneReconstructionResult,
	type Ws6LaneShape,
} from '../g4/ws6-reconstruction';
import { mediumStackAt } from './path';
import { createTileTracer, type TileBlock, type TileSetup, type TileTracer } from './tile-block';
import { traceContextOf } from './tile-context';
import { primaryRay } from './view-rays';

export type SharedTile = Pick<TileSetup, 'view' | 'width' | 'height' | 'samples' | 'seed'> & {
	readonly sources: DiffuseSources;
	readonly shading: readonly (readonly [string, SurfaceShading])[];
	/** Whether the paths read D1's light. */
	readonly closed: boolean;
	readonly caustic:
		| (Omit<NonNullable<TileSetup['caustic']>, 'source' | 'solved'> & {
				/** Whether there is caustic light to read, and its solution. */
				readonly read: boolean;
				readonly solved: boolean;
				readonly uExpectedIdentity: UReceiverStoreIdentity | null;
		  })
		| null;
};

/** What settles which pixels a tile has, and solves the caustic light it reads, before it starts. */
export type SharedView = OwnershipView &
	Pick<SharedTile, 'sources' | 'shading' | 'closed'> & {
		readonly caustic: Pick<NonNullable<SharedTile['caustic']>, 'read' | 'uExpectedIdentity'>;
	};

export type TileMessage =
	| { readonly kind: 'scene'; readonly update: Update }
	| { readonly kind: 'closure'; readonly part: ClosurePart }
	/** D1's patches of one object, before their light is solved. */
	| { readonly kind: 'patches'; readonly path: string; readonly entry: OccurrenceEntry }
	| { readonly kind: 'caustic'; readonly part: TraceSharePart }
	/** Solved caustic light of each patch, and how much of it guides. */
	| { readonly kind: 'solved'; readonly exitance: Float64Array; readonly powers: Float64Array }
	| { readonly kind: 'view'; readonly id: number; readonly view: SharedView }
	| { readonly kind: 'ownership-block'; readonly id: number; readonly rows: Range }
	| { readonly kind: 'patch-block'; readonly id: number; readonly patches: Range }
	/** For the path blocks that follow. */
	| { readonly kind: 'patch-aim'; readonly aim: PatchAim }
	| { readonly kind: 'path-block'; readonly id: number; readonly patches: Range }
	| { readonly kind: 'tile'; readonly id: number; readonly tile: SharedTile }
	| {
			readonly kind: 'block';
			readonly id: number;
			readonly pixels: Int32Array;
			readonly from: number;
			readonly to: number;
	  }
	| {
			readonly kind: 'solve';
			readonly id: number;
			readonly trace: ForwardTracerSetup | null;
	  }
	/** An operator of the solve; the newest `KEPT_OPERATORS` stay. */
	| { readonly kind: 'operator'; readonly key: number; readonly shape: Ws6LaneShape }
	| {
			readonly kind: 'lane-block';
			readonly id: number;
			readonly key: number;
			readonly lane: Ws6LaneExtensiveInput;
	  }
	/** The solve also has light for the receivers to gather. */
	| { readonly kind: 'gather-setup'; readonly id: number; readonly setup: GatherSetup }
	/** A design under this budget will follow, so its receivers may be built already. */
	| { readonly kind: 'receivers'; readonly budget: CausticBudget }
	| { readonly kind: 'design'; readonly id: number; readonly design: CausticDesignSetup }
	/** The scene and its patches are here, so display rays may be asked for, also `beside` a solve. */
	| { readonly kind: 'points'; readonly id: number; readonly beside: boolean }
	| { readonly kind: 'point-block'; readonly id: number; readonly request: PointRequest }
	| { readonly kind: 'row-block'; readonly id: number; readonly request: RowRequest }
	| { readonly kind: 'shadow-block'; readonly id: number; readonly request: ShadowRequest }
	| { readonly kind: 'gather-block'; readonly id: number; readonly request: GatherRequest }
	/** Planar light on these receivers may be asked for, beside whatever else is under way. */
	| {
			readonly kind: 'planar-setup';
			readonly id: number;
			readonly setup: PlanarSetup;
			readonly receivers: PlanarReceivers;
	  }
	/** Nobody wants the blocks of this setup any more. */
	| { readonly kind: 'planar-stop'; readonly id: number }
	| { readonly kind: 'planar-block'; readonly id: number; readonly request: PlanarBlockRequest }
	| { readonly kind: 'photon-block'; readonly id: number; readonly range: OrderedRootRange };

/** What a worker can be ready for. It learns to trace photons while it already gathers. */
export type TileSkill = 'lanes' | 'view' | 'tile' | 'gather' | 'trace' | 'points';

type Range = readonly [from: number, to: number];
type Block =
	| TileBlock
	| GatherBlock
	| ForwardBlock
	| PointBlock
	| RowBlock
	| ShadowBlock
	| Ws6LaneReconstructionResult
	| OwnershipBlock
	| PatchReadings
	| PatchPaths
	| PlanarBlock
	| AllocateCausticProductionPlanResult;
export type TileReply =
	| { readonly kind: 'ready'; readonly id: number; readonly skill: TileSkill }
	| {
			readonly kind: 'block';
			readonly id: number;
			readonly block: Block | null;
	  }
	/** The cells of the design that it is at, whose block follows. */
	| {
			readonly kind: 'partition';
			readonly id: number;
			readonly partition: Ws6PartitionRefinement;
	  }
	| { readonly kind: 'failed'; readonly reason: string };

export type TilePort = {
	postMessage(message: TileReply, transfer: ArrayBuffer[]): void;
	onmessage: ((event: { readonly data: TileMessage }) => void) | null;
};

const buffersOf = ({ sum, valid, invalid, guides, bounce, caustic }: TileBlock) =>
	[
		sum,
		valid,
		invalid,
		guides,
		bounce.sums,
		...(caustic ? [caustic.sum, caustic.flags, caustic.unqualified, caustic.bounce.sums] : []),
	].map((array) => array.buffer as ArrayBuffer);

const gatheredBuffersOf = ({ sums, shown, flux, lit, cells, light }: GatherBlock) =>
	[sums, flux, lit, cells, light, ...(shown ? [shown] : [])].map(
		(array) => array.buffer as ArrayBuffer,
	);

export function serveTiles(port: TilePort, device?: () => Promise<GpuDevice | null>): void {
	let scene: OpticalScene | null = null;
	let closureParts: ClosurePart[] = [];
	let closure: DiffuseClosure | null = null;
	let targets: GuideTargets | null = null;
	let guide: BroadGuide | null = null;
	let traceParts: TraceSharePart[] = [];
	let caustic: CausticTraceRuntime | null = null;
	let solved: Pick<SolvedCaustic, 'guide' | 'closure'> | null = null;
	let shared: { readonly view: SharedView; readonly shading: Map<string, SurfaceShading> } | null =
		null;
	let patches: CausticPatches | null = null;
	let aim: { readonly guide: BroadGuide; readonly exposed: Float64Array } | null = null;
	const solvers = new Map<number, ReturnType<typeof createWs6LaneSolver>>();
	/** The receivers of the solve it planned last, until that solve starts. */
	let planned: ReceiverMesh | null = null;
	/** Traces the pilots of plans. */
	let recorder: (GpuPhotonTracer & { readonly ahead: boolean }) | null = null;
	let tracer: TileTracer | null = null;
	let gathering: GatherBlocks | null = null;
	let photons: ForwardBlockTracer | null = null;
	let planar: (ReturnType<typeof openPlanarBlocks> & { readonly id: number }) | null = null;
	const occurrences = new Map<string, OccurrenceEntry>();
	/** The task it was last told of. */
	let task = 0;

	function setUp(tile: SharedTile): TileTracer {
		if (!scene) throw new Error('no-scene');
		if (tile.closed && !closure) throw new Error('no-closure');
		const shading = new Map(tile.shading);
		const ctx = traceContextOf(
			scene,
			tile.sources,
			shading,
			tile.closed ? closure : null,
			tile.closed ? guide : null,
		);
		const stack = mediumStackAt(ctx, primaryRay(tile.view, 0, 0).origin);
		if (stack === 'uncertain') throw new Error('camera-medium-uncertain');
		if (tile.caustic?.read && !caustic) throw new Error('no-caustic');
		if (tile.caustic?.solved && !solved) throw new Error('no-solution');
		return createTileTracer({
			ctx,
			view: tile.view,
			width: tile.width,
			height: tile.height,
			samples: tile.samples,
			seed: tile.seed,
			stack,
			caustic: tile.caustic && {
				...tile.caustic,
				source: tile.caustic.read
					? eyeSourceOf(caustic!, scene, tile.caustic.uExpectedIdentity)
					: null,
				solved: tile.caustic.solved ? solved : null,
			},
		});
	}

	/** Comes once for a solve, and once more if this worker is to trace after all. */
	function solveSetUp(id: number, trace: ForwardTracerSetup | null) {
		const mesh = planned;
		planned = null;
		if (task !== id) {
			task = id;
			tracer = gathering = photons = null;
			solvers.clear();
			port.postMessage({ kind: 'ready', id, skill: 'lanes' }, []);
		}
		if (!trace) return;
		// Takes seconds and pauses often, so blocks of gathered light go on meanwhile.
		openForwardTracer(scene!, trace, () => task !== id, mesh).then(
			(opened) => {
				if (task !== id) return;
				photons = opened;
				port.postMessage({ kind: 'ready', id, skill: 'trace' }, []);
			},
			(error) => {
				if (task === id) fail(error);
			},
		);
	}

	function handle(message: TileMessage): void {
		if (message.kind === 'scene') {
			scene = new OpticalScene();
			const installed = scene.install(message.update);
			if (installed.status !== 'installed') throw new Error(installed.reason);
			closure = caustic = solved = tracer = gathering = photons = null;
			shared = patches = aim = null;
			planar?.end();
			planned = planar = null;
			occurrences.clear();
		} else if (message.kind === 'patches') {
			occurrences.set(message.path, message.entry);
		} else if (message.kind === 'points') {
			if (!message.beside) {
				task = message.id;
				tracer = gathering = photons = null;
			}
			port.postMessage({ kind: 'ready', id: message.id, skill: 'points' }, []);
		} else if (message.kind === 'point-block') {
			const block = drainSteps(pointBlockSteps(scene!, occurrences, message.request));
			port.postMessage(
				{ kind: 'block', id: message.id, block },
				[block.target, block.distance, block.tinted, block.transmission].map(
					(array) => array.buffer as ArrayBuffer,
				),
			);
		} else if (message.kind === 'row-block') {
			const block = drainSteps(rowBlockSteps(scene!, occurrences, message.request));
			port.postMessage({ kind: 'block', id: message.id, block }, rowBlockBuffers(block));
		} else if (message.kind === 'shadow-block') {
			const block = drainSteps(shadowBlockSteps(scene!, message.request));
			port.postMessage({ kind: 'block', id: message.id, block }, shadowBlockBuffers(block));
		} else if (message.kind === 'closure') {
			closureParts.push(message.part);
			const joined = joinClosure(closureParts);
			if (!joined) return;
			closureParts = [];
			closure = joined;
			targets = joined.targets!();
			guide = createBroadGuide(targets, scene!, [...flatSheets(scene!)]);
			solved = null;
		} else if (message.kind === 'caustic') {
			traceParts.push(message.part);
			const joined = joinTraceShare(traceParts);
			if (!joined) return;
			traceParts = [];
			caustic = buildCausticTraceRuntime(joined);
			if (!caustic.provider.isAvailable()) throw new Error('caustic-unavailable');
			solved = null;
		} else if (message.kind === 'solved') {
			solved = solvedCausticOf(targets!, message.exitance, message.powers, scene!);
		} else if (message.kind === 'view') {
			task = message.id;
			tracer = gathering = photons = aim = null;
			const { view } = message;
			shared = { view, shading: new Map(view.shading) };
			if (view.closed && !closure) throw new Error('no-closure');
			if (view.caustic.read && !caustic) throw new Error('no-caustic');
			patches =
				view.closed && view.caustic.read
					? openCausticPatches(
							traceContextOf(scene!, view.sources, shared.shading, closure, null),
							eyeSourceOf(caustic!, scene!, view.caustic.uExpectedIdentity),
							targets!,
							caustic!.daylight?.means,
						)
					: null;
			port.postMessage({ kind: 'ready', id: message.id, skill: 'view' }, []);
		} else if (message.kind === 'ownership-block') {
			const { view, shading } = shared!;
			const runtime = view.caustic.read ? caustic : null;
			const block = drainSteps(ownershipSteps(scene!, view, shading, runtime, ...message.rows));
			port.postMessage({ kind: 'block', id: message.id, block }, []);
		} else if (message.kind === 'patch-block') {
			const block = drainSteps(patches!.read(...message.patches));
			port.postMessage({ kind: 'block', id: message.id, block }, []);
		} else if (message.kind === 'patch-aim') {
			const { powers, exposed } = message.aim;
			aim = { guide: createBroadGuide({ ...targets!, powers }, scene!), exposed };
		} else if (message.kind === 'path-block') {
			const block = drainSteps(patches!.paths(...message.patches, aim!.guide, aim!.exposed));
			port.postMessage({ kind: 'block', id: message.id, block }, []);
		} else if (message.kind === 'tile') {
			task = message.id;
			shared = patches = aim = null;
			gathering = photons = null;
			tracer = setUp(message.tile);
			port.postMessage({ kind: 'ready', id: message.id, skill: 'tile' }, []);
		} else if (message.kind === 'receivers') {
			void prepareReceivers({
				scene: scene!,
				budget: message.budget,
				looksUp: true,
			});
		} else if (message.kind === 'design') {
			const { id } = message;
			task = id;
			tracer = gathering = photons = planned = null;
			const { gpuBytes = 0 } = message.design;
			if (gpuBytes)
				recorder ??= {
					...createGpuPhotonTracer({
						capacity: createOpticalCapacity({ gpu: gpuBytes, cpu: 0 }),
						...(device ? { device } : {}),
					}),
					ahead: gpuBytes >= PLANNING_AHEAD_BYTES,
				};
			recorder?.warm();
			const paths = gpuBytes && recorder ? recorder : undefined;
			const tell = (partition: Ws6PartitionRefinement) =>
				port.postMessage({ kind: 'partition', id, partition }, []);
			designCausticProduction(scene!, message.design, () => task !== id, paths, tell).then(
				({ result, mesh }) => {
					if (task === id) planned = mesh;
					port.postMessage({ kind: 'block', id, block: task === id ? result : null }, []);
				},
				() => port.postMessage({ kind: 'block', id, block: null }, []),
			);
		} else if (message.kind === 'solve') {
			solveSetUp(message.id, message.trace);
		} else if (message.kind === 'operator') {
			solvers.set(message.key, createWs6LaneSolver(message.shape));
			for (const key of solvers.keys()) if (solvers.size > KEPT_OPERATORS) solvers.delete(key);
		} else if (message.kind === 'lane-block') {
			const block = solvers.get(message.key)!.reconstructLane(message.lane);
			port.postMessage({ kind: 'block', id: message.id, block }, []);
		} else if (message.kind === 'gather-setup') {
			if (task !== message.id) return;
			gathering = openGatherBlocks(
				scene!,
				drainSteps(gatherSheetsSteps(scene!, message.setup.sources)),
				message.setup,
			);
			port.postMessage({ kind: 'ready', id: message.id, skill: 'gather' }, []);
		} else if (message.kind === 'gather-block') {
			const block = drainSteps(gathering!.steps(message.request));
			port.postMessage({ kind: 'block', id: message.id, block }, gatheredBuffersOf(block));
		} else if (message.kind === 'planar-setup') {
			planar?.end();
			planar = { id: message.id, ...openPlanarBlocks(scene!, message.setup, message.receivers) };
		} else if (message.kind === 'planar-stop') {
			if (planar?.id === message.id) planar.end();
		} else if (message.kind === 'planar-block') {
			const { id } = message;
			planar!
				.draw(message.request)
				.then((block) =>
					port.postMessage({ kind: 'block', id, block }, block ? planarBlockBuffers(block) : []),
				)
				.catch(fail);
		} else if (message.kind === 'photon-block') {
			const block = drainSteps(photons!.steps(message.range));
			port.postMessage({ kind: 'block', id: message.id, block }, blockBuffers(block));
		} else {
			const block = drainSteps(tracer!.trace(message.pixels, message.from, message.to));
			port.postMessage({ kind: 'block', id: message.id, block }, buffersOf(block));
		}
	}

	const fail = (error: unknown) =>
		port.postMessage(
			{ kind: 'failed', reason: error instanceof Error ? error.message : 'tile-worker-error' },
			[],
		);

	port.onmessage = ({ data }) => {
		try {
			handle(data);
		} catch (error) {
			fail(error);
		}
	};
}
