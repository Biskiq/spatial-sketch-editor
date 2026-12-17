/**
 * Upper-Level authoring and Plan isolation.
 *
 * - A creation intent that captured an upper working Level plans on that Level's
 *   projection and splices back: new records carry that Level, every other
 *   storey is byte-identical.
 * - An edit captures its subject's own Level, so a Ground Wall edited while
 *   Level 1 is the working horizon is planned on Ground.
 * - Scene bodies and subordinate linework obey the active vertical reading.
 */
import { describe, expect, it } from 'vitest';
import { compileLayoutDocumentFreshly } from '@portfolio/layout-core/geometry';
import { planAddFloorAbove } from '@portfolio/layout-core/level';
import {
	planBodyInReading,
	planBodyReading,
	type PlanEvaluation
} from '@portfolio/layout-core/world';
import type { LayoutDocument } from '@portfolio/layout-core/wall';
import type { PlannerRequest } from '@portfolio/project-model/f4';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { resolveReference } from '@portfolio/project-model/references';
import { levelSelectionReference } from '$lib/authoring/adapters/layout/level-reference';
import { layoutSelectionReference } from '$lib/authoring/stage/layout-selection-reference';
import {
	createDrawingPlanners,
	wallChainCommitIntent,
	wallDeleteIntent
} from '$lib/authoring/adapters/layout/drawing-planners';
import { createLayoutPlanners } from '$lib/authoring/adapters/layout/precision-planners';
import { layoutSubjectReference } from '$lib/authoring/adapters/layout/instrument';
import {
	buildLayoutIntent,
	LAYOUT_WALL_HEIGHT_KIND
} from '$lib/authoring/adapters/layout/precision';
import {
	layoutLevelWorkingSet,
	layoutOwnerLevel,
	layoutWorkingLevelId,
	planOnLevel
} from '$lib/authoring/stage/layout-level-ownership';
import {
	planSceneFootprintInReading,
	type PlanSceneFootprint
} from '$lib/authoring/scene/plan-scene-footprint';
import { pickPlanSceneSubject } from '$lib/authoring/scene/plan-scene-hit';
import { withoutCoincidentSegments } from '$lib/authoring/stage/paper-coincident';
import { roomLabelFacts } from '$lib/authoring/stage/room-labels';
import { bootProject } from '../../../kit';
import { storey } from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

async function stacked(id: string) {
	const ground = storey('ground', 0, 3);
	const raised = planAddFloorAbove(
		ground,
		compileLayoutDocumentFreshly(ground).geometry,
		{ roomId: ground.rooms[0]!.id },
		captureFor(`${id}-raise`)
	);
	if (raised.kind !== 'planned') throw new Error(raised.message);
	const { project, snapshot } = await bootProject({
		id,
		layout: raised.document
	});
	const request = (
		intent: PlannerRequest<ProjectEnvelope>['intent']
	): PlannerRequest<ProjectEnvelope> =>
		({
			snapshot: {
				...snapshot,
				domain: { ...snapshot.domain, source: project }
			},
			intent,
			capturedInputs: intent.capturedInputs,
			allocatedIds: intent.allocatedIds
		}) as unknown as PlannerRequest<ProjectEnvelope>;
	return {
		document: raised.document as LayoutDocument,
		upper: raised.levelId,
		snapshot,
		request
	};
}

const planner = (kind: string) => createDrawingPlanners().find((entry) => entry.kind === kind)!;
const layoutOf = (outcome: ReturnType<ReturnType<typeof planner>['prepare']>) => {
	if (outcome.kind !== 'prepared') throw new Error(`not prepared: ${JSON.stringify(outcome)}`);
	return outcome.candidate.source.units.layout.data as LayoutDocument;
};
const onLevel = (document: LayoutDocument, levelId: string) =>
	layoutLevelWorkingSet(document, levelId);

