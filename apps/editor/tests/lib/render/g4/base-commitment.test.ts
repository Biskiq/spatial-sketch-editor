/** G4 CP09B · a base is committed to alone, and only whole independent turns may follow it. */
import { describe, expect, it } from 'vitest';
import {
	createWs6ProductionPlan,
	verifyWs6PlanForm,
	WS6_BASE_ROOTS,
	WS6_REPLICATE_COUNT,
} from '$lib/render/g4/ws6-allocation';
import { GATHER_POPULATION_LAW } from '$lib/render/g4/gather-populations';
import { PATH_CYCLE, pathAim, pathShares, type PathBudget } from '$lib/render/g4/path-budgets';
import {
	commitWs6Base,
	extendWs6Base,
	WS6_BASE_REPLICATES,
	ws6BaseDebts,
	ws6ExtensionIssues,
	type Ws6BaseCommitment,
	type Ws6BaseExtension,
	type Ws6BaseInput,
	type Ws6ExtensionInput,
} from '$lib/render/g4/ws6-plan-commitment';

type Writable<T> = T extends (...args: never[]) => unknown
	? T
	: T extends object
		? { -readonly [K in keyof T]: Writable<T[K]> }
		: T;

const STREAM = 'epoch:production';
const IDS = ['lamp', 'sky', 'sun'];
const aims = (general = 1024) => ({
	stream: STREAM,
	general,
	aimed: [['pane-a', 1024], ['pane-b', 2048]] as [string, number][],
});
const planOf = (exponents: readonly number[] | null, looks: object = { twoLooks: true }) => {
	const made = createWs6ProductionPlan({
		sources: IDS.map((sourceId, i) => ({
			sourceId,
			exponent: exponents?.[i] ?? 0,
			targetRoots: WS6_BASE_ROOTS * 2 ** (exponents?.[i] ?? 0),
			...(i ? { aims: aims() } : {}),
		})),
		...(exponents ? looks : { oneLook: true }),
		partitionRefinement: { baseCellSizeM: 0.1, splitRounds: [['c1']], partitionGeneration: 'generation-2' },
	});
	if (!made.ok) throw new Error(made.message);
	return made.plan;
};
const gatherSources = () => [
	{ sourceId: 'sun', population: { direct: 128, reflected: 16 } },
	{ sourceId: 'sky', population: { direct: 32, reflected: 0 } },
];
const pilots = [
	{ role: 'pilot' as const, name: 'epoch:pilot-0' },
	{ role: 'budget' as const, name: '64M' },
];
const inputOf = (): Writable<Ws6BaseInput> =>
	({
		look: structuredClone(planOf(null)),
		stream: STREAM,
		census: [...IDS, 'off'],
		excluded: [{ sourceId: 'off', proof: 'zero-power' }],
		mostRoots: () => 2 ** 24,
		support: 'mesh:2:abc',
		gather: {
			seed: 5,
			batches: 8,
			ownership: 'cells:abc/reverse:def',
			sources: gatherSources(),
			staged: true,
		},
		designedFrom: structuredClone(pilots),
	}) as never;
const commit = (input = inputOf()): Ws6BaseCommitment => {
	const made = commitWs6Base(input as Ws6BaseInput);
	if (!made.ok) throw new Error(made.issues.join());
	return made.base;
};
const extensionInput = (exponents = [3, 3, 3], looks?: object): Writable<Ws6ExtensionInput> =>
	({
		plan: structuredClone(planOf(exponents, looks)),
		stream: STREAM,
		support: 'mesh:2:abc',
		gather: {
			law: GATHER_POPULATION_LAW,
			seed: 5,
			batches: 8,
			ownership: 'cells:abc/reverse:def',
			sources: gatherSources(),
		},
		designedFrom: structuredClone(pilots),
	}) as never;
