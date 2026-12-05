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
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import type { ChainDraft } from '$lib/authoring/adapters/layout/chain';
import { wallChainCommitIntent } from '$lib/authoring/adapters/layout/drawing-intents';
import { planInkDraft } from '$lib/authoring/adapters/layout/ink-preview';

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
					[4, 0],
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
