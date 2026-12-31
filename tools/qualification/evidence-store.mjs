/**
 * Fine-grained numerical evidence store with explicit compatibility boundaries
 * and sufficient-statistic replay (Workstream 4).
 *
 * Extends QEI's fail-closed provenance model to numerical campaigns (CP05-17):
 * - Preserves raw per-replicate sufficient statistics (sums, positive roots,
 *   largest absolute root, absolute mass, squared sums, optional covariance)
 *   under content-addressed immutable records.
 * - Allows reader and statistical-analysis changes to replay in milliseconds
 *   without repeating simulation.
 * - Supports component-level invalidation for isolated physical operators and
 *   fixtures when strata explicitly declare their component dependencies.
 * - Fails closed (refuses reuse) on ANY subtle change to sampling support,
 *   normalization, path ownership, random addresses/namespaces, proposal
 *   versions, measurement definitions, simulator core, or unverified platform
 *   changes.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { sha256, stableJson, writeJsonAtomic } from './qei.mjs';

export const EVIDENCE_FORMAT = 'biskiq-numerical-evidence/1';

/**
 * Explicit compatibility boundary table across the eight experimental change classes.
 * Used both as machine-readable policy and as documentation/audit authority.
 */
export const CHANGE_CLASS_POLICY = {
	'reader-reporting': {
		reuseSimulation: true,
		scope: 'all',
		note: 'Reader/formatting changes replay stored sufficient statistics without rerunning simulation.',
	},
	'statistical-analysis': {
		reuseSimulation: true,
		scope: 'all',
		note: 'Judge/statistic updates replay verified sufficient statistics; records reader version separately.',
	},
	'simulator-core': {
		reuseSimulation: false,
		scope: 'same-simulator',
		note: 'Invalidates all outputs produced by the changed simulator; preserves independent references from other simulators.',
	},
	'physical-operator': {
		reuseSimulation: false,
		scope: 'dependent-strata',
		note: 'Invalidates only strata/witnesses whose declared component dependencies include the changed operator; disjoint strata remain reusable.',
	},
	'fixture-material': {
		reuseSimulation: false,
		scope: 'dependent-strata',
		note: 'Invalidates only strata/witnesses referencing the changed fixture, geometry, sensor, or material.',
	},
	'sampling-allocation': {
		reuseSimulation: false,
		scope: 'all-affected',
		note: 'Fail-closed invalidation: changes to support, normalization, ownership, RNG address, proposal, or allocation never silently reuse prior draws.',
	},
	'production-impl': {
		reuseSimulation: false,
		scope: 'candidate-and-mounted',
		note: 'Invalidates candidate and mounted records; preserves independent physical references whose generator shares no production code.',
	},
	'hardware-compiler': {
		reuseSimulation: false,
		scope: 'timing-and-unverified-numeric',
		note: 'Always invalidates timing/device records; numerical records fail closed unless platform/compiler provenance matches.',
	},
};

const REQUIRED_PROVENANCE_KEYS = [
	'problem',
	'role', // 'candidate' | 'independent-reference'
	'simulatorDigest',
	'fixtureDigest',
	'measurementDef',
	'platform',
	'sampling',
];

const REQUIRED_SAMPLING_KEYS = [
	'support',
	'normalization',
	'ownership',
	'rngNamespace',
	'proposalVersion',
	'budget',
	'replicates',
];

/** Validate provenance completeness; throws fail-closed on any missing boundary field. */
export function assertValidProvenance(provenance) {
	if (!provenance || typeof provenance !== 'object') {
		throw new Error('provenance must be an object');
	}
	for (const key of REQUIRED_PROVENANCE_KEYS) {
		if (provenance[key] === undefined || provenance[key] === null || provenance[key] === '') {
			throw new Error(`numerical evidence provenance lacks required field "${key}"`);
		}
	}
	if (!['candidate', 'independent-reference'].includes(provenance.role)) {
		throw new Error(`invalid provenance.role "${provenance.role}"`);
	}
	const s = provenance.sampling;
	if (!s || typeof s !== 'object') {
		throw new Error('provenance.sampling must be an object');
	}
	for (const key of REQUIRED_SAMPLING_KEYS) {
		if (s[key] === undefined || s[key] === null || s[key] === '') {
			throw new Error(`provenance.sampling lacks required boundary field "${key}"`);
		}
	}
	if (!Number.isInteger(s.replicates) || s.replicates < 2) {
		throw new Error(`provenance.sampling.replicates must be an integer >= 2 (got ${s.replicates})`);
	}
	if (!(Number(s.budget) > 0)) {
		throw new Error(`provenance.sampling.budget must be positive (got ${s.budget})`);
	}
	if (
		provenance.components !== undefined &&
		(typeof provenance.components !== 'object' || Array.isArray(provenance.components))
	) {
		throw new Error('provenance.components must be a plain object mapping componentId -> digest');
	}
}

