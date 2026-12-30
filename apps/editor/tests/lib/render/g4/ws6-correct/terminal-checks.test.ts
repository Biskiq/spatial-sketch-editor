import { drainSteps } from '$lib/render/optics/cooperative';
import { describe, expect, it } from 'vitest';
import {
	createWs6ProductionPlan,
	verifyWs6ProductionPlan,
	evaluateWs6Progress,
	WS6_BASE_ROOTS,
} from '$lib/render/g4/ws6-allocation';
import { summarizeWs6Accuracy } from '$lib/render/g4/ws6-accuracy-summary';
import { buildWs6ProductionStrata } from '$lib/render/g4/ws6-coverage-accounting';
import type { Ws6DarkProofs } from '$lib/render/g4/ws6-dark-support';
import { ws6ProgressFlagFields, ws6PublishedReplyFlags } from '$lib/render/g4/ws6-delivery';
import {
	evaluateWs6TerminalChecks,
	screenGatheredSheets,
	measureWs6TerminalVariance,
	openWs6TerminalTargetsSteps,
	scaleWs6TerminalTargets,
	sealWs6TerminalTargetsSteps,
	validWs6SealedTerminalTargets,
	ws6ObjectivesBrokenByGains,
	Ws6CasterScreenTally,
	type Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';

const targets: Ws6TerminalTargets = {
	contract: 'g4-ws6-terminal-targets/v1',
	sourceIds: ['a', 'b'],
	leafCount: 2,
	objectives: [
		{
			objectiveId: 'flux:chart',
			kind: 'flux',
			regionKind: 'chart-component',
			channel: 0,
			leaves: [0, 1],
			areasM2: null,
			fraction: 0.03,
			scaleBySource: [10, 30],
			floorFraction: 0,
			floorBySource: [10, 30],
		},
		{
			objectiveId: 'peak:box',
			kind: 'peak',
			regionKind: 'voted-interior',
			channel: 0,
			leaves: [1],
			areasM2: [0.5],
			fraction: 0.01,
			scaleBySource: [1, 1],
			floorFraction: 0.01,
			floorBySource: [40, 60],
		},
	],
	requiredCasters: [['lens'], []],
};

/** Two anticorrelated leaves: their sum is exact, each alone is noisy. */
const sums = (first: number[], second: number[]) => ({
	roots: first.map(() => 4),
	dimension: 1,
	sums: Float64Array.from(first.flatMap((value, r) => [value, second[r]!])),
});

describe('WS6 terminal checks', () => {
	it('projects replicates jointly, so leaf covariance enters the region error', () => {
		const variance = measureWs6TerminalVariance(targets, sums([4, 8], [8, 4]))!;
		expect(variance[0]).toBe(0);
		// Peak density: means per root 2 and 1 over 0.5 m², i.e. 4 and 2; var/R = 1.
		expect(variance[1]).toBeCloseTo(1, 12);
	});

	it('withholds unequal replicates and mismatched leaf layouts', () => {
		expect(measureWs6TerminalVariance(targets, { ...sums([1, 2], [1, 2]), roots: [4, 8] })).toBeNull();
		expect(
			measureWs6TerminalVariance({ ...targets, leafCount: 3 }, sums([1, 2], [1, 2])),
		).toBeNull();
	});

	it('compares combined source error with the frozen pilot scale, not the draw', () => {
		const evidence = { varianceBySource: [[0.72, 0], [0.72, 0]], casters: [] };
		const report = evaluateWs6TerminalChecks(targets, evidence);
		const flux = report.groups.find((group) => group.group === 'flux:chart-component')!;
		// Each source alone is within 1.2; together sqrt(1.44) meets it exactly.
		expect(flux.worstTarget).toBeCloseTo(1.2, 12);
		expect(flux.worstSe).toBeCloseTo(1.2, 12);
		const noisier = evaluateWs6TerminalChecks(targets, {
			...evidence,
			varianceBySource: [[1, 0], [1, 0]],
		});
		expect(noisier.groups[0]!.missed).toBe(1);
	});

	it('rescales targets and errors consistently under a gain-only relight', () => {
		const gains = { a: 2, b: 0 };
		const scaled = scaleWs6TerminalTargets(targets, gains);
		const report = evaluateWs6TerminalChecks(
			scaled,
			{ varianceBySource: [[0.01, 0], [100, 0]], casters: [] },
			gains,
		);
		const flux = report.groups.find((group) => group.group === 'flux:chart-component')!;
		expect(flux.worstTarget).toBeCloseTo(0.6, 12);
		expect(flux.worstSe).toBeCloseTo(0.2, 12);
		expect(flux.missed).toBe(0);
	});

	it('asks for a new design only when a gain edit breaks a target that was met', () => {
		/** The pilots' spread of one root of each source, in every objective. */
		const piloted = (a: number, b: number): Ws6TerminalTargets => ({
			...targets,
			objectives: targets.objectives.map((objective) => ({
				...objective,
				varianceBySource: objective.kind === 'flux' ? [a, b] : [0, 0],
			})),
		});
		// Source a is quiet and bright, source b is noisy: dimming a exposes b.
		const roots = [4, 4];
		const own = piloted(0, 4);
		expect(ws6ObjectivesBrokenByGains(own, roots, { a: 1, b: 1 })).toEqual([]);
		expect(ws6ObjectivesBrokenByGains(own, roots, { a: 3, b: 3 })).toEqual([]);
		expect(ws6ObjectivesBrokenByGains(own, roots, { a: 0.01, b: 1 })).toEqual(['flux:chart']);
		// Four times the roots of b keep it within the smaller target.
		expect(ws6ObjectivesBrokenByGains(own, [4, 16], { a: 0.01, b: 1 })).toEqual([]);
		expect(ws6ObjectivesBrokenByGains(piloted(400, 400), roots, { a: 0.01, b: 1 })).toEqual([]);
		// Without the pilots' spread unequal gains cannot be shown to meet anything.
		expect(ws6ObjectivesBrokenByGains(targets, roots, { a: 0.01, b: 1 })).toHaveLength(2);
	});

	it('asks for one even when the same edit settles as many others of the family as it breaks', () => {
		const flux = targets.objectives.find(({ kind }) => kind === 'flux')!;
		const limit = flux.fraction * 10;
		const roots = [4, 4];
		const pair: Ws6TerminalTargets = {
			...targets,
			objectives: [
				// Lit by a alone and disturbed by b; lit by b and disturbed by a.
				{
					...flux,
					objectiveId: 'was-missed',
					scaleBySource: [10, 0],
					floorBySource: [0, 0],
					varianceBySource: [0, 4 * (2 * limit) ** 2],
				},
				{
					...flux,
					objectiveId: 'was-met',
					scaleBySource: [0, 10],
					floorBySource: [0, 0],
					varianceBySource: [4 * (0.5 * limit) ** 2, 0],
				},
			],
		};
		const evidence = {
			varianceBySource: [
				[0, (0.5 * limit) ** 2],
				[(2 * limit) ** 2, 0],
			],
			casters: [],
		};
		const gains = { a: 4, b: 1 };
		const missedAt = (own: Record<string, number>) =>
			evaluateWs6TerminalChecks(scaleWs6TerminalTargets(pair, own), evidence, own).groups[0]!.missed;
		// The count of misses is the same before and after.
		expect([missedAt({}), missedAt(gains)]).toEqual([1, 1]);
		expect(ws6ObjectivesBrokenByGains(pair, roots, gains)).toEqual(['was-met']);
	});

	it('marks spread without any pilot scale as unsupported rather than passed', () => {
		const dark = {
			...targets,
			objectives: [{ ...targets.objectives[0]!, scaleBySource: [0, 0], floorBySource: [0, 0] }],
		};
		const quiet = evaluateWs6TerminalChecks(dark, { varianceBySource: [[0], [0]], casters: [] });
		expect(quiet.groups[0]).toMatchObject({ unsupported: 0, worstObjectiveId: '' });
		const lit = evaluateWs6TerminalChecks(dark, { varianceBySource: [[1], [0]], casters: [] });
		expect(lit.groups[0]).toMatchObject({ unsupported: 1, worstObjectiveId: 'flux:chart' });
	});

	it('screens each required caster over every production replicate', () => {
		const tally = new Ws6CasterScreenTally(2);
		for (let i = 0; i < 200; i++) tally.add('lens', 0, 1);
		for (let i = 0; i < 31; i++) tally.add('lens', 1, 1);
		const [lens, prism] = tally.screen('a', ['lens', 'prism']);
		expect(lens!.sparse).toBe(true);
		expect(lens!.reasons).toContain('replicate-1:fewer-than-32-positive-roots');
		expect(lens!.reasons.some((reason) => reason.startsWith('replicate-0'))).toBe(false);
		expect(prism!.reasons).toEqual(['unobserved-caster']);
		for (let i = 0; i < 169; i++) tally.add('lens', 1, 1);
		expect(tally.screen('a', ['lens'])[0]!.sparse).toBe(false);
		tally.add('lens', 0, 50);
		expect(tally.screen('a', ['lens'])[0]!.reasons).toEqual(['replicate-0:root-exceeds-1-percent']);
	});

	it('leaves a caster without physical evidence unresolved, however many paths aimed at it', () => {
		const tally = new Ws6CasterScreenTally(1);
		tally.add('seen', 0, 1);
		for (const { sparse } of tally.screen('a', ['hidden', 'seen'])) expect(sparse).toBe(true);
		// Proposals aimed at `hidden` that only physically hit `pane` never manufacture evidence for `hidden`.
		for (let i = 0; i < 200; i++) tally.add('pane', 0, 1, 'hidden');
		expect(tally.screen('a', ['hidden'])[0]).toMatchObject({
			sparse: true,
			reasons: ['unobserved-caster'],
		});
	});

	it('measures photons against exact deterministic integrals, and never lets sampled integration suppress tail checks', () => {
		const screenOf = (photons: number[], flux: number, roots = 1000, exact = true) => {
			const tally = new Ws6CasterScreenTally(1);
			for (const light of photons) tally.add('lens', 0, light);
			return tally.screen(
				'a',
				['lens'],
				{ met: new Map([['lens', [flux]]]), aimed: new Map(), exact },
				[roots],
			)[0]!;
		};
		// Few paths, and a tenth of its light is theirs: more of it may be missing.
		expect(screenOf([5, 5], 0.09).reasons).toEqual([
			'replicate-0:fewer-than-32-positive-roots',
			'replicate-0:root-exceeds-1-percent',
		]);
		// Many small ones and one that is large, which a second unit would hide.
		expect(screenOf([...Array(200).fill(1), 50], 1).reasons).toEqual(['replicate-0:root-exceeds-1-percent']);
		expect(screenOf([...Array(200).fill(1), 50], 1, 1).sparse).toBe(true);
		// Exact deterministic integral settles <= 1% complement; sampled conditional integral does NOT.
		expect(screenOf([1, 1], 1, 1000, true)).toMatchObject({ sparse: false, reasons: [] });
		expect(screenOf([1, 1], 1, 1000, false).reasons).toEqual([
			'replicate-0:fewer-than-32-positive-roots',
			'replicate-0:root-exceeds-1-percent',
		]);
		expect(screenOf([], 1, 1000, true).sparse).toBe(false);
		expect(screenOf([], 1, 1000, false).sparse).toBe(true);
		expect(screenOf([], 0, 1000, true).sparse).toBe(true);
	});

	it('credits exact deterministic integrated light to met and aimed casters, while screening stochastic residuals', () => {
		const tally = new Ws6CasterScreenTally(1);
		const integrated = {
			met: new Map([['pane', [1]]]),
			aimed: new Map([['solid', [1]]]),
			exact: true,
		};
		const screens = () => tally.screen('a', ['pane', 'solid'], integrated, [1000]).map(({ sparse }) => sparse);
		expect(screens()).toEqual([false, false]);
		// Sampled (non-exact) conditional integration does not settle stochastic residuals.
		tally.add('solid', 0, 1);
		expect(
			tally
				.screen('a', ['pane', 'solid'], { ...integrated, exact: false }, [1000])
				.map(({ sparse }) => sparse),
		).toEqual([true, true]);
	});

	it('judges gathered sheets by their own samples, and never borrows another sheet’s evidence', () => {
		const lit = { positiveRoots: 64, absoluteTotal: 200, maxAbsolute: 1 };
		const [pane] = screenGatheredSheets('sun', ['pane'], new Map([['pane', [lit, lit]]]));
		expect(pane).toEqual({ sourceId: 'sun', casterId: 'pane', sparse: false, reasons: [], gathered: true });
		expect(
			screenGatheredSheets('sun', ['pane'], new Map([['pane', [lit, { ...lit, maxAbsolute: 50 }]]]))[0]!.sparse,
		).toBe(true);
		expect(screenGatheredSheets('sun', ['pane'], undefined)[0]!.reasons).toEqual(['unobserved-caster']);
		// Two panes: pane-a is well-sampled, pane-b is absent or zero -> pane-b must fail as unobserved-caster.
		const two = screenGatheredSheets(
			'sun',
			['pane-a', 'pane-b'],
			new Map([
				['pane-a', [lit, lit]],
				['pane-b', [{ positiveRoots: 0, absoluteTotal: 0, maxAbsolute: 0 }, { positiveRoots: 0, absoluteTotal: 0, maxAbsolute: 0 }]],
			]),
		);
		expect(two[0]!.sparse).toBe(false);
		expect(two[1]!.sparse).toBe(true);
		expect(two[1]!.reasons).toEqual(['unobserved-caster']);
	});

	it('counts gathered light in the goal and follows its strength', () => {
		const evidence = { varianceBySource: [[4], [0]], casters: [] };
		const one = { ...targets, objectives: [{ ...targets.objectives[0]!, scaleBySource: [0, 0], floorBySource: [0, 0] }] };
		const at = (gathered: number, gains = {}) =>
			evaluateWs6TerminalChecks(one, { ...evidence, gatheredBySource: [[gathered], []] }, gains).groups[0]!;
		const { fraction } = one.objectives[0]!;
		expect(at(10 / fraction)).toMatchObject({ missed: 0, unsupported: 0, worstSe: 2, worstTarget: expect.closeTo(10, 9) });
		expect(at(1 / fraction)).toMatchObject({ missed: 1 });
		expect(at(10 / fraction, { a: 3 })).toMatchObject({ worstSe: 6, worstTarget: expect.closeTo(30, 9) });
	});

	it('seals targets as bytes that read back exactly and pauses with their size', () => {
		const irrational = (i: number) => Math.sqrt(i + 2) * 1e-7;
		const many: Ws6TerminalTargets = {
			...targets,
			objectives: Array.from({ length: 2000 }, (_, i) => ({
				...targets.objectives[i % 2]!,
				objectiveId: `o${i}`,
				scaleBySource: [irrational(i), irrational(i) / 3],
			})),
		};
		const steps = sealWs6TerminalTargetsSteps(many);
		let pauses = 0;
		let step = steps.next();
		for (; !step.done; step = steps.next()) pauses += 1;
		const sealed = step.value!;
		expect(pauses).toBeGreaterThan(5);
		expect(sealed.bytes.buffer.byteLength - sealed.ends.at(-1)!).toBeLessThan(4);
		expect(validWs6SealedTerminalTargets(sealed)).toBe(true);
		expect(drainSteps(openWs6TerminalTargetsSteps(sealed))).toEqual(many);
		// The same after a message has put the bytes elsewhere.
		const shifted = new Uint8Array(sealed.bytes.length + 4);
		shifted.set(sealed.bytes, 4);
		expect(drainSteps(openWs6TerminalTargetsSteps({ ...sealed, bytes: shifted.subarray(4) }))).toEqual(many);
		// Objectives over the same leaves share one list, and every number counts.
		expect(new Set(drainSteps(openWs6TerminalTargetsSteps(sealed)).objectives.map((o) => o.leaves)).size).toBe(2);
		const digestWith = (change: object) =>
			drainSteps(sealWs6TerminalTargetsSteps({ ...many, objectives: many.objectives.map((o, i) => (i === 7 ? { ...o, ...change } : o)) }))?.digest;
		const seventh = many.objectives[7]!;
		for (const change of [
			{ objectiveId: 'other' },
			{ channel: seventh.channel + 1 },
			{ fraction: seventh.fraction * (1 + 1e-15) },
			{ floorBySource: seventh.floorBySource.map((v) => v + 1e-12) },
			{ leaves: [...seventh.leaves].reverse() },
		])
			expect(Object.keys(change).concat(digestWith(change)!)).not.toContain(sealed.digest);
		expect(digestWith({ leaves: seventh.leaves.map(() => many.leafCount) })).toBeUndefined();
		expect(drainSteps(sealWs6TerminalTargetsSteps(many))!.digest).toBe(sealed.digest);
		const moved = { ...many, objectives: [...many.objectives].reverse() };
		expect(drainSteps(sealWs6TerminalTargetsSteps(moved))!.digest).not.toBe(sealed.digest);
	});

	it('binds targets and design deficits to the plan and limits the final label', () => {
		const make = (extra: object) => {
			const created = createWs6ProductionPlan({
				sources: ['a', 'b'].map((sourceId) => ({
					sourceId,
					targetRoots: WS6_BASE_ROOTS,
					exponent: 0,
				})),
				...extra,
			});
			if (!created.ok) throw new Error(created.message);
			return created.plan;
		};
		const plain = make({ terminalTargets: targets });
		const moved = make({
			terminalTargets: {
				...targets,
				objectives: [{ ...targets.objectives[0]!, scaleBySource: [10, 31] }, targets.objectives[1]!],
			},
		});
		const unresolved = make({ terminalTargets: targets, planReasons: ['unresolved-discovery'] });
		expect(new Set([plain.planKey, moved.planKey, unresolved.planKey]).size).toBe(3);
		const seal = (plan: typeof plain) => {
			const committed = new Array<number>(8).fill(WS6_BASE_ROOTS / 8);
			const result = evaluateWs6Progress({
				plan,
				committedBySource: { a: committed, b: committed },
				realizationKey: 'r',
			});
			if (!result.ok || result.disposition !== 'publication') throw new Error('unexpected');
			return result.progress;
		};
		expect(seal(plain).state).toBe('settled');
		expect(seal(unresolved)).toMatchObject({
			state: 'limited',
			reason: ['unresolved-discovery'],
		});
		expect(
			createWs6ProductionPlan({
				sources: [{ sourceId: 'a', targetRoots: WS6_BASE_ROOTS, exponent: 0 }],
				terminalTargets: { ...targets, leafCount: 1 },
			}),
		).toMatchObject({ ok: false, reason: 'invalid-terminal-targets' });
	});

	it('refuses targets that were changed after sealing, or are of another plan or other sources', () => {
		const planOf = (sourceIds: readonly string[], own: Ws6TerminalTargets) =>
			createWs6ProductionPlan({
				sources: sourceIds.map((sourceId) => ({ sourceId, targetRoots: WS6_BASE_ROOTS, exponent: 0 })),
				terminalTargets: own,
			});
		const made = (own: Ws6TerminalTargets) => {
			const created = planOf(own.sourceIds, own);
			if (!created.ok) throw new Error(created.message);
			return created.plan;
		};
		const pilots = {
			...targets,
			objectives: targets.objectives.map((own) => ({ ...own, varianceBySource: [11, 11] })),
		};
		const plan = made(pilots);
		const sealed = plan.terminalTargets!;
		const issues = (terminalTargets: typeof sealed | undefined) =>
			verifyWs6ProductionPlan({ ...plan, terminalTargets } as typeof plan).issues;
		expect(issues(sealed)).toEqual([]);

		// A message may have put the bytes elsewhere, which changes nothing.
		const shifted = new Uint8Array(sealed.bytes.length + 2);
		shifted.set(sealed.bytes, 2);
		expect(issues({ ...sealed, bytes: shifted.subarray(2) })).toEqual([]);

		const bytes = sealed.bytes.slice();
		const numbers = new Float64Array(bytes.buffer, 0, sealed.ends[0]! / 8);
		numbers[numbers.indexOf(11)] = 9_999;
		const changed = { ...sealed, bytes };
		expect(drainSteps(openWs6TerminalTargetsSteps(changed)).objectives[0]!.varianceBySource).toEqual([9_999, 11]);
		expect(issues(changed)).toEqual(['terminal-targets-seal-broken']);

		// Sealed again as what it says now, it is no longer what the plan was named by.
		const resealed = drainSteps(sealWs6TerminalTargetsSteps(drainSteps(openWs6TerminalTargetsSteps(changed))))!;
		expect(issues(resealed)).toEqual(['terminal-targets-of-another-plan']);
		expect(issues(undefined)).toEqual(['missing-terminal-targets']);

		// A key that only contains the right name is another key.
		const keyed = (planKey: string) => verifyWs6ProductionPlan({ ...plan, planKey }).issues;
		for (const planKey of [`junk${plan.planKey}`, `${plan.planKey}junk`, plan.planKey.replace('[', '[["str","junk"],')])
			expect(keyed(planKey)).toEqual(['plan-key-mismatch']);
		// The key names the roots too.
		expect(
			verifyWs6ProductionPlan({ ...plan, sources: plan.sources.map((source) => ({ ...source, exponent: 1 })) }).issues,
		).toEqual(['plan-key-mismatch']);

		const others = { ...pilots, sourceIds: ['a', 'c'] };
		expect(planOf(['a', 'b'], others)).toMatchObject({ ok: false, reason: 'terminal-target-sources-mismatch' });
		expect(planOf(['a'], pilots)).toMatchObject({ ok: false, reason: 'terminal-target-sources-mismatch' });
		const foreign = made(others);
		expect(verifyWs6ProductionPlan({ ...foreign, sources: plan.sources }).issues).toEqual(['terminal-target-sources-mismatch']);
		// The order of the sources is nobody's business.
		expect(planOf(['b', 'a'], pilots).ok).toBe(true);
	});

	it('never settles a goal without target or spread until it is proven dark', () => {
		const dark: Ws6TerminalTargets = {
			...targets,
			objectives: targets.objectives.map((own) => ({
				...own,
				scaleBySource: own.scaleBySource.map(() => 0),
				floorBySource: own.floorBySource.map(() => 0),
			})),
			requiredCasters: targets.sourceIds.map(() => []),
		};
		const slots = dark.objectives.reduce(
			(sum, own) => sum + (own.kind === 'peak' ? own.leaves.length : 1),
			0,
		);
		const evidence = {
			varianceBySource: dark.sourceIds.map(() => new Array<number>(slots).fill(0)),
			casters: [],
			fieldNoise: { relativeRms: 0.02, target: 0.05, met: true, contrasts: 7 },
		};
		const created = createWs6ProductionPlan({
			sources: dark.sourceIds.map((sourceId) => ({
				sourceId,
				targetRoots: WS6_BASE_ROOTS,
				exponent: 0,
			})),
			terminalTargets: dark,
		});
		if (!created.ok) throw new Error(created.message);
		const terminal = evaluateWs6TerminalChecks(dark, evidence);
		// The gate has nothing to say of them, which is what used to pass for an answer.
		expect(terminal.groups.every(({ worstObjectiveId }) => worstObjectiveId === '')).toBe(true);
		const finish = (proofs?: Ws6DarkProofs, noise: Partial<typeof terminal> = {}) => {
			const accuracy = summarizeWs6Accuracy(
				dark,
				evidence,
				terminal,
				buildWs6ProductionStrata({ targets: dark, evidence }),
				'not-requested',
				{},
				proofs,
			);
			const flags = ws6PublishedReplyFlags({
				labels: [],
				allocation: null,
				terminal: { ...terminal, ...noise },
				accuracy,
			});
			const committed = new Array<number>(8).fill(WS6_BASE_ROOTS / 8);
			const result = evaluateWs6Progress({
				plan: created.plan,
				committedBySource: Object.fromEntries(dark.sourceIds.map((id) => [id, committed])),
				realizationKey: 'r',
				...(flags ? ws6ProgressFlagFields(flags) : {}),
			});
			if (!result.ok || result.disposition !== 'publication') throw new Error('unexpected');
			return result.progress;
		};
		expect(finish()).toMatchObject({ state: 'limited', reason: ['unsupported-uncertainty'] });
		const proofs = (sourceIds: readonly string[]) =>
			new Map(
				dark.objectives.map(({ objectiveId }) => [
					objectiveId,
					sourceIds.map((sourceId) => ({ sourceId, rule: 'behind-opaque', bound: 0 })),
				]),
			);
		expect(finish(proofs(dark.sourceIds.slice(1))).state).toBe('limited');
		expect(finish(proofs(dark.sourceIds)).state).toBe('settled');
		// The noise of the whole field is nobody's goal by region, and keeps the barrier open itself.
		const noise = { relativeRms: 0.08, target: 0.05, met: false, contrasts: 7 };
		for (const [open, reason] of [
			[{ fieldNoiseUnresolved: 'relit-sources-reweighed' as const }, 'field-noise-unresolved'],
			[{ fieldNoise: noise }, 'field-noise-missed'],
			[{ fieldNoise: undefined }, 'field-noise-unresolved'],
			[{ fieldNoise: { ...noise, relativeRms: Number.NaN } }, 'field-noise-unresolved'],
		] as const)
			expect(finish(proofs(dark.sourceIds), open)).toMatchObject({
				state: 'limited',
				reason: [reason],
			});
	});
});
