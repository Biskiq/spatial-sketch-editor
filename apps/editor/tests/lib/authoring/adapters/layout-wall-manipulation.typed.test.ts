/**
 * Typed and Card Wall manipulation: exact length/angle, fixed endpoints,
 * rigid translation, Junction coordinates, bounded dimensions, refusals and
 * the gesture-owned numeric writer. Drives the real F4 acceptance host and
 * the production Layout adapter; no DOM.
 */
import { describe, expect, it } from 'vitest';
import { eventually } from '../../../kit/index';
import { LAYOUT_DIMENSION_LIMIT_MESSAGE, MAX_LAYOUT_DIMENSION_METERS } from '@portfolio/layout-core/geometry';
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { createCardFieldsInstrument, layoutCardFieldsInput } from '$lib/authoring/adapters/layout/adapter-support';
import { createLayoutInstrument } from '$lib/authoring/adapters/layout/instrument';
import {
	LAYOUT_WALL_ANGLE_KIND,
	LAYOUT_WALL_LENGTH_KIND,
	LAYOUT_WALL_MOVE_KIND
} from '$lib/authoring/adapters/layout/precision';
import { wallManipulationIntent } from '$lib/authoring/adapters/layout/precision-intents';
import { wallFrame } from '$lib/authoring/adapters/layout/precision-frames';
import { pointerWallRequest } from '$lib/authoring/adapters/layout/wall-gesture';
import { stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import {
	PROJECT_ID,
	acceptedLayout,
	lengthRayPress,
	mount,
	selectWall,
	settle,
	stageCss,
	typedInstrument,
	wallPoints
} from './layout-wall-manipulation.fixtures';

function junctionPoint(document: LayoutDocumentFields, junctionId: string): readonly [number, number] {
	const junction = document.junctions.find((candidate) => candidate.id === junctionId);
	if (junction === undefined) throw new Error(`the fixture has no Junction ${junctionId}`);
	return junction.point;
}

/** Every other Wall incident to one Junction, with the far endpoint it keeps. */
function incidentWalls(
	document: LayoutDocumentFields,
	wallId: string,
	junctionId: string
): readonly { readonly id: string; readonly farJunctionId: string }[] {
	return document.walls
		.filter(
			(candidate) =>
				candidate.id !== wallId &&
				(candidate.startJunctionId === junctionId || candidate.endJunctionId === junctionId)
		)
		.map((candidate) => ({
			id: candidate.id,
			farJunctionId:
				candidate.startJunctionId === junctionId ? candidate.endJunctionId : candidate.startJunctionId
		}));
}

describe('typed and Card Wall manipulation', () => {
	it('registers one planner per Wall operation and refuses bad payloads and wrong addressees', async () => {
		const { host, facade, wallId } = await mount();
		const kinds = host.coordinator().planners().map((planner) => planner.kind);
		expect(kinds).toEqual(
			expect.arrayContaining([LAYOUT_WALL_LENGTH_KIND, LAYOUT_WALL_ANGLE_KIND, LAYOUT_WALL_MOVE_KIND])
		);
		const snapshot = facade.snapshot();
		const reference = {
			version: 1 as const,
			domain: 'layout' as const,
			revision: { kind: 'exact' as const, contentRevision: snapshot.domain.unitRevisions.layout },
			subject: { kind: 'wall' as const, id: wallId },
			instancePath: [],
			location: {
				kind: 'layout-location' as const,
				levelId: snapshot.domain.layoutLevelId,
				structureInstancePath: []
			},
			componentId: null,
			capabilityId: null
		};
		const base = {
			version: 1 as const,
			expectedRevision: snapshot.acceptedRevision,
			targets: [reference],
			capturedInputs: [{ name: 'layout-working-level', value: snapshot.domain.layoutLevelId }],
			allocatedIds: []
		};

		expect(
			await host.accept({
				...base,
				kind: LAYOUT_WALL_LENGTH_KIND,
				operationId: 'bad-length',
				payload: { wallId, length: Number.POSITIVE_INFINITY, fixed: 'start' }
			})
		).toMatchObject({ kind: 'refused' });
		expect(
			await host.accept({
				...base,
				kind: LAYOUT_WALL_LENGTH_KIND,
				operationId: 'bad-key',
				payload: { wallId, length: 5, fixed: 'start', keepBottom: true }
			})
		).toMatchObject({ kind: 'refused' });
		expect(
			await host.accept({
				...base,
				kind: LAYOUT_WALL_ANGLE_KIND,
				operationId: 'bad-angle',
				payload: { wallId, angleRadians: 'ninety', fixed: 'start' }
			})
		).toMatchObject({ kind: 'refused' });
		expect(
			await host.accept({
				...base,
				kind: LAYOUT_WALL_MOVE_KIND,
				operationId: 'bad-move',
				payload: { wallId, deltaX: Number.NaN, deltaZ: 0 }
			})
		).toMatchObject({ kind: 'refused' });
		// A zero translation is not an error, it is a no-op: F.4 records no history.
		expect(
			await host.accept({
				...base,
				kind: LAYOUT_WALL_MOVE_KIND,
				operationId: 'zero-move',
				payload: { wallId, deltaX: 0, deltaZ: 0 }
			})
		).toMatchObject({ kind: 'no-op' });

		const otherWall = stageEnvelope(facade.snapshot()).units.layout.data.walls[1]!;
		const otherReference = { ...reference, subject: { kind: 'wall' as const, id: otherWall.id } };
		expect(
			await host.accept({
				...base,
				kind: LAYOUT_WALL_LENGTH_KIND,
				operationId: 'wrong-addressee',
				targets: [otherReference],
				payload: { wallId, length: 5, fixed: 'start' }
			})
		).toMatchObject({ kind: 'refused' });
		expect(host.history()).toMatchObject({ depth: 1, position: 0 });
	});

	it('builds the exact pointer request and canonical manipulation intent for each operation', async () => {
		const mounted = await mount();
		const frame = wallFrame(mounted.document, mounted.wallId)!;

		expect(
			pointerWallRequest({
				handle: 'end',
				mode: 'length',
				frame,
				fixed: 'start',
				startPoint: frame.end,
				point: [5, 0]
			})
		).toEqual({ kind: 'length', length: 5 });
		// A 0 m or negative drag reaches the planner as-is, never as a clamp.
		expect(
			pointerWallRequest({
				handle: 'end',
				mode: 'length',
				frame,
				fixed: 'start',
				startPoint: frame.end,
				point: [0, 0]
			})
		).toEqual({ kind: 'length', length: 0 });
		expect(
			pointerWallRequest({
				handle: 'end',
				mode: 'length',
				frame,
				fixed: 'start',
				startPoint: frame.end,
				point: [-1, 0]
			})
		).toEqual({ kind: 'length', length: -1 });
		expect(
			pointerWallRequest({
				handle: 'start',
				mode: 'length',
				frame,
				fixed: 'end',
				startPoint: frame.start,
				point: [7, 0]
			})
		).toEqual({ kind: 'length', length: -1 });

		const snapshot = mounted.facade.snapshot();
		const base = {
			wallId: mounted.wallId,
			operationId: 'intent',
			projectId: PROJECT_ID,
			revisionId: snapshot.acceptedRevision.revisionId,
			contentRevision: snapshot.domain.unitRevisions.layout,
			levelId: snapshot.domain.layoutLevelId
		};
		expect(
			wallManipulationIntent({ ...base, request: { kind: 'length', length: 5 }, fixed: 'end' })
		).toMatchObject({
			kind: LAYOUT_WALL_LENGTH_KIND,
			payload: { wallId: mounted.wallId, length: 5, fixed: 'end' }
		});
		expect(
			wallManipulationIntent({ ...base, request: { kind: 'angle', angleRadians: Math.PI / 2 }, fixed: 'start' })
		).toMatchObject({
			kind: LAYOUT_WALL_ANGLE_KIND,
			payload: { wallId: mounted.wallId, angleRadians: Math.PI / 2, fixed: 'start' }
		});
		expect(
			wallManipulationIntent({ ...base, request: { kind: 'move', delta: [0.25, -0.5] }, fixed: 'start' })
		).toMatchObject({
			kind: LAYOUT_WALL_MOVE_KIND,
			payload: { wallId: mounted.wallId, deltaX: 0.25, deltaZ: -0.5 }
		});
	});

	it('offers the Card Wall fields only for a straight Wall, with angle in degrees', async () => {
		const mounted = await mount();
		selectWall(mounted.facade, mounted.wallId);
		expect(layoutCardFieldsInput(mounted.services)).not.toBeNull();
		const instrument = createCardFieldsInstrument(mounted.services)!;
		const fields = instrument.fields();
		expect(fields.map((field) => field.id)).toEqual(
			expect.arrayContaining([
				'name',
				'height',
				'thickness',
				'length',
				'angle',
				'deltaX',
				'deltaZ',
				'startX',
				'startZ',
				'endX',
				'endZ'
			])
		);
		expect(fields.find((field) => field.id === 'angle')?.unit).toBe('deg');
		expect(Number(fields.find((field) => field.id === 'length')?.value)).toBeCloseTo(6, 9);
	});

	it('honours fixed endpoints, preserves every identity, and replays Undo and Redo', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		expect(instrument.fixedEndpoint()).toBe('start');
		const baselineJson = mounted.facade.snapshot().canonicalJson;
		const before = acceptedLayout(mounted.facade);
		const beforePoints = wallPoints(before, mounted.wallId);
		const source = before.walls.find((wall) => wall.id === mounted.wallId)!;
		const neighbours = incidentWalls(before, mounted.wallId, source.endJunctionId);
		const opening = (document: LayoutDocumentFields) =>
			document.openings.map((entry) => ({
				id: entry.id,
				wallId: entry.wallId,
				offset: entry.offset,
				width: entry.width
			}));
		const openingsBefore = opening(before);
		const roomsBefore = before.rooms.map((room) => ({ id: room.id, boundary: room.boundary }));
		const wallsBefore = before.walls.map((wall) => wall.id);

		// Switching the anchor writes nothing.
		instrument.setFixedEndpoint('end');
		expect(instrument.fixedEndpoint()).toBe('end');
		instrument.setFixedEndpoint('start');
		expect(instrument.fixedEndpoint()).toBe('start');
		expect(instrument.proposalLive()).toBe(false);
		expect(mounted.facade.snapshot().canonicalJson).toBe(baselineJson);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });

		instrument.edit('length', '5');
		expect(await instrument.commit('length')).toEqual({ kind: 'accepted' });
		const after = acceptedLayout(mounted.facade);
		const afterPoints = wallPoints(after, mounted.wallId);
		expect(afterPoints.start[0]).toBeCloseTo(beforePoints.start[0], 9);
		expect(afterPoints.start[1]).toBeCloseTo(beforePoints.start[1], 9);
		expect(afterPoints.end[0]).toBeCloseTo(beforePoints.start[0] + 5, 9);
		expect(afterPoints.end[1]).toBeCloseTo(beforePoints.start[1], 9);
		expect(afterPoints.length).toBeCloseTo(5, 9);
		expect(neighbours.length).toBeGreaterThan(0);
		for (const neighbour of neighbours) {
			expect(junctionPoint(after, source.endJunctionId)[0]).toBeCloseTo(afterPoints.end[0], 9);
			expect(junctionPoint(after, source.endJunctionId)[1]).toBeCloseTo(afterPoints.end[1], 9);
			expect(junctionPoint(after, neighbour.farJunctionId)).toEqual(junctionPoint(before, neighbour.farJunctionId));
		}
		expect(opening(after)).toEqual(openingsBefore);
		expect(after.rooms.map((room) => ({ id: room.id, boundary: room.boundary }))).toEqual(roomsBefore);
		expect(after.walls.map((wall) => wall.id)).toEqual(wallsBefore);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });

		const committedJson = mounted.facade.snapshot().canonicalJson;
		const committedLayout = acceptedLayout(mounted.facade);
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(mounted.facade.snapshot().canonicalJson).toBe(baselineJson);
		expect((await mounted.host.redo()).kind).toBe('installed');
		expect(mounted.facade.snapshot().canonicalJson).toBe(committedJson);
		expect(acceptedLayout(mounted.facade)).toEqual(committedLayout);

		// End fixed now moves Start back along the authored direction. The
		// controller binds to the accepted revision, so read it afresh after Redo.
		const endFixed = typedInstrument(mounted);
		endFixed.setFixedEndpoint('end');
		endFixed.edit('length', '4.5');
		expect(await endFixed.commit('length')).toEqual({ kind: 'accepted' });
		const second = acceptedLayout(mounted.facade);
		const secondPoints = wallPoints(second, mounted.wallId);
		expect(secondPoints.end[0]).toBeCloseTo(afterPoints.end[0], 9);
		expect(secondPoints.end[1]).toBeCloseTo(afterPoints.end[1], 9);
		expect(secondPoints.start[0]).toBeCloseTo(afterPoints.end[0] - 4.5, 9);
		expect(secondPoints.start[1]).toBeCloseTo(afterPoints.end[1], 9);
		expect(secondPoints.length).toBeCloseTo(4.5, 9);
		expect(opening(second)).toEqual(openingsBefore);
		expect(second.walls.map((wall) => wall.id)).toEqual(wallsBefore);
		expect(mounted.host.history()).toMatchObject({ depth: 3, position: 2 });
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(mounted.facade.snapshot().canonicalJson).toBe(committedJson);
	});

	it('refuses an End-fixed length that leaves the hosted Opening unfit, writing nothing', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		const before = acceptedLayout(mounted.facade);
		const beforeJson = mounted.facade.snapshot().canonicalJson;
		const history = mounted.host.history();

		instrument.setFixedEndpoint('end');
		instrument.edit('length', '2');
		const outcome = await instrument.commit('length');
		expect(outcome).toMatchObject({ kind: 'refused', code: 'planner-rejected' });
		if (outcome.kind !== 'refused') throw new Error('the unfit Opening was not refused');
		expect(outcome.message).toContain(`Opening '${mounted.openingId}' does not fit on Wall`);
		expect(acceptedLayout(mounted.facade)).toEqual(before);
		expect(mounted.facade.snapshot().canonicalJson).toBe(beforeJson);
		expect(mounted.host.history()).toEqual(history);
		expect(instrument.fixedEndpoint()).toBe('end');
	});

	it('sets an exact angle and refuses a shared-Junction-invalid angle atomically', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		const before = acceptedLayout(mounted.facade);
		const beforePoints = wallPoints(before, mounted.wallId);
		const baselineJson = mounted.facade.snapshot().canonicalJson;
		instrument.setFixedEndpoint('start');

		// 90° folds this Wall onto its shared west boundary: not a valid enclosure.
		instrument.edit('angle', '90');
		const refused = await instrument.commit('angle');
		expect(refused.kind).toBe('refused');
		expect(mounted.facade.snapshot().canonicalJson).toBe(baselineJson);
		expect(wallPoints(acceptedLayout(mounted.facade), mounted.wallId)).toEqual(beforePoints);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });

		instrument.edit('angle', '5');
		expect(await instrument.commit('angle')).toEqual({ kind: 'accepted' });
		const layout = acceptedLayout(mounted.facade);
		const frame = wallFrame(layout, mounted.wallId);
		if (frame === null) throw new Error('the accepted Wall lost its frame');
		expect(frame.length).toBeCloseTo(beforePoints.length, 9);
		expect((frame.angleRadians * 180) / Math.PI).toBeCloseTo(5, 6);
		expect(layout.walls.some((wall) => wall.id === mounted.wallId)).toBe(true);
		expect(layout.openings.some((opening) => opening.id === mounted.openingId)).toBe(true);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('translates rigidly from both deltas as one intent and clears the consumed deltas', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		const before = wallPoints(mounted.document, mounted.wallId);
		instrument.edit('deltaX', '0.25');
		instrument.edit('deltaZ', '0.5');
		expect(await instrument.commit('deltaX')).toEqual({ kind: 'accepted' });
		const after = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		expect(after.start[0]).toBeCloseTo(before.start[0] + 0.25, 9);
		expect(after.start[1]).toBeCloseTo(before.start[1] + 0.5, 9);
		expect(after.end[0]).toBeCloseTo(before.end[0] + 0.25, 9);
		expect(after.end[1]).toBeCloseTo(before.end[1] + 0.5, 9);
		expect(after.length).toBeCloseTo(before.length, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		expect(instrument.fields().find((field) => field.id === 'deltaX')?.text).toBe('0');
		expect(instrument.fields().find((field) => field.id === 'deltaZ')?.text).toBe('0');
	});

	it('never commits blank input on blur or Esc, and starts from an explicit start endpoint', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		expect(instrument.fixedEndpoint()).toBe('start');
		const port = {
			...mounted.services.authoring,
			accept: async () => {
				throw new Error('no write expected');
			}
		};
		const noWrite = createLayoutInstrument({
			subject: { kind: 'wall', id: mounted.wallId },
			document: mounted.document,
			projectId: PROJECT_ID,
			contentRevision: mounted.facade.snapshot().domain.unitRevisions.layout,
			port
		});
		noWrite.edit('length', '   ');
		expect(await noWrite.commit('length')).toMatchObject({ kind: 'invalid', code: 'blank' });
		noWrite.edit('angle', '');
		expect(await noWrite.commit('angle')).toMatchObject({ kind: 'invalid', code: 'blank' });
		noWrite.edit('length', '4');
		expect(noWrite.blur('length')?.text).toBe('6');
		noWrite.edit('angle', '30');
		expect(noWrite.cancel('angle')?.text).toBe('0');
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
	});

	it('accepts the exact typed bound and refuses larger length or Junction X without source or history', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		const before = acceptedLayout(mounted.facade);

		instrument.setFixedEndpoint('start');
		instrument.edit('length', String(MAX_LAYOUT_DIMENSION_METERS));
		expect(await instrument.commit('length')).toEqual({ kind: 'accepted' });
		const atLimit = acceptedLayout(mounted.facade);
		const pointsAtLimit = wallPoints(atLimit, mounted.wallId);
		expect(
			Math.hypot(
				pointsAtLimit.end[0] - pointsAtLimit.start[0],
				pointsAtLimit.end[1] - pointsAtLimit.start[1]
			)
		).toBeCloseTo(MAX_LAYOUT_DIMENSION_METERS, 6);
		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(acceptedLayout(mounted.facade)).toEqual(before);
		const historyAfterUndo = mounted.host.history();
		expect(historyAfterUndo.position).toBe(0);

		instrument.edit('length', String(MAX_LAYOUT_DIMENSION_METERS + 1));
		expect(await instrument.commit('length')).toMatchObject({
			kind: 'refused',
			code: 'dimension_out_of_range',
			message: LAYOUT_DIMENSION_LIMIT_MESSAGE
		});
		instrument.edit('endX', String(MAX_LAYOUT_DIMENSION_METERS + 100));
		expect(await instrument.commit('endX')).toMatchObject({
			kind: 'refused',
			code: 'dimension_out_of_range',
			message: LAYOUT_DIMENSION_LIMIT_MESSAGE
		});
		expect(acceptedLayout(mounted.facade)).toEqual(before);
		expect(mounted.host.history()).toEqual(historyAfterUndo);
	});

	it('types a body distance along the normal once; the following pointer-up does not write', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const middle = stageCss(mounted.facade, [2.2, 0]);
		const shifted = stageCss(mounted.facade, [2.2, 0.37]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: middle, evaluationId }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'move', css: shifted, evaluationId });
		expect(mounted.facade.gestureKeyIntent({ kind: 'type', key: '3' }).claimed).toBe(true);
		expect(
			mounted.facade
				.candidatePreviews()
				.flatMap((candidate) => candidate.labels)
				.some((label) => label.text.includes('Distance 3'))
		).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'finish' }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: shifted, evaluationId });
		await eventually(() => {
			const points = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
			return Math.abs(points.start[1] - 3) < 1e-6;
		});
		const after = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		expect(after.start[0]).toBeCloseTo(0, 9);
		expect(after.end[0]).toBeCloseTo(6, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('types Junction X then Z with Tab, and commits a typed X alone while keeping Z', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		let evaluationId = mounted.facade.evaluationId()!;
		const endCss = stageCss(mounted.facade, [6, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: endCss, evaluationId }).claimed).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'type', key: '6' }).claimed).toBe(true);
		expect(mounted.facade.marks().some((mark) => mark.id === 'layout-wall-end-mark' && mark.tag.includes('X 6'))).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'type', key: '\t' }).claimed).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'type', key: '1' }).claimed).toBe(true);
		expect(mounted.facade.marks().some((mark) => mark.id === 'layout-wall-end-mark' && mark.tag.includes('Z 1'))).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'finish' }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: endCss, evaluationId });
		await eventually(() => {
			const frame = wallFrame(acceptedLayout(mounted.facade), mounted.wallId);
			return frame !== null && Math.abs(frame.end[1] - 1) < 1e-6;
		});
		let frame = wallFrame(acceptedLayout(mounted.facade), mounted.wallId)!;
		expect(frame.end[0]).toBeCloseTo(6, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });

		expect((await mounted.host.undo()).kind).toBe('installed');
		settle(mounted.facade, 3);
		selectWall(mounted.facade, mounted.wallId);
		evaluationId = mounted.facade.evaluationId()!;
		const restoredEndCss = stageCss(mounted.facade, [6, 0]);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: restoredEndCss, evaluationId }).claimed).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'type', key: '5' }).claimed).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'finish' }).claimed).toBe(true);
		await eventually(() => {
			const candidate = wallFrame(acceptedLayout(mounted.facade), mounted.wallId);
			return candidate !== null && Math.abs(candidate.end[0] - 5) < 1e-6;
		});
		frame = wallFrame(acceptedLayout(mounted.facade), mounted.wallId)!;
		expect(frame.end[1]).toBeCloseTo(0, 9);
		expect(mounted.host.history().position).toBe(1);
	});

	it('commits the Card Start X through the shared-Junction planner', async () => {
		const mounted = await mount();
		selectWall(mounted.facade, mounted.wallId);
		const instrument = createCardFieldsInstrument(mounted.services)!;
		instrument.edit('startX', '0.5');
		expect(await instrument.commit('startX')).toEqual({ kind: 'accepted' });
		await eventually(() => {
			const frame = wallFrame(acceptedLayout(mounted.facade), mounted.wallId);
			return frame !== null && Math.abs(frame.start[0] - 0.5) < 1e-9;
		});
		const frame = wallFrame(acceptedLayout(mounted.facade), mounted.wallId)!;
		expect(frame.start[1]).toBeCloseTo(0, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('keeps the numeric writer across a consumed pointer-up and commits once on Enter', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const rayCss = lengthRayPress(mounted);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: rayCss, evaluationId }).claimed).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'type', key: '4' }).claimed).toBe(true);
		// The browser's pointer-up is consumed: no commit, and the writer keeps its lease.
		expect(mounted.facade.pointerIntent({ phase: 'up', css: rayCss, evaluationId }).claimed).toBe(true);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(mounted.session.gesture()).not.toBeNull();
		expect(mounted.facade.gestureKeyIntent({ kind: 'finish' }).claimed).toBe(true);
		await eventually(() => Math.abs(wallPoints(acceptedLayout(mounted.facade), mounted.wallId).length - 4) < 1e-6);
		// A release after Enter is consumed and cannot install a second entry.
		mounted.facade.pointerIntent({ phase: 'up', css: rayCss, evaluationId });
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('restores the typed transient value on the first Escape and cancels on the second', async () => {
		const mounted = await mount();
		settle(mounted.facade, 2);
		selectWall(mounted.facade, mounted.wallId);
		const evaluationId = mounted.facade.evaluationId()!;
		const rayCss = lengthRayPress(mounted);
		expect(mounted.facade.pointerIntent({ phase: 'down', css: rayCss, evaluationId }).claimed).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'type', key: '4' }).claimed).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'cancel' }).claimed).toBe(true);
		// The first Escape restores the transient pointer value and keeps the writer.
		expect(mounted.session.gesture()).not.toBeNull();
		expect(
			mounted.facade.marks().some(
				(mark) => mark.id === 'layout-wall-length' && mark.tag.includes('6') && !mark.tag.includes('4')
			)
		).toBe(true);
		expect(mounted.facade.gestureKeyIntent({ kind: 'cancel' }).claimed).toBe(true);
		mounted.facade.pointerIntent({ phase: 'up', css: rayCss, evaluationId });
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(wallPoints(acceptedLayout(mounted.facade), mounted.wallId)).toEqual(
			wallPoints(mounted.document, mounted.wallId)
		);
	});
});
