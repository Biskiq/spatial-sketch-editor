/**
 * Fine-grained numerical evidence store with immutable write-once storage,
 * complete provenance identity (including RNG algorithm, seeds, and expected
 * stratum completeness), strict statistical consistency checks, and explicit
 * reader sufficient-statistic contracts (Workstream 4).
 *
 * Guarantees:
 * - Write-once immutability: conflicting writes under an existing provenance key
 *   are rejected with `EVIDENCE_CONFLICT` and never overwrite stored evidence.
 * - Full manifest & payload integrity: verifies manifest self-digest, provenance
 *   key binding, stats SHA-256, expected stratum completeness, and dependency parity.
 * - Complete provenance: requires RNG algorithm, unique replicate seeds, support,
 *   normalization, ownership, RNG namespace, proposal version, budget, replicates,
 *   expected strata, fixture, simulator, measurement definition, and platform.
 * - Reader sufficient-statistic contract: `replayNumericalEvidence` explicitly
 *   checks `requiredStats` and refuses replay if stored strata do not provide
 *   every sufficient statistic the reader requires.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { sha256, stableJson, writeJsonAtomic } from './qei.mjs';

export const EVIDENCE_FORMAT = 'biskiq-numerical-evidence/2';

export const CORE_SUFFICIENT_STATS = ['sum', 'positiveRoots', 'maxAbsRoot', 'absMass'];

/**
 * Explicit compatibility boundary table across the eight experimental change classes.
 */
