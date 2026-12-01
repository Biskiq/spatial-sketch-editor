/**
 * Reading one run's evidence for certification.
 *
 * `verifiedExecution` is the only shape accounting accepts as a fresh result:
 * it re-checks the producer identity, the declared execution inputs, the case
 * statuses and the skip/todo counts. A manifest that cannot prove all of those
 * contributes nothing, so it cannot satisfy an obligation.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { API_SHARDS } from '../harness/api-shards.mjs';
import { digest } from './canonical.mjs';
import { laneOfSuite, missingExecutionInputs, suiteInventory } from './computations.mjs';

export function readJson(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

export function verifiedExecution(
	manifest,
	{ executionHead = null, suites = new Set(), contextManifest = null } = {},
) {
	if (manifest === null || typeof manifest !== 'object' || !manifest.suite) return null;
	if (!manifest.producer?.executionHead || !manifest.producer?.sourceHead) return null;
	if (executionHead && manifest.producer.executionHead !== executionHead) return null;
	if (suites.size > 0 && !suites.has(manifest.suite)) return null;
	if (
		contextManifest &&
		missingExecutionInputs(contextManifest, manifest.suite, manifest.executionInputs ?? {}).length >
			0
	) {
		return null;
	}
	const counts = manifest.counts ?? {};
	if ((counts.failed ?? 0) > 0 || (counts.skipped ?? 0) > 0 || (counts.todo ?? 0) > 0) {
		return null;
	}
	if (manifest.kind === 'vitest') {
		if ((counts.cases ?? 0) === 0 || !Array.isArray(manifest.files)) return null;
		for (const file of manifest.files) {
			for (const test of file.cases ?? []) if (test.status !== 'passed') return null;
		}
	} else if (manifest.kind === 'tap') {
		if (
			manifest.tap?.parsed !== true ||
			manifest.tap.tests === 0 ||
			manifest.tap.pass !== manifest.tap.tests ||
			manifest.tap.fail > 0 ||
			manifest.tap.cancelled > 0 ||
			manifest.tap.skipped > 0 ||
			manifest.tap.todo > 0
		) {
			return null;
		}
	} else if (manifest.kind === 'command') {
		if (manifest.exitCode !== 0) return null;
	} else {
		return null;
	}
	return {
		suite: manifest.suite,
		verified: true,
		shard: manifest.shard ?? null,
		files: (manifest.files ?? []).map((file) => file.path),
		cases: (manifest.files ?? []).flatMap((file) => (file.cases ?? []).map((test) => test.id)),
		manifestDigest: digest(manifest),
		producer: manifest.producer,
		isolation: manifest.isolation ?? null,
		startedAt: manifest.startedAt ?? null,
	};
}

/** Every manifest, sealed discovery and admission document in a directory. */
export function readEvidence(directory) {
	const value = { manifests: [], discoveries: [], admission: null, present: existsSync(directory) };
	if (!value.present) return value;
	for (const name of readdirSync(directory).sort()) {
		if (name.endsWith('.manifest.json')) {
			try {
				value.manifests.push({ name, value: readJson(join(directory, name)) });
			} catch {
				// A malformed manifest is recorded as a missing result.
				value.manifests.push({ name, value: null });
			}
			continue;
		}
		if (/^discovery\..+\.receipt\.json$/.test(name)) {
			try {
				value.discoveries.push({ name, value: readJson(join(directory, name)) });
			} catch {
				value.discoveries.push({ name, value: null });
			}
			continue;
		}
		if (name === 'admission.json') {
			try {
				value.admission = readJson(join(directory, name));
			} catch {
				value.admission = null;
			}
		}
	}
	return value;
}

/** Verified fresh executions from one evidence directory. */
export function executionsFrom(
	evidence,
	{ executionHead = null, manifest = null, suites = null } = {},
) {
	const allowed = suites ?? new Set(manifest?.suites?.map((suite) => suite.name) ?? []);
	const executions = [];
	for (const entry of evidence.manifests ?? []) {
		if (!entry.value) continue;
		const verification = verifiedExecution(entry.value, {
			executionHead,
			suites: allowed,
			contextManifest: manifest,
		});
		if (verification) executions.push(verification);
	}
	return executions;
}

/**
 * Suites whose producer at this head reported a real failure.
 *
 * Distinguishes "the obligation failed" from "no evidence exists": a failed
 * case, a nonzero exit or a failed TAP total is an obligation failure, while an
 * absent or unreadable manifest is not. Red-main routing depends on the
 * difference, so it is read from the manifests, never from failure strings.
 */
