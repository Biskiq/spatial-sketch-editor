/**
 * The selected Region's measured gaps (A5/ML8).
 *
 * Relations are the derived authority and already carry the measure; this module
 * only places the ink. A gap is a dimension between the footprint's nearest
 * corner and the related Wall's nearest compiled sample, at the slab's own
 * elevation (horizontal) or across the vertical clearance. An unselected Region
 * draws no cue, which is why this reads the selection first.
 */
import { regionWallRelations } from '@portfolio/layout-core/room';

import type {
	StageAdapterContext,
	StageCandidatePreview,
} from '$lib/authoring/stage/stage-adapter-host';
import { candidatePreviewOf } from './candidate-preview';
import { selectedRegion } from './layout-subjects';

export function regionGapPreviews(
	document: Parameters<typeof selectedRegion>[0],
	adapterContext: StageAdapterContext,
): readonly StageCandidatePreview[] | null {
	const selected = selectedRegion(document, adapterContext);
	if (selected === null) return null;
	const geometry = adapterContext.snapshot.domain.geometry;
	const relations = regionWallRelations(geometry, selected.region);
	if (relations.kind !== 'relations') return null;
	const gaps = relations.relations.filter(
		(relation) => relation.reading === 'gap' && relation.measureMeters !== null,
	);
	if (gaps.length === 0) return null;
	const previews: StageCandidatePreview[] = [];
	for (const relation of gaps) {
		// The relation owns the pair its measure is read from: a corner-to-centerline
		// chord would be longer than the labelled Wall-body gap, and a vertical
		// segment from the slab top would be longer than the underside measure.
		const segment = relation.measureSegment;
		if (segment === null) continue;
		const text = `Gap ${relation.measureMeters!.toFixed(2)} m${relation.intended ? ' · intended' : ''}`;
		previews.push(
			candidatePreviewOf({
				id: `layout-region-gap:${relation.wallId}`,
				role: 'affected',
				geometry: {
					polygons: [],
					segments: [
						[
							[segment.from[0], segment.from[1], segment.from[2]],
							[segment.to[0], segment.to[1], segment.to[2]],
						],
					],
				},
				labels: [
					{
						world: [
							(segment.from[0] + segment.to[0]) / 2,
							(segment.from[1] + segment.to[1]) / 2,
							(segment.from[2] + segment.to[2]) / 2,
						],
						text,
					},
				],
			}),
		);
	}
	return previews.length === 0 ? null : previews;
}
