/**
 * G4 WS9 · the light paths of a solve, traced whole on the GPU.
 *
 * What the kernels cannot settle, a root or a whole source, is left to the CPU, so a solve has the
 * same light with it and without it.
 */
import type { ForwardBlock } from '../g4/forward-blocks';
import { rootNodeLimit } from '../g4/forward-surface-address';
import type { OrderedRootRange } from '../g4/measure-types';
import {
	DEPOSIT,
	DEPOSIT_WORDS,
	NO_CASTER,
	ROOT,
	ROOT_STATE,
	ROOT_WORDS,
	type PhotonRecords,
} from '../g4/photon-records';
import { packScene } from '../gpu-view/scene-pack';
import type { GpuDevice } from '../gpu-view/device';
import type { PathRecorder, PhotonHelp } from '../g4/solve-help';
import type { ForwardTransportContext } from '../g4/forward-transport';
import type { OpticalScene } from '../optics/scene';
import type { OpticalCapacity } from '../optics/capacity';
import {
	askPaths,
	noteGridOf,
	packLaunch,
	packPhotonMaterialsSteps,
	photonRefusal,
	sourceRefusal,
} from './photon-pack';
import {
	createRecordRunner,
	type Records,
	type RecordStatus,
	type RecordTask,
} from './record-runner';
import { PHOTON_PROGRAM, SURFACE_LABELS, WALK_LABELS } from './wgsl/photons';

/** Roots that a block has at most. */
const BLOCK_ROOTS = 256;
const UNIFORM_WORDS = 24;

export type GpuPhotonStatus = RecordStatus & {
	/** Roots that the CPU had to trace again. */
	readonly returned: number;
	readonly sourceRefusals: readonly string[];
};

export type GpuPhotonTracer = ReturnType<typeof createGpuPhotonTracer>;

