/**
 * Fixtures for the verification-engine tests and evidence scripts.
 *
 * Everything here is synthetic and explicit. A test may build an admitted
 * receipt, then change exactly one field to prove the corresponding invariant
 * refuses it.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { digest } from './canonical.mjs';
import { aggregateParts } from './admission.mjs';
import { suiteComputation } from './computations.mjs';
import { partRecord } from './records.mjs';
import { verifierDigest } from './snapshot.mjs';

export const REPOSITORY = 'Biskiq/spatial-sketch-editor';
export const WORKFLOW = '.github/workflows/merge-gate.yml';
export const HEAD = 'a'.repeat(40);

export function sha256(text) {
	return createHash('sha256').update(text).digest('hex');
}

export function entry(path, content, mode = '100644') {
	return { path, mode, blob: sha256(content), content };
}

export function baseEntries({ docs = 'docs/v1.md' } = {}) {
	return [
		entry(WORKFLOW, 'name: Merge gate\n'),
		entry('package-lock.json', '{"lockfileVersion":3}\n'),
		entry('tools/verify/obligations.json', JSON.stringify(fixtureManifest(), null, 2)),
		entry('tools/harness/run-suite.mjs', 'export const executor = 1;\n'),
		entry('apps/editor/vitest.fast.config.ts', 'export default {};\n'),
		entry('apps/editor/src/value.ts', 'export const value = 1;\n'),
		entry('apps/editor/tests/fixture.test.ts', "import { value } from '../src/value';\n"),
		entry('apps/api/tests/fixture.test.mjs', '// api fixture\n'),
		entry('docs/README.md', '# Docs\n'),
		entry(docs, '# Docs\n'),
	];
}

export function fixtureManifest({
	readsDocs = false,
	freshness = 'tree',
	suite = 'npm run test:fast',
	lane = 'fast',
	tests = ['apps/editor/tests/fixture.test.ts'],
	envelope = ['apps/editor/src/**'],
	verifierPaths = ['tools/harness/**'],
} = {}) {
	return {
		schemaVersion: 1,
		manifestVersion: 1,
		policyEpoch: 1,
		path: 'tools/verify/obligations.json',
		verifierPaths,
		docsProjection: { id: 'docs-v1', paths: ['^docs/.*\\.md$'] },
		suites: [
			{ name: 'npm run test:fast', lane: 'fast', inventory: 'cases', required: true },
			{ name: 'npm run test:api', lane: 'tap', inventory: 'tap', required: true },
			{ name: 'npm run check', lane: 'checks', inventory: 'command', required: true },
		].map((row) =>
			row.name === suite
				? {
						...row,
						lane,
						inventory: lane === 'tap' ? 'tap' : lane === 'checks' ? 'command' : 'cases',
					}
				: row,
		),
		obligations: [
			{
				id: 'fixture.obligation',
				owner: 'fixture-owner',
				harmClass: 'consequential',
				freshness,
				readsDocs,
				producers: { [lane]: suite },
				tests,
				envelope,
				edges: [],
			},
		],
	};
}

export function expectComputation({
	entries,
	manifest,
	suite = 'npm run test:fast',
	env = process.env,
	mainBlobs = {},
}) {
	const verifier = verifierDigest({ entries, manifest });
	return {
		verifier,
		computation: suiteComputation({
			entries,
			manifest,
			verifier,
			suite,
			env,
			mainBlobs,
			runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
		}),
	};
}

export function producerFor({
	runId = 42,
	attempt = 1,
	event = 'merge_group',
	headSha = HEAD,
	sourceHead = headSha,
	executionHead = headSha,
} = {}) {
	return {
		repository: REPOSITORY,
		workflow: 'Merge gate',
		workflowPath: WORKFLOW,
		event,
		runId,
		attempt,
		job: 'fast 1/2',
		sourceHead,
		executionHead,
		headSha: sourceHead,
		sourceRepository: REPOSITORY,
		headRepository: REPOSITORY,
		headBranch: 'gh-readonly-queue/main/pr-1',
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	};
}

export function producerRunFor(producer, extra = {}) {
	return {
		repository: REPOSITORY,
		workflowPath: WORKFLOW,
		workflowName: 'Merge gate',
		event: producer.event,
		conclusion: 'success',
		headRepository: REPOSITORY,
		headBranch: producer.headBranch,
		runId: producer.runId,
		attempt: producer.attempt,
		sourceHead: producer.sourceHead ?? producer.headSha,
		headSha: producer.sourceHead ?? producer.headSha,
		actorAuthorized: producer.event === 'workflow_dispatch' ? true : null,
		...extra,
	};
}

export function casesInventory({ files = ['apps/editor/tests/fixture.test.ts'], ids = null } = {}) {
	const values = ids ?? [`${files[0]}::case`];
	const cases = new Map(values.map((id) => [id, 1]));
	return {
		kind: 'cases',
		files,
		cases,
		digest: digest({ kind: 'cases', files, cases: [...cases] }),
	};
}

export function makePart({
	computation,
	verifier,
	producer,
	suite = 'npm run test:fast',
	shard = '1/2',
	files = ['apps/editor/tests/fixture.test.ts'],
	ids = null,
	kind = 'cases',
	ok = true,
	tap = null,
	exitCode = 0,
}) {
	const values = ids ?? [`${files[0]}::case`];
	const inventory =
		kind === 'cases'
			? {
					kind,
					files: files.map((path, index) => ({
						path,
						cases: [
							{
								id: values[index] ?? values[0],
								status: ok ? 'passed' : 'failed',
								durationMs: 1,
							},
						],
					})),
					counts: {
						files: files.length,
						cases: files.length,
						passed: ok ? files.length : 0,
						failed: ok ? 0 : files.length,
						skipped: 0,
						todo: 0,
					},
					skipped: [],
					todo: [],
				}
			: kind === 'tap'
				? {
						kind,
						files: files.map((path) => ({ path, cases: [] })),
						counts: {
							files: files.length,
							cases: tap.tests,
							passed: tap.pass,
							failed: tap.fail,
							skipped: tap.skipped,
							todo: tap.todo,
						},
						tap,
						exitCode,
					}
				: {
						kind,
						files: [],
						counts: { files: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0 },
						exitCode,
					};
	const outcome = {
		ok,
		digest: digest({ ok, kind, inventory }),
	};
	return partRecord({
		computation,
		producer,
		verifier: { digest: verifier.digest, policyEpoch: verifier.policyEpoch },
		suite,
		shard,
		inventory,
		outcome,
		payloadDigest: digest({ inventory, outcome }),
	});
}

export function compose(parts, { computation, producer, verifier, suite = 'npm run test:fast' }) {
	return aggregateParts(parts, { suite, computation, producer, verifier });
}

export function tempRoot(prefix = 'biskiq-verify-test-') {
	const root = mkdtempSync(join(tmpdir(), prefix));
	return {
		root,
		write(path, content) {
			const target = join(root, path);
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, content);
		},
		remove() {
			rmSync(root, { recursive: true, force: true });
		},
	};
}

/** A stored (uncompressed) ZIP for the GitHub artifact-reader test. */
export function storedZip(files) {
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const [name, content] of Object.entries(files)) {
		const nameBuffer = Buffer.from(name);
		const data = Buffer.from(content);
		const crc = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0, 6);
		local.writeUInt16LE(0, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(nameBuffer.length, 26);
		locals.push(local, nameBuffer, data);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0, 8);
		central.writeUInt16LE(0, 10);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(nameBuffer.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBuffer);
		offset += local.length + nameBuffer.length + data.length;
	}
	const centralBuffer = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(Object.keys(files).length, 8);
	eocd.writeUInt16LE(Object.keys(files).length, 10);
	eocd.writeUInt32LE(centralBuffer.length, 12);
	eocd.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, centralBuffer, eocd]);
}

function crc32(buffer) {
	let crc = 0xffffffff;
	for (const byte of buffer) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit += 1) {
			crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}
