/**
 * A Level's semantic reference (ML8, §6.5/§6.8).
 *
 * A Level Card's own subject and an Index heading both select the Level itself,
 * so the reference is the one layout subject encoding, with no plan geometry.
 * The Level owns no revision of its own: the reference carries the accepted
 * Layout content revision it was read from, as every layout reference does
 * (the reference schema refuses an empty one), and every reader takes the
 * subject's id.
 */
import type { SemanticReference } from '@portfolio/project-model/references';

import { stageUnitRevision, type StageReadSnapshot } from '$lib/authoring/stage/stage-adapter-host';
import { layoutSubjectReference } from './precision';

export function levelSelectionReference(
	levelId: string,
	stage: { snapshot(): StageReadSnapshot } | null,
): SemanticReference {
	return layoutSubjectReference({
		kind: 'level',
		id: levelId,
		levelId,
		// No Stage, no selection: the refusal is the caller's, not a schema error.
		contentRevision: stage === null ? 'unadmitted' : stageUnitRevision(stage.snapshot(), 'layout'),
	});
}
