/**
 * Pure mechanism-exercise declaration validation, observed-counter evaluation,
 * and human-readable reporting for QEI diagnostic and exploratory runs.
 *
 * Scope boundary:
 * - An exercised mechanism establishes experimental relevance only. It does NOT
 *   establish correctness, performance, or formal qualification.
 * - Never alters formal acceptance gates, QEI retention/disposition semantics,
 *   or statistical stopping rules.
 * - Manifests that omit `mechanismChecks` evaluate as `not-declared` and behave
 *   unchanged.
 */

export const MECHANISM_CHECK_MODES = Object.freeze(['deterministic', 'probabilistic']);
export const MECHANISM_EXERCISE_STATUSES = Object.freeze([
	'exercised',
	'unexercised',
	'missing-evidence',
	'invalid-evidence',
	'not-declared',
]);
export const MECHANISM_COUNTERS_ENVELOPE_KEY = 'mechanismCounters';
export const MECHANISM_CHECK_ALLOWED_FIELDS = Object.freeze([
	'id',
	'observation',
	'minCount',
	'mode',
	'totalObservation',
	'disjointObservations',
	'exhaustiveDisjoint',
	'prerequisiteObservations',
	'minExposure',
	'description',
]);
const ALLOWED_CHECK_FIELDS = new Set(MECHANISM_CHECK_ALLOWED_FIELDS);
export const MECHANISM_CLAIM_BOUNDARY =
	'An exercised mechanism establishes experimental relevance only; it does not establish correctness, performance, or qualification.';

function isPlainObject(v) {
	if (!v || typeof v !== 'object') return false;
	const proto = Object.getPrototypeOf(v);
	return proto === Object.prototype || proto === null;
}
const isObservationKey = (v) => typeof v === 'string' && v.trim().length > 0 && v === v.trim();
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

function describeValue(v) {
	if (typeof v === 'number') return String(v);
	try {
		return JSON.stringify(v);
	} catch {
		return String(v);
	}
}

function describeContainerKind(v) {
	if (Array.isArray(v)) return 'array';
	if (v && typeof v === 'object') {
		const tag = Object.prototype.toString.call(v).slice(8, -1);
		return tag || 'object';
	}
	return typeof v;
}

function makeResult(fields) {
	return {
		scope: 'experimental-relevance-only',
		establishesQualification: false,
		claimBoundary: MECHANISM_CLAIM_BOUNDARY,
		...fields,
	};
}

function validateKeyList(rawList, fieldLabel, forbiddenKeys, itemErrors) {
	const keys = [];
	if (!Array.isArray(rawList) || rawList.length === 0) {
		itemErrors.push(`${fieldLabel} must be a non-empty array of observation keys`);
		return keys;
	}
	const seen = new Set();
	for (const key of rawList) {
		if (!isObservationKey(key)) {
			itemErrors.push(`${fieldLabel} contains invalid key ${describeValue(key)}`);
			continue;
		}
		if (key === MECHANISM_COUNTERS_ENVELOPE_KEY) {
			itemErrors.push(
				`${fieldLabel} cannot use reserved checkpoint envelope key "${MECHANISM_COUNTERS_ENVELOPE_KEY}"`,
			);
			continue;
		}
		if (forbiddenKeys.has(key)) {
			itemErrors.push(`${fieldLabel} key "${key}" overlaps a reserved observation key`);
			continue;
		}
		if (seen.has(key)) {
			itemErrors.push(`${fieldLabel} contains duplicate key "${key}"`);
			continue;
		}
		seen.add(key);
		keys.push(key);
	}
	return keys;
}

/**
 * Validate optional `mechanismChecks` declarations before executing a diagnostic
 * or exploratory run. Omitted (`undefined`) declarations return `declared: false`
 * with zero errors for full backward compatibility.
 */
