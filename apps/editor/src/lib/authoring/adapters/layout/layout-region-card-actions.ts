/**
 * The Region's Card actions (V1c/ML8).
 *
 * Add corner here and Delete each disclose what the canonical Region planner
 * accepts before the click; every run is one Layout write, one Undo and the same
 * read the Card states. A floor Region names the resting objects it keeps.
 */
import { stageSubjectLevelId } from '$lib/authoring/stage/stage-adapter-host';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';

import type {
	StageAdapterContext,
	StageAdapterServices,
	StageCardAction,
	StageCardActionOutcome,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageUnitRevision } from '$lib/authoring/stage/stage-adapter-host';
import { floorRegionLabel, spaceFollowingRegion } from '@portfolio/layout-core/room';
import { makeSpaceAction } from './floor-space-card-actions';
import { restingObjectsOnFloorRegion } from './region-resting';
import { LAYOUT_REGION_FOOTPRINT_KIND, LAYOUT_REGION_REMOVE_KIND } from './region-planners';
import { regionEditIntent } from './region-planners';
import type { RegionEdgePick } from './session-ports';

export function layoutRegionCardActions(input: {
	readonly services: StageAdapterServices;
	readonly context: StageAdapterContext;
	readonly document: LayoutDocumentWallFirst;
	readonly levelId: string;
	readonly regionEdgePick: RegionEdgePick;
	readonly regionId: string;
}): readonly StageCardAction[] {
	const { services, context, document, levelId, regionEdgePick, regionId } = input;
	const region = document.regions.find((entry) => entry.id === regionId);
	if (region === undefined) return [];
	const resting = restingObjectsOnFloorRegion(context.snapshot, region.id);
	const cuttingVoids = document.voids.filter((voidRecord) => voidRecord.cuts.includes(region.id));
	const removedVoids = cuttingVoids.filter((voidRecord) => voidRecord.cuts.length === 1).length;
	const retargetedVoids = cuttingVoids.length - removedVoids;
	const voidConsequence =
		cuttingVoids.length === 0
			? null
			: [
					removedVoids === 0
						? null
						: `${removedVoids} ${removedVoids === 1 ? 'opening is' : 'openings are'} removed with it`,
					retargetedVoids === 0
						? null
						: `${retargetedVoids} ${retargetedVoids === 1 ? 'opening loses' : 'openings lose'} this target`,
				]
					.filter((part): part is string => part !== null)
					.join('; ');
	const kind = region.role === 'overhead' ? 'Flat Roof' : 'Terrace';
	const space = spaceFollowingRegion(document, region.id);
	const makeSpace = makeSpaceAction(services, document, region.id);
	const edge = regionEdgePick.read();
	const picked = edge !== null && edge.regionId === region.id ? edge.index : null;
	const addCorner: StageCardAction | null =
		picked === null || picked < 0 || picked >= region.footprint.points.length
			? null
			: {
					id: 'layout-region-add-corner',
					label: 'Add corner here',
					detail: `Adds a corner at the midpoint of edge ${picked + 1}. The Region, its elevation and its thickness stay.`,
					run: async (): Promise<StageCardActionOutcome> => {
						const points = region.footprint.points.map(([x, z]): LayoutVec2 => [x, z]);
						if (points.length >= 1024) {
							return {
								kind: 'refused',
								message: 'A region footprint can store at most 1024 corners.',
							};
						}
						const start = points[picked]!;
						const end = points[(picked + 1) % points.length]!;
						points.splice(picked + 1, 0, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]);
						const snapshot = services.stage.snapshot();
						const outcome = await services.authoring.accept(
							regionEditIntent({
								kind: LAYOUT_REGION_FOOTPRINT_KIND,
								regionId: region.id,
								payload: { points },
								operationId: globalThis.crypto.randomUUID(),
								projectId: snapshot.acceptedRevision.projectId,
								revisionId: services.authoring.acceptedRevision().revisionId,
								contentRevision: stageUnitRevision(snapshot, 'layout'),
								levelId,
							}),
						);
						if (outcome.kind === 'refused') {
							return { kind: 'refused', message: outcome.message };
						}
						regionEdgePick.write(null);
						services.stage.notifySurfaceChange();
						return { kind: 'accepted' };
					},
				};
	return [
		...(addCorner === null ? [] : [addCorner]),
		...(makeSpace === null ? [] : [makeSpace]),
		{
			id: 'layout-region-delete',
			label: `Delete ${kind}`,
			destructive: true,
			detail: [
				// SP3 §11: the Space that follows this floor retires with it.
				...(space === undefined ? [] : [`Removes ${space.name} and its floor.`]),
				region.role !== 'floor'
					? 'Removes this slab in one undo step; the Rooms and objects under it stay.'
					: resting === 1
						? '1 object rests on this platform and stays where it is when the platform is gone.'
						: `${resting} objects rest on this platform and stay where they are when the platform is gone.`,
				...(voidConsequence === null ? [] : [`${voidConsequence}.`]),
				'Walls are unchanged.',
			].join(' '),
			run: async (): Promise<StageCardActionOutcome> => {
				const snapshot = services.stage.snapshot();
				const outcome = await services.authoring.accept(
					regionEditIntent({
						kind: LAYOUT_REGION_REMOVE_KIND,
						regionId: region.id,
						payload: { regionId: region.id },
						operationId: globalThis.crypto.randomUUID(),
						projectId: snapshot.acceptedRevision.projectId,
						revisionId: services.authoring.acceptedRevision().revisionId,
						contentRevision: stageUnitRevision(snapshot, 'layout'),
						levelId: stageSubjectLevelId(snapshot, 'region', region.id),
					}),
				);
				if (outcome.kind === 'refused') {
					return { kind: 'refused', message: outcome.message };
				}
				services.stage.notifySurfaceChange();
				return outcome.kind === 'no-op'
					? {
							kind: 'no-op',
							message: `${space === undefined ? `The ${kind}` : floorRegionLabel(region, space)} was already gone.`,
						}
					: { kind: 'accepted' };
			},
		},
	];
}
