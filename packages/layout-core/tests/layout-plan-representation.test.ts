/**
 * T1.P01.S02 — the ordinary horizontal Plan representation.
 *
 * The representation is the Layout-owned half of `T1.viewport-projection@1`'s
 * minimal Plan: it reads one compiled Layout and answers, per source, which stream
 * a fragment belongs to, what its Layout-native correspondence is, and why an
 * excluded source was excluded. The suite is deliberately split the way the plan's
 * criteria are:
 *
 * 1. **Real compiled geometry** proves the stream mapping, correspondence,
 *    membership and ordering against the canonical compiler (`cut` walls,
 *    `projected` floor slabs, `symbol` openings) — never a hand-drawn shape.
 * 2. **Constructed candidates** prove the branches the current single-datum format
 *    cannot reach yet (`projected` above the cut, `hidden` below it, an
 *    object's footprint, a Wall with no compiled solids).
 * 3. **Reveal** proves the one rule that a plain filter cannot express: eligibility
 *    is widened, the declared reason is not rewritten, and geometry is not invented.
 *
 * The compiled input is asserted to be unmutated, because the invariant that gives
 * this representation its authority is read-only consumption of the one compiler's
 * output.
 */
import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometry, createLayoutCompileSession, type CompiledLayoutGeometry, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { createPlanRetainer, eligiblePlanFragments, evaluateLayoutPlan, planDependsOnTarget, planFragmentOf, planMembershipOf, planTargetsLiveView, type PlanEvaluation, type PlanParameters, type PlanSourceContext } from '@portfolio/layout-core/world';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION, WALL_AUTHORING_DEFAULT_HEIGHT, type LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';

/**
 * One closed rectangular Room (4×3 m) with four boundary Walls — the same
 * canonical wall-first shape the kernel suites use, so this suite never invents a
 * second way to build a valid document.
 */
function rectangleDocument(options: { elevation?: number; wallHeight?: number } = {}): LayoutDocumentWallFirst {
	const corners: Array<[string, number, number]> = [
		['j1', 0, 0],
		['j2', 4, 0],
		['j3', 4, 3],
		['j4', 0, 3]
	];
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor', name: 'Floor 1', elevation: options.elevation ?? 0 }],
		junctions: corners.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 })),
		walls: (
			[
				['w1', 'j1', 'j2'],
				['w2', 'j2', 'j3'],
				['w3', 'j3', 'j4'],
				['w4', 'j4', 'j1']
			] as const
		).map(([id, startJunctionId, endJunctionId]) => ({
			id,
			levelId: 'floor',
			startJunctionId,
			endJunctionId,
			thickness: 0.2,
			height: options.wallHeight ?? WALL_AUTHORING_DEFAULT_HEIGHT,
			top: { kind: 'level' },
			centerline: { kind: 'line' } as const
		})),
		rooms: [
			{
				id: 'room-a',
				name: 'Room A',
				boundary: [
					{ wallId: 'w1', direction: 'forward' },
					{ wallId: 'w2', direction: 'forward' },
					{ wallId: 'w3', direction: 'forward' },
					{ wallId: 'w4', direction: 'forward' }
				],
				virtualEdges: [], overhead: 'closed',
			}
		],
		openings: [],
		objects: [],
		voids: [],
		regions: []
	};
}

/** The same document with one 0.9 m door in `w1`, hosting a real Opening interval. */
function withDoor(document: LayoutDocumentWallFirst): LayoutDocumentWallFirst {
	return {
		...document,
		openings: [
			{
				id: 'door-1',
				wallId: 'w1',
				kind: 'door' as const,
				offset: 1,
				width: 0.9,
				height: 2.1,
				sillHeight: 0,
				profile: 'rectangular' as const
			}
		]
	};
}

const OUTPUT_IDENTITY = { generationId: 'gen-1', target: [2, 1.5] as LayoutVec2, datumMeters: 0 };

function parameters(overrides: Partial<PlanParameters> = {}): PlanParameters {
	return {
		cutHeightMeters: 1.2,
		depthMeters: 100,
		lateralSpanHalfWidthMeters: null,
		sourceKindFilter: null,
		reveal: [],
		...overrides
	};
}

function context(overrides: Partial<PlanSourceContext> = {}): PlanSourceContext {
	return { ...OUTPUT_IDENTITY, ...overrides };
}

function evaluation(
	compiled: CompiledLayoutGeometry,
	given: Partial<PlanParameters> = {},
	source: Partial<PlanSourceContext> = {}
): PlanEvaluation {
	const result = evaluateLayoutPlan(compiled, parameters(given), context(source));
	if (result.kind !== 'evaluated') throw new Error(`expected an evaluated plan: ${JSON.stringify(result.issues)}`);
	return result.plan;
}

/**
 * A compiled geometry assembled from explicit records. Used only for the branches
 * the current single-datum format cannot produce yet — never as a substitute for
 * the real compiler, which owns the cases above.
 */
function constructed(parts: Partial<CompiledLayoutGeometry>): CompiledLayoutGeometry {
	return {
		floors: [],
		rooms: [],
		walls: [],
		objects: [],
		regions: [],
		queries: { points: [], spans: [], polygons: [], aabbs: [] },
		bounds: null,
		...parts
	};
}

function constructedObject(input: { id: string; minY: number; maxY: number; footprint?: LayoutVec2[] }): CompiledLayoutGeometry['objects'][number] {
	const footprint: LayoutVec2[] = input.footprint ?? [
		[0, 0],
		[1, 0],
		[1, 1],
		[0, 1]
	];
	return {
		id: input.id,
		cacheKey: `cache-${input.id}`,
		objectId: input.id,
		kind: 'box',
		position: [0.5, input.maxY, 0.5],
		rotation: [0, 0, 0],
		dimensions: [1, input.maxY - input.minY, 1],
		readonly: false,
		worldAabb: { min: [0, input.minY, 0], max: [1, input.maxY, 1] },
		planFootprint: footprint
	};
}

