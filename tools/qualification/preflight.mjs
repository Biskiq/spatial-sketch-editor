#!/usr/bin/env node
/**
 * Focused experimental execution, unified retention/missing semantics, preflight
 * validation, dry-run planning, mechanism-based witness selection, and
 * failure-first stage ordering (Workstream 3).
 *
 * Unifies planner (`planExperiment`), runner (`resolveMissingSelection` /
 * `aggregateMissingOutcome`), and reporter (`evaluateWitnessRetention`) so a
 * retained failure or unstable outcome can NEVER produce a passing aggregate
 * result — including mixed retained/missing selections.
 *
 * CLI:
 *   node tools/qualification/preflight.mjs --manifest=<path> [--observations=<path>] [--json]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	attemptsFor,
	changedFiles,
	computeBase,
	evaluateWitness,
	expectedContext,
	gunzipJson,
	inventoryOf,
	pendingOf,
	planPhases,
	readRunFiles,
	retentionFor,
	stableJson,
	witnessClosure,
	witnessFingerprint,
} from './qei.mjs';
import {
	evaluateMechanismChecks,
	extractMechanismCounters,
	formatMechanismExerciseReport,
	MECHANISM_CHECK_ALLOWED_FIELDS,
	MECHANISM_CHECK_MODES,
	MECHANISM_CLAIM_BOUNDARY,
	MECHANISM_COUNTERS_ENVELOPE_KEY,
	MECHANISM_EXERCISE_STATUSES,
	validateMechanismChecks,
} from './mechanism-exercise.mjs';
import { assessControlDiscriminability, assessSampleBudget } from './stats.mjs';

export {
	evaluateMechanismChecks,
	extractMechanismCounters,
	formatMechanismExerciseReport,
	MECHANISM_CHECK_ALLOWED_FIELDS,
	MECHANISM_CHECK_MODES,
	MECHANISM_CLAIM_BOUNDARY,
	MECHANISM_COUNTERS_ENVELOPE_KEY,
	MECHANISM_EXERCISE_STATUSES,
	validateMechanismChecks,
};

// ---------------------------------------------------------------- historical cost model

/**
 * Aggregate measured per-phase wall-clock durations and failure counts from
 * existing QEI run manifests.
 */
export function phaseTimingsFromRuns(runs) {
	const samples = new Map();
	const fails = new Map();
	const timeouts = new Map();
	for (const run of runs ?? []) {
		if (run.voided) continue;
		const settleMs = run.config?.settleMs ?? 1_200_000;
		for (const phase of run.phases ?? []) {
			if (!['completed', 'failed'].includes(phase.status)) continue;
			const ms = Number(phase.elapsedMs ?? 0);
			if (!Number.isFinite(ms) || ms < 0) continue;
			if (!samples.has(phase.id)) samples.set(phase.id, []);
			samples.get(phase.id).push(ms);
			if (phase.status === 'failed') {
				fails.set(phase.id, (fails.get(phase.id) ?? 0) + 1);
			}
			if (ms >= settleMs * 0.98 && settleMs >= 60_000) {
				timeouts.set(phase.id, (timeouts.get(phase.id) ?? 0) + 1);
			}
		}
	}
	const out = {};
	for (const [id, list] of samples.entries()) {
		const sorted = [...list].sort((a, b) => a - b);
		const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
		out[id] = {
			samples: sorted.length,
			medianMs: Math.round(at(0.5)),
			p90Ms: Math.round(at(0.9)),
			maxMs: Math.round(sorted[sorted.length - 1]),
			failCount: fails.get(id) ?? 0,
			timeoutCount: timeouts.get(id) ?? 0,
			failRate: (fails.get(id) ?? 0) / sorted.length,
		};
	}
	return out;
}

// ---------------------------------------------------------------- unified retention & replay

