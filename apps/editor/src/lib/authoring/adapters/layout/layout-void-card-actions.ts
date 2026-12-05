/**
 * ML10 — the Opening Card's actions and read model.
 *
 * The Card shows the authored rectangle and span, the explicit target list,
 * a listed target the opening no longer meets (`No longer cuts …`) and the
 * flat carriers the moved opening newly meets (`Also cut …`). Every edit is one
 * captured intent through `void-planners`; the delete disclosure and the delete
 * run the same `planRemoveVoid`.
 */
import {
	discoverVoidColumn,
	regionVerticalBand,
	type VoidColumn,
	type VoidColumnObstruction,
	type VoidColumnTarget,
} from '@portfolio/layout-core/room';
import { layoutVoidWorldSpan } from '@portfolio/layout-core/geometry';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type {
	LayoutDocumentWallFirst,
	LayoutRegion,
	LayoutVoid,
} from '@portfolio/layout-core/wall';
import type {
	StageAdapterServices,
	StageCardAction,
	StageCardActionOutcome,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageLayout, stageUnitRevision } from '$lib/authoring/stage/stage-adapter-host';

import {
	LAYOUT_VOID_CUTS_KIND,
	LAYOUT_VOID_MOVE_KIND,
	LAYOUT_VOID_NAME_KIND,
	LAYOUT_VOID_REMOVE_KIND,
	LAYOUT_VOID_ROTATE_KIND,
	LAYOUT_VOID_SIZE_KIND,
	LAYOUT_VOID_SPAN_KIND,
	voidEditIntent,
} from './void-planners';

export type VoidTargetReading = {
	readonly target: VoidColumnTarget;
	/** The opening lists it, but the current contour no longer meets it. */
	readonly listed: boolean;
	readonly met: boolean;
};

export type VoidCardModel = {
	readonly voidRecord: LayoutVoid;
	readonly column: VoidColumn | null;
	/** Every flat carrier in the current column, plus listed targets no longer met. */
	readonly targets: readonly VoidTargetReading[];
	/** The carriers that stop the span below the last target (§6.14). */
	readonly obstructions: readonly VoidColumnObstruction[];
	readonly width: number;
	readonly depth: number;
	readonly rotationDegrees: number;
	readonly worldBottom: number;
	readonly worldTop: number;
};

export function voidCardModel(
	document: LayoutDocumentWallFirst,
	geometry: CompiledLayoutGeometry,
	voidRecord: LayoutVoid,
): VoidCardModel {
	const level = document.levels.find((candidate) => candidate.id === voidRecord.levelId);
	const worldSpan = layoutVoidWorldSpan(voidRecord, level?.elevation ?? 0);
	const elevations = new Map(document.levels.map((level) => [level.id, level.elevation] as const));
	const authoredHost = voidRecord.cuts
		.map((regionId) => document.regions.find((region) => region.id === regionId))
		.filter((region): region is LayoutRegion => region !== undefined && region.form.kind === 'flat')
		.sort(
			(left, right) =>
				regionVerticalBand(right, elevations.get(right.levelId) ?? 0)[1] -
				regionVerticalBand(left, elevations.get(left.levelId) ?? 0)[1],
		)[0];
	const discovery = {
		levelId: voidRecord.levelId,
		contour: voidRecord.contour,
	};
	const column =
		document.regions.length === 0
			? null
			: (discoverVoidColumn(document, geometry, {
					...discovery,
					...(authoredHost === undefined ? {} : { hostRegionId: authoredHost.id }),
				}) ?? discoverVoidColumn(document, geometry, discovery));
	const listed = new Set(voidRecord.cuts);
	// "Met" means the authored span still reaches the target's band as well as
	// its contour: a listed target the span no longer reaches cuts no material.
	const reaches = (target: VoidColumnTarget) =>
		worldSpan[0] < target.top && worldSpan[1] > target.bottom;
	const targets: VoidTargetReading[] = [];
	for (const target of column?.targets ?? []) {
		const isListed = listed.has(target.regionId);
		if (!isListed && !reaches(target)) continue;
		targets.push({ target, listed: isListed, met: reaches(target) });
	}
	const discovered = new Set(targets.map(({ target }) => target.regionId));
	for (const regionId of voidRecord.cuts) {
		if (discovered.has(regionId)) continue;
		const region = document.regions.find((candidate) => candidate.id === regionId);
		targets.push({
			target: {
				regionId,
				levelId: region?.levelId ?? voidRecord.levelId,
				name: region?.name ?? regionId,
				top: worldSpan[1],
				bottom: worldSpan[0],
			},
			listed: true,
			met: false,
		});
	}
	return {
		voidRecord,
		column,
		targets,
		obstructions: column?.obstructions ?? [],
		width: voidRecord.contour.width,
		depth: voidRecord.contour.depth,
		rotationDegrees: (voidRecord.contour.rotation * 180) / Math.PI,
		worldBottom: worldSpan[0],
		worldTop: worldSpan[1],
	};
}

