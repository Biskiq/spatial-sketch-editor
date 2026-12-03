/**
 * A Level's semantic reference (ML8, §6.5/§6.8).
 *
 * A Level Card's own subject and an Index heading both select the Level itself,
 * so the reference is the one layout subject encoding, with no plan geometry.
 * The Level owns no plane and no revision of its own, so the exact revision is
 * empty: nothing compares a Level's content, and every reader takes the
 * subject's id.
 */
import type { SemanticReference } from '@portfolio/project-model/references';

import { layoutSubjectReference } from './precision';

export function levelSelectionReference(levelId: string): SemanticReference {
	return layoutSubjectReference({ kind: 'level', id: levelId, levelId, contentRevision: '' });
}
