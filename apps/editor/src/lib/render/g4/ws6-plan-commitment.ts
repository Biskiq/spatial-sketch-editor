/**
 * What a plan commits to before anything is traced: each source once, its roots, its cap and the
 * whole work. The ranges are what is traced, so every one of them is held against the commitment.
 *
 * A base can be committed to on its own, before the fine plan is known. It names all that an
 * extension has to share with it, and an extension appends whole turns of roots, and the rest of the
 * gather, that the base had reserved. The production base-first route (`ws6-base-first.ts`,
 * `ws6-caustic-continuation.ts`) commits and extends through this authority.
 */
import { compareCodeUnits, encodeCanonicalTuple, freezeContract } from './contract';
import {
	GATHER_POPULATION_LAW,
	stageGatherPopulation,
	type GatherPopulation,
	type GatherSpan,
	type StagedGatherPopulation,
} from './gather-populations';
import { hashString128 } from './measure-stage';
import { PATH_CYCLE, validPlannedAims, type PlannedAims } from './path-budgets';
import {
	verifyWs6PlanForm,
	type Ws6MilestoneRange,
	type Ws6PartitionRefinement,
	type Ws6ProductionPlan,
} from './ws6-allocation';

/**
 * Where the ranges of a plan, read one by one, are not exactly what it commits to. Each replicate of a
 * source runs from zero without a gap or a repeat, and all of them are of one length at every look:
 * the spread over them is the error of the light. Whatever else says how many roots there are has to say
 * what the ranges do.
 */
export function ws6CommitmentIssues(plan: Ws6ProductionPlan, commitRoots: number): string[] {
	const issues = new Set<string>();
	const { replicateCount } = plan;
	/** Per source, the ordinal at which each replicate goes on. */
	const next = new Map(
		plan.sources.map((source) => [source.sourceId, new Array<number>(replicateCount).fill(0)]),
	);
	if (next.size !== plan.sources.length) issues.add('commitment-source-named-twice');
	for (const [step, milestone] of plan.milestones.entries()) {
		const before = new Map([...next].map(([sourceId, ends]) => [sourceId, ends[0]!]));
		if (milestone.step !== step) issues.add(`commitment-milestone-step:${step}`);
		for (const { sourceId, replicateIndex, firstOrdinal, count } of milestone.ranges) {
			const ends = next.get(sourceId);
			if (!ends) {
				issues.add(`commitment-foreign-range:${sourceId}`);
				continue;
			}
			if (
				!Number.isSafeInteger(replicateIndex) ||
				replicateIndex < 0 ||
				replicateIndex >= replicateCount
			) {
				issues.add(`commitment-replicate-index:${sourceId}`);
				continue;
			}
			if (!Number.isSafeInteger(count) || count <= 0 || count % commitRoots !== 0)
				issues.add(`commitment-range-count:${sourceId}`);
			if (firstOrdinal !== ends[replicateIndex])
				issues.add(`commitment-range-not-contiguous:${sourceId}`);
			ends[replicateIndex] = firstOrdinal + count;
		}
		if (milestone.sources.length !== next.size) issues.add(`commitment-milestone-sources:${step}`);
		for (const [sourceId, ends] of next) {
			if (ends.some((end) => end !== ends[0]))
				issues.add(`commitment-unequal-replicates:${sourceId}`);
			const said = milestone.sources.filter((entry) => entry.sourceId === sourceId);
			const roots = {
				step,
				cumulativePerReplicate: ends[0]!,
				cumulativeRootsTotal: ends[0]! * replicateCount,
				appendPerReplicate: ends[0]! - before.get(sourceId)!,
				appendTotal: (ends[0]! - before.get(sourceId)!) * replicateCount,
			};
			// A source that has all its roots is in no later look of its own.
			const own = plan.sources.find((source) => source.sourceId === sourceId)!.milestones;
			if (roots.appendTotal > 0 ? !own[step] : own[step]) said.length = 0;
			else if (own[step]) said.push(own[step]);
			if (
				said.length !== (own[step] ? 2 : 1) ||
				said.some((entry) =>
					(Object.keys(roots) as (keyof typeof roots)[]).some((key) => entry[key] !== roots[key]),
				)
			)
				issues.add(`commitment-milestone-roots:${sourceId}`);
		}
	}
	let work = 0;
	for (const source of plan.sources) {
		const traced = next.get(source.sourceId)!.reduce((sum, end) => sum + end, 0);
		work += traced;
		if (source.targetPerReplicate * replicateCount !== traced)
			issues.add(`commitment-replicate-roots:${source.sourceId}`);
		if (source.targetRoots !== traced) issues.add(`commitment-source-roots:${source.sourceId}`);
		if (!Number.isSafeInteger(source.capRoots) || traced > source.capRoots)
			issues.add(`commitment-over-cap:${source.sourceId}`);
		if (source.milestones.length > plan.milestones.length)
			issues.add(`commitment-milestone-roots:${source.sourceId}`);
	}
	if (plan.workRoots !== work) issues.add('commitment-work');
	return [...issues];
}