const extend = (base: Ws6BaseCommitment, input = extensionInput()): Ws6BaseExtension => {
	const made = extendWs6Base(base, input as Ws6ExtensionInput);
	if (!made.ok) throw new Error(made.issues.join());
	return made.extension;
};

describe('a base without the fine plan', () => {
	it('names everything that an extension has to share, the same each time', () => {
		const base = commit();
		expect(commit()).toEqual(base);
		expect(base).toMatchObject({ replicateCount: 8, rootsPerReplicate: 4096, turn: PATH_CYCLE });
		expect(base.replicateCount * base.rootsPerReplicate).toBe(WS6_BASE_ROOTS);
		expect(WS6_BASE_REPLICATES).toBe(WS6_REPLICATE_COUNT);
		expect(JSON.stringify(base)).not.toMatch(/target/i);
		expect(() => ((base.sources as unknown[]).length = 0)).toThrow();
	});

	const WRONG: Record<string, [(input: Writable<Ws6BaseInput>) => void, string]> = {
		'an admitted source left out': [(i) => i.census.push('moon'), 'base-census'],
		'a source dropped without proof': [(i) => (i.excluded![0]!.proof = ''), 'base-zero-unproven:off'],
		'a source that a pilot called dark': [
			(i) => i.look.deterministicZeroSources.push('lamp'),
			'base-zero-by-pilot',
		],
		'the whole plan in place of the look': [
			(i) => (i.look = structuredClone(planOf([1, 1, 1])) as never),
			'base-not-one-look',
		],
		'one replicate lost': [
			(i) => {
				for (const m of i.look.milestones) m.ranges = m.ranges.filter((r) => r.replicateIndex < 7);
			},
			'commitment-unequal-replicates:sun',
		],
		'half a turn': [
			(i) => {
				for (const range of i.look.milestones[0]!.ranges) range.count /= 2;
			},
			'commitment-range-count:sun',
		],
		'an exponent of more roots': [(i) => (i.look.sources[1]!.exponent = 1), 'base-roots:sky'],
		'a cap below the base': [(i) => (i.mostRoots = () => 2 ** 14), 'base-cap:sun'],
		'aims of another stream': [(i) => (i.look.sources[1]!.aims!.stream = 'x'), 'base-aims:sky'],
		'aims that pass their turn': [
			(i) => (i.look.sources[1]!.aims!.general = 2048),
			'base-aims:sky',
		],
		'a design without pilots': [
			(i) => (i.designedFrom = [{ role: 'budget', name: '64M' }]),
			'base-design-without-pilots',
		],
		'a design from production roots': [
			(i) => i.designedFrom.push({ role: 'pilot', name: STREAM }),
			'base-design-reads-production',
		],
		'two of eight gather batches': [(i) => (i.gather!.batches = 2), 'base-gather-batches'],
		'a source gathered twice': [
			(i) => i.gather!.sources.push({ ...i.gather!.sources[0]! }),
			'base-gather-source:sun',
		],
	};
	/** Twice the roots for one source, said alike by all that says it, and by `but` as it was. */
	const doubled = (look: Writable<Ws6BaseInput>['look'], id: string, but: readonly string[] = []) => {
		const source = look.sources.find(({ sourceId }) => sourceId === id)!;
		for (const entry of [...source.milestones, ...look.milestones[0]!.sources])
			if (entry.sourceId === id && !but.includes('milestones')) {
				entry.cumulativePerReplicate = entry.appendPerReplicate = 8192;
				entry.cumulativeRootsTotal = entry.appendTotal = 65536;
			}
		for (const range of look.milestones[0]!.ranges)
			if (range.sourceId === id && !but.includes('ranges')) range.count = 8192;
		if (!but.includes('targetRoots')) source.targetRoots = 65536;
		if (!but.includes('targetPerReplicate')) source.targetPerReplicate = 8192;
		if (!but.includes('capRoots')) source.capRoots = 65536;
		if (!but.includes('exponent')) source.exponent = 1;
		if (!but.includes('workRoots')) look.workRoots += 32768;
	};
	it.each([
		['the roots of a replicate', ['targetPerReplicate', 'exponent'], 'commitment-replicate-roots:sky'],
		['nothing', [], 'base-roots:sky'],
		['the ranges', ['ranges'], 'commitment-replicate-roots:sky'],
		['the looks', ['milestones'], 'commitment-milestone-roots:sky'],
		['the target', ['targetRoots'], 'commitment-source-roots:sky'],
		['the cap', ['capRoots'], 'commitment-over-cap:sky'],
		['the work', ['workRoots'], 'commitment-work'],
	])('stays sealed for two turns of a source where %s says one', (_, but, issue) => {
		const input = inputOf();
		doubled(input.look, 'sky', but);
		const made = commitWs6Base(input as Ws6BaseInput);
		expect(made.ok || made.issues).toContain(issue);
		expect(made.ok || made.issues).toContain('base-roots:sky');
	});

	it('stays sealed where the look may trace more than is reserved, or has the key of another', () => {
		const over = inputOf();
		over.look.sources[1]!.capRoots = 2 ** 25;
		const capped = commitWs6Base(over as Ws6BaseInput);
		expect(capped.ok || capped.issues).toContain('base-cap:sky');
		const named = inputOf();
		named.look.planKey = planOf([1, 1, 1]).planKey;
		const made = commitWs6Base(named as Ws6BaseInput);
		expect(made.ok || made.issues).toEqual(['plan-key-mismatch']);
	});

	it.each(Object.entries(WRONG))('stays sealed for %s', (_, [harm, issue]) => {
		const input = inputOf();
		harm(input);
		const made = commitWs6Base(input as Ws6BaseInput);
		expect(made.ok).toBe(false);
		expect(made.ok || made.issues).toContain(issue);
	});
});

