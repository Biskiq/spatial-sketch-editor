/**
 * G4 · checked simultaneous memory admission across CPU and GPU domains.
 *
 * Sums physical live intervals across ordered phase timelines including idle
 * retained entries (regardless of `phase.active`), staging, transfer sources
 * and destinations, prior generations, incumbent work, scratch and headroom.
 */
import {
	freezeContract,
	safeMul,
	safeSum,
	type SafeArithmeticResult,
	type ValidationIssue,
} from './contract';
import {
	readAllocationPlan,
	sharedAllocationIdentity,
	validateAllocationPlan,
	validateSharedFramePlans,
} from './allocation-validation';

export {
	readAllocationPlan,
	safeMul,
	safeSum,
	sharedAllocationIdentity,
	validateAllocationPlan,
	type SafeArithmeticResult,
};

export type AllocationDomain = 'cpu' | 'gpu';

export type AllocationCategory =
	| 'incumbent'
	| 'domain-support'
	| 'sampling-plan'
	| 'staged-roots'
	| 'committed-measure'
	| 'retained-generation'
	| 'scratch'
	| 'transfer';

export type AllocationKind = 'shared' | 'independent' | 'transfer';
export type GenerationState = 'current' | 'incoming' | 'retained';

export type AllocationEntry = {
	readonly id: string;
	readonly domain: AllocationDomain;
	readonly category: AllocationCategory;
	readonly kind: AllocationKind;
	readonly bytes: number;
	readonly sharedKey?: string;
	readonly transferOf?: string;
	readonly generationKey: string;
	readonly generationState: GenerationState;
	readonly provenance: string;
	readonly live: boolean;
};

export type AllocationPhase = {
	readonly name: string;
	readonly active: boolean;
	readonly entryIds: readonly string[];
};

export type AllocationCeilings = Readonly<Record<AllocationDomain, number>>;

export type AllocationPlan = {
	readonly planVersion: 2;
	readonly planId: string;
	readonly phases: readonly AllocationPhase[];
	readonly entries: readonly AllocationEntry[];
	readonly ceilings: AllocationCeilings;
	readonly headroomBytes: number;
	readonly sharedHeadroomOwner: string;
	readonly streaming: boolean;
};

export type AllocationBreakdown = {
	readonly sharedBytes: number;
	readonly independentBytes: number;
	readonly transferBytes: number;
	readonly retainedBytes: number;
};

export type AllocationRefusal = {
	readonly ok: false;
	readonly domain: AllocationDomain;
	readonly phase: string;
	readonly category: AllocationCategory;
	readonly requiredBytes: number;
	readonly availableBytes: number;
	readonly offendingEntryId: string;
	readonly offendingPlanId: string;
	readonly reason: string;
};

export type AllocationPhaseSummary = {
	readonly name: string;
	readonly active: boolean;
	readonly totals: Readonly<Record<AllocationDomain, number>>;
	readonly breakdown: Readonly<Record<AllocationDomain, AllocationBreakdown>>;
};

export type AllocationFrameSummary = {
	readonly ok: true;
	readonly peakBytes: Readonly<Record<AllocationDomain, number>>;
	readonly ceilings: AllocationCeilings;
	readonly breakdown: Readonly<Record<AllocationDomain, AllocationBreakdown>>;
	readonly phases: readonly AllocationPhaseSummary[];
	readonly planIds: readonly string[];
	readonly conservativeOverlapUsed: boolean;
};

export type AllocationFrameResult = AllocationFrameSummary | AllocationRefusal;

export type SimultaneousAdmissionOptions = {
	readonly policyCeilings?: AllocationCeilings;
	readonly incompatibleTimelines?: 'refuse' | 'conservative-overlap';
};

type ChargeAccumulator = {
	totals: Record<AllocationDomain, number>;
	breakdown: Record<
		AllocationDomain,
		{ sharedBytes: number; independentBytes: number; transferBytes: number; retainedBytes: number }
	>;
	unsafe: Record<AllocationDomain, boolean>;
};

