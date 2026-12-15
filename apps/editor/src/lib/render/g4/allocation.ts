/**
 * G4 · allocation contracts, checked arithmetic and ceiling policy.
 *
 * Memory is charged before allocation and is refused explicitly when the
 * planned peak would exceed the applicable ceiling. Plans distinguish
 * incumbent bytes from new components, shared headroom between CPU/GPU
 * budgets, categories, ownership and provenance, and the phase/category that
 * caused a refusal. The fixture cell/root counts in the tests are illustrative
 * planning assumptions, not hardware measurements.
 *
 * Ceilings: CPU 128 MiB, GPU 64 MiB, each reduced by the configured shared
 * headroom. No plan may silently borrow past a ceiling.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export const MIB = 1024 * 1024;
export const CPU_MEMORY_CEILING_BYTES = 128 * MIB;
export const GPU_MEMORY_CEILING_BYTES = 64 * MIB;

export type AllocationDomain = 'cpu' | 'gpu';

export type AllocationCategory =
	| 'source-strata'
	| 'field-blocks'
	| 'retained-scores'
	| 'response'
	| 'u-store'
	| 'operator-factors'
	| 'operator-solutions'
	| 'reconstruction'
	| 'publication'
	| 'replay'
	| 'ordinary';

export type AllocationEntry = {
	readonly id: string;
	readonly domain: AllocationDomain;
	readonly category: AllocationCategory;
	readonly bytes: number;
	readonly ownership: 'incumbent' | 'new';
	readonly provenance: string;
	readonly live: boolean;
};

export type AllocationPhase = {
	readonly name: string;
	readonly active: boolean;
	readonly entryIds: readonly string[];
};

export type AllocationPlan = {
	readonly planVersion: 1;
	readonly phases: readonly AllocationPhase[];
	readonly entries: readonly AllocationEntry[];
	readonly incumbentBytes: Readonly<Record<AllocationDomain, number>>;
	readonly ceilings: Readonly<Record<AllocationDomain, number>>;
	/** Headroom reserved before testing any component; shared by all plans in the frame. */
	readonly headroomBytes: number;
	readonly sharedHeadroomOwner: string;
	readonly streaming: boolean;
};

export type SafeProductResult =
	| { readonly ok: true; readonly value: number }
	| { readonly ok: false; readonly reason: 'unsafe-integer' | 'negative-operand' };

/** Checked multiplication of nonnegative safe integers before any allocation. */
export function safeMul(a: number, b: number): SafeProductResult {
	if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0)
		return { ok: false, reason: 'negative-operand' };
	if (a === 0 || b === 0) return { ok: true, value: 0 };
	if (a > Math.floor(Number.MAX_SAFE_INTEGER / b)) return { ok: false, reason: 'unsafe-integer' };
	return { ok: true, value: a * b };
}

/** Checked sum of a list of nonnegative safe integers before any allocation. */
export function safeSum(values: readonly number[]): SafeProductResult {
	let total = 0;
	for (const value of values) {
		if (!Number.isSafeInteger(value) || value < 0) return { ok: false, reason: 'negative-operand' };
		if (total > Number.MAX_SAFE_INTEGER - value) return { ok: false, reason: 'unsafe-integer' };
		total += value;
	}
	return { ok: true, value: total };
}

export function effectiveCeiling(domain: AllocationDomain, headroomBytes: number): number {
	const base = domain === 'cpu' ? CPU_MEMORY_CEILING_BYTES : GPU_MEMORY_CEILING_BYTES;
	return Math.max(0, base - headroomBytes);
}

export type AllocationRefusal = {
	readonly ok: false;
	readonly domain: AllocationDomain;
	readonly phase: string;
	readonly category: AllocationCategory;
	readonly requiredBytes: number;
	readonly availableBytes: number;
	readonly offendingEntryId: string;
	readonly reason: string;
};

export type AllocationPlanSummary = {
	readonly ok: true;
	readonly peakBytes: Readonly<Record<AllocationDomain, number>>;
	readonly ceilings: Readonly<Record<AllocationDomain, number>>;
	readonly phase: string;
	readonly incumbentBytes: Readonly<Record<AllocationDomain, number>>;
};

export type AllocationPlanResult = AllocationPlanSummary | AllocationRefusal;

