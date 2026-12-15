/**
 * G4 · minimum explicit U receiver validation, decision and evaluation.
 *
 * Validates the narrow Stage 3b contract, rejects identity, hemisphere,
 * coverage, family, missing-functional and replay-only cases into explicit
 * fallbacks, and tags nonnegative radiance with coverage and replay keys.
 * Incident scores already include projected flux; no extra cosine applies.
 */
import { surfaceAddressKey } from './address';
import {
	assertValid,
	dot3,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isUnitVec3,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { validateCoverageMask } from './coverage';
import {
	MOMENT_REQUIREMENTS,
	validateResponseOutputPolicy,
	type MomentRequirement,
} from './response';
import {
	U_RECEIVER_CONTRACT_NAME,
	U_RECEIVER_CONTRACT_VERSION,
	U_RESPONSE_FAMILIES,
	type UContributionTag,
	type UReceiverDecision,
	type UReceiverQuery,
	type UReceiverResult,
	type UReceiverStore,
	type UReceiverUnsupportedReason,
	type UResponseFamily,
	type UResponseKernel,
	type UResponseOutput,
} from './u-receiver-types';
import { validateFieldUnits, validateSpectralModel } from './units';

function validateMomentRequirements(value: unknown, path: string, issues: ValidationIssue[]) {
	if (!Array.isArray(value) || value.length === 0) {
		issues.push(
			issue(
				path,
				'missing-moment-requirements',
				'Query must declare at least one required moment.',
			),
		);
		return;
	}
	const seen = new Set<string>();
	value.forEach((entry, index) => {
		if (!MOMENT_REQUIREMENTS.includes(entry as MomentRequirement))
			issues.push(
				issue(`${path}[${index}]`, 'unknown-moment-requirement', 'Unknown moment requirement.'),
			);
		if (seen.has(String(entry)))
			issues.push(
				issue(
					`${path}[${index}]`,
					'duplicate-moment-requirement',
					'Required moments must be unique.',
				),
			);
		seen.add(String(entry));
	});
}

function validateExactEvent(event: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof event !== 'object' || event === null) {
		issues.push(issue(path, 'invalid-u-event', 'A U event must be an object.'));
		return;
	}
	const e = event as Record<string, unknown>;
	if (!isUnitVec3(e.incomingDirection))
		issues.push(
			issue(
				`${path}.incomingDirection`,
				'invalid-incoming-direction',
				'Incoming direction must be a unit vector.',
			),
		);
	if (e.measure !== 'mass' && e.measure !== 'density')
		issues.push(issue(`${path}.measure`, 'invalid-u-measure', 'measure must be mass or density.'));
	if (!isNonNegativeFinite(e.incidentScore))
		issues.push(
			issue(
				`${path}.incidentScore`,
				'invalid-incident-score',
				'Incident score must be finite and nonnegative.',
			),
		);
	if (
		e.wavelengthNm !== null &&
		(!isFiniteNumber(e.wavelengthNm) || e.wavelengthNm < 380 || e.wavelengthNm > 780)
	)
		issues.push(
			issue(
				`${path}.wavelengthNm`,
				'invalid-wavelength',
				'Wavelength must be null or inside 380–780 nm.',
			),
		);
	if (!isNonNegativeFinite(e.spectralWeight))
		issues.push(
			issue(
				`${path}.spectralWeight`,
				'invalid-spectral-weight',
				'Spectral weight must be finite and nonnegative.',
			),
		);
	if (!isNonEmptyString(e.sourceId))
		issues.push(issue(`${path}.sourceId`, 'invalid-source-id', 'Source id is required.'));
	if (!isNonEmptyString(e.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'History id is required.'));
	if (!U_RESPONSE_FAMILIES.includes(e.eventFamily as UResponseFamily))
		issues.push(issue(`${path}.eventFamily`, 'invalid-u-family', 'Unknown U response family.'));
}