function createCheckpointReplayer(runs, root, programme) {
	const runById = new Map((runs ?? []).map((r) => [r.runId, r]));
	const cache = new Map();
	const load = (runId, checkpoint) => {
		if (!root || !checkpoint) return null;
		const key = `${runId}/${checkpoint}`;
		if (!cache.has(key)) {
			const full = join(root, 'runs', runId, checkpoint);
			try {
				cache.set(key, existsSync(full) ? gunzipJson(readFileSync(full)) : null);
			} catch {
				cache.set(key, null);
			}
		}
		return cache.get(key);
	};
	return (witness, runId, record) => {
		if (!root) {
			return {
				verdict: record.verdict,
				gates: record.gates ?? [],
				counts: record.counts ?? {},
				replayed: false,
			};
		}
		const obs = load(runId, record.checkpoint);
		if (!obs) {
			return {
				verdict: 'not-observed',
				gates: [],
				counts: {},
				replayed: true,
				error: `checkpoint ${record.checkpoint} missing or unreadable`,
			};
		}
		const run = runById.get(runId);
		const blocked = witnessClosure(programme.PHASES, witness).find(
			(id) => run?.phases?.find((phase) => phase.id === id)?.status !== 'completed',
		);
		const blockedStatus = blocked
			? (run?.phases?.find((phase) => phase.id === blocked)?.status ?? 'not run')
			: null;
		return {
			...evaluateWitness(witness, obs, {
				blockedBy: blocked ? `${blocked} (${blockedStatus})` : null,
				pendingCapabilities: pendingOf(witness, programme.CAPABILITIES ?? {}),
			}),
			replayed: true,
		};
	};
}

/**
 * Single authoritative retention evaluator shared by planner, runner (`--missing`),
 * and report (`report.mjs`).
 *
 * Guarantees:
 * - Acceptance evidence is preferred over diagnostic evidence (a later diagnostic
 *   run never hides an acceptance record).
 * - Checkpoints are replayed with current gate code & capabilities when `root`
 *   is provided.
 * - Stability is evaluated over compatible attempts with matching action context
 *   (acceptance attempts for acceptance tier; all compatible attempts for diagnostic).
 * - Run-health (`always` lane) witnesses must pass in the retained run for
 *   `retained-pass`; unhealthy runs stay `retained-fail`.
 */
export function evaluateWitnessRetention({
	runs,
	root = null,
	programme,
	witness,
	current,
	minTier = 'acceptance',
	replayer = null,
}) {
	const { PHASES, WITNESSES, CAPABILITIES = {} } = programme;
	const runById = new Map((runs ?? []).map((r) => [r.runId, r]));
	const replay = replayer ?? createCheckpointReplayer(runs, root, programme);
	const context = expectedContext(PHASES, witness);
	const pending = pendingOf(witness, CAPABILITIES);

	const acceptance = retentionFor(runs, witness, current, { minTier: 'acceptance', context });
	const picked =
		minTier === 'acceptance'
			? acceptance
			: acceptance.retained
				? acceptance
				: retentionFor(runs, witness, current, { minTier: 'diagnostic', context });
	const { retained, explain } = picked;

	if (!retained) {
		const state = pending.length > 0 ? 'outstanding' : explain.length > 0 ? 'stale' : 'unrun';
		return {
			id: witness.id,
			state,
			skipUnderMissing: false,
			retained: null,
			tier: null,
			verdict: state === 'outstanding' ? 'outstanding' : 'not-observed',
			storedVerdict: null,
			replay: null,
			unstable: false,
			healthy: false,
			health: [],
			attempts: [],
			explain,
			pendingCapabilities: pending,
			context,
		};
	}

	const result = replay(witness, retained.runId, retained.record);
	const allAttempts = attemptsFor(runs, witness.id, current)
		.filter(({ runId }) => {
			const record = runById.get(runId)?.witnesses?.find((item) => item.id === witness.id);
			return record && stableJson(record.context) === stableJson(context);
		})
		.map(({ runId }) => {
			const record = runById.get(runId).witnesses.find((item) => item.id === witness.id);
			return {
				runId,
				tier: record.evidenceTier,
				verdict: replay(witness, runId, record).verdict,
			};
		});

	const stabilityPool =
		retained.record.evidenceTier === 'acceptance'
			? allAttempts.filter((a) => a.tier === 'acceptance')
			: allAttempts;
	const unstable = new Set(stabilityPool.map((a) => a.verdict)).size > 1;

	const healthWitnesses = WITNESSES.filter((w) => w.lane === 'always');
	const run = runById.get(retained.runId);
	const health = healthWitnesses.map((w) => {
		const rec = run?.witnesses?.find((item) => item.id === w.id);
		return { id: w.id, verdict: rec ? replay(w, retained.runId, rec).verdict : 'not-observed' };
	});
	const healthy = health.every((item) => item.verdict === 'pass');

	let state;
	let skipUnderMissing = false;
	if (unstable) {
		state = 'retained-unstable';
	} else if (result.verdict === 'pass' && healthy) {
		state = 'retained-pass';
		skipUnderMissing = true;
	} else {
		state = 'retained-fail';
	}

	return {
		id: witness.id,
		state,
		skipUnderMissing,
		retained,
		tier: retained.record.evidenceTier,
		verdict: unstable ? 'unstable' : result.verdict,
		storedVerdict: retained.record.verdict,
		replay: result,
		unstable,
		healthy,
		health,
		attempts: allAttempts,
		explain,
		pendingCapabilities: pending,
		context,
	};
}

