/**
 * The independent verifier anchor.
 *
 * A candidate is never certified by a verifier it changes. The gate already
 * loads the admitting verifier from the declared base. The anchor is the
 * independent second derivation: it runs from the default branch's code and
 * recomputes the expected certification identity for the candidate, then
 * compares it with the certification the gate emitted. Any difference is a
 * refusal, so a modified gate cannot publish a status main would not.
 *
 * Until C3 the anchor job is dormant and the workflow YAML is the stated
 * residual risk. It is a job in the single merge-gate workflow rather than a
 * second workflow file: the merge gate already declares `merge_group`, so a
 * ruleset-required check name is satisfied in the queue, and the repository
 * keeps one verification workflow.
 */
import { digest } from './canonical.mjs';

const PURPOSES = new Set(['integration', 'postsubmit', 'audit', 'release', 'preflight']);

/**
 * The identity fields the anchor re-derives with main's code.
 *
 * The obligation rows are not compared here: they are the gate's accounting,
 * and the anchor's job is to establish that the certification was produced by
 * the admitted verifier over the expected plan. A mismatched plan digest is a
 * different certification even when every row looks plausible.
 */
export function anchorExpectation({ verifier, planDigest, headSha, baseSha, purpose }) {
	if (!verifier || typeof verifier.digest !== 'string') {
		throw new Error('anchor: the policy verifier is unavailable');
	}
	if (!PURPOSES.has(purpose)) throw new Error(`anchor: unknown certification purpose ${purpose}`);
	const value = {
		verifierDigest: verifier.digest,
		policyEpoch: verifier.policyEpoch,
		planDigest,
		headSha,
		baseSha,
		purpose,
	};
	return { ...value, id: digest({ kind: 'anchor-expectation', ...value }) };
}

/** Compare the gate's claim with the anchor's independent derivation. */
export function anchorCheck({ claimed, expected }) {
	const mismatches = [];
	if (!claimed || claimed.kind !== 'certification') {
		return { ok: false, mismatches: ['no certification was emitted by the gate'] };
	}
	const fields = [
		['purpose', 'purpose'],
		['headSha', 'headSha'],
		['baseSha', 'baseSha'],
		['planDigest', 'planDigest'],
		['verifierDigest', 'verifierDigest'],
		['policyEpoch', 'policyEpoch'],
	];
	for (const [field, label] of fields) {
		if (claimed[field] !== expected[field]) {
			mismatches.push(
				`${label}: claimed ${claimed[field] ?? '(none)'}, expected ${expected[field] ?? '(none)'}`,
			);
		}
	}
	return { ok: mismatches.length === 0, mismatches };
}

/**
 * The anchor's own report.
 *
 * Written beside the claim so a review can see both derivations, including when
 * they agree. `verifierRevision` names the commit main's code was read from.
 */
export function anchorReport({ claimed, expected, check, verifierRevision }) {
	return {
		schemaVersion: 1,
		kind: 'anchor',
		verifierRevision,
		expected,
		claimed: claimed
			? {
					id: claimed.id,
					purpose: claimed.purpose,
					headSha: claimed.headSha,
					baseSha: claimed.baseSha,
					planDigest: claimed.planDigest,
					verifierDigest: claimed.verifierDigest,
					policyEpoch: claimed.policyEpoch,
				}
			: null,
		ok: check.ok,
		mismatches: check.mismatches,
	};
}
