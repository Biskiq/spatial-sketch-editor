/**
 * G4 · shared moment-requirement list validation.
 *
 * Response descriptors, field pages, reconstructed fields and U queries all
 * validate moment lists with the same vocabulary and uniqueness invariant.
 */
import { issue, type ValidationIssue } from './contract';
import { MOMENT_REQUIREMENTS, type MomentRequirement } from './response-types';

export type MomentListOptions = {
	readonly requireNonEmpty?: boolean;
	readonly missingCode?: string;
	readonly missingMessage?: string;
};

export function validateMomentRequirements(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
	options: MomentListOptions = {},
): void {
	if (!Array.isArray(value)) {
		issues.push(
			issue(
				path,
				options.missingCode ?? 'missing-moment-list',
				options.missingMessage ?? 'A moment requirement list is required.',
			),
		);
		return;
	}
	if (options.requireNonEmpty && value.length === 0) {
		issues.push(
			issue(
				path,
				options.missingCode ?? 'missing-moment-requirements',
				options.missingMessage ?? 'At least one moment requirement is required.',
			),
		);
		return;
	}
	const seen = new Set<string>();
	value.forEach((entry, index) => {
		if (!MOMENT_REQUIREMENTS.includes(entry as MomentRequirement))
			issues.push(
				issue(`${path}[${index}]`, 'unknown-moment-requirement', 'Unknown moment requirement.'),
			);
		if (seen.has(String(entry)))
			issues.push(
				issue(
					`${path}[${index}]`,
					'duplicate-moment-requirement',
					'Moment requirements must be unique.',
				),
			);
		seen.add(String(entry));
	});
}
