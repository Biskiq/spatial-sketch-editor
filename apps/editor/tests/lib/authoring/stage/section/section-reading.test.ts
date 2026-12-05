/**
 * T1 SL3c — the Section reading's pure layers.
 *
 * Frame and N16, the evaluation memo, the Paper mapping, the pick and its
 * occluder, dimensions, Reveal and the press guard. The rendered sheet is A-S1
 * (`perf/flows/t1-sl3c-section-sheet.spec.ts`); the merged-mesh differential is
 * `section-n13.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import {
	evaluateLayoutSection,
	type SectionEvaluation,
	type SectionFragment,
	type SectionParameters,
	type SectionVec2,
} from '@portfolio/layout-core/world';
import {
	createViewportCameraState,
	evaluateViewport,
	facePoseFromBounds,
	projectWorld,
	pointerRay,
	type InspectionPose,
	type ViewportEvaluation,
	type ViewportRect,
} from '@portfolio/camera-core/viewport';
import {
	sectionBasis,
	sectionFaceOf,
	sectionFrameOf,
	sectionLocalPoint,
	sectionRayOnSheet,
	sectionWorldPoint,
} from '$lib/authoring/stage/section/section-frame';
import {
	createSectionEvaluator,
	sectionParameterKey,
} from '$lib/authoring/stage/section/section-evaluation';
import { sectionPaperDrawing } from '$lib/authoring/stage/section/paper-section';
import { paperMarkSet } from '$lib/authoring/stage/paper-marks';
import { createSectionSheetScene } from '$lib/authoring/stage/section/section-sheet-scene';
import {
	sectionDimensionMarks,
	sectionSourceBaseMeters,
} from '$lib/authoring/stage/section/section-dimensions';
import { withSectionPick } from '$lib/authoring/stage/section/section-pick';
import { SECTION_EDIT_REFUSAL } from '$lib/authoring/stage/section/section-contracts';
import { resolveStagePick } from '$lib/authoring/stage/stage-pick';
import type { StageAdapterContext, StagePickQuery } from '$lib/authoring/stage/stage-facade';
import {
	sectionPressClaim,
	sectionPressClaimForEvent,
} from '$lib/authoring/stage/section/section-press';
import {
	setPresentedSection,
	type PresentedSection,
} from '$lib/authoring/stage/section/section-resolved';
import { formatMeters } from '$lib/authoring/stage/stage-drafting';

import { raisedDatumLayout } from '../../../../../../../packages/layout-core/tests/__fixtures__/raised-datum';

const RECT: ViewportRect = { left: 0, top: 0, width: 900, height: 600, devicePixelRatio: 1 };
const GEN = { generationId: 'gen-sl3c' };
const TAU = Math.PI * 2;

function rectangleDocument(): LayoutDocumentWallFirst {
	const corners: Array<[string, number, number]> = [
		['j1', 0, 0],
		['j2', 4, 0],
		['j3', 4, 3],
		['j4', 0, 3],
	];
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor-1', name: 'Floor 1', elevation: 0 }],
		junctions: corners.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 })),
		walls: (
			[
				['w1', 'j1', 'j2'],
				['w2', 'j2', 'j3'],
				['w3', 'j3', 'j4'],
				['w4', 'j4', 'j1'],
			] as const
		).map(([id, startJunctionId, endJunctionId]) => ({
			id,
			levelId: 'floor',
			startJunctionId,
			endJunctionId,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' } as const,
			centerline: { kind: 'line' } as const,
		})),
		rooms: [
			{
				id: 'room-a',
				name: 'Room A',
				boundary: [
					{ wallId: 'w1', direction: 'forward' },
					{ wallId: 'w2', direction: 'forward' },
					{ wallId: 'w3', direction: 'forward' },
					{ wallId: 'w4', direction: 'forward' },
				] as const,
				virtualEdges: [],
				overhead: 'closed',
			},
		],
		openings: [
			{
				id: 'door-1',
				wallId: 'w1',
				kind: 'door',
				offset: 1,
				width: 0.9,
				height: 2.1,
				sillHeight: 0,
				profile: 'rectangular',
			},
			{
				id: 'window-1',
				wallId: 'w1',
				kind: 'window',
				offset: 2.5,
				width: 0.7,
				height: 1.2,
				sillHeight: 1,
				profile: 'rectangular',
			},
		],
		objects: [],
		voids: [],
		regions: [],
	};
}

function compiledFrom(document: LayoutDocumentWallFirst): CompiledLayoutGeometry {
	const result = compileWallFirstLayoutGeometry(document);
	expect(result.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	return result.geometry;
}

function compiled(): CompiledLayoutGeometry {
	return compiledFrom(rectangleDocument());
}

function parameters(overrides: Partial<SectionParameters> = {}): SectionParameters {
	return {
		origin: [2, 0],
		along: [0, 1],
		normal: [1, 0],
		halfLength: 0.5,
		depthMeters: 4,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
		...overrides,
	};
}

function evaluated(
	geometry: CompiledLayoutGeometry,
	overrides: Partial<SectionParameters> = {},
): SectionEvaluation {
	const result = evaluateLayoutSection(geometry, parameters(overrides), GEN);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	return result.section;
}

function cameraOf(pose: InspectionPose): ViewportEvaluation {
	const state = createViewportCameraState({
		outputId: 'output-sl3c',
		sessionEpoch: 'session-sl3c',
		sourceRevision: 'content-sl3c',
		reading: '3d',
		pose,
		sceneRadiusMeters: 10,
	});
	const result = evaluateViewport(state, RECT, 0, 1);
	if (result.kind !== 'evaluated') throw new Error(result.reason);
	return result.evaluation;
}

function sheetPose(section: SectionParameters, lookAway = false): InspectionPose {
	const frame = sectionFrameOf(section);
	const vMin = 0;
	const vMax = 3;
	const points = [
		sectionWorldPoint(frame, -2, vMin),
		sectionWorldPoint(frame, 2, vMin),
		sectionWorldPoint(frame, 2, vMax),
		sectionWorldPoint(frame, -2, vMax),
	];
	const min = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]!))) as [
		number,
		number,
		number,
	];
	const max = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis]!))) as [
		number,
		number,
		number,
	];
	const look: [number, number, number] = lookAway
		? [section.normal[0], 0, section.normal[1]]
		: [-section.normal[0], 0, -section.normal[1]];
	const pose = facePoseFromBounds({
		bounds: { min, max },
		look,
		rect: RECT,
	});
	if (pose === null) throw new Error('camera-core refused the sheet frame');
	return pose;
}

function cssOf(world: readonly [number, number, number], evaluation: ViewportEvaluation) {
	const projected = projectWorld(world, evaluation, evaluation.token);
	if (projected.kind !== 'projected') throw new Error(JSON.stringify(projected));
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top] as const;
}

function presented(
	geometry: CompiledLayoutGeometry,
	overrides: Partial<SectionParameters> = {},
	xray: readonly string[] = [],
): { section: PresentedSection; evaluation: ViewportEvaluation; camera: ViewportEvaluation } {
	const section = evaluated(geometry, overrides);
	const frame = sectionFrameOf(section.parameters);
	const face = sectionFaceOf(section.parameters, { min: 0, max: 3 });
	const camera = cameraOf(sheetPose(section.parameters));
	const css = [
		[face.uMin, face.vMin],
		[face.uMax, face.vMin],
		[face.uMax, face.vMax],
		[face.uMin, face.vMax],
	].map(([u, v]) => cssOf(sectionWorldPoint(frame, u!, v!), camera));
	return {
		section: { evaluation: section, frame, face, css, xrayIds: new Set(xray) },
		evaluation: camera,
		camera,
	};
}

function queryAt(
	section: PresentedSection,
	camera: ViewportEvaluation,
	world: readonly [number, number, number],
	purpose: 'select' | 'hover' | 'tool' = 'select',
): StagePickQuery {
	return {
		evaluationId: 'eval-sl3c',
		css: cssOf(world, camera),
		purpose,
		tool: purpose === 'tool' ? { kind: 'measure', scope: 'domain' } : null,
		coarse: false,
	};
}

const contextOf = (camera: ViewportEvaluation) =>
	({ evaluation: camera, snapshot: null }) as unknown as Pick<
		StageAdapterContext,
		'evaluation' | 'snapshot'
	>;

function polygonCentroid(points: readonly (readonly [number, number])[]): readonly [number, number] {
	const sum = points.reduce(
		(acc, point) => [acc[0] + point[0], acc[1] + point[1]] as const,
		[0, 0] as const,
	);
	return [sum[0] / points.length, sum[1] / points.length];
}

function fragmentPolygon(fragment: SectionFragment): readonly (readonly [number, number])[] | null {
	return fragment.geometry.kind === 'polygon' ? fragment.geometry.polygon : null;
}

/** A fragment whose centroid is on the sheet, so a press can reach it. */
function pickable(
	section: PresentedSection,
	predicate: (fragment: SectionFragment) => boolean,
): SectionFragment | undefined {
	return section.evaluation.fragments.find((fragment) => {
		const polygon = fragmentPolygon(fragment);
		if (!predicate(fragment) || polygon === null) return false;
		const [u, v] = polygonCentroid(polygon);
		return (
			u >= section.face.uMin &&
			u <= section.face.uMax &&
			v >= section.face.vMin &&
			v <= section.face.vMax
		);
	});
}

