/** Identity and precedence for one Appearance incident. */
import type { MapRole } from '@portfolio/project-model/materials';
import type { FinishKey } from '@portfolio/project-model/scene-planning';
import type { AppearanceIssueCode } from './issue-copy';

/**
 * Byte/acquisition failures are one incident per pinned project asset. Every
 * Finish, role and target that samples that exact (asset id, digest) pair joins
 * it; changing the pin starts a new incident rather than inheriting the old
 * diagnosis.
 *
 * Qualification failures are not asset incidents: the same bytes can qualify
 * differently per target and role. They retain the Finish, exact failing
 * target, role and reason so repairing one mapping never inherits another
 * target's or role's diagnosis.
 */
const ASSET_CONTENT_CODES = new Set<AppearanceIssueCode>([
	'missing-image',
	'missing-pin',
	'image-unavailable',
	'image-unreachable',
	'image-mismatch',
	'image-undecodable',
]);

export function isAssetContentIncident(code: AppearanceIssueCode): boolean {
	return ASSET_CONTENT_CODES.has(code);
}

export function incidentKey(input: {
	readonly assetId: string | null;
	readonly pin: string | null;
	readonly finishKey: FinishKey;
	readonly code: AppearanceIssueCode;
	readonly role: MapRole | null;
	readonly targetKey?: string | null;
}): string {
	if (input.assetId !== null && isAssetContentIncident(input.code))
		return `asset:${input.assetId}@${input.pin ?? 'unpinned'}`;
	return `finish:${input.finishKey}|${input.code}|${input.role ?? ''}|${input.targetKey ?? ''}`;
}

/** One visible reason per asset incident, from most to least actionable. */
const CODE_PRECEDENCE: readonly AppearanceIssueCode[] = [
	'image-mismatch',
	'image-undecodable',
	'image-unavailable',
	'image-unreachable',
	'missing-image',
	'missing-pin',
	'unsupported-target',
	'target-analysis-failed',
	'missing-uv',
	'missing-normal-frame',
	'mapping-requires-metric-basis',
];

export function primaryIncidentCode(
	codes: Iterable<AppearanceIssueCode>,
): AppearanceIssueCode | null {
	const present = new Set(codes);
	for (const code of CODE_PRECEDENCE) if (present.has(code)) return code;
	return present.values().next().value ?? null;
}