describe('Plan representation over real compiled geometry', () => {
	const compiled = compileWallFirstLayoutGeometry(withDoor(rectangleDocument())).geometry;

	it('places cut Walls, the projected floor slab and the Opening symbol', () => {
		const plan = evaluation(compiled);
		expect(plan.cutElevationMeters).toBeCloseTo(1.2, 12);
		expect(plan.streams.cut.length).toBeGreaterThan(0);
		expect(plan.streams.cut.every((fragment) => fragment.ref.sourceKind === 'wall')).toBe(true);
		expect(plan.streams.cut.every((fragment) => fragment.elevationMeters === plan.cutElevationMeters)).toBe(true);
		// A floor slab sits below the cut plane, so the Plan shows it by projection.
		expect(plan.streams.projected.map((fragment) => fragment.ref.sourceId)).toContain('room-a');
		expect(plan.streams.symbol.map((fragment) => fragment.ref.sourceId)).toContain('door-1');
	});

	it('carries Layout-native correspondence with the caller generation on every fragment', () => {
		const plan = evaluation(compiled);
		for (const fragment of plan.fragments) {
			expect(fragment.ref.generationId).toBe('gen-1');
			expect(fragment.ref.sourceId).not.toBe('');
			expect(['wall', 'opening', 'object', 'room-floor']).toContain(fragment.ref.sourceKind);
			expect(['cut', 'projected', 'hidden', 'symbol']).toContain(fragment.ref.stream);
			if (fragment.ref.subRef !== null) {
				expect(['component', 'interval']).toContain(fragment.ref.subRef.kind);
				if (fragment.ref.subRef.kind === 'interval') {
					expect(Number.isFinite(fragment.ref.subRef.start)).toBe(true);
					expect(fragment.ref.subRef.end).toBeGreaterThan(fragment.ref.subRef.start);
				}
			}
		}
		// The Opening's interval is its authored span along its own Wall.
		const opening = plan.streams.symbol.find((fragment) => fragment.ref.sourceId === 'door-1')!;
		expect(opening.ref.subRef).toEqual({ kind: 'interval', start: 1, end: 1.9 });
	});

	it('keeps a fragment and its source membership together', () => {
		const plan = evaluation(compiled);
		for (const fragment of plan.fragments) {
			const row = planMembershipOf(plan, fragment.ref.sourceId)!;
			expect(fragment.membership).toBe(row.reason);
			expect(row.eligible).toBe(true);
		}
		// Every compiled Wall and Room reports exactly one membership row, even when it
		// contributes several fragments — membership is per source, not per primitive.
		expect(plan.membership.filter((row) => row.sourceKind === 'wall').map((row) => row.sourceId).sort()).toEqual([
			'w1',
			'w2',
			'w3',
			'w4'
		]);
	});

	it('is deterministic and depends on stable identity, not array order', () => {
		const forward = evaluation(compiled);
		const reversed = evaluation({
			...compiled,
			walls: [...compiled.walls].reverse(),
			rooms: [...compiled.rooms].reverse()
		});
		expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
	});

	it('never mutates the compiled input', () => {
		const before = JSON.stringify(compiled);
		evaluation(compiled);
		evaluation(compiled, { sourceKindFilter: ['wall'] as const, reveal: ['w1'] });
		expect(JSON.stringify(compiled)).toBe(before);
	});
});

describe('Plan membership reasons', () => {
	it('reports outside-depth for a source below the depth window', () => {
		const shallow = constructed({ objects: [constructedObject({ id: 'low', minY: 0, maxY: 0.3 })] });
		const plan = evaluation(shallow, { depthMeters: 0.5 });
		const row = planMembershipOf(plan, 'low')!;
		expect(row.reason).toBe('outside-depth');
		expect(row.depthBelowCutMeters).toBeCloseTo(0.9, 12);
		expect(row.eligible).toBe(false);
		expect(plan.fragments).toEqual([]);
		expect(eligiblePlanFragments(plan)).toEqual([]);
	});

	it('reports outside-span only when a lateral span is declared', () => {
		const compiled = compileWallFirstLayoutGeometry(rectangleDocument()).geometry;
		const unbounded = evaluation(compiled);
		expect(unbounded.lateralSpanHalfWidthMeters).toBeNull();
		expect(unbounded.membership.every((row) => row.lateralDistanceMeters === null)).toBe(true);
		expect(unbounded.membership.every((row) => row.reason === 'included')).toBe(true);

		// The target sits in the middle of the 4×3 m room: every Wall is 1.5 m or more
		// away, so a 1 m half-width excludes all four and keeps the floor it contains.
		const bounded = evaluation(compiled, { lateralSpanHalfWidthMeters: 1 });
		expect(bounded.membership.filter((row) => row.reason === 'outside-span').map((row) => row.sourceId).sort()).toEqual([
			'w1',
			'w2',
			'w3',
			'w4'
		]);
		expect(planMembershipOf(bounded, 'room-a')!.reason).toBe('included');
		expect(planMembershipOf(bounded, 'room-a')!.lateralDistanceMeters).toBe(0);
	});

	it('reports no-meaningful-projection for a Wall with no compiled solids', () => {
		const compiled = compileWallFirstLayoutGeometry(rectangleDocument()).geometry;
		const stripped = constructed({
			walls: compiled.walls.map((wall) => ({ ...wall, solidSpans: [], openings: [] }))
		});
		const plan = evaluation(stripped);
		for (const wall of compiled.walls) {
			expect(planMembershipOf(plan, wall.wallId)!.reason).toBe('no-meaningful-projection');
		}
		expect(plan.fragments).toEqual([]);
	});

	it('places a source above the cut plane in projected and below it in hidden', () => {
		const high = constructed({ objects: [constructedObject({ id: 'high', minY: 2, maxY: 3 })] });
		expect(planMembershipOf(evaluation(high), 'high')!.reason).toBe('included');
		expect(evaluation(high).streams.projected.map((fragment) => fragment.ref.sourceId)).toEqual(['high']);

		const low = constructed({ objects: [constructedObject({ id: 'low', minY: 0, maxY: 0.3 })] });
		expect(evaluation(low).streams.hidden.map((fragment) => fragment.ref.sourceId)).toEqual(['low']);

		const straddling = constructed({ objects: [constructedObject({ id: 'mid', minY: 1, maxY: 2 })] });
		const midPlan = evaluation(straddling);
		expect(midPlan.streams.cut.map((fragment) => fragment.ref.sourceId)).toEqual(['mid']);
		expect(midPlan.streams.cut[0]!.elevationMeters).toBe(midPlan.cutElevationMeters);
	});
});