describe('SL3c frame', () => {
	it('round-trips local and world within 1e-12', () => {
		for (let index = 0; index < TAU; index += TAU / 8) {
			const along: LayoutVec2 = [Math.cos(index), Math.sin(index)];
			const normal: LayoutVec2 = [Math.sin(index), -Math.cos(index)];
			const frame = sectionFrameOf({ ...parameters(), origin: [3, -2], along, normal });
			const world = sectionWorldPoint(frame, 1.25, 2.5);
			const local = sectionLocalPoint(frame, world);
			expect(local[0]).toBeCloseTo(1.25, 12);
			expect(local[1]).toBeCloseTo(2.5, 12);
		}
	});

	it('N16: +u is screen-right and +v screen-up at eight headings, both sides and after Flip', () => {
		for (let index = 0; index < 8; index += 1) {
			const angle = (index * TAU) / 8;
			const normal: LayoutVec2 = [Math.sin(angle), -Math.cos(angle)];
			for (const side of [1, -1] as const) {
				// sectionParametersOf: along = [normal.z, −normal.x].
				const normalSide: LayoutVec2 = [normal[0] * side, normal[1] * side];
				const along: LayoutVec2 = [normalSide[1], -normalSide[0]];
				const section = { ...parameters(), along, normal: normalSide };
				const frame = sectionFrameOf(section);
				const camera = cameraOf(sheetPose(section));
				const origin = cssOf(sectionWorldPoint(frame, 0, 1.5), camera);
				const right = cssOf(sectionWorldPoint(frame, 1, 1.5), camera);
				const up = cssOf(sectionWorldPoint(frame, 0, 2.5), camera);
				expect(right[0]).toBeGreaterThan(origin[0] + 0.5);
				expect(up[1]).toBeLessThan(origin[1] - 0.5);
				const basis = sectionBasis(frame);
				const cross: [number, number, number] = [
					basis.x[1] * basis.y[2] - basis.x[2] * basis.y[1],
					basis.x[2] * basis.y[0] - basis.x[0] * basis.y[2],
					basis.x[0] * basis.y[1] - basis.x[1] * basis.y[0],
				];
				expect(cross[0]).toBeCloseTo(basis.z[0], 12);
				expect(cross[1]).toBeCloseTo(basis.z[1], 12);
				expect(cross[2]).toBeCloseTo(basis.z[2], 12);
			}
		}
	});

	it('turns a pointer ray into (u, v), front side or back side', () => {
		const section = parameters();
		const frame = sectionFrameOf(section);
		const face = sectionFaceOf(section, { min: 0, max: 3 });
		const camera = cameraOf(sheetPose(section));
		const css = cssOf(sectionWorldPoint(frame, 0, 1.5), camera);
		const ray = pointerRay(css, camera, camera.token);
		if (ray.kind !== 'ray') throw new Error(JSON.stringify(ray));
		const hit = sectionRayOnSheet(frame, face, ray.ray);
		expect(hit).not.toBeNull();
		expect(hit!.frontSide).toBe(true);
		expect(hit!.u).toBeCloseTo(0, 6);
		expect(hit!.v).toBeCloseTo(1.5, 6);

		const behind = cameraOf(sheetPose(section, true));
		const backCss = cssOf(sectionWorldPoint(frame, 0, 1.5), behind);
		const backRay = pointerRay(backCss, behind, behind.token);
		if (backRay.kind !== 'ray') throw new Error(JSON.stringify(backRay));
		expect(sectionRayOnSheet(frame, face, backRay.ray)!.frontSide).toBe(false);
	});
});

