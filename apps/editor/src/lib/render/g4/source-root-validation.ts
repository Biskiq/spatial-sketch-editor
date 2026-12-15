/**
 * G4 · root transaction sink binding and completeness validation.
 *
 * Checks incident prefix eligibility, terminal/cancelled sink matching and
 * complete/incomplete/cancelled root closure.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isRecord,
	type ValidationIssue,
} from './contract';
import { prefixAllowsIncidentDeposit, type PrefixFlags } from './prefix';

export function validateSinkBindings(
	descendants: readonly Record<string, unknown>[],
	sinks: readonly Record<string, unknown>[],
	path: string,
	issues: ValidationIssue[],
) {
	const byHistory = new Map<string, Record<string, unknown>[]>();
	for (const sink of sinks) {
		if (typeof sink.historyId !== 'string') continue;
		const list = byHistory.get(sink.historyId) ?? [];
		list.push(sink);
		byHistory.set(sink.historyId, list);
	}
	descendants.forEach((d, index) => {
		if (!isNonEmptyString(d.historyId)) return;
		const id = d.historyId;
		const base = `${path}.descendants[${index}]`;
		const attached = byHistory.get(id) ?? [];
		const incidents = attached.filter((sink) => sink.kind === 'incident');
		if (incidents.some((sink) => isNonNegativeFinite(sink.scoreWeight) && sink.scoreWeight > 0)) {
			const flags = isRecord(d.prefixFlags) ? (d.prefixFlags as PrefixFlags) : null;
			if (!flags || !prefixAllowsIncidentDeposit(flags)) {
				const code =
					!flags || flags.hasSpecular !== true
						? 'incident-without-specular-prefix'
						: flags.hasDiffuse === true
							? 'incident-after-diffuse-prefix'
							: 'incident-after-exchange-break';
				issues.push(
					issue(
						base,
						code,
						'Positive incident deposits require S before the first diffuse and no open exchange break; ordinary diffuse energy is not caustic.',
					),
				);
			}
		}
		if (incidents.length > 1)
			issues.push(
				issue(
					base,
					'multiple-incident-sinks',
					'At most one incident observation is allowed per history.',
				),
			);
		if (d.status === 'continuing') {
			if (attached.some((sink) => sink.kind !== 'incident'))
				issues.push(
					issue(
						base,
						'continuing-terminal-sink',
						'A continuing history can only carry an incident sink.',
					),
				);
			return;
		}
		if (d.status !== 'terminal' && d.status !== 'cancelled') return;
		const expected = String(d.outcome);
		if (attached.length !== 1)
			issues.push(
				issue(
					base,
					'missing-terminal-sink',
					'A terminal or cancelled history needs exactly one matching sink.',
				),
			);
		else if (attached[0]!.kind !== expected)
			issues.push(
				issue(
					base,
					'outcome-sink-mismatch',
					`History outcome ${expected} does not match sink kind ${String(attached[0]!.kind)}.`,
				),
			);
	});
}

export function validateCompleteness(
	status: unknown,
	descendants: readonly Record<string, unknown>[],
	sinks: readonly Record<string, unknown>[],
	children: ReadonlyMap<string, string[]>,
	path: string,
	issues: ValidationIssue[],
) {
	const openLeaves = descendants.filter(
		(d) => d.status === 'continuing' && (children.get(String(d.historyId))?.length ?? 0) === 0,
	);
	if (status === 'complete') {
		if (descendants.some((d) => d.status === 'cancelled'))
			issues.push(
				issue(
					`${path}.descendants`,
					'complete-with-cancelled-branch',
					'Complete root cannot contain a cancelled branch.',
				),
			);
		if (sinks.some((sink) => sink.kind === 'cancelled'))
			issues.push(
				issue(
					`${path}.sink`,
					'complete-with-cancellation',
					'Complete root cannot contain a cancellation sink.',
				),
			);
		if (openLeaves.length > 0)
			issues.push(
				issue(
					`${path}.descendants`,
					'complete-with-open-branch',
					'Complete root cannot contain an open continuing leaf.',
				),
			);
		if (!descendants.some((d) => d.status === 'terminal'))
			issues.push(
				issue(
					`${path}.descendants`,
					'complete-without-terminal',
					'Complete root needs at least one terminal leaf.',
				),
			);
	} else if (status === 'cancelled') {
		if (!sinks.some((sink) => sink.kind === 'cancelled'))
			issues.push(
				issue(
					`${path}.sink`,
					'cancelled-without-marker',
					'Cancelled root needs an explicit cancelled sink.',
				),
			);
	} else if (status === 'incomplete') {
		if (openLeaves.length === 0)
			issues.push(
				issue(
					`${path}.descendants`,
					'incomplete-without-open-branch',
					'Incomplete root needs an open continuing leaf.',
				),
			);
	}
}