describe('Plan reveal', () => {
	const compiled = compileWallFirstLayoutGeometry(rectangleDocument()).geometry;

	it('reports filtered-type and reveals eligibility without rewriting the reason', () => {
		const filtered = evaluation(compiled, { sourceKindFilter: ['room-floor'] as const });
		expect(planMembershipOf(filtered, 'w1')!.reason).toBe('filtered-type');
		expect(planMembershipOf(filtered, 'w1')!.eligible).toBe(false);
		expect(filtered.fragments.every((fragment) => fragment.ref.sourceKind === 'room-floor')).toBe(true);

		const revealed = evaluation(compiled, { sourceKindFilter: ['room-floor'] as const, reveal: ['w1'] });
		const row = planMembershipOf(revealed, 'w1')!;
		expect(row.reason).toBe('filtered-type');
		expect(row.revealed).toBe(true);
		expect(row.drawn).toBe(true);
		expect(row.eligible).toBe(true);
		expect(revealed.fragments.some((fragment) => fragment.ref.sourceId === 'w1')).toBe(true);
		// Reveal is a union of declared source identities: an unknown id is ignored and reported.
		expect(revealed.unmatchedRevealIds).toEqual([]);
		const unknown = evaluation(compiled, { reveal: ['nobody'] });
		expect(unknown.unmatchedRevealIds).toEqual(['nobody']);
		expect(unknown.membership.every((rule) => rule.revealed === false)).toBe(true);
	});

	it('does not invent geometry for a revealed source that has none', () => {
		const stripped = constructed({
			walls: compiled.walls.map((wall) => ({ ...wall, solidSpans: [], openings: [] }))
		});
		const plan = evaluation(stripped, { reveal: ['w1'] });
		const row = planMembershipOf(plan, 'w1')!;
		expect(row.revealed).toBe(true);
		expect(row.eligible).toBe(true);
		expect(row.reason).toBe('no-meaningful-projection');
		expect(plan.fragments).toEqual([]);
	});

	it('keeps a revealed source inside the depth window it was measured against', () => {
		const shallow = constructed({ objects: [constructedObject({ id: 'low', minY: 0, maxY: 0.3 })] });
		const plan = evaluation(shallow, { depthMeters: 0.5, reveal: ['low'] });
		expect(plan.depthMeters).toBe(0.5);
		expect(planMembershipOf(plan, 'low')!.reason).toBe('outside-depth');
		expect(plan.streams.hidden.map((fragment) => fragment.ref.sourceId)).toEqual(['low']);
	});
});

describe('Plan parameter boundary', () => {
	const compiled = compileWallFirstLayoutGeometry(rectangleDocument()).geometry;

	it('refuses a missing or non-positive depth', () => {
		for (const depthMeters of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			const result = evaluateLayoutPlan(compiled, parameters({ depthMeters }), context());
			expect(result.kind).toBe('refused');
			if (result.kind === 'refused') expect(result.code).toBe('invalid-parameters');
		}
	});

	it('refuses non-finite parameters and an empty lateral span', () => {
		for (const overrides of [
			{ cutHeightMeters: Number.NaN },
			{ lateralSpanHalfWidthMeters: 0 },
			{ lateralSpanHalfWidthMeters: Number.NEGATIVE_INFINITY },
			{ sourceKindFilter: [] as const }
		]) {
			const result = evaluateLayoutPlan(compiled, parameters(overrides), context());
			expect(result.kind).toBe('refused');
		}
	});

	it('refuses an invalid context separately from invalid parameters', () => {
		const result = evaluateLayoutPlan(compiled, parameters(), context({ generationId: ' ' }));
		expect(result.kind).toBe('refused');
		if (result.kind === 'refused') expect(result.code).toBe('invalid-context');
		for (const bad of [
			context({ target: [Number.NaN, 0] as LayoutVec2 }),
			context({ datumMeters: Number.POSITIVE_INFINITY })
		]) {
			const refused = evaluateLayoutPlan(compiled, parameters(), bad);
			expect(refused.kind).toBe('refused');
			if (refused.kind === 'refused') expect(refused.code).toBe('invalid-context');
		}
	});

	it('takes the cut height relative to the level datum', () => {
		const raised = compileWallFirstLayoutGeometry(rectangleDocument({ elevation: 2 })).geometry;
		const plan = evaluation(raised, { cutHeightMeters: 1.2 }, { datumMeters: 2 });
		expect(plan.cutElevationMeters).toBeCloseTo(3.2, 12);
		// The walls reach the raised datum too, so the cut plane still passes through them.
		expect(plan.streams.cut.length).toBeGreaterThan(0);
	});
});

/**
 * The inspection target is a **view** fact, not a Layout fact, unless the caller
 * asks for a bounded lateral span. These tests exist because a host that retains
 * one Plan evaluation while the target moves (a pan) is exact only when that is
 * true — so it is proved here rather than assumed at the call site.
 */