describe('SL3c evaluation memo', () => {
	it('hits the same geometry, generation and values, and only evaluates a reveal that can change ink', () => {
		const geometry = compiled();
		const evaluator = createSectionEvaluator();
		const first = evaluator.evaluate({
			geometry,
			generationId: GEN.generationId,
			parameters: parameters(),
		});
		expect(first.kind).toBe('evaluated');
		expect(evaluator.stats()).toEqual({ hits: 0, misses: 1 });
		evaluator.evaluate({ geometry, generationId: GEN.generationId, parameters: parameters() });
		expect(evaluator.stats()).toEqual({ hits: 1, misses: 1 });
		// w1 is included; selecting it must not re-evaluate the Section. The base
		// result is the same object, so the presented sheet keeps its identity.
		const includedReveal = evaluator.evaluate({
			geometry,
			generationId: GEN.generationId,
			parameters: parameters({ reveal: ['w1'] }),
		});
		expect(includedReveal).toBe(first);
		expect(evaluator.stats()).toEqual({ hits: 2, misses: 1 });
		// w2 is outside depth: its x-ray needs the revealed evaluation, once.
		evaluator.evaluate({
			geometry,
			generationId: GEN.generationId,
			parameters: parameters({ reveal: ['w2'] }),
		});
		expect(evaluator.stats()).toEqual({ hits: 3, misses: 2 });
		evaluator.evaluate({
			geometry,
			generationId: GEN.generationId,
			parameters: parameters({ reveal: ['w2'] }),
		});
		expect(evaluator.stats()).toEqual({ hits: 5, misses: 2 });
		evaluator.evaluate({
			geometry: compiled(),
			generationId: GEN.generationId,
			parameters: parameters({ reveal: ['w2'] }),
		});
		expect(evaluator.stats()).toEqual({ hits: 5, misses: 4 });
	});

	it('keys parameters by value, reveal order included', () => {
		expect(sectionParameterKey(parameters({ reveal: ['a', 'b'] }))).toBe(
			sectionParameterKey(parameters({ reveal: ['b', 'a'] })),
		);
		expect(sectionParameterKey(parameters({ depthMeters: 1 }))).not.toBe(
			sectionParameterKey(parameters({ depthMeters: 2 })),
		);
	});
});