function validateEventWavelength(
	events: readonly unknown[],
	spectral: unknown,
	path: string,
	issues: ValidationIssue[],
) {
	const model = spectral as Record<string, unknown> | undefined;
	if (!model) return;
	events.forEach((raw, index) => {
		const event = raw as Record<string, unknown> | undefined;
		const base = `${path}[${index}].wavelengthNm`;
		if (!event) return;
		if (model.kind === 'rgb' && event.wavelengthNm !== null)
			issues.push(
				issue(base, 'rgb-event-has-wavelength', 'An RGB store uses wavelength-neutral events.'),
			);
		if (model.kind === 'monochromatic' && event.wavelengthNm !== model.wavelengthNm)
			issues.push(
				issue(
					base,
					'monochromatic-event-mismatch',
					'Event wavelength must match the monochromatic model.',
				),
			);
		if (model.kind === 'coupled-spectral' && event.wavelengthNm === null)
			issues.push(
				issue(
					base,
					'spectral-event-missing-wavelength',
					'A coupled spectral store needs conditioned event wavelengths.',
				),
			);
	});
}

export function validateUReceiverQuery(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-u-query', 'A U receiver query is required.'));
		return issues;
	}
	const q = value as Record<string, unknown>;
	if (q.contract !== U_RECEIVER_CONTRACT_NAME)
		issues.push(
			issue(`${path}.contract`, 'unsupported-u-contract', 'Unsupported U receiver contract name.'),
		);
	if (q.version !== U_RECEIVER_CONTRACT_VERSION)
		issues.push(
			issue(
				`${path}.version`,
				'unsupported-u-contract-version',
				'Unsupported U receiver contract version.',
			),
		);
	if (typeof q.address !== 'object' || q.address === null)
		issues.push(issue(`${path}.address`, 'missing-address', 'A surface address is required.'));
	if (!isUnitVec3(q.outgoingDirection))
		issues.push(
			issue(
				`${path}.outgoingDirection`,
				'invalid-outgoing-direction',
				'Outgoing direction must be a unit vector.',
			),
		);
	if (!isNonEmptyString(q.materialGeneration))
		issues.push(
			issue(
				`${path}.materialGeneration`,
				'invalid-material-generation',
				'Material generation is required.',
			),
		);
	if (!isNonEmptyString(q.frameGeneration))
		issues.push(
			issue(`${path}.frameGeneration`, 'invalid-frame-generation', 'Frame generation is required.'),
		);
	for (const problem of validateSpectralModel(q.spectral, `${path}.spectral`)) issues.push(problem);
	for (const problem of validateFieldUnits(q.units, `${path}.units`)) issues.push(problem);
	if (!U_RESPONSE_FAMILIES.includes(q.family as UResponseFamily))
		issues.push(issue(`${path}.family`, 'invalid-u-family', 'Unknown U response family.'));
	if (q.sourceFilter !== null) {
		if (!Array.isArray(q.sourceFilter) || !q.sourceFilter.every(isNonEmptyString))
			issues.push(
				issue(
					`${path}.sourceFilter`,
					'invalid-source-filter',
					'Source filter must be null or a list of source ids.',
				),
			);
		else if (new Set(q.sourceFilter).size !== q.sourceFilter.length)
			issues.push(
				issue(
					`${path}.sourceFilter`,
					'duplicate-source-filter',
					'Source filter ids must be unique.',
				),
			);
	}
	validateMomentRequirements(q.requiredMoments, `${path}.requiredMoments`, issues);
	const moments = Array.isArray(q.requiredMoments) ? (q.requiredMoments as string[]) : [];
	if (q.family === 'lambert-explicit') {
		if (
			!moments.some((m) =>
				['incident-power', 'incident-rgb', 'spectral-incident-basis'].includes(m),
			)
		)
			issues.push(
				issue(
					`${path}.requiredMoments`,
					'missing-lambert-moment',
					'Lambert query needs an incident power, RGB or spectral basis moment.',
				),
			);
	}
	if (
		q.family === 'coupled-dielectric-diffuse' &&
		!moments.includes('coupled-dielectric-incident-factor')
	)
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-coupled-moment',
				'Coupled dielectric diffuse query needs its incident factor moment.',
			),
		);
	if (q.family === 'charlie-sheen-layered' && !moments.includes('charlie-joint-events'))
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-sheen-moment',
				'Charlie sheen query needs joint directional events.',
			),
		);
	return issues;
}

