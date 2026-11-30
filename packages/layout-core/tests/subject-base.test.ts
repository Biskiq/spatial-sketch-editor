/**
 * ML0 — the subject base.
 *
 * The X0 defect is a category error, not a rounding error: compiled Wall spans
 * and sections are **floor-local**, while `bounds3`, a Room's floor and ceiling
 * and a Region's band are **world**. At elevation 0 the two readings coincide, so
 * a wrong consumer is invisible; at 3.5 m it places architecture on the origin.
 *
 * This suite pins:
 *
 * 1. `floorDatumOf` / `subjectBaseY` — the one reader, with no `floors[0]`
 *    substitute and no silent `0`.
 * 2. The additive compiled `floorId` (C2) on Room, Junction and Region.
 * 3. The **local projection** of the compiled document, which must be identical
 *    at 0, +3.5 and −2.75 while every world scalar moves by exactly the datum.
 * 4. The raised-datum witness for Plan (stateless and retained), Section, route
 *    and overhead.
 *
 * Occluders and cutaway seams are editor-owned and proved in the editor lane.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	createLayoutCompileSession,
	floorDatumMap,
	floorDatumOf,
	subjectBaseReader,
	subjectBaseY,
	type CompiledLayoutGeometry,
} from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { queryOverheadSupports, overheadSupportSnapshotOf } from '@portfolio/layout-core/room';
import {
	createPlanRetainer,
	evaluateLayoutPlan,
	evaluateLayoutSection,
	routeCrossesWall,
	type PlanEvaluation,
	type PlanParameters,
	type PlanSourceContext,
	type SectionEvaluation,
	type SectionParameters,
} from '@portfolio/layout-core/world';
import {
	RAISED_DATUM_FLOOR_ID,
	RAISED_DATUM_METERS,
	SUBJECT_BASE_ELEVATIONS,
	raisedDatumLayout,
} from './__fixtures__/raised-datum';

const GENERATION = 'gen-ml0';

function compile(elevation: number): CompiledLayoutGeometry {
	const result = compileWallFirstLayoutGeometry(raisedDatumLayout(elevation));
	expect(result.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	return result.geometry;
}

function planParameters(): PlanParameters {
	return {
		cutHeightMeters: 1.2,
		depthMeters: 100,
		lateralSpanHalfWidthMeters: null,
		sourceKindFilter: null,
		reveal: [],
	};
}

function planContext(elevation: number): PlanSourceContext {
	return { generationId: GENERATION, target: [2, 1.5], datumMeters: elevation };
}

function examplePlan(elevation: number): PlanEvaluation {
	const result = evaluateLayoutPlan(
		compile(elevation),
		planParameters(),
		planContext(elevation),
	);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result.issues));
	return result.plan;
}

function sectionParameters(elevation: number): SectionParameters {
	return {
		origin: [2, 0],
		along: [0, 1],
		normal: [1, 0],
		halfLength: 0.5,
		depthMeters: 4,
		datumMeters: elevation,
		sourceKindFilter: null,
		reveal: [],
	};
}

function exampleSection(elevation: number): SectionEvaluation {
	const result = evaluateLayoutSection(
		compile(elevation),
		sectionParameters(elevation),
		{ generationId: GENERATION },
	);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	return result.section;
}

/**
 * The Plan body measured from the working datum. Plan fragments are drawn at a
 * world elevation, so subtracting the datum leaves the datum-independent body a
 * raised storey must reproduce exactly.
 */
function planBody(plan: PlanEvaluation, datum: number) {
	return {
		fragments: plan.fragments.map((fragment) => ({
			ref: fragment.ref,
			geometry: fragment.geometry,
			membership: fragment.membership,
			elevationMeters: fragment.elevationMeters - datum,
		})),
		membership: plan.membership,
		cutElevationMeters: plan.cutElevationMeters - datum,
		depthMeters: plan.depthMeters,
	};
}

/** The Section body is already in sheet coordinates (`v = worldY - datum`). */
function sectionBody(section: SectionEvaluation) {
	return {
		fragments: section.fragments,
		streams: section.streams,
		membership: section.membership,
		bounds: section.bounds,
	};
}

