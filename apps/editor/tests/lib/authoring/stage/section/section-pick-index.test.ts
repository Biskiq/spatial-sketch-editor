/**
 * SL3c — the Section pick's broad phase.
 *
 * `section-pick-index.ts` answers the same question as the linear scan while
 * visiting a subset of the fragments, so the load-bearing claim is equivalence:
 * every pointer position must return the same fragment, layer, distance and
 * local point as `sectionPickCandidatesLinear` — the algorithm the index
 * replaced and the fallback it degrades to. The tests hold that claim where it
 * is easiest to break it:
 *
 * - on the lattice: a query on a cell boundary, and a fragment whose box ends on
 *   one, must still meet;
 * - in oblique and steep perspective views, where the CSS scale varies across
 *   the sheet and the discarded heuristic radius was least trustworthy;
 * - under coarse-pointer tolerance, where the tolerance itself changes;
 * - over a whole sheet in three poses, including positions off the sheet, with
 *   exact `distanceCss` equality rather than a tolerance.
 *
 * The radius test checks the *proof* rather than an example: for random point
 * pairs on the sheet, the CSS chord may never be shorter than
 * `tolerance / radius` times the local distance. If that inequality fails, the
 * broad phase could have excluded a real hit — the only failure mode it has.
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
	LAYOUT_SECTION_REPRESENTATION,
	type SectionEvaluation,
	type SectionFragment,
	type SectionFragmentGeometry,
	type SectionFragmentRole,
	type SectionParameters,
	type SectionVec2,
} from '@portfolio/layout-core/world';
import {
	createViewportCameraState,
	evaluateViewport,
	facePoseFromBounds,
	projectWorld,
	type InspectionPose,
	type ViewportEvaluation,
	type ViewportRect,
} from '@portfolio/camera-core/viewport';
import {
	sectionFaceOf,
	sectionFrameOf,
	sectionWorldPoint,
	type SectionFaceRect,
} from '$lib/authoring/stage/section/section-frame';
import {
	sectionLocalHitAtCssOf,
	type PresentedSection,
} from '$lib/authoring/stage/section/section-resolved';
import {
	sectionPickCandidateAt,
	sectionPickCandidatesLinear,
	sectionPickRadiusMeters,
	withSectionPick,
} from '$lib/authoring/stage/section/section-pick';
import {
	contains,
	createSectionPickIndex,
} from '$lib/authoring/stage/section/section-pick-index';
import type { StageAdapterContext, StagePickQuery } from '$lib/authoring/stage/stage-facade';

const RECT: ViewportRect = { left: 0, top: 0, width: 900, height: 600, devicePixelRatio: 1 };
const GEN = { generationId: 'gen-sl3c-pick-index' };
/** The fine-pointer tolerance; coarse is the pick's own 44 CSS px. */
const FINE_CSS_PX = 8;

