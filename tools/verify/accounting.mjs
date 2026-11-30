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
 * @param {object} input
 * @param {object} input.manifest
 * @param {object} input.plan
 * @param {Array<object>} [input.admittedReceipts] records carrying `admitted: true`
 * @param {Array<object>} [input.executions] records carrying `verified: true`
 * @param {Record<string,{trigger:string,reason:string}>} [input.notApplicable]
 * @param {'integration'|'postsubmit'|'audit'} [input.mode]
 */
export function account({
	manifest,
	plan,
	admittedReceipts = [],
	executions = [],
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
			const execution = validExecutions.find(
				(candidate) => candidate.suite === suite && candidate.manifestDigest,
			);
			if (execution) {
				satisfied.push({
					lane,
					suite,
					source: 'verified-execution',
					manifestDigest: execution.manifestDigest,
				});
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
