/** Copy and action table for one Appearance incident. */
import type { MapRole } from '@portfolio/project-model/materials';
import type { FinishViewIssue } from '$lib/render/resources/finish-views';

export type StaticRepairCode =
	| 'missing-image'
	| 'missing-pin'
	| 'missing-uv'
	| 'missing-normal-frame'
	| 'mapping-requires-metric-basis'
	| 'unsupported-target'
	| 'target-analysis-failed';

export type RuntimeRepairCode =
	| 'image-unavailable'
	| 'image-unreachable'
	| 'image-mismatch'
	| 'image-undecodable';

export type AppearanceIssueCode = StaticRepairCode | RuntimeRepairCode;

export type AppearanceIssueActionKind =
	| 'relink'
	| 'replace'
	| 'disable-role'
	| 'retry'
	| 'uv0'
	| 'surface-mapping';

export type AppearanceIssueAction = {
	readonly kind: AppearanceIssueActionKind;
	readonly label: string;
	readonly primary: boolean;
};

export function classifyRuntimeFailure(issue: FinishViewIssue): RuntimeRepairCode | null {
	if (issue.code !== 'image-load-failed') return null;
	if (issue.phase === 'verify') return 'image-mismatch';
	if (issue.phase === 'decode') return 'image-undecodable';
	if (issue.phase === 'acquire') {
		if (issue.httpStatus === 404 || issue.httpStatus === 410) return 'image-unavailable';
		return 'image-unreachable';
	}
	// Untyped: a cancellation (closed scope, superseded, released source), never an issue.
	return null;
}

function roleLabel(role: MapRole | null): string {
	switch (role) {
		case 'color':
			return 'colour';
		case 'normal':
			return 'relief';
		case 'roughness':
			return 'roughness';
		case 'metalness':
			return 'metal';
		case 'occlusion':
			return 'occlusion';
		default:
			return 'image';
	}
}

function disableLabelFor(role: MapRole | null): string {
	if (role === 'color') return 'Use colour instead';
	if (role === 'normal') return 'Turn off relief';
	if (role === 'roughness') return 'Turn off roughness';
	if (role === 'metalness') return 'Turn off metal';
	if (role === 'occlusion') return 'Turn off occlusion';
	return 'Turn off map';
}

function disableLabelForRoles(roles: readonly MapRole[]): string {
	if (roles.length <= 1) return disableLabelFor(roles[0] ?? null);
	const labels = roles.map((role) => roleLabel(role));
	return `Turn off ${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

export function issueCopy(
	code: AppearanceIssueCode,
	role: MapRole | null,
): { readonly title: string; readonly text: string } {
	const channel = roleLabel(role);
	switch (code) {
		case 'missing-image':
		case 'image-unavailable':
			return {
				title: 'Missing image',
				text: `The ${channel} image is not available to this session.`,
			};
		case 'image-unreachable':
			return {
				title: 'Image unreachable',
				text: `The ${channel} image could not be fetched right now.`,
			};
		case 'image-mismatch':
			return {
				title: 'Image mismatch',
				text: `The ${channel} image bytes do not match the saved pin.`,
			};
		case 'missing-pin':
			return {
				title: 'Unverified image',
				text: `The ${channel} image has no saved integrity pin.`,
			};
		case 'image-undecodable':
			return {
				title: 'Unreadable image',
				text: `The ${channel} image could not be decoded.`,
			};
		case 'missing-uv':
			return {
				title: 'Incompatible mapping',
				text: 'This model does not have the UV set this Finish expects.',
			};
		case 'missing-normal-frame':
			return {
				title: 'Missing relief frame',
				text: 'This surface has no tangent frame for relief.',
			};
		case 'mapping-requires-metric-basis':
			return {
				title: 'Incompatible mapping',
				text: 'Surface mapping needs metric UVs that this target does not provide.',
			};
		case 'unsupported-target':
			return {
				title: 'Cannot qualify this model',
				text: 'This model’s approved geometry cannot sample this Finish.',
			};
		case 'target-analysis-failed':
			return {
				title: 'Model could not be read',
				text: 'The approved model bytes could not be read for qualification.',
			};
	}
}

export function actionsForIssue(input: {
	readonly code: AppearanceIssueCode;
	readonly role: MapRole | null;
	readonly roles?: readonly MapRole[];
	readonly hasPin: boolean;
	readonly hasMetricBasis: boolean;
}): readonly AppearanceIssueAction[] {
	const { code, role, hasPin, hasMetricBasis } = input;
	const roles =
		input.roles === undefined || input.roles.length === 0
			? role === null
				? []
				: [role]
			: input.roles;
	const actions: AppearanceIssueAction[] = [];
	const push = (kind: AppearanceIssueActionKind, label: string) => {
		actions.push({ kind, label, primary: actions.length === 0 });
	};

	switch (code) {
		case 'missing-image':
		case 'image-unavailable':
		case 'image-mismatch':
			if (hasPin) push('relink', 'Relink…');
			push('replace', 'Replace image…');
			push('disable-role', disableLabelForRoles(roles));
			return actions;
		case 'missing-pin':
		case 'image-undecodable':
			push('replace', 'Replace image…');
			push('disable-role', disableLabelForRoles(roles));
			return actions;
		case 'image-unreachable':
			push('retry', 'Retry');
			return actions;
		case 'missing-uv':
			push('uv0', 'Use UV set 0');
			if (hasMetricBasis) push('surface-mapping', 'Surface mapping');
			return actions;
		case 'missing-normal-frame':
			push('disable-role', 'Turn off relief');
			return actions;
		case 'mapping-requires-metric-basis':
			push('uv0', 'Use UV set 0');
			return actions;
		case 'unsupported-target':
		case 'target-analysis-failed':
			// The bytes are terminal, so there is no Retry. A map can still be
			// turned off to restore the target's plain appearance.
			if (role !== null) push('disable-role', disableLabelFor(role));
			return actions;
	}
}
