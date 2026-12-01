/**
 * The versioned obligation manifest.
 *
 * An obligation is a stable semantic ID. It survives renames; it changes only
 * when the guarantee changes. The manifest maps every suite, lane and current
 * test file to exactly one obligation, and fails closed on an unowned file.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { SUITES } from '../harness/suites.mjs';
import { isRepositoryPath, isTestPath, laneOfTest, matchesAny } from './canonical.mjs';

const HARM = new Set(['consequential', 'recoverable']);
const FRESHNESS = new Set(['tree', 'service', 'history', 'device']);
const INVENTORY = new Set(['cases', 'tap', 'command']);
const LANES = new Set([
	'fast',
	'arch',
	'heavy',
	'cohort',
	'tooling',
	'tap',
	'checks',
	'docs',
	'build',
]);
const DOMAIN = /^[a-z][a-z0-9-]*$/;
const MANIFEST_PATH = 'tools/verify/obligations.json';

export class ManifestError extends Error {
	constructor(message) {
		super(message);
		this.name = 'ManifestError';
	}
}

function fail(message) {
	throw new ManifestError(message);
}

export function loadManifest(root = process.cwd(), path = MANIFEST_PATH) {
	const value = JSON.parse(readFileSync(join(root, path), 'utf8'));
	value.path = path;
	return value;
}

export function committedManifest(root, revision = 'HEAD', path = MANIFEST_PATH) {
	try {
		const value = JSON.parse(
			execFileSync('git', ['show', `${revision}:${path}`], {
				cwd: root,
				encoding: 'utf8',
				maxBuffer: 32 * 1024 * 1024,
			}),
		);
		value.path = path;
		return value;
	} catch (error) {
		throw new ManifestError(`cannot read ${path} at ${revision}: ${error.message}`);
	}
}

/** The ordered rule that owns a test path. First match wins; arch is deliberately first. */
export function obligationForTest(manifest, path) {
	if (!isTestPath(path)) return null;
	for (const obligation of manifest.obligations) {
		if (matchesAny(path, obligation.tests ?? [])) return obligation;
	}
	return null;
}

export function obligationsForSuite(manifest, suite) {
	return manifest.obligations.filter((obligation) =>
		Object.values(obligation.producers ?? {}).includes(suite),
	);
}

export function producerFor(manifest, obligation, lane) {
	const suite = obligation.producers?.[lane];
	if (!suite) return null;
	return manifest.suites.find((entry) => entry.name === suite) ?? null;
}

export function suiteEntry(manifest, name) {
	return manifest.suites.find((entry) => entry.name === name) ?? null;
}

/**
 * Validate the whole manifest against the repository's current test files.
 *
 * `testPaths` is supplied by canonical discovery when available, otherwise the
 * tracked tree. A test path that the manifest does not own is a hard failure:
 * adding a suite cannot silently escape obligation accounting.
 */