describe('Plan inspection target — what it can and cannot change', () => {
	const compiled = compileWallFirstLayoutGeometry(withDoor(rectangleDocument())).geometry;

	it('leaves every fragment, membership row, stream and bound identical when the span is unbounded', () => {
		const near = evaluation(compiled, {}, { target: [0.2, 0.2] });
		const far = evaluation(compiled, {}, { target: [400, -250] });
		expect(far.fragments).toEqual(near.fragments);
		expect(far.membership).toEqual(near.membership);
		expect(far.streams).toEqual(near.streams);
		expect(far.bounds).toEqual(near.bounds);
		expect(far.unmatchedRevealIds).toEqual(near.unmatchedRevealIds);
		// The echo is the only difference — and it is the field a host keeps live.
		expect(far.target).toEqual([400, -250]);
		expect(near.target).toEqual([0.2, 0.2]);
	});

	it('reports exactly when the target is an input', () => {
		expect(planDependsOnTarget(parameters())).toBe(false);
		expect(planDependsOnTarget(parameters({ lateralSpanHalfWidthMeters: 6 }))).toBe(true);
	});

	it('does change membership when the lateral span is bounded, so the predicate is not vacuous', () => {
		// The rectangle is 4 × 3 m; a 2 m half-width around one corner cannot reach the
		// opposite one, while a target in the middle reaches everything.
		const corner = evaluation(compiled, { lateralSpanHalfWidthMeters: 2 }, { target: [-40, -40] });
		const middle = evaluation(compiled, { lateralSpanHalfWidthMeters: 2 }, { target: [2, 1.5] });
		expect(corner.fragments.length).toBe(0);
		expect(corner.membership.every((row) => row.reason === 'outside-span' || row.reason === 'no-meaningful-projection')).toBe(true);
		expect(middle.fragments.length).toBeGreaterThan(0);
	});

	it('keeps one evaluation object and reports the live target through it', () => {
		const retained = evaluation(compiled, {}, { target: [0, 0] });
		let live: LayoutVec2 = [0, 0];
		const patched = planTargetsLiveView(retained, () => live);
		// The geometry is the retained one: no rebuild, no copy of the project.
		expect(patched.fragments).toBe(retained.fragments);
		expect(patched.membership).toBe(retained.membership);
		expect(patched.streams).toBe(retained.streams);
		live = [12, -3.5];
		expect(patched.target).toEqual([12, -3.5]);
		// Everything except the echo is still identical to the evaluation.
		expect({ ...patched, target: [0, 0] }).toEqual(retained);
	});

	it('never reports a non-finite live target on an evaluated plan', () => {
		// The parameter boundary refuses a non-finite target, so no evaluated plan can
		// honestly carry one; the retained echo stays at the evaluated target instead.
		const retained = evaluation(compiled, {}, { target: [1, 2] });
		const patched = planTargetsLiveView(retained, () => [Number.NaN, 0] as LayoutVec2);
		expect(patched.target).toEqual([1, 2]);
	});
});

describe('Plan fragment lookup', () => {
	const compiled = compileWallFirstLayoutGeometry(withDoor(rectangleDocument())).geometry;

	it('answers the first fragment of a source, exactly as a scan would', () => {
		const plan = evaluation(compiled);
		for (const sourceId of new Set(plan.fragments.map((fragment) => fragment.ref.sourceId))) {
			expect(planFragmentOf(plan, sourceId)).toBe(
				plan.fragments.find((fragment) => fragment.ref.sourceId === sourceId)
			);
		}
		expect(planFragmentOf(plan, 'not-a-source')).toBeUndefined();
	});

	it('is indexed against the fragment array itself', () => {
		const plan = evaluation(compiled);
		const sourceId = plan.fragments[0]!.ref.sourceId;
		const first = planFragmentOf(plan, sourceId);
		// Repeated lookups are the same answer, and a *different* evaluation cannot be
		// served from another one's index.
		expect(planFragmentOf(plan, sourceId)).toBe(first);
		const other = evaluation(compiled, { reveal: [sourceId] });
		expect(planFragmentOf(other, sourceId)?.ref.sourceId).toBe(sourceId);
	});
});

/**
 * Ground and Gallery, offset in plan so both compile; `w1` is a double-height
 * Wall. The Ground storey is a production slabless stack: its Walls are the
 * Gallery datum's full height, so their tops touch the boundary rather than
 * leaving the 0.3 m air gap a shorter fixture would hide a tiering defect in.
 */
function twoLevelDocument(): LayoutDocumentWallFirst {
	const ground = rectangleDocument();
	const galleryCorners: Array<[string, number, number]> = [
		['gj1', 10, 0],
		['gj2', 14, 0],
		['gj3', 14, 3],
		['gj4', 10, 3],
	];
	const galleryWalls = (
		[
			['g1', 'gj1', 'gj2'],
			['g2', 'gj2', 'gj3'],
			['g3', 'gj3', 'gj4'],
			['g4', 'gj4', 'gj1'],
		] as const
	).map(([id, startJunctionId, endJunctionId]) => ({
		id,
		levelId: 'gallery',
		startJunctionId,
		endJunctionId,
		thickness: 0.2,
		height: 2.7,
		top: { kind: 'level' as const },
		centerline: { kind: 'line' as const },
	}));
	return {
		...ground,
		levels: [
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'gallery', name: 'Gallery', elevation: 3 },
		],
		junctions: [
			...ground.junctions,
			...galleryCorners.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 })),
		],
		walls: [
			...ground.walls.map((wall) => ({
				...wall,
				levelId: 'ground',
				height: wall.id === 'w1' ? 6 : 3,
			})),
			...galleryWalls,
		],
		// A Ground Opening crossing the Gallery datum and a Ground Object whose top
		// just touches it: both belong to the trace, and their compiled Level is what
		// keeps them out of the Gallery Plan.
		openings: [
			{
				id: 'ground-clerestory',
				wallId: 'w1',
				kind: 'window' as const,
				offset: 0.5,
				width: 1,
				height: 2,
				sillHeight: 2.2,
				profile: 'rectangular' as const,
			},
		],
		objects: [
			{
				id: 'ground-high-box',
				levelId: 'ground',
				kind: 'box' as const,
				position: [2, 2.55, 2] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
				dimensions: [0.5, 0.9, 0.5] as [number, number, number],
				roomId: 'room-ground',
			},
		],
		rooms: [
			{ ...ground.rooms[0]!, id: 'room-ground' },
			{
				id: 'room-gallery',
				name: 'Gallery',
				boundary: galleryWalls.map((wall) => ({ wallId: wall.id, direction: 'forward' as const })),
				virtualEdges: [],
				overhead: 'closed' as const,
			},
		],
	};
}

