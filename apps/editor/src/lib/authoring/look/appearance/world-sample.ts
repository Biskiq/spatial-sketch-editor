/**
 * The *This World* inspection sample for one Material editor subject.
 *
 * The inspection host already evaluates a `WorldLightSample` with the Stage's
 * own light constructors; this reads that sample from the same accepted Scene,
 * Sky and World frame the Stage canvas draws, anchored where the edited Finish
 * is seen. The anchor is the subject's existing selection world point (an
 * object's origin, a Layout subject's plan centre at its datum) lifted to the
 * part of the subject the Finish covers: half a Wall's height for a Wall side,
 * the Room's tallest bounding Wall for its ceiling.
 */
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	reflectionAt,
	reflectionForSurface,
	worldReflectionSources,
} from '$lib/render/world-reflection';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import {
	isGeographicSky,
	type SceneSky,
	type SceneSkySource,
} from '@portfolio/project-model/units';
import {
	worldLightSampleFor,
	type InspectionVec3,
	type WorldLightSample,
} from '$lib/render/materials/inspection-world';
import { activeLocalReflectionTransfer } from '$lib/render/resources/local-reflection-transfer';
import type { WorldEnvironmentBounds } from '$lib/render/world-environment';
import { workspaceRectFor, type GridRect } from '../../stage/stage-adapter-host';
import {
	finishTargetSubjectId,
	finishCardTargetKey,
	type FinishCardTarget,
} from '../finish-card-contract';

type LayoutUnitData = ProjectEnvelope['units']['layout']['data'];

/** A Finish target, or a selected subject a draft would be applied to. */
export type WorldAnchorSubject =
	| FinishCardTarget
	| { readonly kind: 'subject'; readonly sourceId: string };

export function finishWorldAnchor(input: {
	readonly target: WorldAnchorSubject;
	readonly layout: LayoutUnitData;
	readonly worldPoint: (sourceId: string) => readonly [number, number, number] | null;
}): InspectionVec3 | null {
	const { target, layout } = input;
	const id = target.kind === 'subject' ? target.sourceId : finishTargetSubjectId(target);
	// The Stage's subject rows key Scene entities `scene:entity:<id>` and Layout
	// subjects `layout:<id>`; a Finish user names only the raw id. Try the row's
	// own forms before giving up.
	const point =
		input.worldPoint(id) ??
		input.worldPoint(`scene:entity:${id}`) ??
		input.worldPoint(`layout:${id}`);
	if (point === null) return null;
	const surface = target.kind === 'surface' ? target.surface : null;
	if (surface?.kind === 'wall-side') {
		const wall = layout.walls.find((candidate) => candidate.id === surface.wallId);
		return [point[0], point[1] + (wall?.height ?? 0) / 2, point[2]];
	}
	if (surface?.kind === 'room-lid') {
		const room = layout.rooms.find((candidate) => candidate.id === surface.roomId);
		const heights = (room?.boundary ?? []).map(
			(edge) => layout.walls.find((wall) => wall.id === edge.wallId)?.height ?? 0,
		);
		return [point[0], point[1] + Math.max(0, ...heights), point[2]];
	}
	return [point[0], point[1], point[2]];
}

/** The World frame exactly as `StageCanvas` composes it for the shown Sky. */
export function stageWorldFrame(input: {
	readonly snapshotBounds: WorldEnvironmentBounds | null;
	readonly paperContentBounds: GridRect | null;
	readonly datumMeters: number;
}) {
	const { snapshotBounds, datumMeters } = input;
	const workspace = workspaceRectFor(input.paperContentBounds);
	return {
		bounds: snapshotBounds,
		shadowBounds: {
			min: [
				workspace.minX,
				Math.min(datumMeters, snapshotBounds?.min[1] ?? datumMeters),
				workspace.minZ,
			] as const,
			max: [
				workspace.maxX,
				Math.max(datumMeters, snapshotBounds?.max[1] ?? datumMeters),
				workspace.maxZ,
			] as const,
		},
		groundY: datumMeters,
		flatGround: true,
	};
}

/** What the Stage shows now: the accepted snapshot, Sky and World frame inputs. */
export type FinishWorldSources = {
	readonly snapshot: () => {
		readonly scene: RuntimeScene;
		readonly revision: string;
		readonly datumMeters: number;
		readonly layout: LayoutUnitData;
		readonly geometry?: CompiledLayoutGeometry;
	} | null;
	readonly sky: () => {
		readonly sky?: SceneSkySource | null;
		readonly acceptedSky?: SceneSkySource | null;
	};
	readonly bounds: () => {
		readonly stage: WorldEnvironmentBounds | null;
		readonly paper: GridRect | null;
	};
	readonly worldPoint: (sourceId: string) => readonly [number, number, number] | null;
};

/** The sample the Material editor's *This World* view reads for one subject. */
export function createFinishWorldSampler(
	sources: FinishWorldSources,
): (target: WorldAnchorSubject) => WorldLightSample | null {
	return (target) => {
		const shown = sources.snapshot();
		if (shown === null) return null;
		const anchor = finishWorldAnchor({
			target,
			layout: shown.layout,
			worldPoint: sources.worldPoint,
		});
		if (anchor === null) return null;
		const bounds = sources.bounds();
		const { sky = null, acceptedSky: accepted = null } = sources.sky();
		const acceptedSky =
			sky === null || (!isGeographicSky(sky) && (sky as SceneSky).preset === 'studio')
				? null
				: accepted;
		const reflectionSources = worldReflectionSources(acceptedSky);
		const selection =
			target.kind === 'surface' && shown.geometry !== undefined
				? reflectionForSurface(shown.geometry, target.surface)
				: reflectionAt(shown.geometry ?? null, anchor);
		// The editor Stage publishes its accepted local cube only here; an anchor
		// outside the qualifying Room keeps the analytic P5 field.
		const transfer = activeLocalReflectionTransfer();
		const localKey = transfer?.contains(anchor) === true ? transfer.key : null;
		return worldLightSampleFor({
			scene: shown.scene,
			acceptedRevision: shown.revision,
			targetKey:
				target.kind === 'subject' ? `subject:${target.sourceId}` : finishCardTargetKey(target),
			sky,
			reflection: {
				selection,
				acceptedSkyKey: acceptedSky === null ? null : JSON.stringify(acceptedSky),
				source: selection === null ? null : (reflectionSources?.[selection] ?? null),
				localKey,
			},
			frame: stageWorldFrame({
				snapshotBounds: bounds.stage,
				paperContentBounds: bounds.paper,
				datumMeters: shown.datumMeters,
			}),
			anchorWorld: anchor,
		});
	};
}
