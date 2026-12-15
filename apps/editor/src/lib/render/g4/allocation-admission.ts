/**
 * G4 · simultaneous allocation admission and illustrative fixture constants.
 */
import type { ValidationIssue } from './contract';
import {
	emptyBreakdown,
	effectiveCeiling,
	sharedAllocationIdentity,
	type AllocationBreakdown,
	type AllocationDomain,
	type AllocationEntry,
	type AllocationFrameResult,
	type AllocationFrameSummary,
	type AllocationPhaseSummary,
	type AllocationPlan,
	type AllocationPlanResult,
	type AllocationRefusal,
} from './allocation-types';
import { validateSharedHeadroom } from './allocation-validation';

function invalidRefusal(issues: readonly ValidationIssue[]): AllocationRefusal {
	return {
		ok: false,
		domain: 'cpu',
		phase: 'invalid-frame',
		category: 'ordinary',
		requiredBytes: 0,
		availableBytes: 0,
		offendingEntryId: '-',
		offendingPlanId: '-',
		reason: issues.map((entry) => `${entry.path}:${entry.code}`).join('; '),
	};
}

type ChargeOffender = {
	readonly entry: AllocationEntry;
	readonly planId: string;
};

type PhaseAccumulator = {
	readonly totals: Record<AllocationDomain, number>;
	readonly breakdown: Record<AllocationDomain, AllocationBreakdown>;
	readonly unsafe: Record<AllocationDomain, boolean>;
};

function addCharge(acc: PhaseAccumulator, domain: AllocationDomain, entry: AllocationEntry): void {
	const bytes = entry.bytes;
	acc.totals[domain] += bytes;
	if (!Number.isSafeInteger(acc.totals[domain])) acc.unsafe[domain] = true;
	const breakdown = acc.breakdown[domain] as {
		sharedBytes: number;
		independentBytes: number;
		transferBytes: number;
		retainedBytes: number;
	};
	if (entry.kind === 'shared') breakdown.sharedBytes += bytes;
	else if (entry.kind === 'transfer') breakdown.transferBytes += bytes;
	else breakdown.independentBytes += bytes;
	if (entry.generationState === 'retained') breakdown.retainedBytes += bytes;
}

function collectPhaseCharges(
	plans: readonly AllocationPlan[],
	index: number,
	acc: PhaseAccumulator,
): void {
	const sharedSeen = new Set<string>();
	for (const plan of plans) {
		const phase = plan.phases[index]!;
		if (!phase.active) continue;
		const byId = new Map(plan.entries.map((entry) => [entry.id, entry]));
		for (const entryId of phase.entryIds) {
			const entry = byId.get(entryId)!;
			if (!entry.live) continue;
			if (entry.kind === 'shared') {
				const key = sharedAllocationIdentity(entry.domain, entry.sharedKey, entry.generationKey);
				if (sharedSeen.has(key)) continue;
				sharedSeen.add(key);
			}
			addCharge(acc, entry.domain, entry);
		}
	}
}

/**
 * Admit a frame of overlapping plans together. All plans must share headroom
 * ownership and ordered phase timelines; each phase charges unique shared
 * allocations once, independent allocations per occurrence, live transfers
 * alongside their source, and retained live entries.
 */
