import { describe, expect, it } from 'vitest';
import {
	reconcileWs6Strata,
	reconcileWs6TerminalChecks,
} from '$lib/render/g4/ws6-terminal-reconciliation';
import {
	scaleWs6TerminalTargets,
	type Ws6TerminalEvidence,
	type Ws6TerminalObjective,
	type Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';

const objective = (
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
	scaleBySource: [10],
	floorFraction: 0,
	floorBySource: [0],
	...over,
});

describe('CP3C.2 D5 causal reconciliation and unseen strata', () => {
	it('maps every stable objective ID to one cause, recomputes gains, and keeps dark support limited', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 2,
			objectives: [
				objective('met:id', { scaleBySource: [100], fraction: 0.1 }), // target 10
				objective('miss:variance', { scaleBySource: [100], fraction: 0.1 }),
				objective('miss:bias', { scaleBySource: [100], fraction: 0.1 }),
				objective('unsupported:support-gap', { scaleBySource: [0], fraction: 0.1 }),
				objective('dark:observed', { scaleBySource: [0], floorFraction: 0 }),
				objective('dark:limited', { scaleBySource: [0], floorFraction: 0 }),
			],
			requiredCasters: [[]],
		};
		// Slot layout flux: one slot per objective. Variances chosen per objective.
		const variance = [1e-4, 400, 400, 4, 0, 0]; // se: .01 (met), 20 (miss), 20 (miss), 2 (unsupported), 0, 0
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [variance],
			casters: [],
		};
		const diagnostics = new Map<string, { bias?: number }>([['miss:bias', { bias: 4 }]]);
		const darkProofs = new Map([
			['dark:observed', [{ sourceId: 'sun', rule: 'leaf-behind-opaque', bound: 0 }]],
			// A small bound is not darkness, and a proof for another light is none for this one.
			[
				'dark:limited',
				[
					{ sourceId: 'sun', rule: 'energy', bound: 1e-9 },
					{ sourceId: 'lamp', rule: 'leaf-behind-opaque', bound: 0 },
				],
			],
		]);
		const result = reconcileWs6TerminalChecks({ targets, evidence, darkProofs, diagnostics });
		const byId = new Map(result.objectives.map((o) => [o.objectiveId, o]));
		expect(byId.get('met:id')).toMatchObject({ status: 'met', cause: 'met', target: 10 });
		expect(byId.get('miss:variance')).toMatchObject({ status: 'missed', cause: 'unproven', target: 10 });
		expect(byId.get('miss:bias')).toMatchObject({
			status: 'missed',
			cause: 'bias',
			diagnosticResidual: 4,
			ratio: 2,
		});
		expect(byId.get('unsupported:support-gap')).toMatchObject({
			status: 'unsupported',
			cause: 'support-gap',
			target: 0,
		});
		expect(byId.get('dark:observed')).toMatchObject({ status: 'met', cause: 'met' });
		expect(byId.get('dark:limited')).toMatchObject({
			status: 'limited',
			cause: 'dark-support-unobserved',
		});
		// Complete cause accounts: every ID appears exactly once.
		const allIds = result.causes.flatMap((c) => c.objectiveIds);
		expect(allIds.sort()).toEqual(targets.objectives.map((o) => o.objectiveId).sort());
		expect(new Set(allIds).size).toBe(targets.objectives.length);
		expect(result.causes.find((c) => c.cause === 'bias')?.objectiveIds).toEqual(['miss:bias']);

		// Gain change: the caller rescales frozen targets; gains scale SE and gathered
		// weighting relative to the evidence's radiometry (never targets a second time).
		const relit = reconcileWs6TerminalChecks({
			targets: scaleWs6TerminalTargets(targets, { sun: 2 }),
			evidence,
			gains: { sun: 2 },
			darkProofs,
			diagnostics,
		});
		const relitById = new Map(relit.objectives.map((o) => [o.objectiveId, o]));
		// Target doubles (10 -> 20), SE doubles (20 -> 40); ratio stays 2, still missed.
		expect(relitById.get('miss:variance')).toMatchObject({ target: 20, se: 40, status: 'missed' });
		expect(relitById.get('met:id')).toMatchObject({ target: 20, se: 0.02, status: 'met' });
		expect(relitById.get('unsupported:support-gap')).toMatchObject({ target: 0, se: 4, status: 'unsupported' });
	});

	it('bounds or observes every required unseen stratum and leaves unproved endpoints limited', () => {
		const result = reconcileWs6Strata([
			{ stratumId: 'seen', required: true, observed: true },
			{ stratumId: 'bounded', required: true, observed: false, supportBound: 0.02, allowance: 0.02 },
			{ stratumId: 'wide', required: true, observed: false, supportBound: 0.03, allowance: 0.02 },
			{ stratumId: 'no-allowance', required: true, observed: false, supportBound: 0.02 },
			{ stratumId: 'dark', required: true, observed: false, supportBound: 0 },
			{ stratumId: 'unbounded', required: true, observed: false },
			{ stratumId: 'optional', required: false, observed: false },
		]);
		expect(result.strata).toEqual([
			{ stratumId: 'seen', status: 'observed', supportBound: null },
			{ stratumId: 'bounded', status: 'bounded', supportBound: 0.02 },
			{ stratumId: 'wide', status: 'limited', supportBound: 0.03 },
			{ stratumId: 'no-allowance', status: 'limited', supportBound: 0.02 },
			{ stratumId: 'dark', status: 'bounded', supportBound: 0 },
			{ stratumId: 'unbounded', status: 'limited', supportBound: null },
			{ stratumId: 'optional', status: 'optional-unobserved', supportBound: null },
		]);
		expect(result.limited).toEqual(['wide', 'no-allowance', 'unbounded']);
	});

	it('asks for a proof of every source that shines, and none of one that is off', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun', 'sky'],
			leafCount: 1,
			objectives: [objective('dark', { scaleBySource: [0, 0], floorBySource: [0, 0] })],
			requiredCasters: [[], []],
		};
		const evidence: Ws6TerminalEvidence = { varianceBySource: [[0], [0]], casters: [] };
		const darkProofs = new Map([
			['dark', [{ sourceId: 'sun', rule: 'leaf-behind-opaque', bound: 0 }]],
		]);
		const status = (over: object) =>
			reconcileWs6TerminalChecks({ targets, evidence, ...over }).objectives[0]!.status;
		expect(status({ darkProofs })).toBe('limited');
		expect(status({ darkProofs, gains: { sky: 0 } })).toBe('met');
		expect(status({ gains: { sky: 0 } })).toBe('limited');
		expect(status({ gains: { sun: 0, sky: 0 } })).toBe('met');
	});
});
