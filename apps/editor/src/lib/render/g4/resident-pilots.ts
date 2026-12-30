/**
 * G4 · the design pilots of all lights, traced and added up by whoever can do both.
 *
 * What they decide is what `runWs6DesignPilot` decides from the same roots: whether each required
 * caster was seen enough, what each aim is worth, and the work of a root.
 */
import type { SliceClock } from '../optics/cooperative';
import type { ForwardTransportContext } from './forward-surface-address';
import { pathShares } from './path-budgets';
import type { CasterPilots, PilotSession, PilotTally } from './solve-help';
import { WS6_REPLICATE_COUNT } from './ws6-allocation';
import { WS6_SPARSE_MAX_ROOT_FRACTION } from './ws6-terminal-checks';
import {
	PILOT_WAVES,
	RAY_WORK,
	WS6_CASTER_EVIDENCE_MINIMUM,
	WS6_PILOT_WAVE_ROOTS,
	type Ws6DesignPilot,
} from './ws6-pilots';

export type PilotVerdict = Omit<Ws6DesignPilot, 'stream'>;

/**
 * Most that a sum of the GPU is off, as a share of it: single precision within a root, then rounding
 * beside the brightest. A square is off by twice that, and what is made of both by four times.
 */
const SUM_ERROR = 2 ** -16;

const evidenceOf = (own: readonly CasterPilots[]) => {
	let [roots, sum, squares] = [0, 0, 0];
	for (const { positiveRoots, absoluteTotal, absoluteSquares } of own) {
		roots += positiveRoots;
		sum += absoluteTotal;
		squares += absoluteSquares;
	}
	return { roots, ess: squares > 0 ? (sum * sum) / squares : 0 };
};

/** Whether 64 scored roots, or their ESS, or the 1 % that one may hold, could come out either way. */
export function pilotsUncertain(own: readonly CasterPilots[]): boolean {
	const near = (value: number, threshold: number) =>
		Math.abs(value - threshold) <= 4 * SUM_ERROR * threshold;
	const { roots, ess } = evidenceOf(own);
	return (
		(roots >= WS6_CASTER_EVIDENCE_MINIMUM && near(ess, WS6_CASTER_EVIDENCE_MINIMUM)) ||
		own.some(
			({ positiveRoots, absoluteTotal, absoluteSquares, maxAbsolute }) =>
				positiveRoots > 0 &&
				(!(absoluteTotal > 0 && absoluteSquares > 0) ||
					near(maxAbsolute / absoluteTotal, WS6_SPARSE_MAX_ROOT_FRACTION)),
		)
	);
}

/** Whether a caster was seen enough: the rule of `Ws6CasterTally.proves`. */
export function pilotsProve(own: readonly CasterPilots[]): boolean {
	const { roots, ess } = evidenceOf(own);
	return roots >= WS6_CASTER_EVIDENCE_MINIMUM && ess >= WS6_CASTER_EVIDENCE_MINIMUM - 1e-9;
}

function verdictOf(input: {
	readonly tally: PilotTally;
	readonly transport: ForwardTransportContext;
	readonly requiredCasters: readonly string[];
	readonly waves: number;
}): PilotVerdict {
	const { tally, transport, requiredCasters, waves } = input;
	const pilot = transport.pathBudget!;
	const sparseCasters = requiredCasters.filter(
		(caster) => !pilotsProve(tally.casters.get(caster) ?? []),
	);
	const aims = tally.aims.slice(0, 1 + pilot.aimed.length);
	const roots = aims.reduce((sum, aim) => sum + aim.roots, 0);
	const queries = aims.reduce((sum, aim) => sum + aim.queries, 0);
	const mean = roots ? 1 + (RAY_WORK * queries) / roots + pilot.aimed.length : 1;
	return {
		allocation: {
			sourceId: transport.source.sourceId,
			// A slot of the plan is a root or idle.
			meanWork: mean * pathShares(pilot).reduce((sum, share) => sum + share, 0),
			requiredCasters,
			casterRootSums: tally.casters,
			observedCasters: [...tally.casters.keys()].sort(),
		},
		rootsPerReplicate: (waves * WS6_PILOT_WAVE_ROOTS) / WS6_REPLICATE_COUNT,
		evidenceSatisfied: sparseCasters.length === 0,
		sparseCasters,
		aims: {
			pilot,
			evidence: aims.map((aim) => ({
				noise: aim.noise,
				work: aim.roots ? 1 + (RAY_WORK * aim.queries) / aim.roots : 0,
			})),
		},
	};
}

/**
 * One wave of every light, and another of those whose casters are still short of evidence. `null`
 * when it was stopped, or could not be done here.
 */
export async function runResidentPilots(input: {
	readonly session: PilotSession;
	readonly sources: readonly {
		readonly requiredCasters: readonly string[];
		readonly openWave: (wave: number) => ForwardTransportContext;
	}[];
	readonly clock: SliceClock;
	readonly shouldStop: () => boolean;
}): Promise<ReadonlyMap<string, PilotVerdict> | null> {
	const { session, clock, shouldStop } = input;
	const verdicts = new Map<string, PilotVerdict>();
	let left = input.sources;
	for (let wave = 0; wave < PILOT_WAVES && left.length > 0; wave++) {
		const transports = left.map(({ openWave }) => openWave(wave));
		const tallies = await session.trace({
			transports,
			rootsPerReplicate: WS6_PILOT_WAVE_ROOTS / WS6_REPLICATE_COUNT,
			clock,
			stopped: shouldStop,
		});
		if (!tallies || shouldStop()) return null;
		const decided: PilotTally[] = [];
		for (const [i, { requiredCasters }] of left.entries()) {
			const { sourceId } = transports[i]!.source;
			const casters = new Map(tallies[i]!.casters);
			for (const caster of requiredCasters) {
				const own = casters.get(caster);
				if (!own || !pilotsUncertain(own)) continue;
				const exact = await session.exactly(sourceId, caster);
				if (!exact || shouldStop()) return null;
				casters.set(caster, exact);
			}
			decided.push({ ...tallies[i]!, casters });
		}
		left = left.filter(({ requiredCasters }, i) => {
			const transport = transports[i]!;
			const verdict = verdictOf({
				tally: decided[i]!,
				transport,
				requiredCasters,
				waves: wave + 1,
			});
			verdicts.set(transport.source.sourceId, verdict);
			return !verdict.evidenceSatisfied;
		});
	}
	return verdicts;
}