export function failedSuitesFrom(evidence, { executionHead = null } = {}) {
	const failed = new Set();
	for (const entry of evidence.manifests ?? []) {
		const value = entry.value;
		if (!value?.suite) continue;
		if (executionHead && value.producer?.executionHead !== executionHead) continue;
		const counts = value.counts ?? {};
		const tapFailed = value.kind === 'tap' && (value.tap?.fail > 0 || value.tap?.cancelled > 0);
		const exitFailed = typeof value.exitCode === 'number' && value.exitCode !== 0;
		const caseFailed =
			(counts.failed ?? 0) > 0 ||
			(value.files ?? []).some((file) =>
				(file.cases ?? []).some((test) => test.status === 'failed'),
			);
		if (tapFailed || exitFailed || caseFailed) failed.add(value.suite);
	}
	return failed;
}

/**
 * Expected membership per suite.
 *
 * Command suites need an exit status only. The API lane is a fixed three-shard
 * inventory. A Vitest suite's membership comes from the sealed discovery for
 * its lane, which is independent of every execution report; a lane without one
 * is an error, never an inferred population.
 */
export function membershipFor({
	manifest,
	plan,
	evidenceDirectory,
	entries,
	verifier,
	env = process.env,
	runner = null,
}) {
	const membership = {};
	const suiteNames = new Set(manifest.suites.map((suite) => suite.name));
	const present = existsSync(evidenceDirectory) ? readdirSync(evidenceDirectory) : [];
	const observed = new Set(
		present
			.filter((name) => name.endsWith('.manifest.json'))
			.flatMap((name) => {
				try {
					return [readJson(join(evidenceDirectory, name)).suite];
				} catch {
					return [];
				}
			}),
	);
	const suites = new Set([...(plan.requiredSuites ?? []), ...observed]);
	for (const suite of suites) {
		if (!suiteNames.has(suite)) continue;
		const entry = manifest.suites.find((candidate) => candidate.name === suite);
		if (entry.inventory === 'command') {
			membership[suite] = { shards: [null], files: [] };
			continue;
		}
		if (entry.inventory === 'tap') {
			membership[suite] = {
				shards: Object.keys(API_SHARDS),
				files: suiteInventory({
					manifest,
					suite,
					evidenceDirectory,
					entries,
					verifier,
					env,
					runner,
				}).files,
			};
			continue;
		}
		try {
			const inventory = suiteInventory({
				manifest,
				suite,
				evidenceDirectory,
				entries,
				verifier,
				env,
				runner,
			});
			if (inventory.kind !== 'cases') {
				membership[suite] = {
					error: inventory.reason ?? 'canonical case membership is unavailable',
				};
				continue;
			}
			const lane = laneOfSuite(manifest, suite);
			const count = Number(plan.lanes?.[lane] ?? (lane === 'fast' ? (plan.full ? 4 : 2) : 1));
			// A selective integration plan schedules a file subset of a sharded
			// lane. Its membership is the canonical inventory restricted to that
			// subset, never the files the execution happened to report; a planned
			// file outside the canonical inventory has no membership at all.
			const scoped = plan.suites?.[suite]?.scope === 'files' ? plan.suites[suite].files : null;
			let files = inventory.files;
			let cases = inventory.cases;
			if (scoped) {
				const canonical = new Set(inventory.files);
				const outside = scoped.filter((file) => !canonical.has(file));
				if (outside.length > 0) {
					membership[suite] = {
						error: `planned files outside the canonical inventory: ${outside.join(', ')}`,
					};
					continue;
				}
				const wanted = new Set(scoped);
				files = inventory.files.filter((file) => wanted.has(file));
				cases = new Map(
					[...inventory.cases].filter(([id]) => wanted.has(id.slice(0, id.indexOf('::')))),
				);
			}
			membership[suite] = {
				shards:
					lane === 'fast'
						? Array.from({ length: count }, (_, index) => `${index + 1}/${count}`)
						: [null],
				files,
				cases,
			};
		} catch (error) {
			membership[suite] = { error: error.message };
		}
	}
	return membership;
}

/**
 * Admitted receipts from an applied admission document.
 *
 * Only `applied` lanes are evidence. The suite's obligations are named by the
 * admission itself, and a receipt is credited once per named obligation, which
 * is why an admission that names none fails closed instead of accounting green.
 */
export function admittedReceiptsFrom(admission) {
	const receipts = [];
	if (!admission || admission.kind !== 'admission') return receipts;
	if (admission.applied?.fast === true && admission.fast?.receipt) {
		for (const obligation of admission.fast.obligations ?? []) {
			receipts.push({
				admitted: true,
				obligation,
				suite: admission.fast.receipt.suite,
				computationId: admission.fast.receipt.computation.id,
				receiptDigest: admission.fast.receipt.receiptDigest,
				verifierDigest: admission.fast.receipt.verifier.digest,
				policyEpoch: admission.fast.receipt.verifier.policyEpoch,
			});
		}
	}
	return receipts;
}

/** Sum of file and case counts, for a report. */
export function executionSummary(executions) {
	return {
		executions: executions.length,
		suites: [...new Set(executions.map((execution) => execution.suite))].sort(),
		files: executions.reduce((sum, execution) => sum + execution.files.length, 0),
		cases: executions.reduce((sum, execution) => sum + execution.cases.length, 0),
	};
}
