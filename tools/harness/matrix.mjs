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
import { mkdirSync, writeFileSync } from 'node:fs';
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
	const fastShards = profile === 'full' ? 4 : 2;

	const include = [];
	const fastSuites = SUITES.filter((suite) => suite.lane === 'fast').map((suite) => suite.name);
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
	if (archJob) archJob.suites.push('npm run test:cohort');

	return {
		schemaVersion: 1,
		profile,
		heavy,
		api,
		fastShards,
		requiredSuites: requiredSuites(profile, { heavy, api }),
		lanes: {
			fast: fastShards,
			arch: 1,
			heavy: heavy ? 1 : 0,
			cohort: 1,
		},
		include,
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const profile = argument('--profile');
	if (profile !== 'lean' && profile !== 'full') {
		console.error('matrix: --profile lean|full is required');
		process.exit(2);
	}
	const heavy = (argument('--heavy') ?? (profile === 'full' ? '1' : '0')) === '1';
	const api = (argument('--api') ?? (profile === 'full' ? '1' : '0')) === '1';
	let plan;
	try {
		plan = buildPlan(profile, { heavy, api });
	} catch (error) {
		console.error(`matrix: ${error.message}`);
		process.exit(2);
	}
	const planPath = argument('--plan');
	if (planPath) {
		// A fresh CI checkout has no .harness directory yet.
		mkdirSync(dirname(planPath), { recursive: true });
		writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
	}
	console.log(JSON.stringify({ include: plan.include }));
}