/** Replicates of every base: the spread over them is its error, so a base has all of them. */
export const WS6_BASE_REPLICATES = 8;
/** Roots of each source in each replicate of a base: one whole turn of its aims. */
export const WS6_BASE_TURNS = 1;

const BASE_CONTRACT = 'g4-ws6-base-commitment/v1';
const EXTENSION_CONTRACT = 'g4-ws6-base-extension/v1';
/**
 * How a base and what is appended to it become one estimate. Every root has the same weight whichever
 * look traced it: each replicate adds up its own roots and divides by their number, and the balance
 * weights read the shares of a turn, which whole turns keep. Nothing that was seen sets a weight.
 */
const COMBINATION = 'g4-pooled-whole-turns/v1';
/**
 * What the base owes before it is shown: every source of the census traced in full in every replicate,
 * with records that can still be counted by goals nobody has named yet. What those goals say of the
 * light is no part of it, so a base is provisional whatever its roots saw.
 */
const OBLIGATIONS = 'g4-base-obligations/v1';

/** What a design was chosen from. Nothing else may have a say in what is appended to a base. */
export type Ws6DesignInput = {
	readonly role: 'pilot' | 'budget' | 'design';
	/** The random stream of a pilot; the identity of anything else. */
	readonly name: string;
};

export type Ws6GatherCommitment = {
	/** The rules that settled the populations. */
	readonly law: string;
	readonly seed: number;
	readonly batches: number;
	/** Names the cells and who gathers each: the reverse integral or its samples. */
	readonly ownership: string;
	readonly sources: readonly {
		readonly sourceId: string;
		readonly population: GatherPopulation;
		readonly stages: StagedGatherPopulation;
	}[];
};

export type Ws6BaseCommitment = {
	readonly contract: typeof BASE_CONTRACT;
	/** Names all that follows. */
	readonly baseKey: string;
	/** The base alone as a plan, whose ranges are what is traced. */
	readonly planKey: string;
	readonly replicateCount: number;
	readonly rootsPerReplicate: number;
	/** Slots of a turn: the denominator of every share by which roots are balanced. */
	readonly turn: number;
	/** The random stream of the production, which no pilot may have drawn from. */
	readonly stream: string;
	readonly sources: readonly {
		readonly sourceId: string;
		readonly aims: PlannedAims | null;
		/** Most roots that a replicate may ever have. */
		readonly mostPerReplicate: number;
	}[];
	/** Sources that were admitted but cannot bring light, by proof and not by what a pilot saw. */
	readonly excluded: readonly { readonly sourceId: string; readonly proof: string }[];
	readonly partition: Ws6PartitionRefinement | null;
	/** Names the cells that the light is counted on, and what covers them. */
	readonly support: string;
	readonly gather: Ws6GatherCommitment | null;
	readonly designedFrom: readonly Ws6DesignInput[];
	readonly obligations: typeof OBLIGATIONS;
	readonly combination: typeof COMBINATION;
};

