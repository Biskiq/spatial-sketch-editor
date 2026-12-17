#!/usr/bin/env node
/**
 * Run the DB lane in three parallel, isolated shards from one migrated template.
 *
 * The core shard starts from an empty database so its migration path is
 * exercised from scratch. Every shard must exit 0 and report a complete,
 * non-empty, zero-skip TAP summary.
 */
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

import pg from 'pg';

import { API_SHARDS, inventory, inventoryIssues, shardFiles } from './api-shards.mjs';

const { Client, Pool } = pg;
const TAP_PLAN = /^1\.\.(\d+)\s*$/;
const TAP_TOTAL = /^#\s+(tests|pass|fail|skip|skipped|todo|cancelled)\s+(\d+)\s*$/;
const TAP_TOTAL_KEYS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

/**
 * A complete TAP summary from node:test: one plan line, all six totals, no
 * conflicting repetitions, and every test accounted for exactly once.
 */
function tapSummary(text) {
	const totals = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
	const seen = {};
	const problems = [];
	let plan = null;
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		const planned = TAP_PLAN.exec(line);
		if (planned) {
			const value = Number(planned[1]);
			if (plan !== null && plan !== value) problems.push(`conflicting plan ${plan} and ${value}`);
			plan = value;
			continue;
		}
		const match = TAP_TOTAL.exec(line);
		if (!match) continue;
		const key = match[1] === 'skip' ? 'skipped' : match[1];
		const value = Number(match[2]);
		if (seen[key] !== undefined && seen[key] !== value) {
			problems.push(`conflicting ${key} total ${seen[key]} and ${value}`);
		}
		seen[key] = value;
		totals[key] = value;
	}
	for (const key of TAP_TOTAL_KEYS) {
		if (seen[key] === undefined) problems.push(`missing ${key} total`);
	}
	if (plan === null) problems.push('missing plan line');
	else if (seen.tests !== undefined && plan !== totals.tests) {
		problems.push(`plan ${plan} does not match tests ${totals.tests}`);
	}
	if (seen.tests !== undefined) {
		const accounted = totals.pass + totals.fail + totals.skipped + totals.todo + totals.cancelled;
		if (accounted !== totals.tests) {
			problems.push(`${accounted} accounted tests do not match ${totals.tests} total`);
		}
	}
	return { totals, problems, ok: problems.length === 0 };
}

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
// the same exact-membership rule checked before any process starts.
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
					process.stdout.write(`--- api ${shard} ---\n${output}`);
					resolve({ shard, code: code ?? 1, output });
				});
			});
		}),
	);
	const durationMs = Date.now() - started;

	let failed = false;
	for (const result of results) {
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
