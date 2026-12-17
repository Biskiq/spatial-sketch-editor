/**
 * Curved Walls, bend points and Opening marks/edits: geometry-preserving
 * gestures, identity-preserving refusals, history and Save round-trips.
 * Drives the real F4 acceptance host, the production Layout adapter and the
 * Stage facade; no DOM.
 */
import { describe, expect, it } from 'vitest';
import { eventually } from '../../../kit/index';
import {
	createEmptyWallFirstLayoutDocument,
	planCreateWallFirstOpening,
	wallFirstWallLength,
	type LayoutWall
} from '@portfolio/layout-core/wall';
import { planCreateCircularRoom } from '@portfolio/layout-core/room';
import { captureUnitSave, readUnitEnvelopeForSave } from '@portfolio/project-model/units';
import { createCardFieldsInstrument } from '$lib/authoring/adapters/layout/adapter-support';
import { inkSurface } from '$lib/authoring/adapters/layout/ink';
import {
	LAYOUT_WALL_HEIGHT_KIND,
	LAYOUT_WALL_LENGTH_KIND,
	LAYOUT_WALL_THICKNESS_KIND
} from '$lib/authoring/adapters/layout/precision';
import { curvedWallFrame, curvedWallPointAt } from '$lib/authoring/adapters/layout/precision-frames';
import { wallUnfold } from '$lib/authoring/layout/wall-unfold-store.svelte';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { stageCardActions } from '$lib/authoring/stage/stage-contributions';
import { stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import {
	ELEVATION,
	RECT,
	acceptedLayout,
	activateFirstBendPoint,
	bendWallAt,
	currentOpening,
	mount,
	planReading,
	revealWallSize,
	selectOpening,
	selectWall,
	settle,
	sizeChipReading,
	stageCss,
	stageCssWorld
} from './layout-wall-manipulation.fixtures';

const RAW_REFUSAL = /wall-chain|junction-chain|opening:|proper-crossing|_/;

function openingMarkCss(mounted: Awaited<ReturnType<typeof mount>>, id: string): [number, number] {
	const mark = mounted.facade.marks().find((candidate) => candidate.id === id);
	if (mark === undefined) throw new Error(`the fixture opening mark ${id} is missing`);
	return [mark.anchor[0] + RECT.left, mark.anchor[1] + RECT.top];
}

describe('curved Walls and bend points', () => {
	it('bends a straight Wall body and preserves the hosted Opening arc-length station', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const before = mounted.document.openings.find((opening) => opening.id === mounted.openingId)!;
		const evaluationId = mounted.facade.evaluationId()!;
		const from = stageCss(mounted.facade, [4.5, 0]);
		const to = stageCss(mounted.facade, [4.5, 0.7]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId, metaKey: true }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(
			mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-wall-bend')
		).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => {
			const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === mounted.wallId)!;
			return wall.centerline.kind === 'cubic-chain' && wall.centerline.knots.length === 1;
		});
		const accepted = acceptedLayout(mounted.facade);
		const after = accepted.openings.find((opening) => opening.id === mounted.openingId)!;
		// D3 — the Opening keeps its authored offset and width (its arc-length
		// station); bending the host moves the station through space, never along it.
		expect(after.offset).toBeCloseTo(before.offset, 9);
		expect(after.width).toBeCloseTo(before.width, 9);
		const frame = curvedWallFrame(accepted, mounted.wallId)!;
		const station = curvedWallPointAt(frame, after.offset + after.width / 2)!;
		expect(Math.abs(station.point[1])).toBeGreaterThan(0.05);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		const restored = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === mounted.wallId)!;
		expect(restored.centerline.kind).toBe('line');
	});

	it('publishes bend marks and bends a curved Wall from a meta body press in one Undo step', async () => {
		const base = createEmptyWallFirstLayoutDocument();
		base.levels[0]!.elevation = ELEVATION;
		base.junctions = [
			{ id: 'c-a', point: [0, 0] },
			{ id: 'c-b', point: [6, 0] }
		];
		base.walls = [
			{
				id: 'curved',
				levelId: 'floor',
				startJunctionId: 'c-a',
				endJunctionId: 'c-b',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: {
					kind: 'cubic-chain',
					knots: [],
					spans: [{ handleOut: [2, 3], handleIn: [4, 3] }]
				}
			} satisfies LayoutWall
		];
		const mounted = await mount({ document: base, wallId: 'curved', openingId: '' });
		settle(mounted.facade, 2);
		selectWall(mounted.facade, 'curved');
		const bendMarks = mounted.facade
			.marks()
			.filter((mark) => mark.adapterId === 'layout' && mark.role === 'edit');
		expect(bendMarks.map((mark) => mark.id)).toEqual([
			'layout-wall-start-mark',
			'layout-wall-end-mark',
			'layout-wall-span:0'
		]);
		const curved = curvedWallFrame(acceptedLayout(mounted.facade), 'curved')!;
		const from = stageCss(mounted.facade, curvedWallPointAt(curved, curved.length / 2)!.point);
		const evaluationId = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId, metaKey: true }).claimed).toBe(true);
		const to = stageCss(mounted.facade, [3, 3.4]);
		mounted.facade.pointerIntent({ phase: 'move', css: stageCss(mounted.facade, [3, 3.1]), evaluationId });
		mounted.facade.candidatePreviews();
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(
			mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-wall-bend')
		).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => {
			const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === 'curved')!;
			return wall.centerline.kind === 'cubic-chain' && wall.centerline.knots.length === 1;
		});
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		// A second press cancelled before release leaves no preview and no write.
		selectWall(mounted.facade, 'curved');
		settle(mounted.facade, 3);
		const secondCurve = curvedWallFrame(acceptedLayout(mounted.facade), 'curved')!;
		const secondFrom = stageCss(mounted.facade, curvedWallPointAt(secondCurve, secondCurve.length / 2)!.point);
		const secondId = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: secondFrom, evaluationId: secondId, metaKey: true }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId: secondId });
		mounted.facade.pointerIntent({ phase: 'cancel', css: to, evaluationId: secondId });
		expect(mounted.session.gesture()).toBeNull();
		expect(mounted.session.liveProposal()).toBeNull();
		expect(
			mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-wall-bend')
		).toBe(false);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		const restored = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === 'curved')!;
		expect(restored.centerline.kind).toBe('cubic-chain');
		if (restored.centerline.kind !== 'cubic-chain') return;
		expect(restored.centerline.knots).toHaveLength(0);
		expect(createCardFieldsInstrument(mounted.services)!.fields().some((field) => field.id === 'height')).toBe(true);
	});

	it('selects an active bend point, exposes its Card, removes it and round-trips through Save', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		const knots = () => {
			const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === mounted.wallId)!;
			return wall.centerline.kind === 'cubic-chain' ? wall.centerline.knots : [];
		};
		await bendWallAt(mounted, 4.5);
		await bendWallAt(mounted, 1.5);
		expect(knots()).toHaveLength(2);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 4);

		const firstKnot = knots()[0]!;
		const knotCss = stageCss(mounted.facade, firstKnot.point);
		const clickEvaluation = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: knotCss, evaluationId: clickEvaluation }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: knotCss, evaluationId: clickEvaluation });
		await eventually(() =>
			mounted.facade.marks().some((mark) => mark.id === `layout-wall-knot:${firstKnot.id}` && mark.label === 'Active bend point')
		);

		const subject = { sourceId: mounted.wallId, sourceKind: 'wall' as const, ref: null };
		const facts = mounted.facade.cardFacts(subject);
		expect(facts.map((fact) => fact.label)).toEqual(
			expect.arrayContaining(['Length (arc)', 'Bend points', 'Active bend point'])
		);
		expect(facts.find((fact) => fact.label === 'Bend points')?.value).toBe('2');
		const actions = stageCardActions(mounted.facade, subject);
		expect(actions.map((action) => action.id)).toEqual(
			expect.arrayContaining(['layout-wall-knot-remove', 'layout-wall-straighten', 'layout-wall-delete'])
		);
		const remove = actions.find((action) => action.id === 'layout-wall-knot-remove')!;
		expect((await remove.run()).kind).toBe('accepted');
		await eventually(() => knots().length === 1);
		expect(mounted.host.history()).toMatchObject({ depth: 4, position: 3 });

		// The accepted curved Wall round-trips through the Save envelope unchanged.
		const captured = await captureUnitSave({
			snapshot: mounted.host.coordinator().acceptedSnapshot(),
			operationId: 'c1-knot-remove-roundtrip',
			precondition: { kind: 'create-only' }
		});
		expect(captured.kind).toBe('captured');
		if (captured.kind !== 'captured') throw new Error(`Save capture refused: ${captured.message}`);
		const reloaded = await readUnitEnvelopeForSave(captured.capture.canonicalJson);
		expect(reloaded.kind).toBe('read');
		if (reloaded.kind !== 'read') throw new Error(`Save reload refused: ${reloaded.message}`);
		const readmitted = await admitSource(reloaded.envelope, {
			sessionEpoch: 'session-c1-knot-remove',
			acceptedRevision: captured.capture.acceptedRevision
		});
		expect(readmitted.kind).toBe('admitted');
		if (readmitted.kind !== 'admitted') throw new Error(`Reload admission refused: ${readmitted.kind}`);
		expect(stageEnvelope(readmitted.snapshot).units).toEqual(stageEnvelope(mounted.facade.snapshot()).units);
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(knots()).toHaveLength(2);
	});

	it('removes the active bend point with Delete or Backspace, restores it on Undo, and refuses without one', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		await bendWallAt(mounted, 4.5);
		await bendWallAt(mounted, 1.5);
		await activateFirstBendPoint(mounted);
		const knots = (instance: typeof mounted) => {
			const wall = acceptedLayout(instance.facade).walls.find((candidate) => candidate.id === instance.wallId)!;
			return wall.centerline.kind === 'cubic-chain' ? wall.centerline.knots : [];
		};
		expect(knots(mounted)).toHaveLength(2);
		const beforeBytes = mounted.facade.snapshot().canonicalJson;
		const beforeHistory = mounted.host.history();
		expect(mounted.facade.selectionKeyIntent({ kind: 'delete' })).toEqual({ claimed: true, adapterId: 'layout' });
		await eventually(() => knots(mounted).length === 1);
		expect(mounted.host.history()).toMatchObject({
			depth: beforeHistory.depth + 1,
			position: beforeHistory.position + 1
		});
		expect(mounted.facade.marks().some((mark) => mark.label === 'Active bend point')).toBe(false);
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(knots(mounted)).toHaveLength(2);
		expect(mounted.facade.snapshot().canonicalJson).toBe(beforeBytes);

		const backspace = await mount();
		settle(backspace.facade, 2);
		await bendWallAt(backspace, 4.5);
		await activateFirstBendPoint(backspace);
		expect(knots(backspace)).toHaveLength(1);
		const backspaceBytes = backspace.facade.snapshot().canonicalJson;
		const backspaceHistory = backspace.host.history();
		expect(backspace.facade.selectionKeyIntent({ kind: 'backtrack' })).toEqual({ claimed: true, adapterId: 'layout' });
		await eventually(() => knots(backspace).length === 0);
		expect(backspace.host.history()).toMatchObject({
			depth: backspaceHistory.depth + 1,
			position: backspaceHistory.position + 1
		});
		expect((await backspace.host.undo()).kind).toBe('installed');
		expect(knots(backspace)).toHaveLength(1);
		expect(backspace.facade.snapshot().canonicalJson).toBe(backspaceBytes);
	});

	it('refuses Delete on a curved Wall with no active bend point instead of deleting it', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		await bendWallAt(mounted, 4.5);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 4);
		const beforeBytes = mounted.facade.snapshot().canonicalJson;
		const beforeHistory = mounted.host.history();
		// A curved Wall claims the key and refuses without an active knot, so Delete
		// can never fall through to the Wall's destructive Card action.
		expect(mounted.facade.selectionKeyIntent({ kind: 'delete' })).toEqual({ claimed: true, adapterId: 'layout' });
		expect(mounted.facade.snapshot().canonicalJson).toBe(beforeBytes);
		expect(mounted.host.history()).toEqual(beforeHistory);
		expect(acceptedLayout(mounted.facade).walls.some((wall) => wall.id === mounted.wallId)).toBe(true);
	});

	it('leaves straight-Wall Delete and Backspace to the host command map', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 4);
		const beforeBytes = mounted.facade.snapshot().canonicalJson;
		const beforeHistory = mounted.host.history();
		expect(mounted.facade.selectionKeyIntent({ kind: 'delete' })).toEqual({ claimed: false, adapterId: null });
		expect(mounted.facade.selectionKeyIntent({ kind: 'backtrack' })).toEqual({ claimed: false, adapterId: null });
		expect(mounted.facade.snapshot().canonicalJson).toBe(beforeBytes);
		expect(mounted.host.history()).toEqual(beforeHistory);
	});

	it('straightens a curved Wall from the Card and leaves straight Walls action-free', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const subject = { sourceId: mounted.wallId, sourceKind: 'wall' as const, ref: null };
		const straightActions = stageCardActions(mounted.facade, subject).map((action) => action.id);
		expect(straightActions).toEqual(
			expect.arrayContaining(['layout-room-unroll', 'layout-wall-delete', 'layout-wall-face', 'layout-wall-split'])
		);
		expect(straightActions).not.toContain('layout-wall-straighten');

		await bendWallAt(mounted, 4.5);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 4);
		const curvedBytes = mounted.facade.snapshot().canonicalJson;
		const beforeOpening = acceptedLayout(mounted.facade).openings.find((opening) => opening.id === mounted.openingId)!;
		const actions = stageCardActions(mounted.facade, subject);
		expect(actions.map((action) => action.id)).toEqual(
			expect.arrayContaining(['layout-wall-straighten', 'layout-wall-delete'])
		);
		expect(actions.some((action) => action.id === 'layout-wall-knot-remove')).toBe(false);
		const straighten = actions.find((action) => action.id === 'layout-wall-straighten')!;
		expect((await straighten.run()).kind).toBe('accepted');
		await eventually(() => {
			const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === mounted.wallId)!;
			return wall.centerline.kind === 'line';
		});
		const afterOpening = acceptedLayout(mounted.facade).openings.find((opening) => opening.id === mounted.openingId)!;
		expect(afterOpening.offset).toBeCloseTo(beforeOpening.offset, 9);
		expect(afterOpening.width).toBeCloseTo(beforeOpening.width, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 3, position: 2 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(mounted.facade.snapshot().canonicalJson).toBe(curvedBytes);
	});

	it('retries a refused Bend release without writing, then commits a valid bend', async () => {
		const base = createEmptyWallFirstLayoutDocument();
		base.levels[0]!.elevation = ELEVATION;
		base.junctions = [
			{ id: 'bend-start', point: [0, 0] },
			{ id: 'bend-end', point: [6, 0] }
		];
		base.walls = [
			{
				id: 'bend-wall',
				levelId: 'floor',
				startJunctionId: 'bend-start',
				endJunctionId: 'bend-end',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: { kind: 'line' }
			}
		];
		const circle = planCreateCircularRoom({
			baseline: base,
			center: [3, 4.5],
			rim: [3.6, 4.5],
			capture: freshCapture(),
			levelId: base.levels[0]!.id
		});
		if (circle.kind !== 'success') throw new Error(circle.rejection.message);
		const mounted = await mount({ document: circle.document, wallId: 'bend-wall', openingId: '' });
		settle(mounted.facade, 2);
		selectWall(mounted.facade, 'bend-wall');
		const evaluationId = mounted.facade.evaluationId()!;
		const before = mounted.facade.snapshot().canonicalJson;
		const from = stageCss(mounted.facade, [3, 0]);
		const refused = stageCss(mounted.facade, [3, 4.5]);
		const clear = stageCss(mounted.facade, [3, 1]);
		const propose = (to: readonly [number, number]) => {
			expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId, metaKey: true }).claimed).toBe(true);
			mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
			expect(
				mounted.facade.candidatePreviews().some((preview) => preview.id === 'layout-candidate-wall-bend')
			).toBe(true);
			mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		};
		propose(refused);
		await eventually(() =>
			mounted.facade.candidatePreviews().some(
				(preview) =>
					preview.id === 'layout-candidate-refused-settled' &&
					preview.labels.some((label) => label.text.includes('circular Wall'))
			)
		);
		expect(mounted.facade.snapshot().canonicalJson).toBe(before);
		expect(mounted.host.history().position).toBe(0);
		propose(clear);
		await eventually(
			() => acceptedLayout(mounted.facade).walls.find((wall) => wall.id === 'bend-wall')?.centerline.kind === 'cubic-chain'
		);
		expect(mounted.host.history().position).toBe(1);
		mounted.facade.dispose();
	});

	it('removes a knot by flattening it onto the neighbour chord and restores it on Undo', async () => {
		const base = createEmptyWallFirstLayoutDocument();
		base.levels[0]!.elevation = ELEVATION;
		base.junctions = [
			{ id: 'c-a', point: [0, 0] },
			{ id: 'c-b', point: [6, 0] }
		];
		base.walls = [
			{
				id: 'curved',
				levelId: 'floor',
				startJunctionId: 'c-a',
				endJunctionId: 'c-b',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: {
					kind: 'cubic-chain',
					knots: [],
					spans: [{ handleOut: [2, 3], handleIn: [4, 3] }]
				}
			} satisfies LayoutWall
		];
		const mounted = await mount({ document: base, wallId: 'curved', openingId: '' });
		settle(mounted.facade, 2);
		selectWall(mounted.facade, 'curved');
		const curved = curvedWallFrame(acceptedLayout(mounted.facade), 'curved')!;
		const from = stageCss(mounted.facade, curvedWallPointAt(curved, curved.length / 2)!.point);
		const evaluationId = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId, metaKey: true }).claimed).toBe(true);
		const bendTo = stageCss(mounted.facade, [3, 3.4]);
		mounted.facade.pointerIntent({ phase: 'move', css: bendTo, evaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: bendTo, evaluationId });
		await eventually(() => {
			const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === 'curved')!;
			return wall.centerline.kind === 'cubic-chain' && wall.centerline.knots.length === 1;
		});
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });

		selectWall(mounted.facade, 'curved');
		settle(mounted.facade, 3);
		const bent = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === 'curved')!;
		if (bent.centerline.kind !== 'cubic-chain') throw new Error('expected a bent chain');
		const knot = bent.centerline.knots[0]!;
		const knotCss = stageCss(mounted.facade, [knot.point[0], knot.point[1]]);
		const removalEvaluation = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: knotCss, evaluationId: removalEvaluation, metaKey: true }).claimed).toBe(true);
		// Leave the chord first, then return to it: the must-leave hysteresis.
		mounted.facade.pointerIntent({ phase: 'move', css: stageCss(mounted.facade, [3, 4]), evaluationId: removalEvaluation });
		const chord = stageCss(mounted.facade, [3, 0.02]);
		mounted.facade.pointerIntent({ phase: 'move', css: chord, evaluationId: removalEvaluation });
		const removal = mounted.facade.candidatePreviews().find((candidate) => candidate.id === 'layout-candidate-wall-bend-remove');
		expect(removal).toBeDefined();
		expect(removal!.labels[0]?.text).toBeTruthy();
		mounted.facade.pointerIntent({ phase: 'up', css: chord, evaluationId: removalEvaluation });
		await eventually(() => {
			const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === 'curved')!;
			return wall.centerline.kind !== 'cubic-chain' || wall.centerline.knots.length === 0;
		});
		expect(mounted.host.history()).toMatchObject({ depth: 3, position: 2 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		const restored = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === 'curved')!;
		expect(restored.centerline.kind).toBe('cubic-chain');
		if (restored.centerline.kind !== 'cubic-chain') return;
		expect(restored.centerline.knots).toHaveLength(1);
	});

	it('plain-drags a connected curved Wall without changing its knots or Opening station', async () => {
		const base = createEmptyWallFirstLayoutDocument();
		base.levels[0]!.elevation = ELEVATION;
		base.junctions = [
			{ id: 'c-a', point: [0, 0] },
			{ id: 'c-b', point: [6, 0] },
			{ id: 'c-c', point: [6, 3] }
		];
		base.walls = [
			{
				id: 'curved',
				levelId: 'floor',
				startJunctionId: 'c-a',
				endJunctionId: 'c-b',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: { kind: 'cubic-chain', knots: [], spans: [{ handleOut: [2, 3], handleIn: [4, 3] }] }
			} satisfies LayoutWall,
			{
				id: 'neighbour',
				levelId: 'floor',
				startJunctionId: 'c-b',
				endJunctionId: 'c-c',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: { kind: 'line' }
			} satisfies LayoutWall
		];
		const opened = planCreateWallFirstOpening(
			base,
			{ wallId: 'curved', kind: 'window', offset: 1, width: 1, height: 1.2, sillHeight: 1 },
			freshCapture(),
			base.levels[0]!.id
		);
		if (opened.kind === 'rejected') throw new Error(`opening fixture refused: ${opened.rejection.message}`);
		const mounted = await mount({
			document: opened.document,
			wallId: 'curved',
			openingId: opened.changedOpeningIds[0]!
		});
		settle(mounted.facade, 2);
		await bendWallAt(mounted, 2);
		await bendWallAt(mounted, 4);
		selectWall(mounted.facade, 'curved');
		settle(mounted.facade, 6);
		const before = acceptedLayout(mounted.facade);
		const beforeWall = before.walls.find((wall) => wall.id === 'curved')!;
		const beforeKnots = beforeWall.centerline.kind === 'cubic-chain' ? beforeWall.centerline.knots.length : 0;
		const beforeOpening = before.openings.find((opening) => opening.id === mounted.openingId)!;
		const beforeFrame = curvedWallFrame(before, 'curved')!;
		const beforeNeighbour = before.walls.find((wall) => wall.id === 'neighbour')!;
		const beforeShared = before.junctions.find((junction) => junction.id === beforeNeighbour.startJunctionId)!;
		const historyBefore = mounted.host.history().depth;
		const from = stageCss(mounted.facade, curvedWallPointAt(beforeFrame, 3)!.point);
		const to = stageCss(mounted.facade, [3, 1]);
		const evaluationId = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-wall')).toBe(true);
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-wall-bend')).toBe(false);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => mounted.host.history().depth === historyBefore + 1);
		const after = acceptedLayout(mounted.facade);
		const afterWall = after.walls.find((wall) => wall.id === 'curved')!;
		const afterKnots = afterWall.centerline.kind === 'cubic-chain' ? afterWall.centerline.knots.length : 0;
		expect(afterKnots).toBe(beforeKnots);
		expect(afterKnots).toBe(2);
		expect(wallFirstWallLength(after, 'curved')!).toBeCloseTo(wallFirstWallLength(before, 'curved')!, 6);
		const afterOpening = after.openings.find((opening) => opening.id === mounted.openingId)!;
		expect(afterOpening.offset).toBeCloseTo(beforeOpening.offset, 9);
		expect(afterOpening.width).toBeCloseTo(beforeOpening.width, 9);
		const afterNeighbour = after.walls.find((wall) => wall.id === 'neighbour')!;
		const afterShared = after.junctions.find((junction) => junction.id === afterNeighbour.startJunctionId)!;
		expect(afterShared.point[0]).toBeCloseTo(beforeShared.point[0], 6);
		expect(afterShared.point[1]).not.toBeCloseTo(beforeShared.point[1], 6);
	});

	it('publishes curved arc length as a read-only size-chip reading in Plan and 3D and after Split', async () => {
		const mounted = await mount();
		await bendWallAt(mounted, 4.5);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 3);
		const frame = curvedWallFrame(acceptedLayout(mounted.facade), mounted.wallId)!;
		const chord = Math.hypot(frame.end[0] - frame.start[0], frame.end[1] - frame.start[1]);
		expect(frame.length).toBeGreaterThan(chord + 0.01);
		const expected = `Length (arc) ${frame.length.toFixed(3)} m`;
		expect(sizeChipReading(mounted)).toBe(expected);
		expect(mounted.facade.marks().some((mark) => mark.id === 'layout-wall-length')).toBe(false);

		const bytes = mounted.facade.snapshot().canonicalJson;
		const history = mounted.host.history();
		revealWallSize(mounted);
		const marks = mounted.facade.marks();
		expect(marks.some((mark) => mark.id === 'layout-wall-height' && mark.planner === LAYOUT_WALL_HEIGHT_KIND)).toBe(true);
		expect(marks.some((mark) => mark.id === 'layout-wall-thickness' && mark.planner === LAYOUT_WALL_THICKNESS_KIND)).toBe(true);
		expect(marks.some((mark) => mark.id === 'layout-wall-length')).toBe(false);
		expect(sizeChipReading(mounted)).toBe(expected);
		expect(mounted.facade.snapshot().canonicalJson).toBe(bytes);
		expect(mounted.host.history()).toEqual(history);

		mounted.facade.camera.applyIntent({ kind: 'set-reading', reading: 'plan' }, 0);
		settle(mounted.facade, 4);
		expect(mounted.facade.evaluation()?.settledReading).toBe('plan');
		expect(sizeChipReading(mounted)).toBe(expected);
		expect(mounted.facade.marks().some((mark) => mark.id === 'layout-wall-length')).toBe(false);
		expect(mounted.facade.snapshot().canonicalJson).toBe(bytes);
		expect(mounted.host.history()).toEqual(history);

		const before = acceptedLayout(mounted.facade);
		const beforeLength = curvedWallFrame(before, mounted.wallId)!.length;
		const beforeIds = new Set(before.walls.map((wall) => wall.id));
		const split = stageCardActions(mounted.facade, {
			sourceId: mounted.wallId,
			sourceKind: 'wall',
			ref: null
		}).find((action) => action.id === 'layout-wall-split')!;
		expect((await split.run()).kind).toBe('accepted');
		const after = acceptedLayout(mounted.facade);
		const created = after.walls.find((wall) => !beforeIds.has(wall.id));
		expect(created).toBeDefined();
		const startSide = curvedWallFrame(after, mounted.wallId)!.length;
		const endSide = curvedWallFrame(after, created!.id)!.length;
		expect(startSide + endSide).toBeCloseTo(beforeLength, 3);
		for (const wallId of [mounted.wallId, created!.id]) {
			selectWall(mounted.facade, wallId);
			settle(mounted.facade, 4);
			const fragment = curvedWallFrame(acceptedLayout(mounted.facade), wallId)!;
			expect(sizeChipReading(mounted)).toBe(`Length (arc) ${fragment.length.toFixed(3)} m`);
		}
	});

	it('withdraws the arc reading while its Unroll sheet is open and restores it on Put back', async () => {
		const mounted = await mount();
		await bendWallAt(mounted, 4.5);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 3);
		const expected = sizeChipReading(mounted);
		expect(expected).toBeDefined();
		const compiled = mounted.facade
			.snapshot()
			.domain.geometry.walls.find((wall) => wall.wallId === mounted.wallId)!;
		try {
			wallUnfold.enter(compiled, 0);
			mounted.facade.notifySurfaceChange();
			settle(mounted.facade, 4);
			expect(mounted.facade.marks().some((mark) => mark.id === 'layout-wall-size-chip')).toBe(false);
		} finally {
			wallUnfold.exit();
		}
		mounted.facade.notifySurfaceChange();
		settle(mounted.facade, 5);
		expect(sizeChipReading(mounted)).toBe(expected);
	});

	it('publishes Wall mark vocabulary with the size-chip disclosure and no legacy grips', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 3);
		const marks = mounted.facade.marks();
		expect(marks.map((mark) => mark.id)).toEqual(
			expect.arrayContaining(['layout-wall-size-chip', 'layout-wall-start-mark', 'layout-wall-end-mark'])
		);
		expect(marks.map((mark) => mark.id)).not.toContain('layout-wall-length');
		expect(marks.map((mark) => mark.id)).not.toContain('layout-wall-thickness');
		expect(marks.map((mark) => mark.id)).not.toContain('layout-wall-move-mark');
		expect(marks.map((mark) => mark.id)).not.toContain('layout-wall-angle');
		expect(marks.filter((mark) => mark.role === 'edit').every((mark) => mark.planner !== null)).toBe(true);
		expect(createCardFieldsInstrument(mounted.services)!.fields().some((field) => field.id === 'angle')).toBe(true);

		expect(sizeChipReading(mounted)).toBeUndefined();
		revealWallSize(mounted);
		const revealed = mounted.facade.marks();
		expect(revealed.some((mark) => mark.id === 'layout-wall-length')).toBe(true);
		expect(revealed.some((mark) => mark.id === 'layout-wall-thickness')).toBe(true);
		const length = revealed.find((mark) => mark.id === 'layout-wall-length')!;
		expect(length.planner).toBe(LAYOUT_WALL_LENGTH_KIND);
	});

	it('reads and edits a curved-host Opening station on the arc, not its chord', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		await bendWallAt(mounted, 4.5);
		planReading(mounted.facade);
		selectOpening(mounted.facade, mounted.openingId);
		settle(mounted.facade, 4);
		const opening = () => currentOpening(mounted);
		const before = opening();
		const frame = curvedWallFrame(acceptedLayout(mounted.facade), mounted.wallId)!;
		const midpoint = curvedWallPointAt(frame, before.offset + before.width / 2)!.point;
		expect(Math.abs(midpoint[1])).toBeGreaterThan(0.05);
		const position = openingMarkCss(mounted, 'layout-opening-position');
		const stationCss = stageCss(mounted.facade, midpoint);
		expect(Math.hypot(position[0] - stationCss[0], position[1] - stationCss[1])).toBeLessThan(1);
		const chordCss = stageCss(mounted.facade, [before.offset + before.width / 2, 0]);
		expect(Math.hypot(position[0] - chordCss[0], position[1] - chordCss[1])).toBeGreaterThan(5);

		mounted.facade.setDrafting({ snapSuspended: true });
		const target = curvedWallPointAt(frame, before.offset + before.width / 2 + 0.5)!.point;
		const targetCss = stageCss(mounted.facade, target);
		const dragEvaluation = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: position, evaluationId: dragEvaluation }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: targetCss, evaluationId: dragEvaluation });
		mounted.facade.pointerIntent({ phase: 'up', css: targetCss, evaluationId: dragEvaluation });
		await eventually(() => Math.abs(opening().offset - (before.offset + 0.5)) < 0.05);
		expect(opening().width).toBeCloseTo(before.width, 6);
		expect(mounted.host.history()).toMatchObject({ depth: 3, position: 2 });

		settle(mounted.facade, 4);
		const slid = opening();
		const rightEdge = openingMarkCss(mounted, 'layout-opening-width-end');
		const widened = curvedWallPointAt(frame, slid.offset + slid.width + 0.5)!.point;
		const widenedCss = stageCss(mounted.facade, widened);
		const widthEvaluation = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: rightEdge, evaluationId: widthEvaluation }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: widenedCss, evaluationId: widthEvaluation });
		mounted.facade.pointerIntent({ phase: 'up', css: widenedCss, evaluationId: widthEvaluation });
		await eventually(() => Math.abs(opening().width - (slid.width + 0.5)) < 0.05);
		expect(opening().offset).toBeCloseTo(slid.offset, 6);
		expect(mounted.host.history()).toMatchObject({ depth: 4, position: 3 });
	});

	it('places a new Opening on a curved host from the Ink pointer reading', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		await bendWallAt(mounted, 4.5);
		planReading(mounted.facade);
		const opened = mounted.facade.openContributedTask('layout-ink');
		expect(opened.kind).toBe('opened');
		inkSurface()!.controller.setReading('opening');
		const frame = curvedWallFrame(acceptedLayout(mounted.facade), mounted.wallId)!;
		const station = curvedWallPointAt(frame, 4.5)!;
		const css = stageCss(mounted.facade, station.point);
		const evaluationId = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css, evaluationId });
		await eventually(() => acceptedLayout(mounted.facade).openings.length === 2);
		const created = acceptedLayout(mounted.facade).openings.find((opening) => opening.id !== mounted.openingId)!;
		expect(created.wallId).toBe(mounted.wallId);
		expect(created.offset).toBeGreaterThan(4);
		expect(created.offset).toBeLessThan(5);
	});
});