describe('an extension', () => {
	it.each([
		[[3, 3, 3], { twoLooks: true }],
		[[0, 3, 1], { twoLooks: true }],
		[[5, 2, 0], {}],
	])('completes exactly the roots of the sealed plan: %j', (exponents, looks) => {
		const base = commit();
		const input = extensionInput(exponents, looks);
		expect(verifyWs6PlanForm(input.plan as never).issues).toEqual([]);
		const extension = extend(base, input);
		expect(ws6ExtensionIssues(base, extension)).toEqual([]);
		const roots = (ranges: readonly { sourceId: string; replicateIndex: number; firstOrdinal: number; count: number }[]) =>
			ranges
				.flatMap(({ sourceId, replicateIndex, firstOrdinal, count }) =>
					Array.from({ length: count / 4096 }, (_, k) => `${sourceId}/${replicateIndex}/${firstOrdinal / 4096 + k}`),
				)
				.sort();
		const baseRanges = base.sources.flatMap(({ sourceId }) =>
			Array.from({ length: 8 }, (_, replicateIndex) => ({ sourceId, replicateIndex, firstOrdinal: 0, count: 4096 })),
		);
		expect(roots([...baseRanges, ...extension.ranges])).toEqual(
			roots(input.plan.milestones.flatMap(({ ranges }) => ranges)),
		);
		expect(extension.gather).toEqual([{ sourceId: 'sun', reflected: { first: 4, count: 12 } }]);
		expect(extend(base, input)).toEqual(extension);
	});

	const OTHER: Record<string, [(input: Writable<Ws6ExtensionInput>) => void, string]> = {
		'other aims': [(i) => (i.plan.sources[1]!.aims!.general = 512), 'extension-aims:sky'],
		'aims where the base had none': [
			(i) => (i.plan.sources[0]!.aims = structuredClone(aims()) as never),
			'extension-aims:lamp',
		],
		'another partition': [(i) => i.plan.partitionRefinement!.splitRounds.push(['c2']), 'extension-partition'],
		'another mesh': [(i) => (i.support = 'mesh:3:abc'), 'extension-support'],
		'another stream': [(i) => (i.stream = 'epoch:production-2'), 'extension-stream'],
		'another gather seed': [(i) => (i.gather!.seed = 6), 'extension-gather'],
		'cells that changed hands': [(i) => (i.gather!.ownership = 'other'), 'extension-gather'],
		'another gather scale': [
			(i) => (i.gather!.sources[0]!.population.direct = 256),
			'extension-gather',
		],
		'a source that is gone': [
			(i) => {
				i.plan.sources = i.plan.sources.filter(({ sourceId }) => sourceId !== 'sky');
			},
			'extension-census',
		],
		'a lost replicate': [
			(i) => {
				for (const m of i.plan.milestones) m.ranges = m.ranges.filter((r) => r.replicateIndex < 7);
			},
			'commitment-unequal-replicates:sun',
		],
		'one look instead of two': [
			(i) => (i.plan = structuredClone(planOf([3, 3, 3], { oneLook: true })) as never),
			'extension-other-base-roots',
		],
		'what the base showed': [
			(i) => i.designedFrom.push({ role: 'pilot', name: 'epoch:base-variance' }),
			'extension-design-inputs',
		],
		'a role nobody knows': [
			(i) => i.designedFrom.push({ role: 'observed' as never, name: 'probe-3' }),
			'base-design-input:observed',
		],
		'production roots as pilots': [
			(i) => i.designedFrom.push({ role: 'pilot', name: STREAM }),
			'base-design-reads-production',
		],
	};
	it.each(Object.entries(OTHER))('is refused for %s', (_, [harm, issue]) => {
		const input = extensionInput();
		harm(input);
		const made = extendWs6Base(commit(), input as Ws6ExtensionInput);
		expect(made.ok).toBe(false);
		expect(made.ok || made.issues).toContain(issue);
	});

	type Plan = Writable<Ws6ExtensionInput>['plan'];
	const last = (plan: Plan, id: string) => plan.milestones.at(-1)!.ranges.filter((r) => r.sourceId === id);
	/** Each leaves everything else that is said of the roots as it was. */
	const SAID: Record<string, [(plan: Plan) => void, string]> = {
		'roots of a replicate': [
			(p) => (p.sources[1]!.targetPerReplicate /= 2),
			'commitment-replicate-roots:sky',
		],
		'ranges that stop a turn early': [
			(p) => {
				for (const range of last(p, 'sky')) range.count -= 4096;
			},
			'commitment-replicate-roots:sky',
		],
		'an exponent': [(p) => (p.sources[1]!.exponent = 2), 'extension-roots:sky'],
		'an appended total of the plan': [
			(p) => (p.milestones[1]!.sources[1]!.appendTotal += 4096),
			'commitment-milestone-roots:sky',
		],
		'a cumulative total of the source': [
			(p) => (p.sources[1]!.milestones[1]!.cumulativeRootsTotal += 4096),
			'commitment-milestone-roots:sky',
		],
		'a look that the source lacks': [
			(p) => p.sources[1]!.milestones.pop(),
			'commitment-milestone-roots:sky',
		],
		'the number of a look': [(p) => (p.milestones[1]!.step = 2), 'commitment-milestone-step:1'],
		'a cap past what the base reserved': [
			(p) => (p.sources[1]!.capRoots = 2 ** 25),
			'extension-over-cap:sky',
		],
		'the key of another plan': [
			(p) => (p.planKey = planOf([2, 2, 2]).planKey),
			'plan-key-mismatch',
		],
	};
	it.each(Object.entries(SAID))('is refused where the plan says otherwise by %s', (_, [harm, issue]) => {
		const input = extensionInput();
		harm(input.plan);
		const made = extendWs6Base(commit(), input as Ws6ExtensionInput);
		expect(made.ok || made.issues).toContain(issue);
	});

	it('counts what is traced against the cap, whatever the plan says of it', () => {
		const input = inputOf();
		input.mostRoots = () => 2 ** 17;
		const wide = extensionInput();
		for (const source of wide.plan.sources) {
			source.targetPerReplicate = 2 ** 14;
			source.capRoots = 2 ** 17;
		}
		const made = extendWs6Base(commit(input), wide as Ws6ExtensionInput);
		expect(made.ok || made.issues).toContain('extension-over-cap:sun');
	});

	it('is refused over the cap that the base reserved', () => {
		const input = inputOf();
		input.mostRoots = () => 2 ** 17;
		const made = extendWs6Base(commit(input), extensionInput() as Ws6ExtensionInput);
		expect(made.ok || made.issues).toContain('extension-over-cap:sun');
	});

	/** Ranges as they would be traced; each of these would pass with a key made to fit. */
	const RANGES: Record<string, [(e: Writable<Ws6BaseExtension>) => void, string]> = {
		missing: [(e) => e.ranges.pop(), 'extension-unequal-replicates:sun'],
		repeated: [(e) => e.ranges.push({ ...e.ranges[0]! }), 'extension-range-address:lamp'],
		'overlapping the base': [(e) => (e.ranges[0]!.firstOrdinal = 0), 'extension-range-address:lamp'],
		'after a gap': [(e) => (e.ranges[0]!.firstOrdinal += 4096), 'extension-range-address:lamp'],
		'part of a turn': [(e) => (e.ranges[0]!.count -= 256), 'extension-part-of-a-turn:lamp'],
		'of an unknown source': [(e) => (e.ranges[0]!.sourceId = 'moon'), 'extension-foreign-range:moon'],
		'of a ninth replicate': [(e) => (e.ranges[0]!.replicateIndex = 8), 'extension-foreign-range:lamp'],
	};
	it.each(Object.entries(RANGES))('is refused with a range %s', (_, [harm, issue]) => {
		const base = commit();
		const extension = structuredClone(extend(base)) as Writable<Ws6BaseExtension>;
		harm(extension);
		const issues = ws6ExtensionIssues(base, extension as Ws6BaseExtension);
		expect(issues).toContain(issue);
		expect(issues).toContain('extension-altered');
	});

	it('may be traced in parts, but not in another order', () => {
		const base = commit();
		const extension = structuredClone(
			extend(base, extensionInput([4, 4, 4], {})),
		) as Writable<Ws6BaseExtension>;
		expect(ws6ExtensionIssues(base, extension as Ws6BaseExtension)).toEqual([]);
		extension.ranges.reverse();
		expect(ws6ExtensionIssues(base, extension as Ws6BaseExtension)).toContain(
			'extension-range-address:sun',
		);
	});

	it('belongs to one base, and not to one that was altered', () => {
		const base = commit();
		const extension = extend(base);
		const input = inputOf();
		input.gather!.seed = 6;
		expect(ws6ExtensionIssues(commit(input), extension)).toContain('extension-of-another-base');
		const altered = { ...base, turn: 2048 };
		expect(ws6ExtensionIssues(altered, extension)).toContain('extension-base-altered');
		const whole = inputOf();
		whole.gather!.staged = false;
		expect(extend(commit(whole)).gather).toEqual([]);
	});
});

