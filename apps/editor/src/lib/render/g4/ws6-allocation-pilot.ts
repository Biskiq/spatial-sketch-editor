/**
 * WS6 · the pilots that only the photon allocation reads: what gathered light does on the receivers,
 * and what photons leave to them once the planar cohort owns its words. Neither moves the target of
 * a goal, and nothing drawn uses either.
 */
import type { SliceClock } from '../optics/cooperative';
import { openGatherBlocks, type GatherBlock, type GatherRequest } from './gather-block';
import type { GatherHelper } from './gathered-light';
import type { ForwardTransportContext } from './forward-transport';
import type { PilotSession, PilotSummer } from './solve-help';
import type { ReceiverMesh } from './receiver-coverage';
import {
	runWs6MeshSteps,
	ws6RegionSummariesSteps,
	type Ws6ValidationRegions,
} from './ws6-adaptive-mesh';
import {
	ws6GatherPilotWorkSteps,
	type Ws6GatherPilot,
	type Ws6GatherPilotInput,
} from './ws6-gather-pilot';

/** How long a plan waits for a GPU that says it is there to take the pilot. */
const HELPER_WAIT_MS = 4000;

/** Runs steps on the caller's clock; `null` once the solve stopped. */
export type Ws6PilotRun = <T>(
	steps: Generator<void, T, void>,
) => Promise<{ readonly value: T } | null>;

export type Ws6GatherHelp = {
	refused(): string | null;
	gather(
		setup: Parameters<typeof openGatherBlocks>[2],
		options?: { readonly samples?: readonly number[] },
	): void;
	gatherers(): readonly GatherHelper[];
};

/**
 * The gather pilot, by whoever gathers for the solve, and on this thread what nobody takes. Both
 * take the same draws.
 */
export async function runWs6GatherPilot(input: {
	readonly pilot: Ws6GatherPilotInput;
	readonly help: Ws6GatherHelp | null;
	readonly clock: SliceClock;
	readonly run: Ws6PilotRun;
	readonly stopped: () => boolean;
}): Promise<Ws6GatherPilot | null> {
	const { pilot, help, clock, run } = input;
	const made = await run(ws6GatherPilotWorkSteps(pilot));
	if (!made) return null;
	const work = made.value;
	if (!work.requests.length) return work.finish();
	help?.gather(work.setup, { samples: work.setup.sources.map(() => 1) });
	const answers: (GatherBlock | null)[] = work.requests.map(() => null);
	const waiting: Promise<void>[] = [];
	const deadline = performance.now() + HELPER_WAIT_MS;
	clock.endUnit();
	for (const [i, request] of work.requests.entries()) {
		let helper: GatherHelper | undefined;
		while (help && !input.stopped() && !help.refused()) {
			const helpers = help.gatherers();
			helper = helpers.find((one) => one.room > 0);
			if (helper || (!helpers.length && performance.now() > deadline)) break;
			await new Promise((resolve) => setTimeout(resolve, 2));
		}
		if (!helper) break;
		waiting.push(helper.gather(request).then((block) => void (answers[i] = block)));
	}
	await Promise.all(waiting);
	clock.beginUnit('ws6-gather-pilot');
	if (input.stopped()) return null;
	let own: ReturnType<typeof openGatherBlocks> | null = null;
	for (const [i, request] of work.requests.entries()) {
		let block: Pick<GatherBlock, 'sums'> | null = answers[i]!;
		if (!block) {
			own ??= openGatherBlocks(pilot.ctx.scene, pilot.sheets, work.setup);
			const done = await run(own.steps(request as GatherRequest));
			if (!done) return null;
			block = done.value;
		}
		work.take(request, block);
	}
	return work.finish();
}

/**
 * What the photons of these sources leave per root in the regions, traced without the paths that
 * the planar cohort owns: `null` where the GPU could not add it up.
 */
export async function runWs6OwnedPilot(input: {
	readonly pilots: PilotSummer['pilots'];
	readonly session: Parameters<PilotSummer['pilots']>[0];
	readonly replicates: number;
	readonly rootsPerReplicate: number;
	readonly floorM: number;
	readonly regions: Ws6ValidationRegions;
	readonly mesh: ReceiverMesh;
	readonly clock: SliceClock;
	readonly stopped: () => boolean;
}) {
	const session: PilotSession = input.pilots(input.session, input.replicates);
	const { clock } = input;
	try {
		clock.endUnit();
		const transports: readonly ForwardTransportContext[] = input.session.contexts;
		const traced =
			(await session.trace({
				transports,
				rootsPerReplicate: input.rootsPerReplicate,
				clock,
				stopped: input.stopped,
			})) && (await session.cells(input.floorM));
		const spread = traced ? await session.spread(input.regions, input.mesh) : null;
		clock.beginUnit('ws6-validation-variance');
		if (!spread) return null;
		const done = await runWs6MeshSteps(
			ws6RegionSummariesSteps(input.regions, spread),
			clock,
			input.stopped,
		);
		return done && done.value.ok ? done.value.leafChannelsBySource : null;
	} finally {
		session.end();
	}
}
