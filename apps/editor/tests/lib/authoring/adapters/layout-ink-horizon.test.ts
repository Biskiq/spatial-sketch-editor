/**
 * ML11b — Ink draws a Wall at the working horizon.
 *
 * The Stage's height sheet is the base; when the creator has not named a height,
 * the draft inherits the next Level's headroom. This suite drives the same pure
 * `planInkDraft` preview the mounted Stage uses, so it pins the wire between the
 * horizon sheet and the committed Wall without a WebGL boot.
 */
import { describe, expect, it } from 'vitest';
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import type { PlannerRequest } from '@portfolio/project-model/f4';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import type { ChainDraft } from '$lib/authoring/adapters/layout/chain';
import {
	LAYOUT_WALL_CHAIN_COMMIT_KIND,
	createDrawingPlanners,
} from '$lib/authoring/adapters/layout/drawing-planners';
import { wallChainCommitIntent } from '$lib/authoring/adapters/layout/drawing-intents';
import { planInkDraft } from '$lib/authoring/adapters/layout/ink-preview';
import {
	admitUnitProject,
	createUnitProject,
	unitRevision,
} from '../__fixtures__/unit-envelope-fixtures';

const PROJECT_ID = 'project-ml11b-horizon-replay';

function draft(): ChainDraft {
	return {
		points: [
			{ point: [0, 0], target: { kind: 'free' } },
			{ point: [4, 0], target: { kind: 'free' } },
		],
		closed: false,
	};
}

describe('ML11b Ink horizon', () => {
	it('creates the Wall at the sheet base with the next-Level headroom', () => {
		const document = createEmptyWallFirstLayoutDocument();
		const preview = planInkDraft(
			document,
			draft(),
			null,
			'floor',
			{ thickness: null, height: null },
			{ baseOffset: 2.6, maxHeight: 2.4 },
		);
		expect(preview.kind).toBe('planned');
		if (preview.kind !== 'planned') return;
		const created = preview.document.walls.find((entry) =>
			preview.createdWallIds.includes(entry.id),
		)!;
		expect(created.baseOffset).toBe(2.6);
		expect(created.height).toBe(2.4);
	});

	it('replays the working horizon through the commit intent', () => {
		const intent = wallChainCommitIntent({
			payload: {
				points: [
					[0, 0],
					[0, 4],
				],
				close: false,
				junctionSnaps: [],
				hostSnaps: [],
				thickness: null,
				height: null,
				baseOffset: 2.6,
				maxHeight: 2.4,
			},
			capture: mintLayoutIdCapture(),
			operationId: '00000000-0000-4000-8000-000000000001',
			projectId: 'project',
			revisionId: 'revision',
			contentRevision: 'revision',
			levelId: 'floor',
		});
		expect(intent.payload).toMatchObject({ baseOffset: 2.6, maxHeight: 2.4 });
	});

	it('lets an explicit remembered height outrank the headroom', () => {
		const document = createEmptyWallFirstLayoutDocument();
		const preview = planInkDraft(
			document,
			draft(),
			null,
			'floor',
			{ thickness: null, height: 4 },
			{ baseOffset: 1.2, maxHeight: 2.4 },
		);
		expect(preview.kind).toBe('planned');
		if (preview.kind !== 'planned') return;
		const created = preview.document.walls.find((entry) =>
			preview.createdWallIds.includes(entry.id),
		)!;
		expect(created.baseOffset).toBe(1.2);
		expect(created.height).toBe(4);
	});
});

describe('ML11b chain commit replay', () => {
	async function fixture() {
		const empty = createEmptyWallFirstLayoutDocument();
		const seeded = planWallChain({
			baseline: empty,
			levelId: 'floor',
			capture: mintLayoutIdCapture(),
			points: [
				[0, 0],
				[4, 0],
			],
			close: false,
			height: 4,
		});
		if (seeded.kind !== 'success') throw new Error('the 4 m fixture Wall was refused');
		const project = await createUnitProject({
			id: PROJECT_ID,
			name: 'ML11b horizon replay',
			layout: seeded.document,
		});
		const admitted = await admitUnitProject(project, unitRevision(PROJECT_ID));
		if (admitted.kind !== 'admitted') throw new Error(admitted.message);
		return {
			snapshot: admitted.snapshot,
			source: admitted.envelope,
			junctionId: seeded.createdJunctionIds[0]!,
			seededWallId: seeded.createdWallIds[0]!,
		};
	}

	async function intended(baseOffset: number | undefined) {
		const { snapshot, source, junctionId, seededWallId } = await fixture();
		const intent = wallChainCommitIntent({
			payload: {
				points: [
					[0, 0],
					[0, 4],
				],
				close: false,
				junctionSnaps: [{ pointIndex: 0, junctionId }],
				hostSnaps: [],
				thickness: null,
				height: null,
				...(baseOffset === undefined ? {} : { baseOffset }),
			},
			capture: mintLayoutIdCapture(),
			operationId: '00000000-0000-4000-8000-000000000011',
			projectId: PROJECT_ID,
			revisionId: 'revision-1',
			contentRevision: source.units.layout.header.contentRevision,
			levelId: 'floor',
		});
		const request: PlannerRequest<ProjectEnvelope> = {
			snapshot: {
				acceptedRevision: snapshot.acceptedRevision,
				sourceContentId: snapshot.sourceContentId,
				sourceKind: snapshot.sourceKind,
				sourceVersion: snapshot.sourceVersion,
				domain: {
					identity: {
						acceptedRevision: snapshot.acceptedRevision,
						sourceContentId: snapshot.sourceContentId,
					},
					source,
				},
			},
			intent,
			capturedInputs: intent.capturedInputs,
			allocatedIds: intent.allocatedIds,
		};
		const planner = createDrawingPlanners().find(
			(entry) => entry.kind === LAYOUT_WALL_CHAIN_COMMIT_KIND,
		)!;
		return { planner, request, seededWallId };
	}

	it('keeps a pre-ML11b payload on the historical 3 m default', async () => {
		const planned = await intended(undefined);
		const outcome = await planned.planner.prepare(planned.request);
		if (outcome.kind !== 'prepared') throw new Error(`${outcome.code}: ${outcome.message}`);
		const created = outcome.candidate.source.units.layout.data.walls.find(
			(wall) => wall.id !== planned.seededWallId,
		)!;
		expect(created.height).toBe(3);
		expect('baseOffset' in created).toBe(false);
	});

	it('treats an explicit zero base as the horizon-aware format', async () => {
		const planned = await intended(0);
		const outcome = await planned.planner.prepare(planned.request);
		if (outcome.kind !== 'prepared') throw new Error(`${outcome.code}: ${outcome.message}`);
		const created = outcome.candidate.source.units.layout.data.walls.find(
			(wall) => wall.id !== planned.seededWallId,
		)!;
		expect(created.height).toBe(4);
		expect('baseOffset' in created).toBe(false);
	});
});