/** Ground, Gallery and a Basement, with a shed whose underside crosses the Ground cut. */
function threeLevelDocument(): LayoutDocumentWallFirst {
	const document = withStorey(twoLevelDocument(), { id: 'basement', elevation: -3, x: 30 });
	return {
		...document,
		// A Basement object whose top reaches into the Ground band: the Ground
		// Plan's trace must exclude it by its compiled Level, not by its elevation.
		objects: [
			...document.objects,
			{
				id: 'basement-reacher',
				levelId: 'basement',
				kind: 'box' as const,
				position: [31, 2, 1] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
				dimensions: [0.5, 4, 0.5] as [number, number, number],
				roomId: 'room-basement',
			},
		],
		regions: [
			{
				id: 'ground-canopy',
				levelId: 'ground',
				role: 'overhead' as const,
				footprint: {
					kind: 'polygon' as const,
					points: [[20, 0], [24, 0], [24, 4], [20, 4]] as LayoutVec2[],
				},
				elevation: 0.5,
				thickness: 0.2,
				form: { kind: 'shed' as const, rise: 1.5, azimuth: Math.PI / 2 },
				intendedGaps: [],
				name: 'Ground canopy',
			},
		],
	};
}

/** Add an isolated storey to the two-Level fixture, for tier and depth witnesses. */
function withStorey(
	document: LayoutDocumentWallFirst,
	input: { id: string; elevation: number; x: number },
): LayoutDocumentWallFirst {
	const corners: Array<[string, number, number]> = [
		[`${input.id}-j1`, input.x, 0],
		[`${input.id}-j2`, input.x + 4, 0],
		[`${input.id}-j3`, input.x + 4, 3],
		[`${input.id}-j4`, input.x, 3],
	];
	const walls = (
		[
			[`${input.id}-1`, `${input.id}-j1`, `${input.id}-j2`],
			[`${input.id}-2`, `${input.id}-j2`, `${input.id}-j3`],
			[`${input.id}-3`, `${input.id}-j3`, `${input.id}-j4`],
			[`${input.id}-4`, `${input.id}-j4`, `${input.id}-j1`],
		] as const
	).map(([id, startJunctionId, endJunctionId]) => ({
		id,
		levelId: input.id,
		startJunctionId,
		endJunctionId,
		thickness: 0.2,
		height: 2.7,
		top: { kind: 'level' as const },
		centerline: { kind: 'line' as const },
	}));
	return {
		...document,
		levels: [
			...document.levels,
			{ id: input.id, name: input.id, elevation: input.elevation },
		],
		junctions: [
			...document.junctions,
			...corners.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 })),
		],
		walls: [...document.walls, ...walls],
		rooms: [
			...document.rooms,
			{
				id: `room-${input.id}`,
				name: input.id,
				boundary: walls.map((wall) => ({ wallId: wall.id, direction: 'forward' as const })),
				virtualEdges: [],
				overhead: 'closed' as const,
			},
		],
	};
}