function validateAllocationEntries(
	plan: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
	entryIds: Set<string>,
	entryOwnership: Map<string, string>,
): void {
	const entries = plan.entries as unknown[];
	entries.forEach((raw, index) => {
		const base = `${path}.entries[${index}]`;
		const e = raw as Record<string, unknown>;
		if (typeof e !== 'object' || e === null) {
			issues.push(issue(base, 'invalid-allocation-entry', 'Allocation entry must be an object.'));
			return;
		}
		if (!isNonEmptyString(e.id))
			issues.push(issue(`${base}.id`, 'invalid-entry-id', 'Entry id is required.'));
		else if (entryIds.has(e.id))
			issues.push(issue(`${base}.id`, 'duplicate-entry-id', 'Entry ids must be unique.'));
		else {
			entryIds.add(e.id);
			if (typeof e.ownership === 'string') entryOwnership.set(e.id, e.ownership);
		}
		if (e.domain !== 'cpu' && e.domain !== 'gpu')
			issues.push(
				issue(`${base}.domain`, 'invalid-allocation-domain', 'Domain must be cpu or gpu.'),
			);
		if (
			![
				'source-strata',
				'field-blocks',
				'retained-scores',
				'response',
				'u-store',
				'operator-factors',
				'operator-solutions',
				'reconstruction',
				'publication',
				'replay',
				'ordinary',
			].includes(String(e.category))
		)
			issues.push(
				issue(`${base}.category`, 'unknown-allocation-category', 'Unknown allocation category.'),
			);
		if (!isNonNegativeInteger(e.bytes))
			issues.push(
				issue(
					`${base}.bytes`,
					'invalid-allocation-bytes',
					'Entry bytes must be a nonnegative integer.',
				),
			);
		if (e.ownership !== 'incumbent' && e.ownership !== 'new')
			issues.push(
				issue(`${base}.ownership`, 'invalid-ownership', 'Ownership must be incumbent or new.'),
			);
		if (!isNonEmptyString(e.provenance))
			issues.push(
				issue(`${base}.provenance`, 'missing-provenance', 'Allocation provenance is required.'),
			);
		if (typeof e.live !== 'boolean')
			issues.push(issue(`${base}.live`, 'invalid-live-flag', 'live must be boolean.'));
	});
}

function validateAllocationPhases(
	plan: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
	entryIds: Set<string>,
	entryOwnership: Map<string, string>,
): void {
	if (!Array.isArray(plan.phases) || plan.phases.length === 0) {
		issues.push(
			issue(`${path}.phases`, 'missing-phases', 'At least one allocation phase is required.'),
		);
		return;
	}
	const seenPhases = new Set<string>();
	plan.phases.forEach((raw, index) => {
		const base = `${path}.phases[${index}]`;
		const p = raw as Record<string, unknown>;
		if (typeof p !== 'object' || p === null) {
			issues.push(issue(base, 'invalid-allocation-phase', 'Allocation phase must be an object.'));
			return;
		}
		if (!isNonEmptyString(p.name))
			issues.push(issue(`${base}.name`, 'invalid-phase-name', 'Phase name is required.'));
		else if (seenPhases.has(p.name))
			issues.push(issue(`${base}.name`, 'duplicate-phase-name', 'Phase names must be unique.'));
		else seenPhases.add(p.name);
		if (typeof p.active !== 'boolean')
			issues.push(issue(`${base}.active`, 'invalid-phase-active', 'Phase active must be boolean.'));
		if (!Array.isArray(p.entryIds) || !p.entryIds.every(isNonEmptyString))
			issues.push(
				issue(`${base}.entryIds`, 'invalid-phase-entries', 'Phase entry ids must be a list.'),
			);
		else {
			const phaseIds = new Set<string>();
			p.entryIds.forEach((id, entryIndex) => {
				if (!entryIds.has(id))
					issues.push(
						issue(
							`${base}.entryIds[${entryIndex}]`,
							'unknown-phase-entry',
							`Phase references unknown entry ${id}.`,
						),
					);
				else if (phaseIds.has(id))
					issues.push(
						issue(
							`${base}.entryIds[${entryIndex}]`,
							'duplicate-phase-entry',
							`Phase lists entry ${id} more than once.`,
						),
					);
				else if (entryOwnership.get(id) === 'incumbent')
					issues.push(
						issue(
							`${base}.entryIds[${entryIndex}]`,
							'phase-references-incumbent',
							'Incumbent bytes are charged once through incumbentBytes, not phase entries.',
						),
					);
				phaseIds.add(id);
			});
		}
	});
}