export function validateMechanismChecks(mechanismChecks) {
	if (mechanismChecks === undefined) {
		return { valid: true, declared: false, errors: [], checks: [] };
	}
	const errors = [];
	const checks = [];
	if (!Array.isArray(mechanismChecks) || mechanismChecks.length === 0) {
		return {
			valid: false,
			declared: true,
			errors: ['manifest.mechanismChecks must be a non-empty array when provided'],
			checks,
		};
	}

	const seenIds = new Set();
	for (let i = 0; i < mechanismChecks.length; i += 1) {
		const raw = mechanismChecks[i];
		const prefix = `manifest.mechanismChecks[${i}]`;
		if (!isPlainObject(raw)) {
			errors.push(`${prefix} must be a plain object`);
			continue;
		}
		const itemErrors = [];

		const id = isNonEmptyString(raw.id) ? raw.id.trim() : null;
		if (!id) itemErrors.push(`${prefix}.id must be a non-empty string`);
		else if (seenIds.has(id)) itemErrors.push(`duplicate mechanismCheck id "${id}"`);
		else seenIds.add(id);
		const label = id ? `mechanismCheck "${id}"` : prefix;

		const unknownFields = Object.keys(raw).filter((k) => !ALLOWED_CHECK_FIELDS.has(k));
		if (unknownFields.length > 0) {
			itemErrors.push(
				`${label} contains unknown field(s): ${unknownFields.join(', ')} (allowed: ${MECHANISM_CHECK_ALLOWED_FIELDS.join(', ')})`,
			);
		}

		let observation = null;
		if (!isObservationKey(raw.observation)) {
			itemErrors.push(`${label}.observation must be a non-empty trimmed string`);
		} else if (raw.observation === MECHANISM_COUNTERS_ENVELOPE_KEY) {
			itemErrors.push(
				`${label}.observation cannot use reserved checkpoint envelope key "${MECHANISM_COUNTERS_ENVELOPE_KEY}"`,
			);
		} else {
			observation = raw.observation;
		}

		const validMinCount = Number.isSafeInteger(raw.minCount) && raw.minCount >= 1;
		if (!validMinCount) {
			itemErrors.push(
				`${label}.minCount must be a safe integer >= 1 (got ${describeValue(raw.minCount)})`,
			);
		}

		const mode = raw.mode === undefined ? 'deterministic' : raw.mode;
		const validMode = typeof mode === 'string' && MECHANISM_CHECK_MODES.includes(mode);
		if (!validMode) {
			itemErrors.push(
				`${label}.mode must be one of ${MECHANISM_CHECK_MODES.join(', ')} (got ${describeValue(mode)})`,
			);
		}

		if (raw.description !== undefined && !isNonEmptyString(raw.description)) {
			itemErrors.push(`${label}.description must be a non-empty string when provided`);
		}

		let totalObservation = null;
		if (raw.totalObservation !== undefined) {
			if (!isObservationKey(raw.totalObservation)) {
				itemErrors.push(`${label}.totalObservation must be a non-empty trimmed string`);
			} else if (raw.totalObservation === MECHANISM_COUNTERS_ENVELOPE_KEY) {
				itemErrors.push(
					`${label}.totalObservation cannot use reserved checkpoint envelope key "${MECHANISM_COUNTERS_ENVELOPE_KEY}"`,
				);
			} else if (observation && raw.totalObservation === observation) {
				itemErrors.push(`${label}.totalObservation must differ from observation "${observation}"`);
			} else {
				totalObservation = raw.totalObservation;
			}
		}

		const disjointObservations =
			raw.disjointObservations === undefined
				? []
				: validateKeyList(
						raw.disjointObservations,
						`${label}.disjointObservations`,
						new Set([observation, totalObservation].filter(Boolean)),
						itemErrors,
					);

		let exhaustiveDisjoint = false;
		if (raw.exhaustiveDisjoint !== undefined) {
			if (typeof raw.exhaustiveDisjoint !== 'boolean') {
				itemErrors.push(`${label}.exhaustiveDisjoint must be a boolean when provided`);
			} else if (raw.exhaustiveDisjoint) {
				if (!totalObservation || disjointObservations.length === 0) {
					itemErrors.push(
						`${label}.exhaustiveDisjoint requires both totalObservation and disjointObservations`,
					);
				} else {
					exhaustiveDisjoint = true;
				}
			}
		}

		const prerequisiteObservations =
			raw.prerequisiteObservations === undefined
				? []
				: validateKeyList(
						raw.prerequisiteObservations,
						`${label}.prerequisiteObservations`,
						new Set([observation].filter(Boolean)),
						itemErrors,
					);

		let minExposure = null;
		if (raw.minExposure !== undefined) {
			if (validMode && mode !== 'probabilistic') {
				itemErrors.push(`${label}.minExposure is only valid when mode is "probabilistic"`);
			}
			if (!totalObservation) {
				itemErrors.push(`${label}.minExposure requires totalObservation to be declared`);
			}
			if (!Number.isSafeInteger(raw.minExposure) || raw.minExposure < 1) {
				itemErrors.push(
					`${label}.minExposure must be a safe integer >= 1 (got ${describeValue(raw.minExposure)})`,
				);
			} else if (validMinCount && raw.minExposure < raw.minCount) {
				itemErrors.push(
					`${label}.minExposure (${raw.minExposure}) cannot be smaller than minCount (${raw.minCount})`,
				);
			} else {
				minExposure = raw.minExposure;
			}
		}

		errors.push(...itemErrors);
		checks.push({
			id: id ?? `index-${i}`,
			observation,
			minCount: validMinCount ? raw.minCount : null,
			mode: validMode ? mode : null,
			totalObservation,
			disjointObservations,
			exhaustiveDisjoint,
			prerequisiteObservations,
			minExposure,
			description: isNonEmptyString(raw.description) ? raw.description.trim() : null,
			valid: itemErrors.length === 0,
			errors: itemErrors,
		});
	}

	return { valid: errors.length === 0, declared: true, errors, checks };
}