export const CHANGE_CLASS_POLICY = {
	'reader-reporting': {
		reuseSimulation: true,
		scope: 'all-when-stats-sufficient',
		note: 'Reader/formatting changes replay stored sufficient statistics only when every required statistic is present.',
	},
	'statistical-analysis': {
		reuseSimulation: true,
		scope: 'all-when-stats-sufficient',
		note: 'Judge/statistic updates replay verified sufficient statistics only when the new analysis needs no missing higher moments or raw paths.',
	},
	'simulator-core': {
		reuseSimulation: false,
		scope: 'same-simulator',
		note: 'Invalidates all outputs produced by the changed simulator; preserves independent references from other simulators.',
	},
	'physical-operator': {
		reuseSimulation: false,
		scope: 'dependent-strata',
		note: 'Invalidates only strata/witnesses whose declared component dependencies include the changed operator; undeclared dependencies fail closed.',
	},
	'fixture-material': {
		reuseSimulation: false,
		scope: 'dependent-strata',
		note: 'Invalidates only strata/witnesses referencing the changed fixture, geometry, sensor, or material.',
	},
	'sampling-allocation': {
		reuseSimulation: false,
		scope: 'all-affected',
		note: 'Fail-closed invalidation: changes to support, normalization, ownership, RNG algorithm/namespace/seeds, proposal, or allocation never reuse prior draws.',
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
	'role',
	'simulatorDigest',
	'fixtureDigest',
	'measurementDef',
	'platform',
	'expectedStrata',
	'sampling',
];

const REQUIRED_SAMPLING_KEYS = [
	'support',
	'normalization',
	'ownership',
	'rngAlgorithm',
	'rngNamespace',
	'seeds',
	'proposalVersion',
	'budget',
	'replicates',
];

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Validate provenance completeness including RNG algorithm, unique seeds, and expected strata. */
export function assertValidProvenance(provenance) {
	if (!isPlainObject(provenance)) {
		throw new Error('provenance must be a plain object');
	}
	for (const key of REQUIRED_PROVENANCE_KEYS) {
		if (provenance[key] === undefined || provenance[key] === null || provenance[key] === '') {
			throw new Error(`numerical evidence provenance lacks required field "${key}"`);
		}
	}
	if (!['candidate', 'independent-reference'].includes(provenance.role)) {
		throw new Error(`invalid provenance.role "${provenance.role}"`);
	}
	if (
		!Array.isArray(provenance.expectedStrata) ||
		provenance.expectedStrata.length === 0 ||
		!provenance.expectedStrata.every((id) => typeof id === 'string' && id.trim().length > 0)
	) {
		throw new Error('provenance.expectedStrata must be a non-empty array of stratum ids');
	}
	if (new Set(provenance.expectedStrata).size !== provenance.expectedStrata.length) {
		throw new Error('provenance.expectedStrata contains duplicate stratum ids');
	}

	const s = provenance.sampling;
	if (!isPlainObject(s)) {
		throw new Error('provenance.sampling must be a plain object');
	}
	for (const key of REQUIRED_SAMPLING_KEYS) {
		if (s[key] === undefined || s[key] === null || s[key] === '') {
			throw new Error(`provenance.sampling lacks required boundary field "${key}"`);
		}
	}
	if (!Number.isInteger(s.replicates) || s.replicates < 2) {
		throw new Error(`provenance.sampling.replicates must be an integer >= 2 (got ${s.replicates})`);
	}
	if (typeof s.budget !== 'number' || !Number.isFinite(s.budget) || !(s.budget > 0)) {
		throw new Error(`provenance.sampling.budget must be finite and positive (got ${s.budget})`);
	}
	if (!Array.isArray(s.seeds) || s.seeds.length !== s.replicates) {
		throw new Error(
			`provenance.sampling.seeds must be an array of length ${s.replicates} (one distinct seed per replicate)`,
		);
	}
	const seedKeys = new Set();
	for (const seed of s.seeds) {
		const ok =
			(typeof seed === 'number' && Number.isSafeInteger(seed)) ||
			(typeof seed === 'string' && seed.trim().length > 0);
		if (!ok) throw new Error(`invalid replicate seed ${JSON.stringify(seed)}`);
		const k = stableJson(seed);
		if (seedKeys.has(k))
			throw new Error(`duplicate replicate seed ${k} in provenance.sampling.seeds`);
		seedKeys.add(k);
	}

	if (provenance.components !== undefined) {
		if (!isPlainObject(provenance.components)) {
			throw new Error('provenance.components must be a plain object mapping componentId -> digest');
		}
		for (const [comp, digest] of Object.entries(provenance.components)) {
			if (typeof digest !== 'string' || !digest.trim()) {
				throw new Error(`provenance.components.${comp} must be a non-empty digest string`);
			}
		}
	}
}

/**
 * Validate sufficient statistics and completeness for every expected stratum and replicate.
 */
export function assertValidSufficientStats(strata, provenance) {
	if (!isPlainObject(strata) || Object.keys(strata).length === 0) {
		throw new Error('strata must be a non-empty plain object');
	}
	const expectedSet = new Set(provenance.expectedStrata);
	const actualSet = new Set(Object.keys(strata));
	const missing = provenance.expectedStrata.filter((id) => !actualSet.has(id));
	if (missing.length > 0) {
		throw new Error(
			`missing expected strata (${missing.length}): ${missing.slice(0, 6).join(', ')}`,
		);
	}
	const extra = Object.keys(strata).filter((id) => !expectedSet.has(id));
	if (extra.length > 0) {
		throw new Error(`undeclared extra strata (${extra.length}): ${extra.slice(0, 6).join(', ')}`);
	}

	const expectedReplicates = provenance.sampling.replicates;
	const knownComponents = provenance.components ?? {};

	for (const [stratumId, entry] of Object.entries(strata)) {
		if (!isPlainObject(entry)) throw new Error(`stratum "${stratumId}" must be a plain object`);
		if (entry.dependencies !== undefined) {
			if (
				!Array.isArray(entry.dependencies) ||
				!entry.dependencies.every((d) => typeof d === 'string' && d.trim().length > 0)
			) {
				throw new Error(`stratum "${stratumId}".dependencies must be an array of component ids`);
			}
			for (const dep of entry.dependencies) {
				if (!(dep in knownComponents)) {
					throw new Error(
						`stratum "${stratumId}" declares dependency "${dep}" absent from provenance.components`,
					);
				}
			}
		}
		if (!Array.isArray(entry.replicates) || entry.replicates.length !== expectedReplicates) {
			throw new Error(
				`stratum "${stratumId}" expected ${expectedReplicates} replicates, got ${entry?.replicates?.length}`,
			);
		}
		const seenIndices = new Set();
		const seenSeeds = new Set();
		const requireIdentity = entry.deterministic !== true;
		let hasAnyIndex = false;
		let hasAnySeed = false;
		for (let r = 0; r < entry.replicates.length; r += 1) {
			const rep = entry.replicates[r];
			if (!isPlainObject(rep)) {
				throw new Error(`stratum "${stratumId}" replicate ${r} must be an object`);
			}
			if (rep.replicateIndex !== undefined || rep.batch !== undefined) hasAnyIndex = true;
			if (rep.seed !== undefined) hasAnySeed = true;
		}
		const checkIndex = requireIdentity || hasAnyIndex;
		const checkSeed = requireIdentity || hasAnySeed;
		const provenanceSeeds = provenance.sampling.seeds;
		const provenanceSeedKeys = new Set(provenanceSeeds.map((s) => stableJson(s)));

		for (let r = 0; r < entry.replicates.length; r += 1) {
			const rep = entry.replicates[r];
			// Explicit replicate identity & seed binding (mandatory for every reusable stochastic record)
			let logicalIndex = r;
			if (checkIndex) {
				if (
					rep.replicateIndex !== undefined &&
					rep.batch !== undefined &&
					rep.replicateIndex !== rep.batch
				) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} has conflicting replicateIndex=${rep.replicateIndex} and batch=${rep.batch}`,
					);
				}
				const idx = rep.replicateIndex ?? rep.batch;
				if (!Number.isInteger(idx) || idx < 0 || idx >= expectedReplicates) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} lacks valid explicit replicateIndex/batch (got ${JSON.stringify(idx)}, expected integer in 0..${expectedReplicates - 1})`,
					);
				}
				if (seenIndices.has(idx)) {
					throw new Error(`stratum "${stratumId}" contains duplicate replicate index ${idx}`);
				}
				seenIndices.add(idx);
				logicalIndex = idx;
			}
			if (checkSeed) {
				const seedOk =
					(typeof rep.seed === 'number' && Number.isSafeInteger(rep.seed)) ||
					(typeof rep.seed === 'string' && rep.seed.trim().length > 0);
				if (!seedOk) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} lacks a valid explicit seed binding`,
					);
				}
				const seedKey = stableJson(rep.seed);
				if (seenSeeds.has(seedKey)) {
					throw new Error(`stratum "${stratumId}" contains duplicate replicate seed ${seedKey}`);
				}
				if (!provenanceSeedKeys.has(seedKey)) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} seed ${seedKey} is absent from provenance.sampling.seeds`,
					);
				}
				if (seedKey !== stableJson(provenanceSeeds[logicalIndex])) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} seed ${seedKey} does not match provenance.sampling.seeds[${logicalIndex}]`,
					);
				}
				seenSeeds.add(seedKey);
			}

			const { sum, positiveRoots, maxAbsRoot, absMass, negativeRoots, launchedRoots, sumSq } = rep;
			if (
				typeof sum !== 'number' ||
				!Number.isFinite(sum) ||
				!Number.isInteger(positiveRoots) ||
				positiveRoots < 0 ||
				typeof maxAbsRoot !== 'number' ||
				!Number.isFinite(maxAbsRoot) ||
				maxAbsRoot < 0 ||
				typeof absMass !== 'number' ||
				!Number.isFinite(absMass) ||
				absMass < 0
			) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} has malformed or non-finite statistics`,
				);
			}
			if (negativeRoots !== undefined && (!Number.isInteger(negativeRoots) || negativeRoots < 0)) {
				throw new Error(`stratum "${stratumId}" replicate ${r} has invalid negativeRoots`);
			}
			if (launchedRoots !== undefined) {
				if (!Number.isInteger(launchedRoots) || launchedRoots <= 0) {
					throw new Error(`stratum "${stratumId}" replicate ${r} has invalid launchedRoots`);
				}
				if (positiveRoots + (negativeRoots ?? 0) > launchedRoots) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} scored roots exceed launchedRoots`,
					);
				}
			}
			if (absMass === 0) {
				if (sum !== 0 || maxAbsRoot !== 0 || positiveRoots !== 0 || (negativeRoots ?? 0) !== 0) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} has zero absMass with non-zero fields`,
					);
				}
				if (sumSq !== undefined && sumSq !== 0) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} has zero absMass with non-zero sumSq`,
					);
				}
				continue;
			}
			if (!(maxAbsRoot > 0)) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} has positive absMass=${absMass} with maxAbsRoot=${maxAbsRoot}`,
				);
			}
			if (Math.max(maxAbsRoot, Math.abs(sum)) > absMass * (1 + 1e-9)) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} violates max(maxAbsRoot, |sum|) <= absMass`,
				);
			}
			const positivePart = Math.max(0, 0.5 * (absMass + sum));
			const negativePart = Math.max(0, 0.5 * (absMass - sum));
			// At least one signed side must hold the maximum-magnitude root (|x_i*| = maxAbsRoot)
			if (Math.max(positivePart, negativePart) < maxAbsRoot * (1 - 1e-9)) {
				throw new Error(
					`stratum "${stratumId}" replicate ${r} violates max(positiveMass, negativeMass) >= maxAbsRoot`,
				);
			}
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
			if (negativePart > 1e-9 * absMass) {
				if (launchedRoots !== undefined && positiveRoots >= launchedRoots) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} has negative mass=${negativePart} with zero remaining launchedRoots capacity`,
					);
				}
			}
			if (negativeRoots !== undefined) {
				if (negativePart > negativeRoots * maxAbsRoot + 1e-9 * absMass) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} violates negative mass <= negativeRoots * maxAbsRoot`,
					);
				}
				if (negativeRoots > 0 && negativePart <= 0) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} reports negativeRoots=${negativeRoots} with zero negative mass`,
					);
				}
				if (positiveRoots + negativeRoots === 0) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} has positive absMass with zero total scored roots`,
					);
				}
				if (positiveRoots === 1 && negativeRoots === 0) {
					if (Math.abs(positivePart - maxAbsRoot) > 1e-9 * absMass) {
						throw new Error(
							`stratum "${stratumId}" replicate ${r} single positive root must satisfy sum === maxAbsRoot`,
						);
					}
				}
				if (negativeRoots === 1 && positiveRoots === 0) {
					if (Math.abs(negativePart - maxAbsRoot) > 1e-9 * absMass) {
						throw new Error(
							`stratum "${stratumId}" replicate ${r} single negative root must satisfy |sum| === maxAbsRoot`,
						);
					}
				}
			}
			if (sumSq !== undefined) {
				if (typeof sumSq !== 'number' || !Number.isFinite(sumSq) || sumSq < 0) {
					throw new Error(`stratum "${stratumId}" replicate ${r} has invalid sumSq`);
				}
				// Universal single-max lower bound: sum(x_i^2) >= max(|x_i|)^2
				if (sumSq < maxAbsRoot * maxAbsRoot * (1 - 1e-9)) {
					throw new Error(`stratum "${stratumId}" replicate ${r} violates sumSq >= maxAbsRoot^2`);
				}
				// Exact Schur-convex greedy-packing upper bound for 0 <= |x_i| <= M, sum(|x_i|) = A:
				// max sum(x_i^2) = floor(A/M)*M^2 + (A - floor(A/M)*M)^2 <= A * M
				const kFull = Math.floor(absMass / maxAbsRoot);
				const rem = Math.max(0, absMass - kFull * maxAbsRoot);
				const maxPossibleSumSq = kFull * maxAbsRoot * maxAbsRoot + rem * rem;
				if (sumSq > maxPossibleSumSq * (1 + 1e-9)) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} violates upper bound sumSq <= ${maxPossibleSumSq}`,
					);
				}
				// General signed + unsigned Cauchy-Schwarz lower bound:
				// sum(x_i^2) = sum_{x>0} x_i^2 + sum_{x<0} x_i^2 >= A_+^2 / P + A_-^2 / N
				const minPosSq = positiveRoots > 0 ? (positivePart * positivePart) / positiveRoots : 0;
				const minNegSq =
					negativeRoots !== undefined && negativeRoots > 0
						? (negativePart * negativePart) / negativeRoots
						: 0;
				const minSplitSq = minPosSq + minNegSq;
				if (minSplitSq > 0 && sumSq < minSplitSq * (1 - 1e-9)) {
					throw new Error(
						`stratum "${stratumId}" replicate ${r} violates Cauchy-Schwarz second-moment lower bound`,
					);
				}
				if (launchedRoots !== undefined) {
					const minLaunchedSq = (absMass * absMass) / launchedRoots;
					if (sumSq < minLaunchedSq * (1 - 1e-9)) {
						throw new Error(
							`stratum "${stratumId}" replicate ${r} violates Cauchy-Schwarz sumSq * launchedRoots >= absMass^2`,
						);
					}
				}
			}
		}
		if (checkIndex && seenIndices.size !== expectedReplicates) {
			throw new Error(`stratum "${stratumId}" has incomplete replicate index coverage`);
		}
		if (checkSeed && seenSeeds.size !== expectedReplicates) {
			throw new Error(`stratum "${stratumId}" has incomplete replicate seed coverage`);
		}
	}
}

