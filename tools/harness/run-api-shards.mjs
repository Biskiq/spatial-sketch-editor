#!/usr/bin/env node
/**
 * Run the DB lane in three parallel, isolated shards.
 *
 * One Postgres service, one build, one migrated template. The auth/session and
 * lifecycle shards are cloned from the template; the core shard starts from an
 * empty database so its migration path is exercised from scratch. Each process
 * owns its own pool and schema, so no shard can observe another's data.
 *
 * Evidence: one TAP manifest per shard, with totals and a zero-skip refusal.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import pg from 'pg';

import { API_SHARDS, inventory, inventoryIssues, shardFiles } from './api-shards.mjs';
import { evidenceName, manifestForTap, tapSummary, writeJson } from './evidence.mjs';
import { outputTail, reportFailure, tapFailures } from './failure-summary.mjs';
import { executionInputsFor, producerForExecution } from './producer.mjs';
import { suiteFor } from './suites.mjs';

const { Client, Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
	console.error('run-api-shards: DATABASE_URL is required');
	process.exit(2);
}
const issues = inventoryIssues();
if (issues.length > 0) {
	console.error(`run-api-shards: ${issues.join('; ')}`);
	process.exit(2);
}
// The three shard runners must assign every test file exactly once. This is
// the same exact-membership rule the evidence checker enforces on the
// manifests, proven here before any process starts.
const complete = inventory();
const assigned = Object.keys(API_SHARDS).flatMap((shard) => shardFiles(shard));
const assignedSet = new Set(assigned);
if (assigned.length !== complete.files.length || assignedSet.size !== complete.files.length) {
	console.error(
		`run-api-shards: shard membership is ${assignedSet.size} unique of ${complete.files.length} files`,
	);
	process.exit(2);
}
for (const shard of Object.keys(API_SHARDS)) {
	if (shardFiles(shard).length === 0) {
		console.error(`run-api-shards: shard ${shard} is empty`);
		process.exit(2);
	}
}

const evidenceDirectory = process.env.EVIDENCE_DIR ?? '.harness/evidence';
mkdirSync(evidenceDirectory, { recursive: true });
const producer = producerForExecution({ job: process.env.GITHUB_JOB ?? 'api' });
const executionInputs = executionInputsFor();
const runTag = `pr1_${process.pid}_${Date.now().toString(36)}`;
const base = new URL(DATABASE_URL);
const adminUrl = new URL(DATABASE_URL);
adminUrl.pathname = '/postgres';

function databaseUrl(name) {
	const url = new URL(DATABASE_URL);
	url.pathname = `/${name}`;
	return url.toString();
}

function identifier(name) {
	if (!/^[a-z0-9_]+$/i.test(name)) throw new Error(`unsafe database identifier ${name}`);
	return `"${name}"`;
}

async function admin(statement) {
	const client = new Client({ connectionString: adminUrl.toString() });
	await client.connect();
	try {
		await client.query(statement);
	} finally {
		await client.end();
	}
}

const names = {
	template: `${base.pathname.slice(1)}_tpl_${runTag}`.replace(/[^a-z0-9_]/gi, '_').slice(0, 60),
	auth: `${base.pathname.slice(1)}_auth_${runTag}`.replace(/[^a-z0-9_]/gi, '_').slice(0, 60),
	lifecycle: `${base.pathname.slice(1)}_life_${runTag}`.replace(/[^a-z0-9_]/gi, '_').slice(0, 60),
	core: `${base.pathname.slice(1)}_core_${runTag}`.replace(/[^a-z0-9_]/gi, '_').slice(0, 60),
};

async function dropAll() {
	for (const name of [names.auth, names.lifecycle, names.core, names.template]) {
		await admin(`DROP DATABASE IF EXISTS ${identifier(name)} WITH (FORCE)`).catch(() => {});
	}
}

async function main() {
	const build = spawnSync('npm', ['run', 'build', '-w', '@biskiq/api'], { stdio: 'inherit' });
	if (build.status !== 0) throw new Error(`the API build failed (exit ${build.status})`);
	await dropAll();
	await admin(`CREATE DATABASE ${identifier(names.template)}`);
	const { runMigrations } = await import('../../apps/api/dist/migrate.js');
	const templatePool = new Pool({ connectionString: databaseUrl(names.template) });
	await runMigrations(templatePool);
	await templatePool.end();
	await admin(`CREATE DATABASE ${identifier(names.auth)} TEMPLATE ${identifier(names.template)}`);
	await admin(
		`CREATE DATABASE ${identifier(names.lifecycle)} TEMPLATE ${identifier(names.template)}`,
	);
	// The core shard owns migration-from-scratch: no template.
	await admin(`CREATE DATABASE ${identifier(names.core)}`);

	const started = Date.now();
	const results = await Promise.all(
		Object.keys(API_SHARDS).map((shard) => {
			const files = shardFiles(shard);
			const outputPath = join(evidenceDirectory, `api-${shard}.tap`);
			const viteNode = join(process.cwd(), 'node_modules/vite-node/vite-node.mjs');
			return new Promise((resolve) => {
				const child = spawn(process.execPath, [viteNode, `tests/${API_SHARDS[shard]}`], {
					cwd: 'apps/api',
					env: {
						...process.env,
						API_SHARD: shard,
						DATABASE_URL: databaseUrl(names[shard]),
						NODE_OPTIONS: [process.env.NODE_OPTIONS, '--test-reporter=tap']
							.filter(Boolean)
							.join(' '),
						CI: process.env.CI ?? '1',
					},
					stdio: ['ignore', 'pipe', 'pipe'],
				});
				let output = '';
				child.stdout.on('data', (chunk) => {
					output += chunk;
				});
				child.stderr.on('data', (chunk) => {
					output += chunk;
				});
				child.once('close', (code) => {
					writeFileSync(outputPath, output);
					process.stdout.write(`--- api ${shard} ---\n${output}`);
					resolve({ shard, files, code: code ?? 1, output });
				});
			});
		}),
	);
	const durationMs = Date.now() - started;

	let failed = false;
	for (const result of results) {
		const meta = {
			suite: 'npm run test:api',
			slug: `api-${result.shard}`,
			shard: result.shard,
			// The audit runs every shard under the same isolation switch the
			// vitest suites read; report it so the certification can require it.
			isolation: process.env.EVIDENCE_ISOLATION === 'isolated' ? 'isolated' : undefined,
			event: process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? null,
			head: producer.executionHead,
			runId: process.env.GITHUB_RUN_ID ?? null,
			startedAt: new Date(started).toISOString(),
			durationMs,
			producer,
			executionInputs,
		};
		const manifest = manifestForTap({ ...meta, exitCode: result.code }, result.output);
		manifest.files = result.files.map((file) => ({
			path: `apps/api/tests/${file}`,
			project: '@biskiq/api',
			cases: [],
		}));
		manifest.counts.files = result.files.length;
		writeJson(join(evidenceDirectory, `${evidenceName(meta.slug)}.manifest.json`), manifest);
		const summary = tapSummary(result.output);
		console.log(
			`run-api-shards: ${result.shard} exit ${result.code}, ${summary.totals.tests} tests, ` +
				`${summary.totals.pass} passed, ${summary.totals.skipped} skipped, ${summary.totals.todo} todo`,
		);
		if (!summary.ok) {
			console.error(
				`run-api-shards: ${result.shard} incomplete TAP summary (${summary.problems.join('; ')})`,
			);
		}
		if (
			result.code !== 0 ||
			!summary.ok ||
			summary.totals.tests === 0 ||
			summary.totals.pass !== summary.totals.tests ||
			summary.totals.fail > 0 ||
			summary.totals.skipped > 0 ||
			summary.totals.todo > 0 ||
			summary.totals.cancelled > 0
		) {
			failed = true;
			reportFailure(suiteFor(meta.suite), {
				failures: tapFailures(result.output),
				tail: outputTail(result.output),
				exitCode: result.code,
				shard: result.shard,
			});
		}
	}
	if (failed) throw new Error('one or more API shards did not report a clean, skip-free run');
	console.log(`run-api-shards: 3 shards in ${(durationMs / 1000).toFixed(1)} s`);
}

try {
	await main();
} finally {
	await dropAll();
}
