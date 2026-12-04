/**
 * ML8: a Layout selection is qualified by its subject's own Level.
 *
 * A Wall, Room or Region on an upper storey resolves only against that storey;
 * stamping the first authored Level made every upper-storey pick a refusal.
 */
import { describe, expect, it } from 'vitest';
import { compileLayoutDocumentFreshly } from '@portfolio/layout-core/geometry';
import { planAddFloorAbove } from '@portfolio/layout-core/level';
import { resolveReference } from '@portfolio/project-model/references';
import { layoutSelectionReference } from '$lib/authoring/stage/layout-selection-reference';
import { bootProject } from '../../../kit';
import { storey } from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

describe('ML8 Layout selection Level qualification', () => {
	it('resolves upper-storey subjects on their own Level', async () => {
		const ground = storey('ground', 0, 3);
		const raised = planAddFloorAbove(
			ground,
			compileLayoutDocumentFreshly(ground).geometry,
			{ roomId: ground.rooms[0]!.id },
			captureFor('ml8-selection-level'),
		);
		if (raised.kind !== 'planned') throw new Error(raised.message);
		const { snapshot } = await bootProject({ id: 'ml8-selection-level', layout: raised.document });
		const upperWall = raised.document.walls.find((wall) => wall.levelId === raised.levelId)!;
		const groundWall = raised.document.walls.find((wall) => wall.levelId === 'ground')!;
		const cases = [
			{ kind: 'wall', id: upperWall.id, levelId: raised.levelId },
			{ kind: 'room-floor', id: raised.floorAbove!.roomId, levelId: raised.levelId },
			{ kind: 'wall', id: groundWall.id, levelId: 'ground' },
		] as const;
		for (const { kind, id, levelId } of cases) {
			const reference = layoutSelectionReference(
				{ sourceKind: kind, sourceId: id, generationId: snapshot.compileGeneration, stream: 'projected', subRef: null },
				snapshot,
			);
			expect(reference.location).toMatchObject({ kind: 'layout-location', levelId });
			expect(resolveReference(reference, snapshot.domain.references).kind).toBe('resolved');
		}
	});
});
