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
	voidContourMeetsRegion,
	type VoidColumn,
	type VoidColumnObstruction,
	type VoidColumnTarget,
} from '@portfolio/layout-core/room';
import { layoutVoidWorldSpan } from '@portfolio/layout-core/geometry';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type {
	LayoutDocumentFields,
	LayoutRegion,
	LayoutVoid,
} from '@portfolio/layout-core/wall';
import type {
	StageAdapterServices,
	StageCardAction,
	StageCardActionOutcome,
} from '$lib/authoring/stage/stage-adapter-host';
import {
	indexLabels,
	layoutRegionDisplayName,
	stageLayout,
	stageUnitRevision,
} from '$lib/authoring/stage/stage-adapter-host';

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
	/** The opening's explicit `cuts` name it. */
	readonly listed: boolean;
	/**
	 * The contour meets its footprint. This is exactly when the stage removes
	 * its material: listed targets are cut through their full thickness.
	 */
	readonly met: boolean;
	/** The authored span still reaches its band (a datum edit can break this). */
	readonly reaches: boolean;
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

/**
 * The creator-facing names in a discovered column: the Index display label of
 * each Region (its authored name, else `Region n`) and of each authored Room
 * (else `Room n`), so the proposal and the Card never show a raw id. A compiled
 * Room membrane with no authored Room keeps the discovery's Level-room name.
 */
export function voidColumnLabels(document: LayoutDocumentFields): {
	readonly region: (regionId: string) => string;
	readonly obstruction: (obstruction: VoidColumnObstruction) => string;
} {
	const regions = indexLabels(
		document.regions.map((region) => ({
			identity: region.id,
			kind: 'Region',
			name: layoutRegionDisplayName(document, region.id),
		})),
	);
	const rooms = indexLabels(
		document.rooms.map((room) => ({ identity: room.id, kind: 'Room', name: room.name ?? null })),
	);
	const region = (regionId: string) => regions.get(regionId)?.label ?? 'Region';
	return {
		region,
		obstruction: (obstruction) => {
			if (obstruction.kind === 'region') return region(obstruction.id);
			const room = rooms.get(obstruction.id)?.label;
			if (room === undefined) return obstruction.name;
			return `${room} ${obstruction.kind === 'room-floor' ? 'floor' : 'ceiling'}`;
		},
	};
}

/** The column with every target and obstruction named for the creator. */
export function labelVoidColumn(document: LayoutDocumentFields, column: VoidColumn): VoidColumn {
	const labels = voidColumnLabels(document);
	return {
		...column,
		targets: column.targets.map((target) => ({ ...target, name: labels.region(target.regionId) })),
		obstructions: column.obstructions.map((obstruction) => ({
			...obstruction,
			name: labels.obstruction(obstruction),
		})),
	};
}

export function voidCardModel(
	document: LayoutDocumentFields,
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
		ownSpan: { bottom: worldSpan[0], top: worldSpan[1] },
	};
	const found =
		document.regions.length === 0
			? null
			: (discoverVoidColumn(document, geometry, {
					...discovery,
					...(authoredHost === undefined ? {} : { hostRegionId: authoredHost.id }),
				}) ?? discoverVoidColumn(document, geometry, discovery));
	const column = found === null ? null : labelVoidColumn(document, found);
	const listed = new Set(voidRecord.cuts);
	// The span does not gate an explicit target's cut; it only qualifies which
	// unlisted carriers are worth offering and warns when a listed one is out
	// of reach, matching the Level datum warning.
	const reaches = (target: Pick<VoidColumnTarget, 'top' | 'bottom'>) =>
		worldSpan[0] < target.top && worldSpan[1] > target.bottom;
	const targets: VoidTargetReading[] = [];
	for (const target of column?.targets ?? []) {
		const isListed = listed.has(target.regionId);
		if (!isListed && !reaches(target)) continue;
		targets.push({ target, listed: isListed, met: true, reaches: reaches(target) });
	}
	const discovered = new Set(targets.map(({ target }) => target.regionId));
	for (const regionId of voidRecord.cuts) {
		if (discovered.has(regionId)) continue;
		const region = document.regions.find((candidate) => candidate.id === regionId);
		const compiled = geometry.regions.find((candidate) => candidate.regionId === regionId);
		const band = { top: compiled?.topY ?? worldSpan[1], bottom: compiled?.bottomY ?? worldSpan[0] };
		targets.push({
			target: {
				regionId,
				levelId: region?.levelId ?? voidRecord.levelId,
				name: voidColumnLabels(document).region(regionId),
				...band,
			},
			listed: true,
			met: voidContourMeetsRegion(geometry, voidRecord.contour, regionId),
			reaches: compiled !== undefined && reaches(band),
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
export function voidEdits(services: StageAdapterServices, document: LayoutDocumentFields) {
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