describe('upper-Level authoring', () => {
	it('commits a Wall chain drawn on the upper working Level to that Level', async () => {
		const { document, upper, snapshot, request } = await stacked('ml8-upper-chain');
		const intent = wallChainCommitIntent({
			payload: {
				points: [
					[20, 0],
					[24, 0]
				],
				close: false,
				junctionSnaps: [],
				hostSnaps: [],
				thickness: 0.2,
				height: 2.8
			},
			capture: captureFor('ml8-upper-chain'),
			operationId: 'op-upper-chain',
			projectId: snapshot.acceptedRevision.projectId,
			revisionId: snapshot.acceptedRevision.revisionId,
			contentRevision: snapshot.domain.unitRevisions.layout,
			levelId: upper
		});
		const after = layoutOf(planner(intent.kind).prepare(request(intent)));
		const created = after.walls.filter((wall) => !document.walls.some(({ id }) => id === wall.id));
		expect(created.length).toBe(1);
		expect(created[0]!.levelId).toBe(upper);
		expect(onLevel(after, 'ground')).toEqual(onLevel(document, 'ground'));
		expect(after.levels).toEqual(document.levels);
	});

	it('edits a Ground Wall on Ground, whatever Level is working', async () => {
		const { document, upper, snapshot, request } = await stacked('ml8-ground-edit');
		const groundWall = document.walls.find((wall) => wall.levelId === 'ground')!;
		expect(layoutOwnerLevel(document, 'wall', groundWall.id)).toBe('ground');
		const base = {
			wallId: groundWall.id,
			capture: captureFor('ml8-ground-edit'),
			operationId: 'op-ground-edit',
			projectId: snapshot.acceptedRevision.projectId,
			revisionId: snapshot.acceptedRevision.revisionId,
			contentRevision: snapshot.domain.unitRevisions.layout
		};
		const owner = wallDeleteIntent({ ...base, levelId: 'ground' });
		const after = layoutOf(planner(owner.kind).prepare(request(owner)));
		expect(after.walls.some((wall) => wall.id === groundWall.id)).toBe(false);
		expect(onLevel(after, upper)).toEqual(onLevel(document, upper));
		// The working Level is not the owner: that projection has no such Wall.
		const working = wallDeleteIntent({ ...base, levelId: upper });
		expect(planner(working.kind).prepare(request(working)).kind).not.toBe('prepared');
	});

	it('raises a Ground Wall above the upper datum from its own Level', async () => {
		const { document, upper, snapshot, request } = await stacked('ml8-tall-ground');
		const groundWall = document.walls.find((wall) => wall.levelId === 'ground')!;
		const contentRevision = snapshot.domain.unitRevisions.layout;
		const intent = buildLayoutIntent({
			kind: LAYOUT_WALL_HEIGHT_KIND,
			operationId: 'op-tall-ground',
			projectId: snapshot.acceptedRevision.projectId,
			revisionId: snapshot.acceptedRevision.revisionId,
			contentRevision,
			levelId: 'ground',
			targets: [
				layoutSubjectReference({
					subject: { kind: 'wall', id: groundWall.id },
					levelId: 'ground',
					contentRevision
				})
			],
			payload: { wallId: groundWall.id, height: 5 }
		});
		const height = createLayoutPlanners().find(({ kind }) => kind === LAYOUT_WALL_HEIGHT_KIND)!;
		const after = layoutOf(height.prepare(request(intent)));
		expect(after.walls.find(({ id }) => id === groundWall.id)!.height).toBe(5);
		expect(onLevel(after, upper)).toEqual(onLevel(document, upper));
	});

	it('creates on the working horizon Level only when the source authors it', async () => {
		const { document, upper } = await stacked('ml8-working-level');
		expect(layoutWorkingLevelId(document, upper, 'ground')).toBe(upper);
		expect(layoutWorkingLevelId(document, 'level-gone', 'ground')).toBe('ground');
		expect(layoutWorkingLevelId(document, null, 'ground')).toBe('ground');
	});

	it('splices a preview planned on one Level back into the whole storey stack', async () => {
		const { document, upper } = await stacked('ml8-preview-splice');
		const planned = planOnLevel(document, upper, (baseline) => {
			expect(baseline.levels.map(({ id }) => id)).toEqual([upper]);
			return { kind: 'planned' as const, document: baseline };
		});
		expect(planned.document.levels).toEqual(document.levels);
		expect(planned.document.walls.length).toBe(document.walls.length);
	});
});

