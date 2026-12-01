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
import { SUITES } from '../harness/suites.mjs';
import { account, coverage } from './accounting.mjs';
import { admittedReceiptsFrom, membershipFor } from './collect.mjs';
import { suiteInventory } from './computations.mjs';
import { certificationRecord, failedCertificationRecord } from './records.mjs';

/** The Full lane shape every postsubmit accounts against (matrix `buildPlan('full')`). */
export const POSTSUBMIT_LANES = Object.freeze({ fast: 4, arch: 1, heavy: 1, cohort: 1 });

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
		// Membership is derived per lane shard count. The group ran the Full
		// matrix, so the plan must say so; a two-shard default would refuse every
		// four-shard group execution as a membership conflict.
		full: true,
		lanes: { ...POSTSUBMIT_LANES },
		reuse: 'admitted-or-fresh',
		expectedInventory: 'admitted-or-fresh-discovery',
		accounting: 'complete',
	};
}

/**
 * Group executions the push may credit.
 *
 * A group execution is credited per suite only when it covers the suite's
 * complete membership: every expected shard once, and exactly the canonical
 * files and cases of the group's own sealed discovery. Membership comes from
 * the caller, never from the manifests being checked. A suite whose evidence
 * is partial, duplicated or unprovable is refused and becomes a miss; its
 * partial evidence is never combined with fresh push evidence.
 */
export function creditGroupEvidence({ manifest, plan, executions = [], membership = {} }) {
	const credited = [];
	const refusals = [];
	const required = new Set(plan?.requiredSuites ?? []);
	for (const suite of manifest.suites.map((entry) => entry.name).sort()) {
		if (!required.has(suite)) continue;
		const records = executions.filter((execution) => execution.suite === suite);
		if (records.length === 0) continue;
		const covered = coverage(records, membership[suite]);
		if (covered.ok) {
			credited.push({
				suite,
				shards: covered.shards,
				manifestDigests: records.map((record) => record.manifestDigest).sort(),
			});
		} else {
			refusals.push({ suite, reason: covered.reason });
		}
	}
	return { credited, refusals };
}

/**
 * Obligations whose evidence must be executed in the push run.
 *
 * A lane is satisfied only by an admitted receipt for that obligation and
 * suite, or by a suite whose group evidence `creditGroupEvidence` proved
 * complete. Everything else is a miss and must run fresh: a miss never becomes
 * complete accounting by being ignored.
 */
