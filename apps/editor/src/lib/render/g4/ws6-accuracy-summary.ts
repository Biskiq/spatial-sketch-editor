/**
 * G4 · CP3C.2 what every report says of its accuracy goals, whatever the size of the World.
 *
 * Counts of the numeric gate, of what nobody saw, and of the strata that stay open. The tables that
 * name each objective cost a row of objects per objective to make and to send. They are made only
 * for an observer that asked, and this summary says whether they were.
 */
import { drainSteps } from '../optics/cooperative';
import type { Ws6ProductionStrataReport } from './ws6-coverage-accounting';
import { ws6ProvenDark, type Ws6DarkProofs } from './ws6-dark-support';
import {
	ws6ObjectiveNumbersSteps,
	type Ws6TerminalEvidence,
	type Ws6TerminalReport,
	type Ws6TerminalTargets,
} from './ws6-terminal-checks';

/** Names of open strata that a report carries; the count tells of the others. */
export const WS6_SUMMARY_NAMES = 16;

export type Ws6AccuracySummary = {
	readonly contract: 'g4-ws6-accuracy-summary/v1';
	readonly objectives: number;
	readonly met: number;
	/** Cause unknown until an independent replay tells (`ws6-cause-diagnostics.ts`). */
	readonly missed: number;
	readonly unsupported: number;
	/** No target, no spread, and no proof that nothing arrives there. */
	readonly limited: number;
	readonly limitedByFamily: Readonly<Record<string, number>>;
	readonly strata: {
		readonly required: number;
		readonly observed: number;
		readonly bounded: number;
		readonly limited: number;
		readonly limitedNames: readonly string[];
	};
	/** Whether the tables by objective were made for this report. */
	readonly tables: 'complete' | 'not-requested';
};

/** Objectives looked at between two pauses. */
const STEP = 512;

export function* summarizeWs6AccuracySteps(
	targets: Ws6TerminalTargets,
	evidence: Ws6TerminalEvidence,
	report: Ws6TerminalReport,
	strata: Ws6ProductionStrataReport,
	tables: Ws6AccuracySummary['tables'],
	gains: Readonly<Record<string, number>> = {},
	darkProofs?: Ws6DarkProofs,
): Generator<void, Ws6AccuracySummary, void> {
	const limitedByFamily: Record<string, number> = {};
	let limited = 0;
	const { target, se } = yield* ws6ObjectiveNumbersSteps(targets, evidence, gains);
	for (const [index, { objectiveId, kind, regionKind }] of targets.objectives.entries()) {
		if (index % STEP === STEP - 1) yield;
		if (target[index] !== 0 || se[index] !== 0) continue;
		if (ws6ProvenDark(objectiveId, targets.sourceIds, gains, darkProofs)) continue;
		const family = `${kind}:${regionKind}`;
		limitedByFamily[family] = (limitedByFamily[family] ?? 0) + 1;
		limited += 1;
	}
	let missed = 0;
	let unsupported = 0;
	for (const group of report.groups) {
		missed += group.missed;
		unsupported += group.unsupported;
	}
	const objectives = targets.objectives.length;
	return {
		contract: 'g4-ws6-accuracy-summary/v1',
		objectives,
		met: objectives - missed - unsupported - limited,
		missed,
		unsupported,
		limited,
		limitedByFamily,
		strata: {
			required: strata.required,
			observed: strata.observed,
			bounded: strata.bounded,
			limited: strata.limited.length,
			limitedNames: strata.limited.slice(0, WS6_SUMMARY_NAMES),
		},
		tables,
	};
}

export const summarizeWs6Accuracy = (
	...input: Parameters<typeof summarizeWs6AccuracySteps>
): Ws6AccuracySummary => drainSteps(summarizeWs6AccuracySteps(...input));
