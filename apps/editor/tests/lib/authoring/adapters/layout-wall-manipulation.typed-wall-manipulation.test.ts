/**
 * T1.P01.S05 — existing straight-Wall manipulation.
 *
 * The suite drives the **real** F4 acceptance host and the production Layout
 * adapter; nothing here injects a source or a test-only install path. It pins
 * the slice's criteria:
 *
 * 1. exact length/angle (explicit fixed endpoint) and rigid translation are the
 *    retained planners' work, with the planner's own refusals and no partial write;
 * 2. the pointer path and the typed path produce the **same** canonical document
 *    for the same explicit parameter, and one gesture is one history entry;
 * 3. Esc, pointer cancel, a reading flip and an ended task change no document and
 *    add no history entry; a reading flip preserves the proposal instead of
 *    silently committing it;
 * 4. shared-Junction invalidity rejects atomically, and identities survive the
 *    supported operations;
 * 5. inactive helpers cannot pick.
 */
import { describe, expect, it, vi } from 'vitest';
import { eventually } from '../../../kit/index';
import { createEmptyWallFirstLayoutDocument, planCreateWallFirstOpening, planExactJunctionMove, planWallChain, wallFirstWallLength, type LayoutDocumentWallFirst, type LayoutWall } from '@portfolio/layout-core/wall';
import { LAYOUT_DIMENSION_LIMIT_MESSAGE, MAX_LAYOUT_DIMENSION_METERS } from '@portfolio/layout-core/geometry';
import { planCreateCircularRoom } from '@portfolio/layout-core/room';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import type { PlanSourceRef } from '@portfolio/layout-core/world';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { captureUnitSave, readUnitEnvelopeForSave } from '@portfolio/project-model/units';

