/** G4 · reconstructed moment and sampling validation. */
import type { CoverageState } from './address';
import { issue, isNonEmptyString, type ValidationIssue } from './contract';
import {
	blockChannels,
	momentChannelDimension,
	valueMatchesDimension,
	type BasisLayout,
} from './moment-validation';
import type { MomentRequirement } from './response';

export function samplingEvidenceKey(sourceId: string, replicateId: string | null): string {
	return JSON.stringify([sourceId, replicateId]);
}

export function sourceMomentKey(
	sourceId: string,
	replicateId: string | null,
	moment: string,
): string {
	return JSON.stringify([sourceId, replicateId, moment]);
}

export function valueIsNonzero(value: unknown): boolean {
	if (typeof value === 'number') return value !== 0;
	return Array.isArray(value) && value.some((entry) => entry !== 0);
}

export function validateMomentValues(
	m: Record<string, unknown>,
	base: string,
	leafIds: ReadonlySet<string>,
	layout: BasisLayout | null,
	areaCoverage: ReadonlyMap<string, CoverageState>,
	issues: ValidationIssue[],
	checkValues: boolean,
) {
	if (!Array.isArray(m.values)) {
		issues.push(issue(`${base}.values`, 'missing-moment-values', 'Moment values must be a list.'));
		return;
	}
	const valueKeys = new Set<string>();
	m.values.forEach((value, valueIndex) => {
		const v = value as Record<string, unknown>;
		const valuePath = `${base}.values[${valueIndex}]`;
		if (typeof v !== 'object' || v === null) {
			issues.push(issue(valuePath, 'invalid-moment-value', 'Moment value must be an object.'));
			return;
		}
		if (!isNonEmptyString(v.leafId) || !leafIds.has(v.leafId))
			issues.push(
				issue(
					`${valuePath}.leafId`,
					'unknown-value-leaf',
					'Moment value leaf is outside the valid domain.',
				),
			);
		else if (valueKeys.has(v.leafId))
			issues.push(
				issue(`${valuePath}.leafId`, 'duplicate-value-leaf', 'A moment has one value per leaf.'),
			);
		else valueKeys.add(v.leafId);
		if (checkValues) {
			const moment = m.moment as MomentRequirement;
			const dimension = momentChannelDimension(layout, [moment]);
			if (!valueMatchesDimension(v.value, Math.max(1, dimension)))
				issues.push(
					issue(
						`${valuePath}.value`,
						'invalid-moment-value',
						`Moment value must match its scalar basis dimension ${Math.max(1, dimension)}.`,
					),
				);
			else {
				const channels = blockChannels(layout, [moment]);
				const components = Array.isArray(v.value) ? v.value : [v.value];
				components.forEach((component, componentIndex) => {
					const channel = channels[componentIndex];
					if (channel && !channel.signed && (component as number) < 0)
						issues.push(
							issue(
								`${valuePath}.value[${componentIndex}]`,
								'negative-nondual-moment',
								`Channel ${channel.id} (${channel.kind}) is nonnegative.`,
							),
						);
				});
				if (areaCoverage.get(String(v.leafId)) === 'sampled-zero' && valueIsNonzero(v.value))
					issues.push(
						issue(
							`${valuePath}.value`,
							'sampled-zero-positive-evidence',
							'A sampled-zero area cannot carry nonzero stored moment evidence.',
						),
					);
			}
		}
	});
}

export function validateSourceMoments(
	value: unknown,
	leafIds: ReadonlySet<string>,
	sources: ReadonlySet<string>,
	fieldMoments: readonly MomentRequirement[],
	layout: BasisLayout | null,
	areaCoverage: ReadonlyMap<string, CoverageState>,
	sampling: unknown,
	path: string,
	issues: ValidationIssue[],
	checkValues = true,
) {
	if (!Array.isArray(value)) {
		issues.push(
			issue(path, 'missing-source-moments', 'Reconstructed source moments are required.'),
		);
		return;
	}
	const samplingByKey = new Map<string, Record<string, unknown>>();
	if (Array.isArray(sampling))
		for (const raw of sampling) {
			if (typeof raw !== 'object' || raw === null) continue;
			const s = raw as Record<string, unknown>;
			if (typeof s.sourceId !== 'string') continue;
			if (s.replicateId !== null && typeof s.replicateId !== 'string') continue;
			samplingByKey.set(samplingEvidenceKey(s.sourceId, s.replicateId), s);
		}
	const momentKeys = new Set<string>();
	value.forEach((entry, index) => {
		const base = `${path}[${index}]`;
		const m = entry as Record<string, unknown>;
		if (typeof m !== 'object' || m === null) {
			issues.push(issue(base, 'invalid-source-moment', 'Source moment must be an object.'));
			return;
		}
		if (!isNonEmptyString(m.sourceId) || !sources.has(m.sourceId))
			issues.push(
				issue(`${base}.sourceId`, 'unknown-source-moment', 'Source moment source is not declared.'),
			);
		if (m.replicateId !== null && !isNonEmptyString(m.replicateId))
			issues.push(
				issue(
					`${base}.replicateId`,
					'invalid-replicate-id',
					'Replicate id must be null or a nonempty string.',
				),
			);
		if (!fieldMoments.includes(m.moment as MomentRequirement))
			issues.push(
				issue(
					`${base}.moment`,
					'unknown-field-moment',
					'Source moment is not declared in the field basis.',
				),
			);
		const repId =
			m.replicateId === null || typeof m.replicateId === 'string' ? m.replicateId : null;
		const key = sourceMomentKey(String(m.sourceId), repId, String(m.moment));
		if (momentKeys.has(key))
			issues.push(issue(base, 'duplicate-source-moment', 'Source moments must be unique.'));
		momentKeys.add(key);
		const samplingKey = samplingEvidenceKey(String(m.sourceId), repId);
		const evidence =
			m.replicateId === null || typeof m.replicateId === 'string'
				? samplingByKey.get(samplingKey)
				: undefined;
		if (checkValues && !evidence)
			issues.push(
				issue(
					base,
					'missing-sampling-evidence',
					'Each source moment needs sampling evidence for its own source and replicate.',
				),
			);
		else if (
			checkValues &&
			evidence &&
			(evidence.state !== 'sampled' || !(typeof evidence.roots === 'number' && evidence.roots > 0))
		)
			issues.push(
				issue(
					base,
					'unsampled-moment-evidence',
					'Source moment evidence requires a sampled replicate with positive roots.',
				),
			);
		else if (
			checkValues &&
			evidence &&
			evidence.misses === evidence.roots &&
			Array.isArray(m.values) &&
			m.values.some(
				(value) =>
					typeof value === 'object' &&
					value !== null &&
					valueIsNonzero((value as Record<string, unknown>).value),
			)
		)
			issues.push(
				issue(
					base,
					'all-miss-positive-evidence',
					'An all-miss replicate cannot carry nonzero stored moment evidence.',
				),
			);
		validateMomentValues(m, base, leafIds, layout, areaCoverage, issues, checkValues);
	});
}
