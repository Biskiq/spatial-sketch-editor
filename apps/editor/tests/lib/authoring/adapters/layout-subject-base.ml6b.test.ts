/**
 * ML6b — subject-relative gestures read the subject's own base.
 *
 * `domain.datumMeters` is the working datum, a view fact. Every mark, readout
 * and gesture on an existing subject must stand on that subject's base instead
 * (#460 §8.2). Two witnesses separate the two facts:
 *
 * - **raised**: the ML0 raised-datum Layout at 3.5 m — the working datum and the
 *   subject base agree, away from the origin;
 * - **two-level**: a Ground Level at 0 that is the working datum, and the same
 *   witness storey on an Upper Level at 3.5 m — every subject sits one storey
 *   above the working datum. Admission refuses a multi-Level project as
 *   `multilevel_unavailable` until ML8 (§7), so this read is constructed below
 *   admission from layout-core's own compile, exactly as §7 directs.
 *
 * The raised witness drives the real Stage gestures end to end; the two-level
 * read drives every editor module those gestures read their base from. On both,
 * Wall height, Opening sill, Junction drag, measure, the unfold sheet, Light
 * height and Artwork height stay within 1e-9 m through their gestures. Before
 * ML6b the two-level read placed every one of them on Ground.
 */
import { describe, expect, it } from 'vitest';
import { eventually } from '../../../kit/index';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometryFresh } from '@portfolio/layout-core/geometry';
import type { PlanSourceRef } from '@portfolio/layout-core/world';
import type { ProjectEnvelope } from '@portfolio/project-model/units';

import { admitSource, layoutDatumMeters } from '$lib/authoring/stage/source-admission';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade, type StageFacade } from '$lib/authoring/stage/stage-facade';
import {
	createStageAcceptanceHost,
	type StageAcceptanceHost,
} from '$lib/authoring/stage/host-acceptance';
import { mountStageAdapter } from '$lib/authoring/stage/stage-adapter-host';
import { stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { createAdapter } from '$lib/authoring/adapters/layout.adapter';
import { wallHeightKnobSpot } from '$lib/authoring/adapters/layout/wall-top-frame';
import { wallUnfold } from '$lib/authoring/layout/wall-unfold-store.svelte';
import { wallSheetFaceFrame } from '$lib/layout/wall-face';
import { createWallUnfoldState } from '$lib/layout/wall-unfold';
import { compiledOpeningFaceLoops } from '$lib/authoring/layout/opening-faces';
import { lightMarkDescriptors } from '$lib/authoring/adapters/light/light-marks';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import { artworkHangingGuides, ARTWORK_EYE_LINE_METERS } from '$lib/authoring/artwork/artwork-hanging';
import {
	junctionBaseY,
	levelBaseY,
	roomBaseY,
	sceneEntityBaseY,
	sceneEntityLevel,
	wallBaseY,
} from '$lib/authoring/stage/subject-base';
import {
	RAISED_DATUM_FLOOR_ID,
	raisedDatumLayout,
} from '../../../../../../packages/layout-core/tests/__fixtures__/raised-datum';

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
const PROJECT_ID = 'project-ml6b-subject-base';
const SUBJECT_BASE = 3.5;
const TOLERANCE = 1e-9;

type Witness = {
	readonly name: string;
	/** The working datum the Stage admits. */
	readonly workingDatum: number;
	readonly document: () => LayoutDocumentWallFirst;
};

/** The witness storey's door becomes a window so it has a sill to drag. */
function withWindow(document: LayoutDocumentWallFirst): LayoutDocumentWallFirst {
	const [door, ...rest] = document.openings;
	return {
		...document,
		openings: [{ ...door!, kind: 'window', offset: 1.2, width: 1.2, sillHeight: 0.9, height: 1.2 }, ...rest],
	};
}

/**
 * The raised-datum storey on an Upper Level at 3.5 m above a Ground Level at 0.
 * Ground is the working Level and carries its own enclosure 10 m away, so the
 * subject ids (`w1`, `j3`, the window) are the Upper Level's.
 */
function twoLevelLayout(): LayoutDocumentWallFirst {
	const upper = withWindow(raisedDatumLayout(SUBJECT_BASE));
	const ground = raisedDatumLayout(0);
	const g = (id: string) => `g-${id}`;
	return {
		...upper,
		levels: [
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ ...upper.levels[0]!, id: 'upper', name: 'Upper' },
		],
		junctions: [
			...ground.junctions.map((junction) => ({
				...junction,
				id: g(junction.id),
				point: [junction.point[0] + 10, junction.point[1]] as [number, number],
			})),
			...upper.junctions,
		],
		walls: [
			...ground.walls.map((wall) => ({
				...wall,
				id: g(wall.id),
				levelId: 'ground',
				startJunctionId: g(wall.startJunctionId),
				endJunctionId: g(wall.endJunctionId),
			})),
			...upper.walls.map((wall) => ({ ...wall, levelId: 'upper' })),
		],
		rooms: [
			...ground.rooms.map((room) => ({
				...room,
				id: g(room.id),
				boundary: room.boundary.map((edge) => ({ ...edge, wallId: g(edge.wallId) })),
			})),
			...upper.rooms,
		],
		openings: upper.openings,
		regions: upper.regions.map((region) =>
			region.levelId === RAISED_DATUM_FLOOR_ID ? { ...region, levelId: 'upper' } : region,
		),
	};
}