/** One edit through the void planner set and the one acceptance path. */
export async function commitVoidEdit(input: {
	readonly services: StageAdapterServices;
	readonly kind: string;
	readonly voidId: string;
	readonly levelId: string;
	readonly payload: Readonly<Record<string, unknown>>;
}): Promise<StageCardActionOutcome> {
	const { services, kind, voidId, levelId, payload } = input;
	const snapshot = services.stage.snapshot();
	const outcome = await services.authoring.accept(
		voidEditIntent({
			kind,
			voidId,
			levelId,
			payload,
			operationId: globalThis.crypto.randomUUID(),
			projectId: snapshot.acceptedRevision.projectId,
			revisionId: services.authoring.acceptedRevision().revisionId,
			contentRevision: snapshot.domain.unitRevisions.layout,
		}),
	);
	if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message };
	services.stage.notifySurfaceChange();
	return outcome.kind === 'no-op'
		? { kind: 'no-op', message: 'Nothing changed.' }
		: { kind: 'accepted' };
}

/** The Card's edit helpers, so the component owns only its field drafts. */
export function voidEdits(services: StageAdapterServices, document: LayoutDocumentWallFirst) {
	const levelOf = (voidId: string) =>
		document.voids.find(({ id }) => id === voidId)?.levelId ?? null;
	return {
		async name(voidId: string, name: string | null): Promise<StageCardActionOutcome> {
			const levelId = levelOf(voidId);
			if (levelId === null) return { kind: 'refused', message: 'That opening is gone.' };
			return commitVoidEdit({
				services,
				kind: LAYOUT_VOID_NAME_KIND,
				voidId,
				levelId,
				payload: { name },
			});
		},
		async size(voidId: string, width: number, depth: number): Promise<StageCardActionOutcome> {
			const levelId = levelOf(voidId);
			if (levelId === null) return { kind: 'refused', message: 'That opening is gone.' };
			return commitVoidEdit({
				services,
				kind: LAYOUT_VOID_SIZE_KIND,
				voidId,
				levelId,
				payload: { width, depth },
			});
		},
		async rotation(voidId: string, degrees: number): Promise<StageCardActionOutcome> {
			const levelId = levelOf(voidId);
			if (levelId === null) return { kind: 'refused', message: 'That opening is gone.' };
			return commitVoidEdit({
				services,
				kind: LAYOUT_VOID_ROTATE_KIND,
				voidId,
				levelId,
				payload: { rotation: (degrees * Math.PI) / 180 },
			});
		},
		async span(voidId: string, bottom: number, top: number): Promise<StageCardActionOutcome> {
			const levelId = levelOf(voidId);
			if (levelId === null) return { kind: 'refused', message: 'That opening is gone.' };
			return commitVoidEdit({
				services,
				kind: LAYOUT_VOID_SPAN_KIND,
				voidId,
				levelId,
				payload: { bottom, top },
			});
		},
		async cuts(voidId: string, cuts: readonly string[]): Promise<StageCardActionOutcome> {
			const levelId = levelOf(voidId);
			if (levelId === null) return { kind: 'refused', message: 'That opening is gone.' };
			return commitVoidEdit({
				services,
				kind: LAYOUT_VOID_CUTS_KIND,
				voidId,
				levelId,
				payload: { cuts: [...cuts] },
			});
		},
		async move(voidId: string, deltaX: number, deltaZ: number): Promise<StageCardActionOutcome> {
			const levelId = levelOf(voidId);
			if (levelId === null) return { kind: 'refused', message: 'That opening is gone.' };
			return commitVoidEdit({
				services,
				kind: LAYOUT_VOID_MOVE_KIND,
				voidId,
				levelId,
				payload: { deltaX, deltaZ },
			});
		},
	};
}

export function layoutVoidCardActions(input: {
	readonly services: StageAdapterServices;
	readonly voidId: string;
}): readonly StageCardAction[] {
	const { services, voidId } = input;
	const document = stageLayout(services.stage.snapshot());
	const voidRecord = document.voids.find(({ id }) => id === voidId);
	if (voidRecord === undefined) return [];
	return [
		{
			id: 'layout-void-delete',
			label: 'Delete opening',
			destructive: true,
			detail:
				'Removes this opening in one undo step. Every carrier it cuts returns to its exact uncut material.',
			run: async (): Promise<StageCardActionOutcome> => {
				const snapshot = services.stage.snapshot();
				const current = stageLayout(snapshot).voids.find(({ id }) => id === voidId);
				if (current === undefined)
					return { kind: 'no-op', message: 'The opening was already gone.' };
				const outcome = await services.authoring.accept(
					voidEditIntent({
						kind: LAYOUT_VOID_REMOVE_KIND,
						voidId,
						levelId: current.levelId,
						payload: { voidId },
						operationId: globalThis.crypto.randomUUID(),
						projectId: snapshot.acceptedRevision.projectId,
						revisionId: services.authoring.acceptedRevision().revisionId,
						contentRevision: stageUnitRevision(snapshot, 'layout'),
					}),
				);
				if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message };
				services.stage.notifySurfaceChange();
				return outcome.kind === 'no-op'
					? { kind: 'no-op', message: 'The opening was already gone.' }
					: { kind: 'accepted' };
			},
		},
	];
}