describe('the estimate of a base and its extension', () => {
	const budget: PathBudget = { stream: STREAM, cycle: PATH_CYCLE, general: 1024, aimed: [1024, 2048] };
	/** Roots of each aim among the first `n`. */
	const launched = (n: number) => {
		const of = [0, 0, 0];
		for (let k = 0; k < n; k++) {
			const aim = pathAim(budget, k);
			if (aim) of[aim.box + 1]!++;
		}
		return of;
	};

	it('keeps the balance denominator after every whole turn, and after nothing less', () => {
		for (const turns of [1, 2, 8])
			expect(launched(turns * PATH_CYCLE).map((n) => n / (turns * PATH_CYCLE))).toEqual(
				pathShares(budget),
			);
		expect(launched(2048).map((n) => n / 2048)).not.toEqual(pathShares(budget));
	});

	/** An estimate by one root: light `f` found by three overlapping techniques. */
	const densities = [(_: number) => 1, (x: number) => (x < 0.5 ? 2 : 0), (x: number) => 2 * x];
	const truth = 1 / 3;
	const mulberry = (seed: number) => () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const sumOf = (random: () => number, from: number, to: number, shares: readonly number[]) => {
		let sum = 0;
		for (let k = from; k < to; k++) {
			const box = pathAim(budget, k)!.box;
			const u = random();
			const x = box < 0 ? u : box === 0 ? u / 2 : Math.sqrt(u);
			sum += x ** 2 / densities.reduce((p, g, i) => p + shares[i]! * g(x), 0);
		}
		return sum;
	};

	it('has the mean of the light, and a wrong denominator does not', () => {
		const of = (shares: readonly number[]) => {
			const random = mulberry(1);
			const turns = Array.from({ length: 48 }, (_, t) => {
				const base = sumOf(random, 0, PATH_CYCLE, shares);
				return (base + sumOf(random, PATH_CYCLE, (t % 2 ? 2 : 4) * PATH_CYCLE, shares)) /
					((t % 2 ? 2 : 4) * PATH_CYCLE);
			});
			const mean = turns.reduce((a, b) => a + b) / turns.length;
			const se = Math.sqrt(
				turns.reduce((a, b) => a + (b - mean) ** 2, 0) / turns.length / (turns.length - 1),
			);
			return Math.abs(mean - truth) / se;
		};
		expect(of(pathShares(budget))).toBeLessThan(4);
		// As if the base had been launched with other aims than it is balanced by.
		expect(of([0.5, 0.25, 0.25])).toBeGreaterThan(10);
	});

	it('is biased once the base decides whether there is more', () => {
		const random = mulberry(2);
		const mean = (chosen: (base: number) => boolean) => {
			let sum = 0;
			const runs = 40000;
			for (let i = 0; i < runs; i++) {
				const base = random();
				sum += chosen(base) ? (base + random() + random() + random()) / 4 : base;
			}
			return (sum / runs - 0.5) / Math.sqrt(1 / 12 / runs);
		};
		const pilot = mulberry(3);
		expect(Math.abs(mean(() => pilot() < 0.5))).toBeLessThan(4);
		expect(Math.abs(mean((base) => base < 0.5))).toBeGreaterThan(20);
	});
});