function rectangleDocument(): LayoutDocumentWallFirst {
	const corners: Array<[string, number, number]> = [
		['j1', 0, 0],
		['j2', 4, 0],
		['j3', 4, 3],
		['j4', 0, 3],
	];
	return {
		...createEmptyWallFirstLayoutDocument(),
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

function compiled(): CompiledLayoutGeometry {
	const result = compileWallFirstLayoutGeometry(rectangleDocument());
	expect(result.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	return result.geometry;
}

/**
 * A cut through the middle of the room, along `+x`. Both long walls project into
 * the slab (spans and their Openings' symbols), the near short wall is cut, and
 * the room contributes a Space fill: polygons, polylines and fills together.
 */
function parameters(overrides: Partial<SectionParameters> = {}): SectionParameters {
	return {
		origin: [0, 1.5],
		along: [1, 0],
		normal: [0, 1],
		halfLength: 2.6,
		depthMeters: 4,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
		...overrides,
	};
}

function evaluated(overrides: Partial<SectionParameters> = {}): SectionEvaluation {
	const result = evaluateLayoutSection(compiled(), parameters(overrides), GEN);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	return result.section;
}

function cameraOf(pose: InspectionPose): ViewportEvaluation {
	const state = createViewportCameraState({
		outputId: 'output-sl3c-pick-index',
		sessionEpoch: 'session-sl3c-pick-index',
		sourceRevision: 'content-sl3c-pick-index',
		reading: '3d',
		pose,
		sceneRadiusMeters: 10,
	});
	const result = evaluateViewport(state, RECT, 0, 1);
	if (result.kind !== 'evaluated') throw new Error(result.reason);
	return result.evaluation;
}

function sheetPose(section: SectionParameters, face: SectionFaceRect): InspectionPose {
	const frame = sectionFrameOf(section);
	const points = [
		sectionWorldPoint(frame, face.uMin, face.vMin),
		sectionWorldPoint(frame, face.uMax, face.vMin),
		sectionWorldPoint(frame, face.uMax, face.vMax),
		sectionWorldPoint(frame, face.uMin, face.vMax),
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
	const pose = facePoseFromBounds({
		bounds: { min, max },
		// The eye sits on the removed side, against the frame's normal.
		look: [-section.normal[0], 0, -section.normal[1]],
		rect: RECT,
	});
	if (pose === null) throw new Error('camera-core refused the sheet frame');
	return pose;
}

function cssOf(
	world: readonly [number, number, number],
	evaluation: ViewportEvaluation,
): readonly [number, number] {
	const projected = projectWorld(world, evaluation, evaluation.token);
	if (projected.kind !== 'projected') throw new Error(JSON.stringify(projected));
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
}

function presentedOf(
	evaluation: SectionEvaluation,
	camera: ViewportEvaluation,
	xray: readonly string[] = [],
): PresentedSection {
	const frame = sectionFrameOf(evaluation.parameters);
	const face = sectionFaceOf(evaluation.parameters, { min: 0, max: 3 });
	const css = [
		[face.uMin, face.vMin],
		[face.uMax, face.vMin],
		[face.uMax, face.vMax],
		[face.uMin, face.vMax],
	] as const;
	return {
		evaluation,
		frame,
		face,
		css: css.map(([u, v]) => cssOf(sectionWorldPoint(frame, u!, v!), camera)),
		xrayIds: new Set(xray),
	};
}

function queryAt(
	css: readonly [number, number],
	purpose: 'select' | 'hover' | 'tool' = 'select',
	coarse = false,
): StagePickQuery {
	return {
		evaluationId: 'eval-sl3c-pick-index',
		css,
		purpose,
		tool: purpose === 'tool' ? { kind: 'measure', scope: 'domain' } : null,
		coarse,
	};
}

const contextOf = (camera: ViewportEvaluation) =>
	({ evaluation: camera, snapshot: null }) as unknown as Pick<
		StageAdapterContext,
		'evaluation' | 'snapshot'
	>;

/** A readable, exact projection of one result: floats compare bit-for-bit. */
function shapeOf(
	candidate: ReturnType<typeof sectionPickCandidatesLinear>[number] | null,
): Record<string, unknown> | null {
	if (candidate === null) return null;
	return {
		sourceId: candidate.fragment.ref.sourceId,
		stream: candidate.fragment.ref.stream,
		role: candidate.fragment.role,
		layer: candidate.layer,
		order: candidate.order,
		distanceCss: candidate.distanceCss,
		local: [candidate.local[0], candidate.local[1]],
		depthMeters: candidate.depthMeters,
	};
}

function syntheticFragment(
	sourceId: string,
	stream: 'cut' | 'projected' | 'hidden' | 'symbol',
	geometry: SectionFragmentGeometry,
	role: SectionFragmentRole = 'body',
): SectionFragment {
	return {
		ref: {
			sourceId,
			sourceKind: 'wall',
			generationId: GEN.generationId,
			stream,
			subRef: null,
		},
		geometry,
		membership: 'included',
		role,
		depth: { near: 0, far: 1 },
		revealed: false,
	};
}

function syntheticEvaluation(
	fragments: readonly SectionFragment[],
	section: SectionParameters,
): SectionEvaluation {
	return {
		representation: LAYOUT_SECTION_REPRESENTATION,
		generationId: GEN.generationId,
		parameters: section,
		streams: {
			cut: fragments.filter((fragment) => fragment.ref.stream === 'cut'),
			projected: fragments.filter((fragment) => fragment.ref.stream === 'projected'),
			hidden: fragments.filter((fragment) => fragment.ref.stream === 'hidden'),
			symbol: fragments.filter((fragment) => fragment.ref.stream === 'symbol'),
		},
		fragments: [...fragments],
		membership: [],
		unmatchedRevealIds: [],
		bounds: null,
	};
}

function presentedSynthetic(
	fragments: readonly SectionFragment[],
	section: SectionParameters,
	camera: ViewportEvaluation,
	xray: readonly string[] = [],
): PresentedSection {
	const evaluation = syntheticEvaluation(fragments, section);
	const frame = sectionFrameOf(section);
	const face = sectionFaceOf(section, { min: 0, max: 3 });
	const css = [
		[face.uMin, face.vMin],
		[face.uMax, face.vMin],
		[face.uMax, face.vMax],
		[face.uMin, face.vMax],
	] as const;
	return {
		evaluation,
		frame,
		face,
		css: css.map(([u, v]) => cssOf(sectionWorldPoint(frame, u!, v!), camera)),
		xrayIds: new Set(xray),
	};
}

function onSegment(start: SectionVec2, end: SectionVec2, point: SectionVec2): boolean {
	const dx = end[0] - start[0];
	const dy = end[1] - start[1];
	const squared = dx * dx + dy * dy;
	const amount =
		squared === 0
			? 0
			: Math.max(
					0,
					Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / squared),
				);
	return Math.hypot(point[0] - (start[0] + dx * amount), point[1] - (start[1] + dy * amount)) <= 1e-9;
}

/** A deterministic generator: a failing sweep reproduces rather than merely fails. */
function randomPair(seed: { value: number }): number {
	seed.value = (seed.value * 1664525 + 1013904223) % 4294967296;
	return seed.value / 4294967296;
}

describe('SL3c pick broad phase — lattice', () => {
	/**
	 * An 8 m × 8 m sheet with exactly 16 fragments, so the lattice is 2 m cells on
	 * a 4 × 4 grid anchored at (0, 0) and every cell boundary is an integer. The
	 * corner fragments pin the extent; the polygon at (4, 4) puts a vertex exactly
	 * on the lattice's central crossing; one span starts and ends on boundaries.
	 */
	function latticeEvaluation(): SectionEvaluation {
		const fragments: SectionFragment[] = [];
		// One wedge in each corner, drawn inward so the extent is exactly 8 × 8.
		for (const [u, v, polygon] of [
			[0, 0, [[0, 0], [0.5, 0], [0, 0.5]]],
			[8, 0, [[8, 0], [7.5, 0], [8, 0.5]]],
			[8, 8, [[8, 8], [7.5, 8], [8, 7.5]]],
			[0, 8, [[0, 8], [0.5, 8], [0, 7.5]]],
		] as const) {
			fragments.push(
				syntheticFragment(`corner-${u}-${v}`, 'projected', {
					kind: 'polygon',
					polygon: polygon as unknown as readonly SectionVec2[],
				}),
			);
		}
		fragments.push(
			syntheticFragment('crossing', 'projected', {
				kind: 'polygon',
				polygon: [
					[4, 4],
					[5, 4],
					[5, 5],
					[4, 5],
				],
			}),
		);
		fragments.push(
			syntheticFragment('boundary-span', 'cut', {
				kind: 'span',
				start: [2, 2],
				end: [6, 2],
			}),
		);
		for (let index = 0; index < 10; index += 1) {
			const u = 0.5 + (index % 4) * 2;
			const v = 0.5 + Math.floor(index / 4) * 2;
			fragments.push(
				syntheticFragment(`fill-${index}`, 'projected', {
					kind: 'polygon',
					polygon: [
						[u, v],
						[u + 1, v],
						[u + 1, v + 1],
						[u, v + 1],
					],
				}),
			);
		}
		return syntheticEvaluation(fragments, parameters({ halfLength: 4, depthMeters: 4 }));
	}

	it('reads the cell a fragment box ends on, and the cell a query starts on', () => {
		const evaluation = latticeEvaluation();
		const index = createSectionPickIndex(evaluation, new Set());
		expect(index).not.toBeNull();
		expect(index!.placed).toBe(16);
		expect(index!.extent).toEqual({ minU: 0, maxU: 8, minV: 0, maxV: 8 });
		expect(index!.grid).toMatchObject({ minU: 0, minV: 0, cellSize: 2, columns: 4, rows: 4 });
		// Local coordinates as CSS pixels, so a distance is readable as metres.
		const project = (point: SectionVec2) => [point[0], point[1]] as const;
		/** Every fragment that truly covers the point: an independent sweep. */
		const covering = (point: SectionVec2): string[] =>
			evaluation.fragments
				.filter((fragment) =>
					fragment.geometry.kind === 'polygon'
						? contains(fragment.geometry.polygon, point)
						: fragment.geometry.kind === 'span'
							? onSegment(fragment.geometry.start, fragment.geometry.end, point)
							: false,
				)
				.map((fragment) => fragment.ref.sourceId);
		const grid = index!.grid;
		let checked = 0;
		for (let column = 0; column <= grid.columns; column += 1) {
			for (let row = 0; row <= grid.rows; row += 1) {
				for (const slip of [0, 1e-12, -1e-12]) {
					const point: SectionVec2 = [
						grid.minU + column * grid.cellSize + slip,
						grid.minV + row * grid.cellSize + slip,
					];
					const hit = index!.query(point, point, 1e-6, 0, project);
					const expected = covering(point);
					if (expected.length === 0) {
						expect({ point, hit: hit?.fragment.ref.sourceId ?? null }).toEqual({
							point,
							hit: null,
						});
					} else {
						// A boundary point may sit on several boxes; the lattice must
						// find one of them, and it must be a fragment that truly covers it.
						expect({ point, covers: expected.includes(hit!.fragment.ref.sourceId) }).toEqual({
							point,
							covers: true,
						});
					}
					checked += 1;
				}
			}
		}
		expect(checked).toBe(25 * 3);
		// The crossing polygon owns the lattice corner at (4, 4): the case a
		// half-open cell index loses.
		const corner: SectionVec2 = [4, 4];
		expect(index!.query(corner, corner, 1e-6, 0, project)?.fragment.ref.sourceId).toBe('crossing');
	});

	it('always checks a fragment too large for the lattice, and still misses outside it', () => {
		const fragments: SectionFragment[] = [];
		for (let index = 0; index < 400; index += 1) {
			const u = (index % 20) * 0.4;
			const v = Math.floor(index / 20) * 0.4;
			fragments.push(
				syntheticFragment(`small-${index}`, 'projected', {
					kind: 'span',
					start: [u + 0.05, v + 0.05],
					end: [u + 0.15, v + 0.15],
				}),
			);
		}
		fragments.push(
			syntheticFragment('whole-sheet', 'projected', {
				kind: 'polygon',
				polygon: [
					[0, 0],
					[8, 0],
					[8, 8],
					[0, 8],
				],
			}),
		);
		const evaluation = syntheticEvaluation(fragments, parameters({ halfLength: 4, depthMeters: 4 }));
		const index = createSectionPickIndex(evaluation, new Set());
		expect(index).not.toBeNull();
		const project = (point: SectionVec2) => [point[0], point[1]] as const;
		// The spill holds no cell, so this hit exists only because the spill list is
		// always consulted.
		const point: SectionVec2 = [7.9, 7.9];
		expect(index!.query(point, point, 1e-6, 0, project)?.fragment.ref.sourceId).toBe('whole-sheet');
		const outside: SectionVec2 = [-5, -5];
		expect(index!.query(outside, outside, 1e-6, 0, project)).toBeNull();
	});
});

describe('SL3c pick broad phase — equivalence', () => {
	const evaluation = evaluated();
	const face = sectionFaceOf(evaluation.parameters, { min: 0, max: 3 });
	const headOn = sheetPose(evaluation.parameters, face);
	const poses: Array<[string, InspectionPose]> = [
		['head-on', headOn],
		['oblique', { ...headOn, azimuthRadians: headOn.azimuthRadians + 0.55, elevationRadians: 0.35 }],
		['steep', { ...headOn, azimuthRadians: headOn.azimuthRadians - 0.9, elevationRadians: 1.1 }],
	];

	it('uses the grid rather than the fallback in all three poses', () => {
		for (const [name, pose] of poses) {
			const camera = cameraOf(pose);
			const section = presentedOf(evaluation, camera);
			const index = createSectionPickIndex(evaluation, section.xrayIds);
			expect({ name, index: index !== null }).toEqual({ name, index: true });
			const radius = sectionPickRadiusMeters(section, camera, FINE_CSS_PX, index!.extent);
			const span = Math.max(
				index!.extent.maxU - index!.extent.minU,
				index!.extent.maxV - index!.extent.minV,
			);
			expect({ name, usable: radius !== null && radius < span }).toEqual({ name, usable: true });
		}
	});

	it('returns exactly what the linear scan returns, over the whole sheet, in three poses', () => {
		let hits = 0;
		for (const [name, pose] of poses) {
			const camera = cameraOf(pose);
			const section = presentedOf(evaluation, camera);
			const frame = section.frame;
			const queries: StagePickQuery[] = [];
			for (let column = 0; column <= 22; column += 1) {
				for (let row = 0; row <= 22; row += 1) {
					const u = face.uMin - 0.25 + ((face.uMax - face.uMin + 0.5) * column) / 22;
					const v = face.vMin - 0.25 + ((face.vMax - face.vMin + 0.5) * row) / 22;
					queries.push(queryAt(cssOf(sectionWorldPoint(frame, u, v), camera)));
				}
			}
			// Two coarse positions per pose, so the wider tolerance is compared too.
			for (const [u, v] of [
				[0.2, 1.2],
				[face.uMax - 0.1, 2.1],
			] as const) {
				queries.push(queryAt(cssOf(sectionWorldPoint(frame, u, v), camera), 'hover', true));
			}
			for (const query of queries) {
				const localHit = sectionLocalHitAtCssOf(section, query.css, camera, camera.token);
				const production =
					localHit === null
						? null
						: sectionPickCandidateAt(query.css, section, query, camera, camera.token, localHit);
				const reference =
					localHit === null
						? null
						: (sectionPickCandidatesLinear(
								query.css,
								section,
								query,
								camera,
								camera.token,
								localHit,
							)[0] ?? null);
				expect({ pose: name, css: query.css, hit: shapeOf(production) }).toEqual({
					pose: name,
					css: query.css,
					hit: shapeOf(reference),
				});
				if (production !== null) hits += 1;
			}
		}
		expect(hits).toBeGreaterThan(200);
	});

	it('keeps the composition’s refusal and depth rules', () => {
		const camera = cameraOf(headOn);
		const section = presentedOf(evaluation, camera);
		const pickup = withSectionPick(() => null, () => section);
		const anchorCss = cssOf(sectionWorldPoint(section.frame, 0.6, 1.5), camera);
		const anchorQuery = queryAt(anchorCss);
		const anchorHit = sectionLocalHitAtCssOf(section, anchorQuery.css, camera, camera.token);
		expect(anchorHit).not.toBeNull();
		const anchor = sectionPickCandidatesLinear(
			anchorCss,
			section,
			anchorQuery,
			camera,
			camera.token,
			anchorHit!,
		)[0]!;
		const hitCss = cssOf(sectionWorldPoint(section.frame, anchor.local[0], anchor.local[1]), camera);
		const picked = pickup(queryAt(hitCss), contextOf(camera));
		expect(picked).not.toBeNull();
		expect(picked!.hit.sourceId).toBe(anchor.fragment.ref.sourceId);
		expect(picked!.planLayer).toBe(anchor.layer);
		expect(picked!.cssDistance).toBe(anchor.distanceCss);
		expect(picked!.refusal).toBeNull();
		expect(pickup(queryAt(hitCss, 'tool'), contextOf(camera))!.refusal).not.toBeNull();
	});

	it('never answers a hidden fragment from a stale x-ray cache', () => {
		const camera = cameraOf(headOn);
		const fragments = [
			syntheticFragment('anchor', 'cut', {
				kind: 'polygon',
				polygon: [
					[0, 0],
					[1, 0],
					[1, 3],
					[0, 3],
				],
			}),
			syntheticFragment('revealed-by-xray', 'hidden', {
				kind: 'polygon',
				polygon: [
					[-1, 0.2],
					[-0.4, 0.2],
					[-0.4, 0.8],
					[-1, 0.8],
				],
			}),
		];
		// One evaluation for every presentation: the grid is cached per
		// SectionEvaluation, so only a shared evaluation reaches the x-ray check.
		const plain = presentedSynthetic(fragments, parameters(), camera);
		const withXray = (xray: readonly string[]): PresentedSection => ({
			...plain,
			xrayIds: new Set(xray),
		});
		const xrayed = withXray(['revealed-by-xray']);
		const probe: SectionVec2 = [-0.7, 0.5];
		const probeCss = cssOf(sectionWorldPoint(plain.frame, probe[0], probe[1]), camera);
		const at = (target: PresentedSection) => {
			expect(target.evaluation).toBe(plain.evaluation);
			const query = queryAt(probeCss);
			const localHit = sectionLocalHitAtCssOf(target, query.css, camera, camera.token);
			expect(localHit).not.toBeNull();
			// The grid path, not the fallback scan, must be the one under test.
			const index = createSectionPickIndex(target.evaluation, target.xrayIds)!;
			const radius = sectionPickRadiusMeters(target, camera, FINE_CSS_PX, index.extent);
			expect(radius !== null && radius < index.extent.maxU - index.extent.minU).toBe(true);
			return sectionPickCandidateAt(query.css, target, query, camera, camera.token, localHit!);
		};
		// plain -> x-ray -> plain (the first Set object again) -> an equal fresh Set.
		expect(at(plain)).toBeNull();
		expect(at(xrayed)?.fragment.ref.sourceId).toBe('revealed-by-xray');
		// A revealed x-ray ranks below cut/projected and above Space fill.
		expect(at(xrayed)?.layer).toBe(15);
		expect(at(plain)).toBeNull();
		expect(at(withXray(['revealed-by-xray']))?.fragment.ref.sourceId).toBe('revealed-by-xray');
		expect(at(withXray([]))).toBeNull();
	});
});

describe('SL3c pick broad phase — coarse pointer tolerance', () => {
	it('accepts a hit 30 px away only when the pointer is coarse', () => {
		const section = parameters();
		const camera = cameraOf(sheetPose(section, sectionFaceOf(section, { min: 0, max: 3 })));
		const presented = presentedSynthetic(
			[
				syntheticFragment('stroke', 'projected', {
					kind: 'span',
					start: [-1, 1],
					end: [1, 1],
				}),
			],
			section,
			camera,
		);
		const frame = presented.frame;
		const startCss = cssOf(sectionWorldPoint(frame, -1, 1), camera);
		const endCss = cssOf(sectionWorldPoint(frame, 1, 1), camera);
		const middleCss = cssOf(sectionWorldPoint(frame, 0, 1), camera);
		const dx = endCss[0] - startCss[0];
		const dy = endCss[1] - startCss[1];
		const length = Math.hypot(dx, dy);
		// The stroke's CSS normal, so the offset is a true pixel distance.
		const normal: readonly [number, number] = [-dy / length, dx / length];
		const offset = (pixels: number): readonly [number, number] => [
			middleCss[0] + normal[0] * pixels,
			middleCss[1] + normal[1] * pixels,
		];
		const pickup = withSectionPick(() => null, () => presented);
		const at = (pixels: number, coarse: boolean) =>
			pickup(queryAt(offset(pixels), 'hover', coarse), contextOf(camera));
		const coarse30 = at(30, true);
		expect(coarse30).not.toBeNull();
		expect(coarse30!.hit.sourceId).toBe('stroke');
		expect(coarse30!.cssDistance).toBeGreaterThan(28);
		expect(coarse30!.cssDistance).toBeLessThan(32);
		expect(at(30, false)).toBeNull();
		// The fine tolerance still works inside its own radius.
		const fine6 = at(6, false);
		expect(fine6).not.toBeNull();
		expect(fine6!.cssDistance).toBeGreaterThan(4);
		expect(fine6!.cssDistance).toBeLessThan(8);
	});
});

describe('SL3c pick broad phase — the radius is a lower bound', () => {
	it('never lets the CSS chord fall below tolerance / radius × local distance', () => {
		const evaluation = evaluated();
		const face = sectionFaceOf(evaluation.parameters, { min: 0, max: 3 });
		const headOn = sheetPose(evaluation.parameters, face);
		const seed = { value: 20261129 };
		for (const pose of [
			headOn,
			{ ...headOn, azimuthRadians: headOn.azimuthRadians + 0.55, elevationRadians: 0.35 },
			{ ...headOn, azimuthRadians: headOn.azimuthRadians - 0.9, elevationRadians: 1.1 },
		]) {
			const camera = cameraOf(pose);
			const section = presentedOf(evaluation, camera);
			const index = createSectionPickIndex(evaluation, section.xrayIds);
			const radius = sectionPickRadiusMeters(section, camera, FINE_CSS_PX, index!.extent);
			expect(radius).not.toBeNull();
			expect(radius!).toBeGreaterThan(0);
			// The scale the proof claims: CSS pixels per local metre, at worst.
			const scale = FINE_CSS_PX / radius!;
			for (let sample = 0; sample < 200; sample += 1) {
				const spanU = index!.extent.maxU - index!.extent.minU;
				const spanV = index!.extent.maxV - index!.extent.minV;
				const from: SectionVec2 = [
					index!.extent.minU + randomPair(seed) * spanU,
					index!.extent.minV + randomPair(seed) * spanV,
				];
				const to: SectionVec2 = [
					index!.extent.minU + randomPair(seed) * spanU,
					index!.extent.minV + randomPair(seed) * spanV,
				];
				const localDistance = Math.hypot(from[0] - to[0], from[1] - to[1]);
				if (localDistance < 1e-9) continue;
				const fromCss = cssOf(sectionWorldPoint(section.frame, from[0], from[1]), camera);
				const toCss = cssOf(sectionWorldPoint(section.frame, to[0], to[1]), camera);
				const cssDistance = Math.hypot(fromCss[0] - toCss[0], fromCss[1] - toCss[1]);
				// 1e-9 of slack absorbs the projection's own round-off; the bound is
				// algebraic, so a real violation is orders of magnitude larger.
				expect(cssDistance).toBeGreaterThanOrEqual(scale * localDistance - 1e-9);
			}
		}
	});

	it('refuses an orthographic projection, where the perspective bound is false', () => {
		const evaluation = evaluated();
		// Top-down Plan, target off the sheet plane so the eye is not in it: a
		// vertical sheet is edge-on, so a pure-v displacement has zero image length.
		const state = createViewportCameraState({
			outputId: 'output-sl3c-pick-index',
			sessionEpoch: 'session-sl3c-pick-index',
			sourceRevision: 'content-sl3c-pick-index',
			reading: 'plan',
			pose: {
				target: [2, 0, 5],
				azimuthRadians: 0,
				elevationRadians: Math.PI / 2,
				targetPlaneHeightMeters: 12,
			},
			sceneRadiusMeters: 10,
		});
		const result = evaluateViewport(state, RECT, 0, 1);
		if (result.kind !== 'evaluated') throw new Error(result.reason);
		const camera = result.evaluation;
		expect(camera.projectionKind).toBe('plan-orthographic');
		const frame = sectionFrameOf(evaluation.parameters);
		const low = cssOf(sectionWorldPoint(frame, 1, 0.5), camera);
		const high = cssOf(sectionWorldPoint(frame, 1, 2.5), camera);
		expect(Math.hypot(low[0] - high[0], low[1] - high[1])).toBeLessThan(1e-6);
		const section = presentedOf(evaluation, camera);
		const index = createSectionPickIndex(evaluation, section.xrayIds)!;
		expect(sectionPickRadiusMeters(section, camera, FINE_CSS_PX, index.extent)).toBeNull();
	});
});
