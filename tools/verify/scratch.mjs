/**
 * A scratch repository for end-to-end controls and drills.
 *
 * It is a real git repository with this checkout's `tools/` and workflow, a
 * fixture obligation manifest whose producers are command suites, and package
 * scripts whose result is decided by committed bytes. Suites execute through
 * the real `run-suite.mjs`, certifications through the real `cli.mjs`, and
 * artifacts are served by a local GitHub-API double through the same store the
 * workflow uses. Nothing here touches a live repository.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { storedZip } from './testkit.mjs';

const ROOT = process.cwd();
const run = promisify(execFile);
export const REPOSITORY = 'Biskiq/scratch';

export function git(root, ...args) {
	return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

/** The default fixture: one consequential and one recoverable obligation. */
export function scratchObligations() {
	return {
		domains: {
			checks: { label: 'Static checks', owner: 'editor' },
			tooling: { label: 'Tooling', owner: 'editor-tooling' },
		},
		obligations: [
			{
				id: 'fixture.checks',
				owner: 'editor',
				domain: 'checks',
				harmClass: 'consequential',
				freshness: 'tree',
				readsDocs: false,
				producers: { checks: 'npm run check' },
				tests: [],
				envelope: ['src/**'],
				edges: [],
			},
			{
				id: 'fixture.docs',
				owner: 'editor-tooling',
				domain: 'tooling',
				harmClass: 'recoverable',
				freshness: 'tree',
				readsDocs: false,
				producers: { docs: 'docs-check' },
				tests: [],
				envelope: ['notes/**'],
				edges: [],
			},
		],
	};
}

/**
 * Build the repository. `state` decides each script's exit code from
 * committed files, so a red commit is red by its bytes, not by environment.
 */
export function scratchRepository({
	prefix = 'biskiq-scratch-',
	fixture = scratchObligations(),
} = {}) {
	const root = mkdtempSync(join(tmpdir(), prefix));
	cpSync(join(ROOT, 'tools'), join(root, 'tools'), { recursive: true });
	cpSync(join(ROOT, '.github'), join(root, '.github'), { recursive: true });
	const manifest = JSON.parse(readFileSync(join(ROOT, 'tools/verify/obligations.json'), 'utf8'));
	const used = new Set(fixture.obligations.flatMap((entry) => Object.values(entry.producers)));
	writeFileSync(
		join(root, 'tools/verify/obligations.json'),
		`${JSON.stringify(
			{
				...manifest,
				verifierPaths: ['.github/workflows/merge-gate.yml', 'tools/**', 'package.json'],
				suites: manifest.suites.map((suite) => ({ ...suite, required: used.has(suite.name) })),
				domains: fixture.domains,
				obligations: fixture.obligations,
			},
			null,
			2,
		)}\n`,
	);
	writeFileSync(
		join(root, 'package.json'),
		`${JSON.stringify(
			{
				name: 'scratch',
				private: true,
				scripts: {
					check: 'node scripts/result.mjs check',
					'check:docs': 'node scripts/result.mjs docs',
				},
			},
			null,
			2,
		)}\n`,
	);
	mkdirSync(join(root, 'scripts'), { recursive: true });
	writeFileSync(
		join(root, 'scripts/result.mjs'),
		"import { readFileSync } from 'node:fs';\n" +
			'const name = process.argv[2];\n' +
			"const state = readFileSync(`state/${name}.txt`, 'utf8').trim();\n" +
			'console.log(`${name}: ${state}`);\n' +
			"process.exit(state === 'pass' ? 0 : 1);\n",
	);
	mkdirSync(join(root, 'state'), { recursive: true });
	writeFileSync(join(root, 'state/check.txt'), 'pass\n');
	writeFileSync(join(root, 'state/docs.txt'), 'pass\n');
	mkdirSync(join(root, 'src'), { recursive: true });
	writeFileSync(join(root, 'src/value.txt'), '1\n');
	writeFileSync(join(root, '.gitignore'), '/.harness/\n/.scratch/\n/.base/\n');
	git(root, 'init', '-q', '-b', 'main');
	git(root, 'config', 'user.email', 'verify@example.invalid');
	git(root, 'config', 'user.name', 'verify');
	git(root, 'config', 'commit.gpgsign', 'false');
	git(root, 'add', '-A');
	git(root, 'commit', '-qm', 'base');
	return {
		root,
		head: () => git(root, 'rev-parse', 'HEAD'),
		remove: () => rmSync(root, { recursive: true, force: true }),
	};
}