export function admitSimultaneousAllocation(
	plans: readonly AllocationPlan[],
): AllocationFrameResult {
	const issues = validateSharedHeadroom(plans);
	if (issues.length) return invalidRefusal(issues);
	const ceilings = {
		cpu: Math.min(
			...plans.map((plan) => plan.ceilings.cpu),
			effectiveCeiling('cpu', plans[0]!.headroomBytes),
		),
		gpu: Math.min(
			...plans.map((plan) => plan.ceilings.gpu),
			effectiveCeiling('gpu', plans[0]!.headroomBytes),
		),
	};
	const phaseNames = plans[0]!.phases.map((phase) => phase.name);
	const phaseSummaries: AllocationPhaseSummary[] = [];
	const framePeak: Record<AllocationDomain, number> = { cpu: 0, gpu: 0 };
	const peakBreakdown: Record<AllocationDomain, AllocationBreakdown> = {
		cpu: emptyBreakdown(),
		gpu: emptyBreakdown(),
	};
	for (let phaseIndex = 0; phaseIndex < phaseNames.length; phaseIndex++) {
		const name = phaseNames[phaseIndex]!;
		const active = plans.some((plan) => plan.phases[phaseIndex]!.active);
		const acc: PhaseAccumulator = {
			totals: { cpu: 0, gpu: 0 },
			breakdown: { cpu: emptyBreakdown(), gpu: emptyBreakdown() },
			unsafe: { cpu: false, gpu: false },
		};
		collectPhaseCharges(plans, phaseIndex, acc);
		for (const domain of ['cpu', 'gpu'] as const) {
			const total = acc.totals[domain];
			if (acc.unsafe[domain] || !Number.isSafeInteger(total))
				return {
					ok: false,
					domain,
					phase: name,
					category: 'ordinary',
					requiredBytes: total,
					availableBytes: ceilings[domain],
					offendingEntryId: '-',
					offendingPlanId: '-',
					reason: 'checked allocation arithmetic exceeded safe integer range.',
				};
			const offender = findOffender(plans, phaseIndex, domain, total, ceilings[domain]);
			if (total > ceilings[domain]) {
				return {
					ok: false,
					domain,
					phase: name,
					category: offender?.entry.category ?? 'ordinary',
					requiredBytes: total,
					availableBytes: ceilings[domain],
					offendingEntryId: offender?.entry.id ?? '-',
					offendingPlanId: offender?.planId ?? '-',
					reason: `${name} needs ${total} bytes in ${domain} across ${plans.length} overlapping plan(s), but ${ceilings[domain]} bytes are available after shared headroom.`,
				};
			}
			if (total > framePeak[domain]) {
				framePeak[domain] = total;
				peakBreakdown[domain] = { ...acc.breakdown[domain] };
			}
		}
		phaseSummaries.push({
			name,
			active,
			totals: { ...acc.totals },
			breakdown: {
				cpu: { ...acc.breakdown.cpu },
				gpu: { ...acc.breakdown.gpu },
			},
		});
	}
	return {
		ok: true,
		framePeakBytes: framePeak,
		peakBytes: framePeak,
		ceilings,
		breakdown: peakBreakdown,
		phases: phaseSummaries,
		planIds: plans.map((plan) => plan.planId),
	};
}

function findOffender(
	plans: readonly AllocationPlan[],
	phaseIndex: number,
	domain: AllocationDomain,
	total: number,
	ceiling: number,
): ChargeOffender | null {
	if (total <= ceiling) return null;
	const sharedSeen = new Set<string>();
	let running = 0;
	let last: ChargeOffender | null = null;
	for (const plan of plans) {
		const phase = plan.phases[phaseIndex]!;
		if (!phase.active) continue;
		const byId = new Map(plan.entries.map((entry) => [entry.id, entry]));
		for (const entryId of phase.entryIds) {
			const entry = byId.get(entryId)!;
			if (!entry.live || entry.domain !== domain) continue;
			if (entry.kind === 'shared') {
				const key = sharedAllocationIdentity(entry.domain, entry.sharedKey, entry.generationKey);
				if (sharedSeen.has(key)) continue;
				sharedSeen.add(key);
			}
			running += entry.bytes;
			last = { entry, planId: plan.planId };
			if (running > ceiling) return last;
		}
	}
	return last;
}

/** Evaluate a single plan through the simultaneous frame admission contract. */
export function evaluateAllocationPlan(plan: AllocationPlan): AllocationPlanResult {
	const frame: AllocationFrameSummary | AllocationRefusal = admitSimultaneousAllocation([plan]);
	if (!frame.ok) return frame;
	return {
		ok: true,
		peakBytes: frame.framePeakBytes,
		ceilings: frame.ceilings,
		phase: plan.phases[plan.phases.length - 1]!.name,
		breakdown: frame.breakdown,
		planId: plan.planId,
	};
}

/** Build the repeated illustrative fixture plan from explicit bytes (no hidden assumptions). */
export const ALLOCATION_FIXTURE_CONSTANTS = {
	label: 'illustrative-planning-assumptions-not-hardware-measurements',
	cells: 32768,
	replicates: 8,
	moments: 12,
	roots: 2 ** 20,
	bytesPerBlock: 80,
	bytesPerRetainedScore: 12,
	bytesPerResponse: 512,
	bytesPerOperatorEntry: 4096,
	sharedHeadroomBytes: 0,
} as const;