/**
 * Determine whether stored numerical evidence can safely be reused under
 * `currentProvenance` for a target set of required components.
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

	for (const key of [
		...new Set([...Object.keys(storedProvenance), ...Object.keys(currentProvenance)]),
	].sort()) {
		if (key === 'sampling' || key === 'components') continue;
		if (stableJson(storedProvenance[key]) !== stableJson(currentProvenance[key])) {
			reasons.push(`changed: ${key}`);
		}
	}

	for (const key of new Set([
		...Object.keys(storedProvenance.sampling),
		...Object.keys(currentProvenance.sampling),
	])) {
		if (
			stableJson(storedProvenance.sampling[key]) !== stableJson(currentProvenance.sampling[key])
		) {
			reasons.push(`changed: sampling.${key}`);
		}
	}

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

function buildCoreManifest(key, digest, provenance, strata, metadata) {
	return {
		format: EVIDENCE_FORMAT,
		key,
		digest,
		provenance,
		strataIds: Object.keys(strata).sort(),
		strataDependencies: Object.fromEntries(
			Object.keys(strata)
				.sort()
				.map((id) => [id, [...(strata[id].dependencies ?? [])].sort()]),
		),
		metadata,
	};
}

/**
 * Save an immutable, write-once content-addressed numerical evidence bundle.
 *
 * If the key already exists:
 * - Returns `{ key, dir, manifest, alreadyExists: true }` ONLY if existing
 *   stored files pass integrity checks AND match the exact payload digest.
 * - Throws `err.code = 'EVIDENCE_CONFLICT'` if existing stored data differs
 *   or is corrupted — immutable evidence is NEVER silently overwritten.
 */