import { admitSource } from '$lib/authoring/stage/source-admission';
import { createStageSession, type StageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade, type StageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageAcceptanceHost, type StageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import { mountStageAdapter, type StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { createAdapter } from '$lib/authoring/adapters/layout.adapter';
import { inkSurface } from '$lib/authoring/adapters/layout/ink';
import { stageCardActions } from '$lib/authoring/stage/stage-contributions';
import {
	createLayoutInstrument,
	type LayoutInstrument
} from '$lib/authoring/adapters/layout/instrument';
import {
	createCardFieldsInstrument,
	layoutCardFieldsInput
} from '$lib/authoring/adapters/layout/adapter-support';
import { curvedWallFrame, curvedWallPointAt, wallFrame } from '$lib/authoring/adapters/layout/precision-frames';
import { LAYOUT_WALL_ANGLE_KIND, LAYOUT_WALL_HEIGHT_KIND, LAYOUT_WALL_LENGTH_KIND, LAYOUT_WALL_MOVE_KIND, LAYOUT_WALL_THICKNESS_KIND } from '$lib/authoring/adapters/layout/precision';
import { wallManipulationIntent } from '$lib/authoring/adapters/layout/precision-intents';
import { typedLengthTiming } from '../../../../perf/lib/spot-measurement';
import type { PerfRecord } from '$lib/platform/perf-marks';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { pointerWallRequest } from '$lib/authoring/adapters/layout/wall-gesture';
import { resolveJunctionPointSnap, resolvePlanarDragSnap, snapWallDrag } from '$lib/authoring/adapters/layout/snap';
import { STAGE_MARK_GLYPH_CSS } from '$lib/authoring/stage/stage-handles';
import { wallUnfold } from '$lib/authoring/layout/wall-unfold-store.svelte';

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
const PROJECT_ID = 'project-layout-s05';
const ELEVATION = 0.5;

type Mounted = {
	readonly facade: StageFacade;
	readonly session: StageSession;
	readonly host: StageAcceptanceHost;
	readonly services: StageAdapterServices;
	readonly document: LayoutDocumentWallFirst;
	readonly wallId: string;
	readonly openingId: string;
};

/**
 * The S04 enclosure, reused on purpose: every Wall shares its endpoints with a
 * neighbour and the first Wall hosts an Opening, so identity, Opening and Room
 * preservation are exercised by the same fixture the precision slice used.
 */
function fixtureDocument(): { document: LayoutDocumentWallFirst; wallId: string; openingId: string } {
	const base = createEmptyWallFirstLayoutDocument();
	base.levels[0]!.elevation = ELEVATION;
	const chained = planWallChain({
		baseline: base,
		points: [
			[0, 0],
			[6, 0],
			[6, 4],
			[0, 4]
		],
		close: true,
		capture: freshCapture(),
		levelId: base.levels[0]!.id
	});
	if (chained.kind !== 'success') throw new Error('the S05 enclosure was refused');
	const wallId = chained.document.walls[0]!.id;
	const opening = planCreateWallFirstOpening(
		chained.document,
		{
			wallId,
			kind: 'window',
			offset: 1,
			width: 1.2,
			height: 1.2,
			sillHeight: 1
		},
		freshCapture(),
		chained.document.levels[0]!.id
	);
	if (opening.kind === 'rejected') throw new Error(`opening fixture refused: ${opening.rejection.message}`);
	return { document: opening.document, wallId, openingId: opening.changedOpeningIds[0]! };
}

async function mount(
	fixture: { document: LayoutDocumentWallFirst; wallId: string; openingId: string } = fixtureDocument()
): Promise<Mounted> {
	const { document, wallId, openingId } = fixture;
	const project: ProjectEnvelope = await createUnitProject({
		id: PROJECT_ID,
		name: 'S05 wall manipulation',
		layout: document,
		scene: { formatVersion: 1, textures: [], materials: [], entities: [], navigationNodes: [], connections: [] }
	});
	const admitted = await admitSource(project, {
		sessionEpoch: 'session-s05',
		acceptedRevision: { projectId: PROJECT_ID, revisionId: 'revision-boot' }
	});
	if (admitted.kind !== 'admitted') throw new Error(`S05 fixture not admitted: ${admitted.kind}`);
	const snapshot = admitted.snapshot;
	const session = createStageSession({ sessionEpoch: snapshot.sessionEpoch });
	session.replace(snapshot);
	const facade = createStageFacade({ snapshot, session });
	facade.acquireInspection('exclusive');
	facade.camera.evaluate(RECT, 1);
	const host = createStageAcceptanceHost({
		facade,
		sessionEpoch: snapshot.sessionEpoch,
		baseline: {
			revision: snapshot.acceptedRevision,
			source: project,
			canonicalJson: snapshot.canonicalJson,
			sourceContentId: snapshot.sourceContentId
		}
	});
	let services: StageAdapterServices | undefined;
	const registration = mountStageAdapter(facade, host, (port) => {
		services = port;
		return createAdapter(port);
	});
	if (registration.kind !== 'registered' || services === undefined) throw new Error('Layout adapter did not mount');
	return { facade, session, host, services, document, wallId, openingId };
}

/** A complete selection for one Wall fragment of the mounted source. */
function selectWall(facade: StageFacade, sourceId: string): void {
	const snapshot = facade.snapshot();
	const reference = {
		version: 1 as const,
		domain: 'layout' as const,
		revision: { kind: 'exact' as const, contentRevision: snapshot.domain.unitRevisions.layout },
		subject: { kind: 'wall' as const, id: sourceId },
		instancePath: [],
		location: {
			kind: 'layout-location' as const,
			levelId: snapshot.domain.layoutLevelId,
			structureInstancePath: []
		},
		componentId: null,
		capabilityId: null
	};
	const representation: PlanSourceRef = {
		sourceId,
		sourceKind: 'wall',
		generationId: snapshot.compileGeneration,
		stream: 'projected',
		subRef: null
	};
	facade.setSelection({
		ordered: [{ reference, representation }],
		primary: reference
	});
}

/** A complete selection for one Opening of the mounted source. */
function selectOpening(facade: StageFacade, openingId: string): void {
	const snapshot = facade.snapshot();
	const reference = {
		version: 1 as const,
		domain: 'layout' as const,
		revision: { kind: 'exact' as const, contentRevision: snapshot.domain.unitRevisions.layout },
		subject: { kind: 'opening' as const, id: openingId },
		instancePath: [],
		location: {
			kind: 'layout-location' as const,
			levelId: snapshot.domain.layoutLevelId,
			structureInstancePath: []
		},
		componentId: null,
		capabilityId: null
	};
	facade.setSelection({ ordered: [{ reference }], primary: reference });
}

function settle(facade: StageFacade, clockSeconds = 2): void {
	const result = facade.camera.evaluate(RECT, clockSeconds);
	if (result.kind !== 'evaluated') throw new Error(`the viewport did not evaluate: ${result.reason}`);
	facade.overlays();
	facade.tasks();
}

/** The projection of a world point on the level datum, in Stage-local CSS. */
function stageCss(facade: StageFacade, point: readonly [number, number]): readonly [number, number] {
	const id = facade.evaluationId();
	if (id === null) throw new Error('the mounted fixture has no evaluation');
	const projected = facade.projectWorld([point[0], ELEVATION, point[1]], id);
	if (projected.kind !== 'projected') throw new Error('the fixture point did not project');
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
}

/** Project a 3D wall-face point through the same settled Stage evaluation. */
function stageCssWorld(facade: StageFacade, point: readonly [number, number, number]): readonly [number, number] {
	const id = facade.evaluationId();
	if (id === null) throw new Error('the mounted fixture has no evaluation');
	const projected = facade.projectWorld(point, id);
	if (projected.kind !== 'projected') throw new Error('the fixture point did not project');
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
}

/** D2 — bend the mounted Wall at one centerline station through the real press path. */
async function bendWallAt(mounted: Mounted, distance: number): Promise<void> {
	selectWall(mounted.facade, mounted.wallId);
	settle(mounted.facade, 3);
	const frame = curvedWallFrame(acceptedLayout(mounted.facade), mounted.wallId);
	const station = frame === null ? null : curvedWallPointAt(frame, distance);
	const point: [number, number] = station === null ? [distance, 0] : [station.point[0], station.point[1]];
	const evaluationId = mounted.facade.evaluationId()!;
	const from = stageCss(mounted.facade, point);
	const to = stageCss(mounted.facade, [point[0], point[1] + 0.6]);
	expect(mounted.facade.pointerIntent({ phase: 'down', css: from, evaluationId, metaKey: true }).claimed).toBe(true);
	// The modifier is captured at pointer-down; releasing it mid-drag does not
	// turn the bend into a move.
	mounted.facade.pointerIntent({ phase: 'move', css: to, evaluationId });
	mounted.facade.pointerIntent({ phase: 'up', css: to, evaluationId });
	const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === mounted.wallId)!;
	const expected = wall.centerline.kind === 'cubic-chain' ? wall.centerline.knots.length + 1 : 1;
	await eventually(() => {
		const next = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === mounted.wallId)!;
		return next.centerline.kind === 'cubic-chain' && next.centerline.knots.length === expected;
	});
}

