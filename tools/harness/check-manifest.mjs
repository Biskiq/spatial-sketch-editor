#!/usr/bin/env node
/**
 * Fail-closed evidence checker.
 *
 * Every lane's canonical file inventory must be covered exactly once by the
 * shard manifests, and every required suite must have produced a manifest. On
 * the Full certification profile the canonical case inventory is required too:
 * the union of executed case IDs must equal it with exact multiplicity. A
 * missing, malformed or stale artifact is a failure, not an absent result.
 *
 * Lanes that the plan intentionally leaves inactive (for example Heavy on a
 * Lean run) keep their discovery artifacts: their files still belong to the
 * complete suite and must be attributed to them, but no manifest may exist.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { discoveryFilesDigest, discoveryPayloadDigest } from '../verify/discovery.mjs';
import { obligationsForSuite } from '../verify/manifest.mjs';
import { API_SHARDS, inventory, inventoryIssues, shardFiles } from './api-shards.mjs';

function argument(name) {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
}

function fail(message) {
	console.error(`evidence: ${message}`);
	process.exit(1);
}

function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, 'utf8'));
	} catch (error) {
		fail(`unreadable ${path}: ${error.message}`);
	}
}

function record(value, message) {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(message);
	return value;
}

function string(value, message) {
	if (typeof value !== 'string' || value.length === 0) fail(message);
	return value;
}

function nonNegativeInteger(value, message) {
	if (!Number.isInteger(value) || value < 0) fail(message);
	return value;
}

const HEAD = process.env.GITHUB_SHA ?? null;
const SHA = /^[0-9a-f]{40}$/;

function sameHead(value, label) {
	if (value === null || value === undefined) return;
	if (typeof value !== 'string' || !SHA.test(value)) fail(`${label} has an invalid head`);
	if (HEAD && value !== HEAD) fail(`${label} is from head ${value}, not ${HEAD}`);
}

const evidenceDirectory = resolve(argument('--evidence') ?? '.harness/evidence');
const planPath = argument('--plan');
const plan = planPath
	? readJson(planPath)
	: {
			profile: process.env.PROFILE ?? 'full',
			heavy: (process.env.HEAVY ?? '1') === '1',
			api: (process.env.API ?? '1') === '1',
			requiredSuites: JSON.parse(process.env.REQUIRED_SUITES ?? '[]'),
			lanes: JSON.parse(process.env.LANES ?? '{}'),
		};
record(plan, 'the plan is not an object');
if (plan.profile !== 'full' && plan.profile !== 'lean') {
	fail(`unknown certification profile ${JSON.stringify(plan.profile)}`);
}
if (!Array.isArray(plan.requiredSuites) || plan.requiredSuites.length === 0) {
	fail('the plan names no required suites');
}
const LANES = ['fast', 'arch', 'heavy', 'cohort'];
const lanes = record(plan.lanes ?? {}, 'the plan has no lane map');
for (const lane of LANES) nonNegativeInteger(lanes[lane], `the plan has no ${lane} lane count`);
for (const lane of Object.keys(lanes)) {
	if (!LANES.includes(lane)) fail(`the plan names an unknown lane ${JSON.stringify(lane)}`);
}
// A lane may only be replaced by admitted evidence that the admission record
// actually applied. The expected population still names it, so the receipt is
// checked against the same canonical discovery a fresh run is checked against.
const admittedSuites = Array.isArray(plan.admitted) ? plan.admitted : [];
const fastAdmitted = admittedSuites.includes('npm run test:fast');
const admissionPath = argument('--admission');
let admission = null;
if (admissionPath) {
	if (!existsSync(admissionPath)) fail(`the admitted evidence ${admissionPath} is missing`);
	admission = record(readJson(admissionPath), 'the admission record is not an object');
}
if (lanes.fast < 1 && !fastAdmitted) {
	fail(`lane counts are not certifiable: ${JSON.stringify(lanes)}`);
}
if (lanes.fast > 0 && fastAdmitted) {
	fail('the plan both schedules and admits the fast lane');
}
if (fastAdmitted && admission === null) {
	fail('the fast lane was replaced by admitted evidence that is missing');
}
if (lanes.arch !== 1 || lanes.cohort !== 1) {
	fail(`lane counts are not certifiable: ${JSON.stringify(lanes)}`);
}
const heavyActive = lanes.heavy === 1;
const apiActive = plan.requiredSuites.includes('npm run test:api');
if (heavyActive !== Boolean(plan.heavy)) fail('the heavy lane disagrees with the plan');
if (apiActive !== Boolean(plan.api)) fail('the API suite disagrees with the plan');
if (plan.profile === 'full' && (!plan.heavy || !plan.api)) {
	fail('the Full certification profile requires heavy and API evidence');
}

let entries;
try {
	entries = readdirSync(evidenceDirectory).filter((name) => name.endsWith('.manifest.json'));
} catch (error) {
	fail(`no evidence directory (${error.message})`);
}
if (entries.length === 0) fail('no suite manifests were uploaded');

const manifests = entries.sort().map((name) => ({
	name,
	value: record(readJson(join(evidenceDirectory, name)), `${name} is not an object`),
}));

const bySuite = new Map();
for (const { name, value } of manifests) {
	string(value.suite, `${name} has no suite`);
	if (!bySuite.has(value.suite)) bySuite.set(value.suite, []);
	bySuite.get(value.suite).push({ name, ...value });
}

const required = new Set(plan.requiredSuites);
for (const suite of required) {
	if (!bySuite.has(suite)) fail(`required suite ${JSON.stringify(suite)} produced no manifest`);
}
for (const suite of bySuite.keys()) {
	if (!required.has(suite)) fail(`unexpected suite evidence ${JSON.stringify(suite)}`);
}

function verifyManifest(manifest) {
	const { name } = manifest;
	const value = manifest;
	if (value.schemaVersion !== 1) fail(`${name} has an unknown schema version`);
	if (!['vitest', 'tap', 'command'].includes(value.kind)) fail(`${name} has an unknown kind`);
	sameHead(value.head, name);
	record(value.counts, `${name} has no counts`);
	for (const key of ['files', 'cases', 'passed', 'failed', 'skipped', 'todo']) {
		nonNegativeInteger(value.counts[key], `${name} has no ${key} count`);
	}
	if (!Array.isArray(value.files)) fail(`${name} has no file list`);
	if (!Array.isArray(value.skipped) || !Array.isArray(value.todo)) {
		fail(`${name} has no skip/todo lists`);
	}
	if (value.counts.files !== value.files.length) {
		fail(`${name} counts ${value.counts.files} files but lists ${value.files.length}`);
	}
	if (
		value.counts.cases !==
		value.counts.passed + value.counts.failed + value.counts.skipped + value.counts.todo
	) {
		fail(`${name} counts do not add up`);
	}
	if (value.counts.failed > 0) fail(`${value.suite} reported ${value.counts.failed} failed cases`);
	if (value.counts.skipped > 0)
		fail(`${value.suite} reported ${value.counts.skipped} skipped cases`);
	if (value.counts.todo > 0) fail(`${value.suite} reported ${value.counts.todo} todo cases`);
	if (value.kind === 'command' && value.exitCode !== 0)
		fail(`${value.suite} exited ${value.exitCode}`);
	if (value.kind === 'command' && (value.counts.cases > 0 || value.files.length > 0)) {
		fail(`${name} is a command with test evidence`);
	}
	if (value.kind === 'vitest') {
		if (value.counts.files === 0 || value.counts.cases === 0)
			fail(`${value.suite} is an empty lane`);
		let cases = 0;
		for (const file of value.files) {
			record(file, `${name} has an invalid file entry`);
			string(file.path, `${name} has a file entry without a path`);
			if (!Array.isArray(file.cases) || file.cases.length === 0) {
				fail(`${value.suite} collected no cases in ${file.path}`);
			}
			for (const test of file.cases) {
				record(test, `${name} has an invalid case entry`);
				const id = string(test.id, `${name} has a case without an id`);
				if (!id.startsWith(`${file.path}::`)) fail(`${id} does not belong to ${file.path}`);
				if (test.status !== 'passed') fail(`${file.path} case ${id} is ${test.status}`);
			}
			cases += file.cases.length;
		}
		if (cases !== value.counts.cases)
			fail(`${name} lists ${cases} cases but counts ${value.counts.cases}`);
	}
	if (value.kind === 'tap') {
		record(value.tap, `${name} has no TAP summary`);
		for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
			nonNegativeInteger(value.tap[key], `${name} has no TAP ${key}`);
		}
		if (value.tap.parsed !== true) {
			const problems = Array.isArray(value.tap.problems)
				? value.tap.problems.join('; ')
				: 'unparsed';
			fail(`${value.suite} has no complete TAP summary (${problems})`);
		}
		if (value.tap.cancelled > 0)
			fail(`${value.suite} reported ${value.tap.cancelled} cancelled tests`);
		if (value.tap.tests === 0) fail(`${value.suite} executed no tests`);
		if (value.tap.pass !== value.tap.tests) fail(`${value.suite} did not pass every test`);
		if (value.tap.plan !== value.tap.tests)
			fail(`${value.suite} TAP plan does not match its total`);
		if (
			value.counts.cases !== value.tap.tests ||
			value.counts.passed !== value.tap.pass ||
			value.counts.failed !== value.tap.fail ||
			value.counts.skipped !== value.tap.skipped ||
			value.counts.todo !== value.tap.todo
		) {
			fail(`${value.suite} manifest counts disagree with TAP`);
		}
		if (value.exitCode !== 0) fail(`${value.suite} exited ${value.exitCode}`);
		if (value.files.length === 0) fail(`${value.suite} is an empty lane`);
	}
}

for (const list of bySuite.values()) for (const manifest of list) verifyManifest(manifest);

function readDiscovery(lane, cases) {
	const name = `discover.${lane}${cases ? '.cases' : ''}.json`;
	const path = join(evidenceDirectory, name);
	if (!existsSync(path)) {
		fail(`${lane} has no ${cases ? 'canonical case inventory' : 'canonical discovery artifact'}`);
	}
	const value = record(readJson(path), `${name} is not an object`);
	if (value.schemaVersion !== 1) fail(`${name} has an unknown schema version`);
	if (value.lane !== lane) fail(`${name} names lane ${JSON.stringify(value.lane)}`);
	if (value.kind !== (cases ? 'cases' : 'files'))
		fail(`${name} has kind ${JSON.stringify(value.kind)}`);
	sameHead(value.head, name);
	if (!Array.isArray(value.files) || value.files.length === 0) fail(`${name} lists no files`);
	// A discovery admitted across commits carries no single execution head. It
	// carries the admitted identity, which the admission record must name.
	const admitted = value.admitted ?? null;
	if (admitted !== null) {
		record(admitted, `${name} has an invalid admitted marker`);
		string(admitted.identity, `${name} has an admitted marker without an identity`);
	}
	const files = [];
	const seen = new Set();
	for (const entry of value.files) {
		record(entry, `${name} has an invalid file entry`);
		const file = string(entry.path, `${name} has a file without a path`);
		if (seen.has(file)) fail(`${name} repeats ${file}`);
		seen.add(file);
		files.push(file);
	}
	if (!cases) return { files, cases: null, caseList: null, admitted };
	if (!Array.isArray(value.cases) || value.cases.length === 0) fail(`${name} lists no cases`);
	const counts = new Map();
	const caseList = [];
	for (const entry of value.cases) {
		record(entry, `${name} has an invalid case entry`);
		const file = string(entry.path, `${name} has a case without a path`);
		if (!seen.has(file)) fail(`${name} has a case for undiscovered ${file}`);
		const caseName = string(entry.name, `${name} has a case without a name`);
		const id = string(entry.id, `${name} has a case without an id`);
		if (id !== `${file}::${caseName}`) fail(`${name} has a malformed case id ${id}`);
		// `path::name` cannot name two cases apart. An inventory that repeats an
		// id is ambiguous, so it is not certifiable.
		if (counts.has(id)) fail(`${name} repeats the case id ${id}`);
		counts.set(id, 1);
		caseList.push({ id, path: file });
	}
	return { files, cases: counts, caseList, admitted };
}

const laneSuites = {
	fast: 'npm run test:fast',
	arch: 'npm run test:arch',
	heavy: 'npm run test:heavy',
	cohort: 'npm run test:cohort',
};
const discoveries = new Map();
for (const lane of LANES) {
	// An admitted fast lane is always certified against its exact case
	// inventory, even on the Lean profile, because the receipt that replaced the
	// shards can only be proven by an exact case multiset.
	discoveries.set(
		lane,
		readDiscovery(lane, plan.profile === 'full' || (lane === 'fast' && fastAdmitted)),
	);
}
const complete = readDiscovery('complete', false);

// An admitted discovery is only evidence when the admission record names the
// same identity and applied it. The canonical files and case multiset are still
// checked exactly as for a fresh collection.
for (const lane of LANES) {
	const { admitted, files, caseList } = discoveries.get(lane);
	if (!admitted) continue;
	if (admission === null) {
		fail(`${lane} discovery was admitted upstream but no admission record was supplied`);
	}
	if (!(admission.applied?.discovery ?? []).includes(lane)) {
		fail(`${lane} discovery was not applied by the admission`);
	}
	if (admission.discovery?.[lane]?.identity !== admitted.identity) {
		fail(`${lane} discovery identity does not match the admission`);
	}
	// The identity binds the tree and the inputs, not the payload. Recompute the
	// payload digest from the files and cases on disk and require the admitted
	// value, so a materialized inventory cannot be trimmed or extended while
	// keeping a valid identity.
	// A Lean run reads only the file list for lanes it does not certify by case;
	// each shape is bound by the digest the admission recorded for it.
	const cases = caseList !== null;
	const expected = cases
		? admission.discovery?.[lane]?.payloadDigest
		: admission.discovery?.[lane]?.filesDigest;
	if (typeof expected !== 'string' || expected.length === 0) {
		fail(`${lane} admission names no ${cases ? 'payload' : 'file'} digest`);
	}
	const actual = cases
		? discoveryPayloadDigest({ files, cases: caseList })
		: discoveryFilesDigest({ files });
	if (actual !== expected) {
		fail(
			`${lane} materialized discovery does not match the admitted ${cases ? 'payload' : 'files'}`,
		);
	}
	const marker = cases ? admitted.payloadDigest : admitted.filesDigest;
	if (marker && marker !== expected) fail(`${lane} admitted marker names another payload`);
}

// The lane discoveries must partition the complete suite. Every complete file
// belongs to exactly one lane, including a lane that this plan leaves inactive:
// the discovery artifact still names its population, while the check below
// refuses any manifest for that lane.
const laneOwner = new Map();
for (const lane of LANES) {
	const { files } = discoveries.get(lane);
	const active = Number(lanes[lane]) > 0;
	for (const file of files) {
		if (laneOwner.has(file)) fail(`${file} is in both ${laneOwner.get(file)} and ${lane}`);
		laneOwner.set(file, { lane, active });
	}
}
const completeFiles = new Set(complete.files);
for (const file of completeFiles) {
	if (!laneOwner.has(file)) fail(`${file} belongs to no lane discovery`);
}
for (const file of laneOwner.keys()) {
	if (!completeFiles.has(file)) fail(`${file} is in a lane but not in the complete suite`);
}

for (const lane of LANES) {
	const suite = laneSuites[lane];
	const count = Number(lanes[lane]);
	const list = bySuite.get(suite) ?? [];
	if (count === 0) {
		if (list.length > 0) fail(`${lane} produced evidence while the plan expected no shard`);
		continue;
	}
	if (list.length !== count) {
		fail(`${lane} produced ${list.length} shard manifests, the plan expects ${count}`);
	}
	const expectedShards =
		lane === 'fast' ? Array.from({ length: count }, (_, i) => `${i + 1}/${count}`) : [null];
	const seenShards = new Set();
	for (const manifest of list) {
		const shard = manifest.shard ?? null;
		if (!expectedShards.includes(shard)) {
			fail(`${lane} produced unexpected shard ${JSON.stringify(shard)}`);
		}
		if (seenShards.has(shard)) fail(`${lane} produced shard ${shard} twice`);
		seenShards.add(shard);
	}
	const discovery = discoveries.get(lane);
	const expectedFiles = new Set(discovery.files);
	const seenFiles = new Map();
	const executedCases = new Map();
	for (const manifest of list) {
		for (const file of manifest.files) {
			if (!expectedFiles.has(file.path))
				fail(`${lane} ran ${file.path}, which discovery does not list`);
			const previous = seenFiles.get(file.path);
			if (previous !== undefined) {
				fail(`${lane} ran ${file.path} in both ${previous} and ${manifest.shard ?? 'a shard'}`);
			}
			seenFiles.set(file.path, manifest.shard ?? 'a shard');
			for (const test of file.cases) {
				if (test.status !== 'passed') fail(`${lane} case ${test.id} is ${test.status}`);
				executedCases.set(test.id, (executedCases.get(test.id) ?? 0) + 1);
			}
		}
	}
	for (const file of expectedFiles) {
		if (!seenFiles.has(file)) fail(`${lane} is missing ${file}; a shard was dropped`);
	}
	for (const file of seenFiles.keys()) {
		if (!expectedFiles.has(file)) fail(`${lane} ran an undiscovered file ${file}`);
	}
	// Without a case inventory the in-run contract is exact file coverage, no
	// cross-file duplicate identity and zero skips. The Full profile adds the
	// canonical case inventory below.
	if (discovery.cases) {
		const missing = [...discovery.cases].filter(
			([id, count]) => (executedCases.get(id) ?? 0) < count,
		);
		const extra = [...executedCases].filter(
			([id, count]) => (discovery.cases.get(id) ?? 0) < count,
		);
		if (missing.length > 0) {
			fail(`${lane} did not execute ${missing[0][0]} (and ${missing.length - 1} more)`);
		}
		if (extra.length > 0) fail(`${lane} executed an undiscovered case ${extra[0][0]}`);
	}
}

/**
 * The admitted fast receipt must prove the same population a fresh run would.
 *
 * This is the substitution rule: exact files and exact case multiset against
 * the canonical discovery, under the plan's admitted verifier. A receipt that
 * is missing a case, carries an extra one, or was admitted under another
 * verifier is a failure, never a silent pass.
 */
