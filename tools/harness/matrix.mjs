#!/usr/bin/env node
/**
 * The workflow matrix and the verification plan, derived from one contract.
 *
 * The merge-gate workflow feeds this output to `fromJSON`, so the jobs and the
 * suites the aggregate requires cannot drift apart. The DB-backed API lane is
 * its own job (it needs a Postgres service), so it is not in the matrix.
 *
 * The plan names the exact suite population the evidence checker must see. Fast
 * shards are replaced by the duration-balanced planner, so their count is an
 * input to the plan rather than a positional `--shard`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SUITES, requiredSuites } from './suites.mjs';

function argument(name) {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
}

export function buildPlan(profile, options = {}) {
	if (profile !== 'lean' && profile !== 'full') throw new Error('profile must be lean or full');
	const heavy = options.heavy ?? profile === 'full';
	const api = options.api ?? profile === 'full';
	if (profile === 'full' && (!heavy || !api))
		throw new Error('the Full profile requires heavy and API evidence');
	// A suite whose evidence was admitted upstream is not scheduled. The
	// expected population still names it, so the evidence checker can require
	// the admitted receipt instead of a fresh manifest.
	const admitted = [...(options.admitted ?? [])];
	// A postsubmit or diagnostic run names exactly the suites it must execute.
	// The filter never adds a suite and never changes lane semantics.
	const only = options.only ? new Set(options.only) : null;
	const allowed = (suite) => !only || only.has(suite.name);
	const fastAdmitted = admitted.includes('npm run test:fast');
	const fastSuites = SUITES.filter((suite) => suite.lane === 'fast')
		.filter(allowed)
		.map((suite) => suite.name);
	const fastShards = fastAdmitted || fastSuites.length === 0 ? 0 : profile === 'full' ? 4 : 2;

	const include = [];
	for (let index = 1; index <= fastShards; index += 1) {
		include.push({
			job: `fast ${index}/${fastShards}`,
			slug: `test-fast-${index}`,
			suites: fastSuites,
			lane: 'fast',
			shard: `${index}/${fastShards}`,
			planned: true,
		});
	}
	for (const suite of SUITES) {
		if (!allowed(suite)) continue;
		// A standalone producer runs inside the static job; it is never a matrix
		// entry, but its manifest is still required evidence.
		if (suite.standalone) continue;
		if (suite.kind === 'tap') continue;
		if (suite.lane === 'fast') continue;
		if (suite.lane === 'heavy' && !heavy) continue;
		// The shared cohort keeps its own manifest and canonical discovery, but it
		// shares the arch job's checkout and install rather than paying a second
		// setup for a three-second suite.
		if (suite.lane === 'cohort') continue;
		const job = suite.group ?? suite.name;
		let entry = include.find((candidate) => candidate.job === job);
		if (!entry) {
			entry = {
				job,
				slug: suite.groupSlug ?? suite.slug,
				suites: [],
				lane: suite.lane ?? null,
			};
			include.push(entry);
		}
		entry.suites.push(suite.name);
	}

	const archJob = include.find((entry) => entry.lane === 'arch');
	const cohortSuite = SUITES.find((suite) => suite.lane === 'cohort');
	if (archJob && cohortSuite && allowed(cohortSuite)) archJob.suites.push('npm run test:cohort');

	return {
		schemaVersion: 1,
		profile,
		heavy,
		api,
		fastShards,
		requiredSuites: requiredSuites(profile, { heavy, api }).filter(
			(name) => !admitted.includes(name) && (!only || only.has(name)),
		),
		admitted,
		lanes: {
			fast: fastShards,
			arch: 1,
			heavy: heavy ? 1 : 0,
			cohort: 1,
		},
		include,
	};
}

/**
 * The admitted suites a scheduling decision may remove.
 *
 * Only an admission that was admitted *and* applied is read, so a shadow
 * decision can never drop a job.
 */
export function admittedSuites(record) {
	if (!record || record.kind !== 'admission') return [];
	const admitted = [];
	if (record.applied?.fast === true && record.fast?.hit === true)
		admitted.push('npm run test:fast');
	return admitted;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const profile = argument('--profile');
	if (profile !== 'lean' && profile !== 'full') {
		console.error('matrix: --profile lean|full is required');
		process.exit(2);
	}
	const heavy = (argument('--heavy') ?? (profile === 'full' ? '1' : '0')) === '1';
	const api = (argument('--api') ?? (profile === 'full' ? '1' : '0')) === '1';
	let admission = null;
	const admissionPath = argument('--admission');
	if (admissionPath) {
		try {
			admission = JSON.parse(readFileSync(admissionPath, 'utf8'));
		} catch {
			// A missing or malformed admission is not a hit; every job still runs.
			admission = null;
		}
	}
	let only = null;
	const inlineOnly = argument('--only');
	if (inlineOnly) only = inlineOnly.split('|').filter(Boolean);
	const onlyFile = argument('--only-file');
	if (onlyFile) {
		try {
			const value = JSON.parse(readFileSync(onlyFile, 'utf8'));
			if (!Array.isArray(value.requiredSuites)) throw new Error('requiredSuites is not an array');
			only = value.requiredSuites;
		} catch (error) {
			console.error(`matrix: unreadable --only-file ${onlyFile}: ${error.message}`);
			process.exit(2);
		}
	}
	let plan;
	try {
		plan = buildPlan(profile, { heavy, api, admitted: admittedSuites(admission), only });
	} catch (error) {
		console.error(`matrix: ${error.message}`);
		process.exit(2);
	}
	if (admission?.identities?.verifierDigest) {
		plan.admittedVerifier = admission.identities.verifierDigest;
	}
	const planPath = argument('--plan');
	if (planPath) {
		// A fresh CI checkout has no .harness directory yet.
		mkdirSync(dirname(planPath), { recursive: true });
		writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
	}
	console.log(JSON.stringify({ include: plan.include }));
}