/**
 * Validate sufficient statistics for every stratum and replicate.
 * Enforces the CP05/WS6 invariants:
 * - exact replicate count, finite values, non-negative positiveRoots / maxAbsRoot / absMass;
 * - max(maxAbsRoot, |sum|) <= absMass * (1 + 1e-9);
 * - positive part <= positiveRoots * maxAbsRoot + 1e-9 * absMass.
 */
export function assertValidSufficientStats(strata, expectedReplicates) {
	if (!strata || typeof strata !== 'object' || Object.keys(strata).length === 0) {
		throw new Error('strata must be a non-empty object');
	}
	for (const [stratumId, entry] of Object.entries(strata)) {
		if (!Array.isArray(entry.replicates) || entry.replicates.length !== expectedReplicates) {
			throw new Error(
				`stratum "${stratumId}" expected ${expectedReplicates} replicates, got ${entry?.replicates?.length}`,
			);
		}
		for (let r = 0; r < entry.replicates.length; r += 1) {
			const rep = entry.replicates[r];
			const { sum, positiveRoots, maxAbsRoot, absMass } = rep ?? {};
			if (
				!Number.isFinite(sum) ||
				!Number.isInteger(positiveRoots) ||
				positiveRoots < 0 ||
				!Number.isFinite(maxAbsRoot) ||
				maxAbsRoot < 0 ||
				!Number.isFinite(absMass) ||
				absMass < 0
			) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} has malformed or non-finite statistics`,
				);
			}
			if (absMass === 0) {
				if (sum !== 0 || maxAbsRoot !== 0 || positiveRoots !== 0) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} has zero absMass with non-zero fields`,
					);
				}
				continue;
			}
			if (Math.max(maxAbsRoot, Math.abs(sum)) > absMass * (1 + 1e-9)) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} violates |sum|,maxAbsRoot <= absMass`,
				);
			}
			const positivePart = 0.5 * (absMass + sum);
			if (positivePart > positiveRoots * maxAbsRoot + 1e-9 * absMass) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} violates positive mass <= positiveRoots * maxAbsRoot`,
				);
			}
			if (positiveRoots > 0 && positivePart <= 0) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} reports positiveRoots=${positiveRoots} with non-positive mass`,
				);
			}
		}
	}
}

/**
 * Determine whether stored numerical evidence can safely be reused under
 * `currentProvenance` for a target `stratumId` (or whole campaign if null).
 *
 * Fails closed on any unknown or mismatched field. Reader/statistical version
 * is deliberately excluded from the simulation provenance so updated readers
 * can replay verified sufficient statistics safely.
 */
export function checkReuseCompatibility(
	storedProvenance,
	currentProvenance,
	requiredComponents = null,
) {
	const reasons = [];
	const invalidatedComponents = [];
	try {
		assertValidProvenance(storedProvenance);
		assertValidProvenance(currentProvenance);
	} catch (error) {
		return {
			reusable: false,
			reasons: [`invalid provenance: ${error.message}`],
			invalidatedComponents: [],
		};
	}

	// Core non-negotiable simulation boundary checks
	for (const key of [
		'problem',
		'role',
		'simulatorDigest',
		'fixtureDigest',
		'measurementDef',
		'platform',
	]) {
		if (stableJson(storedProvenance[key]) !== stableJson(currentProvenance[key])) {
			reasons.push(`changed: ${key}`);
		}
	}

	// Subtle sampling/measure/ownership/RNG boundary checks — NEVER allow silent reuse
	for (const key of REQUIRED_SAMPLING_KEYS) {
		if (
			stableJson(storedProvenance.sampling[key]) !== stableJson(currentProvenance.sampling[key])
		) {
			reasons.push(`changed: sampling.${key}`);
		}
	}
	// Fail closed on any extra keys added or removed in sampling
	for (const key of new Set([
		...Object.keys(storedProvenance.sampling),
		...Object.keys(currentProvenance.sampling),
	])) {
		if (REQUIRED_SAMPLING_KEYS.includes(key)) continue;
		if (
			stableJson(storedProvenance.sampling[key]) !== stableJson(currentProvenance.sampling[key])
		) {
			reasons.push(`changed: sampling.${key}`);
		}
	}

	// Component-level operator/material dependency checks
	const storedComp = storedProvenance.components ?? {};
	const currentComp = currentProvenance.components ?? {};
	const checked =
		Array.isArray(requiredComponents) && requiredComponents.length > 0
			? requiredComponents
			: [...new Set([...Object.keys(storedComp), ...Object.keys(currentComp)])].sort();
	for (const comp of checked) {
		if (!(comp in storedComp)) {
			reasons.push(`unknown: component:${comp} not recorded`);
			invalidatedComponents.push(comp);
		} else if (!(comp in currentComp)) {
			reasons.push(`unknown: component:${comp} missing in current provenance`);
			invalidatedComponents.push(comp);
		} else if (storedComp[comp] !== currentComp[comp]) {
			reasons.push(`changed: component:${comp}`);
			invalidatedComponents.push(comp);
		}
	}

	return {
		reusable: reasons.length === 0,
		reasons,
		invalidatedComponents,
	};
}

/** Content-addressed key for a numerical evidence bundle. */
export function evidenceKey(provenance) {
	assertValidProvenance(provenance);
	return sha256(stableJson({ format: EVIDENCE_FORMAT, provenance }));
}

/**
 * Save an immutable content-addressed numerical evidence bundle containing
 * verified sufficient statistics per stratum.
 */
export function saveNumericalEvidence(root, { provenance, strata, metadata = {} }) {
	assertValidProvenance(provenance);
	assertValidSufficientStats(strata, provenance.sampling.replicates);
	const key = evidenceKey(provenance);
	const dir = join(root, 'numerical', key);
	const statsPath = join(dir, 'stats.json');
	const manifestPath = join(dir, 'manifest.json');
	const payload = stableJson({ format: EVIDENCE_FORMAT, strata });
	const digest = sha256(payload);
	const manifest = {
		format: EVIDENCE_FORMAT,
		key,
		digest,
		provenance,
		strataIds: Object.keys(strata).sort(),
		strataDependencies: Object.fromEntries(
			Object.entries(strata).map(([id, entry]) => [id, [...(entry.dependencies ?? [])].sort()]),
		),
		metadata,
		savedAt: new Date().toISOString(),
		host: hostname(),
	};
	mkdirSync(dir, { recursive: true });
	const tmp = `${statsPath}.${process.pid}.tmp`;
	writeFileSync(tmp, payload);
	renameSync(tmp, statsPath);
	writeJsonAtomic(manifestPath, manifest);
	return { key, dir, manifest };
}

/**
 * Load a numerical evidence bundle by key, verifying content SHA-256 and
 * sufficient-statistic invariants before returning. Throws on corruption.
 */
export function loadNumericalEvidence(root, key) {
	const dir = join(root, 'numerical', key);
	const statsPath = join(dir, 'stats.json');
	const manifestPath = join(dir, 'manifest.json');
	if (!existsSync(statsPath) || !existsSync(manifestPath)) {
		throw new Error(`numerical evidence ${key} not found`);
	}
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	if (manifest.format !== EVIDENCE_FORMAT) {
		throw new Error(`unsupported numerical evidence format: ${manifest.format}`);
	}
	const raw = readFileSync(statsPath, 'utf8');
	if (sha256(raw) !== manifest.digest) {
		throw new Error(`numerical evidence ${key} failed SHA-256 integrity check`);
	}
	const parsed = JSON.parse(raw);
	assertValidProvenance(manifest.provenance);
	assertValidSufficientStats(parsed.strata, manifest.provenance.sampling.replicates);
	return { manifest, strata: parsed.strata };
}

/**
 * Replay a statistical reader/judge over stored sufficient statistics without
 * re-running simulation, verifying provenance compatibility first.
 *
 * Supports partial component-level reuse: each stratum is checked against its
 * declared `dependencies` so unrelated operator edits do not force reruns of
 * unaffected strata while affected strata are strictly refused.
 */
export function replayNumericalEvidence(
	root,
	key,
	currentProvenance,
	readerFn,
	{ readerVersion = 'unspecified' } = {},
) {
	const { manifest, strata } = loadNumericalEvidence(root, key);
	const reusedStrata = {};
	const rejectedStrata = {};
	for (const [stratumId, entry] of Object.entries(strata)) {
		const deps =
			Array.isArray(entry.dependencies) && entry.dependencies.length > 0
				? entry.dependencies
				: null;
		const compat = checkReuseCompatibility(manifest.provenance, currentProvenance, deps);
		if (compat.reusable) {
			reusedStrata[stratumId] = entry;
		} else {
			rejectedStrata[stratumId] = compat.reasons;
		}
	}
	const allReusable = Object.keys(rejectedStrata).length === 0;
	const judgement =
		Object.keys(reusedStrata).length > 0
			? readerFn(reusedStrata, {
					provenance: manifest.provenance,
					readerVersion,
					partial: !allReusable,
				})
			: null;
	return {
		key,
		allReusable,
		reusedCount: Object.keys(reusedStrata).length,
		rejectedCount: Object.keys(rejectedStrata).length,
		rejectedStrata,
		readerVersion,
		judgement,
	};
}