if (fastAdmitted) {
	if (admission.applied?.fast !== true || admission.fast?.hit !== true) {
		fail('the fast lane was admitted but not applied');
	}
	const receipt = record(admission.fast.receipt, 'the admitted fast receipt is missing');
	if (receipt.suite !== laneSuites.fast) {
		fail(`the admitted receipt is for ${JSON.stringify(receipt.suite)}`);
	}
	// Accounting credits one receipt per named obligation. An admission that
	// removes the suite must carry *every* obligation the suite owns — not merely
	// a non-empty list — or the removed job's guarantees go unaccounted.
	const obligationManifest = record(
		readJson(resolve(argument('--manifest') ?? 'tools/verify/obligations.json')),
		'the obligation manifest is not an object',
	);
	const owned = obligationsForSuite(obligationManifest, laneSuites.fast)
		.map((obligation) => obligation.id)
		.sort();
	const claimed = Array.isArray(admission.fast.obligations)
		? admission.fast.obligations.slice().sort()
		: null;
	if (!claimed || claimed.length === 0) fail('the admitted fast lane names no obligations');
	if (new Set(claimed).size !== claimed.length) {
		fail('the admitted fast lane repeats an obligation');
	}
	if (JSON.stringify(claimed) !== JSON.stringify(owned)) {
		fail(
			`the admitted fast lane names ${claimed.length} obligations, ${laneSuites.fast} owns ${owned.length}`,
		);
	}
	if (!plan.admittedVerifier || receipt.verifier?.digest !== plan.admittedVerifier) {
		fail('the admitted fast receipt was admitted under another verifier');
	}
	const discovery = discoveries.get('fast');
	if (!discovery.cases) fail('the fast lane has no canonical case inventory to compare');
	const receiptFiles = new Set(receipt.inventory?.files ?? []);
	const expectedFiles = new Set(discovery.files);
	for (const file of expectedFiles) {
		if (!receiptFiles.has(file)) fail(`the admitted fast receipt is missing ${file}`);
	}
	for (const file of receiptFiles) {
		if (!expectedFiles.has(file)) fail(`the admitted fast receipt ran undiscovered ${file}`);
	}
	const receiptCases = receipt.inventory?.cases ?? {};
	for (const [id, count] of discovery.cases) {
		if ((receiptCases[id] ?? 0) !== count) {
			fail(
				`the admitted fast receipt executed ${id} ${receiptCases[id] ?? 0} times, expected ${count}`,
			);
		}
	}
	for (const [id, count] of Object.entries(receiptCases)) {
		if ((discovery.cases.get(id) ?? 0) !== count) {
			fail(`the admitted fast receipt executed an undiscovered case ${id}`);
		}
	}
	for (const key of ['failed', 'skipped', 'todo']) {
		if ((receipt.inventory?.counts?.[key] ?? 0) > 0) {
			fail(`the admitted fast receipt reported ${receipt.inventory.counts[key]} ${key} cases`);
		}
	}
}