function emptyBreakdown(): AllocationBreakdown {
	return { sharedBytes: 0, independentBytes: 0, transferBytes: 0, retainedBytes: 0 };
}

function addEntryCharge(acc: ChargeAccumulator, entry: AllocationEntry): void {
	const d = entry.domain;
	const next = acc.totals[d] + entry.bytes;
	if (!Number.isSafeInteger(next)) {
		acc.unsafe[d] = true;
		acc.totals[d] = Number.MAX_SAFE_INTEGER;
		return;
	}
	acc.totals[d] = next;
	const b = acc.breakdown[d];
	if (entry.kind === 'shared') b.sharedBytes += entry.bytes;
	else if (entry.kind === 'transfer') b.transferBytes += entry.bytes;
	else b.independentBytes += entry.bytes;
	if (entry.generationState === 'retained') b.retainedBytes += entry.bytes;
}

function invalidRefusal(issues: readonly ValidationIssue[]): AllocationRefusal {
	return freezeContract({
		ok: false,
		domain: 'cpu',
		phase: 'invalid-frame',
		category: 'incumbent',
		requiredBytes: 0,
		availableBytes: 0,
		offendingEntryId: '-',
		offendingPlanId: '-',
		reason: issues.map((entry) => `${entry.path}:${entry.code}`).join('; '),
	});
}

function computeEffectiveCeilings(
	plans: readonly AllocationPlan[],
	policyCeilings?: AllocationCeilings,
): AllocationCeilings {
	const headroom = plans[0]!.headroomBytes;
	const minCpu = Math.min(
		...plans.map((p) => p.ceilings.cpu),
		...(policyCeilings ? [policyCeilings.cpu] : []),
	);
	const minGpu = Math.min(
		...plans.map((p) => p.ceilings.gpu),
		...(policyCeilings ? [policyCeilings.gpu] : []),
	);
	return {
		cpu: Math.max(0, minCpu - headroom),
		gpu: Math.max(0, minGpu - headroom),
	};
}

function evaluateChargeGroup(
	phaseName: string,
	active: boolean,
	entriesWithPlan: readonly { readonly planId: string; readonly entry: AllocationEntry }[],
	ceilings: AllocationCeilings,
): { readonly ok: true; readonly summary: AllocationPhaseSummary } | AllocationRefusal {
	const acc: ChargeAccumulator = {
		totals: { cpu: 0, gpu: 0 },
		breakdown: { cpu: { ...emptyBreakdown() }, gpu: { ...emptyBreakdown() } },
		unsafe: { cpu: false, gpu: false },
	};
	const sharedSeen = new Set<string>();
	const running: Record<AllocationDomain, number> = { cpu: 0, gpu: 0 };
	const firstOffender: Partial<
		Record<AllocationDomain, { planId: string; entry: AllocationEntry }>
	> = {};

	for (const item of entriesWithPlan) {
		const { entry } = item;
		if (!entry.live) continue;
		if (entry.kind === 'shared') {
			const key = sharedAllocationIdentity(entry.domain, entry.sharedKey, entry.generationKey);
			if (sharedSeen.has(key)) continue;
			sharedSeen.add(key);
		}
		addEntryCharge(acc, entry);
		running[entry.domain] += entry.bytes;
		if (!firstOffender[entry.domain] && running[entry.domain] > ceilings[entry.domain])
			firstOffender[entry.domain] = item;
	}
	for (const domain of ['cpu', 'gpu'] as const) {
		if (acc.unsafe[domain] || !Number.isSafeInteger(acc.totals[domain]))
			return freezeContract({
				ok: false,
				domain,
				phase: phaseName,
				category: 'incumbent',
				requiredBytes: acc.totals[domain],
				availableBytes: ceilings[domain],
				offendingEntryId: '-',
				offendingPlanId: '-',
				reason: 'Checked allocation arithmetic exceeded safe integer range.',
			});
		if (acc.totals[domain] > ceilings[domain]) {
			const offender = firstOffender[domain];
			return freezeContract({
				ok: false,
				domain,
				phase: phaseName,
				category: offender?.entry.category ?? 'incumbent',
				requiredBytes: acc.totals[domain],
				availableBytes: ceilings[domain],
				offendingEntryId: offender?.entry.id ?? '-',
				offendingPlanId: offender?.planId ?? '-',
				reason: `${phaseName} requires ${acc.totals[domain]} bytes in ${domain}, exceeding available ${ceilings[domain]} bytes after headroom.`,
			});
		}
	}
	return {
		ok: true,
		summary: {
			name: phaseName,
			active,
			totals: { ...acc.totals },
			breakdown: { cpu: { ...acc.breakdown.cpu }, gpu: { ...acc.breakdown.gpu } },
		},
	};
}