/**
 * Extract observed mechanism counters under the explicit two-form contract:
 * 1. Checkpoint envelope: plain object with own reserved property `mechanismCounters`.
 *    Always unwraps `payload.mechanismCounters` unconditionally so outer properties
 *    (e.g. `row` or outer numeric fields) can never satisfy declared checks; malformed
 *    `mechanismCounters` values propagate to fail closed.
 * 2. Flat counter map: plain object (ordinary or null-prototype) without
 *    `mechanismCounters` and without nested object/container properties.
 */
export function extractMechanismCounters(payload) {
	if (isPlainObject(payload) && Object.hasOwn(payload, MECHANISM_COUNTERS_ENVELOPE_KEY)) {
		return payload[MECHANISM_COUNTERS_ENVELOPE_KEY];
	}
	return payload;
}

function readObservedCounter(counters, key) {
	if (!Object.hasOwn(counters, key) || counters[key] === undefined) {
		return { state: 'missing', key };
	}
	const value = counters[key];
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return {
			state: 'invalid',
			key,
			reason: `counter "${key}" must be a finite non-negative integer (got ${describeValue(value)})`,
		};
	}
	if (value < 0) {
		return { state: 'invalid', key, reason: `counter "${key}" is negative (${value})` };
	}
	if (!Number.isSafeInteger(value)) {
		return {
			state: 'invalid',
			key,
			reason: `counter "${key}" must be a safe integer (got ${value})`,
		};
	}
	return { state: 'ok', key, value };
}

function checkMeta(check) {
	return {
		id: check.id,
		observation: check.observation,
		minCount: check.minCount,
		mode: check.mode,
		description: check.description,
		totalObservation: check.totalObservation,
		minExposure: check.minExposure,
	};
}