export function saveNumericalEvidence(root, { provenance, strata, metadata = {} }) {
	assertValidProvenance(provenance);
	assertValidSufficientStats(strata, provenance);
	const key = evidenceKey(provenance);
	const baseDir = join(root, 'numerical');
	const dir = join(baseDir, key);
	const payload = stableJson({ format: EVIDENCE_FORMAT, strata });
	const digest = sha256(payload);
	const core = buildCoreManifest(key, digest, provenance, strata, metadata);
	const manifestDigest = sha256(stableJson(core));
	const manifest = {
		...core,
		manifestDigest,
		savedAt: new Date().toISOString(),
		host: hostname(),
	};

	const checkExisting = () => {
		let existing;
		try {
			existing = loadNumericalEvidence(root, key);
		} catch (error) {
			const err = new Error(
				`immutable numerical evidence ${key} already exists and failed integrity verification: ${error.message}`,
			);
			err.code = 'EVIDENCE_CONFLICT';
			throw err;
		}
		if (
			existing.manifest.digest !== digest ||
			existing.manifest.manifestDigest !== manifestDigest
		) {
			const err = new Error(
				`conflicting write refused for immutable numerical evidence ${key} (existing digest ${existing.manifest.digest.slice(0, 12)} != new ${digest.slice(0, 12)})`,
			);
			err.code = 'EVIDENCE_CONFLICT';
			throw err;
		}
		return { key, dir, manifest: existing.manifest, alreadyExists: true };
	};

	if (existsSync(dir)) return checkExisting();

	mkdirSync(baseDir, { recursive: true });
	const stage = join(baseDir, `.stage-${key}-${process.pid}-${randomBytes(4).toString('hex')}`);
	mkdirSync(stage, { recursive: true });
	try {
		writeFileSync(join(stage, 'stats.json'), payload);
		writeJsonAtomic(join(stage, 'manifest.json'), manifest);
		try {
			renameSync(stage, dir);
		} catch (error) {
			rmSync(stage, { recursive: true, force: true });
			if (existsSync(dir)) return checkExisting();
			throw error;
		}
		return { key, dir, manifest, alreadyExists: false };
	} catch (error) {
		rmSync(stage, { recursive: true, force: true });
		throw error;
	}
}