/**
 * Resolve `--missing` selection using the exact unified retention semantics.
 *
 * Returns:
 * - `retainedPassing`: witnesses with compatible, stable, healthy passing evidence (safe to skip)
 * - `preservedFailures`: witnesses with compatible failed, unhealthy, or unstable evidence
 *   (preserved; MUST fail the overall command even if `toRun` passes!)
 * - `toRun`: witnesses without compatible evidence that need execution
 */
export function resolveMissingSelection({
	repo,
	root,
	programme,
	selected,
	spec,
	runs,
	minTier = 'acceptance',
}) {
	const base = computeBase(repo, spec);
	const current = witnessFingerprint(base);
	const replayer = createCheckpointReplayer(runs, root, programme);
	const retainedPassing = [];
	const preservedFailures = [];
	const toRun = [];

	for (const id of selected) {
		const witness = programme.WITNESSES.find((w) => w.id === id);
		if (!witness) throw new Error(`unknown witness ${id}`);
		const evaluation = evaluateWitnessRetention({
			runs,
			root,
			programme,
			witness,
			current,
			minTier,
			replayer,
		});
		if (evaluation.state === 'retained-pass') {
			retainedPassing.push({
				id,
				runId: evaluation.retained.runId,
				verdict: evaluation.verdict,
				tier: evaluation.tier,
			});
		} else if (evaluation.state === 'retained-fail' || evaluation.state === 'retained-unstable') {
			preservedFailures.push({
				id,
				state: evaluation.state,
				runId: evaluation.retained.runId,
				verdict: evaluation.verdict,
				tier: evaluation.tier,
				healthy: evaluation.healthy,
			});
		} else {
			toRun.push(id);
		}
	}
	return { retainedPassing, preservedFailures, toRun };
}

/**
 * Aggregate verdict for a `--missing` run covering BOTH newly executed witnesses
 * AND any preserved failures/unstable records from the original selection.
 *
 * A mixed selection (`[retained-fail, missing-pass]` or `[retained-unstable, missing-pass]`)
 * ALWAYS returns `passed: false, exitCode: 1`.
 */
export function aggregateMissingOutcome({ preservedFailures = [], runWitnesses = [] }) {
	const runFailures = runWitnesses
		.filter((w) => w.verdict !== 'pass')
		.map((w) => ({ id: w.id, state: 'executed-non-pass', verdict: w.verdict }));
	const failures = [...preservedFailures, ...runFailures];
	const passed = failures.length === 0;
	return { passed, exitCode: passed ? 0 : 1, failures };
}

// ---------------------------------------------------------------- mechanism selection

/**
 * Default mechanism-to-witness mapping for the G4 Stage 6b mounted programme.
 */
export const DEFAULT_MOUNTED_MECHANISMS = {
	dielectric: [
		'ws1.preview-initial-publication',
		'ws1.full-scene-readback',
		'ws1.full-scene-g4-publication',
		'ws8.dispersive-admission-replay',
	],
	preview: ['ws1.preview-initial-publication', 'ws1.full-scene-readback'],
	spectral: ['ws8.spectral-first-publication', 'ws8.dispersive-admission-replay'],
	'explicit-u': [
		'ws8.explicit-u-publication',
		'ws8.u-gain-replay',
		'ws6.exhibition-artwork-qualification',
	],
	relight: ['ws8.u-gain-replay', 'ws4.lifecycle'],
	epoch: ['ws0.epoch-fault', 'ws4.epoch-journeys'],
	toggle: ['ws0.full-g4-toggle', 'ws6.matched-g4-on-qualification'],
	lifecycle: ['ws4.epoch-journeys', 'ws4.lifecycle'],
	telemetry: ['ws5.telemetry'],
	interaction: ['ws5.interaction-burst'],
	matte: ['ws6.matte-receiver-qualification', 'ws6.exhibition-artwork-qualification'],
	identity: ['ws0.identity'],
	dispersion: ['ws8.dispersive-admission-replay', 'ws8.spectral-first-publication'],
};

/**
 * Select witnesses matching one or more mechanism names (comma-separated string or array).
 * Fails closed if empty or if any requested mechanism is unknown.
 */
