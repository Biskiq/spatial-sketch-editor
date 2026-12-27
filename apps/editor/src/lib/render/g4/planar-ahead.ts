/**
 * G4 · planar light made by the workers that help, from the moment its cells are known.
 *
 * Which draws there are and what each brings follows from the scene, the cells and the seed alone. So
 * they can be made while the plan of the photons is still counted out, by whoever is free, and are
 * added up in one fixed order.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { drainSteps, runCooperativeSteps, type SliceClock } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import { yieldToAll } from '../optics/yield';
import type { Epoch } from '../optics/types';
import {
	openPlanarDraws,
	openPlanarReceiversSteps,
	planarBlockBuffers,
	planarBlockRequests,
	type PlanarBlock,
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
};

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
	const leases: CapacityLease[] = [];
	let missing = requests.length;
	let hurried = false;
	let ended = false;
	let refused = false;
	let wake: () => void = () => {};
	const task = help?.beginPlanar(scene, setup, receivers);
	const over = () => ended || refused;

	const keep = (i: number, block: PlanarBlock) => {
		if (over()) return;
		const cpu = planarBlockBuffers(block).reduce((sum, { byteLength }) => sum + byteLength, 0);
		const lease = capacity?.reserve('g4-planar-draws', { gpu: 0, cpu }, 'job-scratch') ?? null;
		if (capacity && !lease) refused = true;
		if (lease) leases.push(lease);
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
			for (const helper of helpers)
				while (helper.room > 0 && todo.length) {
					const i = todo.pop()!;
					void helper.draw(requests[i]!).then((block) => {
						if (block) keep(i, block);
						else todo.push(i);
						wake();
					});
				}
			// Whoever has helpers leaves it to them until somebody waits.
			if (todo.length && ready && (hurried || !helpers.length)) {
				const i = todo.pop()!;
				if (!own) {
					const index = await runCooperativeSteps(openPlanarReceiversSteps(receivers), clock, over);
					if (!index) break;
					own = openPlanarDraws(scene, index.value, setup);
				}
				const block = await runCooperativeSteps(own.steps(requests[i]!), clock, over);
				if (block) keep(i, block.value);
				// Helpers may have asked for more meanwhile.
				await yieldToAll();
				continue;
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
		hurry() {
			hurried = true;
			wake();
		},
		end() {
			ended = true;
			for (const lease of leases.splice(0)) lease.release();
			task?.end();
			wake();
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
	return {
		begin(key: string, run: PlanarRun): void {
			ahead?.run.end();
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

/** Serves blocks in a worker that helps. */
export function openPlanarBlocks(
	scene: OpticalScene,
	setup: PlanarSetup,
	receivers: PlanarReceivers,
) {
	const drawing = openPlanarDraws(scene, drainSteps(openPlanarReceiversSteps(receivers)), setup);
	return (request: Parameters<typeof drawing.steps>[0]) => drainSteps(drawing.steps(request));
}