describe('SL3c Paper mapping', () => {
	const fragment = (
		stream: 'cut' | 'projected' | 'hidden' | 'symbol',
		role: SectionFragment['role'],
		geometry: SectionFragment['geometry'],
		sourceId = 'w1',
		revealed = false,
	): SectionFragment => ({
		ref: { sourceId, sourceKind: 'wall', stream, generationId: GEN.generationId, subRef: null },
		geometry,
		membership: 'included',
		role,
		depth: { near: 0, far: 0.2 },
		revealed,
	});

	const synthetic = (fragments: readonly SectionFragment[]) =>
		({
			fragments,
			parameters: parameters(),
			streams: { cut: [], projected: [], hidden: [], symbol: [] },
			membership: [],
			bounds: null,
		}) as unknown as SectionEvaluation;

	it('maps every fragment to its own entry with the source id; a cut polygon is fill and stroke', () => {
		const fragments = [
			fragment('cut', 'body', {
				kind: 'polygon',
				polygon: [
					[-0.1, 0],
					[0.1, 0],
					[0.1, 3],
					[-0.1, 3],
				],
			}),
			fragment('projected', 'body', {
				kind: 'span',
				start: [0, 0],
				end: [0, 3],
			}),
			fragment('symbol', 'void', {
				kind: 'polygon',
				polygon: [
					[0.2, 0],
					[0.8, 0],
					[0.8, 2],
					[0.2, 2],
				],
			}, 'door-1'),
		];
		const drawing = sectionPaperDrawing(synthetic(fragments), new Set());
		const keys = [...drawing.lines, ...drawing.fills].map((entry) => entry.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(drawing.fills.map((fill) => fill.treatment)).toContain('cut');
		expect(drawing.lines.find((line) => line.sourceId === 'door-1')!.treatment).toBe('symbol');
		const perSource = new Map<string, number>();
		for (const entry of [...drawing.lines, ...drawing.fills]) {
			perSource.set(entry.sourceId, (perSource.get(entry.sourceId) ?? 0) + 1);
		}
		expect(perSource.get('w1')).toBe(3);
		expect(perSource.get('door-1')).toBe(1);
	});

	it('keeps the Paper base when only the marks are replaced, and mounts marks in world depth', () => {
		const { section } = presented(compiled());
		const drawing = sectionPaperDrawing(section.evaluation, new Set());
		const resources = createSectionSheetScene({
			drawing,
			marks: paperMarkSet(drawing, null, null),
			frame: section.frame,
			face: section.face,
			width: 900,
			height: 600
		});
		try {
			const paperBase = resources.paper.group;
			const firstMarks = resources.marks.group;
			resources.replaceMarks(paperMarkSet(drawing, null, null));
			expect(resources.paper.group).toBe(paperBase);
			expect(resources.group.children).toContain(paperBase);
			expect(resources.marks.group).not.toBe(firstMarks);
			// Section marks keep the default layer: they are part of the world, not
			// the Plan's depth-free overlay pass.
			expect(resources.marks.group.layers.mask).toBe(1);
		} finally {
			resources.dispose();
		}
	});

	it('draws hidden ink only for an x-ray id or a revealed source', () => {
		const hidden = fragment('hidden', 'body', { kind: 'span', start: [0, 0], end: [0, 3] });
		const revealed = fragment('hidden', 'body', { kind: 'span', start: [0, 0], end: [0, 3] }, 'w2', true);
		const evaluation = synthetic([hidden, revealed]);
		expect(sectionPaperDrawing(evaluation, new Set()).lines.filter((line) => line.treatment === 'hidden').length).toBe(1);
		const xray = sectionPaperDrawing(evaluation, new Set(['w1']));
		expect(xray.lines.filter((line) => line.treatment === 'hidden').length).toBe(2);
	});

	it('paints a Space fill as the room-floor layer', () => {
		const space = fragment('cut', 'space', {
			kind: 'polygon',
			polygon: [
				[0, 0],
				[1, 0],
				[1, 1],
				[0, 1],
			],
		}, 'room-a');
		const fill = sectionPaperDrawing(synthetic([space]), new Set()).fills[0]!;
		expect(fill.treatment).toBe('room-floor');
		expect(fill.sourceId).toBe('room-a');
	});
});

describe('SL3c pick and occluder', () => {
	it('selects a Wall from inside its cut poché', () => {
		const geometry = compiled();
		const { section, camera } = presented(geometry);
		const wall = pickable(
			section,
			(candidate) =>
				candidate.ref.stream === 'cut' &&
				candidate.ref.sourceKind === 'wall' &&
				candidate.role === 'body',
		)!;
		const centroid = polygonCentroid(fragmentPolygon(wall)!);
		const pickup = withSectionPick(() => {
			throw new Error('the Section must answer on its sheet');
		}, () => section);
		const picked = pickup(queryAt(section, camera, sectionWorldPoint(section.frame, centroid[0], centroid[1])), contextOf(camera));
		expect(picked).not.toBeNull();
		expect(picked!.hit.sourceId).toBe(wall.ref.sourceId);
		expect(picked!.hit.sourceKind).toBe('wall');
		expect(picked!.refusal).toBeNull();
	});

	it('selects the Room from its Space fill and the Opening from its void', () => {
		const geometry = compiled();
		const { section, camera } = presented(geometry, { origin: [1.4, 0] });
		const pickup = withSectionPick(() => null, () => section);
		const space = pickable(section, (candidate) => candidate.role === 'space');
		if (space !== undefined) {
			const point = polygonCentroid(fragmentPolygon(space)!);
			const picked = pickup(
				queryAt(section, camera, sectionWorldPoint(section.frame, point[0], point[1])),
				contextOf(camera),
			);
			expect(picked!.hit.sourceId).toBe(space.ref.sourceId);
			expect(picked!.hit.sourceKind).toBe('room-floor');
		}
		const opening = pickable(
			section,
			(candidate) => candidate.ref.sourceKind === 'opening' && candidate.role === 'void',
		);
		expect(opening).toBeDefined();
		const point = polygonCentroid(fragmentPolygon(opening!)!);
		const picked = pickup(
			queryAt(section, camera, sectionWorldPoint(section.frame, point[0], point[1])),
			contextOf(camera),
		);
		expect(picked!.hit.sourceId).toBe(opening!.ref.sourceId);
		expect(picked!.hit.sourceKind).toBe('opening');
	});

	it('refuses a tool query, blocks blank vellum and lets a back-side ray through', () => {
		const geometry = compiled();
		const { section, camera } = presented(geometry);
		const wall = pickable(
			section,
			(candidate) => candidate.ref.stream === 'cut' && candidate.ref.sourceKind === 'wall',
		)!;
		const centroid = polygonCentroid(fragmentPolygon(wall)!);
		const onSheet = sectionWorldPoint(section.frame, centroid[0], centroid[1]);
		const pickup = withSectionPick(() => null, () => section);
		const refused = pickup(queryAt(section, camera, onSheet, 'tool'), contextOf(camera));
		expect(refused!.refusal).toBe(SECTION_EDIT_REFUSAL);

		// A corner just inside the face rect is vellum with no fragment under it.
		const face = section.face;
		const blankPoint = [face.uMin + 0.01, face.vMin + 0.01] as const;
		const blank = pickup(
			queryAt(section, camera, sectionWorldPoint(section.frame, blankPoint[0], blankPoint[1])),
			contextOf(camera),
		);
		expect(blank?.refusal ?? null).not.toBe(SECTION_EDIT_REFUSAL);
		expect(blank).toBeNull();

		// From the far side the same ray is not on the reading surface.
		const behind = cameraOf(sheetPose(section.evaluation.parameters, true));
		const sentinel = { marker: true } as never;
		const innerCalls: string[] = [];
		const through = withSectionPick(() => {
			innerCalls.push('inner');
			return sentinel;
		}, () => section);
		const back = through(
			{ ...queryAt(section, camera, onSheet), css: cssOf(onSheet, behind) },
			contextOf(behind),
		);
		expect(innerCalls).toEqual(['inner']);
		expect(back).toBe(sentinel);
	});

	it('occludes a farther Scene winner when the vellum is in front', () => {
		const behind = {
			adapterId: 'scene',
			binding: {
				pick: () => ({
					hit: {
						sourceId: 'model',
						sourceKind: 'entity' as const,
						generationId: GEN.generationId,
						worldPoint: [0, 1, 0] as const,
					},
					refusal: null,
					depthMeters: 5,
					planLayer: 60,
					cssDistance: 0,
				}),
			} as never,
		};
		const query: StagePickQuery = {
			evaluationId: 'eval-sl3c',
			css: [10, 10],
			purpose: 'select',
			tool: null,
		};
		const context = contextOf(cameraOf(sheetPose(parameters())));
		const full = context as unknown as StageAdapterContext;
		expect(resolveStagePick(query, [behind], full, '3d', null, 4)).toBeNull();
		expect(resolveStagePick(query, [behind], full, '3d', null, null)).not.toBeNull();
	});
});

describe('SL3c dimensions', () => {
	function regionDocument(
		region: LayoutDocumentWallFirst['regions'][number],
	): LayoutDocumentWallFirst {
		return { ...createEmptyWallFirstLayoutDocument(), regions: [region] };
	}

	function included(section: SectionEvaluation, sourceKind: string) {
		const entry = section.membership.find(
			(candidate) => candidate.reason === 'included' && candidate.sourceKind === sourceKind,
		);
		expect(entry).toBeDefined();
		return entry!;
	}

	it('measures a Wall from its own Level base, not the Section datum (ML3)', () => {
		const geometry = compiledFrom(raisedDatumLayout(3.5));
		const section = evaluated(geometry, {
			origin: [1.5, 0],
			along: [0, 1],
			normal: [1, 0],
			datumMeters: 0,
		});
		const wall = included(section, 'wall');
		const base = sectionSourceBaseMeters(geometry, wall.sourceKind, wall.sourceId);
		expect(base).toBeCloseTo(3.5, 9);
		const marks = sectionDimensionMarks(section, wall.sourceId, base);
		expect(marks.map((mark) => mark.label)).toEqual(['0.2 m', '3 m', '2.1 m']);
		const top = marks.find((mark) => mark.label === '3 m')!;
		expect(top.a[1]).toBeCloseTo(3.5, 9);
		expect(top.b[1]).toBeCloseTo(6.5, 9);
		// Without the base, the same Wall reads its world elevation above the sheet datum.
		const fromDatum = sectionDimensionMarks(section, wall.sourceId);
		expect(fromDatum.map((mark) => mark.label)).toEqual(['0.2 m', '6.5 m', '3.5 m', '5.6 m']);
	});

	it('labels every span with formatMeters of its two fragment points, priority-ordered', () => {
		const geometry = compiled();
		const section = evaluated(geometry);
		const wall = included(section, 'wall');
		const marks = sectionDimensionMarks(section, wall.sourceId);
		expect(marks.length).toBeGreaterThan(0);
		expect(marks.length).toBeLessThanOrEqual(6);
		for (const mark of marks) {
			if (mark.axis === 'level') continue;
			expect(mark.label).toBe(
				formatMeters(Math.hypot(mark.b[0] - mark.a[0], mark.b[1] - mark.a[1])),
			);
		}
		expect(marks.map((mark) => mark.priority)).toEqual(
			[...marks.map((mark) => mark.priority)].sort((a, b) => a - b),
		);
	});

	it('measures a crossed Wall’s cut width and top elevation, and its door head', () => {
		const section = evaluated(compiled(), {
			origin: [1.5, 0],
			along: [0, 1],
			normal: [1, 0],
		});
		const wall = included(section, 'wall');
		const marks = sectionDimensionMarks(section, wall.sourceId);
		// Perpendicular through the door: the cut is the wall's thickness, the top
		// is the full height and the void's head is the door's 2.1 m.
		expect(marks.map((mark) => mark.label)).toEqual(['0.2 m', '3 m', '2.1 m']);
		expect(marks[0]!.axis).toBe('horizontal');
		expect(marks[1]!.a[1]).toBe(0);
		expect(marks[1]!.b[1]).toBeCloseTo(3, 9);
		expect(marks[2]!.b[1]).toBeCloseTo(2.1, 9);
	});

	it('measures an Opening’s crown and its width at the sill', () => {
		const section = evaluated(compiled(), {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 1,
		});
		const door = included(section, 'opening');
		const marks = sectionDimensionMarks(section, door.sourceId);
		expect(marks.map((mark) => mark.label)).toEqual(['2.1 m', '0.9 m']);
		expect(marks[0]!.b[1]).toBeCloseTo(2.1, 9);
		// Two fragment points at the sill elevation: the label is the plan width.
		expect(marks[1]!.a[1]).toBe(marks[1]!.b[1]);
		expect(marks[1]!.b[0] - marks[1]!.a[0]).toBeCloseTo(0.9, 9);
	});

	it('measures a pointed Opening’s crown from its own arched void, width at the sill', () => {
		const document = rectangleDocument();
		document.openings = [
			{
				id: 'arch-1',
				wallId: 'w1',
				kind: 'door',
				offset: 1.2,
				width: 1.4,
				height: 2,
				sillHeight: 0,
				profile: 'pointed',
			},
		];
		const section = evaluated(compiledFrom(document), {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 1,
		});
		const arch = included(section, 'opening');
		const marks = sectionDimensionMarks(section, arch.sourceId);
		const width = marks.find((mark) => mark.axis === 'horizontal');
		expect(width).toBeDefined();
		expect(width!.b[0] - width!.a[0]).toBeCloseTo(1.4, 9);
		expect(width!.a[1]).toBe(0);
		// The crown is the arched void's own maximum, not the authored head box.
		expect(marks[0]!.axis).toBe('vertical');
		expect(marks[0]!.b[1]).toBeCloseTo(2, 9);
	});

	it('measures a gable top at the apex station, not only at its eaves', () => {
		const document = rectangleDocument();
		document.walls[0] = {
			...document.walls[0]!,
			height: 2,
			top: { kind: 'gable', startRise: 0, endRise: 0, apexRise: 1.5, apexOffset: 2 },
		};
		const section = evaluated(compiledFrom(document), {
			origin: [2, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 0.5,
			depthMeters: 4,
		});
		const wall = included(section, 'wall');
		const marks = sectionDimensionMarks(section, wall.sourceId);
		expect(marks.map((mark) => mark.label)).toEqual(['0.2 m', '3.5 m']);
		// The evaluated plane sits the contact offset before the exact apex, so
		// the sampled point is 0.075 mm low; the label rounds to the authored top.
		expect(marks[1]!.b[1]).toBeCloseTo(3.5, 3);
	});

	it('measures a gable Region’s thickness at the ridge, not its gable rise', () => {
		const document = regionDocument({
			id: 'roof',
			levelId: 'floor',
			role: 'overhead',
			footprint: {
				kind: 'polygon',
				points: [
					[1, 1],
					[7, 1],
					[7, 5],
					[1, 5],
				] as LayoutVec2[],
			},
			elevation: 3,
			thickness: 0.2,
			form: { kind: 'gable', rise: 1.2, azimuth: 0, ridgeOffset: 0 },
			intendedGaps: [],
		});
		const section = evaluated(compiledFrom(document), {
			origin: [4, 3],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 6,
		});
		const region = included(section, 'region');
		const marks = sectionDimensionMarks(section, region.sourceId);
		// The middle station is the ridge (4.2); its corresponding top is 4.4, so
		// the thickness stays 0.2 rather than the 1.4 m bounding rise.
		const thickness = marks.find((mark) => Math.abs(mark.b[1] - mark.a[1] - 0.2) <= 1e-6);
		expect(thickness).toBeDefined();
		expect(thickness!.axis).toBe('vertical');
		expect(marks.some((mark) => Math.abs(mark.b[1] - mark.a[1] - 1.2) <= 1e-6)).toBe(false);
	});

	it('measures each arm of a concave U Region on its own interval', () => {
		const document = regionDocument({
			id: 'court',
			levelId: 'floor',
			role: 'floor',
			footprint: {
				kind: 'polygon',
				points: [
					[0, 0],
					[5, 0],
					[5, 5],
					[4, 5],
					[4, 1],
					[1, 1],
					[1, 5],
					[0, 5],
				] as LayoutVec2[],
			},
			elevation: 1,
			thickness: 0.2,
			form: { kind: 'flat' },
			intendedGaps: [],
		});
		const section = evaluated(compiledFrom(document), {
			origin: [0, 2.5],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 6,
			depthMeters: 6,
		});
		const region = included(section, 'region');
		const marks = sectionDimensionMarks(section, region.sourceId);
		// Two disconnected arms: no width may span the open court between them.
		expect(marks.some((mark) => mark.axis === 'horizontal')).toBe(false);
		const thicknesses = marks.filter(
			(mark) => mark.axis === 'vertical' && Math.abs(mark.b[1] - mark.a[1] - 0.2) <= 1e-6,
		);
		expect(thicknesses).toHaveLength(2);
		for (const mark of thicknesses) {
			expect(mark.b[1] - mark.a[1]).toBeCloseTo(0.2, 9);
		}
		expect(marks.every((mark) => Math.abs(mark.b[0] - mark.a[0]) < 1)).toBe(true);
	});

	it('measures a closed Space’s clear height and an open Space’s floor level', () => {
		const closed = evaluated(compiled(), {
			origin: [2, 0],
			along: [0, 1],
			normal: [1, 0],
		});
		const room = included(closed, 'room-floor');
		const marks = sectionDimensionMarks(closed, room.sourceId);
		expect(marks).toHaveLength(1);
		expect(marks[0]!.axis).toBe('vertical');
		expect(marks[0]!.a[1]).toBeCloseTo(0, 9);
		expect(marks[0]!.b[1]).toBeCloseTo(3, 9);

		const openDocument = rectangleDocument();
		openDocument.rooms[0]!.overhead = 'open-to-sky';
		const open = evaluated(compiledFrom(openDocument), {
			origin: [2, 0],
			along: [0, 1],
			normal: [1, 0],
		});
		const openRoom = included(open, 'room-floor');
		const openMarks = sectionDimensionMarks(open, openRoom.sourceId);
		expect(openMarks).toHaveLength(1);
		expect(openMarks[0]!.axis).toBe('level');
		expect(openMarks[0]!.label).toBe('±0.00 m');
	});

	it('measures a flat Region’s top at the interval end and its thickness at the cut', () => {
		const document = regionDocument({
			id: 'terrace',
			levelId: 'floor',
			role: 'floor',
			footprint: {
				kind: 'polygon',
				points: [
					[1, 1],
					[5, 1],
					[5, 4],
					[1, 4],
				] as LayoutVec2[],
			},
			elevation: 0.2,
			thickness: 0.2,
			form: { kind: 'flat' },
			intendedGaps: [],
		});
		const section = evaluated(compiledFrom(document), {
			origin: [3, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 5,
			depthMeters: 6,
		});
		const region = included(section, 'region');
		const marks = sectionDimensionMarks(section, region.sourceId);
		// The top is 0.2 above the datum; the underside is on it, so only the top
		// and the corresponding 0→0.2 thickness are marked.
		expect(marks.map((mark) => mark.label)).toEqual(['0.2 m', '0.2 m']);
		expect(marks[0]!.b[1]).toBeCloseTo(0.2, 9);
		expect(marks[1]!.b[1] - marks[1]!.a[1]).toBeCloseTo(0.2, 9);
	});

	it('measures a shed Region’s two end elevations and the vertical thickness at the same u', () => {
		const document = regionDocument({
			id: 'shed',
			levelId: 'floor',
			role: 'overhead',
			footprint: {
				kind: 'polygon',
				points: [
					[1, 1],
					[7, 1],
					[7, 5],
					[1, 5],
				] as LayoutVec2[],
			},
			elevation: 3,
			thickness: 0.2,
			form: { kind: 'shed', rise: 1.2, azimuth: 0 },
			intendedGaps: [],
		});
		const section = evaluated(compiledFrom(document), {
			origin: [4, 3],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 6,
		});
		const region = included(section, 'region');
		const marks = sectionDimensionMarks(section, region.sourceId);
		// x = 1 → underside 3, top 3.2; x = 7 → underside 4.2, top 4.4. The
		// thickness is the 0.2 at one u, never the 1.4 bounding range.
		expect(marks.map((mark) => mark.label)).toEqual(['3 m', '3.2 m', '4.2 m', '4.4 m', '0.2 m']);
		expect(marks[0]!.b[1]).toBeCloseTo(3, 9);
		expect(marks[1]!.b[1]).toBeCloseTo(3.2, 9);
		expect(marks[2]!.b[1]).toBeCloseTo(4.2, 9);
		expect(marks[3]!.b[1]).toBeCloseTo(4.4, 9);
		expect(marks[4]!.b[1] - marks[4]!.a[1]).toBeCloseTo(0.2, 9);
	});

	it('measures each disconnected crossing of one Wall on its own span', () => {
		// A bowed cubic Wall is crossed twice by one straight cut. The two cut
		// polygons are separated by empty vellum: a width over their union bounds
		// would label that empty space as Wall.
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'c1', point: [0, 0] as LayoutVec2 },
				{ id: 'c2', point: [4, 0] as LayoutVec2 },
			],
			walls: [
				{
					id: 'curve',
					levelId: 'floor',
					startJunctionId: 'c1',
					endJunctionId: 'c2',
					thickness: 0.2,
					height: 3,
					top: { kind: 'level' },
					centerline: {
						kind: 'cubic-chain',
						knots: [],
						spans: [{ handleOut: [1.2, 1.6], handleIn: [2.8, 1.6] }],
					},
				},
			],
		};
		const section = evaluated(compiledFrom(document), {
			origin: [2, 1],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 4,
		});
		const wall = included(section, 'wall');
		const cut = section.fragments.filter(
			(fragment) =>
				fragment.ref.sourceId === wall.sourceId &&
				fragment.ref.stream === 'cut' &&
				fragment.geometry.kind === 'polygon',
		);
		// The curved strip emits several cells per crossing; each crossing is the
		// merged run of those pieces, not one fragment.
		const spans: Array<[number, number]> = [];
		for (const fragment of cut) {
			const polygon = (fragment.geometry as { readonly polygon: readonly SectionVec2[] }).polygon;
			const us = polygon.map(([u]) => u);
			spans.push([Math.min(...us), Math.max(...us)]);
		}
		spans.sort((left, right) => left[0] - right[0]);
		const runs: Array<[number, number]> = [];
		for (const span of spans) {
			const last = runs[runs.length - 1];
			if (last !== undefined && span[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], span[1]);
			else runs.push([...span]);
		}
		expect(runs).toHaveLength(2);
		expect(runs[1]![0] - runs[0]![1]).toBeGreaterThan(0.1);
		const marks = sectionDimensionMarks(section, wall.sourceId);
		const widths = marks.filter((mark) => mark.axis === 'horizontal');
		expect(widths).toHaveLength(2);
		expect(widths.map((mark) => Math.abs(mark.b[0] - mark.a[0]))).toEqual(
			runs.map(([start, end]) => expect.closeTo(end - start, 9)),
		);
		// Neither width reaches across the gap between the two crossings.
		expect(widths.every((mark) => Math.abs(mark.b[0] - mark.a[0]) < 1)).toBe(true);
	});

	it('measures a Wall beyond the cut at each u extreme, not its gable apex', () => {
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'a1', point: [0, 0] as LayoutVec2 },
				{ id: 'a2', point: [5, 0] as LayoutVec2 },
				{ id: 'b1', point: [0, -1] as LayoutVec2 },
				{ id: 'b2', point: [5, -1] as LayoutVec2 },
			],
			walls: [
				{
					id: 'near',
					levelId: 'floor',
					startJunctionId: 'a1',
					endJunctionId: 'a2',
					thickness: 0.2,
					height: 2.4,
					top: { kind: 'level' },
					centerline: { kind: 'line' },
				},
				{
					id: 'beyond',
					levelId: 'floor',
					startJunctionId: 'b1',
					endJunctionId: 'b2',
					thickness: 0.2,
					height: 3,
					top: { kind: 'gable', startRise: 0, endRise: 0, apexRise: 1.2, apexOffset: 2.5 },
					centerline: { kind: 'line' },
				},
			],
		};
		const section = evaluated(compiledFrom(document), {
			origin: [2.5, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 2.5,
			depthMeters: 4,
		});
		// The line crosses `near`; `beyond` is projected only.
		const target = section.membership.find(
			(entry) => entry.sourceId === 'beyond' && entry.reason === 'included',
		)!;
		const marks = sectionDimensionMarks(section, target.sourceId);
		expect(marks).toHaveLength(2);
		// Both u extremes are eaves at 3 m; the apex (4.2 m) is not an endpoint.
		expect(marks[0]!.b[1]).toBeCloseTo(3, 9);
		expect(marks[1]!.b[1]).toBeCloseTo(3, 9);
		expect(marks.every((mark) => mark.label === '3 m')).toBe(true);
	});

	it('offers no marks for an excluded or unknown selection', () => {
		const section = evaluated(compiled());
		expect(sectionDimensionMarks(section, 'not-a-source')).toEqual([]);
	});

	it('offers the overall extent and datum with nothing selected', () => {
		const section = evaluated(compiled());
		const marks = sectionDimensionMarks(section, null);
		expect(marks).toHaveLength(2);
		expect(marks[1]!.axis).toBe('level');
		expect(marks[1]!.label).toBe('±0.00 m');
	});
});

