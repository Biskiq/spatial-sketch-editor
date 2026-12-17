/**
 * Pointer Wall manipulation: direct gestures, snapping, targeting, gesture
 * ownership and atomic refusals. Drives the real F4 acceptance host, the
 * production Layout adapter and the Stage facade on a closed enclosure.
 */
import { describe, expect, it, vi } from 'vitest';
import { eventually } from '../../../kit/index';
import { createEmptyWallFirstLayoutDocument, planCreateWallFirstOpening } from '@portfolio/layout-core/wall';
import { createCardFieldsInstrument } from '$lib/authoring/adapters/layout/adapter-support';
import { LAYOUT_WALL_LENGTH_KIND } from '$lib/authoring/adapters/layout/precision';
import { resolveJunctionPointSnap, resolvePlanarDragSnap, snapWallDrag } from '$lib/authoring/adapters/layout/snap';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import {
	ELEVATION,
	acceptedLayout,
	currentOpening,
	fixtureDocument,
	lengthRayPress,
	mount,
	planReading,
	revealWallSize,
	selectOpening,
	selectWall,
	settle,
	stageCss,
	typedInstrument,
	wallPoints
} from './layout-wall-manipulation.fixtures';

describe('pointer Wall manipulation', () => {
	it('commits the same canonical document as a typed length in one history entry', async () => {
		const mounted = await mount();
		const typed = typedInstrument(mounted);
		typed.setFixedEndpoint('start');
		typed.edit('length', '5');
		expect(await typed.commit('length')).toEqual({ kind: 'accepted' });
		const typedLayout = acceptedLayout(mounted.facade);
		expect((await mounted.host.undo()).kind).toBe('installed');

		settle(mounted.facade, 3);
		selectWall(mounted.facade, mounted.wallId);
		expect(mounted.facade.session.task()).toBeNull();
		const evaluationId = mounted.facade.evaluationId()!;
		const rayCss = lengthRayPress(mounted);
		const lengthCss = stageCss(mounted.facade, [5, 0]);

		expect(mounted.facade.pointerIntent({ phase: 'down', css: rayCss, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: lengthCss, evaluationId });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('5.00'))).toBe(true);
		// The edited junction also reshapes the neighbour that shares it; the overlay
		// names that reach instead of leaving canonical validation as the only evidence.
		const neighbour = mounted.document.walls.find((wall) => wall.id !== mounted.wallId)!;
		expect(mounted.facade.overlays().some((marker) => marker.label.includes(`Neighbour ${neighbour.id}`))).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: lengthCss, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
			return Math.abs(points.length - 5) < 1e-6;
		});

		const pointerLayout = acceptedLayout(mounted.facade);
		const pointerPoints = wallPoints(pointerLayout, mounted.wallId);
		const typedPoints = wallPoints(typedLayout, mounted.wallId);
		expect(pointerPoints.length).toBeCloseTo(typedPoints.length, 9);
		expect(pointerPoints.start[0]).toBeCloseTo(typedPoints.start[0], 9);
		expect(pointerPoints.start[1]).toBeCloseTo(typedPoints.start[1], 9);
		expect(pointerPoints.end[0]).toBeCloseTo(typedPoints.end[0], 9);
		expect(pointerPoints.end[1]).toBeCloseTo(typedPoints.end[1], 9);
		expect(pointerLayout.walls.map((wall) => wall.id)).toEqual(typedLayout.walls.map((wall) => wall.id));
		expect(pointerLayout.openings.map((opening) => opening.id)).toEqual(
			typedLayout.openings.map((opening) => opening.id)
		);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		expect(mounted.session.gesture()).toBeNull();
	});

	it('claims a handle in Stage-local CSS when the Stage is offset in the window', async () => {
		const mounted = await mount();
		const OFFSET_RECT = { left: 352, top: 119, width: 928, height: 458, devicePixelRatio: 1 };
		expect(mounted.facade.camera.evaluate(OFFSET_RECT, 1).kind).toBe('evaluated');
		selectWall(mounted.facade, mounted.wallId);
		expect(mounted.facade.session.task()).toBeNull();
		const evaluationId = mounted.facade.evaluationId()!;
		const projected = mounted.facade.projectWorld([6, ELEVATION, 0], evaluationId);
		expect(projected.kind).toBe('projected');
		if (projected.kind !== 'projected') return;
		const endCss: [number, number] = [
			projected.css[0] - OFFSET_RECT.left,
			projected.css[1] - OFFSET_RECT.top
		];
		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(true);
		const projectedLength = mounted.facade.projectWorld([5, ELEVATION, 0], evaluationId);
		expect(projectedLength.kind).toBe('projected');
		if (projectedLength.kind !== 'projected') return;
		const lengthCss: [number, number] = [
			projectedLength.css[0] - OFFSET_RECT.left,
			projectedLength.css[1] - OFFSET_RECT.top
		];
		mounted.facade.pointerIntent({ phase: 'move', css: lengthCss, evaluationId });
		const preview = mounted.facade.overlays().find((marker) => marker.id === 'layout-wall-preview');
		expect(preview).toBeDefined();
		expect(Math.hypot(preview!.css[0] - lengthCss[0], preview!.css[1] - lengthCss[1])).toBeLessThan(2);
		mounted.facade.pointerIntent({ phase: 'cancel', css: endCss, evaluationId });
	});

	it('translates a Wall rigidly along its normal and moves every shared neighbour', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		expect(mounted.facade.session.task()).toBeNull();
		const before = wallPoints(mounted.document, mounted.wallId);
		const idsBefore = acceptedLayout(mounted.facade).walls.map((wall) => wall.id).sort();
		const evaluationId = mounted.facade.evaluationId()!;
		const middle = stageCss(mounted.facade, [2.2, 0]);
		const shifted = stageCss(mounted.facade, [2.7, 0.5]);

		expect(mounted.facade.pointerIntent({ phase: 'down', css: middle, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: shifted, evaluationId });
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-wall')).toBe(true);
		const edited = mounted.document.walls.find((wall) => wall.id === mounted.wallId)!;
		const shared = mounted.document.walls.filter(
			(wall) =>
				wall.id !== mounted.wallId &&
				[wall.startJunctionId, wall.endJunctionId].some((junctionId) =>
					[edited.startJunctionId, edited.endJunctionId].includes(junctionId)
				)
		);
		expect(shared.length).toBe(2);
		for (const neighbour of shared) {
			expect(mounted.facade.overlays().some((marker) => marker.label.includes(`Neighbour ${neighbour.id}`))).toBe(true);
		}
		mounted.facade.pointerIntent({ phase: 'up', css: shifted, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
			return Math.abs(points.start[1] - (before.start[1] + 0.5)) < 1e-5;
		});
		const after = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		expect(after.start[0]).toBeCloseTo(before.start[0], 9);
		expect(after.start[1]).toBeCloseTo(before.start[1] + 0.5, 5);
		expect(after.end[0]).toBeCloseTo(before.end[0], 9);
		expect(after.end[1]).toBeCloseTo(before.end[1] + 0.5, 5);
		expect(after.length).toBeCloseTo(before.length, 9);
		expect(acceptedLayout(mounted.facade).walls.map((wall) => wall.id).sort()).toEqual(idsBefore);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('snaps a body drag to the 0.5 m normal grid', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const middle = stageCss(mounted.facade, [2.2, 0]);
		const shifted = stageCss(mounted.facade, [2.57, 0.48]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: middle, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: shifted, evaluationId });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('+0.50 m'))).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: shifted, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
			return Math.abs(points.start[1] - 0.5) < 1e-6;
		});
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('snaps a length-ray drag to 0.5 m and commits the snapped value', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const rayCss = lengthRayPress(mounted);
		const to = stageCss(mounted.facade, [5.48, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: rayCss, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('5.50'))).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
			return Math.abs(points.length - 5.5) < 1e-6;
		});
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('changes only length when the length ray is dragged off-axis', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const rayCss = lengthRayPress(mounted);
		const to = stageCss(mounted.facade, [5, 2]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: rayCss, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('5.00'))).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
			return Math.abs(points.length - 5) < 1e-6;
		});
		const after = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		expect(after.end[1]).toBeCloseTo(0, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('frees body and length drags from the grid while Snap is suspended', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		mounted.facade.setDrafting({ snapSuspended: true });
		settle(mounted.facade, 3);
		const evaluationId = mounted.facade.evaluationId()!;
		const middle = stageCss(mounted.facade, [2.2, 0]);
		const shifted = stageCss(mounted.facade, [2.57, 0.48]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: middle, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: shifted, evaluationId });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('+0.48 m'))).toBe(true);
		mounted.facade.pointerIntent({ phase: 'cancel', css: shifted, evaluationId });

		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 4);
		const rayEvaluationId = mounted.facade.evaluationId()!;
		const rayCss = lengthRayPress(mounted);
		const to = stageCss(mounted.facade, [5.37, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: rayCss, evaluationId: rayEvaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId: rayEvaluationId });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('5.37'))).toBe(true);
		mounted.facade.pointerIntent({ phase: 'cancel', css: to, evaluationId: rayEvaluationId });
	});

	it('moves a free-standing Wall with nothing else affected', async () => {
		const document = createEmptyWallFirstLayoutDocument();
		document.levels[0]!.elevation = ELEVATION;
		document.junctions = [
			{ id: 'free-start', point: [0, 0] },
			{ id: 'free-end', point: [4, 0] }
		];
		document.walls = [
			{
				levelId: 'floor',
				id: 'free-wall',
				startJunctionId: 'free-start',
				endJunctionId: 'free-end',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: { kind: 'line' }
			}
		];
		const mounted = await mount({ document, wallId: 'free-wall', openingId: '' });
		settle(mounted.facade, 2);
		selectWall(mounted.facade, 'free-wall');
		const evaluationId = mounted.facade.evaluationId()!;
		const middle = stageCss(mounted.facade, [1.2, 0]);
		const shifted = stageCss(mounted.facade, [1.57, 0.5]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: middle, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: shifted, evaluationId });
		expect(mounted.facade.candidatePreviews().some((preview) => preview.id === 'layout-candidate-neighbours')).toBe(false);
		mounted.facade.pointerIntent({ phase: 'up', css: shifted, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), 'free-wall');
			return Math.abs(points.start[1] - 0.5) < 1e-6;
		});
		const accepted = acceptedLayout(mounted.facade);
		expect(accepted.walls).toHaveLength(1);
		expect(accepted.openings).toHaveLength(0);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('commits the winning Junction snap point exactly', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const endCss = stageCss(mounted.facade, [6, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(true);
		const to = stageCss(mounted.facade, [5.52, 0.03]);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.snap !== undefined)).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
			return Math.abs(points.end[0] - 5.5) < 1e-9;
		});
		const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		expect(points.end[0]).toBeCloseTo(5.5, 9);
		expect(points.end[1]).toBeCloseTo(0, 9);
	});

	it('moves an unselected hovered Junction on the grid in one Undo step', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		mounted.facade.setDrafting({ snapSuspended: false });
		const junctionId = mounted.document.walls[0]!.startJunctionId;
		const junction = mounted.document.junctions.find((candidate) => candidate.id === junctionId)!;
		const evaluationId = mounted.facade.evaluationId()!;
		const from = stageCss(mounted.facade, junction.point);
		const mark = mounted.facade.idleHoverIntent({ phase: 'move', css: from, evaluationId, coarse: false });
		expect(mark).toMatchObject({ id: 'layout-junction-hover', adapterId: 'layout', role: 'edit' });
		expect(mounted.facade.marks().some((candidate) => candidate.id === 'layout-junction-hover')).toBe(true);
		const selectionBefore = mounted.facade.selectionState();
		const to = stageCss(mounted.facade, [junction.point[0] + 0.52, junction.point[1] + 0.98]);
		expect(
			mounted.facade.pointerIntent({
				phase: 'down',
				css: from,
				evaluationId,
				handleId: mark!.id,
				handleAdapterId: mark!.adapterId
			}).claimed
		).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(
			mounted.facade.candidatePreviews().find((candidate) => candidate.id === 'layout-candidate-junction-hover')?.snap
		).toMatchObject({ name: 'Grid' });
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => {
			const current = acceptedLayout(mounted.facade).junctions.find((candidate) => candidate.id === junctionId);
			return current?.point[0] === 0.5 && current.point[1] === 1;
		});
		expect(mounted.facade.selectionState()).toEqual(selectionBefore);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(acceptedLayout(mounted.facade).junctions.find((candidate) => candidate.id === junctionId)?.point).toEqual(
			junction.point
		);
	});

	it('gives a selected Opening left edge priority over an overlapping idle Junction', async () => {
		const base = fixtureDocument();
		base.document.openings[0]!.offset = 0;
		const mounted = await mount(base);
		planReading(mounted.facade);
		mounted.facade.setDrafting({ snapSuspended: true });
		settle(mounted.facade, 11);
		selectOpening(mounted.facade, mounted.openingId);
		const wall = mounted.document.walls.find((candidate) => candidate.id === mounted.wallId)!;
		const start = mounted.document.junctions.find((candidate) => candidate.id === wall.startJunctionId)!;
		const pressPoint: [number, number] = [start.point[0] + 0.04, start.point[1]];
		const evaluationId = mounted.facade.evaluationId()!;
		const from = stageCss(mounted.facade, pressPoint);
		const hit = mounted.facade.hitMark({ css: from, coarse: false });
		expect(hit?.id).toBe('layout-opening-width-start');
		expect(mounted.facade.idleHoverIntent({ phase: 'move', css: from, evaluationId, coarse: false })).toBeNull();

		const before = currentOpening(mounted);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		const to = stageCss(mounted.facade, [pressPoint[0] + 0.5, pressPoint[1]]);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => Math.abs(currentOpening(mounted).offset - 0.5) < 1e-6);
		expect(currentOpening(mounted).id).toBe(before.id);
		expect(currentOpening(mounted).offset + currentOpening(mounted).width).toBeCloseTo(before.width, 9);
		expect(acceptedLayout(mounted.facade).junctions.find((candidate) => candidate.id === wall.startJunctionId)?.point).toEqual(
			start.point
		);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(currentOpening(mounted)).toEqual(before);
	});

	it('keeps snap targets conservative without collapsing a short slide', async () => {
		const { facade } = await mount();
		const drafting = facade.drafting();
		const projected = (a: number, b: number) => Math.abs(a - b) * 60;
		expect(snapWallDrag(0.05, drafting, projected)).toEqual({ value: 0.05, snapped: false });
		expect(snapWallDrag(0.54, drafting, projected)).toEqual({ value: 0.5, snapped: true });
		expect(snapWallDrag(0.58, drafting, projected)).toEqual({ value: 0.58, snapped: false });
		// Even when zoomed far out, the 4 px radius cannot consume the whole cell.
		expect(snapWallDrag(0.73, drafting, (a, b) => Math.abs(a - b) * 5)).toEqual({ value: 0.73, snapped: false });

		const planar = (a: readonly [number, number], b: readonly [number, number]) =>
			Math.hypot(a[0] - b[0], a[1] - b[1]) * 60;
		const both = resolvePlanarDragSnap([0, 0], [0.72, 0.7], drafting, planar);
		expect(both.winner?.name).toBe('Aligned · Grid');
		expect(both.point[0]).toBeCloseTo(both.point[1], 9);
		expect(Math.hypot(...both.point)).toBeCloseTo(1, 9);
		for (const point of [[0.13, 0.08], [0.21, 0.15]] as const) {
			expect(resolvePlanarDragSnap([0, 0], point, drafting, planar)).toMatchObject({ point, winner: null });
		}

		const geometry = facade.snapshot().domain.geometry;
		const snap = resolveJunctionPointSnap({
			geometry,
			point: [5.52, 0.03],
			anchor: [0, 0],
			pixelsPerMeter: 100,
			drafting
		});
		expect(snap).toMatchObject({ point: [5.5, 0], name: 'Aligned · Grid' });
		facade.setDrafting({ snapSuspended: true });
		expect(
			resolveJunctionPointSnap({
				geometry,
				point: [5.52, 0.03],
				anchor: [0, 0],
				pixelsPerMeter: 100,
				drafting: facade.drafting()
			})
		).toBeNull();
	});

	it('refuses moving a Junction onto another Junction and retires the refusal on the next press', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		expect(mounted.facade.session.task()).toBeNull();
		const evaluationId = mounted.facade.evaluationId()!;
		const endCss = stageCss(mounted.facade, [6, 0]);
		const otherJunctionCss = stageCss(mounted.facade, [0, 0]);
		const baseline = mounted.facade.snapshot().canonicalJson;

		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: otherJunctionCss, evaluationId });
		const refusal = mounted.facade.candidatePreviews().find((candidate) => candidate.role === 'refused');
		expect(refusal).toBeDefined();
		expect(refusal!.segments.length).toBeGreaterThan(0);
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-wall-attempt')).toBe(false);
		expect(refusal!.labels[0]?.text).toBeTruthy();
		expect(refusal!.labels[0]!.text).not.toContain('duplicate_junction_point');
		mounted.facade.pointerIntent({ phase: 'up', css: otherJunctionCss, evaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(wallPoints(acceptedLayout(mounted.facade), mounted.wallId)).toEqual(
			wallPoints(mounted.document, mounted.wallId)
		);
		// The release writes nothing, but the reason outlives the pointer-up; the
		// next press retires it.
		const settled = mounted.facade.candidatePreviews().find((candidate) => candidate.id === 'layout-candidate-refused-settled');
		expect(settled).toBeDefined();
		expect(settled!.segments.length).toBeGreaterThan(0);
		expect(settled!.labels[0]?.text).toBeTruthy();
		mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId });
		mounted.facade.pointerIntent({ phase: 'cancel', css: endCss, evaluationId });
		expect(
			mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-refused-settled')
		).toBe(false);
	});

	it('refuses a length dragged across the fixed start endpoint and commits nothing', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		expect(mounted.facade.session.task()).toBeNull();
		const evaluationId = mounted.facade.evaluationId()!;
		const rayCss = lengthRayPress(mounted);
		const crossedCss = stageCss(mounted.facade, [-1, 0]);
		const baseline = mounted.facade.snapshot().canonicalJson;

		expect(mounted.facade.pointerIntent({ phase: 'down', css: rayCss, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: crossedCss, evaluationId });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('Drag the endpoint back'))).toBe(true);
		expect(mounted.facade.overlays().some((marker) => marker.label.startsWith('Length'))).toBe(false);
		mounted.facade.pointerIntent({ phase: 'up', css: crossedCss, evaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);
		expect(wallPoints(acceptedLayout(mounted.facade), mounted.wallId)).toEqual(
			wallPoints(mounted.document, mounted.wallId)
		);
	});

	it('refuses a body drag when a neighbour Opening no longer fits', async () => {
		const base = fixtureDocument();
		const neighbour = base.document.walls[1]!;
		const added = planCreateWallFirstOpening(
			base.document,
			{ wallId: neighbour.id, kind: 'window', offset: 2, width: 2, height: 1.2, sillHeight: 1 },
			freshCapture(),
			base.document.levels[0]!.id
		);
		if (added.kind === 'rejected') throw new Error(`neighbour opening fixture refused: ${added.rejection.message}`);
		const mounted = await mount({ ...base, document: added.document });
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const before = mounted.facade.snapshot().canonicalJson;
		const from = stageCss(mounted.facade, [6, 0]);
		const to = stageCss(mounted.facade, [6, 2]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		const refused = mounted.facade.candidatePreviews().find((candidate) => candidate.role === 'refused');
		expect(refused).toBeDefined();
		expect(refused!.labels[0]?.text).toContain('Opening');
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.facade.snapshot().canonicalJson).toBe(before);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		const settled = mounted.facade.candidatePreviews().find((candidate) => candidate.id === 'layout-candidate-refused-settled');
		expect(settled?.role).toBe('refused');
		expect(settled!.segments.length).toBeGreaterThan(0);
	});

	it('treats a press without travel as a click and cancels with no change', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const endCss = stageCss(mounted.facade, [6, 0]);
		const baseline = mounted.facade.snapshot().canonicalJson;
		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(true);
		expect(mounted.facade.pointerIntent({ phase: 'up', css: endCss, evaluationId }).claimed).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);

		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: stageCss(mounted.facade, [3, 0]), evaluationId });
		expect(mounted.facade.pointerIntent({ phase: 'cancel', css: endCss, evaluationId }).claimed).toBe(true);
		expect(mounted.session.gesture()).toBeNull();
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(wallPoints(acceptedLayout(mounted.facade), mounted.wallId)).toEqual(
			wallPoints(mounted.document, mounted.wallId)
		);
	});

	it('keeps one-pixel presses below the drag threshold for Junction hover and Opening move', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		const junction = mounted.document.junctions.find(
			(candidate) => candidate.id === mounted.document.walls[0]!.startJunctionId
		)!;
		const evaluationId = mounted.facade.evaluationId()!;
		const from = stageCss(mounted.facade, junction.point);
		const mark = mounted.facade.idleHoverIntent({ phase: 'move', css: from, evaluationId, coarse: false })!;
		const baseline = mounted.facade.snapshot().canonicalJson;
		const to: [number, number] = [from[0] + 1, from[1]];
		expect(
			mounted.facade.pointerIntent({
				phase: 'down',
				css: from,
				evaluationId,
				handleId: mark.id,
				handleAdapterId: mark.adapterId
			}).claimed
		).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		expect(mounted.facade.candidatePreviews().some((candidate) => candidate.id === 'layout-candidate-junction-hover')).toBe(false);
		mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.facade.snapshot().canonicalJson).toBe(baseline);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });

		selectOpening(mounted.facade, mounted.openingId);
		mounted.facade.setDrafting({ snapSuspended: true });
		settle(mounted.facade, 11);
		const before = currentOpening(mounted);
		const openingEvaluationId = mounted.facade.evaluationId()!;
		const openingFrom = stageCss(mounted.facade, [before.offset + before.width / 2, 0]);
		const openingTo: [number, number] = [openingFrom[0] + 1, openingFrom[1]];
		const openingBaseline = mounted.facade.snapshot().canonicalJson;
		expect(mounted.facade.hitMark({ css: openingFrom, coarse: false })?.id).toBe('layout-opening-position');
		expect(mounted.facade.pointerIntent({ phase: 'down', css: openingFrom, evaluationId: openingEvaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: openingTo, evaluationId: openingEvaluationId });
		mounted.facade.pointerIntent({ phase: 'up', css: openingTo, evaluationId: openingEvaluationId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.facade.snapshot().canonicalJson).toBe(openingBaseline);
		expect(currentOpening(mounted)).toEqual(before);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
	});

	it('pauses on a reading flip, never commits the stale release, and resumes the exact captured value', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		expect(mounted.facade.session.task()).toBeNull();
		const firstId = mounted.facade.evaluationId()!;
		const exactLength = 5.123456;
		const targetCss = stageCss(mounted.facade, [exactLength, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: lengthRayPress(mounted), evaluationId: firstId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: targetCss, evaluationId: firstId });

		const reading = mounted.facade.evaluation()!.settledReading;
		mounted.facade.camera.applyIntent(
			{ kind: 'set-reading', reading: reading === 'plan' ? '3d' : 'plan' },
			2
		);
		settle(mounted.facade, 4);
		const secondId = mounted.facade.evaluationId()!;
		expect(secondId).not.toBe(firstId);
		mounted.facade.pointerIntent({ phase: 'move', css: targetCss, evaluationId: secondId });
		mounted.facade.pointerIntent({ phase: 'up', css: targetCss, evaluationId: secondId });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(mounted.facade.overlays().some((marker) => marker.label.includes('Paused after a reading change'))).toBe(true);

		const instrument = createCardFieldsInstrument(mounted.services)!;
		const paused = instrument.pausedProposal();
		if (paused === null) throw new Error('the reading flip preserved no proposal');
		if (paused.request.kind !== 'length') throw new Error('the paused proposal is not a length');
		const accept = vi.spyOn(mounted.services.authoring, 'accept');
		expect(await instrument.resumePaused()).toEqual({ kind: 'accepted' });
		expect(accept).toHaveBeenCalledTimes(1);
		expect(accept.mock.calls[0]![0]).toMatchObject({
			kind: LAYOUT_WALL_LENGTH_KIND,
			payload: { wallId: mounted.wallId, length: paused.request.length, fixed: paused.fixed }
		});
		expect(
			(accept.mock.calls[0]![0] as unknown as { payload: { length: number } }).payload.length
		).toBe(paused.request.length);
		await eventually(() => mounted.host.history().position === 1);
		const resumed = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		expect(resumed.length).toBeCloseTo(paused.request.length, 9);
		// The length mark never touches the angle.
		expect(resumed.end[1]).toBeCloseTo(0, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		expect(instrument.pausedProposal()).toBeNull();
	});

	it('picks from the selection alone, and never through another task', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const endCss = stageCss(mounted.facade, [6, 0]);
		expect(mounted.facade.session.task()).toBeNull();
		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(true);
		expect(mounted.facade.pointerIntent({ phase: 'cancel', css: endCss, evaluationId }).claimed).toBe(true);
		expect(mounted.facade.openContributedTask('layout-place-plinth')).toMatchObject({ kind: 'opened' });
		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(false);
	});

	it('publishes a Bend target on body hover without arming a candidate', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		settle(mounted.facade, 3);
		const span = () => mounted.facade.marks().find((mark) => mark.id === 'layout-wall-span:0');
		const initialTag = span()?.tag;
		expect(initialTag).toBeTruthy();
		const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		const mid = [(points.start[0] + points.end[0]) / 2, (points.start[1] + points.end[1]) / 2] as const;
		const evaluationId = mounted.facade.evaluationId()!;
		mounted.facade.idleHoverIntent({
			phase: 'move',
			css: stageCss(mounted.facade, [mid[0] + 0.8, mid[1] + 0.1]),
			evaluationId,
			coarse: false
		});
		const hoveredTag = span()?.tag;
		expect(hoveredTag).toBeTruthy();
		expect(hoveredTag).not.toBe(initialTag);
		expect(mounted.facade.candidatePreviews()).toEqual([]);
		mounted.facade.idleHoverIntent({ phase: 'move', css: [640, -400], evaluationId, coarse: false });
		expect(span()?.tag).toBe(initialTag);
	});

	it('limits idle Junction hover to an idle fine pointer in Plan and outside gestures or tasks', async () => {
		const mounted = await mount();
		planReading(mounted.facade);
		const junctionId = mounted.document.walls[0]!.startJunctionId;
		const junction = mounted.document.junctions.find((candidate) => candidate.id === junctionId)!;
		const evaluationId = mounted.facade.evaluationId()!;
		const css = stageCss(mounted.facade, junction.point);
		expect(mounted.facade.idleHoverIntent({ phase: 'move', css, evaluationId, coarse: true })).toBeNull();
		expect(mounted.facade.marks().some((candidate) => candidate.id === 'layout-junction-hover')).toBe(false);
		expect(mounted.facade.idleHoverIntent({ phase: 'move', css, evaluationId, coarse: false })).not.toBeNull();
		mounted.facade.camera.applyIntent({ kind: 'set-reading', reading: '3d' }, 11);
		settle(mounted.facade, 20);
		const threeD = mounted.facade.evaluationId()!;
		expect(
			mounted.facade.idleHoverIntent({
				phase: 'move',
				css: stageCss(mounted.facade, junction.point),
				evaluationId: threeD,
				coarse: false
			})
		).toBeNull();

		planReading(mounted.facade);
		const planEvaluationId = mounted.facade.evaluationId()!;
		const planCss = stageCss(mounted.facade, junction.point);
		expect(mounted.facade.idleHoverIntent({ phase: 'move', css: planCss, evaluationId: planEvaluationId, coarse: false })).not.toBeNull();
		expect(mounted.facade.openContributedTask('layout-place-plinth')).toMatchObject({ kind: 'opened' });
		expect(mounted.facade.idleHoverIntent({ phase: 'move', css: planCss, evaluationId: planEvaluationId, coarse: false })).toBeNull();
		mounted.facade.closeTask();
		const freshMark = mounted.facade.idleHoverIntent({ phase: 'move', css: planCss, evaluationId: planEvaluationId, coarse: false });
		expect(freshMark).not.toBeNull();
		expect(
			mounted.facade.pointerIntent({
				phase: 'down',
				css: planCss,
				evaluationId: planEvaluationId,
				handleId: freshMark!.id,
				handleAdapterId: freshMark!.adapterId
			}).claimed
		).toBe(true);
		const other = mounted.document.junctions.find(
			(candidate) => candidate.id !== junction.id && candidate.id !== mounted.document.walls[0]!.endJunctionId
		)!;
		expect(
			mounted.facade.idleHoverIntent({
				phase: 'move',
				css: stageCss(mounted.facade, other.point),
				evaluationId: planEvaluationId,
				coarse: false
			})
		).toBeNull();
		mounted.facade.pointerIntent({ phase: 'cancel', css: planCss, evaluationId: planEvaluationId });

		selectWall(mounted.facade, mounted.wallId);
		const selected = mounted.document.junctions.find((candidate) => candidate.id === junctionId)!;
		const selectedId = mounted.facade.evaluationId()!;
		expect(
			mounted.facade.idleHoverIntent({
				phase: 'move',
				css: stageCss(mounted.facade, selected.point),
				evaluationId: selectedId,
				coarse: false
			})
		).toBeNull();
		expect(mounted.facade.marks().some((candidate) => candidate.id === 'layout-junction-hover')).toBe(false);
	});

	it('keeps coarse hit areas at 44 px while a press 20 px beyond the visual point stays navigation', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		revealWallSize(mounted);
		const evaluationId = mounted.facade.evaluationId()!;
		const marks = mounted.facade.marks();
		const end = marks.find((mark) => mark.id === 'layout-wall-end-mark')!;
		const length = marks.find((mark) => mark.id === 'layout-wall-length')!;
		const empty: [number, number] = [end.anchor[0], end.anchor[1] + 23];
		expect(mounted.facade.pointerIntent({ phase: 'down', css: empty, evaluationId, coarse: true }).claimed).toBe(false);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: end.anchor, evaluationId, coarse: true }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'cancel', css: end.anchor, evaluationId, coarse: true });
		expect(length.tip).not.toBeNull();
		expect(mounted.facade.pointerIntent({ phase: 'down', css: length.tip!, evaluationId, coarse: true }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'cancel', css: length.tip!, evaluationId, coarse: true });
	});
});