/**
 * Deep comparison with the E6 precedent: a datum shift is arithmetic, so a
 * world-to-sheet value may differ in its last bits. Everything else — the record
 * set, order and every non-numeric fact — must be identical.
 */
const DATUM_TOLERANCE = 1e-12;

function closeMismatches(actual: unknown, expected: unknown, path = '$'): string[] {
	if (typeof actual === 'number' && typeof expected === 'number') {
		if (Object.is(actual, expected)) return [];
		const tolerance = DATUM_TOLERANCE * Math.max(1, Math.abs(expected));
		return Math.abs(actual - expected) <= tolerance
			? []
			: [`${path}: ${String(actual)} vs ${String(expected)}`];
	}
	if (Array.isArray(actual) && Array.isArray(expected)) {
		if (actual.length !== expected.length) {
			return [`${path}.length: ${actual.length} vs ${expected.length}`];
		}
		return actual.flatMap((value, index) =>
			closeMismatches(value, expected[index], `${path}[${index}]`),
		);
	}
	if (
		actual !== null &&
		expected !== null &&
		typeof actual === 'object' &&
		typeof expected === 'object'
	) {
		const actualRecord = actual as Record<string, unknown>;
		const expectedRecord = expected as Record<string, unknown>;
		const actualKeys = Object.keys(actualRecord).sort();
		const expectedKeys = Object.keys(expectedRecord).sort();
		if (actualKeys.join('|') !== expectedKeys.join('|')) {
			return [`${path} keys: ${actualKeys.join(',')} vs ${expectedKeys.join(',')}`];
		}
		return actualKeys.flatMap((key) =>
			closeMismatches(actualRecord[key], expectedRecord[key], `${path}.${key}`),
		);
	}
	return Object.is(actual, expected) ? [] : [`${path}: ${String(actual)} vs ${String(expected)}`];
}

/**
 * The floor-local half of the compiled document, with every world scalar made
 * relative to the datum. A datum edit must leave this projection byte-identical.
 */
function localProjection(compiled: CompiledLayoutGeometry, datum: number) {
	return {
		walls: compiled.walls.map((wall) => ({
			wallId: wall.wallId,
			floorId: wall.floorId,
			height: wall.height,
			thickness: wall.thickness,
			sections: wall.sections.map((section) => ({
				kind: section.kind,
				startDistance: section.startDistance,
				endDistance: section.endDistance,
				bottomY: section.bottomY,
				topY: section.topY,
				openingId: section.openingId ?? null,
			})),
			solidSpans: wall.solidSpans.map((span) => ({
				sectionIndex: span.sectionIndex,
				startDistance: span.startDistance,
				endDistance: span.endDistance,
				bottomY: span.bottomY,
				topY: span.topY,
			})),
			openings: wall.openings.map((opening) => ({
				openingId: opening.openingId,
				sillHeight: opening.sillHeight,
				height: opening.height,
				width: opening.width,
				offset: opening.offset,
			})),
		})),
		rooms: compiled.rooms.map((room) => ({
			roomId: room.roomId,
			floorId: room.floorId,
			floorElevation: room.floorElevation - datum,
			ceilingElevation: room.ceilingElevation - datum,
			floorPolygon: room.floorPolygon,
			ceilingPolygon: room.ceilingPolygon,
		})),
		regions: compiled.regions.map((region) => ({
			regionId: region.regionId,
			floorId: region.floorId,
			datumY: (region.datumY ?? 0) - datum,
			bottomY: region.bottomY - datum,
			topY: region.topY - datum,
			footprint: region.footprint,
		})),
		junctions: (compiled.junctions ?? []).map((junction) => ({
			junctionId: junction.junctionId,
			floorId: junction.floorId,
			point: junction.point,
			legs: junction.legs.map((leg) => ({
				wallId: leg.wallId,
				end: leg.end,
				bottomY: leg.bottomY,
				topY: leg.topY,
				thickness: leg.thickness,
			})),
		})),
	};
}