if (apiActive) {
	const list = bySuite.get('npm run test:api') ?? [];
	const shards = Object.keys(API_SHARDS);
	if (list.length !== shards.length) {
		fail(`the API lane produced ${list.length} shard manifests, the plan expects ${shards.length}`);
	}
	const issues = inventoryIssues();
	if (issues.length > 0) fail(`the API inventory is inconsistent: ${issues.join('; ')}`);
	const allFiles = new Set(inventory().files.map((file) => `apps/api/tests/${file}`));
	const expectedFiles = new Set();
	const seenShards = new Set();
	const seenFiles = new Set();
	for (const manifest of list) {
		const shard = manifest.shard;
		if (!shards.includes(shard))
			fail(`the API lane produced unknown shard ${JSON.stringify(shard)}`);
		if (seenShards.has(shard)) fail(`the API lane produced shard ${shard} twice`);
		seenShards.add(shard);
		const wanted = new Set(shardFiles(shard).map((file) => `apps/api/tests/${file}`));
		if (wanted.size === 0) fail(`the API shard ${shard} has no test files`);
		for (const file of manifest.files) {
			if (!wanted.has(file.path)) fail(`the API shard ${shard} ran unexpected ${file.path}`);
			if (seenFiles.has(file.path)) fail(`the API lane ran ${file.path} twice`);
			seenFiles.add(file.path);
			expectedFiles.add(file.path);
		}
		if (manifest.files.length !== wanted.size) {
			fail(`the API shard ${shard} lists ${manifest.files.length} of ${wanted.size} files`);
		}
	}
	for (const file of allFiles) {
		if (!expectedFiles.has(file)) fail(`the API lane is missing ${file}`);
	}
	for (const file of expectedFiles) {
		if (!allFiles.has(file))
			fail(`the API lane ran ${file}, which the complete runner does not import`);
	}
}

const shardCounts = LANES.map((lane) => `${lane}:${lanes[lane]}`).join(' ');
console.log(
	`evidence: ${manifests.length} manifests, ${shardCounts}, ${plan.requiredSuites.length} required suites passed`,
);