export type Ws6BaseInput = {
	/** The first look alone, as the planner hands it out once the aims and cells are settled. */
	readonly look: Ws6ProductionPlan;
	readonly stream: string;
	/** Every source that was admitted, whatever is known of its light. */
	readonly census: readonly string[];
	readonly excluded?: Ws6BaseCommitment['excluded'];
	readonly mostRoots: (sourceId: string) => number;
	readonly support: string;
	readonly gather: {
		readonly seed: number;
		readonly batches: number;
		readonly ownership: string;
		readonly sources: readonly {
			readonly sourceId: string;
			readonly population: GatherPopulation;
		}[];
		/** Whether the reflected part comes in stages; see `stagedGatherRefusal`. */
		readonly staged: boolean;
	} | null;
	readonly designedFrom: readonly Ws6DesignInput[];
};

export type Ws6BaseExtension = {
	readonly contract: typeof EXTENSION_CONTRACT;
	readonly extensionKey: string;
	/** The base that this continues, and no other. */
	readonly baseKey: string;
	/** The whole plan, base included, and the goals that it names. */
	readonly planKey: string;
	readonly targets: string | null;
	/** What is traced beside the base: of each source and replicate one run of whole turns after it. */
	readonly ranges: readonly Ws6MilestoneRange[];
	readonly gather: readonly { readonly sourceId: string; readonly reflected: GatherSpan }[];
	readonly designedFrom: readonly Ws6DesignInput[];
	readonly combination: typeof COMBINATION;
};

type Committed<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly issues: string[] };

const same = (a: unknown, b: unknown): boolean =>
	encodeCanonicalTuple([a ?? null]) === encodeCanonicalTuple([b ?? null]);
const byName = <T extends { readonly sourceId: string }>(own: readonly T[]): T[] =>
	[...own].sort((a, b) => compareCodeUnits(a.sourceId, b.sourceId));
const inputsInOrder = (own: readonly Ws6DesignInput[]): Ws6DesignInput[] =>
	own
		.map(({ role, name }) => ({ role, name }))
		.sort((a, b) => compareCodeUnits(`${a.role}\n${a.name}`, `${b.role}\n${b.name}`));
/** A name over everything else that a commitment says. */
const keyOf = (own: object, key: string): string =>
	hashString128(
		encodeCanonicalTuple([
			Object.entries(own)
				.filter(([name]) => name !== key)
				.sort(([a], [b]) => compareCodeUnits(a, b)),
		]),
	);
const stagesOf = (population: GatherPopulation, staged: boolean): StagedGatherPopulation =>
	staged
		? stageGatherPopulation(population)
		: // One stage: the whole of it is the first part.
			stageGatherPopulation(population, 1);

/** Whether the inputs of a design are ones that no production root can have had a part in. */
function designIssues(inputs: readonly Ws6DesignInput[], stream: string): string[] {
	const issues: string[] = [];
	const seen = new Set<string>();
	for (const { role, name } of inputs) {
		if (role !== 'pilot' && role !== 'budget' && role !== 'design')
			issues.push(`base-design-input:${String(role)}`);
		if (name === stream) issues.push('base-design-reads-production');
		if (!name || seen.has(`${role}\n${name}`)) issues.push(`base-design-input-name:${name}`);
		seen.add(`${role}\n${name}`);
	}
	if (!inputs.some(({ role }) => role === 'pilot')) issues.push('base-design-without-pilots');
	return issues;
}

/**
 * Commits a base before the fine plan exists. Issues mean that this World keeps the sealed route, where
 * the whole plan stands before the first root.
 */
