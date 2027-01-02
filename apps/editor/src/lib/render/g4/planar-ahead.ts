/**
 * G4 · planar light made by the workers that help, from the moment its cells are known.
 *
 * Which draws there are and what each brings follows from the scene, the cells and the seed alone. So
 * they can be made while the plan of the photons is still counted out, by whoever is free, and are
 * added up in one fixed order.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { createSliceClock, runCooperativeSteps, type SliceClock } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import { yieldToAll } from '../optics/yield';
import type { Epoch } from '../optics/types';
import {
	openPlanarDraws,
	openPlanarReceiversSteps,
	planarBlockBuffers,
	planarBlockRequests,
	type PlanarBlock,
	type PlanarBlockRequest,
	type PlanarHelper,
	type PlanarReceivers,
	type PlanarSetup,
} from './planar-integrator';

/** Whoever has workers for it. */
export type PlanarHelp = {
	beginPlanar(
		scene: OpticalScene,
		setup: PlanarSetup,
		receivers: PlanarReceivers,
	): {
		/** Settles once every helper there is has the scene. */
		readonly prepared: Promise<void>;
		helpers(): readonly PlanarHelper[];
		end(): void;
	};
};

export type PlanarRun = {
	/** In the order of `planarBlockRequests`. `null` when stopped, `refused` without room. */
	readonly blocks: Promise<readonly PlanarBlock[] | 'refused' | null>;
	readonly receivers: PlanarReceivers;
	/** Somebody waits: from now on this thread helps too. */
	hurry(): void;
	/** Lets go of helpers and of the room its blocks take. */
	end(): void;
	/** Settles once it was ended and nobody is at a block of it any more, so that all its room is free. */
	readonly gone: Promise<void>;
};

/** What a block may take before one has come. */
const FIRST_GUESS = 2 ** 20;
/** A block is made in lists that grow, and copied out of them. */
const WHILE_MADE = 2;

export function startPlanarBlocks(input: {
	readonly scene: OpticalScene;
	readonly setup: PlanarSetup;
	readonly receivers: PlanarReceivers;
	readonly help?: PlanarHelp | undefined;
	readonly capacity?: OpticalCapacity | undefined;
	/** Counts the work of this thread. */
	readonly clock: SliceClock;
}): PlanarRun {
	const { scene, setup, receivers, help, capacity, clock } = input;
	const requests = planarBlockRequests(setup);
	const blocks = new Array<PlanarBlock | null>(requests.length).fill(null);
	const todo = requests.map((_, i) => i).reverse();
	const leases = new Set<CapacityLease>();
	let missing = requests.length;
	let making = 0;
	let largest = FIRST_GUESS;
	let hurried = false;
	let ended = false;
	let refused = false;
	let wake: () => void = () => {};
	const task = help?.beginPlanar(scene, setup, receivers);
	const over = () => ended || refused;
	let leave!: () => void;
	const gone = new Promise<void>((resolve) => (leave = resolve));

	/** Room for one more block, before anybody makes it. Without any, those under way come first. */
	const admit = (): { readonly lease: CapacityLease | null } | null => {
		const cpu = WHILE_MADE * largest;
		const lease = capacity?.reserve('g4-planar-draws', { gpu: 0, cpu }, 'job-scratch') ?? null;
		if (capacity && !lease) {
			if (making === 0) refused = true;
			return null;
		}
		making += 1;
		return { lease };
	};
	/** What was made, or `null`. Its room is let go only now, also when nobody wants it any more. */
	const landed = (i: number, block: PlanarBlock | null, lease: CapacityLease | null) => {
		making -= 1;
		if (!block || over()) {
			lease?.release();
			if (ended && making === 0) leave();
			if (!block) todo.push(i);
			return;
		}
		const cpu = planarBlockBuffers(block).reduce((sum, { byteLength }) => sum + byteLength, 0);
		largest = Math.max(largest, cpu);
		if (lease && !lease.resize({ gpu: 0, cpu })) {
			lease.release();
			refused = true;
			return;
		}
		if (lease) leases.add(lease);
		blocks[i] = block;
		missing -= 1;
	};
	const run = async () => {
		let ready = !task;
		void task?.prepared.then(
			() => ((ready = true), wake()),
			() => ((ready = true), wake()),
		);
		let own: ReturnType<typeof openPlanarDraws> | null = null;
		while (missing > 0 && !over()) {
			const helpers = ready ? (task?.helpers() ?? []) : [];
			let full = false;
			for (const helper of helpers)
				while (helper.room > 0 && todo.length && !full) {
					const room = admit();
					if (!room) {
						full = true;
						break;
					}
					const i = todo.pop()!;
					void helper.draw(requests[i]!).then(
						(block) => (landed(i, block, room.lease), wake()),
						() => (landed(i, null, room.lease), wake()),
					);
				}
			if (refused) break;
			// Whoever has helpers leaves it to them until somebody waits.
			if (todo.length && !full && ready && (hurried || !helpers.length)) {
				const room = admit();
				if (refused) break;
				if (room) {
					const i = todo.pop()!;
					let block: PlanarBlock | null = null;
					try {
						if (!own) {
							const index = await runCooperativeSteps(
								openPlanarReceiversSteps(receivers),
								clock,
								over,
							);
							if (index) own = openPlanarDraws(scene, index.value, setup);
						}
						if (own)
							block =
								(await runCooperativeSteps(own.steps(requests[i]!), clock, over))?.value ?? null;
					} finally {
						landed(i, block, room.lease);
					}
					// Helpers may have asked for more meanwhile.
					await yieldToAll();
					continue;
				}
			}
			await new Promise<void>((resolve) => (wake = resolve));
		}
		task?.end();
		if (refused) return 'refused' as const;
		return over() ? null : (blocks as readonly PlanarBlock[]);
	};
	return {
		blocks: run(),
		receivers,
		gone,
		hurry() {
			hurried = true;
			wake();
		},
		end() {
			ended = true;
			for (const lease of leases) lease.release();
			leases.clear();
			task?.end();
			wake();
			if (making === 0) leave();
		},
	};
}