describe('what a base owes before it is shown', () => {
	const done = () => ({
		roots: Object.fromEntries(IDS.map((id) => [id, new Array<number>(8).fill(4096)])),
		countable: new Set(IDS),
		gathered: {
			sun: { direct: 128, reflected: 4 },
			sky: { direct: 32, reflected: 0 },
		} as Record<string, { direct: number; reflected: number }>,
	});
	it('owes nothing once every source, record and sample is there', () => {
		expect(ws6BaseDebts(commit(), done())).toEqual([]);
	});
	it.each<[string, (d: ReturnType<typeof done>) => void, string]>([
		['a source', (d) => delete d.roots.sky, 'base-owes-roots:sky'],
		['a replicate', (d) => d.roots.sky!.pop(), 'base-owes-roots:sky'],
		['some roots', (d) => (d.roots.sky![7] = 3840), 'base-owes-roots:sky'],
		['the records of a source', (d) => d.countable.delete('lamp'), 'base-owes-records:lamp'],
		['a gathered source', (d) => delete d.gathered.sky, 'base-owes-gather:sky'],
		['direct samples', (d) => (d.gathered.sun!.direct = 32), 'base-owes-gather:sun'],
	])('owes %s', (_, harm, debt) => {
		const own = done();
		harm(own);
		expect(ws6BaseDebts(commit(), own)).toEqual([debt]);
	});
});
