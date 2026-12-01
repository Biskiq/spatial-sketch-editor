/**
 * The plan-driven integration gate.
 *
 * A merge group may narrow its population only for domains the owner has
 * enabled. Everything else keeps its complete sound envelope. The expected
 * file/case membership is the independently admitted canonical inventory; an
 * execution report never establishes it. Any planner, store or trust error
 * returns the Full population, and a domain that main has flagged red is never
 * narrowed.
 *
 * `applied` is false by default: with no domain enabled this module reports
 * `mode: 'full'` and the gate schedules exactly what it schedules today.
 */
import { digest, laneOfTest, matchesAny } from './canonical.mjs';
import { enabledDomains } from './activation.mjs';
import { laneOfSuite } from './computations.mjs';
import { certificationRecord } from './records.mjs';
import { safetyNetOperational } from './safetynet.mjs';

/** Lanes whose execution is sharded by file and can therefore run a subset. */
const FILE_SCOPED_LANES = new Set(['fast']);
/** The merge group runs the Full lane shape; a narrowed fast lane never exceeds it. */
export const INTEGRATION_FAST_SHARDS = 4;
/**
 * A readiness preflight runs its fast work on two shards.
 *
 * Fast reuse (B1) admits only a whole-lane receipt, so a preflight widens its
 * fast subset to the whole lane when the group's own fast run would cost more
 * than the widening. Measured on live runs (2026-12-01): the whole lane costs
 * about 330 test-seconds on two shards, a group subset of fraction p about
 * 124 + 360p runner-seconds on four, and the widening 330(1 - p). The break
 * even is p = 0.33. Below it, or with no fast work selected, the preflight
 * runs only its plan and the group executes its own planned fast work.
 */
export const PREFLIGHT_FAST_SHARDS = 2;
export const PREFLIGHT_WHOLE_FAST_FRACTION = 1 / 3;
export const PURPOSES = new Set(['integration', 'preflight']);

function testFilesFor(obligation, testPaths) {
	return testPaths.filter((path) => matchesAny(path, obligation.tests ?? [])).sort();
}

/**
 * Decide the integration population.
 *
 * Inputs are the planner's plan for the candidate, the manifest's domain table,
 * the safety-net state for the exact base, and the domains main has flagged
 * red. The selected plan is a schedule, not only an accounting claim: each
 * required suite says whether it runs a file subset or its whole lane, and
 * the lane counts are what the matrix and membership both use.
 *
 * - A selected consequential obligation runs its sound envelope (every test
 *   it owns); only a recoverable obligation runs the planner's refined files.
 * - Every obligation outside an enabled, unpaused domain runs its complete
 *   test set as the forced-Full complement.
 * - A suite admitted upstream (B1) is not scheduled; its receipt is
 *   accounted instead.
 * - Any error, an unknown domain, a planner fallback, a quarantined key
 *   family or a safety net that is not operational for this base returns Full.
 *
 * A readiness preflight (`purpose: 'preflight'`) runs the same plan before the
 * queue, over every manifest domain. It lands nothing, so the domain switch,
 * the safety net, red-domain pauses and quarantine do not narrow or widen it,
 * and it never consumes an admitted suite. It widens its fast work to the
 * whole lane (the fast-reuse producer) only when that pays for itself; see
 * PREFLIGHT_WHOLE_FAST_FRACTION. Unselected obligations are deferred to the
 * merge group, which replans the whole manifest on its own tree.
 */