export function readUReceiverQuery(value: unknown, path = '$'): ValidationResult<UReceiverQuery> {
	return resultOf<UReceiverQuery>(validateUReceiverQuery(value, path), value);
}

export function validateUReceiverStore(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-u-store', 'A U receiver store is required.'));
		return issues;
	}
	const s = value as Record<string, unknown>;
	if (s.contract !== U_RECEIVER_CONTRACT_NAME)
		issues.push(
			issue(`${path}.contract`, 'unsupported-u-contract', 'Unsupported U receiver contract name.'),
		);
	if (s.version !== U_RECEIVER_CONTRACT_VERSION)
		issues.push(
			issue(
				`${path}.version`,
				'unsupported-u-contract-version',
				'Unsupported U receiver contract version.',
			),
		);
	if (typeof s.address !== 'object' || s.address === null)
		issues.push(issue(`${path}.address`, 'missing-address', 'A surface address is required.'));
	if (!isNonEmptyString(s.leafId))
		issues.push(issue(`${path}.leafId`, 'invalid-leaf-id', 'Leaf id is required.'));
	if (!isNonEmptyString(s.materialGeneration))
		issues.push(
			issue(
				`${path}.materialGeneration`,
				'invalid-material-generation',
				'Material generation is required.',
			),
		);
	if (!isNonEmptyString(s.frameGeneration))
		issues.push(
			issue(`${path}.frameGeneration`, 'invalid-frame-generation', 'Frame generation is required.'),
		);
	for (const problem of validateSpectralModel(s.spectral, `${path}.spectral`)) issues.push(problem);
	for (const problem of validateFieldUnits(s.units, `${path}.units`)) issues.push(problem);
	const families = s.families;
	if (!Array.isArray(families) || families.length === 0)
		issues.push(
			issue(
				`${path}.families`,
				'missing-u-families',
				'A U store must declare at least one family.',
			),
		);
	else {
		const seen = new Set<string>();
		families.forEach((family, index) => {
			if (!U_RESPONSE_FAMILIES.includes(family as UResponseFamily))
				issues.push(
					issue(`${path}.families[${index}]`, 'invalid-u-family', 'Unknown U response family.'),
				);
			if (seen.has(String(family)))
				issues.push(
					issue(`${path}.families[${index}]`, 'duplicate-u-family', 'Families must be unique.'),
				);
			seen.add(String(family));
		});
	}
	if (!isNonEmptyString(s.replayManifestKey))
		issues.push(
			issue(
				`${path}.replayManifestKey`,
				'invalid-replay-key',
				'A replay manifest key is required.',
			),
		);
	if (typeof s.jointSheenQualified !== 'boolean')
		issues.push(
			issue(
				`${path}.jointSheenQualified`,
				'invalid-sheen-qualification',
				'Joint sheen qualification must be boolean.',
			),
		);
	validateMomentRequirements(s.availableMoments, `${path}.availableMoments`, issues);
	for (const problem of validateCoverageMask(s.coverage, `${path}.coverage`)) issues.push(problem);
	if (s.events === null) {
		if (!isNonEmptyString(s.replayManifestKey))
			issues.push(
				issue(
					`${path}.replayManifestKey`,
					'missing-replay-key',
					'A replay-only U store needs a replay manifest key.',
				),
			);
	} else if (!Array.isArray(s.events)) {
		issues.push(
			issue(`${path}.events`, 'invalid-u-events', 'Events must be a list or null for replay-only.'),
		);
	} else {
		s.events.forEach((event, index) => {
			validateExactEvent(event, `${path}.events[${index}]`, issues);
		});
		validateEventWavelength(s.events, s.spectral, `${path}.events`, issues);
		const declared = new Set(Array.isArray(families) ? families.map(String) : []);
		s.events.forEach((event, index) => {
			const family = (event as Record<string, unknown> | undefined)?.eventFamily;
			if (typeof family === 'string' && !declared.has(family))
				issues.push(
					issue(
						`${path}.events[${index}].eventFamily`,
						'undeclared-u-family',
						'Event family is not declared by the store.',
					),
				);
		});
	}
	return issues;
}

