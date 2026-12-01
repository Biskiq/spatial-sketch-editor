/**
 * Expected computations and inventories for one suite.
 *
 * The admitting verifier recomputes these from the candidate tree, the
 * manifest and the toolchain. Nothing is read from a receipt to establish what
 * the candidate should have produced.
 */
import { SUITES } from '../harness/suites.mjs';
import { API_SHARDS, inventory as apiInventory } from '../harness/api-shards.mjs';
import { DOCS_PROJECTION, digest, isDocsPath } from './canonical.mjs';
import { admittedDiscovery } from './discovery.mjs';
import { obligationsForSuite } from './manifest.mjs';
import {
	computationIdentity,
	environmentGroup,
	inputRoot,
	runnerInfo,
	toolchain,
} from './snapshot.mjs';

export function suiteEntry(manifest, suite) {
	const entry = manifest.suites.find((candidate) => candidate.name === suite);
	if (!entry) throw new Error(`${suite} is not in the obligation manifest`);
	return entry;
}

export function laneOfSuite(manifest, suite) {
	return suiteEntry(manifest, suite).lane;
}

export function executorDigest(entries) {
	const harness = entries
		.filter((entry) => entry.path.startsWith('tools/harness/'))
		.map((entry) => [entry.path, entry.blob]);
	const adapters = entries
		.filter((entry) => entry.path === 'tools/admission/vitest.mjs')
		.map((entry) => [entry.path, entry.blob]);
	return digest({ kind: 'executor', harness, adapters });
}

const CONFIG_PATHS = [
	'vitest.config.ts',
	'apps/editor/vitest.config.ts',
	'apps/editor/vitest.fast.config.ts',
	'apps/editor/vitest.arch.config.ts',
	'apps/editor/vitest.heavy.config.ts',
	'apps/editor/vitest.cohort.config.ts',
	'apps/editor/vitest.tooling.config.ts',
	'apps/editor/vitest.shared.ts',
	'packages/camera-core/vitest.config.ts',
	'packages/geometry-core/vitest.config.ts',
	'packages/layout-core/vitest.config.ts',
	'packages/project-model/vitest.config.ts',
];

function isolationFor(manifest, suite, entries, env) {
	const lane = laneOfSuite(manifest, suite);
	const configBlobs = entries
		.filter((entry) => CONFIG_PATHS.includes(entry.path))
		.map((entry) => [entry.path, entry.blob]);
	const config = digest(configBlobs);
	if (lane === 'fast') return { pool: 'forks', isolate: true, setup: 'editor-cwd', config };
	if (lane === 'arch') return { pool: 'forks', isolate: true, setup: 'editor-cwd', config };
	if (lane === 'heavy') return { pool: 'forks', isolate: true, setup: 'editor-cwd', config };
	if (lane === 'cohort') {
		return {
			pool: 'forks',
			isolate: false,
			singleFork: true,
			shuffleSeed: Number(env.VITEST_SEED) || 1,
			config,
		};
	}
	if (lane === 'tap') {
		return { postgres: '16', shards: Object.keys(API_SHARDS).length, freshService: true, config };
	}
	if (lane === 'tooling') return { pool: 'forks', isolate: true, config };
	return { config };
}

function commandOf(suite) {
	const entry = SUITES.find((candidate) => candidate.name === suite);
	if (!entry) return suite;
	if (entry.kind === 'vitest') return entry.args.join(' ');
	return `npm run ${entry.script}`;
}

export function declaredInputBlobs({ manifest, suite, mainBlobs = {} }) {
	const obligations = obligationsForSuite(manifest, suite);
	const value = {};
	for (const obligation of obligations) {
		for (const input of obligation.declaredInputs ?? []) {
			value[input.name] = {
				path: input.path,
				source: input.source,
				blob: mainBlobs[input.path] ?? null,
			};
		}
	}
	return Object.keys(value).length > 0 ? value : null;
}

/** Required execution-time inputs for one suite, as path -> blob. */
export function requiredExecutionInputs(manifest, suite) {
	const obligations = obligationsForSuite(manifest, suite);
	const value = new Map();
	for (const obligation of obligations) {
		for (const input of obligation.declaredInputs ?? []) {
			value.set(input.path, input.name);
		}
	}
	return value;
}