export function selectByMechanism(
	programme,
	mechanisms,
	mechanismMap = DEFAULT_MOUNTED_MECHANISMS,
) {
	const raw = Array.isArray(mechanisms)
		? mechanisms
		: String(mechanisms)
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
	if (raw.length === 0) throw new Error('mechanism selection is empty');
	const unknown = raw.filter((m) => !Object.hasOwn(mechanismMap, m));
	if (unknown.length > 0) {
		throw new Error(
			`unknown mechanism ${unknown.join(', ')}; known: ${Object.keys(mechanismMap).sort().join(', ')}`,
		);
	}
	const validIds = new Set(programme.WITNESSES.map((w) => w.id));
	const selected = [];
	const seen = new Set();
	for (const m of raw) {
		for (const id of mechanismMap[m]) {
			if (!validIds.has(id) || seen.has(id)) continue;
			seen.add(id);
			selected.push(id);
		}
	}
	if (selected.length === 0) {
		throw new Error(`mechanisms ${raw.join(', ')} matched zero witnesses in programme`);
	}
	return selected;
}

// ---------------------------------------------------------------- dry-run experiment planner

/**
 * Build a complete dry-run plan for a qualification run using the unified
 * retention evaluator (`evaluateWitnessRetention`).
 */
export function planExperiment({
	repo,
	root,
	programme,
	selected,
	spec,
	runs = [],
	minTier = 'acceptance',
	tierRequest = 'acceptance',
	readiness = null,
	lock = null,
}) {
	const { PHASES, WITNESSES } = programme;
	const base = computeBase(repo, spec);
	const current = witnessFingerprint(base);
	const timings = phaseTimingsFromRuns(runs);
	const replayer = createCheckpointReplayer(runs, root, programme);
	const latestNonVoided = [...runs].reverse().find((r) => !r.voided) ?? null;

	const groupDiffs = {};
	if (latestNonVoided && root) {
		for (const group of Object.keys(spec.groups ?? {})) {
			const prev = readRunFiles(root, latestNonVoided.runId, group);
			if (prev && base.files[group]) {
				const diff = changedFiles(prev, base.files[group], 8);
				if (diff.total > 0) groupDiffs[group] = diff;
			}
		}
	}

	const witnessStates = [];
	const needToRun = [];
	const retainedFailures = [];

	for (const id of selected) {
		const witness = WITNESSES.find((w) => w.id === id);
		if (!witness) throw new Error(`unknown witness ${id}`);
		const evalRes = evaluateWitnessRetention({
			runs,
			root,
			programme,
			witness,
			current,
			minTier,
			replayer,
		});
		const gateCount = inventoryOf(witness).length;
		if (evalRes.state === 'retained-fail' || evalRes.state === 'retained-unstable') {
			retainedFailures.push({
				id,
				state: evalRes.state,
				runId: evalRes.retained.runId,
				verdict: evalRes.verdict,
				healthy: evalRes.healthy,
			});
		} else if (!evalRes.skipUnderMissing) {
			needToRun.push(id);
		}

		witnessStates.push({
			id,
			owner: witness.owner,
			context: witness.context,
			gateCount,
			state: evalRes.state,
			skipUnderMissing: evalRes.skipUnderMissing,
			retainedRunId: evalRes.retained?.runId ?? null,
			retainedVerdict: evalRes.verdict,
			healthy: evalRes.healthy,
			pendingCapabilities: evalRes.pendingCapabilities,
			staleReasons: evalRes.explain[0]?.reasons ?? [],
		});
	}

	const always = WITNESSES.filter((w) => w.lane === 'always');
	const fullWitnessObjs = [...selected.map((id) => WITNESSES.find((w) => w.id === id)), ...always];
	const missingWitnessObjs = [
		...needToRun.map((id) => WITNESSES.find((w) => w.id === id)),
		...always,
	];

	const phasesAll = planPhases(PHASES, fullWitnessObjs);
	const phasesMissing = needToRun.length > 0 ? planPhases(PHASES, missingWitnessObjs) : [];

	const summarizePhases = (ids) => {
		let medianTotalMs = 0;
		let p90TotalMs = 0;
		let measuredPhases = 0;
		const rows = ids.map((id) => {
			const stat = timings[id] ?? null;
			if (stat) {
				medianTotalMs += stat.medianMs;
				p90TotalMs += stat.p90Ms;
				measuredPhases += 1;
			}
			return {
				id,
				measured: Boolean(stat),
				...(stat ?? {
					samples: 0,
					medianMs: null,
					p90Ms: null,
					failCount: 0,
					timeoutCount: 0,
					failRate: 0,
				}),
			};
		});
		return {
			phases: rows,
			measuredPhases,
			unmeasuredPhases: ids.length - measuredPhases,
			estimatedMedianMs: medianTotalMs,
			estimatedP90Ms: p90TotalMs,
			highRiskPhases: rows.filter((p) => p.failCount > 0 || p.timeoutCount > 0).map((p) => p.id),
		};
	};

	const blockers = [];
	if (base.unknown.length > 0)
		blockers.push(`unknown fingerprint groups: ${base.unknown.join('; ')}`);
	if (tierRequest === 'acceptance' && base.dirty.length > 0) {
		blockers.push(
			`${base.dirty.length} fingerprinted source file(s) differ from HEAD (commit before acceptance or pass --diagnostic)`,
		);
	}
	if (readiness && !readiness.ready) {
		blockers.push(`host not ready: ${readiness.reasons.join(', ')}`);
	}
	if (lock?.held) {
		blockers.push(`host lock held by pid ${lock.holder?.pid} (${lock.holder?.owner ?? 'unknown'})`);
	}

	return {
		programme: programme.PROGRAMME,
		selected,
		witnesses: witnessStates,
		retainedFailures,
		needToRun,
		groupDiffs,
		dirtyCount: base.dirty.length,
		dirtyPaths: base.dirty.slice(0, 12),
		planAll: summarizePhases(phasesAll),
		planMissing: summarizePhases(phasesMissing),
		blockers,
		readyForExecution: blockers.length === 0,
	};
}