export function postsubmitMisses({ manifest, admittedReceipts = [], credited = [] }) {
	const satisfied = new Set(
		admittedReceipts
			.filter((receipt) => receipt?.admitted === true)
			.map((receipt) => `${receipt.obligation}\0${receipt.suite}`),
	);
	const proven = new Set(
		credited.map((entry) => (typeof entry === 'string' ? entry : entry.suite)),
	);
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
			if (satisfied.has(`${obligation.id}\0${suite}`) || proven.has(suite)) continue;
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
 * What the push run must execute for a miss set.
 *
 * A missed Vitest suite needs a canonical discovery of its lane: the group's,
 * when `admitGroupDiscovery` admits it for this tree, or a fresh collection. A
 * missed TAP suite needs the API job; a missed standalone producer needs the
 * static job. Nothing that was credited runs again.
 */
export function missSchedule({ manifest, misses }) {
	const requiredSuites = suitesForMisses({ manifest, misses });
	const registry = new Map(SUITES.map((suite) => [suite.name, suite]));
	const discoverLanes = new Set();
	const staticSuites = [];
	let api = false;
	for (const name of requiredSuites) {
		const suite = registry.get(name);
		if (!suite) continue;
		if (suite.kind === 'tap') api = true;
		if (suite.standalone) staticSuites.push(name);
		if (suite.kind === 'vitest' && suite.lane) discoverLanes.add(suite.lane);
	}
	const order = ['fast', 'arch', 'heavy', 'cohort', 'tooling'];
	return {
		requiredSuites,
		discoverLanes: order.filter((lane) => discoverLanes.has(lane)),
		api,
		staticSuites: staticSuites.sort(),
		matrixSuites: requiredSuites.filter(
			(name) => registry.get(name)?.kind !== 'tap' && !registry.get(name)?.standalone,
		),
	};
}

/**
 * Missed lanes whose canonical inventory the push takes from the group.
 *
 * A fast-forward push certifies the group commit itself, so the group's sealed
 * discovery already describes this tree. It is admitted exactly as credited
 * group membership is: the identity is recomputed here for this tree,
 * projection, toolchain, runner, configuration, environment and verifier.
 * The inventory is still a discovery, never an execution report, and any doubt
 * leaves the lane to a fresh collection. `inventoryDigest` binds the plan's
 * decision to the record certify reads back.
 */
export function admitGroupDiscovery({
	lanes,
	fastForward,
	groupEvidenceDirectory,
	manifest,
	entries,
	verifier,
	env = process.env,
	runner = null,
	enabled = env.VERIFY_DISCOVERY_ADMISSION === '1',
}) {
	const admitted = [];
	const collect = [];
	const refusals = [];
	for (const lane of lanes) {
		const suite = manifest.suites.find((entry) => entry.lane === lane)?.name ?? null;
		let reason = null;
		if (!enabled) reason = 'discovery admission is off';
		else if (fastForward !== true) reason = 'the push does not certify the group commit';
		else if (!suite) reason = 'the manifest has no suite for this lane';
		let inventory = null;
		if (!reason) {
			try {
				inventory = suiteInventory({
					manifest,
					suite,
					evidenceDirectory: groupEvidenceDirectory,
					entries,
					verifier,
					env,
					runner,
				});
			} catch (error) {
				reason = error.message;
			}
			if (!reason && inventory?.kind !== 'cases') {
				reason = inventory?.reason ?? 'the group has no exact-case discovery for this lane';
			}
		}
		if (reason) {
			collect.push(lane);
			refusals.push({ lane, reason });
			continue;
		}
		admitted.push({ lane, suite, inventoryDigest: inventory.digest });
	}
	return { admitted, collect, refusals };
}

/**
 * Membership for missed suites whose inventory the plan admitted from the
 * group. The record is re-admitted for this job, and it must still be the
 * inventory the plan admitted; a different or unverifiable record becomes an
 * error row, so the certification fails closed instead of counting against it.
 */
export function admittedGroupMembership({
	manifest,
	entries,
	verifier,
	runner = null,
	env = process.env,
	plan,
	groupInventory,
	evidenceDirectory,
}) {
	if (groupInventory.size === 0) return {};
	const suites = [...groupInventory.keys()];
	const read = membershipFor({
		manifest,
		entries,
		verifier,
		env,
		runner,
		plan: { ...plan, requiredSuites: suites },
		evidenceDirectory,
	});
	const membership = {};
	for (const [suite, entry] of groupInventory) {
		const inventory = suiteInventory({
			manifest,
			suite,
			evidenceDirectory,
			entries,
			verifier,
			env,
			runner,
		});
		membership[suite] =
			inventory.kind === 'cases' && inventory.digest === entry.inventoryDigest && read[suite]
				? read[suite]
				: { error: 'the group discovery admitted at planning is not the inventory read back' };
	}
	return membership;
}

/**
 * Certify the merge commit.
 *
 * `fastForward` is established by the caller from the pushed commit and the
 * group commit's identity. A postsubmit that certifies a tree the group did not
 * test is refused rather than relabelled.
 *
 * Every failure path returns a certification: the structured rows are what
 * red-main routes, so a failure that carried only strings would read green.
 * `failedSuites` names the suites whose producer reported a real failure at
 * this head; a row they cannot satisfy is an obligation failure, and any other
 * unsatisfied row is an infrastructure failure.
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
	failedSuites = new Set(),
	fastForward,
	runId = null,
	account: accountImpl = account,
}) {
	const failures = [];
	let cause = 'infrastructure';
	if (plan?.purpose !== 'postsubmit') failures.push('the plan is not a postsubmit plan');
	const verifierValid = Boolean(verifier) && typeof verifier.digest === 'string';
	if (!verifierValid) failures.push('the policy verifier is missing');
	if (fastForward !== true) {
		failures.push('the push does not fast-forward main to the certified group commit');
		cause = 'unknown';
	}
	for (const obligation of manifest.obligations) {
		if (Object.keys(obligation.producers ?? {}).length === 0) {
			failures.push(`${obligation.id} has no producer`);
		}
	}
	// A fresh execution proves the commit it actually executed. Evidence from
	// another tree is a miss, never a substitute.
	const current = [];
	for (const execution of executions) {
		if (execution.producer?.executionHead !== headSha) {
			failures.push(
				`${execution.suite} was executed at ${execution.producer?.executionHead ?? '(none)'}, not ${headSha}`,
			);
			cause = 'unknown';
			continue;
		}
		current.push(execution);
	}
	const accounting =
		verifierValid && plan?.purpose === 'postsubmit'
			? accountImpl({
					manifest,
					plan: { obligations: plan.obligations.map((obligation) => ({ id: obligation.id })) },
					admittedReceipts,
					executions: current,
					membership,
					notApplicable,
					mode: 'postsubmit',
					policyEpoch: verifier.policyEpoch ?? manifest.policyEpoch,
					verifierDigest: verifier.digest,
				})
			: null;
	if (accounting && !accounting.ok) failures.push(...accounting.failures);
	if (accounting && accounting.deferred.length > 0) {
		failures.push(`postsubmit deferred ${accounting.deferred.join(', ')}`);
	}
	if (failures.length > 0) {
		const certification = failedCertificationRecord({
			purpose: 'postsubmit',
			headSha,
			baseSha,
			planDigest: plan?.digest ?? plan?.head ?? null,
			verifier: verifierValid ? verifier : null,
			accounting,
			failures,
			failedSuites,
			cause,
		});
		return {
			ok: false,
			certification: { ...certification, producer: { runId, planHead: plan?.head ?? null } },
			failures,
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

/**
 * The certification a postsubmit writes when it cannot even plan: no state,
 * no tested group run, or no verifier. Nothing proves any obligation, so the
 * record is an infrastructure failure with no satisfied rows, and red-main
 * pauses every domain until a complete certification exists.
 */
export function infrastructureCertification({
	purpose = 'postsubmit',
	headSha,
	baseSha = null,
	reason,
}) {
	return failedCertificationRecord({
		purpose,
		headSha,
		baseSha,
		failures: [reason],
		cause: 'infrastructure',
	});
}