export function commitWs6Base(input: Ws6BaseInput): Committed<{ base: Ws6BaseCommitment }> {
	const { look, gather } = input;
	const rootsPerReplicate = WS6_BASE_TURNS * PATH_CYCLE;
	const issues = new Set([
		...verifyWs6PlanForm(look).issues,
		...ws6CommitmentIssues(look, rootsPerReplicate),
	]);
	if (look.replicateCount !== WS6_BASE_REPLICATES) issues.add('base-replicates');
	if (look.milestones.length !== 1) issues.add('base-not-one-look');
	if (look.terminalTargets) issues.add('base-names-goals');
	if (!input.stream) issues.add('base-stream');
	if (!input.support) issues.add('base-support');
	for (const found of designIssues(input.designedFrom, input.stream)) issues.add(found);

	const excluded = byName(input.excluded ?? []);
	const counted = [
		...look.sources.map(({ sourceId }) => sourceId),
		...excluded.map((e) => e.sourceId),
	];
	if (new Set(counted).size !== counted.length) issues.add('base-source-counted-twice');
	if (!same([...counted].sort(compareCodeUnits), [...new Set(input.census)].sort(compareCodeUnits)))
		issues.add('base-census');
	for (const { sourceId, proof } of excluded)
		if (!proof) issues.add(`base-zero-unproven:${sourceId}`);
	// What the pilots did not see may still be there.
	if (look.deterministicZeroSources.length > 0) issues.add('base-zero-by-pilot');

	const traced = look.milestones.flatMap(({ ranges }) => ranges);
	const sources = look.sources.map(({ sourceId, exponent, targetPerReplicate, capRoots, aims }) => {
		const reserved = input.mostRoots(sourceId);
		const most = reserved / WS6_BASE_REPLICATES;
		// What is traced decides, and what the look says of it has to be the same.
		if (
			!same(
				traced.filter((range) => range.sourceId === sourceId).map(rangeOf),
				baseRangesOf(sourceId, WS6_BASE_REPLICATES, rootsPerReplicate),
			) ||
			targetPerReplicate !== rootsPerReplicate ||
			exponent !== 0
		)
			issues.add(`base-roots:${sourceId}`);
		if (!Number.isSafeInteger(most) || most < rootsPerReplicate || capRoots > reserved)
			issues.add(`base-cap:${sourceId}`);
		if (aims && (!validPlannedAims(aims) || aims.stream !== input.stream))
			issues.add(`base-aims:${sourceId}`);
		return { sourceId, aims: aims ?? null, mostPerReplicate: most };
	});
	if (gather) {
		if (gather.batches !== WS6_BASE_REPLICATES) issues.add('base-gather-batches');
		if (!gather.ownership) issues.add('base-gather-ownership');
		const seen = new Set<string>();
		for (const { sourceId, population } of gather.sources) {
			if (seen.has(sourceId) || !input.census.includes(sourceId))
				issues.add(`base-gather-source:${sourceId}`);
			seen.add(sourceId);
			const { direct, reflected } = population;
			if (
				!(
					Number.isSafeInteger(direct) &&
					direct > 0 &&
					Number.isSafeInteger(reflected) &&
					reflected >= 0
				)
			)
				issues.add(`base-gather-population:${sourceId}`);
		}
	}
	if (issues.size > 0) return { ok: false, issues: [...issues] };
	const said: Omit<Ws6BaseCommitment, 'baseKey'> = {
		contract: BASE_CONTRACT,
		planKey: look.planKey,
		replicateCount: WS6_BASE_REPLICATES,
		rootsPerReplicate,
		turn: PATH_CYCLE,
		stream: input.stream,
		sources,
		excluded,
		partition: look.partitionRefinement ?? null,
		support: input.support,
		gather: gather && {
			law: GATHER_POPULATION_LAW,
			seed: gather.seed,
			batches: gather.batches,
			ownership: gather.ownership,
			sources: byName(gather.sources).map(({ sourceId, population }) => ({
				sourceId,
				population,
				stages: stagesOf(population, gather.staged),
			})),
		},
		designedFrom: inputsInOrder(input.designedFrom),
		obligations: OBLIGATIONS,
		combination: COMBINATION,
	};
	return { ok: true, base: freezeContract({ ...said, baseKey: keyOf(said, 'baseKey') }) };
}

/** What the fine plan says that the base already settled. All of it has to be the same. */
export type Ws6ExtensionInput = {
	/** The whole plan: its first look is the base, and the rest is what it appends. */
	readonly plan: Ws6ProductionPlan;
	readonly stream: string;
	readonly support: string;
	readonly gather:
		| (Pick<Ws6GatherCommitment, 'law' | 'seed' | 'batches' | 'ownership'> & {
				readonly sources: readonly {
					readonly sourceId: string;
					readonly population: GatherPopulation;
				}[];
		  })
		| null;
	readonly designedFrom: readonly Ws6DesignInput[];
};