// ---------------------------------------------------------------- stage ordering

/**
 * Order independent stages to expose cheap, historically failure-prone risks
 * early, while strictly respecting every dependency edge (`requires`).
 */
export function orderIndependentStages(stages, timings = {}) {
	const byId = new Map(stages.map((s) => [s.id, s]));
	const inDegree = new Map(stages.map((s) => [s.id, 0]));
	const dependents = new Map(stages.map((s) => [s.id, []]));

	for (const stage of stages) {
		for (const dep of stage.requires ?? []) {
			if (!byId.has(dep)) throw new Error(`stage ${stage.id} requires unknown stage ${dep}`);
			inDegree.set(stage.id, inDegree.get(stage.id) + 1);
			dependents.get(dep).push(stage.id);
		}
	}

	const priority = (stage) => {
		const hist = timings[stage.id];
		const failRisk = Math.max(stage.failRisk ?? 0, hist?.failRate ?? 0) + 0.05;
		const costMs = Math.max(100, hist?.medianMs ?? stage.estimatedMs ?? 10_000);
		return failRisk / costMs;
	};

	const ready = stages.filter((s) => inDegree.get(s.id) === 0);
	const ordered = [];
	while (ready.length > 0) {
		ready.sort((a, b) => priority(b) - priority(a) || (a.id < b.id ? -1 : 1));
		const next = ready.shift();
		ordered.push(next);
		for (const depId of dependents.get(next.id)) {
			const deg = inDegree.get(depId) - 1;
			inDegree.set(depId, deg);
			if (deg === 0) ready.push(byId.get(depId));
		}
	}
	if (ordered.length !== stages.length) {
		throw new Error('cycle detected in stage dependencies');
	}
	return ordered;
}

// ---------------------------------------------------------------- manifest & control preflight

/**
 * Strict schema and statistical preflight validator for experiment manifests.
 *
 * Rejects:
 * - missing or malformed required fields (strings, objects, non-empty arrays, finite numbers);
 * - seed collisions or empty seed tables across roles (pilot / production / reference / holdout);
 * - mathematically infeasible precision targets (`systematicFloor >= tolerance`);
 * - observed zero variance without explicit `provenDeterministic` proof;
 * - missing or failing rare-event support (`unresolved-rare-event`);
 * - inert or invalid defect controls.
 *
 * Separates hard errors (`errors`) from advisory warnings (`warnings`) and
 * explicitly preserves `evidenceBasis` on every control/budget assessment so
 * caller-supplied assumptions are never confused with independently verified evidence.
 */