describe('Plan isolation', () => {
	it('admits Scene bodies by the active vertical reading', async () => {
		const { document, upper } = await stacked('ml8-reading');
		const compiled = compileLayoutDocumentFreshly(document).geometry;
		const upperDatum = document.levels.find(({ id }) => id === upper)!.elevation;
		const readingAt = (datum: number) =>
			planBodyReading(compiled, {
				datumMeters: datum,
				cutElevationMeters: datum + 1.2,
				depthMeters: 1.2
			} as Pick<PlanEvaluation, 'datumMeters' | 'cutElevationMeters' | 'depthMeters'>);
		const groundReading = readingAt(0);
		const upperReading = readingAt(upperDatum);
		const groundBench = { minY: 0, maxY: 0.45 };
		const upperBench = { minY: upperDatum, maxY: upperDatum + 0.45 };
		const tallCabinet = { minY: 0, maxY: upperDatum + 1 };
		expect(planBodyInReading(groundBench, groundReading)).toBe(true);
		expect(planBodyInReading(upperBench, groundReading)).toBe(false);
		expect(planBodyInReading(groundBench, upperReading)).toBe(false);
		expect(planBodyInReading(upperBench, upperReading)).toBe(true);
		// A body spanning the working datum stays present, as a tall Wall does.
		expect(planBodyInReading(tallCabinet, upperReading)).toBe(true);
		// A single-Level Plan has no reading and keeps every body.
		expect(planBodyInReading(upperBench, null)).toBe(true);

		const bounds = (id: string) =>
			id === 'upper'
				? { min: [0, upperBench.minY, 0], max: [1, upperBench.maxY, 1] }
				: id === 'ground'
					? { min: [0, groundBench.minY, 0], max: [1, groundBench.maxY, 1] }
					: null;
		const drawnOn = (reading: typeof groundReading) =>
			['ground', 'upper'].filter((entityId) =>
				planSceneFootprintInReading({ entityId }, reading, bounds)
			);
		expect(drawnOn(groundReading)).toEqual(['ground']);
		expect(drawnOn(upperReading)).toEqual(['upper']);

		// A body resting on the upper floor whose mesh dips a centimetre below the
		// datum is still on the upper storey, not the one beneath.
		const sunk = () => ({ min: [0, upperDatum - 0.01, 0], max: [1, upperDatum + 0.45, 1] });
		expect(planSceneFootprintInReading({ entityId: 'sunk' }, upperReading, sunk)).toBe(true);
		expect(planSceneFootprintInReading({ entityId: 'sunk' }, groundReading, sunk)).toBe(false);

		// A body outside the reading does not occlude a drawn one behind it.
		const square = (entityId: string, worldY: number): PlanSceneFootprint => ({
			key: entityId,
			entityId,
			kind: 'primitive',
			worldY,
			points: [
				[0, 0],
				[1, 0],
				[1, 1],
				[0, 1]
			]
		});
		const stacks = (id: string) =>
			id === 'upper' ? bounds('upper') : id === 'ground' ? bounds('ground') : null;
		const probes: number[] = [];
		const picked = pickPlanSceneSubject({
			footprints: [square('ground', 0), square('upper', upperDatum)],
			reading: groundReading,
			bounds: stacks,
			point: [0.5, 0.5],
			edgeHaloMeters: 0.01,
			datumMeters: 0,
			datumDistanceMeters: 20,
			pixelsPerMeter: 0.01,
			ray: { origin: [0.5, 20, 0.5], direction: [0, -1, 0] },
			pickScene: (ray) => {
				probes.push(ray.origin[1]!);
				const y = ray.origin[1]!;
				if (y > upperDatum + 0.45)
					return {
						kind: 'entity',
						entityId: 'upper',
						distanceMeters: y - upperDatum - 0.45,
						worldPoint: [0.5, upperDatum + 0.45, 0.5]
					} as never;
				return {
					kind: 'entity',
					entityId: 'ground',
					distanceMeters: y - 0.45,
					worldPoint: [0.5, 0.45, 0.5]
				} as never;
			},
			projectWorld: () => null,
			rayAtCss: () => null
		});
		expect(picked?.entityId).toBe('ground');
		expect(picked?.distanceMeters).toBeCloseTo(20 - 0.45, 3);
		expect(probes.length).toBe(2);

		// Room labels follow the same storey: each Plan labels only its own Rooms.
		const rooms = document.rooms.map(({ id, name }) => ({
			id,
			name: name ?? ''
		}));
		const labelled = (reading: typeof groundReading) =>
			roomLabelFacts(compiled, rooms, reading).map(({ id }) =>
				layoutOwnerLevel(document, 'room', id)
			);
		expect(labelled(groundReading)).toEqual(['ground']);
		expect(labelled(upperReading)).toEqual([upper]);
		expect(roomLabelFacts(compiled, rooms).length).toBe(2);
	});

	it('drops near-vertical subordinate linework across the direction wrap', () => {
		const kept = withoutCoincidentSegments(
			[
				[
					[3, 0],
					[3 + 1e-6, 10]
				]
			],
			[
				[
					[3, 0],
					[3 - 1e-6, 10]
				]
			]
		);
		expect(kept).toEqual([]);
	});

	it('drops subordinate linework only where current-storey ink coincides', () => {
		const kept = withoutCoincidentSegments(
			[
				[
					[0, 0],
					[10, 0]
				],
				[
					[0, 5],
					[10, 5]
				]
			],
			[
				[
					[2, 0],
					[6, 0]
				]
			]
		);
		expect(kept).toEqual([
			[
				[0, 0],
				[2, 0]
			],
			[
				[6, 0],
				[10, 0]
			],
			[
				[0, 5],
				[10, 5]
			]
		]);
	});
});

describe('Layout selection references are qualified by their Level', () => {
	it('names the Level in both its subject and its layout location', () => {
		expect(levelSelectionReference('gallery', null)).toEqual({
			version: 1,
			domain: 'layout',
			revision: { kind: 'exact', contentRevision: 'unadmitted' },
			subject: { kind: 'level', id: 'gallery' },
			instancePath: [],
			location: { kind: 'layout-location', levelId: 'gallery', structureInstancePath: [] },
			componentId: null,
			capabilityId: null,
		});
	});

	it('resolves upper-storey subjects on their own Level', async () => {
		const ground = storey('ground', 0, 3);
		const raised = planAddFloorAbove(
			ground,
			compileLayoutDocumentFreshly(ground).geometry,
			{ roomId: ground.rooms[0]!.id },
			captureFor('selection-level'),
		);
		if (raised.kind !== 'planned') throw new Error(raised.message);
		const { snapshot } = await bootProject({ id: 'selection-level', layout: raised.document });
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