/** Where a whole plan is not this base and whole turns after it. */
function planIssues(base: Ws6BaseCommitment, plan: Ws6ProductionPlan): string[] {
	const issues = [...verifyWs6PlanForm(plan).issues, ...ws6CommitmentIssues(plan, base.turn)];
	if (plan.replicateCount !== base.replicateCount) issues.push('extension-replicates');
	if (!same(plan.partitionRefinement, base.partition)) issues.push('extension-partition');
	const ids = (own: readonly { readonly sourceId: string }[]) =>
		own.map(({ sourceId }) => sourceId);
	if (!same(ids(plan.sources), ids(base.sources))) issues.push('extension-census');
	for (const { sourceId, aims, mostPerReplicate } of base.sources) {
		const own = plan.sources.find((source) => source.sourceId === sourceId);
		if (!own) continue;
		if (!same(own.aims, aims)) issues.push(`extension-aims:${sourceId}`);
		// Both what it traces and what it says that it may trace: the base reserved no more.
		const roots = plan.milestones
			.flatMap(({ ranges }) => ranges)
			.filter((range) => range.sourceId === sourceId)
			.reduce((sum, { count }) => sum + count, 0);
		const most = mostPerReplicate * base.replicateCount;
		if (!(roots <= most && own.capRoots <= most)) issues.push(`extension-over-cap:${sourceId}`);
		if (roots !== base.rootsPerReplicate * base.replicateCount * 2 ** own.exponent)
			issues.push(`extension-roots:${sourceId}`);
	}
	const first = plan.milestones[0]?.ranges ?? [];
	const owed = base.sources.flatMap(({ sourceId }) =>
		baseRangesOf(sourceId, base.replicateCount, base.rootsPerReplicate),
	);
	if (!same(first.map(rangeOf), owed)) issues.push('extension-other-base-roots');
	return issues;
}
const rangeOf = ({ sourceId, replicateIndex, firstOrdinal, count }: Ws6MilestoneRange) => [
	sourceId,
	replicateIndex,
	firstOrdinal,
	count,
];
/** All that a base traces of a source: in each replicate one run from zero. */
const baseRangesOf = (sourceId: string, replicates: number, count: number) =>
	Array.from({ length: replicates }, (_, replicateIndex) =>
		rangeOf({ sourceId, replicateIndex, firstOrdinal: 0, count }),
	);

/**
 * What a whole plan appends to a base. It is given nothing of what the base saw, and refuses a plan
 * that was designed from anything but what the base had already named.
 */
export function extendWs6Base(
	base: Ws6BaseCommitment,
	{ plan, stream, support, gather, designedFrom }: Ws6ExtensionInput,
): Committed<{ extension: Ws6BaseExtension }> {
	const issues = new Set(planIssues(base, plan));
	if (base.contract !== BASE_CONTRACT || keyOf(base, 'baseKey') !== base.baseKey)
		issues.add('extension-base-altered');
	if (stream !== base.stream) issues.add('extension-stream');
	if (support !== base.support) issues.add('extension-support');
	for (const found of designIssues(designedFrom, base.stream)) issues.add(found);
	if (!same(inputsInOrder(designedFrom), base.designedFrom)) issues.add('extension-design-inputs');
	const gathered = (own: Ws6ExtensionInput['gather']) =>
		own && {
			law: own.law,
			seed: own.seed,
			batches: own.batches,
			ownership: own.ownership,
			sources: byName(own.sources).map(({ sourceId, population }) => ({ sourceId, population })),
		};
	if (!same(gathered(gather), gathered(base.gather))) issues.add('extension-gather');
	if (issues.size > 0) return { ok: false, issues: [...issues] };
	const said: Omit<Ws6BaseExtension, 'extensionKey'> = {
		contract: EXTENSION_CONTRACT,
		baseKey: base.baseKey,
		planKey: plan.planKey,
		targets: plan.terminalTargets?.digest ?? null,
		ranges: plan.milestones.slice(1).flatMap(({ ranges }) => ranges),
		gather: gatherLeft(base),
		designedFrom: base.designedFrom,
		combination: COMBINATION,
	};
	return {
		ok: true,
		extension: freezeContract({ ...said, extensionKey: keyOf(said, 'extensionKey') }),
	};
}