export function missingExecutionInputs(manifest, suite, mainBlobs = {}) {
	const missing = [];
	for (const [path, name] of requiredExecutionInputs(manifest, suite)) {
		if (typeof mainBlobs?.[path] !== 'string' || mainBlobs[path].length === 0) {
			missing.push(`${name}:${path}`);
		}
	}
	return missing;
}

/** Recover execution-time inputs from a producer part's computation. */
export function executionInputsFromComputation(computation) {
	const value = {};
	for (const input of Object.values(computation?.declaredInputs ?? {})) {
		if (input?.path) value[input.path] = input.blob ?? null;
	}
	return value;
}

/**
 * The computation a suite must have produced.
 *
 * `partition` is null: a lane receipt proves exact aggregate membership, so
 * shard placement is scheduling rather than a semantic input. The cohort is the
 * exception: its shared module graph and shuffle seed are in `isolation`.
 */
export function suiteProjection(manifest, suite) {
	const obligations = obligationsForSuite(manifest, suite);
	const readsDocs = obligations.some((obligation) => obligation.readsDocs);
	const serviceBound = obligations.some((obligation) =>
		['service', 'device'].includes(obligation.freshness),
	);
	return readsDocs || serviceBound ? null : DOCS_PROJECTION;
}

export function suiteComputation({
	entries,
	manifest,
	suite,
	env = process.env,
	mainBlobs = {},
	partition = null,
	runner = null,
}) {
	// A service or device obligation never uses the documentation projection:
	// its input root is the whole tree. A history obligation can: its declared
	// ledger input is separate from the documentation class.
	const projection = suiteProjection(manifest, suite);
	return computationIdentity({
		inputRoot: inputRoot({ entries, projection }),
		command: commandOf(suite),
		cwd: '.',
		environment: environmentGroup(env),
		toolchain: toolchain(entries, process.cwd()),
		runner: runner ?? runnerInfo(env),
		executor: { digest: executorDigest(entries), harness: 'tools/harness' },
		isolation: isolationFor(manifest, suite, entries, env),
		partition,
		declaredInputs: declaredInputBlobs({ manifest, suite, mainBlobs }),
	});
}

export function suiteLane(manifest, suite) {
	return laneOfSuite(manifest, suite);
}

/**
 * The expected inventory, from canonical discovery or the API inventory.
 *
 * A files-only discovery is reported as such. It can never satisfy exact-case
 * admission, which is the PR1 carry-forward this engine enforces.
 */
export function suiteInventory({
	manifest,
	suite,
	evidenceDirectory,
	entries = null,
	verifier = null,
}) {
	const lane = laneOfSuite(manifest, suite);
	const entry = suiteEntry(manifest, suite);
	if (entry.inventory === 'command') {
		return { kind: 'command', exitCode: 0 };
	}
	if (entry.inventory === 'tap') {
		const api = apiInventory('apps/api/tests');
		return {
			kind: 'tap',
			shards: Object.keys(API_SHARDS).length,
			files: api.files.map((file) => `apps/api/tests/${file}`).sort(),
		};
	}
	if (entries && verifier) {
		// Exact admission uses only the sealed, identity-bound record. A raw
		// discovery file may belong to another tree or verifier and is never a
		// canonical inventory on its own.
		const sealed = admittedDiscovery({
			evidenceDirectory,
			lane,
			entries,
			verifier,
			projection: suiteProjection(manifest, suite),
			requireCases: true,
		});
		if (!sealed.ok) return { kind: 'missing', lane, reason: sealed.reason };
		return {
			kind: sealed.kind,
			lane,
			files: sealed.files.slice().sort(),
			cases: sealed.cases,
			digest: digest({
				kind: 'cases',
				lane,
				files: sealed.files.slice().sort(),
				cases: [...sealed.cases].sort(),
			}),
		};
	}
	return {
		kind: 'missing',
		lane,
		reason: 'a sealed discovery identity is required for exact-case inventory',
	};
}

export function inventoryCounts(inventory) {
	if (inventory.kind === 'cases') {
		const cases = [...inventory.cases.values()].reduce((sum, count) => sum + count, 0);
		return { files: inventory.files.length, cases };
	}
	if (inventory.kind === 'tap') return { files: inventory.files.length, cases: 0 };
	return { files: 0, cases: 0 };
}

export function docsClassifiedInputs(entries) {
	return entries.filter((entry) => isDocsPath(entry.path)).map((entry) => entry.path);
}
