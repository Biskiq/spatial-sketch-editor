/**
 * Postsubmit certification.
 *
 * Every merge commit is certified by complete obligation accounting. The merge
 * queue fast-forwards main to the tested group commit, so the group's receipts
 * apply directly: the certified tree is the tree the group executed. A receipt
 * that cannot be admitted is a miss that the push run executes fresh, and an
 * obligation that is neither satisfied nor explicitly declared fails the
 * certification. Silence is never an answer.
 */
import { account } from './accounting.mjs';
import { admittedReceiptsFrom } from './collect.mjs';
import { certificationRecord } from './records.mjs';

/**
 * Receipts a postsubmit may credit from the merge group's own admission.
 *
 * Postsubmit does not re-admit; the group already enforced A1–A6. It does
 * re-check the facts that bind those admissions to *this* commit: the source
 * head is the pushed head, the policy verifier is the one now on main, and the
 * admission was actually applied. Any doubt yields no receipts, so the push run
 * executes the lane fresh instead of inheriting an unproven claim.
 */
export function postsubmitReceipts({ admission, verifier, tree = null, manifest }) {
	if (!admission || admission.kind !== 'admission') return [];
	if (admission.activation?.allowed !== true) return [];
	if (admission.identities?.verifierDigest !== verifier.digest) return [];
	if (admission.identities?.policyEpoch !== verifier.policyEpoch) return [];
	// The group admitted the receipt for a tree, not for a commit label. The
	// certified tree must be the tree the receipt proves; a moved base that
	// changes the tree is a miss, never an inherited result.
	if (tree !== null && admission.identities?.producerExecutionTree !== tree) return [];
	const suites = new Set(manifest.suites.map((suite) => suite.name));
	return admittedReceiptsFrom(admission).filter(
		(receipt) =>
			receipt.verifierDigest === verifier.digest &&
			receipt.policyEpoch === verifier.policyEpoch &&
			suites.has(receipt.suite),
	);
}

/**
 * The full postsubmit plan.
 *
 * Postsubmit is not a delta: it names every obligation in the manifest. The
 * plan is what the certification accounts against, so it is written once and
 * reported beside the run.
 */
export function postsubmitPlan({ manifest, head, base = null }) {
	const suites = manifest.suites
		.filter((suite) => suite.required !== false)
		.map((suite) => suite.name);
	return {
		schemaVersion: 1,
		kind: 'postsubmit-plan',
		purpose: 'postsubmit',
		head,
		base,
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
		requiredSuites: suites.sort(),
		reuse: 'admitted-or-fresh',
		expectedInventory: 'admitted-or-fresh-discovery',
		accounting: 'complete',
	};
}

/**
 * Obligations whose evidence must be executed in the push run.
 *
 * A receipt is credited only when the accounting document already contains an
 * admitted row for that obligation and suite. Everything else is a miss and
 * must run: a miss never becomes complete accounting by being ignored.
 */
export function postsubmitMisses({ manifest, admittedReceipts = [], executions = [] }) {
	const satisfied = new Set(
		admittedReceipts
			.filter((receipt) => receipt?.admitted === true)
			.map((receipt) => `${receipt.obligation}\0${receipt.suite}`),
	);
	// A verified execution of the certified tree satisfies every obligation its
	// suite produces. Certification still checks the exact membership; treating
	// the suite as satisfied here only avoids executing it a second time.
	const executed = new Set(executions.map((execution) => execution.suite));
	for (const obligation of manifest.obligations) {
		for (const suite of Object.values(obligation.producers ?? {})) {
			if (executed.has(suite)) satisfied.add(`${obligation.id}\0${suite}`);
		}
	}
	const misses = [];
	for (const obligation of manifest.obligations) {
		const lanes = Object.keys(obligation.producers ?? {});
		if (lanes.length === 0) {
			misses.push({
				obligation: obligation.id,
				suite: null,
				reason: 'the obligation has no producer',
			});
			continue;
		}
		for (const [lane, suite] of Object.entries(obligation.producers)) {
			if (satisfied.has(`${obligation.id}\0${suite}`)) continue;
			misses.push({ obligation: obligation.id, lane, suite, reason: 'no admitted receipt' });
		}
	}
	return misses;
}

/** The suites a miss set requires, in manifest order. */
export function suitesForMisses({ manifest, misses }) {
	const wanted = new Set(misses.map((miss) => miss.suite).filter(Boolean));
	return manifest.suites
		.filter((suite) => wanted.has(suite.name))
		.map((suite) => suite.name)
		.sort();
}

/**
 * Certify the merge commit.
 *
 * `fastForward` is established by the caller from the pushed commit and the
 * group commit's identity. A postsubmit that certifies a tree the group did not
 * test is refused rather than relabelled.
 */
export function certifyPostsubmit({
	manifest,
	plan,
	headSha,
	baseSha,
	verifier,
	admittedReceipts = [],
	executions = [],
	membership = {},
	notApplicable = {},
	fastForward,
	runId = null,
	account: accountImpl = account,
}) {
	const failures = [];
	if (plan?.purpose !== 'postsubmit') failures.push('the plan is not a postsubmit plan');
	if (!verifier || typeof verifier.digest !== 'string')
		failures.push('the policy verifier is missing');
	if (fastForward !== true) {
		failures.push('the push does not fast-forward main to the certified group commit');
	}
	for (const obligation of manifest.obligations) {
		if (Object.keys(obligation.producers ?? {}).length === 0) {
			failures.push(`${obligation.id} has no producer`);
		}
	}
	// A fresh execution proves the commit it actually executed. Evidence from
	// another tree is a miss, never a substitute.
	for (const execution of executions) {
		if (execution.producer?.executionHead !== headSha) {
			failures.push(
				`${execution.suite} was executed at ${execution.producer?.executionHead ?? '(none)'}, not ${headSha}`,
			);
		}
	}
	if (failures.length > 0) {
		return { ok: false, certification: null, failures, accounting: null };
	}
	const accounting = accountImpl({
		manifest,
		plan: { obligations: plan.obligations.map((obligation) => ({ id: obligation.id })) },
		admittedReceipts,
		executions,
		membership,
		notApplicable,
		mode: 'postsubmit',
		policyEpoch: verifier.policyEpoch ?? manifest.policyEpoch,
		verifierDigest: verifier.digest,
	});
	if (!accounting.ok) {
		return { ok: false, certification: null, failures: accounting.failures, accounting };
	}
	if (accounting.deferred.length > 0) {
		return {
			ok: false,
			certification: null,
			failures: [`postsubmit deferred ${accounting.deferred.join(', ')}`],
			accounting,
		};
	}
	const certification = certificationRecord({
		purpose: 'postsubmit',
		headSha,
		baseSha,
		planDigest: plan.digest ?? plan.head,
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
	return {
		ok: true,
		certification: { ...certification, producer: { runId, planHead: plan.head } },
		failures: [],
		accounting,
	};
}
