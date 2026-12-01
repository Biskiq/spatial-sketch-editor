/**
 * The daily audit: the fresh, fully isolated Full fallback.
 *
 * The audit never trusts a receipt. Every obligation is executed in the audit's
 * own run, under an isolated configuration, against a canonical inventory that
 * this run collected itself. Its plan is the full manifest, not the merge
 * delta, so it reproduces certification rather than re-checking one change.
 *
 * `verify audit` is the entry point: one call writes the plan, the other
 * certifies the executions. The certification is the gate; a missing, stale,
 * reused or skipped result fails it.
 */
import { account } from './accounting.mjs';
import { certificationRecord, failedCertificationRecord } from './records.mjs';
import { COLLECTION_SEMANTICS } from './discovery.mjs';

const DISCOVERY_LANES = ['fast', 'arch', 'heavy', 'cohort'];
const AUDIT_EVENTS = new Set(['schedule', 'workflow_dispatch', 'push']);

/** The full audit plan. Every obligation, every suite, no reuse. */
export function auditPlan({ manifest, head, base = null, createdAt = new Date().toISOString() }) {
	return {
		schemaVersion: 1,
		kind: 'audit-plan',
		purpose: 'audit',
		head,
		base,
		createdAt,
		manifest: {
			version: manifest.manifestVersion,
			policyEpoch: manifest.policyEpoch,
			path: manifest.path,
		},
		obligations: manifest.obligations.map((obligation) => ({
			id: obligation.id,
			domain: obligation.domain ?? null,
			lanes: Object.keys(obligation.producers ?? {}),
			suites: Object.values(obligation.producers ?? {}).sort(),
			harmClass: obligation.harmClass,
		})),
		requiredSuites: manifest.suites
			.filter((suite) => suite.required !== false)
			.map((suite) => suite.name)
			.sort(),
		lanes: { fast: 4, arch: 1, heavy: 1, cohort: 1 },
		reuse: 'never',
		collect: 'fresh',
		isolation: 'isolated',
		collectionSemantics: COLLECTION_SEMANTICS,
		accounting: 'complete',
	};
}

/**
 * Certify the audit.
 *
 * Every check is a property of *this* run. An execution from another run, a
 * discovery admitted from another run, an admitted receipt, a shared-isolation
 * execution or a case that did not pass all fail the audit.
 */
export function certifyAudit({
	manifest,
	plan,
	headSha,
	baseSha,
	verifier,
	runId,
	executions = [],
	membership = {},
	discoveries = [],
	notApplicable = {},
	admittedReceipts = [],
	failedSuites = new Set(),
	account: accountImpl = account,
}) {
	const failures = [];
	let cause = 'infrastructure';
	if (plan?.purpose !== 'audit') failures.push('the plan is not an audit plan');
	if (plan?.reuse !== 'never') failures.push('the audit plan permits reuse');
	if (plan?.collect !== 'fresh') failures.push('the audit plan permits admitted discovery');
	if (!verifier || typeof verifier.digest !== 'string')
		failures.push('the policy verifier is missing');
	if (runId === null || runId === undefined) failures.push('the audit has no run id');
	if (admittedReceipts.length > 0) failures.push('the audit consumed admitted receipts');

	for (const execution of executions) {
		if (String(execution.producer?.runId ?? '') !== String(runId ?? 'missing')) {
			failures.push(
				`${execution.suite} was executed by run ${execution.producer?.runId ?? '(none)'}, not this audit`,
			);
		}
		if (!AUDIT_EVENTS.has(execution.producer?.event)) {
			failures.push(`${execution.suite} ran on event ${execution.producer?.event ?? '(none)'}`);
		}
		if (execution.isolation !== 'isolated') {
			failures.push(`${execution.suite} did not run fully isolated`);
		}
		if (execution.producer?.executionHead !== headSha) {
			failures.push(
				`${execution.suite} was executed at ${execution.producer?.executionHead ?? '(none)'}, not ${headSha}`,
			);
		}
		if (plan?.createdAt && execution.startedAt && execution.startedAt < plan.createdAt) {
			failures.push(`${execution.suite} started before the audit plan`);
		}
	}

	const sealedLanes = new Set();
	for (const record of discoveries) {
		if (record === null || typeof record !== 'object') {
			failures.push('a discovery record is unreadable');
			continue;
		}
		if (record.admitted) failures.push(`discovery for ${record.lane} was admitted, not collected`);
		if (String(record.producer?.runId ?? '') !== String(runId ?? 'missing')) {
			failures.push(`discovery for ${record.lane} came from another run`);
		}
		if (record.collection !== COLLECTION_SEMANTICS) {
			failures.push(`discovery for ${record.lane} used unknown collection semantics`);
		}
		sealedLanes.add(record.lane);
	}
	for (const lane of DISCOVERY_LANES) {
		if (!sealedLanes.has(lane)) failures.push(`no fresh canonical discovery for ${lane}`);
	}

	// Only executions that are properties of this run are accounted. Anything
	// else already failed the audit above, and its rows still name what is
	// unproven so red-main can route the failure.
	const own = executions.filter(
		(execution) =>
			String(execution.producer?.runId ?? '') === String(runId ?? 'missing') &&
			AUDIT_EVENTS.has(execution.producer?.event) &&
			execution.isolation === 'isolated' &&
			execution.producer?.executionHead === headSha &&
			!(plan?.createdAt && execution.startedAt && execution.startedAt < plan.createdAt),
	);
	if (own.length !== executions.length) cause = 'unknown';
	const verifierValid = Boolean(verifier) && typeof verifier.digest === 'string';
	const accounting =
		verifierValid && plan?.purpose === 'audit'
			? accountImpl({
					manifest,
					plan: { obligations: plan.obligations.map((obligation) => ({ id: obligation.id })) },
					admittedReceipts: [],
					executions: own,
					membership,
					notApplicable,
					mode: 'audit',
					policyEpoch: verifier.policyEpoch ?? manifest.policyEpoch,
					verifierDigest: verifier.digest,
				})
			: null;
	if (accounting && !accounting.ok) failures.push(...accounting.failures);
	if (accounting && accounting.deferred.length > 0) {
		failures.push(`the audit deferred ${accounting.deferred.join(', ')}`);
	}
	if (failures.length > 0) {
		const certification = failedCertificationRecord({
			purpose: 'audit',
			headSha,
			baseSha,
			planDigest: plan?.createdAt ?? null,
			verifier: verifierValid ? verifier : null,
			accounting,
			failures,
			failedSuites,
			cause,
		});
		return {
			ok: false,
			certification: { ...certification, producer: { runId, isolation: 'isolated' } },
			failures,
			accounting,
		};
	}
	const certification = certificationRecord({
		purpose: 'audit',
		headSha,
		baseSha,
		planDigest: plan.createdAt,
		verifier,
		obligations: accounting.rows.map((row) => ({
			id: row.id,
			status: row.status,
			sources: row.satisfied.map((entry) => ({
				lane: entry.lane,
				suite: entry.suite,
				source: entry.source,
				manifestDigests: entry.manifestDigests ?? null,
			})),
			trigger: row.trigger ?? null,
			reason: row.reason ?? null,
		})),
		status: 'complete',
	});
	return {
		ok: true,
		certification: { ...certification, producer: { runId, isolation: 'isolated' } },
		failures: [],
		accounting,
	};
}
