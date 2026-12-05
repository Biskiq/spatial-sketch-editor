/**
 * Freeze the ML11a G0 oracle from an upstream baseline commit.
 *
 * The oracle hashes whole planner and reconciliation results, and those results
 * embed the candidate document. An additive upstream Layout bump therefore moves
 * every digest that echoes a document even though no behaviour changed, so the
 * baseline has to move with `main`. This tool makes that requalification
 * mechanical and honest: it reads the baseline commit in a throwaway worktree,
 * bundles the corpus against that worktree's own sources, and refuses to run
 * against the branch under test.
 *
 *   node tools/fixtures/freeze-ml11a-g0.mjs --base <main commit>
 *
 * A second runtime is frozen by running the same baseline in that runtime. The
 * math fingerprint is computed inside it, so the digest set files itself under
 * the right key:
 *
 *   node tools/fixtures/freeze-ml11a-g0.mjs --base <main commit> \
 *     --image node:22.23.5 --platform linux/amd64
 *
 * Options: `--source <label>` records how the baseline reads in the oracle,
 * `--out <path>` writes elsewhere, `--keep` leaves the worktree and bundle.
 */
import { execFileSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const oraclePath = join(root, 'packages/layout-core/tests/fixtures/ml11a-g0-before.json');
/** Test scaffolding copied into the baseline tree; everything else comes from the baseline. */
const SCAFFOLDING = [
	'packages/layout-core/tests/__fixtures__/ml11a-g0-corpus.ts',
	'packages/layout-core/tests/__fixtures__/math-runtime.ts',
	'packages/layout-core/tests/__fixtures__/ml11a-g0-freeze.ts',
];

function option(name, fallback = null) {
	const index = process.argv.indexOf(name);
	if (index === -1) return fallback;
	const value = process.argv[index + 1];
	if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`);
	return value;
}

const git = (args, options = {}) =>
	execFileSync('git', args, { cwd: root, encoding: 'utf8', ...options }).trim();

const base = option('--base');
if (!base) {
	console.error(
		'usage: node tools/fixtures/freeze-ml11a-g0.mjs --base <commit> [--source <label>] [--out <path>] [--image <docker image>] [--platform <os/arch>] [--keep]',
	);
	process.exit(2);
}

const baseSha = git(['rev-parse', '--verify', `${base}^{commit}`]);
const headSha = git(['rev-parse', 'HEAD']);
if (baseSha === headSha) {
	console.error(
		'refusing to freeze from HEAD: --base must be the upstream baseline, not the branch under test',
	);
	process.exit(2);
}

const image = option('--image');
const platform = option('--platform', 'linux/amd64');
const out = resolve(option('--out', oraclePath));
const source = option('--source', `${baseSha.slice(0, 9)} (main before ML11a)`);
const keep = process.argv.includes('--keep');

const scratch = mkdtempSync(join(tmpdir(), 'g0-freeze-'));
const worktree = join(scratch, 'tree');
const bundlePath = join(scratch, 'g0-freeze-bundle.mjs');
const resultPath = join(scratch, 'g0-freeze-result.json');
const esbuild = join(root, 'node_modules/.bin/esbuild');

function run(command, args, options = {}) {
	execFileSync(command, args, { stdio: 'inherit', ...options });
}

try {
	console.log(`freezing from ${source} (${baseSha})`);
	run('git', ['worktree', 'add', '--detach', worktree, baseSha], { cwd: root });

	for (const file of SCAFFOLDING) {
		const destination = join(worktree, file);
		mkdirSync(join(destination, '..'), { recursive: true });
		copyFileSync(join(root, file), destination);
	}
	// One node_modules for both trees: the bundle must still take its sources
	// from the baseline, which `--preserve-symlinks` plus the assertion below
	// guarantee.
	symlinkSync(join(root, 'node_modules'), join(worktree, 'node_modules'));
	symlinkSync(
		join(root, 'packages/layout-core/node_modules'),
		join(worktree, 'packages/layout-core/node_modules'),
	);

	const resolved = execFileSync(
		process.execPath,
		[
			'--preserve-symlinks',
			'-e',
			`const {createRequire}=require('node:module');console.log(createRequire(${JSON.stringify(join(worktree, 'packages/layout-core/tests/x.ts'))}).resolve('@portfolio/layout-core/wall'))`,
		],
		{ cwd: worktree, encoding: 'utf8' },
	).trim();
	if (!realpathSync(resolved).startsWith(`${realpathSync(worktree)}${sep}`)) {
		throw new Error(`resolved ${resolved}, which is outside the baseline worktree`);
	}
	console.log(`baseline sources: ${resolved}`);

	run(
		esbuild,
		[
			'packages/layout-core/tests/__fixtures__/ml11a-g0-freeze.ts',
			'--bundle',
			'--platform=node',
			'--format=esm',
			'--preserve-symlinks',
			`--outfile=${bundlePath}`,
			'--log-level=warning',
		],
		{ cwd: worktree },
	);

	if (image) {
		run('docker', [
			'run',
			'--rm',
			'--platform',
			platform,
			'-v',
			`${scratch}:/g0`,
			'-w',
			'/g0',
			'-e',
			'G0_OUT=/g0/g0-freeze-result.json',
			image,
			'node',
			'/g0/g0-freeze-bundle.mjs',
		]);
	} else {
		run(process.execPath, [bundlePath], { env: { ...process.env, G0_OUT: resultPath } });
	}

	const result = JSON.parse(readFileSync(resultPath, 'utf8'));
	const oracle = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { runtimes: {} };
	oracle.source = source;
	oracle.runtimes = {
		...oracle.runtimes,
		[result.runtime.key]: {
			runtime: result.runtime.description,
			digests: result.digests,
			inputs: result.inputs,
		},
	};
	writeFileSync(out, `${JSON.stringify(oracle, null, '\t')}\n`);
	console.log(
		`wrote ${result.runtime.key} (${result.runtime.description}): ${Object.keys(result.digests).length} entries -> ${out}`,
	);
	console.log(`oracle source: ${oracle.source}`);
} finally {
	if (keep) console.log(`kept ${scratch}`);
	else {
		try {
			git(['worktree', 'remove', '--force', worktree]);
		} catch {}
		rmSync(scratch, { recursive: true, force: true });
	}
}