function evaluateSingleCheck(check, counters) {
	const primary = readObservedCounter(counters, check.observation);
	const total = check.totalObservation
		? readObservedCounter(counters, check.totalObservation)
		: null;
	const disjoint = check.disjointObservations.map((k) => readObservedCounter(counters, k));
	const prereqs = check.prerequisiteObservations.map((k) => readObservedCounter(counters, k));

	const reads = [primary, total, ...disjoint, ...prereqs].filter(Boolean);
	const invalidReads = reads.filter((r) => r.state === 'invalid');
	const missingReads = reads.filter((r) => r.state === 'missing');
	const meta = checkMeta(check);

	if (invalidReads.length > 0) {
		const parts = invalidReads.map((r) => r.reason);
		if (missingReads.length > 0)
			parts.push(`missing: ${missingReads.map((r) => r.key).join(', ')}`);
		return {
			...meta,
			status: 'invalid-evidence',
			reasonCode: 'invalid-counter-value',
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-invalid-evidence',
			observed: primary.state === 'ok' ? primary.value : null,
			total: total?.state === 'ok' ? total.value : null,
			invalidObservations: invalidReads.map((r) => r.key),
			missingObservations: missingReads.map((r) => r.key),
			reason: parts.join('; '),
			action: 'fix counter instrumentation or observation serialization before repeating runs',
		};
	}

	if (missingReads.length > 0) {
		const missingKeys = missingReads.map((r) => r.key);
		return {
			...meta,
			status: 'missing-evidence',
			reasonCode: 'missing-observation',
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-missing-evidence',
			observed: primary.state === 'ok' ? primary.value : null,
			total: total?.state === 'ok' ? total.value : null,
			missingObservations: missingKeys,
			reason: `missing required observation counter(s): ${missingKeys.join(', ')}`,
			action: `emit ${missingKeys.join(', ')} in diagnostic observations before repeating runs`,
		};
	}

	const observed = primary.value;
	const totalVal = total ? total.value : null;
	const disjointCounts = Object.fromEntries(disjoint.map((d) => [d.key, d.value]));
	const prerequisiteCounts = Object.fromEntries(prereqs.map((p) => [p.key, p.value]));
	const unmetPrerequisites = prereqs.filter((p) => p.value === 0).map((p) => p.key);

	const contradictions = [];
	if (totalVal !== null && observed > totalVal) {
		contradictions.push(
			`observed ${check.observation}=${observed} exceeds total ${check.totalObservation}=${totalVal}`,
		);
	}
	if (disjoint.length > 0) {
		let disjointSum = 0;
		let overflow = false;
		for (const d of disjoint) {
			if (!Number.isSafeInteger(disjointSum + d.value)) {
				overflow = true;
				break;
			}
			disjointSum += d.value;
		}
		if (overflow || !Number.isSafeInteger(observed + disjointSum)) {
			contradictions.push(
				`sum of ${check.observation} and disjoint observations exceeds safe integer range`,
			);
		} else if (totalVal !== null) {
			const combined = observed + disjointSum;
			if (combined > totalVal) {
				contradictions.push(
					`sum of ${check.observation} (${observed}) + disjoint (${disjointSum}) = ${combined} exceeds total ${check.totalObservation}=${totalVal}`,
				);
			} else if (check.exhaustiveDisjoint && combined !== totalVal) {
				contradictions.push(
					`exhaustive partition ${check.observation} (${observed}) + disjoint (${disjointSum}) = ${combined} does not equal total ${check.totalObservation}=${totalVal}`,
				);
			}
		}
	}
	if (observed > 0 && unmetPrerequisites.length > 0) {
		contradictions.push(
			`${check.observation}=${observed} > 0 contradicts zero prerequisite observation(s): ${unmetPrerequisites.join(', ')}`,
		);
	}

	if (contradictions.length > 0) {
		return {
			...meta,
			status: 'invalid-evidence',
			reasonCode: 'contradictory-evidence',
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-invalid-evidence',
			observed,
			total: totalVal,
			disjointCounts,
			prerequisiteCounts,
			reason: contradictions.join('; '),
			action: 'audit counter accounting and lifecycle instrumentation before trusting results',
		};
	}

	const siblingEntries = Object.entries(disjointCounts);
	const detailParts = [
		totalVal !== null ? `${observed}/${totalVal} of ${check.totalObservation}` : null,
		siblingEntries.length > 0
			? `siblings: ${siblingEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`
			: null,
	].filter(Boolean);
	const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join('; ')})` : '';

	if (observed < check.minCount) {
		let reasonCode;
		let stopExploratory;
		let exploratoryAction;
		let action;

		if (totalVal === 0) {
			reasonCode = 'zero-exposure';
			stopExploratory = true;
			exploratoryAction = 'stop-unexercised';
			action = `total exposure ${check.totalObservation}=0; fix workload/stimulus so trials actually execute before repeating`;
		} else if (unmetPrerequisites.length > 0) {
			reasonCode = 'prerequisite-unexercised';
			stopExploratory = true;
			exploratoryAction = 'stop-unexercised';
			action = `prerequisite lifecycle observation(s) never reached (${unmetPrerequisites.join(', ')}=0); fix lifecycle timing/setup before repeating`;
		} else if (check.mode === 'deterministic') {
			reasonCode = observed === 0 ? 'mechanism-unexercised' : 'below-min-count';
			stopExploratory = true;
			exploratoryAction = 'stop-unexercised';
			action = `deterministic mechanism did not reach ${check.observation} >= ${check.minCount}; fix setup/trigger before commissioning additional repetitions`;
		} else if (check.minExposure !== null && totalVal !== null && totalVal >= check.minExposure) {
			reasonCode = observed === 0 ? 'mechanism-unexercised' : 'below-min-count';
			stopExploratory = true;
			exploratoryAction = 'stop-exposure-exhausted';
			action = `probabilistic mechanism stayed below ${check.minCount} after ${totalVal} >= minExposure=${check.minExposure} trials; inspect reachability before spending more runs`;
		} else {
			reasonCode = observed === 0 ? 'mechanism-unexercised' : 'below-min-count';
			stopExploratory = false;
			exploratoryAction = 'continue-exposure';
			action =
				check.minExposure !== null
					? `probabilistic event; continue exposure until ${check.observation} >= ${check.minCount} or ${check.totalObservation} >= ${check.minExposure}`
					: `probabilistic event; repeated exposure is necessary before concluding ${check.observation} is unreachable`;
		}

		const prereqNote =
			unmetPrerequisites.length > 0
				? `; unmet prerequisites: ${unmetPrerequisites.map((k) => `${k}=0`).join(', ')}`
				: '';
		const exposureNote =
			check.mode === 'probabilistic' && check.minExposure !== null
				? `; minExposure=${check.minExposure}`
				: '';

		return {
			...meta,
			status: 'unexercised',
			reasonCode,
			exercised: false,
			stopExploratory,
			exploratoryAction,
			observed,
			total: totalVal,
			shortfall: check.minCount - observed,
			disjointCounts,
			prerequisiteCounts,
			unmetPrerequisites,
			reason: `observed ${check.observation}=${observed} < minCount=${check.minCount}${detailSuffix}${prereqNote}${exposureNote}`,
			action,
		};
	}

	return {
		...meta,
		status: 'exercised',
		reasonCode: 'mechanism-exercised',
		exercised: true,
		stopExploratory: false,
		exploratoryAction: 'proceed',
		observed,
		total: totalVal,
		disjointCounts,
		prerequisiteCounts,
		unmetPrerequisites: [],
		reason: `observed ${check.observation}=${observed} >= minCount=${check.minCount}${detailSuffix}`,
		action: null,
	};
}

/**
 * Pure evaluator for declared `mechanismChecks` against observed diagnostic
 * exercise counters.
 *
 * Missing, negative, non-finite, non-integer, malformed or contradictory
 * evidence never produces `status: 'exercised'`.
 */
export function evaluateMechanismChecks(manifestOrChecks, observations) {
	const isManifestObj = isPlainObject(manifestOrChecks);
	const manifestId =
		isManifestObj && isNonEmptyString(manifestOrChecks.id) ? manifestOrChecks.id : null;
	const zeroCounts = { exercised: 0, unexercised: 0, missingEvidence: 0, invalidEvidence: 0 };

	if (isManifestObj && manifestOrChecks.mechanismChecks === undefined) {
		return makeResult({
			status: 'not-declared',
			reasonCode: 'no-mechanism-checks-declared',
			reasonCodes: [],
			exercised: null,
			stopExploratory: false,
			exploratoryAction: 'no-checks-declared',
			manifestId,
			checks: [],
			counts: zeroCounts,
			reasons: [],
		});
	}

	const rawChecks = isManifestObj
		? manifestOrChecks.mechanismChecks
		: Array.isArray(manifestOrChecks)
			? manifestOrChecks
			: null;

	const decl =
		rawChecks === null
			? {
					valid: false,
					errors: [
						'manifest or mechanismChecks declaration must be a plain object or non-empty array',
					],
				}
			: validateMechanismChecks(rawChecks);

	if (!decl.valid) {
		return makeResult({
			status: 'invalid-evidence',
			reasonCode: 'invalid-declaration',
			reasonCodes: ['invalid-declaration'],
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-invalid-evidence',
			manifestId,
			declarationErrors: decl.errors,
			checks: [],
			counts: zeroCounts,
			reasons: [...decl.errors],
		});
	}

	if (observations === null || observations === undefined) {
		const checks = decl.checks.map((check) => ({
			...checkMeta(check),
			status: 'missing-evidence',
			reasonCode: 'missing-observations',
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-missing-evidence',
			observed: null,
			total: null,
			missingObservations: [check.observation],
			reason: 'no observation counter object was provided',
			action: 'supply observed mechanism counters from the diagnostic run before repeating',
		}));
		return makeResult({
			status: 'missing-evidence',
			reasonCode: 'missing-observations',
			reasonCodes: ['missing-observations'],
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-missing-evidence',
			manifestId,
			checks,
			counts: { ...zeroCounts, missingEvidence: checks.length },
			reasons: ['no observation counter object was provided'],
		});
	}

	const makeMalformedResult = (reason, action) => {
		const checks = decl.checks.map((check) => ({
			...checkMeta(check),
			status: 'invalid-evidence',
			reasonCode: 'malformed-observations',
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-invalid-evidence',
			observed: null,
			total: null,
			reason,
			action,
		}));
		return makeResult({
			status: 'invalid-evidence',
			reasonCode: 'malformed-observations',
			reasonCodes: ['malformed-observations'],
			exercised: false,
			stopExploratory: true,
			exploratoryAction: 'stop-invalid-evidence',
			manifestId,
			checks,
			counts: { ...zeroCounts, invalidEvidence: checks.length },
			reasons: [reason],
		});
	};

	if (!isPlainObject(observations)) {
		const kind = describeContainerKind(observations);
		return makeMalformedResult(
			`observations must be a plain object mapping counter names to non-negative integers (got ${kind})`,
			'fix diagnostic counter serialization to emit a plain key->count object',
		);
	}

	if (Object.hasOwn(observations, MECHANISM_COUNTERS_ENVELOPE_KEY)) {
		return makeMalformedResult(
			`observations contains reserved checkpoint envelope field "${MECHANISM_COUNTERS_ENVELOPE_KEY}"; unwrap checkpoint envelopes with extractMechanismCounters() before evaluation`,
			'pass a flat counter map or unwrap the checkpoint envelope via extractMechanismCounters() so outer properties cannot satisfy checks',
		);
	}

	const declaredKeys = new Set();
	for (const check of decl.checks) {
		declaredKeys.add(check.observation);
		if (check.totalObservation) declaredKeys.add(check.totalObservation);
		for (const k of check.disjointObservations) declaredKeys.add(k);
		for (const k of check.prerequisiteObservations) declaredKeys.add(k);
	}
	const nestedNonCounterKeys = Object.keys(observations).filter((k) => {
		if (declaredKeys.has(k)) return false;
		const v = observations[k];
		return (v !== null && typeof v === 'object') || typeof v === 'function';
	});
	if (nestedNonCounterKeys.length > 0) {
		return makeMalformedResult(
			`flat counter map contains nested non-counter property(ies): ${nestedNonCounterKeys.join(', ')} (checkpoint payloads must wrap counters under "${MECHANISM_COUNTERS_ENVELOPE_KEY}")`,
			'emit a flat key->count map or wrap counters under the reserved mechanismCounters checkpoint field',
		);
	}

	const checks = decl.checks.map((check) => evaluateSingleCheck(check, observations));
	const counts = {
		exercised: checks.filter((c) => c.status === 'exercised').length,
		unexercised: checks.filter((c) => c.status === 'unexercised').length,
		missingEvidence: checks.filter((c) => c.status === 'missing-evidence').length,
		invalidEvidence: checks.filter((c) => c.status === 'invalid-evidence').length,
	};

	const status =
		counts.invalidEvidence > 0
			? 'invalid-evidence'
			: counts.missingEvidence > 0
				? 'missing-evidence'
				: counts.unexercised > 0
					? 'unexercised'
					: 'exercised';

	const stopExploratory = checks.some((c) => c.stopExploratory);
	let exploratoryAction = 'proceed';
	if (status === 'invalid-evidence') exploratoryAction = 'stop-invalid-evidence';
	else if (status === 'missing-evidence') exploratoryAction = 'stop-missing-evidence';
	else if (status === 'unexercised') {
		if (!stopExploratory) {
			exploratoryAction = 'continue-exposure';
		} else {
			const stopping = checks.filter((c) => c.stopExploratory);
			exploratoryAction = stopping.every((c) => c.exploratoryAction === 'stop-exposure-exhausted')
				? 'stop-exposure-exhausted'
				: 'stop-unexercised';
		}
	}

	const primaryCheck = checks.find((c) => c.status === status) ?? checks[0];
	const reasonCode = status === 'exercised' ? 'mechanism-exercised' : primaryCheck.reasonCode;
	const reasonCodes = [
		...new Set(checks.filter((c) => c.status !== 'exercised').map((c) => c.reasonCode)),
	];
	const reasons = checks
		.filter((c) => c.status !== 'exercised')
		.map((c) => `${c.id} (${c.reasonCode}): ${c.reason}`);

	return makeResult({
		status,
		reasonCode,
		reasonCodes,
		exercised: status === 'exercised',
		stopExploratory,
		exploratoryAction,
		manifestId,
		checks,
		counts,
		reasons,
	});
}

/** Actionable human-readable summary for a mechanism-exercise evaluation. */
export function formatMechanismExerciseReport(evaluation) {
	const lines = [];
	const label = evaluation.manifestId ?? 'unnamed';
	lines.push(
		`QEI Mechanism Exercise · ${label} · ${evaluation.status.toUpperCase()} (${evaluation.exploratoryAction})`,
	);
	if (evaluation.status === 'not-declared') {
		lines.push('  no mechanismChecks declared in manifest (existing manifest behavior unchanged)');
		return lines.join('\n');
	}
	lines.push(
		'  scope            : experimental relevance only (does not establish correctness, performance, or qualification)',
	);
	const guidance =
		evaluation.exploratoryAction === 'proceed'
			? 'PROCEED — intended mechanism(s) exercised; experimental relevance established'
			: evaluation.exploratoryAction === 'continue-exposure'
				? 'CONTINUE EXPOSURE — probabilistic mechanism needs further exposure before concluding unreachable'
				: evaluation.exploratoryAction === 'stop-exposure-exhausted'
					? 'STOP — probabilistic exposure floor reached without exercising mechanism; inspect reachability before repeating'
					: evaluation.exploratoryAction === 'stop-missing-evidence'
						? 'STOP — required exercise observations are missing; fix instrumentation before repeating'
						: evaluation.exploratoryAction === 'stop-invalid-evidence'
							? 'STOP — observations or declaration are invalid/contradictory; audit before repeating'
							: 'STOP — deterministic mechanism was not exercised; fix setup/trigger before commissioning additional repetitions';
	lines.push(`  exploratory rule : ${guidance}`);
	const c = evaluation.counts;
	lines.push(
		`  checks           : ${c.exercised} exercised, ${c.unexercised} unexercised, ${c.missingEvidence} missing, ${c.invalidEvidence} invalid`,
	);
	if (evaluation.declarationErrors?.length > 0) {
		for (const err of evaluation.declarationErrors) {
			lines.push(`    [invalid-declaration] ${err}`);
		}
	} else if (evaluation.checks.length === 0 && evaluation.reasons?.length > 0) {
		for (const reason of evaluation.reasons) {
			lines.push(`    [${evaluation.reasonCode}] ${reason}`);
		}
	}
	for (const check of evaluation.checks) {
		lines.push(
			`    [${check.status}] ${check.id} (${check.mode ?? 'unknown'}, ${check.reasonCode})`,
		);
		lines.push(`      ${check.reason}`);
		if (check.action) lines.push(`      action: ${check.action}`);
	}
	return lines.join('\n');
}