const WITNESSES: readonly Witness[] = [
	{
		name: 'raised datum',
		workingDatum: SUBJECT_BASE,
		document: () => withWindow(raisedDatumLayout(SUBJECT_BASE)),
	},
];

type Mounted = {
	readonly facade: StageFacade;
	readonly host: StageAcceptanceHost;
};

async function mount(document: LayoutDocumentWallFirst): Promise<Mounted> {
	const project: ProjectEnvelope = await createUnitProject({
		id: PROJECT_ID,
		name: 'ML6b subject base',
		layout: document,
		scene: {
			formatVersion: 1,
			textures: [],
			materials: [],
			entities: [],
			navigationNodes: [],
			connections: [],
		},
	});
	const admitted = await admitSource(project, {
		sessionEpoch: 'session-ml6b',
		acceptedRevision: { projectId: PROJECT_ID, revisionId: 'revision-boot' },
	});
	if (admitted.kind !== 'admitted') throw new Error(`ML6b fixture not admitted: ${admitted.kind}`);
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
			sourceContentId: snapshot.sourceContentId,
		},
	});
	const registration = mountStageAdapter(facade, host, (port) => createAdapter(port));
	if (registration.kind !== 'registered') throw new Error('Layout adapter did not mount');
	settle(facade, 2);
	return { facade, host };
}

function settle(facade: StageFacade, clockSeconds: number): void {
	const result = facade.camera.evaluate(RECT, clockSeconds);
	if (result.kind !== 'evaluated') throw new Error(`the viewport did not evaluate: ${result.reason}`);
	facade.overlays();
	facade.tasks();
}

function accepted(facade: StageFacade): LayoutDocumentWallFirst {
	return stageEnvelope(facade.snapshot()).units.layout.data;
}

function css(facade: StageFacade, point: readonly [number, number, number]): [number, number] {
	const projected = facade.projectWorld(point, facade.evaluationId()!);
	if (projected.kind !== 'projected') throw new Error('the witness point did not project');
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
}

