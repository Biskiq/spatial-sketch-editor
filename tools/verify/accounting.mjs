/**
 * Complete obligation accounting.
 *
 * Every obligation in the manifest is required. A lane is satisfied by an
 * admitted receipt, a verified fresh execution, or an explicit declaration with
 * a manifest trigger. A raw receipt or a manifest file name is not evidence.
 *
 * Integration and postsubmit are different questions. An integration plan may
 * deliberately defer an unselected obligation; that is recorded as `deferred`,
 * never as "not applicable". Postsubmit has no complement: every obligation is
 * required unless it has an explicit trigger declaration.
 */
export const NOT_APPLICABLE_TRIGGERS = new Set([
	'manual-visual',
	'benchmarks',
	'on-demand-canaries',
	'local-stack',
]);

export function requiredLanes(obligation) {
	return Object.keys(obligation.producers ?? {});
}

/**
 * Verify that verified executions cover one suite exactly.
 *
 * A suite is not satisfied by its first successful shard. Every expected shard
 * must be present once, and the union of executed files and cases must equal the
 * independently discovered membership. The requirement is supplied by the
 * caller; it is never inferred from the manifests being checked.
 */
export function coverage(records, requirement) {
	if (!requirement || requirement.error) {
		return { ok: false, reason: requirement?.error ?? 'no expected membership for this suite' };
	}
	const expectedShards = new Set(requirement.shards ?? []);
	const shards = new Set();
	const files = new Set();
	const cases = new Map();
	for (const record of records) {
		const shard = record.shard ?? null;
		if (shards.has(shard)) return { ok: false, reason: `shard ${shard} was reported twice` };
		shards.add(shard);
		for (const file of record.files ?? []) {
			if (files.has(file)) return { ok: false, reason: `${file} was reported twice` };
			files.add(file);
		}
		for (const id of record.cases ?? []) cases.set(id, (cases.get(id) ?? 0) + 1);
	}
	if (
		shards.size !== expectedShards.size ||
		[...expectedShards].some((shard) => !shards.has(shard))
	) {
		return {
			ok: false,
			reason: `executed shards ${[...shards].sort().join(', ') || '(none)'} do not match ${[...expectedShards].sort().join(', ')}`,
		};
	}
	const expectedFiles = new Set(requirement.files ?? []);
	for (const file of expectedFiles)
		if (!files.has(file)) return { ok: false, reason: `missing ${file}` };
	for (const file of files)
		if (!expectedFiles.has(file)) return { ok: false, reason: `unexpected ${file}` };
	if (requirement.cases) {
		for (const [id, count] of requirement.cases) {
			if ((cases.get(id) ?? 0) !== count) {
				return {
					ok: false,
					reason: `expected ${count} execution(s) of ${id}, saw ${cases.get(id) ?? 0}`,
				};
			}
		}
		for (const [id, count] of cases) {
			if ((requirement.cases.get(id) ?? 0) !== count) {
				return { ok: false, reason: `unexpected execution of ${id}` };
			}
		}
	}
	return { ok: true, shards: [...shards].sort(), files: [...files].sort(), cases };
}

/**
 * @param {object} input
 * @param {object} input.manifest
 * @param {object} input.plan
 * @param {Array<object>} [input.admittedReceipts] records carrying `admitted: true`
 * @param {Array<object>} [input.executions] records carrying `verified: true`
 * @param {Record<string,object>} [input.membership] expected shard/file/case membership
 * @param {Record<string,{trigger:string,reason:string}>} [input.notApplicable]
 * @param {'integration'|'postsubmit'|'audit'} [input.mode]
 */
const coverageOf = coverage;

export function account({
	manifest,
	plan,
	admittedReceipts = [],
	executions = [],
	membership = {},
	notApplicable = {},
	mode = 'integration',
	policyEpoch = manifest.policyEpoch,
	verifierDigest = null,
}) {
	const validReceipts = admittedReceipts.filter((record) => record?.admitted === true);
	const validExecutions = executions.filter((record) => record?.verified === true);
	const selected = new Set((plan?.obligations ?? []).map((obligation) => obligation.id));
	const rows = [];
	const failures = [];
	const coverage = new Map();

	for (const obligation of manifest.obligations) {
		const lanes = requiredLanes(obligation);
		const missing = [];
		const satisfied = [];
		for (const lane of lanes) {
			const suite = obligation.producers[lane];
			const receipt = validReceipts.find(
				(candidate) =>
					candidate.obligation === obligation.id &&
					candidate.suite === suite &&
					candidate.policyEpoch === policyEpoch &&
					(verifierDigest === null || candidate.verifierDigest === verifierDigest),
			);
			if (receipt) {
				satisfied.push({
					lane,
					suite,
					source: 'admitted-receipt',
					receiptDigest: receipt.receiptDigest,
					computationId: receipt.computationId,
				});
				continue;
			}
			const records = validExecutions.filter(
				(candidate) => candidate.suite === suite && candidate.manifestDigest,
			);
			if (records.length > 0) {
				if (!coverage.has(suite)) coverage.set(suite, coverageOf(records, membership[suite]));
				const covered = coverage.get(suite);
				if (covered.ok) {
					satisfied.push({
						lane,
						suite,
						source: 'verified-execution',
						shards: covered.shards,
						manifestDigests: records.map((record) => record.manifestDigest).sort(),
					});
					continue;
				}
				missing.push({ lane, suite, reason: covered.reason });
				continue;
			}
			missing.push({ lane, suite });
		}

		const declaration = notApplicable[obligation.id];
		let status;
		let deferred = false;
		if (satisfied.length === lanes.length) status = 'satisfied';
		else if (declaration) {
			if (!NOT_APPLICABLE_TRIGGERS.has(declaration.trigger)) {
				failures.push(`${obligation.id} declares an unknown trigger ${declaration.trigger}`);
				status = 'invalid';
			} else if (missing.length === 0) {
				status = 'satisfied';
			} else {
				status = 'not-applicable';
			}
		} else if (mode === 'integration' && selected.size > 0 && !selected.has(obligation.id)) {
			// Integration deliberately selected a narrower population. This is a
			// deferred complement row, not a claim that the obligation does not
			// apply after merge.
			status = 'deferred';
			deferred = true;
		} else {
			status = 'missing';
			failures.push(
				`${obligation.id} is not accounted for (${missing.map((row) => row.lane).join(', ')})`,
			);
		}

		rows.push({
			id: obligation.id,
			status,
			lanes,
			satisfied,
			missing,
			...(deferred
				? {
						trigger: 'not-selected',
						reason: 'the integration plan selected a narrower population; postsubmit must cover it',
					}
				: declaration
					? { trigger: declaration.trigger, reason: declaration.reason }
					: status === 'missing'
						? { reason: 'no admitted receipt and no verified fresh execution' }
						: {}),
		});
	}

	return {
		ok: failures.length === 0,
		mode,
		rows,
		failures,
		deferred: rows.filter((row) => row.status === 'deferred').map((row) => row.id),
	};
}

export function assertComplete(input) {
	const result = account(input);
	if (!result.ok) {
		throw new Error(`obligation accounting is incomplete: ${result.failures.join('; ')}`);
	}
	return result;
}