export function validateExperimentManifest(manifest) {
	const errors = [];
	const warnings = [];
	if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
		return { valid: false, errors: ['manifest must be a plain object'], warnings };
	}

	for (const field of ['id', 'decision', 'mechanism', 'comparator', 'fixtureDigest']) {
		if (typeof manifest[field] !== 'string' || manifest[field].trim().length === 0) {
			errors.push(`manifest.${field} must be a non-empty string`);
		}
	}

	// Budget schema
	if (!manifest.budget || typeof manifest.budget !== 'object' || Array.isArray(manifest.budget)) {
		errors.push('manifest.budget must be a plain object');
	} else {
		const { replicates, samplesPerReplicate, maxBudget } = manifest.budget;
		if (!Number.isInteger(replicates) || replicates < 2) {
			errors.push(`budget.replicates must be an integer >= 2 (got ${replicates})`);
		}
		if (
			typeof samplesPerReplicate !== 'number' ||
			!Number.isFinite(samplesPerReplicate) ||
			!(samplesPerReplicate > 0)
		) {
			errors.push(
				`budget.samplesPerReplicate must be a finite number > 0 (got ${samplesPerReplicate})`,
			);
		}
		if (maxBudget !== undefined) {
			if (typeof maxBudget !== 'number' || !Number.isFinite(maxBudget) || !(maxBudget > 0)) {
				errors.push(`budget.maxBudget must be a finite number > 0 (got ${maxBudget})`);
			} else if (samplesPerReplicate > maxBudget) {
				errors.push(
					`budget.samplesPerReplicate (${samplesPerReplicate}) exceeds budget.maxBudget (${maxBudget})`,
				);
			}
		}
	}

	// Seeds schema & strict disjointness across roles
	if (!manifest.seeds || typeof manifest.seeds !== 'object' || Array.isArray(manifest.seeds)) {
		errors.push('manifest.seeds must be a non-empty object mapping role -> seed(s)');
	} else {
		const roles = Object.keys(manifest.seeds);
		if (roles.length === 0) {
			errors.push('manifest.seeds must declare at least one seed role');
		}
		const seenSeeds = new Map();
		for (const role of roles) {
			const value = manifest.seeds[role];
			const list = Array.isArray(value) ? value : [value];
			if (list.length === 0) {
				errors.push(`manifest.seeds.${role} must not be empty`);
				continue;
			}
			for (const seed of list) {
				const validType =
					(typeof seed === 'number' && Number.isSafeInteger(seed)) ||
					(typeof seed === 'string' && seed.trim().length > 0);
				if (!validType) {
					errors.push(`manifest.seeds.${role} contains invalid seed ${JSON.stringify(seed)}`);
					continue;
				}
				const key = stableJson(seed);
				if (seenSeeds.has(key)) {
					errors.push(`seed collision between "${seenSeeds.get(key)}" and "${role}": ${key}`);
				} else {
					seenSeeds.set(key, role);
				}
			}
		}
	}

	// Tolerances schema & precision feasibility
	const budgetAssessments = [];
	if (!Array.isArray(manifest.tolerances) || manifest.tolerances.length === 0) {
		errors.push('manifest.tolerances must be a non-empty array');
	} else {
		const seenIds = new Set();
		for (let i = 0; i < manifest.tolerances.length; i += 1) {
			const item = manifest.tolerances[i];
			if (!item || typeof item !== 'object' || Array.isArray(item)) {
				errors.push(`manifest.tolerances[${i}] must be a plain object`);
				continue;
			}
			if (typeof item.id !== 'string' || !item.id.trim()) {
				errors.push(`manifest.tolerances[${i}].id must be a non-empty string`);
				continue;
			}
			if (seenIds.has(item.id)) {
				errors.push(`duplicate tolerance endpoint id "${item.id}"`);
			}
			seenIds.add(item.id);
			const check = assessSampleBudget({
				tolerance: item.tolerance,
				systematicFloor: item.systematicFloor ?? 0,
				precisionFraction: item.precisionFraction ?? 1 / 3,
				pilotSe: item.pilotSe ?? null,
				pilotBudget: item.pilotBudget ?? null,
				proposedBudget: item.proposedBudget ?? manifest.budget?.samplesPerReplicate ?? null,
				replicates: manifest.budget?.replicates ?? 8,
				familySize: item.familySize ?? manifest.tolerances.length,
				provenDeterministic: item.provenDeterministic ?? false,
				deterministicProof: item.deterministicProof ?? null,
				pilotPositiveRoots: item.pilotPositiveRoots,
				pilotMaxRootShare: item.pilotMaxRootShare,
				rareEventStatus: item.rareEventStatus,
				evidenceBasis: item.evidenceBasis ?? 'caller-supplied-assumption',
			});
			budgetAssessments.push({ id: item.id, ...check });
			if (
				check.status === 'infeasible' ||
				check.status === 'unresolved-zero-variance' ||
				check.status === 'unresolved-rare-event'
			) {
				errors.push(`endpoint "${item.id}" (${check.status}): ${check.reason}`);
			} else if (check.status === 'advisory-underpowered' || check.status === 'marginal') {
				warnings.push(`endpoint "${item.id}": ${check.reason}`);
			}
		}
	}

	// Controls schema & discriminability
	const controlAssessments = [];
	if (manifest.controls !== undefined) {
		if (!Array.isArray(manifest.controls)) {
			errors.push('manifest.controls must be an array when provided');
		} else {
			for (let i = 0; i < manifest.controls.length; i += 1) {
				const ctrl = manifest.controls[i];
				if (!ctrl || typeof ctrl !== 'object' || Array.isArray(ctrl)) {
					errors.push(`manifest.controls[${i}] must be a plain object`);
					continue;
				}
				const check = assessControlDiscriminability(ctrl);
				controlAssessments.push(check);
				if (
					check.status === 'hard-inert-control' ||
					check.status === 'hard-below-floor' ||
					check.status === 'invalid' ||
					check.status === 'unresolved-zero-variance' ||
					check.status === 'unresolved-rare-event'
				) {
					errors.push(check.reason);
				} else if (check.status === 'underpowered-control' || check.status === 'marginal-control') {
					warnings.push(check.reason);
				}
				if (check.evidenceBasis === 'caller-supplied-assumption') {
					warnings.push(
						`control "${check.name}" sensitivity uses caller-supplied assumptions (not yet independently verified)`,
					);
				}
			}
		}
	}

	// Optional mechanism-exercise declarations (compatibility: omitted -> unchanged)
	let mechanismCheckAssessments = [];
	if (manifest.mechanismChecks !== undefined) {
		const mech = validateMechanismChecks(manifest.mechanismChecks);
		mechanismCheckAssessments = mech.checks;
		errors.push(...mech.errors);
	}

	return {
		valid: errors.length === 0,
		errors,
		warnings,
		budgetAssessments,
		controlAssessments,
		mechanismCheckAssessments,
	};
}