/** What the draws of a solve follow from, besides its scene. */
export const planarRunKey = (epoch: Epoch, partitionGeneration: string, setup: PlanarSetup) =>
	JSON.stringify([
		epoch,
		partitionGeneration,
		setup.seed,
		setup.replicates,
		setup.draws ?? null,
		setup.directions,
		[...(setup.unitScaleBySource ?? [])],
		// The field of a sky is large, and seldom has beams of its own.
		setup.sources.map((source) =>
			source.kind === 'sky' && !setup.dispatch.bySource.has(source.sourceId)
				? source.sourceId
				: source,
		),
		setup.dispatch.entries.map(({ sourceId, sheet, solid }) => [
			sourceId,
			sheet?.path ?? null,
			solid.occurrencePath,
		]),
	]);

/** One run that was begun before its solve asked for it. */
export function createPlanarAhead() {
	let ahead: { readonly key: string; readonly run: PlanarRun } | null = null;
	/** Runs that somebody may still be at a block of, whoever they belong to by now. */
	const about = new Set<PlanarRun>();
	const watch = (run: PlanarRun) => {
		if (about.has(run)) return;
		about.add(run);
		void run.gone.then(() => about.delete(run));
	};
	return {
		watch,
		/** Settles once none of them has any room. All of them must have been ended, or soon be. */
		async gone(): Promise<void> {
			await Promise.all(Array.from(about, (run) => run.gone));
		},
		begin(key: string, run: PlanarRun): void {
			ahead?.run.end();
			watch(run);
			run.blocks.catch(() => {});
			ahead = { key, run };
		},
		/** The run of this key, which is the caller's from now on. Any other has come to nothing. */
		take(key: string): PlanarRun | null {
			const found = ahead?.key === key ? ahead.run : null;
			if (!found) ahead?.run.end();
			ahead = null;
			return found;
		},
		drop(): void {
			ahead?.run.end();
			ahead = null;
		},
	};
}
export type PlanarAhead = ReturnType<typeof createPlanarAhead>;

/**
 * Serves blocks in a worker that helps, one after the other. It pauses between steps, so that the worker
 * hears when nobody wants them any more: what is under way then ends as `null`.
 */
export function openPlanarBlocks(
	scene: OpticalScene,
	setup: PlanarSetup,
	receivers: PlanarReceivers,
) {
	const clock = createSliceClock();
	let stopped = false;
	const stop = () => stopped;
	let drawing: ReturnType<typeof openPlanarDraws> | null = null;
	const make = async (request: PlanarBlockRequest): Promise<PlanarBlock | null> => {
		if (stopped) return null;
		clock.beginUnit();
		if (!drawing) {
			const index = await runCooperativeSteps(openPlanarReceiversSteps(receivers), clock, stop);
			if (!index) return null;
			drawing = openPlanarDraws(scene, index.value, setup);
		}
		return (await runCooperativeSteps(drawing.steps(request), clock, stop))?.value ?? null;
	};
	let last: Promise<unknown> = Promise.resolve();
	return {
		draw(request: PlanarBlockRequest): Promise<PlanarBlock | null> {
			const made = last.then(() => make(request));
			last = made.catch(() => {});
			return made;
		},
		end() {
			stopped = true;
		},
	};
}