describe('ML0 subject base', () => {
	it('reads one compiled Floor datum through floorDatumOf and subjectBaseY', () => {
		const compiled = compile(RAISED_DATUM_METERS);
		expect(floorDatumOf(compiled, RAISED_DATUM_FLOOR_ID)).toBe(RAISED_DATUM_METERS);
		expect(floorDatumOf(compiled, 'no-such-floor')).toBeNull();
		expect(subjectBaseY(compiled, { floorId: RAISED_DATUM_FLOOR_ID })).toBe(
			RAISED_DATUM_METERS,
		);
		// The ML11b seam: a Wall's authored base is additive on the Level datum and
		// absent means exactly zero, never a second datum.
		expect(
			subjectBaseY(compiled, { floorId: RAISED_DATUM_FLOOR_ID, baseOffset: 0 }),
		).toBe(RAISED_DATUM_METERS);
		expect(
			subjectBaseY(compiled, { floorId: RAISED_DATUM_FLOOR_ID, baseOffset: 0.75 }),
		).toBe(RAISED_DATUM_METERS + 0.75);
		expect(subjectBaseY(compiled, { floorId: 'no-such-floor' })).toBeNull();

		const map = floorDatumMap(compiled);
		expect([...map.entries()]).toEqual([[RAISED_DATUM_FLOOR_ID, RAISED_DATUM_METERS]]);

		// The indexed reader is the one total policy: it agrees with `subjectBaseY`
		// on a real subject, adds ML11b's offset, and reads the origin only where a
		// malformed record names no compiled Floor.
		const baseOf = subjectBaseReader(compiled);
		expect(baseOf({ floorId: RAISED_DATUM_FLOOR_ID })).toBe(RAISED_DATUM_METERS);
		expect(baseOf({ floorId: RAISED_DATUM_FLOOR_ID, baseOffset: 0.75 })).toBe(
			RAISED_DATUM_METERS + 0.75,
		);
		expect(baseOf({ floorId: 'no-such-floor' })).toBe(0);
	});

	it('treats a missing and a non-finite datum as the same fact in both readers', () => {
		const compiled = compile(RAISED_DATUM_METERS);
		const baseOf = subjectBaseReader(compiled);
		// The scalar and indexed forms cannot disagree about which subjects have a
		// base; only about how a base-less subject is reported.
		for (const wall of compiled.walls) expect(baseOf(wall)).toBe(subjectBaseY(compiled, wall));
		for (const region of compiled.regions) {
			expect(baseOf(region)).toBe(subjectBaseY(compiled, region));
		}

		// A datum that is not a height is a missing datum. The scalar refuses it and
		// the indexed reader takes the same origin it uses for a Floor it does not
		// carry, so neither can put a raised subject on the origin silently.
		const poisoned = {
			floors: [{ floorId: RAISED_DATUM_FLOOR_ID, elevation: Number.NaN }],
		} as unknown as Pick<CompiledLayoutGeometry, 'floors'>;
		expect(floorDatumMap(poisoned).size).toBe(0);
		expect(floorDatumOf(poisoned, RAISED_DATUM_FLOOR_ID)).toBeNull();
		expect(subjectBaseY(poisoned, { floorId: RAISED_DATUM_FLOOR_ID })).toBeNull();
		expect(subjectBaseReader(poisoned)({ floorId: RAISED_DATUM_FLOOR_ID })).toBe(0);

		// An offset that is not a height is the same missing fact, never a silent
		// Level datum: the reader does not answer `datum + NaN`.
		for (const offset of [Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(subjectBaseY(compiled, { floorId: RAISED_DATUM_FLOOR_ID, baseOffset: offset })).toBeNull();
			expect(baseOf({ floorId: RAISED_DATUM_FLOOR_ID, baseOffset: offset })).toBe(0);
		}
	});

	it('carries the additive compiled floorId on Room, Junction and Region (C2)', () => {
		for (const elevation of SUBJECT_BASE_ELEVATIONS) {
			const compiled = compile(elevation);
			expect(compiled.rooms.length).toBeGreaterThan(0);
			expect(compiled.junctions?.length ?? 0).toBeGreaterThan(0);
			expect(compiled.regions.length).toBeGreaterThan(0);
			for (const room of compiled.rooms) expect(room.floorId).toBe(RAISED_DATUM_FLOOR_ID);
			for (const junction of compiled.junctions ?? []) {
				expect(junction.floorId).toBe(RAISED_DATUM_FLOOR_ID);
			}
			for (const region of compiled.regions) expect(region.floorId).toBe(RAISED_DATUM_FLOOR_ID);
		}
	});

	it('moves only world scalars with the datum: the local projection is invariant', () => {
		const reference = localProjection(compile(0), 0);
		for (const elevation of SUBJECT_BASE_ELEVATIONS) {
			const compiled = compile(elevation);
			expect(closeMismatches(localProjection(compiled, elevation), reference)).toEqual([]);

			// And the world half moves by exactly that datum, once.
			for (const room of compiled.rooms) {
				expect(room.floorElevation).toBe(elevation);
				expect(room.ceilingElevation).toBe(elevation + 3);
			}
			for (const region of compiled.regions) {
				// A floor Region's authored elevation is its **top**, thickness downward.
				expect(region.datumY).toBe(elevation + 0.2);
				expect(region.bottomY).toBe(elevation + 0.1);
				expect(region.topY).toBe(elevation + 0.2);
			}
			for (const wall of compiled.walls) {
				expect(wall.bounds3.min[1]).toBe(elevation);
				expect(wall.bounds3.max[1]).toBe(elevation + 3);
			}
		}
	});

	it('lifts Plan candidates by the subject base, not the working datum', () => {
		const compiled = compile(RAISED_DATUM_METERS);
		expect(compiled.walls.length).toBeGreaterThan(0);
		for (const wall of compiled.walls) {
			expect(subjectBaseY(compiled, wall)).toBe(RAISED_DATUM_METERS);
		}

		// A Plan cut at 1.2 m world does not pass through a room standing at 3.5 m.
		// Before ML0 every Wall was lifted by the working datum, so the same call
		// reported all four Walls as `cut`.
		const lowCut = evaluateLayoutPlan(compiled, planParameters(), {
			generationId: GENERATION,
			target: [2, 1.5],
			datumMeters: 0,
		});
		if (lowCut.kind !== 'evaluated') throw new Error(JSON.stringify(lowCut.issues));
		const wallFragments = lowCut.plan.fragments.filter(
			(fragment) => fragment.ref.sourceKind === 'wall',
		);
		expect(wallFragments.length).toBeGreaterThan(0);
		// The storey is above the cut, so every Wall is projected — never cut, and
		// never silently dropped.
		expect(wallFragments.every((fragment) => fragment.ref.stream === 'projected')).toBe(true);
		expect(
			lowCut.plan.streams.cut.filter((fragment) => fragment.ref.sourceKind === 'wall'),
		).toEqual([]);
	});

	it('evaluates Plan identically at 0, +3.5 and −2.75', () => {
		const reference = planBody(examplePlan(0), 0);
		for (const elevation of SUBJECT_BASE_ELEVATIONS) {
			expect(closeMismatches(planBody(examplePlan(elevation), elevation), reference)).toEqual(
				[],
			);
		}
		// The witness must actually exercise a cut, or the comparison is vacuous.
		expect(reference.fragments.some((fragment) => fragment.ref.stream === 'cut')).toBe(true);
	});

	it('keeps the retained Plan exactly stateless on raised geometry', () => {
		for (const elevation of SUBJECT_BASE_ELEVATIONS) {
			const compiled = compile(elevation);
			const retainer = createPlanRetainer();
			// Cold: the complete walk, on a storey whose Walls do not stand at the origin.
			const cold = planContext(elevation);
			expect(retainer.evaluate(compiled, planParameters(), cold)).toEqual(
				evaluateLayoutPlan(compiled, planParameters(), cold),
			);
			// Warm: the retained state answers the same question under a newer generation.
			const warm = { ...cold, generationId: `${GENERATION}-retained` };
			const retained = retainer.evaluate(compiled, planParameters(), warm);
			expect(retained).toEqual(evaluateLayoutPlan(compiled, planParameters(), warm));
			if (retained.kind !== 'evaluated') throw new Error(JSON.stringify(retained));
			expect(retained.plan.cutElevationMeters).toBe(elevation + 1.2);
		}
	});

	it('keeps a retained Plan delta exact after a raised Wall edit', () => {
		const elevation = RAISED_DATUM_METERS;
		const session = createLayoutCompileSession();
		// No Region: the compiler's root delta refuses while a Region unit moves, and
		// this case must reach `applyDelta`, the retained path a Wall edit takes.
		const document = { ...raisedDatumLayout(elevation), regions: [] };
		const first = session.compile(document).geometry;
		const retainer = createPlanRetainer();
		const context = planContext(elevation);
		retainer.evaluate(first, planParameters(), context);

		// One authored height change: the compiler proves the root delta, so the
		// second evaluation is the retained path rather than a second complete walk.
		const taller = {
			...document,
			walls: document.walls.map((wall) =>
				wall.id === 'w1' ? { ...wall, height: wall.height + 0.6 } : wall,
			),
		};
		const second = session.compile(taller).geometry;
		const next = { ...context, generationId: `${GENERATION}-delta` };
		const counts = new Map<string, number>();
		const previous = setWorkObserver({
			span() {},
			count(name, amount) {
				counts.set(name, (counts.get(name) ?? 0) + amount);
			},
		});
		let retained: ReturnType<typeof evaluateLayoutPlan>;
		try {
			retained = retainer.evaluate(second, planParameters(), next);
		} finally {
			setWorkObserver(previous);
		}
		expect(retained).toEqual(evaluateLayoutPlan(second, planParameters(), next));
		expect(counts.get('plan:source-delta-applied') ?? 0).toBeGreaterThan(0);
		if (retained.kind !== 'evaluated') throw new Error(JSON.stringify(retained));
		// The retained storey is lifted where it stands, not at the origin.
		expect(retained.plan.cutElevationMeters).toBe(elevation + 1.2);
	});

	it('evaluates Section identically at 0, +3.5 and −2.75', () => {
		const reference = sectionBody(exampleSection(0));
		for (const elevation of SUBJECT_BASE_ELEVATIONS) {
			expect(closeMismatches(sectionBody(exampleSection(elevation)), reference)).toEqual([]);
		}
		expect(reference.fragments.length).toBeGreaterThan(0);
	});

	it('reads a route against the raised Walls where they stand', () => {
		for (const elevation of SUBJECT_BASE_ELEVATIONS) {
			const compiled = compile(elevation);
			// x = 3 is clear of the 1.0–1.9 m door, so the route really meets solid body.
			const crossing = routeCrossesWall({
				samples: [
					[3, elevation + 1, -1],
					[3, elevation + 1, 1],
				],
				geometry: compiled,
			});
			expect(crossing.crosses).toBe(true);
			expect(crossing.wallIds).toEqual(['w1']);

			const inside = routeCrossesWall({
				samples: [
					[3, elevation + 1, 1],
					[3, elevation + 1, 2],
				],
				geometry: compiled,
			});
			expect(inside.crosses).toBe(false);
			expect(inside.wallIds).toEqual([]);
		}
	});

	it('reports the raised Room lid as the overhead host', () => {
		for (const elevation of SUBJECT_BASE_ELEVATIONS) {
			const compiled = compile(elevation);
			const result = queryOverheadSupports(overheadSupportSnapshotOf(compiled), {
				generationId: GENERATION,
				x: 2,
				z: 1.5,
			});
			if (result.kind !== 'candidates') throw new Error(JSON.stringify(result));
			const lid = result.candidates.find((candidate) =>
				candidate.witnesses.some((witness) => witness.source.kind === 'room'),
			);
			expect(lid?.elevation).toBe(elevation + 3);
		}
	});

	it('refuses a Room whose own Floor is absent instead of falling back to floors[0]', () => {
		const compiled = compile(RAISED_DATUM_METERS);
		const snapshot = overheadSupportSnapshotOf(compiled);
		const orphaned = {
			...snapshot,
			rooms: snapshot.rooms.map((room) => ({ ...room, floorId: 'missing-floor' })),
		};
		expect(
			queryOverheadSupports(orphaned, { generationId: GENERATION, x: 2, z: 1.5 }),
		).toMatchObject({ kind: 'unsupported', code: 'contradictory-support-facts' });
	});
});
