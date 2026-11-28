/**
 * D8c.2 fixture admission definitions.
 *
 * Kept separate from the floor catalogue policy: a fixture is not a floor model
 * and is never offered as a standalone `place-object`. This module turns the
 * recorded verification facts into the one definition shape the group-copy
 * planner reads.
 */
import {
	definitionMetadataContentId,
	type NormalizedPlacementDefinition,
	type ObjectCreationDefaults,
	type ObjectDefinitionAdmission,
} from '@portfolio/project-model/scene-planning';
import { getShippedModelByAssetId } from '@portfolio/project-model/package';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { assets, resolveAssetFallback, validateAssetFootprint } from '$lib/content/assets';
import {
	CURATED_FIXTURE_VERIFICATIONS,
	curatedFixtureVerification,
} from '$lib/content/fixture-verifications';
import type { Asset } from '$lib/types/assets';
import { modelDefinitionKey } from './object-definition-policy';

/**
 * The normalized placement definition of one qualified fixture, or `null` when
 * the asset, its mount or its pin is missing.
 *
 * A fixture is admitted for `place-group-copy` only: its body is never offered
 * alone on the Objects shelf. Its contact is negative (the drop below the mount
 * datum), and the footprint is the measured local X/Z polygon, not a symmetric
 * guess around the pivot.
 */
/**
 * The recorded contact of one qualified fixture, or `null` when it is not
 * admitted for a group copy.
 *
 * Synchronous on purpose: the Card asks Save eligibility on every accepted
 * revision change, and a fixture's verified facts are shipped constants. This
 * never makes a fixture a standalone floor model — its admission names only
 * `place-group-copy`.
 */
export function curatedFixtureContactMinY(
	assetId: string,
	manifest: readonly Asset[] = assets,
): number | null {
	const record = curatedFixtureVerification(assetId);
	const asset = manifest.find((candidate) => candidate.id === assetId);
	if (record === undefined || asset === undefined) return null;
	if (
		asset.status !== 'approved' ||
		asset.placementSurface !== record.mount ||
		asset.defaultScale !== 1 ||
		asset.castShadow !== false
	) {
		return null;
	}
	const shipped = getShippedModelByAssetId(assetId);
	if (shipped === undefined || shipped.pin === null || shipped.productionFile === null) return null;
	if (
		!Number.isFinite(record.contactMinY) ||
		record.contactMinY >= 0 ||
		validateAssetFootprint({ width: record.footprint.width, depth: record.footprint.depth }) !==
			null
	) {
		return null;
	}
	return record.contactMinY;
}

export async function curatedFixtureDefinition(
	assetId: string,
	manifest: readonly Asset[] = assets,
): Promise<NormalizedPlacementDefinition | null> {
	const contactMinY = curatedFixtureContactMinY(assetId, manifest);
	const record = curatedFixtureVerification(assetId);
	const asset = manifest.find((candidate) => candidate.id === assetId);
	if (contactMinY === null || record === undefined || asset === undefined) return null;
	const facts = {
		definitionKey: modelDefinitionKey(asset.id),
		admission: {
			operations: ['place-group-copy'] as const,
			supportedSurfaces: [record.mount] as const,
			uprightOnly: true,
			provenance: { kind: 'verified-model' as const, verificationId: record.verificationId },
			exclusions: [],
		} satisfies ObjectDefinitionAdmission,
		footprintMeters: record.footprint.outline.map(([x, z]) => [x, z] as LayoutVec2),
		contactMinY,
		creationDefaults: {
			kind: 'model' as const,
			name: asset.name,
			assetId: asset.id,
			fallback: resolveAssetFallback(asset),
		} satisfies ObjectCreationDefaults,
		renderNormalization: { defaultScale: asset.defaultScale },
	};
	return { ...facts, metadataContentId: await definitionMetadataContentId(facts) };
}

/** Every qualified fixture definition, in inventory order. */
export async function curatedFixtureDefinitions(
	manifest: readonly Asset[] = assets,
): Promise<NormalizedPlacementDefinition[]> {
	const definitions = await Promise.all(
		CURATED_FIXTURE_VERIFICATIONS.map((record) =>
			curatedFixtureDefinition(record.assetId, manifest),
		),
	);
	return definitions.filter(
		(definition): definition is NormalizedPlacementDefinition => definition !== null,
	);
}
