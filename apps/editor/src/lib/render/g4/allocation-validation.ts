/**
 * G4 · allocation plan and simultaneous-frame validation.
 */
import {
	encodeCanonicalTuple,
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isPlainObject,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import type {
	AllocationCategory,
	AllocationDomain,
	AllocationEntry,
	AllocationKind,
	AllocationPhase,
	AllocationPlan,
	GenerationState,
} from './allocation';

const CATEGORIES: readonly AllocationCategory[] = [
	'incumbent',
	'domain-support',
	'sampling-plan',
	'staged-roots',
	'committed-measure',
	'retained-generation',
	'scratch',
	'transfer',
];

const KINDS: readonly AllocationKind[] = ['shared', 'independent', 'transfer'];
const GENERATION_STATES: readonly GenerationState[] = ['current', 'incoming', 'retained'];

export function sharedAllocationIdentity(
	domain: AllocationDomain,
	sharedKey: string | undefined,
	generationKey: string,
): string {
	return encodeCanonicalTuple(['g4-shared-alloc/v1', domain, sharedKey, generationKey]);
}

function validateEntries(
	entries: unknown[],
	path: string,
	issues: ValidationIssue[],
): Map<string, AllocationEntry> {
	const byId = new Map<string, AllocationEntry>();
	const sharedSeen = new Set<string>();
	entries.forEach((raw, index) => {
		const base = `${path}.entries[${index}]`;
		if (!isPlainObject(raw)) {
			issues.push(
				issue(base, 'invalid-allocation-entry', 'Allocation entry must be a plain object.'),
			);
			return;
		}
		if (!isNonEmptyString(raw.id))
			issues.push(issue(`${base}.id`, 'invalid-entry-id', 'Entry id is required.'));
		else if (byId.has(raw.id))
			issues.push(issue(`${base}.id`, 'duplicate-entry-id', 'Entry ids must be unique.'));
		if (raw.domain !== 'cpu' && raw.domain !== 'gpu')
			issues.push(
				issue(`${base}.domain`, 'invalid-allocation-domain', 'Domain must be cpu or gpu.'),
			);
		if (!CATEGORIES.includes(raw.category as AllocationCategory))
			issues.push(
				issue(`${base}.category`, 'unknown-allocation-category', 'Unknown allocation category.'),
			);
		if (!KINDS.includes(raw.kind as AllocationKind))
			issues.push(
				issue(
					`${base}.kind`,
					'unknown-allocation-kind',
					'Kind must be shared, independent or transfer.',
				),
			);
		if (!isNonNegativeInteger(raw.bytes))
			issues.push(
				issue(
					`${base}.bytes`,
					'invalid-allocation-bytes',
					'Entry bytes must be a nonnegative safe integer.',
				),
			);
		if (!isNonEmptyString(raw.provenance))
			issues.push(
				issue(`${base}.provenance`, 'missing-provenance', 'Allocation provenance is required.'),
			);
		if (!isNonEmptyString(raw.generationKey))
			issues.push(
				issue(`${base}.generationKey`, 'missing-generation-key', 'Generation key is required.'),
			);
		if (!GENERATION_STATES.includes(raw.generationState as GenerationState))
			issues.push(
				issue(`${base}.generationState`, 'invalid-generation-state', 'Unknown generation state.'),
			);
		if (typeof raw.live !== 'boolean')
			issues.push(issue(`${base}.live`, 'invalid-live-flag', 'live must be boolean.'));
		if (raw.kind === 'shared') {
			if (!isNonEmptyString(raw.sharedKey))
				issues.push(
					issue(`${base}.sharedKey`, 'missing-shared-key', 'Shared allocation needs sharedKey.'),
				);
			if (raw.transferOf !== undefined)
				issues.push(
					issue(
						`${base}.transferOf`,
						'unexpected-transfer-source',
						'Shared allocation cannot name transferOf.',
					),
				);
			if (
				isNonEmptyString(raw.sharedKey) &&
				isNonEmptyString(raw.generationKey) &&
				(raw.domain === 'cpu' || raw.domain === 'gpu')
			) {
				const key = sharedAllocationIdentity(raw.domain, raw.sharedKey, raw.generationKey);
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
		} else if (raw.kind === 'transfer') {
			if (!isNonEmptyString(raw.transferOf))
				issues.push(
					issue(`${base}.transferOf`, 'missing-transfer-source', 'Transfer needs transferOf.'),
				);
			if (raw.transferOf === raw.id)
				issues.push(issue(`${base}.transferOf`, 'self-transfer', 'Transfer cannot name itself.'));
			if (raw.sharedKey !== undefined)
				issues.push(
					issue(
						`${base}.sharedKey`,
						'unexpected-shared-key',
						'Only shared allocations carry sharedKey.',
					),
				);
		} else {
			if (raw.sharedKey !== undefined)
				issues.push(
					issue(
						`${base}.sharedKey`,
						'unexpected-shared-key',
						'Only shared allocations carry sharedKey.',
					),
				);
			if (raw.transferOf !== undefined)
				issues.push(
					issue(
						`${base}.transferOf`,
						'unexpected-transfer-source',
						'Only transfers carry transferOf.',
					),
				);
		}
		if (isNonEmptyString(raw.id) && !byId.has(raw.id))
			byId.set(raw.id, raw as unknown as AllocationEntry);
	});
	for (const entry of byId.values()) {
		if (entry.kind !== 'transfer' || !isNonEmptyString(entry.transferOf)) continue;
		const source = byId.get(entry.transferOf);
		if (!source)
			issues.push(
				issue(
					`${path}.entries`,
					'unknown-transfer-source',
					`Transfer source ${entry.transferOf} is missing.`,
				),
			);
		else if (source.domain !== entry.domain)
			issues.push(
				issue(
					`${path}.entries`,
					'transfer-domain-mismatch',
					'Transfer must stay in one memory domain.',
				),
			);
	}
	return byId;
}

function validatePhases(
	rawPhases: unknown,
	path: string,
	byId: ReadonlyMap<string, AllocationEntry>,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(rawPhases) || rawPhases.length === 0) {
		issues.push(
			issue(`${path}.phases`, 'missing-phases', 'At least one allocation phase is required.'),
		);
		return;
	}
	const seenNames = new Set<string>();
	const referencedLive = new Set<string>();
	let hasActive = false;
	rawPhases.forEach((raw, index) => {
		const base = `${path}.phases[${index}]`;
		if (!isPlainObject(raw)) {
			issues.push(
				issue(base, 'invalid-allocation-phase', 'Allocation phase must be a plain object.'),
			);
			return;
		}
		if (!isNonEmptyString(raw.name))
			issues.push(issue(`${base}.name`, 'invalid-phase-name', 'Phase name is required.'));
		else if (seenNames.has(raw.name))
			issues.push(issue(`${base}.name`, 'duplicate-phase-name', 'Phase names must be unique.'));
		else seenNames.add(raw.name);
		if (typeof raw.active !== 'boolean')
			issues.push(issue(`${base}.active`, 'invalid-phase-active', 'Phase active must be boolean.'));
		else if (raw.active) hasActive = true;
		if (!Array.isArray(raw.entryIds) || !raw.entryIds.every(isNonEmptyString)) {
			issues.push(
				issue(
					`${base}.entryIds`,
					'invalid-phase-entries',
					'Phase entryIds must be a list of strings.',
				),
			);
			return;
		}
		const ids = new Set<string>();
		raw.entryIds.forEach((id, entryIndex) => {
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

export function validateAllocationPlan(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-allocation-plan', 'An allocation plan is required.'));
		return issues;
	}
	if (value.planVersion !== 2)
		issues.push(
			issue(
				`${path}.planVersion`,
				'unsupported-plan-version',
				'Unsupported allocation plan version.',
			),
		);
	if (!isNonEmptyString(value.planId))
		issues.push(issue(`${path}.planId`, 'invalid-plan-id', 'Plan id is required.'));
	if (!Array.isArray(value.entries)) {
		issues.push(issue(`${path}.entries`, 'missing-entries', 'Allocation entries are required.'));
		return issues;
	}
	const byId = validateEntries(value.entries, path, issues);
	validatePhases(value.phases, path, byId, issues);
	const ceilings = value.ceilings;
	if (!isPlainObject(ceilings)) {
		issues.push(
			issue(
				`${path}.ceilings`,
				'missing-allocation-budget',
				'ceilings must declare cpu and gpu limits.',
			),
		);
	} else {
		for (const domain of ['cpu', 'gpu'] as const)
			if (!isNonNegativeInteger(ceilings[domain]))
				issues.push(
					issue(
						`${path}.ceilings.${domain}`,
						'invalid-budget-bytes',
						'Ceiling must be a nonnegative safe integer.',
					),
				);
	}
	if (!isNonNegativeInteger(value.headroomBytes))
		issues.push(
			issue(
				`${path}.headroomBytes`,
				'invalid-headroom',
				'headroomBytes must be a nonnegative safe integer.',
			),
		);
	else if (
		isPlainObject(ceilings) &&
		((isNonNegativeInteger(ceilings.cpu) && value.headroomBytes > ceilings.cpu) ||
			(isNonNegativeInteger(ceilings.gpu) && value.headroomBytes > ceilings.gpu))
	)
		issues.push(
			issue(
				`${path}.headroomBytes`,
				'headroom-above-ceiling',
				'Shared headroom exceeds plan ceiling.',
			),
		);
	if (!isNonEmptyString(value.sharedHeadroomOwner))
		issues.push(
			issue(
				`${path}.sharedHeadroomOwner`,
				'missing-headroom-owner',
				'sharedHeadroomOwner is required.',
			),
		);
	if (typeof value.streaming !== 'boolean')
		issues.push(issue(`${path}.streaming`, 'invalid-streaming-flag', 'streaming must be boolean.'));
	return issues;
}

export function readAllocationPlan(value: unknown, path = '$'): ValidationResult<AllocationPlan> {
	return resultOf<AllocationPlan>(validateAllocationPlan(value, path), value);
}

export function validateSharedFramePlans(
	plans: readonly AllocationPlan[],
	allowIncomparable: boolean,
): { readonly issues: ValidationIssue[]; readonly timelinesMatch: boolean } {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(plans) || plans.length === 0) {
		issues.push(issue('$', 'missing-plans', 'At least one allocation plan is required.'));
		return { issues, timelinesMatch: false };
	}
	const first = plans[0]!;
	const owner = first.sharedHeadroomOwner;
	const headroom = first.headroomBytes;
	const expectedTimeline = encodeCanonicalTuple(
		(first.phases ?? []).map((p: AllocationPhase) => p.name),
	);
	const planIds = new Set<string>();
	const sharedDecls = new Map<string, string>();
	let timelinesMatch = true;

	plans.forEach((plan, index) => {
		for (const problem of validateAllocationPlan(plan, `$[${index}]`)) issues.push(problem);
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
					'All plans share one headroom owner.',
				),
			);
		if (plan.headroomBytes !== headroom)
			issues.push(
				issue(
					`$[${index}].headroomBytes`,
					'headroom-mismatch',
					'All plans share one headroom reservation.',
				),
			);
		const sig = encodeCanonicalTuple((plan.phases ?? []).map((p: AllocationPhase) => p.name));
		if (sig !== expectedTimeline) {
			timelinesMatch = false;
			if (!allowIncomparable)
				issues.push(
					issue(
						`$[${index}].phases`,
						'phase-timeline-mismatch',
						'Overlapping plans need identical ordered phase timelines (including length).',
					),
				);
		}
		for (const entry of plan.entries ?? []) {
			if (entry.kind !== 'shared') continue;
			const key = sharedAllocationIdentity(entry.domain, entry.sharedKey, entry.generationKey);
			const decl = encodeCanonicalTuple([
				entry.bytes,
				entry.category,
				entry.generationState,
				entry.live,
			]);
			const prior = sharedDecls.get(key);
			if (!prior) sharedDecls.set(key, decl);
			else if (prior !== decl)
				issues.push(
					issue(
						`$[${index}]`,
						'shared-allocation-mismatch',
						`Shared allocation ${entry.sharedKey} generation ${entry.generationKey} has inconsistent declarations.`,
					),
				);
		}
	});
	return { issues, timelinesMatch };
}