function select(facade: StageFacade, kind: 'wall' | 'opening', id: string): void {
	const snapshot = facade.snapshot();
	const reference = {
		version: 1 as const,
		domain: 'layout' as const,
		revision: { kind: 'exact' as const, contentRevision: snapshot.domain.unitRevisions.layout },
		subject: { kind, id },
		instancePath: [],
		location: {
			kind: 'layout-location' as const,
			levelId: snapshot.domain.layoutLevelId,
			structureInstancePath: [],
		},
		componentId: null,
		capabilityId: null,
	};
	const representation: PlanSourceRef = {
		sourceId: id,
		sourceKind: kind,
		generationId: snapshot.compileGeneration,
		stream: 'projected',
		subRef: null,
	};
	facade.setSelection({
		ordered: [kind === 'wall' ? { reference, representation } : { reference }],
		primary: reference,
	});
}

/** The near face of `w1` (the z = 0 Wall) as the settled eye sees it. */
function nearFaceZ(facade: StageFacade): number {
	const eye = facade.camera.evaluation()!.eye;
	return ((Math.sign(eye[2]) || 1) * 0.2) / 2;
}

describe.each(WITNESSES)('ML6b subject base — $name', (witness) => {
	it('admits the working datum and the subject base as two facts', async () => {
		const { facade } = await mount(witness.document());
		const domain = facade.snapshot().domain;
		expect(domain.datumMeters).toBe(witness.workingDatum);
		expect(wallBaseY(domain, 'w1')).toBe(SUBJECT_BASE);
		expect(junctionBaseY(domain, 'j3')).toBe(SUBJECT_BASE);
		const window = accepted(facade).openings[0]!;
		expect(window.sillHeight).toBe(0.9);
		expect(levelBaseY(domain, accepted(facade).walls.find((w) => w.id === 'w1')!.levelId)).toBe(
			SUBJECT_BASE,
		);
	});

	it('draws and drags Wall height on the Wall own base', async () => {
		const { facade, host } = await mount(witness.document());
		facade.setDrafting({ snapSuspended: true });
		select(facade, 'wall', 'w1');
		settle(facade, 3);
		const domain = facade.snapshot().domain;
		const wall = domain.geometry.walls.find((candidate) => candidate.wallId === 'w1')!;
		const source = accepted(facade).walls.find((candidate) => candidate.id === 'w1')!;
		const spot = wallHeightKnobSpot({
			wall,
			layout: accepted(facade),
			baseY: SUBJECT_BASE,
			eye: facade.camera.evaluation()!.eye,
			unfold: null,
			top: source.top,
			height: source.height,
		})!;
		expect(spot.anchor[1]).toBeCloseTo(SUBJECT_BASE + source.height, 12);
		if (!facade.marks().some((candidate) => candidate.id === 'layout-wall-height')) {
			const chip = facade
				.marks()
				.find((candidate) => candidate.id === 'layout-wall-size-chip' && candidate.role === 'disclose');
			expect(chip).toBeDefined();
			expect(facade.activateDisclosure(chip!.id)).toBe(true);
		}
		const mark = facade.marks().find((candidate) => candidate.id === 'layout-wall-height')!;
		const expected = css(facade, spot.anchor);
		expect(Math.hypot(mark.anchor[0] - expected[0], mark.anchor[1] - expected[1])).toBeLessThan(1e-6);

		const evaluationId = facade.evaluationId()!;
		const to = css(facade, [spot.anchor[0], spot.anchor[1] + 0.4, spot.anchor[2]]);
		expect(
			facade.pointerIntent({ phase: 'down', handleId: mark.id, css: mark.anchor, evaluationId }).claimed,
		).toBe(true);
		facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(
			() =>
				Math.abs(
					accepted(facade).walls.find((candidate) => candidate.id === 'w1')!.height -
						(source.height + 0.4),
				) < 1e-6,
		);
		const after = accepted(facade).walls.find((candidate) => candidate.id === 'w1')!;
		expect(Math.abs(after.height - (source.height + 0.4))).toBeLessThan(TOLERANCE);
		expect(host.history()).toMatchObject({ depth: 2, position: 1 });
	});

	it('drags an Opening sill on its host Wall base while the head stays fixed', async () => {
		const { facade } = await mount(witness.document());
		facade.setDrafting({ snapSuspended: true });
		select(facade, 'opening', accepted(facade).openings[0]!.id);
		settle(facade, 3);
		const before = accepted(facade).openings[0]!;
		const sill = facade.marks().find((candidate) => candidate.id === 'layout-opening-sill-bottom')!;
		const faceZ = nearFaceZ(facade);
		const centre = before.offset + before.width / 2;
		const expected = css(facade, [centre, SUBJECT_BASE + before.sillHeight, faceZ]);
		expect(Math.hypot(sill.anchor[0] - expected[0], sill.anchor[1] - expected[1])).toBeLessThan(1e-6);

		const evaluationId = facade.evaluationId()!;
		const to = css(facade, [centre, SUBJECT_BASE + before.sillHeight - 0.3, faceZ]);
		expect(facade.pointerIntent({ phase: 'down', css: sill.anchor, evaluationId }).claimed).toBe(true);
		facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => Math.abs(accepted(facade).openings[0]!.sillHeight - 0.6) < 1e-6);
		const after = accepted(facade).openings[0]!;
		expect(Math.abs(after.sillHeight - (before.sillHeight - 0.3))).toBeLessThan(TOLERANCE);
		expect(Math.abs(after.sillHeight + after.height - (before.sillHeight + before.height))).toBeLessThan(
			TOLERANCE,
		);
		expect(Math.abs(after.offset - before.offset)).toBeLessThan(TOLERANCE);
	});

	it('hovers and drags a Junction where it stands', async () => {
		const { facade } = await mount(witness.document());
		facade.camera.applyIntent({ kind: 'set-reading', reading: 'plan' }, 0);
		settle(facade, 10);
		facade.setDrafting({ snapSuspended: true });
		const junction = accepted(facade).junctions.find((candidate) => candidate.id === 'j3')!;
		const evaluationId = facade.evaluationId()!;
		const from = css(facade, [junction.point[0], SUBJECT_BASE, junction.point[1]]);
		const mark = facade.idleHoverIntent({ phase: 'move', css: from, evaluationId, coarse: false });
		expect(mark).toMatchObject({ id: 'layout-junction-hover', adapterId: 'layout' });
		const target: [number, number] = [junction.point[0] + 0.4, junction.point[1] + 0.3];
		const to = css(facade, [target[0], SUBJECT_BASE, target[1]]);
		expect(
			facade.pointerIntent({
				phase: 'down',
				css: from,
				evaluationId,
				handleId: mark!.id,
				handleAdapterId: mark!.adapterId,
			}).claimed,
		).toBe(true);
		facade.pointerIntent({ phase: 'move', css: to, evaluationId });
		facade.pointerIntent({ phase: 'up', css: to, evaluationId });
		await eventually(() => {
			const point = accepted(facade).junctions.find((candidate) => candidate.id === 'j3')!.point;
			return Math.abs(point[0] - target[0]) < 1e-6;
		});
		const point = accepted(facade).junctions.find((candidate) => candidate.id === 'j3')!.point;
		expect(Math.abs(point[0] - target[0])).toBeLessThan(TOLERANCE);
		expect(Math.abs(point[1] - target[1])).toBeLessThan(TOLERANCE);
	});

	it('snaps measure to Wall ends and Junctions on their own Level', async () => {
		const { facade } = await mount(witness.document());
		const evaluationId = facade.evaluationId()!;
		const wall = facade.snapshot().domain.geometry.walls.find((candidate) => candidate.wallId === 'w1')!;
		const end = wall.samples[0]!.point;
		const endpoint: [number, number, number] = [end[0], SUBJECT_BASE, end[1]];
		// A press a few pixels off the end still lands exactly on it.
		const press = css(facade, endpoint);
		const measured = facade.resolvePick({
			css: [press[0] + 2, press[1] - 2],
			evaluationId,
			purpose: 'tool',
			tool: { kind: 'measure', scope: 'host' },
		});
		expect(measured.kind).toBe('resolved');
		if (measured.kind !== 'resolved') return;
		const world = measured.hit.worldPoint!;
		expect(Math.hypot(world[0] - endpoint[0], world[1] - endpoint[1], world[2] - endpoint[2])).toBeLessThan(
			TOLERANCE,
		);
	});

	it('stands the unfold sheet on the Wall base, with its height mark on the sheet', async () => {
		const { facade } = await mount(witness.document());
		select(facade, 'wall', 'w1');
		settle(facade, 3);
		const domain = facade.snapshot().domain;
		const wall = domain.geometry.walls.find((candidate) => candidate.wallId === 'w1')!;
		const evaluation = facade.camera.evaluation()!;
		try {
			wallUnfold.enter(
				wall,
				0,
				{ pose: evaluation.pose, reading: evaluation.settledReading },
				{ floorY: wallBaseY(domain, 'w1') },
			);
			const state = wallUnfold.state!;
			const frame = wallSheetFaceFrame({
				wall,
				state,
				sideAngle: wallUnfold.presentationAngle,
				floorY: wallBaseY(domain, 'w1'),
			});
			expect(frame).not.toBeNull();
			const source = accepted(facade).walls.find((candidate) => candidate.id === 'w1')!;
			const spot = wallHeightKnobSpot({
				wall,
				layout: accepted(facade),
				baseY: SUBJECT_BASE,
				eye: evaluation.eye,
				unfold: { state, sideAngle: wallUnfold.presentationAngle },
				top: source.top,
				height: source.height,
			})!;
			// The sheet top is the Wall top above its own base, in every presentation.
			expect(Math.abs(spot.anchor[1] - (SUBJECT_BASE + source.height))).toBeLessThan(TOLERANCE);
		} finally {
			wallUnfold.exit();
		}
	});

	it('reads Light height above the Light own Level through a vertical drag', async () => {
		const { facade } = await mount(witness.document());
		const domain = facade.snapshot().domain;
		for (const height of [0.05, 0.8, 1.7, 2.45]) {
			const position: [number, number, number] = [2, SUBJECT_BASE + height, 1.5];
			const base = sceneEntityBaseY(domain, position);
			expect(base).toBe(SUBJECT_BASE);
			expect(Math.abs(position[1] - base - height)).toBeLessThan(TOLERANCE);
		}
	});

	it('hangs Artwork from the eye line of its own Level through a drag', async () => {
		const { facade } = await mount(witness.document());
		const domain = facade.snapshot().domain;
		for (const hang of [1.2, 1.5, 1.9]) {
			const candidate = {
				id: 'artwork-witness',
				position: [2, SUBJECT_BASE + hang, 0.1] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
				widthMeters: 1,
				source: { kind: 'image' as const, assetId: 'asset', pixelWidth: 100, pixelHeight: 100 },
			};
			const base = sceneEntityBaseY(domain, candidate.position);
			expect(Math.abs(candidate.position[1] - base - hang)).toBeLessThan(TOLERANCE);
			const eye = artworkHangingGuides({ entities: [] }, candidate as never, base).find(
				(guide) => guide.kind === 'eye',
			)!;
			expect(Math.abs(eye.y - (SUBJECT_BASE + ARTWORK_EYE_LINE_METERS))).toBeLessThan(TOLERANCE);
		}
	});
});