describe('SL3c Reveal', () => {
	it('draws an outside-depth selection as x-ray with its reason intact', () => {
		const geometry = compiled();
		const shallow = evaluated(geometry, { depthMeters: 1, reveal: ['w2'] });
		const entry = shallow.membership.find((candidate) => candidate.sourceId === 'w2')!;
		expect(entry.reason).toBe('outside-depth');
		expect(entry.revealed).toBe(true);
		const fragments = shallow.fragments.filter((candidate) => candidate.ref.sourceId === 'w2');
		expect(fragments.length).toBeGreaterThan(0);
		expect(fragments.every((candidate) => candidate.revealed)).toBe(true);
		expect(fragments.every((candidate) => candidate.ref.stream === 'hidden')).toBe(true);
		expect(sectionDimensionMarks(shallow, 'w2')).toEqual([]);
	});

	it('draws nothing for an outside-crop selection', () => {
		const geometry = compiled();
		const cropped = evaluated(geometry, { reveal: ['w3'] });
		const entry = cropped.membership.find((candidate) => candidate.sourceId === 'w3')!;
		expect(entry.reason).toBe('outside-crop');
		expect(entry.revealed).toBe(true);
		expect(cropped.fragments.filter((candidate) => candidate.ref.sourceId === 'w3')).toEqual([]);
	});
});

