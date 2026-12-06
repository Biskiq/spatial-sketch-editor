/**
 * SP3 · the Card actions of a floor-backed Space and of the floor that can
 * carry one (§11).
 *
 * A floor-backed Space follows its floor: it offers **Remove space**, which
 * keeps the floor, and **Duplicate**, which copies the floor and the Space as
 * one Region duplicate. It never offers a Room's overhead toggle, Add a floor
 * above or Round edits. A floor Region that no Space follows offers **Make a
 * space**. Each run is one Layout write and one Undo.
 */
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
import { floorRegionLabel, spaceFollowingRegion } from '@portfolio/layout-core/room';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import {
	stageLayout,
	stageSubjectLevelId,
	stageUnitRevision,
	type StageAdapterServices,
	type StageCardAction,
	type StageCardActionOutcome,
} from '$lib/authoring/stage/stage-adapter-host';
import { floorSpaceIdFromCapture, spaceMakeIntent } from './floor-space-planners';
import { LAYOUT_SPACE_REMOVE_KIND, buildLayoutIntent, layoutSubjectReference } from './precision';
import { regionDuplicateIntent, regionIdFromCapture } from './region-planners';

/**
 * Select a Space a gesture just created and ready its name field, as SP2 does
 * for an open Space. The selection carries the Space's `room-floor`
 * representation, as a Plan pick does, so the Card's writer reads the Space at
 * once rather than after a reselect.
 */
export function selectCreatedSpace(
	services: StageAdapterServices,
	roomId: string,
	levelId: string,
): void {
	const snapshot = services.stage.snapshot();
	const reference = layoutSubjectReference({
		kind: 'room',
		id: roomId,
		contentRevision: stageUnitRevision(snapshot, 'layout'),
		levelId,
	});
	const generationId = snapshot.compileGeneration;
	const representation = {
		sourceId: roomId,
		sourceKind: 'room-floor',
		generationId,
		stream: 'projected',
		subRef: null,
	} as const;
	services.stage.closeTask();
	if (
		services.stage.setSelection({ ordered: [{ reference, representation }], primary: reference })
			.kind === 'selected'
	) {
		services.openSpaceCreated?.(reference);
	}
}

function refusedOr(
	outcome: { readonly kind: string; readonly message?: string },
	noOp: string,
): StageCardActionOutcome {
	if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message ?? noOp };
	return outcome.kind === 'no-op' ? { kind: 'no-op', message: noOp } : { kind: 'accepted' };
}

/** The plan width of a footprint, so a copy lands clear of its source. */
function footprintWidth(points: readonly (readonly [number, number])[]): number {
	const xs = points.map(([x]) => x);
	return xs.length === 0 ? 0 : Math.max(...xs) - Math.min(...xs);
}

/** The actions of a floor-backed Space's Card; `lift` is the shared Room reading. */
export function floorSpaceCardActions(input: {
	readonly services: StageAdapterServices;
	readonly document: LayoutDocumentWallFirst;
	readonly roomId: string;
	readonly lift: StageCardAction | null;
}): readonly StageCardAction[] {
	const { services, document, roomId, lift } = input;
	const room = document.rooms.find((entry) => entry.id === roomId);
	const region = document.regions.find((entry) => entry.id === room?.floorRegionId);
	if (room === undefined || region === undefined) return [];
	const removeSpace: StageCardAction = {
		id: 'layout-space-remove',
		label: 'Remove space',
		detail: `Keeps the floor · ${room.name} stops being a space. Objects keep their place and lose the association.`,
		destructive: true,
		run: async () => {
			const snapshot = services.stage.snapshot();
			const contentRevision = stageUnitRevision(snapshot, 'layout');
			const levelId = stageSubjectLevelId(snapshot, 'room', roomId);
			const outcome = await services.authoring.accept(
				buildLayoutIntent({
					kind: LAYOUT_SPACE_REMOVE_KIND,
					operationId: globalThis.crypto.randomUUID(),
					projectId: snapshot.acceptedRevision.projectId,
					revisionId: services.authoring.acceptedRevision().revisionId,
					contentRevision,
					levelId,
					targets: [layoutSubjectReference({ kind: 'room', id: roomId, contentRevision, levelId })],
					payload: { roomId },
				}),
			);
			services.stage.notifySurfaceChange();
			return refusedOr(outcome, 'The Space was already gone.');
		},
	};
	const duplicate: StageCardAction = {
		id: 'layout-room-duplicate',
		label: 'Duplicate',
		group: 'secondary',
		detail: `Copies ${room.name} with its floor beside the original.`,
		run: async () => {
			const capture = mintLayoutIdCapture();
			const snapshot = services.stage.snapshot();
			const layout = stageLayout(snapshot);
			const source = layout.regions.find((entry) => entry.id === region.id);
			if (source === undefined) {
				return { kind: 'refused', message: `${floorRegionLabel(region, room)} no longer exists.` };
			}
			const levelId = stageSubjectLevelId(snapshot, 'region', region.id);
			const outcome = await services.authoring.accept(
				regionDuplicateIntent({
					regionId: regionIdFromCapture(layout, capture),
					sourceRegionId: region.id,
					delta: [Number((footprintWidth(source.footprint.points) + 1).toFixed(3)), 0],
					capture,
					operationId: globalThis.crypto.randomUUID(),
					projectId: snapshot.acceptedRevision.projectId,
					revisionId: services.authoring.acceptedRevision().revisionId,
					contentRevision: stageUnitRevision(snapshot, 'layout'),
					levelId,
				}),
			);
			if (outcome.kind === 'installed') {
				selectCreatedSpace(services, floorSpaceIdFromCapture(capture), levelId);
			}
			services.stage.notifySurfaceChange();
			return refusedOr(outcome, 'The copy was already made.');
		},
	};
	return [...(lift === null ? [] : [lift]), duplicate, removeSpace];
}

/** "Make a space" on a floor Region's Card, offered only while no Space follows it. */
export function makeSpaceAction(
	services: StageAdapterServices,
	document: LayoutDocumentWallFirst,
	regionId: string,
): StageCardAction | null {
	const region = document.regions.find((entry) => entry.id === regionId);
	if (region?.role !== 'floor' || spaceFollowingRegion(document, regionId) !== undefined) {
		return null;
	}
	return {
		id: 'layout-region-make-space',
		label: 'Make a space',
		detail: 'Names this floor as a space you can select, list and finish. The floor stays.',
		run: async () => {
			const capture = mintLayoutIdCapture();
			const snapshot = services.stage.snapshot();
			const contentRevision = stageUnitRevision(snapshot, 'layout');
			const levelId = stageSubjectLevelId(snapshot, 'region', regionId);
			const roomId = floorSpaceIdFromCapture(capture);
			const outcome = await services.authoring.accept(
				spaceMakeIntent({
					regionId,
					roomId,
					capture,
					operationId: globalThis.crypto.randomUUID(),
					projectId: snapshot.acceptedRevision.projectId,
					revisionId: services.authoring.acceptedRevision().revisionId,
					contentRevision,
					levelId,
				}),
			);
			if (outcome.kind === 'installed') selectCreatedSpace(services, roomId, levelId);
			services.stage.notifySurfaceChange();
			return refusedOr(outcome, 'The floor already carries a space.');
		},
	};
}
