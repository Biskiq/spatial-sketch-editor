/**
 * Complete obligation accounting.
 *
 * Every obligation in the manifest is required, satisfied by an admitted
 * receipt (one for every producer lane), executed fresh in this certification,
 * or declared not applicable for a stated trigger reason. Silent omission is
 * impossible because the manifest, not the evidence, enumerates the rows.
 */
export const NOT_APPLICABLE_TRIGGERS = new Set([
	'manual-visual',
	'benchmarks',
	'on-demand-canaries',
	'local-stack',
	'not-selected',
]);

export function requiredLanes(obligation) {
	return Object.keys(obligation.producers ?? {});
}

/**
 * @param {object} input
 * @param {object} input.manifest
 * @param {object} input.plan
 * @param {Array<{obligation:string,suite:string,computationId:string,receiptDigest:string,verifierDigest:string,policyEpoch:number}>} input.certifications
 * @param {Set<string>|Array<string>} [input.executed] suites executed fresh in this run
 * @param {Record<string,{trigger:string,reason:string}>} [input.notApplicable]
 */
export function account({
	manifest,
	plan,
	certifications = [],
	executed = [],
	notApplicable = {},
	policyEpoch = manifest.policyEpoch,
	verifierDigest = null,
}) {
	const executedSuites = new Set(executed);
	const selected = new Set((plan?.obligations ?? []).map((obligation) => obligation.id));
	const rows = [];
	const failures = [];

	for (const obligation of manifest.obligations) {
		const lanes = requiredLanes(obligation);
		const missing = [];
		const satisfied = [];
		for (const lane of lanes) {
			const suite = obligation.producers[lane];
			const record = certifications.find(
				(candidate) =>
					candidate.obligation === obligation.id &&
					candidate.suite === suite &&
					candidate.policyEpoch === policyEpoch &&
					(verifierDigest === null || candidate.verifierDigest === verifierDigest),
			);
			if (record) {
				satisfied.push({
					lane,
					suite,
					receiptDigest: record.receiptDigest,
					computationId: record.computationId,
				});
				continue;
			}
			if (executedSuites.has(suite)) {
				satisfied.push({ lane, suite, fresh: true });
				continue;
			}
			missing.push({ lane, suite });
		}

		const declaration = notApplicable[obligation.id];
		let status;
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
		} else if (selected.size > 0 && !selected.has(obligation.id)) {
			status = 'not-applicable';
			rows.push({
				id: obligation.id,
				status,
				lanes,
				satisfied,
				missing,
				reason: 'the plan selected a narrower population',
				trigger: 'not-selected',
			});
			continue;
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
			...(declaration
				? { trigger: declaration.trigger, reason: declaration.reason }
				: status === 'missing'
					? { reason: 'no admitted receipt and no fresh execution' }
					: {}),
		});
	}

	return { ok: failures.length === 0, rows, failures };
}

export function assertComplete(input) {
	const result = account(input);
	if (!result.ok) {
		throw new Error(`obligation accounting is incomplete: ${result.failures.join('; ')}`);
	}
	return result;
}
