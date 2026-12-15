/**
 * G4 · allocation plan validation and shared-frame preconditions.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	CPU_MEMORY_CEILING_BYTES,
	GPU_MEMORY_CEILING_BYTES,
	sharedAllocationIdentity,
	type AllocationCategory,
	type AllocationEntry,
	type AllocationKind,
	type AllocationPlan,
	type GenerationState,
} from './allocation-types';

const CATEGORIES: readonly AllocationCategory[] = [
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
];

const KINDS: readonly AllocationKind[] = ['shared', 'independent', 'transfer'];
const GENERATION_STATES: readonly GenerationState[] = ['current', 'incoming', 'retained'];

function validateEntries(
	plan: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): Map<string, AllocationEntry> {
	const byId = new Map<string, AllocationEntry>();
	const sharedSeen = new Set<string>();
	(plan.entries as unknown[]).forEach((raw, index) => {
		const base = `${path}.entries[${index}]`;
		const e = raw as Record<string, unknown>;
		if (typeof e !== 'object' || e === null) {
			issues.push(issue(base, 'invalid-allocation-entry', 'Allocation entry must be an object.'));
			return;
		}
		if (!isNonEmptyString(e.id))
			issues.push(issue(`${base}.id`, 'invalid-entry-id', 'Entry id is required.'));
		else if (byId.has(e.id))
			issues.push(issue(`${base}.id`, 'duplicate-entry-id', 'Entry ids must be unique.'));
		if (e.domain !== 'cpu' && e.domain !== 'gpu')
			issues.push(
				issue(`${base}.domain`, 'invalid-allocation-domain', 'Domain must be cpu or gpu.'),
			);
		if (!CATEGORIES.includes(e.category as AllocationCategory))
			issues.push(
				issue(`${base}.category`, 'unknown-allocation-category', 'Unknown allocation category.'),
			);
		if (!KINDS.includes(e.kind as AllocationKind))
			issues.push(
				issue(
					`${base}.kind`,
					'unknown-allocation-kind',
					'Kind must be shared, independent or transfer.',
				),
			);
		if (!isNonNegativeInteger(e.bytes))
			issues.push(
				issue(
					`${base}.bytes`,
					'invalid-allocation-bytes',
					'Entry bytes must be a nonnegative integer.',
				),
			);
		if (!isNonEmptyString(e.provenance))
			issues.push(
				issue(`${base}.provenance`, 'missing-provenance', 'Allocation provenance is required.'),
			);
		if (!isNonEmptyString(e.generationKey))
			issues.push(
				issue(`${base}.generationKey`, 'missing-generation-key', 'Generation key is required.'),
			);
		if (!GENERATION_STATES.includes(e.generationState as GenerationState))
			issues.push(
				issue(`${base}.generationState`, 'invalid-generation-state', 'Unknown generation state.'),
			);
		if (typeof e.live !== 'boolean')
			issues.push(issue(`${base}.live`, 'invalid-live-flag', 'live must be boolean.'));
		if (e.kind === 'shared') {
			if (!isNonEmptyString(e.sharedKey))
				issues.push(
					issue(`${base}.sharedKey`, 'missing-shared-key', 'Shared allocation needs a sharedKey.'),
				);
			if (e.transferOf !== undefined)
				issues.push(
					issue(
						`${base}.transferOf`,
						'unexpected-transfer-source',
						'Shared allocation cannot name transferOf.',
					),
				);
			if (
				isNonEmptyString(e.sharedKey) &&
				isNonEmptyString(e.generationKey) &&
				(e.domain === 'cpu' || e.domain === 'gpu')
			) {
				const key = sharedAllocationIdentity(e.domain, e.sharedKey, e.generationKey);
				if (sharedSeen.has(key))
					issues.push(
						issue(
							base,
							'duplicate-shared-allocation',
							'A plan names each physical shared allocation once.',
						),
					);
				sharedSeen.add(key);
			}
		} else if (e.kind === 'transfer') {
			if (!isNonEmptyString(e.transferOf))
				issues.push(
					issue(`${base}.transferOf`, 'missing-transfer-source', 'Transfer needs transferOf.'),
				);
			if (e.transferOf === e.id)
				issues.push(issue(`${base}.transferOf`, 'self-transfer', 'Transfer cannot name itself.'));
			if (e.sharedKey !== undefined)
				issues.push(
					issue(
						`${base}.sharedKey`,
						'unexpected-shared-key',
						'Only shared allocations carry sharedKey.',
					),
				);
		} else {
			if (e.sharedKey !== undefined)
				issues.push(
					issue(
						`${base}.sharedKey`,
						'unexpected-shared-key',
						'Only shared allocations carry sharedKey.',
					),
				);
			if (e.transferOf !== undefined)
				issues.push(
					issue(
						`${base}.transferOf`,
						'unexpected-transfer-source',
						'Only transfers carry transferOf.',
					),
				);
		}
		if (isNonEmptyString(e.id) && !byId.has(e.id)) byId.set(e.id, e as unknown as AllocationEntry);
	});
	return byId;
}

function validateEntryReferences(
	entries: readonly AllocationEntry[],
	issues: ValidationIssue[],
	path: string,
): void {
	entries.forEach((entry, index) => {
		if (entry.kind !== 'transfer' || !isNonEmptyString(entry.transferOf)) return;
		const source = entries.find((candidate) => candidate.id === entry.transferOf);
		if (!source)
			issues.push(
				issue(
					`${path}.entries[${index}].transferOf`,
					'unknown-transfer-source',
					'Transfer source entry is missing.',
				),
			);
		else if (source.domain !== entry.domain)
			issues.push(
				issue(
					`${path}.entries[${index}].transferOf`,
					'transfer-domain-mismatch',
					'Transfer must stay in one domain.',
				),
			);
	});
}

function validatePhases(
	plan: Record<string, unknown>,
	path: string,
	byId: ReadonlyMap<string, AllocationEntry>,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(plan.phases) || plan.phases.length === 0) {
		issues.push(
			issue(`${path}.phases`, 'missing-phases', 'At least one allocation phase is required.'),
		);
		return;
	}
	const seenNames = new Set<string>();
	const referencedLive = new Set<string>();
	let hasActive = false;
	(plan.phases as unknown[]).forEach((raw, index) => {
		const base = `${path}.phases[${index}]`;
		const p = raw as Record<string, unknown>;
		if (typeof p !== 'object' || p === null) {
			issues.push(issue(base, 'invalid-allocation-phase', 'Allocation phase must be an object.'));
			return;
		}
		if (!isNonEmptyString(p.name))
			issues.push(issue(`${base}.name`, 'invalid-phase-name', 'Phase name is required.'));
		else if (seenNames.has(p.name))
			issues.push(issue(`${base}.name`, 'duplicate-phase-name', 'Phase names must be unique.'));
		else seenNames.add(p.name);
		if (typeof p.active !== 'boolean')
			issues.push(issue(`${base}.active`, 'invalid-phase-active', 'Phase active must be boolean.'));
		else if (p.active) hasActive = true;
		if (!Array.isArray(p.entryIds) || !p.entryIds.every(isNonEmptyString)) {
			issues.push(
				issue(`${base}.entryIds`, 'invalid-phase-entries', 'Phase entry ids must be a list.'),
			);
			return;
		}
		const ids = new Set<string>();
		p.entryIds.forEach((id, entryIndex) => {
			const idPath = `${base}.entryIds[${entryIndex}]`;
			if (ids.has(id))
				issues.push(
					issue(idPath, 'duplicate-phase-entry', `Phase lists entry ${id} more than once.`),
				);
			ids.add(id);
			const entry = byId.get(id);
			if (!entry) {
				issues.push(issue(idPath, 'unknown-phase-entry', `Phase references unknown entry ${id}.`));
				return;
			}
			if (!entry.live)
				issues.push(
					issue(idPath, 'phase-references-dead-entry', 'A phase lists only live entries.'),
				);
			// Inactive phases describe execution activity, never residency exemption:
			// every listed live entry is charged regardless of the phase.active flag.
			referencedLive.add(id);
		});
		for (const id of ids) {
			const entry = byId.get(id);
			if (entry?.kind !== 'transfer' || !isNonEmptyString(entry.transferOf)) continue;
			const source = byId.get(entry.transferOf);
			if (!source || !source.live || !ids.has(entry.transferOf))
				issues.push(
					issue(
						`${base}.entryIds`,
						'transfer-source-not-live-in-phase',
						`Transfer ${id} needs live source ${entry.transferOf} in the same phase.`,
					),
				);
		}
	});
	if (!hasActive)
		issues.push(issue(`${path}.phases`, 'no-active-phase', 'At least one phase must be active.'));
	for (const entry of byId.values())
		if (entry.live && !referencedLive.has(entry.id))
			issues.push(
				issue(
					`${path}.phases`,
					'unreferenced-live-entry',
					`Live entry ${entry.id} is missing from every phase.`,
				),
			);
}

function validateBudgetsAndSettings(
	plan: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	const ceilings = plan.ceilings as Record<string, unknown> | undefined;
	if (typeof ceilings !== 'object' || ceilings === null) {
		issues.push(
			issue(
				`${path}.ceilings`,
				'missing-allocation-budget',
				'ceilings must have cpu and gpu domains.',
			),
		);
	} else {
		for (const domain of ['cpu', 'gpu'] as const)
			if (!isNonNegativeInteger(ceilings[domain]))
				issues.push(
					issue(
						`${path}.ceilings.${domain}`,
						'invalid-budget-bytes',
						'Budget must be a nonnegative integer.',
					),
				);
		if (isNonNegativeInteger(ceilings.cpu) && ceilings.cpu > CPU_MEMORY_CEILING_BYTES)
			issues.push(
				issue(
					`${path}.ceilings.cpu`,
					'ceiling-above-policy',
					'CPU ceiling cannot exceed the 128 MiB policy ceiling.',
				),
			);
		if (isNonNegativeInteger(ceilings.gpu) && ceilings.gpu > GPU_MEMORY_CEILING_BYTES)
			issues.push(
				issue(
					`${path}.ceilings.gpu`,
					'ceiling-above-policy',
					'GPU ceiling cannot exceed the 64 MiB policy ceiling.',
				),
			);
	}
	if (!isNonNegativeInteger(plan.headroomBytes))
		issues.push(
			issue(
				`${path}.headroomBytes`,
				'invalid-headroom',
				'Headroom bytes must be a nonnegative integer.',
			),
		);
	else if (
		plan.headroomBytes > CPU_MEMORY_CEILING_BYTES ||
		plan.headroomBytes > GPU_MEMORY_CEILING_BYTES
	)
		issues.push(
			issue(
				`${path}.headroomBytes`,
				'headroom-above-ceiling',
				'Shared headroom exceeds a policy ceiling.',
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

export function validateAllocationPlan(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-allocation-plan', 'An allocation plan is required.'));
		return issues;
	}
	const plan = value as Record<string, unknown>;
	if (plan.planVersion !== 2)
		issues.push(
			issue(
				`${path}.planVersion`,
				'unsupported-plan-version',
				'Unsupported allocation plan version.',
			),
		);
	if (!isNonEmptyString(plan.planId))
		issues.push(issue(`${path}.planId`, 'invalid-plan-id', 'Plan id is required.'));
	if (!Array.isArray(plan.entries)) {
		issues.push(issue(`${path}.entries`, 'missing-entries', 'Allocation entries are required.'));
		return issues;
	}
	const byId = validateEntries(plan, path, issues);
	validateEntryReferences([...byId.values()], issues, path);
	validatePhases(plan, path, byId, issues);
	validateBudgetsAndSettings(plan, path, issues);
	return issues;
}

export function readAllocationPlan(value: unknown, path = '$'): ValidationResult<AllocationPlan> {
	return resultOf<AllocationPlan>(validateAllocationPlan(value, path), value);
}

export function validateSharedHeadroom(plans: readonly AllocationPlan[]): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (plans.length === 0) {
		issues.push(issue('$', 'missing-plans', 'At least one allocation plan is required.'));
		return issues;
	}
	const owner = plans[0]!.sharedHeadroomOwner;
	const headroom = plans[0]!.headroomBytes;
	const orderedPhases = (plan: AllocationPlan) =>
		JSON.stringify(plan.phases.map((phase) => phase.name));
	const phaseSignature = plans[0]!.phases.map((phase) => phase.name);
	const planIds = new Set<string>();
	const shared = new Map<
		string,
		{
			readonly bytes: number;
			readonly category: string;
			readonly generationState: string;
			readonly live: boolean;
		}
	>();
	plans.forEach((plan, index) => {
		for (const problem of validateAllocationPlan(plan)) issues.push(problem);
		if (!isNonEmptyString(plan.planId) || planIds.has(plan.planId))
			issues.push(
				issue(`$[${index}].planId`, 'duplicate-plan-id', 'Plan ids must be unique in a frame.'),
			);
		else planIds.add(plan.planId);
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
		if (orderedPhases(plan) !== JSON.stringify(phaseSignature))
			issues.push(
				issue(
					`$[${index}].phases`,
					'phase-timeline-mismatch',
					'Overlapping plans need identical ordered phase timelines (including length).',
				),
			);
		for (const entry of plan.entries ?? []) {
			if (entry.kind !== 'shared') continue;
			const key = sharedAllocationIdentity(entry.domain, entry.sharedKey, entry.generationKey);
			const prior = shared.get(key);
			if (!prior)
				shared.set(key, {
					bytes: entry.bytes,
					category: entry.category,
					generationState: entry.generationState,
					live: entry.live,
				});
			else if (
				prior.bytes !== entry.bytes ||
				prior.category !== entry.category ||
				prior.generationState !== entry.generationState ||
				prior.live !== entry.live
			)
				issues.push(
					issue(
						`$[${index}]`,
						'shared-allocation-mismatch',
						`Shared allocation ${entry.sharedKey} generation ${entry.generationKey} has inconsistent bytes/category/generationState/live.`,
					),
				);
		}
	});
	return issues;
}