describe('multi-Level Plan tiers (ML3)', () => {
	const document = twoLevelDocument();
	const compiled = compileWallFirstLayoutGeometry(document).geometry;
	const gallery = evaluation(compiled, {}, { datumMeters: 3 });

	it('keeps a double-height Ground Wall as a pickable cut from the Gallery', () => {
		const cut = gallery.streams.cut.find((fragment) => fragment.ref.sourceId === 'w1');
		expect(cut).toBeDefined();
		expect(gallery.membership.find((row) => row.sourceId === 'w1')?.reason).toBe('included');
		expect(eligiblePlanFragments(gallery).some((fragment) => fragment.ref.sourceId === 'w1')).toBe(
			true,
		);
	});

	it('bottoms the depth window at the working datum and traces the storey below', () => {
		const groundFloor = compiled.floors.find((floor) => floor.elevation === 0)!;
		expect(gallery.levelBelow?.levelId).toBe(groundFloor.floorId);
		expect(gallery.levelBelow?.datumMeters).toBe(0);
		// §6.4: depth reaches the highest datum at or below the horizon, which is
		// the Gallery's own datum. The Ground storey is the trace, not Plan content.
		expect(gallery.depthMeters).toBeCloseTo(1.2, 6);
		expect(gallery.cutElevationMeters).toBeCloseTo(4.2, 6);
		for (const sourceId of ['w2', 'room-ground']) {
			const row = gallery.membership.find((candidate) => candidate.sourceId === sourceId)!;
			expect(row.reason).toBe('outside-depth');
			expect(row.drawn).toBe(false);
			expect(row.eligible).toBe(false);
		}
		expect(gallery.fragments.some((fragment) => fragment.ref.sourceId === 'room-ground')).toBe(
			false,
		);
		const trace = gallery.levelBelow?.fragments ?? [];
		for (const sourceId of ['room-ground', 'w2']) {
			const fragment = trace.find((candidate) => candidate.ref.sourceId === sourceId);
			expect(fragment).toBeDefined();
			expect(fragment?.ref.stream).toBe('hidden');
			expect(fragment?.elevationMeters).toBeCloseTo(1.2, 6);
		}
		// The Gallery floor is the working surface and stays projected.
		expect(gallery.streams.projected.some((fragment) => fragment.ref.sourceId === 'room-gallery')).toBe(
			true,
		);
	});

	it('draws the next storey flat carrier as overhead ink and never picks it', () => {
		const fromGround = evaluation(compiled, {}, { datumMeters: 0 });
		const carrier = fromGround.membership.find((row) => row.sourceId === 'room-gallery')!;
		expect(carrier.reason).toBe('included');
		expect(carrier.drawn).toBe(true);
		expect(carrier.eligible).toBe(false);
		const fragment = fromGround.fragments.find(
			(candidate) => candidate.ref.sourceId === 'room-gallery',
		);
		expect(fragment?.ref.stream).toBe('hidden');
		expect(
			eligiblePlanFragments(fromGround).some(
				(candidate) => candidate.ref.sourceId === 'room-gallery',
			),
		).toBe(false);
		// The Gallery Walls are based at the next datum: physically absent, not overhead.
		const wall = fromGround.membership.find((row) => row.sourceId === 'g1')!;
		expect(wall.drawn).toBe(false);
		expect(wall.eligible).toBe(false);
	});

	it('replays the directly preceding Level at its own cut in a three-Level stack', () => {
		const document = threeLevelDocument();
		const compiled = compileWallFirstLayoutGeometry(document).geometry;
		const fromGallery = evaluation(compiled, {}, { datumMeters: 3 });
		const groundPlan = evaluation(compiled, {}, { datumMeters: 0 });

		// The Ground storey is not pickable from the Gallery, and the Basement is not
		// part of either the Gallery's Plan or its trace.
		for (const sourceId of ['w2', 'room-ground', 'ground-canopy', 'basement-1']) {
			const row = fromGallery.membership.find((candidate) => candidate.sourceId === sourceId)!;
			expect(row.reason).toBe('outside-depth');
			expect(row.drawn).toBe(false);
		}
		const trace = fromGallery.levelBelow!;
		expect(trace.levelId).toBe(compiled.floors.find((floor) => floor.elevation === 0)!.floorId);
		expect(trace.cutElevationMeters).toBeCloseTo(1.2, 6);
		expect(trace.fragments.every((fragment) => fragment.elevationMeters === trace.cutElevationMeters)).toBe(
			true,
		);
		expect(trace.fragments.some((fragment) => fragment.ref.sourceId === 'w2')).toBe(true);
		expect(trace.fragments.some((fragment) => fragment.ref.sourceId === 'room-ground')).toBe(true);
		expect(trace.fragments.some((fragment) => fragment.ref.sourceId === 'basement-1')).toBe(false);

		// A shed crosses the Ground cut in parts: the trace must carry that cut's
		// partition, which is the Ground Plan's own drawn Region geometry.
		const groundRegion = groundPlan.fragments.filter(
			(fragment) => fragment.ref.sourceId === 'ground-canopy',
		);
		const traceRegion = trace.fragments.filter(
			(fragment) => fragment.ref.sourceId === 'ground-canopy',
		);
		expect(groundRegion.length).toBeGreaterThan(1);
		expect(traceRegion.map((fragment) => fragment.geometry)).toEqual(
			groundRegion.map((fragment) => fragment.geometry),
		);

		// The same shed proves eligibility is per fragment: its cut part is pickable
		// while its overhead part is drawn but never picked.
		const pickableRegion = eligiblePlanFragments(groundPlan).filter(
			(fragment) => fragment.ref.sourceId === 'ground-canopy',
		);
		const overheadRegion = groundRegion.filter((fragment) => !fragment.eligible);
		expect(pickableRegion.length).toBeGreaterThan(0);
		expect(pickableRegion.length).toBeLessThan(groundRegion.length);
		expect(overheadRegion.length).toBeGreaterThan(0);
		expect(overheadRegion.every((fragment) => fragment.ref.stream === 'hidden')).toBe(true);
		expect(pickableRegion.every((fragment) => fragment.eligible)).toBe(true);
		// The retained evaluation carries the same predicate and projection.
		const retainedGround = createPlanRetainer().evaluate(
			compiled,
			parameters(),
			context({ datumMeters: 0 }),
		);
		expect(retainedGround.kind).toBe('evaluated');
		if (retainedGround.kind !== 'evaluated') return;
		expect(retainedGround.plan).toEqual(groundPlan);
		expect(eligiblePlanFragments(retainedGround.plan)).toEqual(
			eligiblePlanFragments(groundPlan),
		);

		// From the Ground, the Basement is the directly preceding Level: it is outside
		// the Ground depth window and only the trace draws it, at the Basement's cut.
		expect(fromGallery.fragments.some((fragment) => fragment.ref.sourceId === 'basement-1')).toBe(
			false,
		);
		const basement = groundPlan.levelBelow!;
		expect(basement.levelId).toBe(compiled.floors.find((floor) => floor.elevation === -3)!.floorId);
		expect(basement.cutElevationMeters).toBeCloseTo(-1.8, 6);
		expect(basement.fragments.some((fragment) => fragment.ref.sourceId === 'basement-1')).toBe(
			true,
		);
		for (const sourceId of ['basement-1', 'room-basement']) {
			const row = groundPlan.membership.find((candidate) => candidate.sourceId === sourceId)!;
			expect(row.reason).toBe('outside-depth');
			expect(row.drawn).toBe(false);
		}
	});

	it('keeps an above-tier source physically absent even when revealed', () => {
		const document = withStorey(twoLevelDocument(), { id: 'roof', elevation: 6, x: 20 });
		const compiled = compileWallFirstLayoutGeometry(document).geometry;
		const plan = evaluation(compiled, { reveal: ['roof-1'] }, { datumMeters: 3 });
		const row = plan.membership.find((candidate) => candidate.sourceId === 'roof-1')!;
		expect(row.reason).toBe('outside-depth');
		expect(row.drawn).toBe(false);
		expect(row.eligible).toBe(false);
		expect(plan.fragments.some((fragment) => fragment.ref.sourceId === 'roof-1')).toBe(false);
	});

	it('keeps a source beneath the multi-Level depth boundary absent under Reveal', () => {
		const revealed = evaluation(compiled, { reveal: ['w2', 'room-ground'] }, { datumMeters: 3 });
		for (const sourceId of ['w2', 'room-ground']) {
			const row = revealed.membership.find((candidate) => candidate.sourceId === sourceId)!;
			expect(row.revealed).toBe(true);
			expect(row.reason).toBe('outside-depth');
			expect(row.drawn).toBe(false);
			expect(row.eligible).toBe(false);
		}
		expect(revealed.fragments.some((fragment) => fragment.ref.sourceId === 'w2')).toBe(false);

		// A shallower inspection window at the working datum stays revealable: the
		// Ground floor is inside the physical tier but below the 0.2 m depth.
		const shallow = evaluation(
			compiled,
			{ depthMeters: 0.2, reveal: ['room-ground'] },
			{ datumMeters: 0 },
		);
		const row = shallow.membership.find((candidate) => candidate.sourceId === 'room-ground')!;
		expect(row.reason).toBe('outside-depth');
		expect(row.revealed).toBe(true);
		expect(row.drawn).toBe(true);
		expect(row.eligible).toBe(true);
		expect(shallow.fragments.some((fragment) => fragment.ref.sourceId === 'room-ground')).toBe(
			true,
		);
	});

	it('keeps an Opening and a room-owned Object on the retained trace by their Level', () => {
		// The reference trace selects by the compiled source's Level. Without that
		// identity the retainer falls back to the below cut's elevation band, which
		// drops these two (they reach the working datum) and leaks the Basement one.
		const trace = gallery.levelBelow!;
		for (const sourceId of ['ground-clerestory', 'ground-high-box']) {
			expect(trace.fragments.some((fragment) => fragment.ref.sourceId === sourceId)).toBe(true);
		}
		const retained = createPlanRetainer().evaluate(
			compiled,
			parameters(),
			context({ datumMeters: 3 }),
		);
		expect(retained.kind).toBe('evaluated');
		if (retained.kind !== 'evaluated') return;
		expect(retained.plan.levelBelow).toEqual(gallery.levelBelow);

		const stacked = threeLevelDocument();
		const stackedCompiled = compileWallFirstLayoutGeometry(stacked).geometry;
		const fromGallery = evaluation(stackedCompiled, {}, { datumMeters: 3 });
		expect(
			fromGallery.levelBelow?.fragments.some(
				(fragment) => fragment.ref.sourceId === 'basement-reacher',
			),
		).toBe(false);
		const retainedStacked = createPlanRetainer().evaluate(
			stackedCompiled,
			parameters(),
			context({ datumMeters: 3 }),
		);
		expect(retainedStacked.kind).toBe('evaluated');
		if (retainedStacked.kind !== 'evaluated') return;
		expect(retainedStacked.plan.levelBelow).toEqual(fromGallery.levelBelow);
	});

	it('keeps the trace exact when a delta re-derives an Opening and an Object', () => {
		const session = createLayoutCompileSession();
		const firstCompiled = session.compile(document).geometry;
		const retainer = createPlanRetainer();
		const first = retainer.evaluate(
			firstCompiled,
			parameters(),
			context({ datumMeters: 3 }),
		);
		expect(first.kind).toBe('evaluated');
		if (first.kind !== 'evaluated') return;

		// Neither edit adds or removes a source, so the compiler's root difference
		// proves a delta; both records must keep their compiled Level through it.
		const edited: LayoutDocumentWallFirst = {
			...document,
			openings: document.openings.map((opening) =>
				opening.id === 'ground-clerestory' ? { ...opening, width: 1.2 } : opening,
			),
			objects: document.objects.map((object) =>
				object.id === 'ground-high-box'
					? { ...object, position: [2.5, 2.55, 2] as [number, number, number] }
					: object,
			),
		};
		const editedCompiled = session.compile(edited).geometry;
		const retained = retainer.evaluate(
			editedCompiled,
			parameters(),
			context({ datumMeters: 3, generationId: 'gen-delta' }),
		);
		const reference = evaluation(editedCompiled, {}, {
			datumMeters: 3,
			generationId: 'gen-delta',
		});
		expect(retained.kind).toBe('evaluated');
		if (retained.kind !== 'evaluated') return;
		expect(retained.plan).toEqual(reference);
		for (const sourceId of ['ground-clerestory', 'ground-high-box']) {
			expect(
				reference.levelBelow?.fragments.some(
					(fragment) => fragment.ref.sourceId === sourceId,
				),
			).toBe(true);
		}
	});

	it('keeps only a datum floor carrier at the multi-Level depth boundary', () => {
		const boundary: LayoutDocumentWallFirst = {
			...document,
			openings: [
				...document.openings,
				{
					id: 'ground-top-window',
					wallId: 'w3',
					kind: 'window' as const,
					offset: 1,
					width: 1,
					height: 0.9,
					sillHeight: 2.1,
					profile: 'rectangular' as const,
				},
			],
			regions: [
				{
					id: 'ground-lid',
					levelId: 'ground',
					role: 'overhead' as const,
					footprint: {
						kind: 'polygon' as const,
						points: [
							[0.5, 0.5],
							[3.5, 0.5],
							[3.5, 2.5],
							[0.5, 2.5],
						] as LayoutVec2[],
					},
					elevation: 2.8,
					thickness: 0.2,
					form: { kind: 'flat' as const },
					intendedGaps: [],
					name: 'Ground lid',
				},
				{
					id: 'gallery-slab',
					levelId: 'gallery',
					role: 'floor' as const,
					footprint: {
						kind: 'polygon' as const,
						points: [
							[10.5, 0.5],
							[13.5, 0.5],
							[13.5, 2.5],
							[10.5, 2.5],
						] as LayoutVec2[],
					},
					elevation: 0,
					thickness: 0.2,
					form: { kind: 'flat' as const },
					intendedGaps: [],
					name: 'Gallery slab',
				},
			],
		};
		const boundaryCompiled = compileWallFirstLayoutGeometry(boundary).geometry;
		const plan = evaluation(boundaryCompiled, {}, { datumMeters: 3 });

		// Walls, an Opening and an overhead Region whose tops touch the Gallery datum
		// are the storey below, not Gallery content, even though their profiles meet it.
		for (const sourceId of [
			'w2',
			'ground-top-window',
			'ground-lid',
			'ground-high-box',
			'room-ground',
		]) {
			const row = plan.membership.find((candidate) => candidate.sourceId === sourceId)!;
			expect(row.reason).toBe('outside-depth');
			expect(row.drawn).toBe(false);
			expect(row.eligible).toBe(false);
		}
		// A Room floor and a flat floor Region whose top IS that datum are the working
		// surface and stay pickable projected ink.
		for (const sourceId of ['room-gallery', 'gallery-slab']) {
			const row = plan.membership.find((candidate) => candidate.sourceId === sourceId)!;
			expect(row.drawn).toBe(true);
			expect(row.eligible).toBe(true);
			expect(
				plan.streams.projected.some((fragment) => fragment.ref.sourceId === sourceId),
			).toBe(true);
		}
		// The trace still draws the below storey's own boundary-touching sources.
		const trace = plan.levelBelow!;
		expect(trace.fragments.some((fragment) => fragment.ref.sourceId === 'w2')).toBe(true);
		expect(
			trace.fragments.some((fragment) => fragment.ref.sourceId === 'ground-top-window'),
		).toBe(true);
	});

	it('does not replay the working Level when the horizon is off its datum', () => {
		// A raised working horizon between two datums still owns the Ground storey, so
		// Ground is Plan content; only the Level beneath Ground's floor can be a trace.
		const raised = evaluation(compiled, {}, { datumMeters: 2.4 });
		expect(raised.levelBelow).toBeNull();
		expect(raised.fragments.some((fragment) => fragment.ref.sourceId === 'w2')).toBe(true);

		const stacked = threeLevelDocument();
		const stackedCompiled = compileWallFirstLayoutGeometry(stacked).geometry;
		const between = evaluation(stackedCompiled, {}, { datumMeters: 2.4 });
		expect(between.levelBelow?.levelId).toBe(
			stackedCompiled.floors.find((floor) => floor.elevation === -3)!.floorId,
		);
	});

	it('keeps the working floor pickable when the cut clamps to zero', () => {
		const tight = compileWallFirstLayoutGeometry({
			...document,
			levels: document.levels.map((level) =>
				level.id === 'gallery' ? { ...level, elevation: 0.03 } : level,
			),
		}).geometry;
		const plan = evaluation(tight, {}, { datumMeters: 0 });
		expect(plan.cutElevationMeters).toBe(0);
		expect(plan.depthMeters).toBe(0);
		const row = plan.membership.find((candidate) => candidate.sourceId === 'room-ground')!;
		expect(row.drawn).toBe(true);
		expect(row.eligible).toBe(true);
		const fragment = plan.fragments.find(
			(candidate) => candidate.ref.sourceId === 'room-ground',
		)!;
		expect(fragment.ref.stream).toBe('projected');
		expect(fragment.eligible).toBe(true);
	});

	it('re-derives when a neighbouring Level datum moves and the working datum stays fixed', () => {
		const retainer = createPlanRetainer();
		const first = retainer.evaluate(compiled, parameters(), context({ datumMeters: 0 }));
		expect(first.kind).toBe('evaluated');
		if (first.kind !== 'evaluated') return;
		expect(first.plan.cutElevationMeters).toBeCloseTo(1.2, 6);

		// The Gallery moves down to 0.6 m; the Ground working datum does not move.
		const moved = compileWallFirstLayoutGeometry({
			...document,
			levels: document.levels.map((level) =>
				level.id === 'gallery' ? { ...level, elevation: 0.6 } : level,
			),
		}).geometry;
		const retained = retainer.evaluate(
			moved,
			parameters(),
			context({ datumMeters: 0, generationId: 'gen-tier' }),
		);
		const reference = evaluation(moved, {}, { datumMeters: 0, generationId: 'gen-tier' });
		expect(retained.kind).toBe('evaluated');
		if (retained.kind !== 'evaluated') return;
		expect(retained.plan).toEqual(reference);
		// The lower ceiling clamps the cut, and the Gallery floor becomes the overhead
		// carrier instead of a projected working floor: the stale derivation would keep
		// 1.2 m and the old tier.
		expect(retained.plan.cutElevationMeters).toBeCloseTo(0.55, 6);
		const carrier = retained.plan.membership.find((row) => row.sourceId === 'room-gallery')!;
		expect(carrier.drawn).toBe(true);
		expect(carrier.eligible).toBe(false);
		// From the moved Gallery, the Ground trace is that Level's own Plan: its cut is
		// clamped under the Gallery datum exactly as a Ground Plan's 1.2 m cut would be.
		const fromMovedGallery = evaluation(moved, {}, { datumMeters: 0.6 });
		expect(fromMovedGallery.levelBelow?.cutElevationMeters).toBeCloseTo(0.55, 6);
	});

	it('applies the source-kind filter to the trace drawing', () => {
		const wallsOnly = evaluation(compiled, { sourceKindFilter: ['wall'] }, { datumMeters: 3 });
		const trace = wallsOnly.levelBelow?.fragments ?? [];
		expect(trace.length).toBeGreaterThan(0);
		expect(trace.every((fragment) => fragment.ref.sourceKind === 'wall')).toBe(true);
		expect(trace.some((fragment) => fragment.ref.sourceId === 'room-ground')).toBe(false);
	});

	it('retains the same Level-below trace as the reference evaluator', () => {
		const result = createPlanRetainer().evaluate(
			compiled,
			parameters(),
			context({ datumMeters: 3 }),
		);
		expect(result.kind).toBe('evaluated');
		if (result.kind !== 'evaluated') return;
		expect(result.plan.levelBelow).toEqual(gallery.levelBelow);
	});

	it('retains a filtered trace and rederives it when the Level below changes', () => {
		const retainer = createPlanRetainer();
		const given = parameters({ sourceKindFilter: ['wall'] });
		const first = retainer.evaluate(compiled, given, context({ datumMeters: 3 }));
		expect(first.kind).toBe('evaluated');
		if (first.kind !== 'evaluated') return;
		const filtered = evaluation(compiled, given, { datumMeters: 3 });
		expect(first.plan.levelBelow).toEqual(filtered.levelBelow);
		expect(first.plan.levelBelow?.fragments.every((f) => f.ref.sourceKind === 'wall')).toBe(
			true,
		);

		// The trace is a retained derivation: editing a Ground Wall (with the same
		// source ids) must move its Level-below fragment exactly as the reference does.
		const edited = {
			...document,
			walls: document.walls.map((wall) =>
				wall.id === 'w2' ? { ...wall, height: 0.6 } : wall,
			),
		};
		const editedCompiled = compileWallFirstLayoutGeometry(edited).geometry;
		const next = retainer.evaluate(
			editedCompiled,
			given,
			context({ datumMeters: 3, generationId: 'gen-2' }),
		);
		expect(next.kind).toBe('evaluated');
		if (next.kind !== 'evaluated') return;
		const reference = evaluation(editedCompiled, given, {
			datumMeters: 3,
			generationId: 'gen-2',
		});
		expect(next.plan.levelBelow).toEqual(reference.levelBelow);
		expect(next.plan.levelBelow?.fragments).not.toEqual(first.plan.levelBelow?.fragments);
	});

	it('leaves a single-Level Plan without tiers or a trace', () => {
		const single = evaluation(compileWallFirstLayoutGeometry(rectangleDocument()).geometry);
		expect(single.levelBelow).toBeNull();
		expect(single.fragments.length).toBeGreaterThan(0);
	});
});