export function integrationPlan({
	manifest,
	purpose = 'integration',
	plan,
	head = null,
	testPaths,
	cohort = new Set(),
	env = process.env,
	safetyNet = null,
	base = null,
	verifier = null,
	redDomains = [],
	admittedSuites = [],
	error = null,
}) {
	const preflight = purpose === 'preflight';
	const activation = preflight
		? { domains: Object.keys(manifest.domains ?? {}).sort(), unknown: [] }
		: enabledDomains({ manifest, env });
	const domains = new Map();
	const selected = [];
	const forcedFull = [];
	const deferred = [];
	const suites = {};

	const full = (reason, code = null) => ({
		schemaVersion: 1,
		kind: 'integration-plan',
		purpose,
		mode: 'full',
		reason,
		code,
		base,
		enabled: activation.domains,
		refused: activation.unknown,
		selected: [],
		forcedFull: [],
		deferred: [],
		suites: {},
		requiredSuites: [],
		planDigest: plan?.digest ?? null,
		digest: digest({
			kind: 'integration-plan',
			purpose,
			mode: 'full',
			reason,
			planDigest: plan?.digest ?? null,
			redDomains,
		}),
	});

	if (!PURPOSES.has(purpose)) return full(`unknown purpose ${JSON.stringify(purpose)}`, 'A7');
	if (error) return full(`planner, store or trust error: ${error}`, 'A7');
	if (activation.unknown.length > 0) {
		return full(`unknown domain ${activation.unknown.join(', ')}`, 'unknown-domain');
	}
	if (activation.domains.length === 0) return full('no integration domain is enabled');
	if (!plan || typeof plan !== 'object') return full('the candidate has no plan', 'no-plan');
	if (plan.full) return full('the planner fell back to Full', 'planner-full');
	if (!verifier || typeof verifier.digest !== 'string') {
		return full('the policy verifier is unavailable', 'A7');
	}

	if (!preflight) {
		const operational = safetyNetOperational(safetyNet, { base, verifier, manifest });
		if (!operational.ok) return full(operational.reason, 'S5-not-operational');
		if ((safetyNet.quarantined ?? []).length > 0) {
			return full(
				`key families ${safetyNet.quarantined.join(', ')} are quarantined after contradictory evidence`,
				'quarantine',
			);
		}
	}

	const paused = preflight ? new Set() : new Set([...redDomains, ...(safetyNet.redDomains ?? [])]);
	for (const domain of activation.domains) if (paused.has(domain)) domains.set(domain, 'paused');

	const selectedIds = new Set((plan.obligations ?? []).map((obligation) => obligation.id));
	const addSuite = (suite, files, { whole = false } = {}) => {
		const lane = laneOfSuite(manifest, suite);
		const entry = suites[suite] ?? { files: new Set(), whole: false, lane };
		const laneFiles = files.filter((file) => laneOfTest(file, cohort) === lane);
		for (const file of laneFiles) entry.files.add(file);
		if (whole || laneFiles.length === 0 || !FILE_SCOPED_LANES.has(lane)) entry.whole = true;
		suites[suite] = entry;
	};

	for (const obligation of manifest.obligations) {
		const domain = obligation.domain;
		if (domain === undefined) return full(`${obligation.id} has no domain`, 'no-domain');
		const narrowed = activation.domains.includes(domain) && !paused.has(domain);
		if (!narrowed) {
			forcedFull.push(obligation.id);
			// The complement is the obligation's whole test set. One that owns
			// no file pattern has no provable subset and runs its whole lane.
			const complement = testFilesFor(obligation, testPaths);
			for (const suite of Object.values(obligation.producers ?? {})) {
				addSuite(suite, complement, { whole: complement.length === 0 });
			}
			continue;
		}
		if (!selectedIds.has(obligation.id)) {
			// An enabled domain that the plan did not select is covered by
			// postsubmit, never by an implicit claim that it does not apply.
			deferred.push(obligation.id);
			continue;
		}
		selected.push(obligation.id);
		const planned = plan.obligations.find((entry) => entry.id === obligation.id);
		const envelope = testFilesFor(obligation, testPaths);
		const refined =
			obligation.harmClass === 'consequential' || !planned?.files?.length
				? envelope
				: planned.files.filter((file) => envelope.includes(file) || testPaths.includes(file));
		for (const suite of Object.values(obligation.producers ?? {})) {
			addSuite(suite, refined, { whole: planned?.mode === 'full' || refined.length === 0 });
		}
	}

	if (preflight) {
		const fastSuite = manifest.suites.find((entry) => entry.lane === 'fast')?.name;
		const planned = fastSuite ? suites[fastSuite] : null;
		const laneSize = testPaths.filter((file) => laneOfTest(file, cohort) === 'fast').length;
		if (
			planned &&
			!planned.whole &&
			laneSize > 0 &&
			planned.files.size >= laneSize * PREFLIGHT_WHOLE_FAST_FRACTION
		) {
			planned.whole = true;
		}
	}
	const admitted = new Set(preflight ? [] : admittedSuites);
	const suiteRows = {};
	for (const [suite, value] of Object.entries(suites).sort(([a], [b]) => a.localeCompare(b))) {
		// A file-scoped suite with nothing selected still owes its obligations
		// evidence; it runs its whole lane rather than an empty subset.
		const whole = value.whole || value.files.size === 0;
		suiteRows[suite] = {
			lane: value.lane,
			scope: admitted.has(suite) ? 'admitted' : whole ? 'lane' : 'files',
			files: whole ? [] : [...value.files].sort(),
		};
	}
	const required = Object.keys(suiteRows).sort();
	const fast = Object.entries(suiteRows).find(([, row]) => row.lane === 'fast')?.[1] ?? null;
	const fastShards = preflight ? PREFLIGHT_FAST_SHARDS : INTEGRATION_FAST_SHARDS;
	const lanes = {
		fast:
			!fast || fast.scope === 'admitted'
				? 0
				: fast.scope === 'files'
					? Math.min(fastShards, fast.files.length)
					: fastShards,
		arch: required.some((suite) => suiteRows[suite].lane === 'arch') ? 1 : 0,
		heavy: required.some((suite) => suiteRows[suite].lane === 'heavy') ? 1 : 0,
		cohort: required.some((suite) => suiteRows[suite].lane === 'cohort') ? 1 : 0,
	};
	const value = {
		schemaVersion: 1,
		kind: 'integration-plan',
		purpose,
		mode: 'selected',
		reason: preflight
			? 'the readiness preflight runs the plan'
			: `domains ${activation.domains.join(', ')} run the plan`,
		code: null,
		base,
		head,
		verifierDigest: verifier.digest,
		policyEpoch: verifier.policyEpoch,
		safetyNetRun: preflight ? null : (safetyNet.runId ?? null),
		enabled: activation.domains,
		refused: [],
		paused: [...paused].sort(),
		selected: selected.sort(),
		forcedFull: forcedFull.sort(),
		deferred: deferred.sort(),
		suites: suiteRows,
		requiredSuites: required,
		scheduledSuites: required.filter((suite) => suiteRows[suite].scope !== 'admitted'),
		admittedSuites: required.filter((suite) => suiteRows[suite].scope === 'admitted'),
		lanes,
		planDigest: plan.digest,
		expectedInventory: 'admitted-discovery',
	};
	return { ...value, digest: digest(value) };
}