/** Write files and commit them; returns the new commit. */
export function commit(root, files, message) {
	for (const [path, content] of Object.entries(files)) {
		const target = join(root, path);
		if (content === null) {
			rmSync(target, { force: true });
			continue;
		}
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
	git(root, 'add', '-A');
	git(root, 'commit', '-qm', message);
	return git(root, 'rev-parse', 'HEAD');
}

/** A workflow-shaped environment for one job of one run. */
export function ciEnv({ event, sha, runId, job = 'scratch', evidence = null, extra = {} }) {
	const env = {
		...process.env,
		CI: '1',
		GITHUB_REPOSITORY: REPOSITORY,
		GITHUB_EVENT_NAME: event,
		GITHUB_SHA: sha,
		GITHUB_RUN_ID: String(runId),
		GITHUB_RUN_ATTEMPT: '1',
		GITHUB_JOB: job,
		SOURCE_HEAD: sha,
		GITHUB_TOKEN: 'scratch-token',
		...extra,
	};
	if (evidence) env.EVIDENCE_DIR = evidence;
	// Activation switches stay dormant unless a control sets one explicitly.
	for (const name of [
		'VERIFY_INTEGRATION_DOMAINS',
		'VERIFY_PROMOTION_BINDING',
		'VERIFY_RED_MAIN_AUTOMATION',
		'VERIFY_READINESS',
		'VERIFY_DISCOVERY_ADMISSION',
		'VERIFY_FAST_REUSE',
	]) {
		if (!(name in extra)) delete env[name];
	}
	return env;
}

async function node(root, args, env) {
	try {
		const result = await run(process.execPath, args, {
			cwd: root,
			env,
			encoding: 'utf8',
			maxBuffer: 32 * 1024 * 1024,
		});
		return { status: 0, stdout: result.stdout, stderr: result.stderr };
	} catch (error) {
		return {
			status: typeof error.code === 'number' ? error.code : 1,
			stdout: error.stdout ?? '',
			stderr: error.stderr ?? '',
		};
	}
}

/** The real control-plane CLI. */
export function cli(root, args, env) {
	return node(root, ['tools/verify/cli.mjs', ...args], env);
}

/** The real suite producer. */
export function runSuite(root, suite, env) {
	return node(root, ['tools/harness/run-suite.mjs', '--suite', suite], env);
}

/** Any repository script, for example the gate or the matrix builder. */
export function script(root, path, args, env) {
	return node(root, [path, ...args], env);
}

export function readJsonFile(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

/** Every file in a directory as an artifact payload. */
export function artifactFrom(directory) {
	const files = {};
	if (!existsSync(directory)) return files;
	for (const name of readdirSync(directory)) files[name] = readFileSync(join(directory, name));
	return files;
}

/**
 * A GitHub REST double for runs, artifacts and issues.
 *
 * `runs` maps a run id to its metadata and `artifacts` maps a run id to
 * `{ name: { file: content } }`. Requests are recorded so a control can prove
 * which state a decision read.
 */
export async function githubDouble({ runs = {}, artifacts = {}, issues = [] } = {}) {
	const requests = [];
	const zips = new Map();
	let next = 1;
	const listed = {};
	for (const [runId, named] of Object.entries(artifacts)) {
		listed[runId] = Object.entries(named).map(([name, files]) => {
			const id = next++;
			const zip = storedZip(files);
			zips.set(String(id), zip);
			return {
				id,
				name,
				expired: false,
				digest: `sha256:${createHash('sha256').update(zip).digest('hex')}`,
			};
		});
	}
	const server = createServer((request, response) => {
		const url = new URL(request.url, 'http://localhost');
		requests.push(url.pathname + url.search);
		const json = (value) => {
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify(value));
		};
		let match = url.pathname.match(/\/actions\/runs\/(\d+)\/artifacts$/);
		if (match) return json({ artifacts: listed[match[1]] ?? [] });
		match = url.pathname.match(/\/actions\/runs\/(\d+)$/);
		if (match && runs[match[1]]) return json(runs[match[1]]);
		match = url.pathname.match(/\/actions\/artifacts\/(\d+)\/zip$/);
		if (match && zips.has(match[1])) return response.end(zips.get(match[1]));
		if (url.pathname.endsWith('/actions/runs')) {
			const values = Object.values(runs).filter(
				(entry) =>
					(!url.searchParams.get('event') || entry.event === url.searchParams.get('event')) &&
					(!url.searchParams.get('branch') ||
						entry.head_branch === url.searchParams.get('branch')) &&
					(!url.searchParams.get('head_sha') ||
						entry.head_sha === url.searchParams.get('head_sha')) &&
					(!url.searchParams.get('status') ||
						entry.status === url.searchParams.get('status') ||
						entry.conclusion === url.searchParams.get('status')),
			);
			values.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
			return json({ total_count: values.length, workflow_runs: values });
		}
		if (url.pathname.endsWith('/issues')) {
			const label = url.searchParams.get('labels');
			const state = url.searchParams.get('state') ?? 'open';
			return json(
				issues.filter(
					(issue) =>
						(state === 'all' || issue.state === state) &&
						(!label || (issue.labels ?? []).some((entry) => entry.name === label)),
				),
			);
		}
		response.statusCode = 404;
		response.end('{}');
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		url: `http://127.0.0.1:${server.address().port}`,
		requests,
		close: () => new Promise((resolve) => server.close(resolve)),
	};
}
