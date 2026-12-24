/**
 * G4 Stage 6b WS8 · a worker that computes blocks for the optical scene worker: of view tiles, and
 * of the light that receivers gather.
 *
 * It holds a copy of what eye paths read: the scene, D1's solved light, the caustic light and its
 * solution. It gets them in parts, each replacing what it had of the kind, and never decides
 * anything: which pixels or cells, which samples and what becomes of them is up to the host.
 */
import { joinClosure, type ClosurePart } from '../diffuse/closure';
import type { DiffuseClosure } from '../diffuse/engine-types';
import type { DiffuseSources } from '../diffuse/types';
import { solvedCausticOf, type SolvedCaustic } from '../g4/caustic-closure';
import {
	openGatherBlocks,
	type GatherBlock,
	type GatherBlocks,
	type GatherRequest,
	type GatherSetup,
} from '../g4/gather-block';
import { buildCausticTraceRuntime, eyeSourceOf, type CausticTraceRuntime } from '../g4/publication';
import { gatherSheetsSteps } from '../g4/receiver-gather';
import { joinTraceShare, type TraceSharePart } from '../g4/trace-share';
import type { UReceiverStoreIdentity } from '../g4/u-receiver-types';
import { drainSteps } from '../optics/cooperative';
import { flatSheets } from '../optics/flat-sheet';
import { OpticalScene } from '../optics/scene';
import type { SurfaceShading, Update } from '../optics/types';
import { createBroadGuide, type BroadGuide, type GuideTargets } from './broad-guide';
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

export type TileMessage =
	| { readonly kind: 'scene'; readonly update: Update }
	| { readonly kind: 'closure'; readonly part: ClosurePart }
	| { readonly kind: 'caustic'; readonly part: TraceSharePart }
	/** Solved caustic light of each patch, and how much of it guides. */
	| { readonly kind: 'solved'; readonly exitance: Float64Array; readonly powers: Float64Array }
	| { readonly kind: 'tile'; readonly id: number; readonly tile: SharedTile }
	| {
			readonly kind: 'block';
			readonly id: number;
			readonly pixels: Int32Array;
			readonly from: number;
			readonly to: number;
	  }
	| { readonly kind: 'gather'; readonly id: number; readonly setup: GatherSetup }
	| { readonly kind: 'gather-block'; readonly id: number; readonly request: GatherRequest };

export type TileReply =
	| { readonly kind: 'ready'; readonly id: number }
	| { readonly kind: 'block'; readonly id: number; readonly block: TileBlock | GatherBlock }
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

const gatheredBuffersOf = ({ sums, shown, flux, cells, light }: GatherBlock) =>
	[sums, flux, cells, light, ...(shown ? [shown] : [])].map((array) => array.buffer as ArrayBuffer);

export function serveTiles(port: TilePort): void {
	let scene: OpticalScene | null = null;
	let closureParts: ClosurePart[] = [];
	let closure: DiffuseClosure | null = null;
	let targets: GuideTargets | null = null;
	let guide: BroadGuide | null = null;
	let traceParts: TraceSharePart[] = [];
	let caustic: CausticTraceRuntime | null = null;
	let solved: Pick<SolvedCaustic, 'guide' | 'closure'> | null = null;
	let tracer: TileTracer | null = null;
	let gathering: GatherBlocks | null = null;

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

	function handle(message: TileMessage): void {
		if (message.kind === 'scene') {
			scene = new OpticalScene();
			const installed = scene.install(message.update);
			if (installed.status !== 'installed') throw new Error(installed.reason);
			closure = caustic = solved = tracer = gathering = null;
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
		} else if (message.kind === 'tile') {
			tracer = setUp(message.tile);
			port.postMessage({ kind: 'ready', id: message.id }, []);
			gathering = null;
		} else if (message.kind === 'gather') {
			gathering = openGatherBlocks(scene!, drainSteps(gatherSheetsSteps(scene!)), message.setup);
			port.postMessage({ kind: 'ready', id: message.id }, []);
		} else if (message.kind === 'gather-block') {
			const block = drainSteps(gathering!.steps(message.request));
			port.postMessage({ kind: 'block', id: message.id, block }, gatheredBuffersOf(block));
		} else {
			const block = drainSteps(tracer!.trace(message.pixels, message.from, message.to));
			port.postMessage({ kind: 'block', id: message.id, block }, buffersOf(block));
		}
	}

	port.onmessage = ({ data }) => {
		try {
			handle(data);
		} catch (error) {
			port.postMessage(
				{ kind: 'failed', reason: error instanceof Error ? error.message : 'tile-worker-error' },
				[],
			);
		}
	};
}
