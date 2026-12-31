/**
 * Focused experimental execution, preflight validation, dry-run planning,
 * mechanism-based witness selection, and failure-first stage ordering (Workstream 3).
 *
 * Keeps the economical experimental path easy to use without weakening any gate:
 * - A failed gate remains a failed gate; `--missing` / resume never silently
 *   skips past or hides a recorded compatible failure.
 * - Canonical mounted journeys preserve their exact required action history.
 * - Independent stages are ordered to expose cheap, historically failure-prone
 *   checks early.
 * - Manifests, seed disjointness, budgets, systematic floors, and control
 *   discriminability are checked before expensive computation begins.
 */
import {
	attemptsFor,
	changedFiles,
	computeBase,
	expectedContext,
	inventoryOf,
	pendingOf,
	planPhases,
	readRunFiles,
	retentionFor,
	stableJson,
	witnessFingerprint,
} from './qei.mjs';
import { assessControlDiscriminability, assessSampleBudget } from './stats.mjs';

// ---------------------------------------------------------------- historical cost model

/**
 * Aggregate measured per-phase wall-clock durations and failure counts from
 * existing QEI run manifests. Distinguishes measured historical samples from
 * unmeasured phases (count === 0).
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

// ---------------------------------------------------------------- mechanism selection

/**
 * Default mechanism-to-witness mapping for the G4 Stage 6b mounted programme.
 * Callers can pass a custom map for any other programme.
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
 * Fails closed if any requested mechanism is unknown.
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
	return selected;
}

// ---------------------------------------------------------------- dry-run experiment planner

/**
 * Build a complete dry-run plan for a qualification run without launching any
 * browser or heavy compute:
 * - Resolves retained, failed, unstable, stale, and unrun witness states;
 * - Lists exact changed dependency groups and changed file paths when stale;
 * - Projects per-phase and total duration from historical QEI store runs;
 * - Flags phases with historical failures/timeouts and preflight blockers;
 * - Preserves terminal failures: `retained-fail` is NEVER reclassified as skip-safe.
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
	const { PHASES, WITNESSES, CAPABILITIES = {} } = programme;
	const base = computeBase(repo, spec);
	const current = witnessFingerprint(base);
	const timings = phaseTimingsFromRuns(runs);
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
		const context = expectedContext(PHASES, witness);
		const pending = pendingOf(witness, CAPABILITIES);
		const { retained, explain } = retentionFor(runs, witness, current, { minTier, context });
		const attempts = attemptsFor(runs, id, current);
		const unstable = new Set(attempts.map((a) => a.verdict)).size > 1;
		const gateCount = inventoryOf(witness).length;

		let state;
		let skipUnderMissing = false;
		if (retained) {
			if (unstable) {
				state = 'retained-unstable';
				retainedFailures.push({ id, runId: retained.runId, verdict: 'unstable' });
			} else if (retained.record.verdict === 'pass') {
				state = 'retained-pass';
				skipUnderMissing = true;
			} else {
				// Terminal-failure preservation: a failed gate stays a failed gate.
				state = 'retained-fail';
				retainedFailures.push({ id, runId: retained.runId, verdict: retained.record.verdict });
			}
		} else if (pending.length > 0) {
			state = 'outstanding';
			needToRun.push(id);
		} else if (explain.length > 0) {
			state = 'stale';
			needToRun.push(id);
		} else {
			state = 'unrun';
			needToRun.push(id);
		}

		witnessStates.push({
			id,
			owner: witness.owner,
			context: witness.context,
			gateCount,
			state,
			skipUnderMissing,
			retainedRunId: retained?.runId ?? null,
			retainedVerdict: retained?.record?.verdict ?? null,
			pendingCapabilities: pending,
			staleReasons: explain[0]?.reasons ?? [],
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
 *
 * Never call this to reorder canonical mounted journey actions whose semantics
 * depend on fixed sequence order; use it for independent witness suites,
 * independent GPU-photons/parity parts, or independent numerical stages.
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
		// Higher score runs earlier: cheap + high failure risk first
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
 * Validate a pre-run experiment manifest before expensive compute starts.
 * Checks required metadata, finite positive budgets, seed disjointness across
 * roles (pilot / production / reference / holdout), systematic-floor feasibility,
 * and positive/negative control discriminability.
 */
