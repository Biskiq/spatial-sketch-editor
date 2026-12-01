/**
 * Activation, safety-net ordering, promotion and the verifier anchor.
 *
 * The controls here are the negative ones: a switch that defaults on, a domain
 * that narrows without a safety net, a red postsubmit that promotes, and an
 * anchor that accepts a claim main would not derive all fail.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { activationState, enabledDomains, switchOn } from './activation.mjs';
import { anchorCheck } from './anchor.mjs';
import { certificationRecord } from './records.mjs';
import { promotionDecision, activationSteps } from './promotion.mjs';
import { certificationOperational } from './safetynet.mjs';

const manifest = {
	schemaVersion: 1,
	manifestVersion: 1,
	policyEpoch: 3,
	domains: {
		core: { label: 'Core' },
		api: { label: 'API' },
	},
	suites: [{ name: 'npm run test:fast', lane: 'fast', inventory: 'cases', required: true }],
	obligations: [
		{
			id: 'core.fast',
			owner: 'core',
			domain: 'core',
			harmClass: 'consequential',
			freshness: 'tree',
			readsDocs: false,
			producers: { fast: 'npm run test:fast' },
			tests: ['apps/x/tests/**'],
			envelope: ['apps/x/src/**'],
		},
	],
};
const verifier = { digest: 'a'.repeat(64), policyEpoch: 3 };

test('every activation switch is off by default', () => {
	const state = activationState({ manifest, env: {} });
	assert.deepEqual(
		state.switches.filter((entry) => entry.enabled).map((entry) => entry.id),
		[],
	);
	assert.deepEqual(state.domains.enabled, []);
	assert.equal(switchOn({}, 'readiness'), false);
	assert.equal(switchOn({}, 'promotion'), false);
	assert.deepEqual(
		state.live,
		['postsubmit', 'audit', 'redMainRouting', 'verifierAnchor'],
		'only additive behaviour merges live; the anchor becomes required at C3',
	);
	// C3 is a ruleset entry, not an environment switch, so nothing in the
	// activation record can claim the anchor is required before the owner acts.
	assert.equal(
		state.switches.some((entry) => entry.id === 'anchor'),
		false,
	);
});

test('a switch is on only for the exact approved value', () => {
	assert.equal(switchOn({ VERIFY_READINESS: '1' }, 'readiness'), true);
	assert.equal(switchOn({ VERIFY_READINESS: 'true' }, 'readiness'), false);
	assert.equal(switchOn({ VERIFY_READINESS: '0' }, 'readiness'), false);
});

test('an unknown integration domain is refused, not ignored', () => {
	const refused = enabledDomains({ manifest, env: { VERIFY_INTEGRATION_DOMAINS: 'core,typo' } });
	assert.deepEqual(refused.domains, ['core']);
	assert.deepEqual(refused.unknown, ['typo']);
	assert.equal(refused.enabled, false);
	const accepted = enabledDomains({ manifest, env: { VERIFY_INTEGRATION_DOMAINS: 'api' } });
	assert.deepEqual(accepted.domains, ['api']);
	assert.equal(accepted.enabled, true);
});

test('selective integration needs a complete postsubmit certification', () => {
	assert.equal(certificationOperational(null).ok, false);
	assert.equal(
		certificationOperational({ kind: 'certification', purpose: 'integration' }).ok,
		false,
	);
	assert.equal(
		certificationOperational({ kind: 'certification', purpose: 'postsubmit', status: 'incomplete' })
			.ok,
		false,
	);
	const complete = {
		kind: 'certification',
		purpose: 'postsubmit',
		status: 'complete',
		headSha: 'b'.repeat(40),
	};
	assert.equal(certificationOperational(complete).ok, true);
	assert.equal(certificationOperational(complete, { head: 'c'.repeat(40) }).ok, false);
});

test('a complete postsubmit certification promotes production', () => {
	const sha = 'b'.repeat(40);
	const certification = {
		kind: 'certification',
		id: 'cert',
		purpose: 'postsubmit',
		status: 'complete',
		headSha: sha,
		verifierDigest: verifier.digest,
		policyEpoch: verifier.policyEpoch,
		obligations: [{ id: 'core.fast', status: 'satisfied' }],
	};
	const decision = promotionDecision({ certification, manifest, verifier, sha });
	assert.equal(decision.promote, true);
	assert.equal(decision.action, 'promote');
});

test('a red postsubmit keeps the previous deployment assigned', () => {
	const sha = 'b'.repeat(40);
	const certification = {
		kind: 'certification',
		id: 'cert',
		purpose: 'postsubmit',
		status: 'incomplete',
		headSha: sha,
		verifierDigest: verifier.digest,
		policyEpoch: verifier.policyEpoch,
		obligations: [{ id: 'core.fast', status: 'missing' }],
	};
	const decision = promotionDecision({ certification, manifest, verifier, sha });
	assert.equal(decision.promote, false);
	assert.equal(decision.action, 'keep-previous');
	assert.match(decision.reasons.join(' '), /status|obligations/);
});

test('a certification for another commit, verifier or epoch cannot promote', () => {
	const sha = 'b'.repeat(40);
	const base = {
		kind: 'certification',
		purpose: 'postsubmit',
		status: 'complete',
		headSha: sha,
		verifierDigest: verifier.digest,
		policyEpoch: verifier.policyEpoch,
		obligations: [{ id: 'core.fast', status: 'satisfied' }],
	};
	const otherCommit = promotionDecision({
		certification: base,
		manifest,
		verifier,
		sha: 'c'.repeat(40),
	});
	assert.equal(otherCommit.promote, false);
	const otherVerifier = promotionDecision({
		certification: { ...base, verifierDigest: 'd'.repeat(64) },
		manifest,
		verifier,
		sha,
	});
	assert.equal(otherVerifier.promote, false);
	const otherEpoch = promotionDecision({
		certification: { ...base, policyEpoch: 2 },
		manifest,
		verifier,
		sha,
	});
	assert.equal(otherEpoch.promote, false);
	const integration = promotionDecision({
		certification: { ...base, purpose: 'integration' },
		manifest,
		verifier,
		sha,
	});
	assert.equal(
		integration.promote,
		false,
		'an integration certification is not a production certification',
	);
});

test('promotion activation is documented and never applied by the module', () => {
	const steps = activationSteps({ manifest });
	assert.match(steps.join('\n'), /C2 \(live hosting\) is an owner action/);
	assert.match(steps.join('\n'), /autoDeployTrigger: checksPass/);
});

test('the anchor requires complete verifying claims, equal rows and qualification', () => {
	const fields = {
		verifier,
		headSha: 'b'.repeat(40),
		baseSha: 'c'.repeat(40),
		planDigest: 'p'.repeat(64),
		purpose: 'integration',
		obligations: [{ id: 'core.fast', status: 'satisfied' }],
	};
	const expected = certificationRecord(fields);
	const check = (claimed, qualified = true) => anchorCheck({ claimed, expected, qualified }).ok;
	assert.equal(check(expected), true);
	assert.equal(check(expected, false), false);
	assert.equal(check({ ...expected, id: 'forged' }), false);
	assert.equal(check(certificationRecord({ ...fields, status: 'incomplete' })), false);
	assert.equal(check(certificationRecord({ ...fields, obligations: [] })), false);
	assert.equal(check(certificationRecord({ ...fields, planDigest: 'q'.repeat(64) })), false);
	assert.equal(check(null), false);
});