export function admitSimultaneousAllocation(
	plans: readonly AllocationPlan[],
	options: SimultaneousAdmissionOptions = {},
): AllocationFrameResult {
	const allowIncomparable = options.incompatibleTimelines === 'conservative-overlap';
	const { issues, timelinesMatch } = validateSharedFramePlans(plans, allowIncomparable);
	if (issues.length) return invalidRefusal(issues);
	const ceilings = computeEffectiveCeilings(plans, options.policyCeilings);

	if (!timelinesMatch && allowIncomparable) {
		const allLive: { planId: string; entry: AllocationEntry }[] = [];
		for (const plan of plans)
			for (const entry of plan.entries)
				if (entry.live) allLive.push({ planId: plan.planId, entry });
		const evaluated = evaluateChargeGroup('conservative-overlap', true, allLive, ceilings);
		if (!evaluated.ok) return evaluated;
		return freezeContract({
			ok: true,
			peakBytes: evaluated.summary.totals,
			ceilings,
			breakdown: evaluated.summary.breakdown,
			phases: [evaluated.summary],
			planIds: plans.map((p) => p.planId),
			conservativeOverlapUsed: true,
		});
	}

	const phaseCount = plans[0]!.phases.length;
	const summaries: AllocationPhaseSummary[] = [];
	const peakBytes: Record<AllocationDomain, number> = { cpu: 0, gpu: 0 };
	const peakBreakdown: Record<AllocationDomain, AllocationBreakdown> = {
		cpu: emptyBreakdown(),
		gpu: emptyBreakdown(),
	};
	for (let pIdx = 0; pIdx < phaseCount; pIdx++) {
		const name = plans[0]!.phases[pIdx]!.name;
		const active = plans.some((p) => p.phases[pIdx]!.active);
		const phaseEntries: { planId: string; entry: AllocationEntry }[] = [];
		for (const plan of plans) {
			const byId = new Map(plan.entries.map((entry) => [entry.id, entry]));
			for (const id of plan.phases[pIdx]!.entryIds) {
				const entry = byId.get(id);
				if (entry) phaseEntries.push({ planId: plan.planId, entry });
			}
		}
		const evaluated = evaluateChargeGroup(name, active, phaseEntries, ceilings);
		if (!evaluated.ok) return evaluated;
		summaries.push(evaluated.summary);
		for (const domain of ['cpu', 'gpu'] as const) {
			if (evaluated.summary.totals[domain] > peakBytes[domain]) {
				peakBytes[domain] = evaluated.summary.totals[domain];
				peakBreakdown[domain] = { ...evaluated.summary.breakdown[domain] };
			}
		}
	}
	return freezeContract({
		ok: true,
		peakBytes,
		ceilings,
		breakdown: peakBreakdown,
		phases: summaries,
		planIds: plans.map((p) => p.planId),
		conservativeOverlapUsed: false,
	});
}

export function evaluateAllocationPlan(
	plan: AllocationPlan,
	options: SimultaneousAdmissionOptions = {},
): AllocationFrameResult {
	return admitSimultaneousAllocation([plan], options);
}