describe('Opening marks and edits', () => {
	it('publishes cursor-only Opening resize targets and gives corners hit priority', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectOpening(mounted.facade, mounted.openingId);
		const perspective = mounted.facade.marks();
		expect(perspective.map((mark) => mark.id)).toEqual([
			'layout-opening-corner-top-left',
			'layout-opening-corner-top-right',
			'layout-opening-corner-bottom-left',
			'layout-opening-corner-bottom-right',
			'layout-opening-width-start',
			'layout-opening-width-end',
			'layout-opening-height-top',
			'layout-opening-sill-bottom',
			'layout-opening-position'
		]);
		for (const mark of perspective.slice(0, -1)) {
			expect(mark.hidden).toBe(true);
			expect(mark.resizeCursor).toBe(mark.id.includes('corner') ? 'opening-corner' : 'opening-edge');
			expect(mark.hitRadiusCss).toBe(22);
		}
		const position = perspective.at(-1)!;
		expect(position.cross).toBe(true);
		const topRight = perspective[1]!;
		expect(mounted.facade.hitMark({ css: topRight.anchor, coarse: false })?.id).toBe(topRight.id);

		mounted.facade.camera.applyIntent({ kind: 'set-reading', reading: 'plan' }, 0);
		settle(mounted.facade, 10);
		expect(mounted.facade.marks().map((mark) => mark.id)).toEqual([
			'layout-opening-width-start',
			'layout-opening-width-end',
			'layout-opening-position'
		]);
	});

	it('slides and resizes a selected Opening in 3D while the opposite edge stays fixed', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectOpening(mounted.facade, mounted.openingId);
		mounted.facade.setDrafting({ snapSuspended: true });
		const datum = mounted.facade.snapshot().domain.datumMeters;
		const eye = mounted.facade.camera.evaluation()!.eye;
		const wall = mounted.document.walls.find((entry) => entry.id === mounted.wallId)!;
		const faceZ = (Math.sign(eye[2]) || 1) * wall.thickness / 2;

		let before = currentOpening(mounted);
		let evaluationId = mounted.facade.evaluationId()!;
		let from = openingMarkCss(mounted, 'layout-opening-position');
		let to = stageCssWorld(mounted.facade, [
			before.offset + before.width / 2 + 1,
			datum + before.sillHeight + before.height / 2,
			faceZ
		]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => Math.abs(currentOpening(mounted).offset - (before.offset + 1)) < 1e-6);
		expect(currentOpening(mounted).width).toBeCloseTo(before.width, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });

		settle(mounted.facade, 3);
		selectOpening(mounted.facade, mounted.openingId);
		before = currentOpening(mounted);
		evaluationId = mounted.facade.evaluationId()!;
		from = openingMarkCss(mounted, 'layout-opening-corner-bottom-right');
		to = stageCssWorld(mounted.facade, [
			before.offset + before.width + 0.3,
			datum + before.sillHeight - 0.3,
			faceZ
		]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.candidatePreviews().some((entry) => entry.id === 'layout-candidate-opening-mark')).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => Math.abs(currentOpening(mounted).width - 1.5) < 1e-5);
		const scaled = currentOpening(mounted);
		expect(scaled.height).toBeCloseTo(1.5, 5);
		expect(scaled.offset).toBeCloseTo(before.offset, 6);
		expect(scaled.sillHeight + scaled.height).toBeCloseTo(before.sillHeight + before.height, 6);
		expect(mounted.host.history()).toMatchObject({ depth: 3, position: 2 });

		settle(mounted.facade, 3);
		selectOpening(mounted.facade, mounted.openingId);
		before = currentOpening(mounted);
		evaluationId = mounted.facade.evaluationId()!;
		from = openingMarkCss(mounted, 'layout-opening-height-top');
		to = stageCssWorld(mounted.facade, [
			before.offset + before.width / 2,
			datum + before.sillHeight + before.height + 0.3,
			faceZ
		]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => Math.abs(currentOpening(mounted).height - (before.height + 0.3)) < 1e-5);
		const topped = currentOpening(mounted);
		expect(topped.sillHeight).toBeCloseTo(before.sillHeight, 9);
		expect(topped.offset).toBeCloseTo(before.offset, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 4, position: 3 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(currentOpening(mounted)).toEqual(before);
	});

	it('resizes an Opening from either Plan edge with atomic Undo and refuses past the Wall start', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		selectOpening(mounted.facade, mounted.openingId);
		mounted.facade.setDrafting({ snapSuspended: true });
		settle(mounted.facade, 11);
		const before = currentOpening(mounted);
		const oldRight = before.offset + before.width;

		let evaluationId = mounted.facade.evaluationId()!;
		let from = openingMarkCss(mounted, 'layout-opening-width-end');
		let to = stageCss(mounted.facade, [oldRight + 0.4, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => Math.abs(currentOpening(mounted).width - (before.width + 0.4)) < 1e-6);
		expect(currentOpening(mounted).offset).toBeCloseTo(before.offset, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });

		settle(mounted.facade, 3);
		selectOpening(mounted.facade, mounted.openingId);
		const afterRight = currentOpening(mounted);
		const rightAfterRight = afterRight.offset + afterRight.width;
		evaluationId = mounted.facade.evaluationId()!;
		from = openingMarkCss(mounted, 'layout-opening-width-start');
		to = stageCss(mounted.facade, [afterRight.offset - 0.3, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.candidatePreviews().some((entry) => entry.id === 'layout-candidate-opening-mark')).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => Math.abs(currentOpening(mounted).offset - (afterRight.offset - 0.3)) < 1e-6);
		const resized = currentOpening(mounted);
		expect(resized.offset + resized.width).toBeCloseTo(rightAfterRight, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 3, position: 2 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(currentOpening(mounted)).toEqual(afterRight);
		expect((await mounted.host.redo()).kind).toBe('installed');
		expect(currentOpening(mounted)).toEqual(resized);

		settle(mounted.facade, 3);
		selectOpening(mounted.facade, mounted.openingId);
		evaluationId = mounted.facade.evaluationId()!;
		const baseline = mounted.facade.snapshot().canonicalJson;
		const history = mounted.host.history();
		const resizedBeforeRefusal = currentOpening(mounted);
		from = openingMarkCss(mounted, 'layout-opening-width-start');
		const across = stageCss(mounted.facade, [-0.5, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: across, evaluationId });
		const refused = mounted.facade.candidatePreviews().find((entry) => entry.id === 'layout-candidate-opening-mark-refused');
		expect(refused?.labels[0]?.text).toContain('start');
		mounted.facade.pointerIntent({ phase: 'up', css: across, evaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);
		expect(currentOpening(mounted)).toEqual(resizedBeforeRefusal);
		expect(mounted.host.history()).toEqual(history);
	});

	it('leaves an aperture press on a selected Wall to navigation when the Opening wins', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		settle(mounted.facade, 10);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const aperture = stageCss(mounted.facade, [1.6, 0]);
		expect(
			mounted.facade.resolvePick({ css: aperture, evaluationId, purpose: 'select', tool: null })
		).toMatchObject({ kind: 'resolved', hit: { sourceKind: 'opening', sourceId: mounted.openingId } });
		expect(mounted.facade.pointerIntent({ phase: 'down', css: aperture, evaluationId }).claimed).toBe(false);
		expect(mounted.session.gesture()).toBeNull();
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
	});

	it('refuses invalid Junction and Opening drags in human words without writing', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		const junction = mounted.document.junctions.find(
			(candidate) => candidate.id === mounted.document.walls[0]!.startJunctionId
		)!;
		const other = mounted.document.junctions.find((candidate) => candidate.id !== junction.id)!;
		const evaluationId = mounted.facade.evaluationId()!;
		const from = stageCss(mounted.facade, junction.point);
		const mark = mounted.facade.idleHoverIntent({ phase: 'move', css: from, evaluationId, coarse: false })!;
		const baseline = mounted.facade.snapshot().canonicalJson;
		expect(
			mounted.facade.pointerIntent({
				phase: 'down',
				css: from,
				evaluationId,
				handleId: mark.id,
				handleAdapterId: mark.adapterId
			}).claimed
		).toBe(true);
		const otherCss = stageCss(mounted.facade, other.point);
		mounted.facade.pointerIntent({ phase: 'move', css: otherCss, evaluationId });
		const live = mounted.facade.candidatePreviews().find((candidate) => candidate.role === 'refused');
		expect(live?.labels[0]?.text).toBeTruthy();
		expect(live!.labels[0]!.text).not.toMatch(RAW_REFUSAL);
		mounted.facade.pointerIntent({ phase: 'up', css: otherCss, evaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		const settled = mounted.facade.candidatePreviews().find((candidate) => candidate.id === 'layout-candidate-refused-settled');
		expect(settled?.labels[0]?.text).toBe(live!.labels[0]!.text);
		expect(settled!.segments.length).toBeGreaterThan(0);

		selectOpening(mounted.facade, mounted.openingId);
		mounted.facade.setDrafting({ snapSuspended: true });
		const openingBefore = currentOpening(mounted);
		const openingBaseline = mounted.facade.snapshot().canonicalJson;
		const openingEvaluationId = mounted.facade.evaluationId()!;
		const widthMark = openingMarkCss(mounted, 'layout-opening-width-end');
		const to = stageCss(mounted.facade, [40, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: widthMark, evaluationId: openingEvaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId: openingEvaluationId });
		const openingLive = mounted.facade.candidatePreviews().find((candidate) => candidate.id === 'layout-candidate-opening-mark-refused');
		expect(openingLive?.labels[0]?.text).toBeTruthy();
		expect(openingLive!.labels[0]!.text).not.toMatch(RAW_REFUSAL);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId: openingEvaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(currentOpening(mounted)).toEqual(openingBefore);
		expect(mounted.facade.snapshot().canonicalJson).toBe(openingBaseline);
		const openingSettled = mounted.facade.candidatePreviews().find((candidate) => candidate.id === 'layout-candidate-refused-settled');
		expect(openingSettled?.labels[0]?.text).toBe(openingLive!.labels[0]!.text);
		mounted.facade.pointerIntent({ phase: 'down', css: widthMark, evaluationId: openingEvaluationId });
		mounted.facade.pointerIntent({ phase: 'cancel', css: widthMark, evaluationId: openingEvaluationId });
		expect(
			mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-refused-settled')
		).toBe(false);
	});

	it('cancels Junction and Opening drags on Escape with no trace', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		const junction = mounted.document.junctions.find(
			(candidate) => candidate.id === mounted.document.walls[0]!.startJunctionId
		)!;
		const evaluationId = mounted.facade.evaluationId()!;
		const from = stageCss(mounted.facade, junction.point);
		const mark = mounted.facade.idleHoverIntent({ phase: 'move', css: from, evaluationId, coarse: false })!;
		const baseline = mounted.facade.snapshot().canonicalJson;
		expect(
			mounted.facade.pointerIntent({
				phase: 'down',
				css: from,
				evaluationId,
				handleId: mark.id,
				handleAdapterId: mark.adapterId
			}).claimed
		).toBe(true);
		const to = stageCss(mounted.facade, [junction.point[0] + 0.62, junction.point[1] + 0.77]);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-junction-hover')).toBe(true);
		expect(mounted.session.liveProposal()).not.toBeNull();
		expect(mounted.facade.gestureKeyIntent({ kind: 'cancel' }).claimed).toBe(true);
		expect(mounted.session.gesture()).toBeNull();
		expect(mounted.session.liveProposal()).toBeNull();
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });

		planReading(mounted.facade);
		selectOpening(mounted.facade, mounted.openingId);
		mounted.facade.setDrafting({ snapSuspended: true });
		settle(mounted.facade, 11);
		const openingBefore = currentOpening(mounted);
		const openingBaseline = mounted.facade.snapshot().canonicalJson;
		const openingEvaluationId = mounted.facade.evaluationId()!;
		const openingFrom = stageCss(mounted.facade, [openingBefore.offset + 0.05, 0]);
		const openingTo = stageCss(mounted.facade, [openingBefore.offset + 0.55, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: openingFrom, evaluationId: openingEvaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: openingTo, evaluationId: openingEvaluationId });
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-opening-mark')).toBe(true);
		expect(mounted.session.liveProposal()).not.toBeNull();
		expect(mounted.facade.gestureKeyIntent({ kind: 'cancel' }).claimed).toBe(true);
		expect(mounted.session.gesture()).toBeNull();
		expect(mounted.session.liveProposal()).toBeNull();
		mounted.facade.pointerIntent({ phase: 'up', css: openingTo, evaluationId: openingEvaluationId });
		expect(mounted.facade.snapshot().canonicalJson).toBe(openingBaseline);
		expect(currentOpening(mounted)).toEqual(openingBefore);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
	});

	it('ends Junction and Opening gestures without a stale commit on a reading flip', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		const junction = mounted.document.junctions.find(
			(candidate) => candidate.id === mounted.document.walls[0]!.startJunctionId
		)!;
		const evaluationId = mounted.facade.evaluationId()!;
		const from = stageCss(mounted.facade, junction.point);
		const mark = mounted.facade.idleHoverIntent({ phase: 'move', css: from, evaluationId, coarse: false })!;
		const baseline = mounted.facade.snapshot().canonicalJson;
		expect(
			mounted.facade.pointerIntent({
				phase: 'down',
				css: from,
				evaluationId,
				handleId: mark.id,
				handleAdapterId: mark.adapterId
			}).claimed
		).toBe(true);
		const to = stageCss(mounted.facade, [junction.point[0] + 0.62, junction.point[1] + 0.77]);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		mounted.facade.camera.applyIntent({ kind: 'set-reading', reading: '3d' }, 11);
		settle(mounted.facade, 20);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });

		planReading(mounted.facade);
		selectOpening(mounted.facade, mounted.openingId);
		mounted.facade.setDrafting({ snapSuspended: true });
		settle(mounted.facade, 11);
		const openingBefore = currentOpening(mounted);
		const openingBaseline = mounted.facade.snapshot().canonicalJson;
		const openingEvaluationId = mounted.facade.evaluationId()!;
		const openingFrom = stageCss(mounted.facade, [openingBefore.offset + 0.05, 0]);
		const openingTo = stageCss(mounted.facade, [openingBefore.offset + 0.55, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: openingFrom, evaluationId: openingEvaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: openingTo, evaluationId: openingEvaluationId });
		mounted.facade.camera.applyIntent({ kind: 'set-reading', reading: '3d' }, 21);
		settle(mounted.facade, 30);
		mounted.facade.pointerIntent({ phase: 'up', css: openingTo, evaluationId: openingEvaluationId });
		expect(mounted.facade.snapshot().canonicalJson).toBe(openingBaseline);
		expect(currentOpening(mounted)).toEqual(openingBefore);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
	});

	it('round-trips accepted Opening and Junction edits through the Save envelope', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		selectOpening(mounted.facade, mounted.openingId);
		mounted.facade.setDrafting({ snapSuspended: true });
		settle(mounted.facade, 11);
		const opening = currentOpening(mounted);
		const openingFrom = stageCss(mounted.facade, [opening.offset + 0.05, 0]);
		const openingTo = stageCss(mounted.facade, [opening.offset + 0.55, 0]);
		const openingEvaluationId = mounted.facade.evaluationId()!;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: openingFrom, evaluationId: openingEvaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: openingTo, evaluationId: openingEvaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: openingTo, evaluationId: openingEvaluationId });
		await eventually(() => Math.abs(currentOpening(mounted).offset - (opening.offset + 0.5)) < 1e-6);
		settle(mounted.facade, 12);

		const junction = mounted.document.junctions.find(
			(candidate) => candidate.id === mounted.document.walls[0]!.startJunctionId
		)!;
		const junctionEvaluationId = mounted.facade.evaluationId()!;
		const junctionFrom = stageCss(mounted.facade, junction.point);
		const junctionMark = mounted.facade.idleHoverIntent({
			phase: 'move',
			css: junctionFrom,
			evaluationId: junctionEvaluationId,
			coarse: false
		})!;
		expect(
			mounted.facade.pointerIntent({
				phase: 'down',
				css: junctionFrom,
				evaluationId: junctionEvaluationId,
				handleId: junctionMark.id,
				handleAdapterId: junctionMark.adapterId
			}).claimed
		).toBe(true);
		const junctionTo = stageCss(mounted.facade, [junction.point[0] + 0.62, junction.point[1] + 0.77]);
		mounted.facade.pointerIntent({ phase: 'move', css: junctionTo, evaluationId: junctionEvaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: junctionTo, evaluationId: junctionEvaluationId });
		await eventually(() => {
			const current = acceptedLayout(mounted.facade).junctions.find((candidate) => candidate.id === junction.id);
			return current?.point[0] === 0.62 && current.point[1] === 0.77;
		});
		settle(mounted.facade, 12);

		const captured = await captureUnitSave({
			snapshot: mounted.host.coordinator().acceptedSnapshot(),
			operationId: 's16-opening-junction-roundtrip',
			precondition: { kind: 'create-only' }
		});
		expect(captured.kind).toBe('captured');
		if (captured.kind !== 'captured') throw new Error(`Save capture refused: ${captured.message}`);
		const reloaded = await readUnitEnvelopeForSave(captured.capture.canonicalJson);
		expect(reloaded.kind).toBe('read');
		if (reloaded.kind !== 'read') throw new Error(`Save reload refused: ${reloaded.message}`);
		const readmitted = await admitSource(reloaded.envelope, {
			sessionEpoch: 'session-s16-save-reload',
			acceptedRevision: captured.capture.acceptedRevision
		});
		expect(readmitted.kind).toBe('admitted');
		if (readmitted.kind !== 'admitted') throw new Error(`Reload admission refused: ${readmitted.kind}`);
		expect(readmitted.snapshot.canonicalJson).toBe(captured.capture.canonicalJson);
		expect(stageEnvelope(readmitted.snapshot).units).toEqual(stageEnvelope(mounted.facade.snapshot()).units);
	});
});