/** Click the first bend mark so the session names it active, as the creator would. */
async function activateFirstBendPoint(mounted: Mounted): Promise<void> {
	selectWall(mounted.facade, mounted.wallId);
	settle(mounted.facade, 4);
	const wall = acceptedLayout(mounted.facade).walls.find((candidate) => candidate.id === mounted.wallId)!;
	const knot = wall.centerline.kind === 'cubic-chain' ? wall.centerline.knots[0] : undefined;
	if (knot === undefined) throw new Error('the fixture has no bend point');
	const css = stageCss(mounted.facade, knot.point);
	const evaluationId = mounted.facade.evaluationId()!;
	expect(mounted.facade.pointerIntent({ phase: 'down', css, evaluationId }).claimed).toBe(true);
	mounted.facade.pointerIntent({ phase: 'up', css, evaluationId });
	await eventually(() =>
		mounted.facade.marks().some((candidate) => candidate.id === `layout-wall-knot:${knot.id}` && candidate.label === 'Active bend point')
	);
}

/**
 * R217.S15 — the length ray is the outward measure grip at the free end. Its
 * tip is Stage-local CSS, so pressing it exercises the real mark tier rather
 * than passing a handle id around it.
 */
/** The Wall's size chip reading as the Stage publishes it (A7.3). */
function sizeChipReading(mounted: Mounted): string | undefined {
	const chip = mounted.facade.marks().find((mark) => mark.id === 'layout-wall-size-chip');
	return chip?.descriptor.role === 'disclose' ? chip.descriptor.value : undefined;
}

/** The Wall's size disclosure is the one route to its length ray. */
function revealWallSize(mounted: Mounted): void {
	const chip = mounted.facade.marks().find(
		(candidate) => candidate.id === 'layout-wall-size-chip' && candidate.role === 'disclose'
	);
	if (chip === undefined) throw new Error('the Wall size chip is not admitted');
	if (!mounted.facade.activateDisclosure(chip.id)) throw new Error('the Wall size chip did not open');
}

function lengthRayPress(mounted: Mounted): [number, number] {
	revealWallSize(mounted);
	const mark = mounted.facade.marks().find((candidate) => candidate.id === 'layout-wall-length');
	if (mark?.tip === null || mark?.tip === undefined) throw new Error('the Wall length ray is not projected');
	return [mark.tip[0], mark.tip[1]];
}