export function validateManifest(manifest, { testPaths = null, cohort = new Set() } = {}) {
	if (manifest.schemaVersion !== 1) fail('unsupported manifest schema');
	if (!Number.isInteger(manifest.policyEpoch) || manifest.policyEpoch < 1) {
		fail('the manifest has no policy epoch');
	}
	if (!Array.isArray(manifest.verifierPaths) || manifest.verifierPaths.length === 0) {
		fail('the manifest declares no verifier paths');
	}
	if (!Array.isArray(manifest.obligations) || manifest.obligations.length === 0) {
		fail('the manifest has no obligations');
	}
	// Domains are the unit of selective integration activation. An obligation
	// without a declared domain could never be narrowed and could not be paused
	// by red-main routing, so the manifest refuses it.
	if (manifest.domains === null || typeof manifest.domains !== 'object') {
		fail('the manifest declares no domains');
	}
	for (const [id, entry] of Object.entries(manifest.domains)) {
		if (!DOMAIN.test(id)) fail(`invalid domain id ${id}`);
		if (typeof entry?.label !== 'string' || entry.label.length === 0) {
			fail(`domain ${id} has no label`);
		}
	}
	const usedDomains = new Set();
	if (!Array.isArray(manifest.suites) || manifest.suites.length === 0) {
		fail('the manifest has no suites');
	}

	const required = new Set(SUITES.map((suite) => suite.name));
	const declared = new Set();
	const ids = new Set();
	for (const suite of manifest.suites) {
		if (declared.has(suite.name)) fail(`suite ${suite.name} is declared twice`);
		declared.add(suite.name);
		if (!required.has(suite.name) && suite.required !== false) {
			fail(`unknown suite ${JSON.stringify(suite.name)}`);
		}
		if (!LANES.has(suite.lane)) fail(`suite ${suite.name} has unknown lane ${suite.lane}`);
		if (!INVENTORY.has(suite.inventory)) {
			fail(`suite ${suite.name} has unknown inventory ${suite.inventory}`);
		}
	}
	for (const suite of required) {
		if (!declared.has(suite)) fail(`suite ${suite} has no manifest entry`);
	}

	const owners = new Map();
	for (const obligation of manifest.obligations) {
		if (typeof obligation.id !== 'string' || obligation.id.length === 0) {
			fail('an obligation has no id');
		}
		if (ids.has(obligation.id)) fail(`duplicate obligation ${obligation.id}`);
		ids.add(obligation.id);
		if (typeof obligation.owner !== 'string' || obligation.owner.length === 0) {
			fail(`${obligation.id} has no owner`);
		}
		if (
			typeof obligation.domain !== 'string' ||
			!Object.hasOwn(manifest.domains, obligation.domain)
		) {
			fail(`${obligation.id} has no declared domain`);
		}
		usedDomains.add(obligation.domain);
		if (!HARM.has(obligation.harmClass)) fail(`${obligation.id} has no harm class`);
		if (!FRESHNESS.has(obligation.freshness)) fail(`${obligation.id} has no freshness class`);
		if (typeof obligation.readsDocs !== 'boolean') {
			fail(`${obligation.id} does not state whether it reads docs`);
		}
		if (!Array.isArray(obligation.tests)) fail(`${obligation.id} has no test list`);
		if (!Array.isArray(obligation.envelope)) fail(`${obligation.id} has no envelope`);
		for (const pattern of [...obligation.tests, ...obligation.envelope]) {
			if (typeof pattern !== 'string' || pattern.length === 0) {
				fail(`${obligation.id} has an invalid path pattern`);
			}
		}
		if (typeof obligation.edges !== 'undefined' && !Array.isArray(obligation.edges)) {
			fail(`${obligation.id} edges are not an array`);
		}
		for (const edge of obligation.edges ?? []) {
			if (typeof edge.from !== 'string' || !isRepositoryPath(edge.from.replace(/\/\*\*$/, ''))) {
				fail(`${obligation.id} has an invalid edge source`);
			}
			if (!Array.isArray(edge.to) || edge.to.length === 0) {
				fail(`${obligation.id} has an edge without a target`);
			}
			for (const target of edge.to) {
				if (!isRepositoryPath(target.replace(/\/\*\*$/, ''))) {
					fail(`${obligation.id} has an invalid edge target ${target}`);
				}
			}
		}
		if (!obligation.producers || typeof obligation.producers !== 'object') {
			fail(`${obligation.id} has no producer map`);
		}
		// An obligation with no producer can never be satisfied. Refusing it at
		// manifest validation keeps the failure where it is cheap to see instead
		// of discovering it in a postsubmit that can never complete.
		if (Object.keys(obligation.producers).length === 0) {
			fail(`${obligation.id} has no producer`);
		}
		for (const [lane, suite] of Object.entries(obligation.producers)) {
			if (!LANES.has(lane)) fail(`${obligation.id} names unknown producer lane ${lane}`);
			const entry = suiteEntry(manifest, suite);
			if (!entry) fail(`${obligation.id} names unknown producer ${suite}`);
			if (entry.lane !== lane) {
				fail(`${obligation.id} maps lane ${lane} to ${entry.lane} suite ${suite}`);
			}
		}
		for (const input of obligation.declaredInputs ?? []) {
			if (input.source !== 'main') {
				fail(`${obligation.id} declares an unsupported input source ${input.source}`);
			}
			if (!isRepositoryPath(input.path)) fail(`${obligation.id} declares an invalid input`);
		}
	}

	for (const id of Object.keys(manifest.domains)) {
		if (!usedDomains.has(id)) fail(`domain ${id} owns no obligation`);
	}

	for (const testPath of testPaths ?? []) {
		if (!isTestPath(testPath)) continue;
		const owner = obligationForTest(manifest, testPath);
		if (!owner) fail(`unowned test file ${testPath}`);
		if (owners.has(testPath))
			fail(`${testPath} is owned by ${owners.get(testPath)} and ${owner.id}`);
		owners.set(testPath, owner.id);
		const lane = laneOfTest(testPath, cohort);
		if (!owner.producers?.[lane]) {
			fail(`${testPath} runs in ${lane} but ${owner.id} has no ${lane} producer`);
		}
	}
	return { owners, testCount: owners.size };
}

export function manifestDigest(manifest) {
	// The manifest's own path and policy epoch are part of the verifier digest;
	// the semantic rows are hashed here for explain and policy comparison.
	const { path: _path, ...value } = manifest;
	return value;
}

export function obligationById(manifest, id) {
	const obligation = manifest.obligations.find((entry) => entry.id === id);
	if (!obligation) throw new ManifestError(`unknown obligation ${id}`);
	return obligation;
}

export { MANIFEST_PATH };