export function validateExperimentManifest(manifest) {
	const errors = [];
	const warnings = [];
	if (!manifest || typeof manifest !== 'object') {
		return { valid: false, errors: ['manifest must be an object'], warnings };
	}

	for (const field of [
		'id',
		'decision',
		'mechanism',
		'comparator',
		'fixtureDigest',
		'budget',
		'seeds',
		'tolerances',
	]) {
		if (manifest[field] === undefined || manifest[field] === null || manifest[field] === '') {
			errors.push(`missing required manifest field "${field}"`);
		}
	}

	// Budget checks
	if (manifest.budget && typeof manifest.budget === 'object') {
		const { replicates, samplesPerReplicate, maxBudget } = manifest.budget;
		if (!Number.isInteger(replicates) || replicates < 2) {
			errors.push(`budget.replicates must be an integer >= 2 (got ${replicates})`);
		}
		if (!(Number(samplesPerReplicate) > 0 && Number.isFinite(Number(samplesPerReplicate)))) {
			errors.push(`budget.samplesPerReplicate must be finite and > 0 (got ${samplesPerReplicate})`);
		}
		if (maxBudget !== undefined && Number(samplesPerReplicate) > Number(maxBudget)) {
			errors.push(
				`budget.samplesPerReplicate (${samplesPerReplicate}) exceeds budget.maxBudget (${maxBudget})`,
			);
		}
	}

	// Seed disjointness across roles (never reuse pilot/reference/production/holdout seeds!)
	if (manifest.seeds && typeof manifest.seeds === 'object') {
		const seenSeeds = new Map();
		for (const [role, value] of Object.entries(manifest.seeds)) {
			const list = Array.isArray(value) ? value : [value];
			for (const seed of list) {
				const key = stableJson(seed);
				if (seenSeeds.has(key)) {
					errors.push(`seed collision between "${seenSeeds.get(key)}" and "${role}": ${key}`);
				} else {
					seenSeeds.set(key, role);
				}
			}
		}
	}

	// Tolerance & precision feasibility checks
	const budgetAssessments = [];
	if (Array.isArray(manifest.tolerances)) {
		for (const item of manifest.tolerances) {
			const check = assessSampleBudget({
				tolerance: item.tolerance,
				systematicFloor: item.systematicFloor ?? 0,
				precisionFraction: item.precisionFraction ?? 1 / 3,
				pilotSe: item.pilotSe ?? null,
				pilotBudget: item.pilotBudget ?? null,
				proposedBudget: item.proposedBudget ?? manifest.budget?.samplesPerReplicate ?? null,
				replicates: manifest.budget?.replicates ?? 8,
				familySize: item.familySize ?? manifest.tolerances.length,
			});
			budgetAssessments.push({ id: item.id, ...check });
			if (check.status === 'infeasible') {
				errors.push(`endpoint "${item.id}": ${check.reason}`);
			} else if (check.status === 'advisory-underpowered') {
				warnings.push(`endpoint "${item.id}": ${check.reason}`);
			}
		}
	}

	// Positive & negative control discriminability checks
	const controlAssessments = [];
	if (Array.isArray(manifest.controls)) {
		for (const ctrl of manifest.controls) {
			const check = assessControlDiscriminability(ctrl);
			controlAssessments.push(check);
			if (
				check.status === 'hard-inert-control' ||
				check.status === 'hard-below-floor' ||
				check.status === 'invalid'
			) {
				errors.push(check.reason);
			} else if (check.status === 'underpowered-control') {
				warnings.push(check.reason);
			}
		}
	}

	return {
		valid: errors.length === 0,
		errors,
		warnings,
		budgetAssessments,
		controlAssessments,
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