/**
 * Load a numerical evidence bundle by key, verifying:
 * - format version
 * - manifest self-digest (`manifestDigest`)
 * - key binding (`manifest.key === key === evidenceKey(manifest.provenance)`)
 * - payload SHA-256 (`sha256(stats.json) === manifest.digest`)
 * - expected-stratum completeness and dependency parity
 * - full statistical consistency invariants
 */
export function loadNumericalEvidence(root, key) {
	const dir = join(root, 'numerical', key);
	const statsPath = join(dir, 'stats.json');
	const manifestPath = join(dir, 'manifest.json');
	if (!existsSync(statsPath) || !existsSync(manifestPath)) {
		throw new Error(`numerical evidence ${key} not found`);
	}
	let manifest;
	try {
		manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	} catch (error) {
		throw new Error(`corrupted manifest JSON for ${key}: ${error.message}`);
	}
	if (!isPlainObject(manifest) || manifest.format !== EVIDENCE_FORMAT) {
		throw new Error(`unsupported numerical evidence format: ${manifest?.format}`);
	}
	if (manifest.key !== key) {
		throw new Error(`manifest key mismatch: expected ${key}, got ${manifest.key}`);
	}
	const core = {
		format: manifest.format,
		key: manifest.key,
		digest: manifest.digest,
		provenance: manifest.provenance,
		strataIds: manifest.strataIds,
		strataDependencies: manifest.strataDependencies,
		metadata: manifest.metadata,
	};
	if (manifest.manifestDigest !== sha256(stableJson(core))) {
		throw new Error(`numerical evidence ${key} failed manifest integrity check`);
	}
	assertValidProvenance(manifest.provenance);
	if (evidenceKey(manifest.provenance) !== key) {
		throw new Error(`manifest provenance does not hash to key ${key}`);
	}

	const raw = readFileSync(statsPath, 'utf8');
	if (sha256(raw) !== manifest.digest) {
		throw new Error(`numerical evidence ${key} failed SHA-256 integrity check`);
	}
	const parsed = JSON.parse(raw);
	if (!isPlainObject(parsed) || parsed.format !== EVIDENCE_FORMAT) {
		throw new Error(`stats payload format mismatch for ${key}`);
	}
	assertValidSufficientStats(parsed.strata, manifest.provenance);

	const actualIds = Object.keys(parsed.strata).sort();
	if (stableJson(manifest.strataIds) !== stableJson(actualIds)) {
		throw new Error(`manifest strataIds do not match stored strata for ${key}`);
	}
	const actualDeps = Object.fromEntries(
		actualIds.map((id) => [id, [...(parsed.strata[id].dependencies ?? [])].sort()]),
	);
	if (stableJson(manifest.strataDependencies) !== stableJson(actualDeps)) {
		throw new Error(`manifest strataDependencies do not match stored strata for ${key}`);
	}
	return { manifest, strata: parsed.strata };
}

