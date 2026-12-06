import {
	stageUnitRevision,
	type StageAdapterServices,
} from '$lib/authoring/stage/stage-adapter-host';
import { layoutSubjectReference } from './drawing-planners';

/** Open the new Space's Card with the same floor representation a Plan pick carries. */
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
	const representation = {
		sourceId: roomId,
		sourceKind: 'room-floor',
		generationId: snapshot.compileGeneration,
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
