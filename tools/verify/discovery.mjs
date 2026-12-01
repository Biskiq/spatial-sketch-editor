/**
 * Canonical discovery as identity-bound evidence.
 *
 * PR1 measured the listing alone at about 200 s on the Full path. The answer is
 * reusable only when its identity matches every collection input: the lane, the
 * exact tree or projected tree, the toolchain, the platform, the configuration
 * and isolation class, the registration-affecting environment, the verifier and
 * the collection semantics. A file-only discovery answers a file question and
 * can never stand in for an exact-case receipt.
 *
 * The record also names the execution that produced it, so a certification
 * boundary can apply the same trusted-producer rule (A1) and verifier rule (A2)
 * it applies to receipts. The identity never contains the producer: one answer
 * may legitimately be produced by several runs.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SCHEMA_VERSION, canonicalJson, digest, sha256 } from './canonical.mjs';
import {
	configurationDigest,
	environmentGroup,
	isolationClass,
	projectedTreeDigest,
	runnerInfo,
	toolchain,
	treeDigest,
} from './snapshot.mjs';

export const COLLECTION_SEMANTICS = 'vitest-list-v1';

/**
 * Every input that can change which cases a collection registers.
 *
 * `platform` is the runner OS/arch/image, `toolchain` is the Node version and
 * the lockfile, `configuration` is the Vitest/TypeScript config plus the lane's
 * isolation class, and `environment` is the allowlisted registration-affecting
 * environment. Any change is a new identity, so a stale answer can never be
 * admitted.
 */
export function discoveryIdentity({
	lane,
	entries,
	verifier,
	projection = null,
	collection = COLLECTION_SEMANTICS,
	env = process.env,
	runner = null,
	root = process.cwd(),
}) {
	return digest({
		schemaVersion: SCHEMA_VERSION,
		kind: 'discovery-identity',
		lane,
		tree: projection ? projectedTreeDigest(entries) : treeDigest(entries),
		projection,
		toolchain: toolchain(entries, root),
		platform: runner ?? runnerInfo(env),
		configuration: {
			config: configurationDigest(entries),
			isolation: isolationClass(lane, env),
		},
		environment: environmentGroup(env),
		verifierDigest: verifier.digest,
		collection,
	});
}

export function discoveryRecord({
	lane,
	kind,
	files,
	cases = null,
	verifier,
	entries,
	projection = null,
	head = null,
	producer = null,
	env = process.env,
	runner = null,
	root = process.cwd(),
}) {
	const identity = discoveryIdentity({ lane, entries, verifier, projection, env, runner, root });
	const payload = {
		schemaVersion: SCHEMA_VERSION,
		kind: 'discovery',
		lane,
		inventoryKind: kind,
		files,
		cases,
		head,
		identity,
		projection,
		verifier: { digest: verifier.digest, policyEpoch: verifier.policyEpoch },
		collection: COLLECTION_SEMANTICS,
		producer,
	};
	return { ...payload, digest: digest(payload) };
}

export function readDiscoveryFile(path) {
	const value = JSON.parse(readFileSync(path, 'utf8'));
	const kind = value.kind === 'cases' ? 'cases' : 'files';
	if (!Array.isArray(value.files)) throw new Error(`${path} has no files array`);
	if (kind === 'cases' && !Array.isArray(value.cases)) {
		throw new Error(`${path} says cases but has no cases array`);
	}
	return {
		lane: value.lane,
		kind,
		files: value.files.map((entry) => (typeof entry === 'string' ? entry : entry.path)),
		cases:
			kind === 'cases' ? value.cases.map((entry) => ({ id: entry.id, path: entry.path })) : null,
		head: value.head ?? null,
	};
}