export function readUReceiverStore(value: unknown, path = '$'): ValidationResult<UReceiverStore> {
	return resultOf<UReceiverStore>(validateUReceiverStore(value, path), value);
}

export function createUReceiverQuery(value: UReceiverQuery): UReceiverQuery {
	return freezeContract(assertValid('UReceiverQuery', readUReceiverQuery(value)));
}

function fallback(
	reason: UReceiverUnsupportedReason,
	missingFunctional: readonly MomentRequirement[],
): UReceiverDecision {
	return {
		status: 'explicit-fallback',
		reason,
		missingFunctional: [...missingFunctional],
		traverse: 'full-explicit-suffix',
	};
}

function sameBinding(query: UReceiverQuery, store: UReceiverStore): boolean {
	const a = query.address;
	const b = store.address;
	return (
		a.occurrencePath === b.occurrencePath &&
		a.meshRevision === b.meshRevision &&
		a.side === b.side &&
		a.component === b.component &&
		a.coverageRevision === b.coverageRevision &&
		a.parity === b.parity
	);
}

export function uReceiverSupport(
	storeInput: UReceiverStore,
	queryInput: UReceiverQuery,
): UReceiverDecision {
	const storeIssues = validateUReceiverStore(storeInput);
	const queryIssues = validateUReceiverQuery(queryInput);
	if (storeIssues.length || queryIssues.length) {
		return {
			status: 'withheld',
			reason: 'invalid-u-receiver-contract',
			issues: [...storeIssues, ...queryIssues],
		};
	}
	const store = storeInput;
	const query = queryInput;
	if (
		!sameBinding(query, store) ||
		query.materialGeneration !== store.materialGeneration ||
		query.frameGeneration !== store.frameGeneration ||
		JSON.stringify(query.spectral) !== JSON.stringify(store.spectral) ||
		JSON.stringify(query.units) !== JSON.stringify(store.units)
	) {
		return fallback('identity-mismatch', query.requiredMoments);
	}
	if (!store.families.includes(query.family))
		return fallback('family-not-provided', query.requiredMoments);
	if (dot3(query.outgoingDirection, query.address.shadingNormal) <= 0)
		return fallback('hemisphere-mismatch', query.requiredMoments);
	const localU = store.coverage.terms['local-u'];
	if (localU.status === 'unsupported' || localU.status === 'withheld' || localU.status === 'capped')
		return fallback('coverage-unavailable', query.requiredMoments);
	const missing = query.requiredMoments.filter(
		(moment) => !store.availableMoments.includes(moment),
	);
	if (missing.length) return fallback('missing-functional', missing);
	if (query.family === 'charlie-sheen-layered') {
		if (!store.jointSheenQualified || !store.availableMoments.includes('charlie-joint-events'))
			return fallback('joint-kernel-required', ['charlie-joint-events']);
	}
	if (query.family === 'coupled-dielectric-diffuse') {
		if (!store.availableMoments.includes('coupled-dielectric-incident-factor'))
			return fallback('missing-functional', ['coupled-dielectric-incident-factor']);
	}
	if (store.events === null || query.requiredMoments.includes('replay'))
		return fallback('replay-required', query.requiredMoments);
	const filtered = store.events.filter(
		(event) =>
			event.eventFamily === query.family &&
			(query.sourceFilter === null || query.sourceFilter.includes(event.sourceId)),
	);
	return {
		status: 'evaluate',
		events: filtered,
		valueKind: localU.status === 'provisional' ? 'provisional' : 'physical-measurement',
	};
}

