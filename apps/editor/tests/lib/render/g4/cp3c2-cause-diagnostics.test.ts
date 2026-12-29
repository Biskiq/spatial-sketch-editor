import { describe, expect, it } from 'vitest';
import {
	buildWs6ReplayDiagnostics,
	reconcileWs6TerminalChecksWithReplay,
} from '$lib/render/g4/ws6-cause-diagnostics';
import { reconcileWs6TerminalChecks } from '$lib/render/g4/ws6-terminal-reconciliation';
import type {
	Ws6TerminalEvidence,
	Ws6TerminalObjective,
	Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';
import type {
	Ws6AttributionTechnique,
	Ws6TerminalReplicates,
} from '$lib/render/g4/ws6-attribution';

const REPLICATES = 8;

/** Values with the requested sample mean and variance of the mean. */
const spreadValues = (mean: number, varianceOfMean: number): number[] => {
	const a = Math.sqrt(varianceOfMean * (REPLICATES - 1));
	return Array.from({ length: REPLICATES }, (_, i) => mean + (i % 2 === 0 ? a : -a));
};

const fluxObjective = (
	id: string,
	over: Partial<Ws6TerminalObjective> = {},
): Ws6TerminalObjective => ({
	objectiveId: id,
	kind: 'flux',
	regionKind: 'base-tile',
	channel: 0,
	leaves: [0],
	areasM2: null,
	fraction: 0.1,
	scaleBySource: [100],
	floorFraction: 0,
	floorBySource: [0],
	...over,
});

type CaptureEntry = {
	readonly sourceId: string;
	readonly technique: Ws6AttributionTechnique;
	readonly slots: readonly {
		readonly objectiveId: string;
		readonly slot: number;
		readonly values: readonly number[];
	}[];
};

const captureWith = (
	targets: Ws6TerminalTargets,
	entries: readonly CaptureEntry[],
	gatheredBySource?: readonly (readonly number[])[],
): Ws6TerminalReplicates => ({
	targets,
	designEpoch: 'test-epoch',
	planKey: 'test-plan',
	techniques: entries.map((entry) => ({
		sourceId: entry.sourceId,
		technique: entry.technique,
		roots: new Array<number>(REPLICATES).fill(1024),
		slots: entry.slots.map((slot) => ({ ...slot, values: slot.values })),
	})),
	...(gatheredBySource ? { gatheredBySource } : {}),
});

describe('CP3C.2 D5 controlled-replay diagnostics', () => {
	it('classifies a miss as variance when mean-substitution clears it', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 1,
			objectives: [fluxObjective('miss:cleared')],
			requiredCasters: [[]],
		};
		const capture = captureWith(targets, [
			{
				sourceId: 'sun',
				technique: 'forward',
				slots: [{ objectiveId: 'miss:cleared', slot: 0, values: spreadValues(0, 144) }],
			},
			{
				sourceId: 'sun',
				technique: 'gather',
				slots: [
					{
						objectiveId: 'miss:cleared',
						slot: 0,
						values: new Array<number>(REPLICATES).fill(0),
					},
				],
			},
		]);
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [[144]],
			casters: [],
		};
		const diagnostics = buildWs6ReplayDiagnostics(targets, capture, { evidence });
		expect(diagnostics.get('miss:cleared')?.variance).toBeCloseTo(12, 12);
		expect(diagnostics.get('miss:cleared')?.bias).toBeUndefined();

		// Without diagnostics a miss stays unproven.
		const plain = reconcileWs6TerminalChecks({ targets, evidence });
		expect(plain.objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'unproven',
			se: 12,
			target: 10,
		});
		const replayed = reconcileWs6TerminalChecks({ targets, evidence, diagnostics });
		expect(replayed.objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'variance',
			se: 12,
			target: 10,
			ratio: 1.2,
		});
		expect(replayed.objectives[0]!.diagnosticResidual).toBeCloseTo(12, 12);

		// Same classification through the convenience wrapper.
		const wrapped = reconcileWs6TerminalChecksWithReplay({ targets, evidence }, capture);
		expect(wrapped.objectives[0]).toMatchObject({ status: 'missed', cause: 'variance' });

		// Caller diagnostics merge with replay residuals; larger residual wins.
		const merged = reconcileWs6TerminalChecksWithReplay(
			{ targets, evidence, diagnostics: new Map([['miss:cleared', { solver: 30 }]]) },
			capture,
		);
		expect(merged.objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'solver',
			diagnosticResidual: 30,
		});
	});

	it('leaves a miss unproven when mean-substitution does not clear it, then accepts bias and explicit replays', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 1,
			objectives: [fluxObjective('miss:unclear'), fluxObjective('miss:no-capture')],
			requiredCasters: [[]],
		};
		const capture = captureWith(targets, [
			{
				sourceId: 'sun',
				technique: 'forward',
				slots: [
					{ objectiveId: 'miss:unclear', slot: 0, values: spreadValues(5, 100) },
					// `miss:no-capture` has no captured technique values.
				],
			},
		]);
		// Evidence variance exceeds captured variance, so unexplained variance
		// remains after mean-substitution: SE 20 (or 17.32) > target 10.
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [[400, 144]],
			casters: [],
		};
		const diagnostics = buildWs6ReplayDiagnostics(targets, capture, { evidence });
		expect(diagnostics.has('miss:unclear')).toBe(false);
		expect(diagnostics.has('miss:no-capture')).toBe(false);
		const plain = reconcileWs6TerminalChecks({ targets, evidence, diagnostics });
		expect(plain.objectives.map((row) => row.cause)).toEqual(['unproven', 'unproven']);

		// Independent reference mean supplies a bias residual at the scored slot.
		const withReference = buildWs6ReplayDiagnostics(targets, capture, {
			evidence,
			referenceMeans: new Map([['miss:unclear', 1.5]]),
		});
		expect(withReference.get('miss:unclear')).toEqual({ bias: 3.5 });
		expect(withReference.has('miss:no-capture')).toBe(false);
		const biased = reconcileWs6TerminalChecks({
			targets,
			evidence,
			diagnostics: withReference,
		});
		expect(biased.objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'bias',
			diagnosticResidual: 3.5,
		});

		// Explicit controlled-replay residuals are passed through unchanged and
		// the largest positive one selects the cause.
		const explicit = buildWs6ReplayDiagnostics(targets, capture, {
			evidence,
			residuals: new Map([
				[
					'miss:unclear',
					{ discretization: 3, arithmetic: 4, projection: 5, solver: 7 },
				],
				['miss:no-capture', { variance: 9 }],
			]),
		});
		expect(explicit.get('miss:unclear')).toEqual({
			discretization: 3,
			arithmetic: 4,
			projection: 5,
			solver: 7,
		});
		expect(explicit.get('miss:no-capture')).toEqual({ variance: 9 });
		const classified = reconcileWs6TerminalChecks({ targets, evidence, diagnostics: explicit });
		expect(classified.objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'solver',
			diagnosticResidual: 7,
		});
		expect(classified.objectives[1]).toMatchObject({
			status: 'missed',
			cause: 'variance',
			diagnosticResidual: 9,
		});
	});

	it('scores peak objectives by their worst leaf slot and takes the reference mean there', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 2,
			objectives: [
				{
					objectiveId: 'peak:multi',
					kind: 'peak',
					regionKind: 'voted-interior',
					channel: 0,
					leaves: [0, 1],
					areasM2: [0.5, 2],
					fraction: 0.1,
					scaleBySource: [100],
					floorFraction: 0,
					floorBySource: [0],
				},
			],
			requiredCasters: [[]],
		};
		const capture = captureWith(targets, [
			{
				sourceId: 'sun',
				technique: 'forward',
				slots: [
					{ objectiveId: 'peak:multi', slot: 0, values: spreadValues(1, 16) },
					{ objectiveId: 'peak:multi', slot: 1, values: spreadValues(30, 144) },
				],
			},
		]);
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [[16, 144]],
			casters: [],
		};
		const diagnostics = buildWs6ReplayDiagnostics(targets, capture, {
			evidence,
			referenceMeans: new Map([['peak:multi', 22]]),
		});
		// Worst slot is leaf 1 (SE 12 > target 10); variance-clearing replay and
		// reference bias are both measured at that slot.
		expect(diagnostics.get('peak:multi')?.variance).toBeCloseTo(12, 12);
		expect(diagnostics.get('peak:multi')?.bias).toBeCloseTo(8, 12);
		const replayed = reconcileWs6TerminalChecks({ targets, evidence, diagnostics });
		expect(replayed.objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'variance',
			se: 12,
			target: 10,
		});
		expect(replayed.objectives[0]!.diagnosticResidual).toBeCloseTo(12, 12);

		// A larger reference bias at the scored slot becomes the cause.
		const biasedDiagnostics = buildWs6ReplayDiagnostics(targets, capture, {
			evidence,
			referenceMeans: new Map([['peak:multi', 0]]),
		});
		expect(biasedDiagnostics.get('peak:multi')?.bias).toBeCloseTo(30, 12);
		const biased = reconcileWs6TerminalChecks({
			targets,
			evidence,
			diagnostics: biasedDiagnostics,
		});
		expect(biased.objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'bias',
			diagnosticResidual: 30,
		});
	});

	it('accounts complete causes across met, missed, unsupported and dark objectives', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun', 'moon'],
			leafCount: 1,
			objectives: [
				fluxObjective('met', { scaleBySource: [100, 0] }),
				fluxObjective('miss:variance', { scaleBySource: [100, 0] }),
				fluxObjective('unsupported', {
					scaleBySource: [0, 0],
					fraction: 0.1,
					floorFraction: 0,
					floorBySource: [0, 0],
				}),
				fluxObjective('dark:observed', {
					scaleBySource: [0, 0],
					floorFraction: 0,
					floorBySource: [0, 0],
				}),
				fluxObjective('dark:limited', {
					scaleBySource: [0, 0],
					floorFraction: 0,
					floorBySource: [0, 0],
				}),
			],
			requiredCasters: [[], []],
		};
		const capture = captureWith(targets, [
			{
				sourceId: 'sun',
				technique: 'forward',
				slots: [
					{ objectiveId: 'met', slot: 0, values: spreadValues(0, 1) },
					{ objectiveId: 'miss:variance', slot: 0, values: spreadValues(0, 144) },
					{ objectiveId: 'unsupported', slot: 0, values: spreadValues(0, 4) },
					{
						objectiveId: 'dark:observed',
						slot: 0,
						values: new Array<number>(REPLICATES).fill(0),
					},
					{
						objectiveId: 'dark:limited',
						slot: 0,
						values: new Array<number>(REPLICATES).fill(0),
					},
				],
			},
		]);
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [
				[1, 144, 4, 0, 0],
				[0, 0, 0, 0, 0],
			],
			casters: [],
		};
		const supportObserved = new Set(['dark:observed']);
		const diagnostics = buildWs6ReplayDiagnostics(targets, capture, { evidence });
		expect([...diagnostics.keys()]).toEqual(['miss:variance']);
		const replayed = reconcileWs6TerminalChecks({
			targets,
			evidence,
			supportObserved,
			diagnostics,
		});
		const byId = new Map(replayed.objectives.map((row) => [row.objectiveId, row]));
		expect(byId.get('met')).toMatchObject({ status: 'met', cause: 'met' });
		expect(byId.get('miss:variance')).toMatchObject({
			status: 'missed',
			cause: 'variance',
		});
		expect(byId.get('unsupported')).toMatchObject({
			status: 'unsupported',
			cause: 'support-gap',
		});
		expect(byId.get('dark:observed')).toMatchObject({ status: 'met', cause: 'met' });
		expect(byId.get('dark:limited')).toMatchObject({
			status: 'limited',
			cause: 'dark-support-unobserved',
		});
		const allIds = replayed.causes.flatMap((entry) => entry.objectiveIds);
		expect(allIds.sort()).toEqual(targets.objectives.map((objective) => objective.objectiveId).sort());
		expect(new Set(allIds).size).toBe(targets.objectives.length);
	});

	it('guards short replicates, non-finite values and missing technique entries', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 1,
			objectives: [fluxObjective('miss:bad')],
			requiredCasters: [[]],
		};
		const short = captureWith(targets, [
			{
				sourceId: 'sun',
				technique: 'forward',
				slots: [
					{ objectiveId: 'miss:bad', slot: 0, values: [10] },
				],
			},
		]);
		const evidence: Ws6TerminalEvidence = { varianceBySource: [[144]], casters: [] };
		expect(buildWs6ReplayDiagnostics(targets, short, { evidence }).size).toBe(0);

		const nonFinite = captureWith(targets, [
			{
				sourceId: 'sun',
				technique: 'forward',
				slots: [
					{
						objectiveId: 'miss:bad',
						slot: 0,
						values: [0, Number.NaN, 1, 2, 3, 4, 5, 6],
					},
				],
			},
		]);
		expect(buildWs6ReplayDiagnostics(targets, nonFinite, { evidence }).size).toBe(0);

		// Missing technique entries are allowed as zero streams; the miss is then
		// still explained by the captured stream and its mean-substitution replay.
		const partial = captureWith(targets, [
			{
				sourceId: 'sun',
				technique: 'planar',
				slots: [{ objectiveId: 'miss:bad', slot: 0, values: spreadValues(0, 144) }],
			},
		]);
		const diagnostics = buildWs6ReplayDiagnostics(targets, partial, { evidence });
		expect(diagnostics.get('miss:bad')?.variance).toBeCloseTo(12, 12);
	});
});