/** Check whether a stratum record satisfies every sufficient statistic a reader requires. */
function missingRequiredStats(entry, requiredStats) {
	const missing = [];
	for (const stat of requiredStats) {
		if (stat === 'covariance') {
			if (entry.covariance === undefined || entry.covariance === null) missing.push('covariance');
			continue;
		}
		if (!entry.replicates.every((rep) => rep[stat] !== undefined && rep[stat] !== null)) {
			missing.push(stat);
		}
	}
	return missing;
}

/**
 * Replay a statistical reader/judge over stored sufficient statistics without
 * re-running simulation, verifying:
 * 1. Full manifest + payload SHA-256 + completeness integrity (`loadNumericalEvidence`).
 * 2. Provenance & component dependency compatibility (`checkReuseCompatibility`).
 * 3. Reader sufficient-statistic requirements (`requiredStats` — fails closed if
 *    the reader requires higher moments, covariance, or fields not stored!).
 */
export function replayNumericalEvidence(
	root,
	key,
	currentProvenance,
	readerFn,
	{ readerVersion = 'unspecified', requiredStats = CORE_SUFFICIENT_STATS } = {},
) {
	if (!Array.isArray(requiredStats) || requiredStats.length === 0) {
		throw new Error('replayNumericalEvidence requires a non-empty requiredStats declaration');
	}
	const { manifest, strata } = loadNumericalEvidence(root, key);
	const reusedStrata = {};
	const rejectedStrata = {};
	for (const [stratumId, entry] of Object.entries(strata)) {
		const deps =
			Array.isArray(entry.dependencies) && entry.dependencies.length > 0
				? entry.dependencies
				: null;
		const compat = checkReuseCompatibility(manifest.provenance, currentProvenance, deps);
		const missingStats = missingRequiredStats(entry, requiredStats);
		if (compat.reusable && missingStats.length === 0) {
			reusedStrata[stratumId] = entry;
		} else {
			rejectedStrata[stratumId] = [
				...compat.reasons,
				...missingStats.map((s) => `insufficient-statistics: missing ${s}`),
			];
		}
	}
	const allReusable = Object.keys(rejectedStrata).length === 0;
	const judgement =
		Object.keys(reusedStrata).length > 0
			? readerFn(reusedStrata, {
					provenance: manifest.provenance,
					readerVersion,
					requiredStats,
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
		requiredStats,
		judgement,
	};
}