function validateAllocationBudgetsAndSettings(
	plan: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	for (const key of ['incumbentBytes', 'ceilings'] as const) {
		const value = plan[key] as Record<string, unknown> | undefined;
		if (typeof value !== 'object' || value === null) {
			issues.push(
				issue(
					`${path}.${key}`,
					'missing-allocation-budget',
					`${key} must have cpu and gpu domains.`,
				),
			);
			continue;
		}
		for (const domain of ['cpu', 'gpu'] as const)
			if (!isNonNegativeInteger(value[domain]))
				issues.push(
					issue(
						`${path}.${key}.${domain}`,
						'invalid-budget-bytes',
						'Budget must be a nonnegative integer.',
					),
				);
	}
	const ceilings = plan.ceilings as Record<string, number> | undefined;
	if (ceilings && Number.isInteger(ceilings.cpu) && ceilings.cpu > CPU_MEMORY_CEILING_BYTES)
		issues.push(
			issue(
				`${path}.ceilings.cpu`,
				'ceiling-above-policy',
				'CPU ceiling cannot exceed the 128 MiB policy ceiling.',
			),
		);
	if (ceilings && Number.isInteger(ceilings.gpu) && ceilings.gpu > GPU_MEMORY_CEILING_BYTES)
		issues.push(
			issue(
				`${path}.ceilings.gpu`,
				'ceiling-above-policy',
				'GPU ceiling cannot exceed the 64 MiB policy ceiling.',
			),
		);
	if (!isNonNegativeInteger(plan.headroomBytes))
		issues.push(
			issue(
				`${path}.headroomBytes`,
				'invalid-headroom',
				'Headroom bytes must be a nonnegative integer.',
			),
		);
	if (!isNonEmptyString(plan.sharedHeadroomOwner))
		issues.push(
			issue(
				`${path}.sharedHeadroomOwner`,
				'missing-headroom-owner',
				'A shared headroom owner is required.',
			),
		);
	if (typeof plan.streaming !== 'boolean')
		issues.push(issue(`${path}.streaming`, 'invalid-streaming-flag', 'streaming must be boolean.'));
}

function validateIncumbentTotals(
	plan: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	const entries = plan.entries as unknown[];
	let incumbentCpu = 0;
	let incumbentGpu = 0;
	for (const e of entries) {
		const entry = e as Record<string, unknown>;
		if (
			entry.ownership === 'incumbent' &&
			isNonNegativeInteger(entry.bytes) &&
			entry.live === true
		) {
			if (entry.domain === 'cpu') incumbentCpu += entry.bytes;
			if (entry.domain === 'gpu') incumbentGpu += entry.bytes;
		}
	}
	const inc = plan.incumbentBytes as Record<string, unknown> | undefined;
	if (inc && isNonNegativeInteger(inc.cpu) && inc.cpu !== incumbentCpu)
		issues.push(
			issue(
				`${path}.incumbentBytes.cpu`,
				'incumbent-bytes-mismatch',
				'CPU incumbent bytes must equal live incumbent entries.',
			),
		);
	if (inc && isNonNegativeInteger(inc.gpu) && inc.gpu !== incumbentGpu)
		issues.push(
			issue(
				`${path}.incumbentBytes.gpu`,
				'incumbent-bytes-mismatch',
				'GPU incumbent bytes must equal live incumbent entries.',
			),
		);
}

export function validateAllocationPlan(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-allocation-plan', 'An allocation plan is required.'));
		return issues;
	}
	const plan = value as Record<string, unknown>;
	if (plan.planVersion !== 1)
		issues.push(
			issue(
				`${path}.planVersion`,
				'unsupported-plan-version',
				'Unsupported allocation plan version.',
			),
		);
	if (!Array.isArray(plan.entries)) {
		issues.push(issue(`${path}.entries`, 'missing-entries', 'Allocation entries are required.'));
		return issues;
	}
	const entryIds = new Set<string>();
	const entryOwnership = new Map<string, string>();
	validateAllocationEntries(plan, path, issues, entryIds, entryOwnership);
	validateAllocationPhases(plan, path, issues, entryIds, entryOwnership);
	validateAllocationBudgetsAndSettings(plan, path, issues);
	validateIncumbentTotals(plan, path, issues);
	return issues;
}

export function readAllocationPlan(value: unknown, path = '$'): ValidationResult<AllocationPlan> {
	return resultOf<AllocationPlan>(validateAllocationPlan(value, path), value);
}

/**
 * Evaluate a plan phase by phase. Peak equals live incumbent entries plus live
 * new entries in the phase; an entry may not be allocated in more than one
 * phase. The plan fails closed at the first phase/category exceeding its
 * effective ceiling.
 */
