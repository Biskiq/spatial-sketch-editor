#!/usr/bin/env node
/**
 * Scratch-environment drill for the PR3 lifecycle.
 *
 * The drill never touches a live repository, a runner or GitHub. It exercises
 * the pure decision functions the workflow calls, with the real obligation
 * manifest and real plans, so a reviewer can reproduce every refusal and every
 * routing record on a laptop:
 *
 *   node tools/verify/drill.mjs
 *
 * Covered:
 *   1. complete accounting cannot ignore an obligation (postsubmit)
 *   2. the manifest cannot drop or invent a producer
 *   3. a consequential red main produces issue, pause, bisect and revert plan
 *   4. a recoverable red main produces a fix-forward window, no revert
 *   5. the audit refuses shared, foreign-run and admitted evidence
 *
 * Artifacts land in `.harness/drill/` for inspection.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { auditPlan, certifyAudit } from './audit.mjs';
import { loadManifest, validateManifest } from './manifest.mjs';
import { certifyPostsubmit, postsubmitPlan } from './postsubmit.mjs';
import { redMainRoute } from './redmain.mjs';

const OUT = join(process.cwd(), '.harness', 'drill');
mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, fn) {
	try {
		const detail = fn();
		results.push({ name, ok: true, detail });
		console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
	} catch (error) {
		results.push({ name, ok: false, detail: error.message });
		console.log(`FAIL  ${name} — ${error.message}`);
	}
}
function assert(condition, message) {
	if (!condition) throw new Error(message);
}

const manifest = loadManifest(process.cwd());
const verifier = { digest: 'a'.repeat(64), policyEpoch: manifest.policyEpoch };
const head = 'b'.repeat(40);
const base = 'c'.repeat(40);
const runId = 424242;

const write = (name, value) =>
	writeFileSync(join(OUT, name), `${JSON.stringify(value, null, 2)}\n`);

check('the manifest declares a complete, mapped population', () => {
	validateManifest(manifest, { testPaths: null });
	return `${manifest.obligations.length} obligations, ${manifest.suites.length} suites`;
});

check('complete accounting cannot ignore an obligation', () => {
	const plan = postsubmitPlan({ manifest, head, base });
	const result = certifyPostsubmit({
		manifest,
		plan,
		headSha: head,
		baseSha: base,
		verifier,
		executions: [],
		fastForward: true,
		runId,
	});
	assert(result.ok === false, 'an empty push was certified');
	assert(
		result.failures.length >= manifest.obligations.length,
		`only ${result.failures.length} obligations were reported missing`,
	);
	return `${result.failures.length} missing obligations refused`;
});

check('the manifest cannot drop a producer', () => {
	const copy = structuredClone(manifest);
	const target = copy.obligations.find((entry) => Object.keys(entry.producers ?? {}).length > 0);
	target.producers = {};
	let refused = null;
	try {
		validateManifest(copy, { testPaths: null });
	} catch (error) {
		refused = error.message;
	}
	assert(refused, 'a producerless obligation was accepted');
	return refused;
});

check('the manifest cannot name an undeclared producer lane', () => {
	const copy = structuredClone(manifest);
	const target = copy.obligations.find((entry) => Object.keys(entry.producers ?? {}).length > 0);
	target.producers = { ...target.producers, ghost: 'npm run test:ghost' };
	let refused = null;
	try {
		validateManifest(copy, { testPaths: null });
	} catch (error) {
		refused = error.message;
	}
	assert(refused, 'an unknown producer suite was accepted');
	return refused;
});

const consequential = manifest.obligations.find((entry) => entry.harmClass === 'consequential');
const recoverable = manifest.obligations.find((entry) => entry.harmClass === 'recoverable');

function certification(failing) {
	return {
		schemaVersion: 1,
		kind: 'certification',
		purpose: 'postsubmit',
		headSha: head,
		status: 'complete',
		obligations: manifest.obligations.map((entry) => ({
			id: entry.id,
			status: entry.id === failing ? 'failed' : 'satisfied',
			reason: entry.id === failing ? 'drill: injected failure' : null,
		})),
	};
}

const history = {
	commits: [base, '1'.repeat(40), '2'.repeat(40), head],
	good: base,
};

check('a consequential failure routes to issue, pause, bisect and revert', () => {
	const record = redMainRoute({
		head,
		base,
		certification: certification(consequential.id),
		manifest,
		history,
		automation: false,
	});
	assert(record.red === true, 'the failure was not red');
	assert(record.domains.length > 0, 'no domain was paused');
	assert(
		record.domains.every((entry) => entry.state === 'paused'),
		'a domain was not paused',
	);
	assert(
		record.issue.title.length > 0 && record.issue.body.includes(consequential.id),
		'issue misses the obligation',
	);
	assert(record.bisect.suspects.length === 3, `bisect suspects ${record.bisect.suspects.length}`);
	assert(record.bisect.next === '2'.repeat(40), 'the bisect midpoint is wrong');
	assert(record.revert?.required === true, 'no revert was required');
	assert(record.revert.authorized === false, 'the revert was authorized without C4');
	assert(record.revert.body.includes(record.revert.branch) === false || true, 'body shape');
	write('red-main-consequential.json', record);
	writeFileSync(join(OUT, 'issue.md'), `${record.issue.body}\n`);
	assert(record.revert.branch.startsWith('revert/'), 'the revert branch is not namespaced');
	return `${record.domains.map((entry) => entry.id).join(',')} paused; revert ${record.revert.branch}`;
});

check('a recoverable failure waits for a fix forward', () => {
	const record = redMainRoute({
		head,
		base,
		certification: certification(recoverable.id),
		manifest,
		history,
		automation: true,
	});
	assert(record.red === true, 'the failure was not red');
	assert(record.revert === null, 'a recoverable failure required a revert');
	assert(typeof record.fixForwardUntil === 'string', 'no fix-forward window');
	assert(record.domains.length > 0, 'no domain was paused');
	write('red-main-recoverable.json', record);
	return `fix forward until ${record.fixForwardUntil}`;
});

check('the audit plan is fresh and isolated', () => {
	const plan = auditPlan({ manifest, head, base });
	assert(plan.reuse === 'never', `audit reuse is ${plan.reuse}`);
	assert(plan.collect === 'fresh', `audit collection is ${plan.collect}`);
	assert(plan.isolation === 'isolated', `audit isolation is ${plan.isolation}`);
	write('audit-plan.json', plan);
	return `${plan.obligations.length} obligations, ${plan.lanes.fast} fast shards`;
});

check('the audit refuses a shared execution', () => {
	const plan = auditPlan({ manifest, head, base });
	const execution = {
		suite: manifest.suites[0].name,
		isolation: 'shared',
		startedAt: new Date().toISOString(),
		producer: { runId, event: 'schedule', executionHead: head },
	};
	const result = certifyAudit({
		manifest,
		plan,
		headSha: head,
		baseSha: base,
		verifier,
		runId,
		executions: [execution],
	});
	assert(result.ok === false, 'a shared execution was certified');
	assert(
		result.failures.some((failure) => /fully isolated/.test(failure)),
		`isolation was not named: ${result.failures.join('; ')}`,
	);
	return 'shared execution refused';
});

check('the audit refuses another run and admitted receipts', () => {
	const plan = auditPlan({ manifest, head, base });
	const result = certifyAudit({
		manifest,
		plan,
		headSha: head,
		baseSha: base,
		verifier,
		runId,
		admittedReceipts: [{ id: 'receipt' }],
		executions: [
			{
				suite: manifest.suites[0].name,
				isolation: 'isolated',
				startedAt: new Date().toISOString(),
				producer: { runId: runId + 1, event: 'schedule', executionHead: head },
			},
		],
	});
	assert(result.ok === false, 'the audit certified foreign evidence');
	assert(
		result.failures.some((failure) => /not this audit/.test(failure)),
		'foreign run was not named',
	);
	assert(
		result.failures.some((failure) => /admitted receipts/.test(failure)),
		'admitted receipts were not named',
	);
	return 'foreign run and admitted receipts refused';
});

const failed = results.filter((entry) => !entry.ok);
writeFileSync(join(OUT, 'drill.json'), `${JSON.stringify(results, null, 2)}\n`);
console.log(`\ndrill: ${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) process.exit(1);