describe('SL3c press guard', () => {
	it('refuses an editing tool in words and starts no gesture', () => {
		const { section, camera } = presented(compiled());
		setPresentedSection(section);
		try {
			const notices: string[] = [];
			let refused = 0;
			const claimed = sectionPressClaim({
				stage: {
					// Depth arbitration reads the pick; no adapter gesture may start.
					resolvePick: () => ({ kind: 'none', reason: 'no-fragment' }),
				} as never,
				evaluation: camera,
				coarse: false,
				evaluationId: 'eval-sl3c',
				section,
				css: [
					section.css!.reduce((sum, point) => sum + point[0], 0) / section.css!.length,
					section.css!.reduce((sum, point) => sum + point[1], 0) / section.css!.length,
				],
				shift: false,
				armedHostTool: 'measure',
				task: null,
				refuse: () => {
					refused += 1;
				},
				notice: (message) => notices.push(message),
				selectHit: () => {},
			});
			expect(claimed).toBe(true);
			expect(refused).toBe(1);
			expect(notices).toEqual([SECTION_EDIT_REFUSAL]);
		} finally {
			setPresentedSection(null);
		}
	});

	it('lets a plain Select press select in place but never start a drag', () => {
		const { section, camera } = presented(compiled());
		setPresentedSection(section);
		try {
			const wall = section.evaluation.fragments.find(
				(candidate) =>
					candidate.ref.stream === 'cut' &&
					candidate.ref.sourceKind === 'wall' &&
					candidate.geometry.kind === 'polygon',
			)!;
			const point = polygonCentroid(fragmentPolygon(wall)!);
			const world = sectionWorldPoint(section.frame, point[0], point[1]);
			const css = cssOf(world, camera);
			let refused = 0;
			const selected: string[] = [];
			const claimed = sectionPressClaim({
				stage: {
					resolvePick: (candidate: { readonly css: readonly [number, number] }) => {
						expect(candidate.css).toEqual(css);
						return {
							kind: 'resolved',
							hit: { sourceId: wall.ref.sourceId, worldPoint: world },
						};
					},
				} as never,
				evaluation: camera,
				coarse: false,
				evaluationId: 'eval-sl3c',
				section,
				css,
				shift: false,
				armedHostTool: 'select',
				task: null,
				refuse: () => {
					refused += 1;
				},
				notice: () => {},
				selectHit: (hit) => selected.push(hit.sourceId),
			});
			expect(claimed).toBe(true);
			expect(refused).toBe(1);
			expect(selected).toEqual([wall.ref.sourceId]);
		} finally {
			setPresentedSection(null);
		}
	});

	it('does not claim a back-side ray: the sheet is not drawn from behind', () => {
		const { section, camera } = presented(compiled());
		const behind = cameraOf(sheetPose(section.evaluation.parameters, true));
		const wall = section.evaluation.fragments.find(
			(candidate) => candidate.ref.stream === 'cut' && candidate.ref.sourceKind === 'wall',
		)!;
		const point = polygonCentroid(fragmentPolygon(wall)!);
		const world = sectionWorldPoint(section.frame, point[0], point[1]);
		let refused = 0;
		const claimed = sectionPressClaim({
			stage: { resolvePick: () => ({ kind: 'none', reason: 'no-fragment' }) } as never,
			evaluation: behind,
			coarse: false,
			evaluationId: 'eval-sl3c',
			section,
			css: cssOf(world, behind),
			shift: false,
			armedHostTool: 'select',
			task: null,
			refuse: () => {
				refused += 1;
			},
			notice: () => {},
			selectHit: () => {},
		});
		expect(claimed).toBe(false);
		expect(refused).toBe(0);
	});

	it('yields to content the arbitration places nearer than the sheet', () => {
		const { section, camera } = presented(compiled());
		const wall = section.evaluation.fragments.find(
			(candidate) => candidate.ref.stream === 'cut' && candidate.ref.sourceKind === 'wall',
		)!;
		const point = polygonCentroid(fragmentPolygon(wall)!);
		const onSheet = sectionWorldPoint(section.frame, point[0], point[1]);
		// One metre toward the eye: a model in front of the vellum.
		const inFront: readonly [number, number, number] = [
			onSheet[0] + section.evaluation.parameters.normal[0],
			onSheet[1],
			onSheet[2] + section.evaluation.parameters.normal[1],
		];
		let refused = 0;
		const selected: string[] = [];
		const claimed = sectionPressClaim({
			stage: {
				resolvePick: () => ({
					kind: 'resolved',
					hit: { sourceId: 'entity-1', worldPoint: inFront },
				}),
			} as never,
			evaluation: camera,
			coarse: false,
			evaluationId: 'eval-sl3c',
			section,
			css: cssOf(onSheet, camera),
			shift: false,
			armedHostTool: 'select',
			task: null,
			refuse: () => {
				refused += 1;
			},
			notice: () => {},
			selectHit: (hit) => selected.push(hit.sourceId),
		});
		expect(claimed).toBe(false);
		expect(refused).toBe(0);
		expect(selected).toEqual([]);
	});

	it('propagates a coarse pointer through the real press route', () => {
		const { section, camera, evaluation } = presented(compiled());
		setPresentedSection(section);
		const wall = section.evaluation.fragments.find(
			(candidate) => candidate.ref.stream === 'cut' && candidate.ref.sourceKind === 'wall',
		)!;
		const point = polygonCentroid(fragmentPolygon(wall)!);
		const world = sectionWorldPoint(section.frame, point[0], point[1]);
		const css = cssOf(world, camera);
		const seen: Array<boolean | undefined> = [];
		const refused: number[] = [];
		const claimed = sectionPressClaimForEvent(
			{
				facade: () =>
					({
						evaluationId: () => 'eval-sl3c',
						resolvePick: (query: { readonly coarse?: boolean }) => {
							seen.push(query.coarse);
							return {
								kind: 'resolved',
								hit: { sourceId: wall.ref.sourceId, worldPoint: world },
							};
						},
					}) as never,
				evaluation: () => evaluation,
				stageCss: () => css,
				armedHostTool: () => null,
				task: () => null,
				press: { refuse: (id) => refused.push(id) },
				onNotice: () => {},
				selectHit: () => {},
			},
			{ pointerType: 'touch', shiftKey: false, pointerId: 11 } as unknown as PointerEvent,
		);
		setPresentedSection(null);
		expect(claimed).toBe(true);
		expect(seen).toEqual([true]);
		expect(refused).toEqual([11]);
	});
});
