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
import { digest, matchesAny } from './canonical.mjs';
import { enabledDomains, safetyNetOperational } from './activation.mjs';
import { certificationRecord } from './records.mjs';

function testFilesFor(obligation, testPaths) {
	return testPaths.filter((path) => matchesAny(path, obligation.tests ?? [])).sort();
}

/**
 * Decide the integration population.
 *
 * Inputs are the planner's plan for the candidate, the manifest's domain table,
 * the safety-net certification for main, and the domains main has flagged red.
 */
export function integrationPlan({
	manifest,
	plan,
	testPaths,
	env = process.env,
	safetyNet = null,
	redDomains = [],
	error = null,
}) {
	const activation = enabledDomains({ manifest, env });
	const domains = new Map();
	const selected = [];
	const forcedFull = [];
	const deferred = [];
	const suites = {};

	const full = (reason, code = null) => ({
		schemaVersion: 1,
		kind: 'integration-plan',
		mode: 'full',
		reason,
		code,
		enabled: activation.domains,
		refused: activation.unknown,
		selected,
		forcedFull: [],
		deferred: [],
		suites,
		requiredSuites: [],
		planDigest: plan?.digest ?? null,
		digest: digest({
			kind: 'integration-plan',
			mode: 'full',
			reason,
			planDigest: plan?.digest ?? null,
			redDomains,
		}),
	});

	if (error) return full(`planner, store or trust error: ${error}`, 'A7');
	if (activation.unknown.length > 0) {
		return full(`unknown domain ${activation.unknown.join(', ')}`, 'unknown-domain');
	}
	if (activation.domains.length === 0) return full('no integration domain is enabled');
	if (!plan || typeof plan !== 'object') return full('the candidate has no plan', 'no-plan');
	if (plan.full) return full('the planner fell back to Full', 'planner-full');

	const operational = safetyNetOperational(safetyNet);
	if (!operational.ok) return full(operational.reason, 'S5-not-operational');

	const paused = new Set(redDomains);
	for (const domain of activation.domains) if (paused.has(domain)) domains.set(domain, 'paused');

	const selectedIds = new Set((plan.obligations ?? []).map((obligation) => obligation.id));
	const addSuite = (suite, files) => {
		const entry = suites[suite] ?? { files: new Set() };
		for (const file of files) entry.files.add(file);
		suites[suite] = entry;
	};

	for (const obligation of manifest.obligations) {
		const domain = obligation.domain;
		if (domain === undefined) return full(`${obligation.id} has no domain`, 'no-domain');
		const narrowed = activation.domains.includes(domain) && !paused.has(domain);
		if (!narrowed) {
			forcedFull.push(obligation.id);
			for (const suite of Object.values(obligation.producers ?? {})) {
				addSuite(suite, testFilesFor(obligation, testPaths));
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
		const files = planned?.files?.length ? planned.files : testFilesFor(obligation, testPaths);
		for (const suite of Object.values(obligation.producers ?? {})) addSuite(suite, files);
	}

	const suiteRows = Object.fromEntries(
		Object.entries(suites)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([suite, value]) => [suite, { files: [...value.files].sort() }]),
	);
	const value = {
		schemaVersion: 1,
		kind: 'integration-plan',
		mode: 'selected',
		reason: `domains ${activation.domains.join(', ')} run the plan`,
		code: null,
		enabled: activation.domains,
		refused: [],
		paused: [...paused].sort(),
		selected: selected.sort(),
		forcedFull: forcedFull.sort(),
		deferred: deferred.sort(),
		suites: suiteRows,
		requiredSuites: Object.keys(suiteRows).sort(),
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
	const deferred = accounting.deferred.slice().sort();
	if (JSON.stringify(deferred) !== JSON.stringify(plan.deferred.slice().sort())) {
		return {
			ok: false,
			mode: plan.mode,
			reason: `accounting defers ${deferred.join(', ') || '(none)'} but the plan declared ${plan.deferred.join(', ') || '(none)'}`,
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
		purpose: 'integration',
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