function validateUOutput(output: unknown, query: UReceiverQuery): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	for (const problem of validateResponseOutputPolicy(output, '$')) {
		issues.push(problem);
	}
	if (issues.length) return issues;
	const value = output as UResponseOutput;
	const checkNonnegative = (scalar: number, path: string) => {
		if (!isNonNegativeFinite(scalar))
			issues.push(
				issue(path, 'negative-u-output', 'U radiance output must be finite and nonnegative.'),
			);
	};
	if (value.kind === 'rgb') {
		if (query.spectral.kind !== 'rgb')
			issues.push(
				issue('$.kind', 'u-output-spectral-mismatch', 'RGB output requires an RGB query.'),
			);
		value.value.forEach((entry, index) => {
			checkNonnegative(entry, `$.value[${index}]`);
		});
	} else if (value.kind === 'monochromatic') {
		if (
			query.spectral.kind !== 'monochromatic' ||
			value.wavelengthNm !== query.spectral.wavelengthNm
		)
			issues.push(
				issue(
					'$.wavelengthNm',
					'u-output-spectral-mismatch',
					'Monochromatic output must match the query wavelength.',
				),
			);
		checkNonnegative(value.value, '$.value');
	} else if (value.kind === 'coupled-spectral') {
		if (query.spectral.kind !== 'coupled-spectral')
			issues.push(
				issue(
					'$.kind',
					'u-output-spectral-mismatch',
					'Coupled spectral output requires a coupled spectral query.',
				),
			);
		let previous = Number.NEGATIVE_INFINITY;
		value.nodes.forEach((node, index) => {
			if (node.wavelengthNm < 380 || node.wavelengthNm > 780)
				issues.push(
					issue(
						`$.nodes[${index}].wavelengthNm`,
						'u-output-wavelength-range',
						'Spectral node is outside 380–780 nm.',
					),
				);
			if (!(node.wavelengthNm > previous))
				issues.push(
					issue(
						`$.nodes[${index}].wavelengthNm`,
						'u-output-node-order',
						'Spectral nodes must be strictly increasing.',
					),
				);
			previous = node.wavelengthNm;
			checkNonnegative(node.value, `$.nodes[${index}].value`);
		});
	}
	return issues;
}

export function evaluateUReceiver(
	storeInput: UReceiverStore,
	queryInput: UReceiverQuery,
	kernel: UResponseKernel,
): UReceiverResult {
	const support = uReceiverSupport(storeInput, queryInput);
	if (support.status !== 'evaluate') {
		if (support.status === 'withheld')
			return { status: 'withheld', reason: support.reason, issues: support.issues };
		return {
			status: 'explicit-fallback',
			reason: support.reason,
			missingFunctional: support.missingFunctional,
			traverse: support.traverse,
		};
	}
	const evaluation = support as Extract<UReceiverDecision, { status: 'evaluate' }>;
	let output: UResponseOutput | null;
	try {
		output = kernel(evaluation.events, queryInput);
	} catch {
		return {
			status: 'explicit-fallback',
			reason: 'kernel-unavailable',
			missingFunctional: queryInput.requiredMoments,
			traverse: 'full-explicit-suffix',
		};
	}
	if (output === null)
		return {
			status: 'explicit-fallback',
			reason: 'kernel-unavailable',
			missingFunctional: queryInput.requiredMoments,
			traverse: 'full-explicit-suffix',
		};
	const issues = validateUOutput(output, queryInput);
	if (issues.length) {
		return { status: 'withheld', reason: 'invalid-u-output', issues };
	}
	const sourceIds = new Set<string>();
	for (const event of evaluation.events) sourceIds.add(event.sourceId);
	const tags: UContributionTag[] = [...sourceIds].map((sourceId) => ({
		owner: 'g4-u',
		family: queryInput.family,
		sourceId,
		valueKind: evaluation.valueKind,
	}));
	return {
		status: 'radiance',
		valueKind: evaluation.valueKind,
		output,
		tags,
		addressKey: surfaceAddressKey(queryInput.address),
		leafId: storeInput.leafId,
		coverage: storeInput.coverage,
		replayManifestKey: storeInput.replayManifestKey,
	};
}

/** Convenience for diagnostics only; production output remains structured. */
export function describeUOutput(output: UResponseOutput): string {
	if (output.kind === 'rgb') return output.value.join(', ');
	if (output.kind === 'monochromatic') return `${output.value} @ ${output.wavelengthNm} nm`;
	return output.nodes.map((node) => `${node.value} @ ${node.wavelengthNm} nm`).join(', ');
}