export function sealDiscovery({
	evidenceDirectory,
	lane,
	entries,
	verifier,
	projection = null,
	files = null,
	cases = null,
	requireCases = false,
	producer = null,
	env = process.env,
	runner = null,
	root = process.cwd(),
}) {
	let value;
	if (files && cases) {
		value = { lane, kind: 'cases', files, cases };
	} else {
		// A canonical case inventory is the only admissible discovery for an
		// exact-case lane. Prefer it even when a files-only sibling was also
		// written; never silently downgrade to the sibling.
		const casesPath = join(evidenceDirectory, `discover.${lane}.cases.json`);
		const filesPath = join(evidenceDirectory, `discover.${lane}.json`);
		const path = existsSync(casesPath) ? casesPath : filesPath;
		if (!existsSync(path)) throw new Error(`no discovery for ${lane} in ${evidenceDirectory}`);
		value = readDiscoveryFile(path);
	}
	if (requireCases && value.kind !== 'cases') {
		throw new Error(`discovery for ${lane} is files-only; canonical cases are required`);
	}
	return discoveryRecord({
		lane,
		kind: value.kind,
		files: value.files,
		cases: value.cases,
		verifier,
		entries,
		projection,
		head: value.head,
		producer,
		env,
		runner,
		root,
	});
}

export function verifyDiscoveryRecord(
	record,
	{
		lane,
		entries,
		verifier,
		projection = null,
		env = process.env,
		runner = null,
		root = process.cwd(),
	},
) {
	if (record === null || typeof record !== 'object')
		return { ok: false, reason: 'discovery is not an object' };
	if (record.schemaVersion !== SCHEMA_VERSION)
		return { ok: false, reason: 'unknown discovery schema' };
	if (record.kind !== 'discovery') return { ok: false, reason: 'record is not a discovery' };
	if (record.lane !== lane) return { ok: false, reason: 'discovery is for another lane' };
	const identity = discoveryIdentity({ lane, entries, verifier, projection, env, runner, root });
	if (record.identity !== identity)
		return { ok: false, reason: 'discovery identity does not match the candidate' };
	if (record.projection !== projection)
		return { ok: false, reason: 'discovery projection does not match the candidate' };
	if (record.verifier?.digest !== verifier.digest) {
		return { ok: false, reason: 'discovery verifier is not admitted' };
	}
	if (record.collection !== COLLECTION_SEMANTICS) {
		return { ok: false, reason: 'discovery used unknown collection semantics' };
	}
	const { digest: recorded, ...payload } = record;
	if (digest(payload) !== recorded)
		return { ok: false, reason: 'discovery digest does not verify' };
	return { ok: true, identity };
}

export function discoveryPayloadDigest(record) {
	return sha256(canonicalJson({ files: record.files, cases: record.cases }));
}

/** Load and verify canonical discovery for a suite lane. */
export function admittedDiscovery({
	evidenceDirectory,
	lane,
	entries,
	verifier,
	projection = null,
	requireCases = true,
	env = process.env,
	runner = null,
	root = process.cwd(),
}) {
	const path = join(evidenceDirectory, `discovery.${lane}.receipt.json`);
	let record;
	try {
		record = JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		return {
			ok: false,
			reason: `no sealed discovery at ${path}; a raw discovery cannot be admitted`,
		};
	}
	const verified = verifyDiscoveryRecord(record, {
		lane,
		entries,
		verifier,
		projection,
		env,
		runner,
		root,
	});
	if (!verified.ok) return verified;
	const kind = record.inventoryKind === 'cases' ? 'cases' : 'files';
	if (requireCases && kind !== 'cases') {
		return { ok: false, reason: 'a file-only discovery cannot satisfy exact-case admission' };
	}
	if (kind === 'files') {
		return {
			ok: true,
			files: record.files,
			cases: null,
			kind: 'files',
			identity: verified.identity,
			record,
		};
	}
	const counts = new Map();
	for (const entry of record.cases) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
	return {
		ok: true,
		files: record.files,
		cases: counts,
		kind: 'cases',
		identity: verified.identity,
		record,
	};
}

export function discoveryMiss(reason) {
	return { hit: false, reason };
}