export function evaluateAllocationPlan(plan: AllocationPlan): AllocationPlanResult {
	const issues = validateAllocationPlan(plan);
	if (issues.length) {
		return {
			ok: false,
			domain: 'cpu',
			phase: 'invalid-plan',
			category: 'ordinary',
			requiredBytes: 0,
			availableBytes: 0,
			offendingEntryId: '-',
			reason: issues.map((entry) => `${entry.path}:${entry.code}`).join('; '),
		};
	}
	const byId = new Map(plan.entries.map((entry) => [entry.id, entry]));
	const ceilings = {
		cpu: Math.min(plan.ceilings.cpu, effectiveCeiling('cpu', plan.headroomBytes)),
		gpu: Math.min(plan.ceilings.gpu, effectiveCeiling('gpu', plan.headroomBytes)),
	};
	const incumbent = { cpu: plan.incumbentBytes.cpu, gpu: plan.incumbentBytes.gpu };
	for (const domain of ['cpu', 'gpu'] as const) {
		if (incumbent[domain] <= ceilings[domain]) continue;
		const offending = plan.entries.find(
			(entry) => entry.live && entry.ownership === 'incumbent' && entry.domain === domain,
		);
		return {
			ok: false,
			domain,
			phase: 'incumbent',
			category: offending?.category ?? 'ordinary',
			requiredBytes: incumbent[domain],
			availableBytes: ceilings[domain],
			offendingEntryId: offending?.id ?? '-',
			reason: `Live incumbent allocations need ${incumbent[domain]} bytes in ${domain}, but only ${ceilings[domain]} bytes are available.`,
		};
	}
	let peak = { cpu: 0, gpu: 0 };
	for (const phase of plan.phases) {
		if (!phase.active) continue;
		const seeEntries = phase.entryIds.map((id) => byId.get(id)!);
		const totals: Record<AllocationDomain, number> = { ...incumbent };
		const offending: Record<AllocationDomain, AllocationEntry | null> = { cpu: null, gpu: null };
		// Incumbent live entries are already included in incumbentBytes; only new entries add.
		for (const entry of seeEntries) {
			if (!entry.live) continue;
			const next = totals[entry.domain] + entry.bytes;
			if (!Number.isSafeInteger(next)) {
				return {
					ok: false,
					domain: entry.domain,
					phase: phase.name,
					category: entry.category,
					requiredBytes: next,
					availableBytes: ceilings[entry.domain],
					offendingEntryId: entry.id,
					reason: 'checked allocation arithmetic exceeded safe integer range.',
				};
			}
			totals[entry.domain] = next;
			if (totals[entry.domain] > peak[entry.domain]) peak[entry.domain] = totals[entry.domain];
			if (totals[entry.domain] > ceilings[entry.domain] && offending[entry.domain] === null)
				offending[entry.domain] = entry;
		}
		for (const domain of ['cpu', 'gpu'] as const) {
			if (totals[domain] <= ceilings[domain]) continue;
			const entry = offending[domain]!;
			return {
				ok: false,
				domain,
				phase: phase.name,
				category: entry.category,
				requiredBytes: totals[domain],
				availableBytes: ceilings[domain],
				offendingEntryId: entry.id,
				reason: `${phase.name} needs ${totals[domain]} bytes in ${domain}, but ${ceilings[domain]} bytes are available after headroom.`,
			};
		}
	}
	return {
		ok: true,
		peakBytes: peak,
		ceilings,
		phase: plan.phases[plan.phases.length - 1]!.name,
		incumbentBytes: incumbent,
	};
}

/**
 * Shared headroom accounting across one frame's plans: total headroom cannot
 * exceed a domain's policy ceiling, and every plan in the frame names the same
 * shared owner.
 */
export function validateSharedHeadroom(plans: readonly AllocationPlan[]): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (plans.length === 0) {
		issues.push(issue('$', 'missing-plans', 'At least one allocation plan is required.'));
		return issues;
	}
	const owner = plans[0]!.sharedHeadroomOwner;
	const headroom = plans[0]!.headroomBytes;
	plans.forEach((plan, index) => {
		for (const problem of validateAllocationPlan(plan)) issues.push(problem);
		if (plan.sharedHeadroomOwner !== owner)
			issues.push(
				issue(
					`$[${index}].sharedHeadroomOwner`,
					'headroom-owner-mismatch',
					'All plans in a frame share one headroom owner.',
				),
			);
		if (plan.headroomBytes !== headroom)
			issues.push(
				issue(
					`$[${index}].headroomBytes`,
					'headroom-mismatch',
					'All plans in a frame share the same headroom reservation.',
				),
			);
		if (headroom > CPU_MEMORY_CEILING_BYTES)
			issues.push(
				issue(
					`$[${index}].headroomBytes`,
					'headroom-above-ceiling',
					'Shared headroom exceeds the CPU ceiling.',
				),
			);
	});
	return issues;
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
	incumbentBytes: 32 * MIB,
} as const;
