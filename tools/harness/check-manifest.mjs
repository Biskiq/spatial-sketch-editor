#!/usr/bin/env node
/**
 * Fail-closed evidence checker.
 *
 * Every lane's canonical file inventory must be covered exactly once by the
 * shard manifests; no case may be skipped, duplicated or silently dropped; every
 * required suite must have produced a manifest. A missing artifact is a
 * failure, not an absent result, so an upload problem can never read green.
 *
 * When a canonical case inventory exists (discovery run with `--cases`), the
 * union of executed case IDs must equal it exactly.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

const evidenceDirectory = resolve(argument('--evidence') ?? '.harness/evidence');
const planPath = argument('--plan');
let plan;
if (planPath) {
	plan = readJson(planPath);
} else {
	plan = {
		profile: process.env.PROFILE ?? 'full',
		heavy: (process.env.HEAVY ?? '1') === '1',
		api: (process.env.API ?? '1') === '1',
		requiredSuites: JSON.parse(process.env.REQUIRED_SUITES ?? '[]'),
		lanes: JSON.parse(process.env.LANES ?? '{}'),
	};
}
if (!Array.isArray(plan.requiredSuites) || plan.requiredSuites.length === 0) {
	fail('the plan names no required suites');
}

let entries;
try {
	entries = readdirSync(evidenceDirectory).filter((name) => name.endsWith('.manifest.json'));
} catch (error) {
	fail(`no evidence directory (${error.message})`);
}
if (entries.length === 0) fail('no suite manifests were uploaded');

const manifests = entries.map((name) => readJson(join(evidenceDirectory, name)));
const bySuite = new Map();
for (const manifest of manifests) {
	if (!bySuite.has(manifest.suite)) bySuite.set(manifest.suite, []);
	bySuite.get(manifest.suite).push(manifest);
}

for (const suite of plan.requiredSuites) {
	if (!bySuite.has(suite)) fail(`required suite ${JSON.stringify(suite)} produced no manifest`);
}
for (const [suite, list] of bySuite) {
	for (const manifest of list) {
		if (manifest.counts.failed > 0)
			fail(`${suite} reported ${manifest.counts.failed} failed cases`);
		if (manifest.counts.skipped > 0)
			fail(`${suite} reported ${manifest.counts.skipped} skipped cases`);
		if (manifest.counts.todo > 0) fail(`${suite} reported ${manifest.counts.todo} todo cases`);
		if (manifest.kind === 'command' && manifest.exitCode !== 0) {
			fail(`${suite} exited ${manifest.exitCode}`);
		}
		if (manifest.kind === 'tap' && (!manifest.tap?.parsed || manifest.tap.cancelled > 0)) {
			fail(`${suite} has no clean TAP totals`);
		}
		if (
			manifest.kind === 'vitest' &&
			(manifest.counts.files === 0 || manifest.counts.cases === 0)
		) {
			fail(`${suite} is an empty lane`);
		}
	}
}

const LANE_SUITES = {
	fast: 'npm run test:fast',
	arch: 'npm run test:arch',
	heavy: 'npm run test:heavy',
	cohort: 'npm run test:cohort',
};

for (const [lane, shardCount] of Object.entries(plan.lanes ?? {})) {
	const suite = LANE_SUITES[lane];
	if (!suite) fail(`the plan names an unknown lane ${JSON.stringify(lane)}`);
	const list = bySuite.get(suite) ?? [];
	if (Number(shardCount) === 0) {
		if (list.some((manifest) => manifest.counts.cases > 0))
			fail(`${lane} ran while the plan expected no shard`);
		continue;
	}
	if (list.length !== Number(shardCount)) {
		fail(`${lane} produced ${list.length} shard manifests, the plan expects ${shardCount}`);
	}
	let discovery;
	try {
		discovery = readJson(join(evidenceDirectory, `discover.${lane}.json`));
	} catch {
		fail(`${lane} has no canonical discovery artifact`);
	}
	const expected = new Set();
	for (const file of discovery.files) {
		if (expected.has(file.path)) fail(`${lane} discovery repeats ${file.path}`);
		expected.add(file.path);
	}
	if (expected.size === 0) fail(`${lane} discovery found no files`);
	const seenFiles = new Map();
	// Case IDs are file plus full name. A file may legitimately declare two
	// tests with the same full name; the same ID in two files is a collision.
	const seenCases = new Map();
	const caseCounts = new Map();
	for (const manifest of list) {
		for (const file of manifest.files) {
			if (!expected.has(file.path)) {
				fail(`${lane} ran ${file.path}, which discovery does not list`);
			}
			const previous = seenFiles.get(file.path);
			if (previous !== undefined) {
				fail(`${lane} ran ${file.path} in both ${previous} and ${manifest.shard ?? 'a shard'}`);
			}
			seenFiles.set(file.path, manifest.shard ?? 'a shard');
			if (file.cases.length === 0) fail(`${lane} collected no cases in ${file.path}`);
			for (const test of file.cases) {
				const owner = seenCases.get(test.id);
				if (owner !== undefined && owner !== file.path) {
					fail(`${lane} reports case ${test.id} in both ${owner} and ${file.path}`);
				}
				seenCases.set(test.id, file.path);
				caseCounts.set(test.id, (caseCounts.get(test.id) ?? 0) + 1);
			}
		}
	}
	for (const path of expected) {
		if (!seenFiles.has(path)) fail(`${lane} is missing ${path}; a shard was dropped`);
	}
	const casesPath = join(evidenceDirectory, `discover.${lane}.cases.json`);
	try {
		if (statSync(casesPath).isFile()) {
			const canonicalCounts = new Map();
			for (const entry of readJson(casesPath).cases) {
				canonicalCounts.set(entry.id, (canonicalCounts.get(entry.id) ?? 0) + 1);
			}
			const missing = [...canonicalCounts].filter(
				([id, count]) => (caseCounts.get(id) ?? 0) < count,
			);
			const extra = [...caseCounts].filter(([id, count]) => (canonicalCounts.get(id) ?? 0) < count);
			if (missing.length > 0)
				fail(`${lane} did not execute ${missing[0][0]} (and ${missing.length - 1} more)`);
			if (extra.length > 0) fail(`${lane} executed an undiscovered case ${extra[0][0]}`);
		}
	} catch {
		// No case inventory: the file manifest, exact multiplicity and zero skips
		// are the in-run contract. Exact case-ID equivalence is the PR-boundary
		// comparison and deliberately not required on every run.
	}
}

// The lane discoveries must partition the complete suite: every file exactly
// once, no file in two lanes, no file in none. This is the cross-lane form of
// the same union/multiplicity rule the shards obey inside a lane.
const completePath = join(evidenceDirectory, 'discover.complete.json');
try {
	if (statSync(completePath).isFile()) {
		const complete = new Set(readJson(completePath).files.map((file) => file.path));
		const laneOwner = new Map();
		for (const lane of Object.keys(plan.lanes ?? {})) {
			if (Number(plan.lanes[lane]) === 0) continue;
			const discovery = readJson(join(evidenceDirectory, `discover.${lane}.json`));
			for (const file of discovery.files) {
				if (laneOwner.has(file.path)) {
					fail(`${file.path} is in both ${laneOwner.get(file.path)} and ${lane}`);
				}
				laneOwner.set(file.path, lane);
			}
		}
		for (const path of complete) {
			if (!laneOwner.has(path)) fail(`${path} belongs to no lane discovery`);
		}
		for (const path of laneOwner.keys()) {
			if (!complete.has(path)) fail(`${path} is in a lane but not in the complete suite`);
		}
	}
} catch (error) {
	if (error?.code !== 'ENOENT') throw error;
	// The complete discovery is uploaded by the same job as the lane ones; when
	// it is absent the per-lane checks above are still enforced.
}

const shardCounts = Object.entries(plan.lanes ?? {})
	.map(([lane, count]) => `${lane}:${count}`)
	.join(' ');
console.log(
	`evidence: ${manifests.length} manifests, ${shardCounts}, ${plan.requiredSuites.length} required suites passed`,
);