// ---------------------------------------------------------------- formatting

const fmtMs = (ms) => {
	if (ms === null || ms === undefined) return 'unmeasured';
	if (ms < 1000) return `${ms} ms`;
	if (ms < 120_000) return `${(ms / 1000).toFixed(1)} s`;
	return `${(ms / 60_000).toFixed(1)} min`;
};

/** Concise human-readable dry-run report for terminal output. */
export function formatPlanReport(plan) {
	const lines = [];
	lines.push(`QEI Dry-Run Plan · ${plan.programme} · ${plan.selected.length} selected witness(es)`);
	lines.push(
		`  phases (all)     : ${plan.planAll.phases.length} phases, est. median ${fmtMs(plan.planAll.estimatedMedianMs)} (p90 ${fmtMs(plan.planAll.estimatedP90Ms)}, ${plan.planAll.measuredPhases}/${plan.planAll.phases.length} measured)`,
	);
	lines.push(
		`  phases (--missing): ${plan.planMissing.phases.length} phases, est. median ${fmtMs(plan.planMissing.estimatedMedianMs)} (p90 ${fmtMs(plan.planMissing.estimatedP90Ms)})`,
	);
	if (plan.planAll.highRiskPhases.length > 0) {
		lines.push(`  high-risk phases : ${plan.planAll.highRiskPhases.join(', ')}`);
	}
	if (plan.retainedFailures.length > 0) {
		lines.push(
			`  TERMINAL FAILURES (preserved, never silently skipped): ${plan.retainedFailures.map((f) => `${f.id}=${f.verdict} (${f.runId})`).join(', ')}`,
		);
	}
	if (Object.keys(plan.groupDiffs).length > 0) {
		lines.push('  changed files since latest run:');
		for (const [group, diff] of Object.entries(plan.groupDiffs)) {
			lines.push(`    ${group} (${diff.total}): ${diff.paths.join(', ')}`);
		}
	}
	lines.push('  witnesses:');
	for (const w of plan.witnesses) {
		const extra = w.retainedRunId
			? ` [${w.retainedVerdict} @ ${w.retainedRunId}]`
			: w.staleReasons.length > 0
				? ` [${w.staleReasons.slice(0, 2).join('; ')}]`
				: '';
		lines.push(
			`    ${w.state.padEnd(18)} ${w.id.padEnd(38)} (${w.owner}, ${w.gateCount} gates)${extra}`,
		);
	}
	if (plan.blockers.length > 0) {
		lines.push('  PREFLIGHT BLOCKERS:');
		for (const b of plan.blockers) lines.push(`    - ${b}`);
	} else {
		lines.push('  preflight        : READY');
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------- CLI for manifest validation

function loadJsonOrGzipFile(filePath) {
	const full = resolve(filePath);
	if (!existsSync(full)) {
		throw new Error(`file not found: ${full}`);
	}
	if (full.endsWith('.gz')) {
		return gunzipJson(readFileSync(full));
	}
	return JSON.parse(readFileSync(full, 'utf8'));
}

const PREFLIGHT_CLI_USAGE =
	'usage: preflight.mjs --manifest=<path.json> [--observations=<path.json|path.json.gz>] [--json]';

function parsePreflightCliArgs(argv) {
	const flags = { manifest: undefined, observations: undefined, json: false };
	const seen = new Set();
	for (const arg of argv) {
		if (!arg.startsWith('--') || arg === '--') {
			return { ok: false, error: `unexpected argument "${arg}"` };
		}
		const eq = arg.indexOf('=');
		const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
		const hasValue = eq !== -1;
		const value = hasValue ? arg.slice(eq + 1) : null;

		if (key === 'manifest' || key === 'observations') {
			if (seen.has(key)) {
				return { ok: false, error: `duplicate flag "--${key}"` };
			}
			if (!hasValue || value.trim().length === 0) {
				return {
					ok: false,
					error: `flag "--${key}" requires a non-empty value (--${key}=<path>)`,
				};
			}
			seen.add(key);
			flags[key] = value;
			continue;
		}
		if (key === 'json') {
			if (seen.has('json')) {
				return { ok: false, error: 'duplicate flag "--json"' };
			}
			if (hasValue) {
				return { ok: false, error: 'flag "--json" does not take a value' };
			}
			seen.add('json');
			flags.json = true;
			continue;
		}
		return { ok: false, error: `unknown flag "--${key}"` };
	}
	if (flags.manifest === undefined) {
		return { ok: false, error: 'missing required flag "--manifest=<path.json>"' };
	}
	return { ok: true, flags };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const parsed = parsePreflightCliArgs(process.argv.slice(2));
	if (!parsed.ok) {
		console.error(`error: ${parsed.error}`);
		console.error(PREFLIGHT_CLI_USAGE);
		process.exit(2);
	}
	const { flags } = parsed;
	const manifest = JSON.parse(readFileSync(resolve(flags.manifest), 'utf8'));
	const result = validateExperimentManifest(manifest);

	let mechanismExercise = null;
	if (typeof flags.observations === 'string') {
		let counters;
		let readError = null;
		try {
			counters = extractMechanismCounters(loadJsonOrGzipFile(flags.observations));
		} catch (error) {
			readError = String(error?.message ?? error);
		}
		mechanismExercise = readError
			? {
					status: 'invalid-evidence',
					reasonCode: 'unreadable-observations',
					reasonCodes: ['unreadable-observations'],
					exercised: false,
					stopExploratory: true,
					exploratoryAction: 'stop-invalid-evidence',
					scope: 'experimental-relevance-only',
					establishesQualification: false,
					claimBoundary: MECHANISM_CLAIM_BOUNDARY,
					manifestId:
						typeof manifest?.id === 'string' && manifest.id.trim().length > 0 ? manifest.id : null,
					checks: [],
					counts: { exercised: 0, unexercised: 0, missingEvidence: 0, invalidEvidence: 0 },
					reasons: [readError],
				}
			: evaluateMechanismChecks(manifest, counters);
	}

	const mechanismOk =
		!mechanismExercise ||
		mechanismExercise.status === 'exercised' ||
		mechanismExercise.status === 'not-declared';

	if (flags.json) {
		const payload = mechanismExercise ? { ...result, mechanismExercise } : result;
		console.log(JSON.stringify(payload, null, 2));
	} else {
		console.log(
			`Manifest preflight (${manifest.id ?? 'unnamed'}): ${result.valid ? 'VALID' : 'INVALID'}`,
		);
		for (const err of result.errors) console.error(`  ERROR: ${err}`);
		for (const warn of result.warnings) console.log(`  WARN : ${warn}`);
		if (mechanismExercise) {
			console.log('');
			console.log(formatMechanismExerciseReport(mechanismExercise));
		}
	}
	process.exitCode = result.valid && mechanismOk ? 0 : 1;
}