/**
 * Certify one integration plan.
 *
 * A deferred row is explicit; a missing row is not. `account` in integration
 * mode records the complement as deferred rather than silently absent, and the
 * gate still refuses an unselected obligation that the manifest does not
 * declare deferred.
 */
export function certifyIntegration({
	manifest,
	plan,
	admittedReceipts = [],
	executions = [],
	membership = {},
	notApplicable = {},
	policyEpoch = manifest.policyEpoch,
	verifier = null,
	headSha = null,
	baseSha = null,
	account,
}) {
	if (plan?.mode !== 'selected') {
		return {
			ok: false,
			mode: plan?.mode ?? 'full',
			reason: `${plan?.mode ?? 'missing'}: ${plan?.reason ?? 'no integration plan'}`,
		};
	}
	// Accounting covers the population that runs: the selected obligations and
	// every obligation forced to its full envelope. Only an enabled domain's
	// unselected obligation may be deferred, and the plan must name it.
	const running = [...plan.selected, ...plan.forcedFull].sort();
	const accounting = account({
		manifest,
		plan: { obligations: running.map((id) => ({ id })) },
		admittedReceipts,
		executions,
		membership,
		notApplicable,
		mode: 'integration',
		policyEpoch,
		verifierDigest: verifier?.digest ?? null,
	});
	// Only a declared obligation may be deferred. A declared one may instead
	// be satisfied: an admitted whole-lane receipt (B1) or a whole-lane run
	// can cover more than the plan selected, and that is stronger than a
	// deferral, not a gap. Postsubmit still covers every obligation.
	const declared = new Set(plan.deferred);
	const undeclared = accounting.deferred.filter((id) => !declared.has(id)).sort();
	if (undeclared.length > 0) {
		return {
			ok: false,
			mode: plan.mode,
			reason: `accounting defers ${undeclared.join(', ')}, which the plan never declared (declared: ${plan.deferred.join(', ') || '(none)'})`,
			accounting,
		};
	}
	if (!accounting.ok) {
		return { ok: false, mode: plan.mode, reason: accounting.failures.join('; '), accounting };
	}
	if (!verifier || typeof verifier.digest !== 'string') {
		return { ok: false, mode: plan.mode, reason: 'the policy verifier is missing' };
	}
	const certification = certificationRecord({
		purpose: plan.purpose ?? 'integration',
		headSha,
		baseSha,
		planDigest: plan.digest,
		verifier,
		obligations: accounting.rows.map((row) => ({
			id: row.id,
			status: row.status,
			sources: row.satisfied.map((entry) => ({
				lane: entry.lane,
				suite: entry.suite,
				source: entry.source,
				receiptDigest: entry.receiptDigest ?? null,
				manifestDigests: entry.manifestDigests ?? null,
			})),
			trigger: row.trigger ?? null,
			reason: row.reason ?? null,
		})),
		status: 'complete',
	});
	return { ok: true, mode: plan.mode, certification, accounting };
}

/** The obligations a suite owns, for the workflow's accounting report. */
export function suitesForObligations(manifest, ids) {
	const wanted = new Set(ids);
	const suites = new Set();
	for (const obligation of manifest.obligations) {
		if (!wanted.has(obligation.id)) continue;
		for (const suite of Object.values(obligation.producers ?? {})) suites.add(suite);
	}
	return [...suites].sort();
}