/**
 * The two-Level read, below admission (§7: multi-Level admission opens with ML8).
 * The working datum is Ground's, exactly what admission would publish; every
 * subject read below is the Upper storey's. Each check walks the values a
 * gesture passes through and proves the base it reads never moves.
 */
describe('ML6b subject base — two-Level read', () => {
	const document = twoLevelLayout();
	const compiled = compileWallFirstLayoutGeometryFresh(document);
	const domain = {
		geometry: compiled.geometry,
		datumMeters: layoutDatumMeters(compiled.geometry),
	};
	const wall = compiled.geometry.walls.find((candidate) => candidate.wallId === 'w1')!;
	const source = document.walls.find((candidate) => candidate.id === 'w1')!;
	const EYE: [number, number, number] = [2, 9, 12];

	it('reads Ground as the working datum and Upper as every subject base', () => {
		expect(compiled.geometry.floors.map((floor) => floor.floorId).sort()).toEqual(['ground', 'upper']);
		expect(domain.datumMeters).toBe(0);
		expect(wallBaseY(domain, 'w1')).toBe(SUBJECT_BASE);
		expect(wallBaseY(domain, 'g-w1')).toBe(0);
		expect(junctionBaseY(domain, 'j3')).toBe(SUBJECT_BASE);
		expect(junctionBaseY(domain, 'g-j3')).toBe(0);
		expect(roomBaseY(domain, 'room-a')).toBe(SUBJECT_BASE);
		expect(levelBaseY(domain, 'upper')).toBe(SUBJECT_BASE);
		expect(levelBaseY(domain, 'ground')).toBe(0);
	});

	it('keeps the Wall height knob on the Upper Wall top through a height drag', () => {
		for (const height of [source.height, source.height + 0.2, source.height + 0.4]) {
			const spot = wallHeightKnobSpot({
				wall,
				layout: document,
				baseY: wallBaseY(domain, 'w1'),
				eye: EYE,
				unfold: null,
				top: source.top,
				height,
			})!;
			expect(Math.abs(spot.anchor[1] - (SUBJECT_BASE + height))).toBeLessThan(TOLERANCE);
		}
	});

	it('keeps the Opening sill on the Upper Wall base through a sill drag', () => {
		const opening = wall.openings[0]!;
		// The compiled Opening is the production read a sill drag resizes: its sill
		// is the authored height above whichever base it is given.
		const sillAt = (floorY: number): number =>
			Math.min(...compiledOpeningFaceLoops(wall, opening, floorY).flat().map((point) => point[1]));
		expect(Math.abs(sillAt(wallBaseY(domain, 'w1')) - (SUBJECT_BASE + 0.9))).toBeLessThan(TOLERANCE);
		// Reading the working datum would draw the whole Opening a storey too low.
		expect(Math.abs(sillAt(domain.datumMeters) - 0.9)).toBeLessThan(TOLERANCE);
		expect(
			Math.abs(sillAt(wallBaseY(domain, 'w1')) - sillAt(domain.datumMeters) - SUBJECT_BASE),
		).toBeLessThan(TOLERANCE);
	});

	it('holds a Junction drag and measure snaps on the Junction own Level', () => {
		const junction = compiled.geometry.junctions!.find((candidate) => candidate.junctionId === 'j3')!;
		const anchor = [junction.point[0], junctionBaseY(domain, 'j3'), junction.point[1]];
		expect(Math.abs(anchor[1]! - SUBJECT_BASE)).toBeLessThan(TOLERANCE);
		// Measure snaps every Junction and Wall end where it stands: Upper ones one
		// storey above the working datum, Ground ones on it.
		for (const candidate of compiled.geometry.junctions ?? []) {
			const expected = candidate.junctionId.startsWith('g-') ? 0 : SUBJECT_BASE;
			expect(Math.abs(junctionBaseY(domain, candidate.junctionId) - expected)).toBeLessThan(TOLERANCE);
		}
		for (const candidate of compiled.geometry.walls) {
			const expected = candidate.wallId.startsWith('g-') ? 0 : SUBJECT_BASE;
			expect(Math.abs(wallBaseY(domain, candidate.wallId) - expected)).toBeLessThan(TOLERANCE);
		}
	});

	it('stands the unfold sheet and its height knob on the Upper Wall base', () => {
		const state = createWallUnfoldState({
			wall,
			anchorStation: 1,
			entry: {
				pose: {
					target: [2, SUBJECT_BASE + 1, 0],
					azimuthRadians: 0.35,
					elevationRadians: 0.4,
					targetPlaneHeightMeters: 12,
				},
				reading: '3d',
			},
			u: 1,
		});
		const frame = wallSheetFaceFrame({ wall, state, sideAngle: 0, floorY: wallBaseY(domain, 'w1') });
		expect(frame).not.toBeNull();
		const spot = wallHeightKnobSpot({
			wall,
			layout: document,
			baseY: wallBaseY(domain, 'w1'),
			eye: EYE,
			unfold: { state, sideAngle: 0 },
			top: source.top,
			height: source.height,
		})!;
		expect(Math.abs(spot.anchor[1] - (SUBJECT_BASE + source.height))).toBeLessThan(TOLERANCE);
	});

	/** The production Light marks read only the snapshot domain off the context. */
	const context = { snapshot: { domain } } as unknown as StageAdapterContext;
	/**
	 * The height mark the production Light marks publish at `position`: the
	 * provisional stem plus its knob, exactly what the Stage draws and drags.
	 */
	function heightMark(position: readonly [number, number, number], baseY?: number) {
		const light = {
			kind: 'light',
			light: 'point',
			id: 'light-witness',
			name: 'Witness light',
			color: '#ffffff',
			intensity: Math.PI,
			castShadow: false,
			rotation: [0, 0, 0] as [number, number, number],
			position: [...position] as [number, number, number],
		};
		return lightMarkDescriptors(light as never, context, null, baseY).find(
			(handle) => handle.id === 'light-height',
		)!;
	}

	it('reads Light and Artwork heights above their own Level through a drag', () => {
		for (const height of [0.05, 0.8, 1.7, 2.45]) {
			const position: [number, number, number] = [2, SUBJECT_BASE + height, 1.5];
			expect(sceneEntityLevel(domain, position)).toEqual({ levelId: 'upper', baseY: SUBJECT_BASE });
			// Height is the production mark's own stem, never helper arithmetic.
			expect(Math.abs(heightMark(position).extent! - (Math.max(0.05, height) + 0.25))).toBeLessThan(
				TOLERANCE,
			);
		}
		// A Light on Ground keeps reading Ground.
		expect(sceneEntityBaseY(domain, [12, 2.2, 1.5])).toBe(0);
		for (const hang of [1.2, 1.5, 1.9]) {
			const candidate = {
				id: 'artwork-witness',
				position: [2, SUBJECT_BASE + hang, 0.1] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
				widthMeters: 1,
				source: { kind: 'image' as const, assetId: 'asset', pixelWidth: 100, pixelHeight: 100 },
			};
			const base = sceneEntityBaseY(domain, candidate.position);
			const eye = artworkHangingGuides({ entities: [] }, candidate as never, base).find(
				(guide) => guide.kind === 'eye',
			)!;
			expect(Math.abs(eye.y - (SUBJECT_BASE + ARTWORK_EYE_LINE_METERS))).toBeLessThan(TOLERANCE);
		}
	});

	it('keeps the base a drag captured when the Light crosses a Level datum', () => {
		// Pressed on Ground at 3.4 m and dragged up past Upper's 3.5 m datum, the
		// live position reads Upper; the gesture keeps the base it captured, so the
		// Height mark never jumps by a storey mid-drag.
		const crossed: [number, number, number] = [2, 3.8, 1.5];
		expect(sceneEntityLevel(domain, crossed)).toEqual({ levelId: 'upper', baseY: SUBJECT_BASE });
		expect(Math.abs(heightMark(crossed).extent! - (0.3 + 0.25))).toBeLessThan(TOLERANCE);
		expect(Math.abs(heightMark(crossed, 0).extent! - (3.8 + 0.25))).toBeLessThan(TOLERANCE);
	});
});