export function createGpuPhotonTracer(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}) {
	const runner = createRecordRunner(
		{
			owner: 'gpu-photons',
			code: PHOTON_PROGRAM,
			entry: 'tracePhotons',
			uniformWords: UNIFORM_WORDS,
			asked: 4,
			record: ROOT_WORDS,
			row: DEPOSIT_WORDS,
			key: DEPOSIT.root,
		},
		options,
	);
	let returned = 0;
	let sourceRefusals: readonly string[] = [];

	/** The World and its sources for the GPU, or why the CPU has to trace them. */
	function* pack<Block>(
		scene: OpticalScene,
		contexts: readonly ForwardTransportContext[],
		most: number,
		assemble: (range: OrderedRootRange, records: PhotonRecords) => Generator<void, Block, void>,
	): Generator<void, RecordTask<OrderedRootRange, Block> | string, undefined> {
		const refusals = contexts.map(sourceRefusal);
		sourceRefusals = refusals.filter((why) => why !== null);
		const accepted = contexts.filter((_, i) => !refusals[i]);
		if (!accepted.length) return sourceRefusals[0] ?? 'no-source';
		const { shading, limits, aperture } = accepted[0]!;
		const packed = packScene(scene);
		const refusal = photonRefusal(scene, packed.materials, shading);
		if (refusal) return refusal;
		yield;
		const materials = yield* packPhotonMaterialsSteps(packed.materials, shading);
		if (!materials) return 'too-many-labels';
		const launch = packLaunch(accepted, packed.paths);
		const byId = new Map(accepted.map((ctx) => [ctx.source.sourceId, ctx]));
		const uniforms = new Uint32Array(UNIFORM_WORDS);
		const bounces = limits!.maxBounces!;
		uniforms.set([
			packed.at.entries,
			packed.at.triangles,
			packed.at.normals,
			launch.basis,
			launch.rects,
			launch.rectCount,
			bounces,
			rootNodeLimit(bounces),
		]);
		const grid = noteGridOf(aperture.bounds.min, aperture.bounds.max);
		const floats = new Float32Array(uniforms.buffer);
		floats.set(grid.from, 12);
		floats.set(grid.scale, 16);
		uniforms.set(grid.cells, 20);
		const labels = labelsByBit(materials.labels);
		/** Places of the roots asked of a range, by the range, until its block is made. */
		const placesOf = new WeakMap<OrderedRootRange, Uint32Array>();
		return {
			parts: [packed.geometry, materials.rows, launch.rows],
			uniforms,
			accepts: ({ sourceId, count }) => launch.sources.has(sourceId) && count <= most,
			// biome-ignore lint/correctness/useYield: there is nothing to wait for.
			*ask(range) {
				const { sourceId } = range;
				const { asked, places } = askPaths(
					byId.get(sourceId)!,
					range,
					launch.sources.get(sourceId)!,
				);
				placesOf.set(range, places);
				return asked;
			},
			*assemble(range, left) {
				const { entries, paths, sourceTriangles } = packed;
				const { roots, deposits } = inRange(range.count, placesOf.get(range)!, left);
				for (let at = ROOT.state; at < roots.length; at += ROOT_WORDS)
					if (!(roots[at]! & ROOT_STATE.settled)) returned++;
				return yield* assemble(range, {
					roots,
					deposits,
					entries,
					paths,
					sourceTriangles,
					labels,
				} satisfies PhotonRecords);
			},
		};
	}

	return {
		/** Compiles the kernels ahead of the first solve. */
		warm: runner.warm,
		status: (): GpuPhotonStatus => ({ ...runner.status(), returned, sourceRefusals }),
		/** Traces for one session until `end`. */
		begin(input) {
			const session = runner.begin({
				most: BLOCK_ROOTS,
				pack: () => pack(input.scene, input.contexts, BLOCK_ROOTS, input.tracer.recordedSteps),
				onRoom: input.onRoom,
			});
			return {
				helpers() {
					const helper = session.helper();
					return helper
						? [
								{
									// It rounds to 32 bits: light must not depend on what it had time for.
									alone: true,
									get room() {
										return helper.room;
									},
									trace: (range) => helper.take(range),
								},
							]
						: [];
				},
				end: session.end,
			};
		},
		/** What becomes of the roots of one source, for whoever makes something else of them. */
		record({ scene, transport, most }) {
			const session = runner.begin({
				most,
				pack: () =>
					// biome-ignore lint/correctness/useYield: the records are all that is asked for.
					pack(scene, [transport], most, function* (_, records) {
						return records;
					}),
			});
			return {
				async records(range) {
					return (await session.ready) ? (session.helper()?.take(range) ?? null) : null;
				},
				end: session.end,
			};
		},
	} satisfies Pick<PhotonHelp, 'begin'> & PathRecorder & Record<string, unknown>;
}

/** What each of the 32 bits says. */
function labelsByBit(surfaces: readonly string[]): string[] {
	const bits = Array.from(
		{ length: 32 },
		(_, bit) => (bit < SURFACE_LABELS ? surfaces[bit] : '') ?? '',
	);
	for (const [i, label] of WALK_LABELS.entries()) bits[31 - i] = label;
	return bits;
}

/** The records of a range, with those of roots that never start: they bring nothing, hit nothing. */
function inRange(count: number, places: Uint32Array, { records, rows, starts }: Records) {
	const roots = new Uint32Array(count * ROOT_WORDS);
	for (let at = 0; at < roots.length; at += ROOT_WORDS) {
		roots[at + ROOT.state] = ROOT_STATE.settled | ROOT_STATE.missed;
		roots[at + ROOT.caster] = NO_CASTER;
	}
	const deposits = rows.slice();
	for (const [i, place] of places.entries()) {
		roots.set(records.subarray(i * ROOT_WORDS, (i + 1) * ROOT_WORDS), place * ROOT_WORDS);
		for (let d = starts[i]!; d < starts[i + 1]!; d++)
			deposits[d * DEPOSIT_WORDS + DEPOSIT.root] = place;
	}
	return { roots, deposits };
}