/** What the gather of a base leaves: the rest of every population that it took a part of. */
const gatherLeft = (base: Ws6BaseCommitment): Ws6BaseExtension['gather'] =>
	(base.gather?.sources ?? []).flatMap(({ sourceId, stages }) =>
		stages.reflected?.extension ? [{ sourceId, reflected: stages.reflected.extension }] : [],
	);

/**
 * Where an extension, as it is about to be traced, is not what may follow its base. Its ranges may come
 * in several parts, each replicate going on from the last; none may lack, repeat or skip a turn.
 */
export function ws6ExtensionIssues(base: Ws6BaseCommitment, extension: Ws6BaseExtension): string[] {
	const issues = new Set<string>();
	if (base.contract !== BASE_CONTRACT || keyOf(base, 'baseKey') !== base.baseKey)
		issues.add('extension-base-altered');
	if (
		extension.contract !== EXTENSION_CONTRACT ||
		keyOf(extension, 'extensionKey') !== extension.extensionKey
	)
		issues.add('extension-altered');
	if (extension.baseKey !== base.baseKey) issues.add('extension-of-another-base');
	if (extension.combination !== base.combination) issues.add('extension-combination');
	if (!same(extension.designedFrom, base.designedFrom)) issues.add('extension-design-inputs');
	if (!same(extension.gather, gatherLeft(base))) issues.add('extension-gather');
	const next = new Map(
		base.sources.map(({ sourceId }) => [
			sourceId,
			new Array<number>(base.replicateCount).fill(base.rootsPerReplicate),
		]),
	);
	for (const { sourceId, replicateIndex, firstOrdinal, count } of extension.ranges) {
		const ends = next.get(sourceId);
		if (!ends || !(replicateIndex in ends)) {
			issues.add(`extension-foreign-range:${sourceId}`);
			continue;
		}
		if (firstOrdinal !== ends[replicateIndex]) issues.add(`extension-range-address:${sourceId}`);
		// A part of a turn would leave shares that the balance weights do not know of.
		if (!Number.isSafeInteger(count) || count <= 0 || count % base.turn !== 0)
			issues.add(`extension-part-of-a-turn:${sourceId}`);
		ends[replicateIndex] = firstOrdinal + count;
	}
	for (const { sourceId, mostPerReplicate } of base.sources) {
		const ends = next.get(sourceId)!;
		if (ends.some((end) => end !== ends[0])) issues.add(`extension-unequal-replicates:${sourceId}`);
		if (ends.some((end) => end > mostPerReplicate)) issues.add(`extension-over-cap:${sourceId}`);
	}
	return [...issues];
}

/** What was done of a base by the time that it is to be shown. */
export type Ws6BaseWork = {
	/** Roots of each replicate that are in the light, by source. */
	readonly roots: Readonly<Record<string, readonly number[]>>;
	/** Sources whose roots can all still be counted by goals, or are counted already. */
	readonly countable: ReadonlySet<string>;
	/** Samples of a batch that are in the gathered light, by source. */
	readonly gathered: Readonly<Record<string, GatherPopulation>>;
};

/**
 * What a base still owes; nobody shows it before this is empty. It reads how much was done and never
 * what was seen. A base that owes nothing is complete, not converged: it stays provisional.
 */
export function ws6BaseDebts(base: Ws6BaseCommitment, done: Ws6BaseWork): string[] {
	const debts: string[] = [];
	for (const { sourceId } of base.sources) {
		const roots = done.roots[sourceId] ?? [];
		if (roots.length !== base.replicateCount || roots.some((n) => n !== base.rootsPerReplicate))
			debts.push(`base-owes-roots:${sourceId}`);
		if (!done.countable.has(sourceId)) debts.push(`base-owes-records:${sourceId}`);
	}
	for (const { sourceId, stages } of base.gather?.sources ?? []) {
		const own = done.gathered[sourceId];
		if (
			own?.direct !== stages.direct.base.count ||
			own.reflected !== (stages.reflected?.base.count ?? 0)
		)
			debts.push(`base-owes-gather:${sourceId}`);
	}
	return debts;
}
