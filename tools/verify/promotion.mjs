/**
 * Production promotion binding.
 *
 * A deployment may be promoted only when a complete postsubmit certification
 * exists for the exact commit being deployed, under the current policy epoch
 * and main's verifier. The decision is pure data so a red postsubmit can be
 * drilled without a live hosting project: the negative control asserts that the
 * previous production deployment stays assigned.
 *
 * The binding itself is inert until C2: nothing here changes `render.yaml` or a
 * Vercel project. `activationSteps` prints the exact owner procedure.
 */
import { LIVE_ON_MERGE } from './activation.mjs';

const PURPOSES = new Set(['postsubmit', 'release']);

/**
 * @param {object} input
 * @param {object} input.certification a postsubmit (or release) certification
 * @param {object} input.manifest the obligation manifest
 * @param {object} input.verifier main's policy verifier
 * @param {string} input.sha the commit the deployment would serve
 */
export function promotionDecision({ certification, manifest, verifier, sha }) {
	const checks = [];
	const reject = (id, reason) => checks.push({ id, ok: false, reason });
	const accept = (id, reason = null) => checks.push({ id, ok: true, reason });

	if (!certification || certification.kind !== 'certification') {
		reject('certification', 'no certification was supplied');
	} else {
		if (!PURPOSES.has(certification.purpose)) {
			reject('purpose', `a ${certification.purpose} certification cannot promote production`);
		} else {
			accept('purpose');
		}
		if (certification.status !== 'complete') {
			reject('status', `the certification is ${certification.status}`);
		} else {
			accept('status');
		}
		if (certification.headSha !== sha) {
			reject('commit', `the certification is for ${certification.headSha ?? '(none)'}, not ${sha}`);
		} else {
			accept('commit');
		}
		if (!verifier || certification.verifierDigest !== verifier.digest) {
			reject('verifier', 'the certification was produced by another verifier');
		} else {
			accept('verifier');
		}
		if (certification.policyEpoch !== (verifier?.policyEpoch ?? manifest.policyEpoch)) {
			reject(
				'epoch',
				`the certification is from policy epoch ${certification.policyEpoch}, not ${verifier?.policyEpoch ?? manifest.policyEpoch}`,
			);
		} else {
			accept('epoch');
		}
		const rows = Array.isArray(certification.obligations) ? certification.obligations : [];
		const unaccounted = rows.filter(
			(row) => row.status !== 'satisfied' && row.status !== 'not-applicable',
		);
		const known = new Set(manifest.obligations.map((obligation) => obligation.id));
		const missing = [...known].filter((id) => !rows.some((row) => row.id === id));
		if (rows.length === 0) reject('obligations', 'the certification accounts for no obligation');
		else if (unaccounted.length > 0) {
			reject('obligations', `unaccounted: ${unaccounted.map((row) => row.id).join(', ')}`);
		} else if (missing.length > 0) {
			reject('obligations', `not certified: ${missing.join(', ')}`);
		} else {
			accept('obligations', `${rows.length} obligations`);
		}
	}

	const promote = checks.every((check) => check.ok);
	return {
		schemaVersion: 1,
		kind: 'promotion',
		sha,
		promote,
		action: promote ? 'promote' : 'keep-previous',
		checks,
		reasons: checks.filter((check) => !check.ok).map((check) => `${check.id}: ${check.reason}`),
		binding: {
			vercel:
				'a Deployment Check that runs this decision; the previous deployment stays assigned when it fails',
			render: 'autoDeployTrigger: checksPass',
		},
	};
}

/** The exact owner procedure for C2. Nothing here is applied automatically. */
export function activationSteps({ manifest }) {
	return [
		'C2 (live hosting) is an owner action. Do not run these steps before approval.',
		'1. Vercel → Project → Settings → Git → Deployment Checks: add a check named `postsubmit certification`.',
		'2. Configure the check to run `node tools/verify/cli.mjs promotion --certification .harness/verify/postsubmit-certification.json --sha "$VERCEL_GIT_COMMIT_SHA"` with main\'s artefacts.',
		`3. Set \`VERIFY_PROMOTION_BINDING=1\` as a repository variable for policy epoch ${manifest.policyEpoch}.`,
		'4. Render: add `autoDeployTrigger: checksPass` under the service in render.yaml (the comment there marks the spot) and sync the blueprint.',
		'5. Record the C2 approval in the activation log and re-run the red-postsubmit drill: the previous deployment must stay assigned.',
	];
}

/** A one-line report for a hosted deployment check. */
export function deploymentCheckReport(decision) {
	if (decision.promote) return `promotion: ${decision.sha} may be promoted`;
	return `promotion: ${decision.sha} is blocked (${decision.reasons.join('; ')})`;
}

export const LIVE_ITEMS = LIVE_ON_MERGE.map((entry) => entry.id);
