/** Compare a gate claim with the base verifier's independent certification. */
import { digest } from './canonical.mjs';
import { certificationIdVerifies } from './records.mjs';

/** Compare the gate's claim with the anchor's independent derivation. */
export function anchorCheck({ claimed, expected, qualified = false }) {
	const mismatches = [];
	if (!claimed || claimed.kind !== 'certification') {
		return { ok: false, mismatches: ['no certification was emitted by the gate'] };
	}
	if (
		!expected ||
		expected.status !== 'complete' ||
		!certificationIdVerifies(expected) ||
		!Array.isArray(expected.obligations)
	) {
		return {
			ok: false,
			mismatches: ['the base verifier did not independently certify the population'],
		};
	}
	if (claimed.status !== 'complete' || !certificationIdVerifies(claimed)) {
		mismatches.push('the claimed certification is incomplete or its id does not verify');
	}
	if (
		!Array.isArray(claimed.obligations) ||
		digest(claimed.obligations) !== digest(expected.obligations)
	) {
		mismatches.push('the claimed obligation rows differ from the base derivation');
	}
	if (!qualified) mismatches.push('successor qualification did not pass');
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