function typedInstrument(mounted: Mounted): LayoutInstrument {
	selectWall(mounted.facade, mounted.wallId);
	const instrument = createLayoutInstrument({
		subject: { kind: 'wall', id: mounted.wallId },
		document: mounted.document,
		projectId: PROJECT_ID,
		contentRevision: mounted.facade.snapshot().domain.unitRevisions.layout,
		port: mounted.services.authoring
	});
	return instrument;
}

function acceptedLayout(facade: StageFacade): LayoutDocumentWallFirst {
	return stageEnvelope(facade.snapshot()).units.layout.data;
}

function wallPoints(document: LayoutDocumentWallFirst, wallId: string): {
	readonly start: readonly [number, number];
	readonly end: readonly [number, number];
	readonly length: number;
} {
	const frame = wallFrame(document, wallId);
	if (frame === null) throw new Error('the fixture wall has no straight frame');
	return { start: frame.start, end: frame.end, length: frame.length };
}

describe('typed Wall manipulation', () => {
	it('pairs the real typed Length writer with its installed operation, never a prior pointer commit', async () => {
		const target = globalThis as typeof globalThis & { __BISKIQ_PERF__?: { enabled: boolean }; __BISKIQ_PERF_RECORDS__?: PerfRecord[] };
		const mounted = await mount();
		target.__BISKIQ_PERF__ = { enabled: true };
		target.__BISKIQ_PERF_RECORDS__ = [{ name: 'command:commit', kind: 'mark', sequence: 0, time: 0 }];
		try {
			const instrument = typedInstrument(mounted);
			instrument.edit('length', '5');
			const dispatched = performance.now();
			expect(await instrument.commit('length')).toEqual({ kind: 'accepted' });
			const records = target.__BISKIQ_PERF_RECORDS__;
			const start = records.find((record) => record.name === 'command:instrument')!;
			const result = records.find((record) => record.name === 'accepted-result')!;
			expect(start.detail).toMatchObject({ taskKind: 'layout-wall-length', wallId: mounted.wallId, operationId: expect.any(String) });
			expect(result.detail).toMatchObject({ operationId: start.detail!.operationId, sourceContentId: mounted.facade.snapshot().sourceContentId });
			const ledger = { records, ticks: [result.time + 20], renderFrames: [{ surface: 'stage', sourceContentId: mounted.facade.snapshot().sourceContentId, start: result.time + 1, end: result.time + 2, triangles: 10 }], longTasks: [], events: [], navigationStart: 0, paints: {}, lcp: null };
			expect(typedLengthTiming(ledger, dispatched, mounted.wallId)).toMatchObject({ start: start.time, accepted: result.time, editorMs: result.time - start.time, presented: result.time + 20 });
			expect(typedLengthTiming({ ...ledger, records: records.filter((record) => record !== start) }, dispatched, mounted.wallId).editorMs).toBeNull();
			expect(typedLengthTiming({ ...ledger, records: records.map((record) => record === result ? { ...record, detail: { ...record.detail, operationId: 'other' } } : record) }, dispatched, mounted.wallId).accepted).toBeNull();
			expect(typedLengthTiming({ ...ledger, renderFrames: [{ ...ledger.renderFrames[0]!, sourceContentId: 'old' }] }, dispatched, mounted.wallId).presentedMs).toBeNull();
		} finally { delete target.__BISKIQ_PERF__; delete target.__BISKIQ_PERF_RECORDS__; }
	});

	it('records the actual resolved wall identity and distinguishes a failed pick', async () => {
		const mounted = await mount();
		const target = globalThis as typeof globalThis & { __BISKIQ_PERF__?: { enabled: boolean }; __BISKIQ_PERF_RECORDS__?: PerfRecord[] };
		target.__BISKIQ_PERF__ = { enabled: true };
		target.__BISKIQ_PERF_RECORDS__ = [];
		try {
			settle(mounted.facade);
			const frame = wallFrame(mounted.document, mounted.wallId)!;
			const css = stageCss(mounted.facade, [frame.start[0] * 0.75 + frame.end[0] * 0.25, frame.start[1] * 0.75 + frame.end[1] * 0.25]);
			const hit = mounted.facade.resolveSourceHit({ evaluationId: mounted.facade.evaluationId()!, css });
			expect(hit).toMatchObject({ kind: 'resolved', hit: { sourceKind: 'wall', sourceId: mounted.wallId } });
			expect(target.__BISKIQ_PERF_RECORDS__.at(-1)?.detail).toMatchObject({ outcome: 'resolved', sourceKind: 'wall', sourceId: mounted.wallId });
			mounted.facade.resolveSourceHit({ evaluationId: 'stale', css });
			expect(target.__BISKIQ_PERF_RECORDS__.at(-1)?.detail).toMatchObject({ outcome: 'failed', sourceId: null });
		} finally { delete target.__BISKIQ_PERF__; delete target.__BISKIQ_PERF_RECORDS__; }
	});

	it('honours the explicit fixed endpoint and writes exactly one history entry', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		const before = wallPoints(mounted.document, mounted.wallId);
		instrument.setFixedEndpoint('end');
		instrument.edit('length', '5');
		expect(await instrument.commit('length')).toEqual({ kind: 'accepted' });
		const after = wallPoints(acceptedLayout(mounted.facade), mounted.wallId);
		// `end` stays exactly where it was; `start` moves to keep the Wall 5 m long.
		expect(after.end[0]).toBeCloseTo(before.end[0], 9);
		expect(after.end[1]).toBeCloseTo(before.end[1], 9);
		expect(after.length).toBeCloseTo(5, 9);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('sets an exact angle in degrees and preserves the Wall length and identity', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		const before = wallPoints(mounted.document, mounted.wallId);
		instrument.setFixedEndpoint('start');
		instrument.edit('angle', '5');
		expect(await instrument.commit('angle')).toEqual({ kind: 'accepted' });
		const layout = acceptedLayout(mounted.facade);
		const frame = wallFrame(layout, mounted.wallId);
		if (frame === null) throw new Error('the accepted Wall lost its frame');
		expect(frame.length).toBeCloseTo(before.length, 9);
		expect((frame.angleRadians * 180) / Math.PI).toBeCloseTo(5, 6);
		// The Wall and its hosted Opening keep their identities.
		expect(layout.walls.some((wall) => wall.id === mounted.wallId)).toBe(true);
		expect(layout.openings.some((opening) => opening.id === mounted.openingId)).toBe(true);
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('translates rigidly from both deltas as one intent, then clears the deltas', async () => {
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
		// One gesture, one entry — not one entry per delta field.
		expect(mounted.host.history()).toMatchObject({ depth: 2, position: 1 });
		// The consumed deltas return to zero, so the next Enter cannot move again.
		expect(instrument.fields().find((field) => field.id === 'deltaX')?.text).toBe('0');
		expect(instrument.fields().find((field) => field.id === 'deltaZ')?.text).toBe('0');
	});

	it('never commits blank input on blur or Esc, and starts from an explicit start endpoint', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		expect(instrument.fixedEndpoint()).toBe('start');
		const port = { ...mounted.services.authoring, accept: async () => { throw new Error('no write expected'); } };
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

	it('rejects a shared-Junction-invalid angle atomically and keeps every identity', async () => {
		const mounted = await mount();
		const instrument = typedInstrument(mounted);
		const layout = acceptedLayout(mounted.facade);
		const wallsBefore = layout.walls.map((wall) => wall.id);
		const junctionsBefore = layout.junctions.map((junction) => `${junction.id}:${junction.point.join(',')}`);
		const before = wallPoints(mounted.document, mounted.wallId);
		instrument.setFixedEndpoint('start');
		// 90° folds this Wall onto its shared west boundary: the candidate is not a
		// valid enclosure, and the retained planner must refuse rather than clip.
		instrument.edit('angle', '90');
		const outcome = await instrument.commit('angle');
		expect(outcome.kind).toBe('refused');
		const after = acceptedLayout(mounted.facade);
		expect(after.walls.map((wall) => wall.id)).toEqual(wallsBefore);
		expect(after.junctions.map((junction) => `${junction.id}:${junction.point.join(',')}`)).toEqual(junctionsBefore);
		expect(wallPoints(after, mounted.wallId).end[1]).toBeCloseTo(before.end[1], 12);
		expect(mounted.host.history()).toMatchObject({ depth: 1, position: 0 });
	});

	it('accepts the exact typed bound and refuses larger geometry without source or history', async () => {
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

		// The Card's disclosed Junction coordinates are the same envelope: a typed
		// X that would stretch the Wall past the limit is refused by the same
		// shared-Junction planner.
		instrument.edit('endX', String(MAX_LAYOUT_DIMENSION_METERS + 100));
		expect(await instrument.commit('endX')).toMatchObject({
			kind: 'refused',
			code: 'dimension_out_of_range',
			message: LAYOUT_DIMENSION_LIMIT_MESSAGE
		});

		expect(acceptedLayout(mounted.facade)).toEqual(before);
		expect(mounted.host.history()).toEqual(historyAfterUndo);
	});
});
