/**
 * T1 SL3c N13 — the Section differential against SL2's mesh caps.
 *
 * Each fixture compiles once, then cuts the same compiled body twice: once with
 * SL3b's analytic evaluator, once with SL2's plane section of the drawn mesh.
 * The per-source comparison is **certified**, not sampled: every boundary point
 * of each set is proved within 2τ of the other filled set by adaptive
 * subdivision (`n13-geometry.ts`), the shared boundary is simple, the
 * symmetric-difference area is within `2τ · perimeter`, and the signed cap area
 * equals the analytic area. τ = `SECTION_WELD_TOLERANCE_METERS`. Both sides read
 * the same compiled body; no value is read from a property or re-derived from a
 * Plan.
 *
 * The same-body subset is the plan's: straight Walls, rectangular and arched
 * Openings on straight Walls, Junction patches, profiled tops on straight Walls,
 * flat, sloped, gable and concave Regions, rigid rotation at a 250 m project
 * offset, near-coincident faces, and a curved host with an Opening. Curved Walls
 * are additionally compared by point-to-surface distance only (no area or
 * along-line claim), because their compiled body is a chordal approximation.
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
	legJoinsByWall,
	type LayoutDocumentWallFirst,
	type LayoutWallTop,
} from '@portfolio/layout-core/wall';
import {
	evaluateLayoutSection,
	type SectionEvaluation,
	type SectionParameters,
} from '@portfolio/layout-core/world';
import { buildStandaloneWallMesh } from '$lib/layout/wall-mesh-standalone';
import { buildRegionMeshGeometry } from '$lib/render/layout/region-mesh-builder';
import {
	SECTION_WELD_TOLERANCE_METERS,
	sectionMeshes,
	type SectionBasis,
	type SectionLoop,
} from '$lib/authoring/stage/slice/mesh-plane-section';
import {
	sectionFrameOf,
	sectionLocalPoint,
	sectionWorldPoint,
} from '$lib/authoring/stage/section/section-frame';
import {
	certifyWithin,
	distanceToRings,
	distanceToSegment,
	ringArea,
	ringIsSimple,
	symmetricDifferenceArea,
	unionArea,
	type Point,
} from './n13-geometry';

const GEN = { generationId: 'gen-n13' };
const TAU = SECTION_WELD_TOLERANCE_METERS;

type Vec3 = readonly [number, number, number];

type MeshInput = {
	readonly identity: string;
	readonly positions: Float32Array;
	readonly index: Uint32Array | Uint16Array;
};

function wallDocument(
	options: {
		readonly top?: LayoutWallTop;
		readonly door?: boolean;
		readonly window?: boolean;
		readonly arch?: boolean;
	} = {},
): LayoutDocumentWallFirst {
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor-1', name: 'Floor 1', elevation: 0 }],
		junctions: [
			{ id: 'j1', point: [0, 0] as LayoutVec2 },
			{ id: 'j2', point: [5, 0] as LayoutVec2 },
		],
		walls: [
			{
				id: 'w1',
				levelId: 'floor',
				startJunctionId: 'j1',
				endJunctionId: 'j2',
				thickness: 0.2,
				height: 2.4,
				top: options.top ?? { kind: 'level' },
				centerline: { kind: 'line' },
			},
		],
		rooms: [],
		openings: [
			...(options.door
				? [
						{
							id: 'door-1',
							wallId: 'w1',
							kind: 'door' as const,
							offset: 1.2,
							width: 0.9,
							height: 2.1,
							sillHeight: 0,
							profile: 'rectangular' as const,
						},
					]
				: []),
			...(options.window
				? [
						{
							id: 'window-1',
							wallId: 'w1',
							kind: 'window' as const,
							offset: 2.8,
							width: 0.8,
							height: 1.1,
							sillHeight: 1,
							profile: 'rectangular' as const,
						},
					]
				: []),
			...(options.arch
				? [
						{
							id: 'arch-1',
							wallId: 'w1',
							kind: 'door' as const,
							offset: 3.2,
							width: 1.2,
							height: 2,
							sillHeight: 0,
							profile: 'pointed' as const,
						},
					]
				: []),
		],
		objects: [],
		voids: [],
		regions: [],
	};
}

function parameters(overrides: Partial<SectionParameters> = {}): SectionParameters {
	return {
		origin: [2.5, 0],
		along: [0, -1],
		normal: [1, 0],
		halfLength: 3,
		depthMeters: 4,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
		...overrides,
	};
}

function analytic(
	compiled: CompiledLayoutGeometry,
	overrides: Partial<SectionParameters> = {},
): SectionEvaluation {
	const result = evaluateLayoutSection(compiled, parameters(overrides), GEN);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	return result.section;
}

function compile(document: LayoutDocumentWallFirst): CompiledLayoutGeometry {
	const result = compileWallFirstLayoutGeometry(document);
	expect(result.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	return result.geometry;
}

/** The pressed cut of one source, in the Section's `(u, v)`. */
function sourceRings(
	section: SectionEvaluation,
	sourceId: string,
): Point[][] {
	return section.fragments
		.filter(
			(fragment) =>
				fragment.ref.sourceId === sourceId &&
				fragment.ref.stream === 'cut' &&
				fragment.geometry.kind === 'polygon',
		)
		.map(
			(fragment) =>
				[...(fragment.geometry as { readonly polygon: readonly Point[] }).polygon] as Point[],
		);
}

/** Cap loops of one mesh section, lifted back into the Section's frame. */
function capRings(
	loops: readonly SectionLoop[],
	basis: SectionBasis,
	frame: ReturnType<typeof sectionFrameOf>,
): Point[][] {
	return loops.map((loop) =>
		loop.points.map(([u, v]) => {
			const world: Vec3 = [
				basis.origin[0] + u * basis.u[0] + v * basis.v[0],
				basis.origin[1] + u * basis.u[1] + v * basis.v[1],
				basis.origin[2] + u * basis.u[2] + v * basis.v[2],
			];
			return sectionLocalPoint(frame, world as Parameters<typeof sectionLocalPoint>[1]);
		}),
	);
}

function perimeterOf(rings: readonly Point[][]): number {
	let total = 0;
	for (const ring of rings) {
		for (let index = 0; index < ring.length; index += 1) {
			const a = ring[index]!;
			const b = ring[(index + 1) % ring.length]!;
			total += Math.hypot(b[0] - a[0], b[1] - a[1]);
		}
	}
	return total;
}

/** Sum of the analytic cut pieces' areas; each piece is a simple ring. */
function analyticArea(rings: readonly Point[][]): number {
	return rings.reduce((sum, ring) => sum + Math.abs(ringArea(ring)), 0);
}

/**
 * N13's comparison of one source's analytic cut with its mesh caps.
 *
 * Four independent claims, all test-side:
 *
 * 1. every boundary point of each set is within `2τ` of the other filled set,
 *    certified by adaptive subdivision, not sampled;
 * 2. the shared boundary is simple (no self-crossing ring);
 * 3. the symmetric-difference area is within `2τ · perimeter` (a boundary
 *    within ε can displace at most ε·P of area);
 * 4. the signed cap area equals the analytic area within the same bound.
 *
 * A hole is material's absence in both membership and the scanline integration,
 * so an Opening's void cannot pass by being counted as filled.
 */
function expectRingsMatch(
	rings: readonly Point[][],
	caps: readonly Point[][],
	capArea: number,
	label: string,
): void {
	expect(rings.length, `${label}: analytic cut is empty`).toBeGreaterThan(0);
	expect(caps.length, `${label}: cap is empty`).toBeGreaterThan(0);
	for (const ring of rings) expect(ringIsSimple(ring), `${label}: analytic ring is not simple`).toBe(true);
	for (const ring of caps) expect(ringIsSimple(ring), `${label}: cap ring is not simple`).toBe(true);

	const outward = certifyWithin(rings, caps, 2 * TAU);
	const inward = certifyWithin(caps, rings, 2 * TAU);
	expect(
		outward.within,
		`${label}: analytic boundary leaves the cap at ${JSON.stringify(outward.witness)}`,
	).toBe(true);
	expect(
		inward.within,
		`${label}: cap boundary leaves the analytic cut at ${JSON.stringify(inward.witness)}`,
	).toBe(true);
	expect(Math.max(outward.bound, inward.bound)).toBeLessThanOrEqual(2 * TAU);

	const perimeter = perimeterOf(rings) + perimeterOf(caps);
	const areaTolerance = 2 * TAU * perimeter + 1e-9;
	const symmetric = symmetricDifferenceArea(rings, caps);
	expect(symmetric, `${label}: symmetric-difference area ${symmetric}`).toBeLessThanOrEqual(
		areaTolerance,
	);
	expect(
		Math.abs(analyticArea(rings) - capArea),
		`${label}: analytic ${analyticArea(rings)} vs cap ${capArea}`,
	).toBeLessThanOrEqual(areaTolerance);
}

/** A cut fragment of a Junction patch: the strip emits it with no `subRef`. */
function patchCutCount(section: SectionEvaluation, sourceId: string): number {
	return section.fragments.filter(
		(fragment) =>
			fragment.ref.sourceId === sourceId &&
			fragment.ref.stream === 'cut' &&
			fragment.ref.subRef === null,
	).length;
}

/** One mesh from several, for a Junction assembly whose per-Wall ends are open. */
function combinedMesh(meshes: Iterable<MeshInput>): MeshInput {
	const positions: number[] = [];
	const index: number[] = [];
	let base = 0;
	for (const mesh of meshes) {
		for (const value of mesh.positions) positions.push(value);
		for (const value of mesh.index) index.push(value + base);
		base += mesh.positions.length / 3;
	}
	return {
		identity: 'junction-assembly',
		positions: Float32Array.from(positions),
		index: Uint32Array.from(index),
	};
}

/**
 * The SL2 cap plane for one Section: the **drawn** line, with its normal facing
 * the kept half-space, exactly as `slice-section.ts` builds it. `sectionMeshes`
 * then moves it in by `SECTION_OFFSET_METERS`, which is the evaluator's ε.
 */
function planeOf(section: SectionEvaluation): { readonly normal: Vec3; readonly constant: number } {
	const { origin, normal } = section.parameters;
	const n: Vec3 = [-normal[0], 0, -normal[1]];
	return { normal: n, constant: -(n[0] * origin[0] + n[2] * origin[1]) };
}

function meshSection(
	mesh: MeshInput,
	section: SectionEvaluation,
	tolerance = TAU,
): { readonly loops: readonly SectionLoop[]; readonly basis: SectionBasis } {
	const result = sectionMeshes([mesh], planeOf(section), { weldToleranceMeters: tolerance });
	expect(result.issues).toEqual([]);
	const group = result.groups[0];
	expect(group).toBeDefined();
	expect(group!.loops.length).toBeGreaterThan(0);
	return { loops: group!.loops, basis: result.basis };
}

/**
 * The plan's same-body comparison: each source's analytic cut polygons against
 * the cap loops of that source's own mesh.
 */
function expectSameBody(
	compiled: CompiledLayoutGeometry,
	meshes: ReadonlyMap<string, MeshInput>,
	overrides: Partial<SectionParameters> = {},
): void {
	const section = analytic(compiled, overrides);
	const frame = sectionFrameOf(section.parameters);
	for (const [sourceId, mesh] of meshes) {
		const rings = sourceRings(section, sourceId);
		const { loops, basis } = meshSection(mesh, section);
		const caps = capRings(loops, basis, frame);
		const capArea = loops.reduce((sum, loop) => sum + loop.signedArea, 0);
		expectRingsMatch(rings, caps, capArea, sourceId);
	}
}

function wallMeshes(compiled: CompiledLayoutGeometry): Map<string, MeshInput> {
	const ends = legJoinsByWall(compiled.junctions);
	const meshes = new Map<string, MeshInput>();
	for (const wall of compiled.walls) {
		const built = buildStandaloneWallMesh(wall, 0, ends.get(wall.wallId) ?? { start: null, end: null });
		expect(built.issues).toEqual([]);
		expect(built.mesh).toBeDefined();
		meshes.set(wall.wallId, {
			identity: `wall:${wall.wallId}`,
			positions: built.mesh!.positions,
			index: built.mesh!.indices,
		});
	}
	return meshes;
}

/**
 * The evaluator's PlanSourceRef id for a compiled source. It is `kind:id`, and
 * an id may itself contain a colon, so match the suffix rather than splitting.
 */
function sourceIdOf(section: SectionEvaluation, id: string): string {
	const row = section.membership.find(
		(entry) => entry.sourceId === id || entry.sourceId.endsWith(`:${id}`),
	);
	if (row === undefined) throw new Error(`no membership row for ${id}`);
	return row.sourceId;
}

function regionMesh(compiled: CompiledLayoutGeometry, regionId: string): MeshInput {
	const region = compiled.regions.find((entry) => entry.regionId === regionId)!;
	const geometry = buildRegionMeshGeometry(region);
	const positions = geometry.getAttribute('position');
	const index = new Uint32Array(positions.count);
	for (let position = 0; position < index.length; position += 1) index[position] = position;
	return {
		identity: `region:${regionId}`,
		positions: positions.array as Float32Array,
		index,
	};
}

/**
 * Ownership partition: the analytic cut pieces of several sources may not
 * double-cover material. This is independent of the assembly differential —
 * it reads only the per-source pieces — so a duplicated keel patch or the same
 * Wall emitted under two ids is caught even when the union cap still closes.
 */
function expectOwnershipPartition(section: SectionEvaluation, sourceIds: readonly string[]): void {
	const rings = sourceIds.flatMap((sourceId) => sourceRings(section, sourceId));
	expect(rings.length).toBeGreaterThan(0);
	const overlap = analyticArea(rings) - unionArea(rings);
	expect(overlap, `per-source cut area is double-covered by ${overlap} m²`).toBeLessThanOrEqual(1e-6);
}

describe('SL3c N13: analytic Section against SL2 caps', () => {
	it('straight Wall: per-source Hausdorff stays within 2τ', () => {
		const compiled = compile(wallDocument());
		expectSameBody(compiled, wallMeshes(compiled));
	});

	it('rectangular door and window: poché gaps match the caps', () => {
		const compiled = compile(wallDocument({ door: true, window: true }));
		expectSameBody(compiled, wallMeshes(compiled));
	});

	it('pointed arch: the head follows the compiled profile', () => {
		const compiled = compile(wallDocument({ arch: true }));
		expectSameBody(compiled, wallMeshes(compiled));
	});

	it('profiled top: a gable apex crossed at its station matches the caps', () => {
		const compiled = compile(
			wallDocument({
				top: { kind: 'gable', startRise: 0, endRise: 0, apexRise: 1.2, apexOffset: 2.5 },
			}),
		);
		expectSameBody(compiled, wallMeshes(compiled));
	});

	it('an L mitre cut through its apex matches each Wall’s caps', () => {
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'j1', point: [0, 0] as LayoutVec2 },
				{ id: 'j2', point: [3, 0] as LayoutVec2 },
				{ id: 'j3', point: [3, 3] as LayoutVec2 },
			],
			walls: [
				{
					id: 'a',
					levelId: 'floor',
					startJunctionId: 'j1',
					endJunctionId: 'j2',
					thickness: 0.2,
					height: 3,
					top: { kind: 'level' as const },
					centerline: { kind: 'line' as const },
				},
				{
					id: 'b',
					levelId: 'floor',
					startJunctionId: 'j2',
					endJunctionId: 'j3',
					thickness: 0.2,
					height: 3,
					top: { kind: 'level' as const },
					centerline: { kind: 'line' as const },
				},
			],
		};
		const compiled = compile(document);
		expectSameBody(compiled, wallMeshes(compiled), {
			origin: [2.4, 0.6],
			along: [Math.SQRT1_2, Math.SQRT1_2],
			normal: [Math.SQRT1_2, -Math.SQRT1_2],
			halfLength: 2,
			depthMeters: 4,
		});
	});

	it('a three-way Junction: the cut crosses a genuine keel patch and matches each Wall’s caps', () => {
		const legs: Array<[string, LayoutVec2]> = [
			['north', [0, 3]],
			['southwest', [-2.598076211353316, -1.5]],
			['southeast', [2.598076211353316, -1.5]],
		];
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'center', point: [0, 0] as LayoutVec2 },
				...legs.map(([id, point]) => ({ id, point })),
			],
			walls: legs.map(([id], index) => ({
				id: `w${index}`,
				levelId: 'floor',
				startJunctionId: 'center',
				endJunctionId: id,
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' as const },
				centerline: { kind: 'line' as const },
			})),
		};
		const compiled = compile(document);
		const overrides: Partial<SectionParameters> = {
			// Just off the Junction point: the plane still crosses the keel patch,
			// while SL2's mesh section does not pass through the shared vertex.
			origin: [0.02, 0.02],
			along: [Math.SQRT1_2, Math.SQRT1_2],
			normal: [Math.SQRT1_2, -Math.SQRT1_2],
			halfLength: 3,
			depthMeters: 4,
		};
		const section = analytic(compiled, overrides);
		// A straight line through an odd-degree Junction crosses two legs; the
		// third begins at the line's own point and is legitimately uncut.
		const meshes = wallMeshes(compiled);
		const cutIds = compiled.walls
			.filter((wall) => sourceRings(section, wall.wallId).length > 0)
			.map((wall) => wall.wallId);
		expect(cutIds.length).toBeGreaterThanOrEqual(2);
		const patches = cutIds.reduce(
			(sum, wallId) => sum + patchCutCount(section, wallId),
			0,
		);
		expect(patches, 'the three-way cut crosses at least one keel patch').toBeGreaterThan(0);
		expectOwnershipPartition(section, cutIds);
		// Establish, rather than assume, why ownership needs its own check: one
		// Wall's mesh ends open at the suppressed Junction, so its cap at this
		// plane is not a closed oracle. Only the assembly can compare to the
		// analytic union; per-source correctness must come from the partition.
		const single = sectionMeshes([meshes.get(cutIds[0]!)!], planeOf(section), {
			weldToleranceMeters: TAU,
		});
		expect(
			single.issues.some((issue) => issue.unmatchedVertices > 0),
			`per-Wall cap unexpectedly closed at the suppressed Junction: ${JSON.stringify(single.issues)}`,
		).toBe(true);
		// A per-Wall mesh is open at a suppressed Junction end, so the caps that
		// close around a keel patch exist only on the assembly. This is a
		// same-body comparison of the Junction assembly, never a per-source claim.
		const rings = cutIds.flatMap((id) => sourceRings(section, id));
		const { loops, basis } = meshSection(
			combinedMesh(cutIds.map((id) => meshes.get(id)!)),
			section,
		);
		const caps = capRings(loops, basis, sectionFrameOf(section.parameters));
		const capArea = loops.reduce((sum, loop) => sum + loop.signedArea, 0);
		expectRingsMatch(rings, caps, capArea, 'three-way assembly');
	});

	it('a four-way Junction: the cut crosses a genuine keel patch and matches each Wall’s caps', () => {
		const angles = [Math.PI / 9, (5 * Math.PI) / 9, (7 * Math.PI) / 6, (5 * Math.PI) / 3];
		const legs = angles.map((angle, index) => ({
			id: `g${index}`,
			point: [3 * Math.cos(angle), 3 * Math.sin(angle)] as LayoutVec2,
		}));
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [{ id: 'center', point: [0, 0] as LayoutVec2 }, ...legs],
			walls: legs.map((leg, index) => ({
				id: `w${index}`,
				levelId: 'floor',
				startJunctionId: 'center',
				endJunctionId: leg.id,
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' as const },
				centerline: { kind: 'line' as const },
			})),
		};
		const compiled = compile(document);
		const overrides: Partial<SectionParameters> = {
			origin: [0.02, 0.02],
			along: [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)],
			normal: [Math.sin(Math.PI / 3), -Math.cos(Math.PI / 3)],
			halfLength: 3,
			depthMeters: 4,
		};
		const section = analytic(compiled, overrides);
		const meshes = wallMeshes(compiled);
		const cutIds = compiled.walls
			.filter((wall) => sourceRings(section, wall.wallId).length > 0)
			.map((wall) => wall.wallId);
		expect(cutIds.length).toBeGreaterThanOrEqual(2);
		const patches = cutIds.reduce(
			(sum, wallId) => sum + patchCutCount(section, wallId),
			0,
		);
		expect(patches, 'the four-way cut crosses at least one keel patch').toBeGreaterThan(0);
		expectOwnershipPartition(section, cutIds);
		const rings = cutIds.flatMap((id) => sourceRings(section, id));
		const { loops, basis } = meshSection(
			combinedMesh(cutIds.map((id) => meshes.get(id)!)),
			section,
		);
		const caps = capRings(loops, basis, sectionFrameOf(section.parameters));
		const capArea = loops.reduce((sum, loop) => sum + loop.signedArea, 0);
		expectRingsMatch(rings, caps, capArea, 'four-way assembly');
	});

	it('exact shared station: the assembly still closes and each patch has one owner', () => {
		const legs: Array<[string, LayoutVec2]> = [
			['north', [0, 3]],
			['southwest', [-2.598076211353316, -1.5]],
			['southeast', [2.598076211353316, -1.5]],
		];
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'center', point: [0, 0] as LayoutVec2 },
				...legs.map(([id, point]) => ({ id, point })),
			],
			walls: legs.map(([id], index) => ({
				id: `w${index}`,
				levelId: 'floor',
				startJunctionId: 'center',
				endJunctionId: id,
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' as const },
				centerline: { kind: 'line' as const },
			})),
		};
		const compiled = compile(document);
		const overrides: Partial<SectionParameters> = {
			origin: [0, 0],
			along: [Math.SQRT1_2, Math.SQRT1_2],
			normal: [Math.SQRT1_2, -Math.SQRT1_2],
			halfLength: 3,
			depthMeters: 4,
		};
		const section = analytic(compiled, overrides);
		const meshes = wallMeshes(compiled);
		const cutIds = compiled.walls
			.filter((wall) => sourceRings(section, wall.wallId).length > 0)
			.map((wall) => wall.wallId);
		expect(cutIds.length).toBeGreaterThanOrEqual(2);
		expectOwnershipPartition(section, cutIds);
		const rings = cutIds.flatMap((id) => sourceRings(section, id));
		const { loops, basis } = meshSection(
			combinedMesh(cutIds.map((id) => meshes.get(id)!)),
			section,
		);
		const caps = capRings(loops, basis, sectionFrameOf(section.parameters));
		const capArea = loops.reduce((sum, loop) => sum + loop.signedArea, 0);
		expectRingsMatch(rings, caps, capArea, 'exact-station assembly');
	});

	it('flat floor Region: its cut rectangle matches the Region mesh', () => {
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			regions: [
				{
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
				},
			],
		};
		const compiled = compile(document);
		const section = analytic(compiled, {
			origin: [3, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 5,
			depthMeters: 6,
		});
		const sourceId = sourceIdOf(section, 'terrace');
		expectSameBody(compiled, new Map([[sourceId, regionMesh(compiled, 'terrace')]]), {
			origin: [3, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 5,
			depthMeters: 6,
		});
	});

	it('sloped overhead Region: a shed cut across its rise matches the Region mesh', () => {
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			regions: [
				{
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
				},
			],
		};
		const compiled = compile(document);
		const section = analytic(compiled, {
			origin: [4, 3],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 6,
		});
		const sourceId = sourceIdOf(section, 'shed');
		expectSameBody(compiled, new Map([[sourceId, regionMesh(compiled, 'shed')]]), {
			origin: [4, 3],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 6,
		});
	});

	it('gable Region: the ridge split matches the Region mesh on both slopes', () => {
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			regions: [
				{
					id: 'gable',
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
				},
			],
		};
		const compiled = compile(document);
		const section = analytic(compiled, {
			origin: [4, 3],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 6,
		});
		const sourceId = sourceIdOf(section, 'gable');
		expect(sourceRings(section, sourceId).length).toBeGreaterThan(1);
		expectSameBody(compiled, new Map([[sourceId, regionMesh(compiled, 'gable')]]), {
			origin: [4, 3],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 4,
			depthMeters: 6,
		});
	});

	it('concave Region: a cut through both arms matches the Region mesh piece for piece', () => {
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			regions: [
				{
					id: 'courtyard',
					levelId: 'floor',
					role: 'floor',
					footprint: {
						kind: 'polygon',
						points: [
							[0, 0],
							[6, 0],
							[6, 4],
							[4, 4],
							[4, 3],
							[2, 3],
							[2, 4],
							[0, 4],
						] as LayoutVec2[],
					},
					elevation: 0.2,
					thickness: 0.2,
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
		};
		const compiled = compile(document);
		const section = analytic(compiled, {
			origin: [3, 3.5],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 6,
		});
		const sourceId = sourceIdOf(section, 'courtyard');
		expect(sourceRings(section, sourceId)).toHaveLength(2);
		expectSameBody(compiled, new Map([[sourceId, regionMesh(compiled, 'courtyard')]]), {
			origin: [3, 3.5],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 6,
		});
	});

	it('rigid rotation and a 250 m project offset: the same Wall still matches its mesh', () => {
		const angle = Math.PI / 5;
		const cosine = Math.cos(angle);
		const sine = Math.sin(angle);
		const offset: LayoutVec2 = [250, -180];
		const at = (x: number, z: number): LayoutVec2 => [
			offset[0] + x * cosine - z * sine,
			offset[1] + x * sine + z * cosine,
		];
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'j1', point: at(0, 0) },
				{ id: 'j2', point: at(5, 0) },
			],
			walls: [
				{
					id: 'rotated',
					levelId: 'floor',
					startJunctionId: 'j1',
					endJunctionId: 'j2',
					thickness: 0.2,
					height: 3,
					top: { kind: 'level' },
					centerline: { kind: 'line' },
				},
			],
			openings: [
				{
					id: 'rotated-door',
					wallId: 'rotated',
					kind: 'door',
					offset: 2,
					width: 0.9,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular',
				},
			],
		};
		const compiled = compile(document);
		const overrides: Partial<SectionParameters> = {
			// Parallel to the Wall and just inside its face: both the rotation and
			// the 250 m origin exercise the frame without leaving double precision.
			origin: at(2.5, 0.05),
			along: [cosine, sine],
			normal: [-sine, cosine],
			halfLength: 3,
			depthMeters: 4,
		};
		expectSameBody(compiled, wallMeshes(compiled), overrides);
	}, 20_000);

	it('near-coincident face: a cut 0.05 mm inside the Wall still matches the caps', () => {
		const compiled = compile(wallDocument({ door: true }));
		// L_ε is 0.1 mm behind the authored origin; 0.10005 puts it 0.00005 m
		// inside the 0.1 m face, below the 0.0001 m weld tolerance.
		expectSameBody(compiled, wallMeshes(compiled), {
			origin: [2.5, 0.10005],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 3,
			depthMeters: 1,
		});
	}, 20_000);

	it('a cut just outside the face emits no material for the Wall', () => {
		const compiled = compile(wallDocument());
		const section = analytic(compiled, {
			// L_ε lands 0.0001 m beyond the +0.1 m face: no intersection at all.
			origin: [2.5, 0.1002],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 3,
			depthMeters: 1,
		});
		expect(sourceRings(section, 'w1')).toHaveLength(0);
	});
});

/** Closest distance from a world point to the triangles of one mesh. */
function distanceToMesh(point: Vec3, mesh: MeshInput): number {
	const positions = mesh.positions;
	const index = mesh.index;
	let best = Infinity;
	for (let triangle = 0; triangle < index.length; triangle += 3) {
		const a = index[triangle]! * 3;
		const b = index[triangle + 1]! * 3;
		const c = index[triangle + 2]! * 3;
		best = Math.min(
			best,
			distanceToTriangle(point, positions, a, b, c),
		);
	}
	return best;
}

function distanceToTriangle(
	point: Vec3,
	positions: Float32Array,
	a: number,
	b: number,
	c: number,
): number {
	const ax = positions[a]!;
	const ay = positions[a + 1]!;
	const az = positions[a + 2]!;
	const bx = positions[b]!;
	const by = positions[b + 1]!;
	const bz = positions[b + 2]!;
	const cx = positions[c]!;
	const cy = positions[c + 1]!;
	const cz = positions[c + 2]!;
	const ab: Vec3 = [bx - ax, by - ay, bz - az];
	const ac: Vec3 = [cx - ax, cy - ay, cz - az];
	const ap: Vec3 = [point[0] - ax, point[1] - ay, point[2] - az];
	const d1 = ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2];
	const d2 = ac[0] * ap[0] + ac[1] * ap[1] + ac[2] * ap[2];
	if (d1 <= 0 && d2 <= 0) return Math.hypot(ap[0], ap[1], ap[2]);
	const bp: Vec3 = [point[0] - bx, point[1] - by, point[2] - bz];
	const d3 = ab[0] * bp[0] + ab[1] * bp[1] + ab[2] * bp[2];
	const d4 = ac[0] * bp[0] + ac[1] * bp[1] + ac[2] * bp[2];
	if (d3 >= 0 && d4 <= d3) return Math.hypot(bp[0], bp[1], bp[2]);
	const vc = d1 * d4 - d3 * d2;
	if (vc <= 0 && d1 >= 0 && d3 <= 0) {
		const v = d1 / (d1 - d3);
		return Math.hypot(point[0] - (ax + ab[0] * v), point[1] - (ay + ab[1] * v), point[2] - (az + ab[2] * v));
	}
	const cp: Vec3 = [point[0] - cx, point[1] - cy, point[2] - cz];
	const d5 = ab[0] * cp[0] + ab[1] * cp[1] + ab[2] * cp[2];
	const d6 = ac[0] * cp[0] + ac[1] * cp[1] + ac[2] * cp[2];
	if (d6 >= 0 && d5 <= d6) return Math.hypot(cp[0], cp[1], cp[2]);
	const vb = d5 * d2 - d1 * d6;
	if (vb <= 0 && d2 >= 0 && d6 <= 0) {
		const w = d2 / (d2 - d6);
		return Math.hypot(point[0] - (ax + ac[0] * w), point[1] - (ay + ac[1] * w), point[2] - (az + ac[2] * w));
	}
	const va = d3 * d6 - d5 * d4;
	if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
		const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
		return Math.hypot(
			point[0] - (bx + (cx - bx) * w),
			point[1] - (by + (cy - by) * w),
			point[2] - (bz + (cz - bz) * w),
		);
	}
	const denominator = 1 / (va + vb + vc);
	const v = vb * denominator;
	const w = vc * denominator;
	return Math.hypot(
		point[0] - (ax + ab[0] * v + ac[0] * w),
		point[1] - (ay + ab[1] * v + ac[1] * w),
		point[2] - (az + ab[2] * v + ac[2] * w),
	);
}

/**
 * A curved Wall is a chordal compiled body. N13 makes no area or along-line
 * claim there: each analytic cut vertex lies on the source's mesh surface, and
 * each cap vertex lies on the analytic cut boundary, both within δ + 2τ.
 */
describe('SL3c N13: curved Wall point-to-surface', () => {
	it('holds within the cell turn’s sagitta plus 2τ', () => {
		// One cubic span with no interior knot: the compiled samples are the body.
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'j1', point: [0, 0] as LayoutVec2 },
				{ id: 'j2', point: [4, 0] as LayoutVec2 },
			],
			walls: [
				{
					id: 'curve',
					levelId: 'floor',
					startJunctionId: 'j1',
					endJunctionId: 'j2',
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
		const compiled = compile(document);
		const wall = compiled.walls[0]!;
		const ends = legJoinsByWall(compiled.junctions).get('curve') ?? { start: null, end: null };
		const built = buildStandaloneWallMesh(wall, 0, ends);
		expect(built.issues).toEqual([]);
		expect(built.mesh).toBeDefined();
		const mesh: MeshInput = {
			identity: 'wall:curve',
			positions: built.mesh!.positions,
			index: built.mesh!.indices,
		};

		const section = analytic(compiled, {
			origin: [0, 0.5],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 3,
		});
		const frame = sectionFrameOf(section.parameters);
		const sourceId = sourceIdOf(section, 'curve');
		const rings = sourceRings(section, sourceId);
		expect(rings.length).toBeGreaterThan(0);

		// δ is the strip's own chord bound for the largest cell turn.
		let turn = 0;
		for (let index = 1; index < wall.samples.length; index += 1) {
			const a = wall.samples[index - 1]!.tangent;
			const b = wall.samples[index]!.tangent;
			const angle = Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
			if (angle > turn) turn = angle;
		}
		const delta = (wall.thickness / 2) * (1 - Math.cos(turn / 2));
		const tolerance = delta + 2 * TAU;

		// Every analytic cut vertex is on the compiled source's mesh surface.
		let worstAnalytic = 0;
		for (const ring of rings) {
			for (const [u, v] of ring) {
				const world = sectionWorldPoint(frame, u, v);
				worstAnalytic = Math.max(worstAnalytic, distanceToMesh(world, mesh));
			}
		}
		expect(worstAnalytic, `analytic-to-surface ${worstAnalytic}`).toBeLessThanOrEqual(tolerance);

		// Every cap vertex is on the analytic cut boundary.
		const { loops, basis } = meshSection(mesh, section);
		const caps = capRings(loops, basis, frame);
		let worstCaps = 0;
		for (const point of caps.flat()) {
			worstCaps = Math.max(worstCaps, distanceToRings(point, rings));
		}
		expect(worstCaps, `cap-to-strip ${worstCaps}`).toBeLessThanOrEqual(tolerance);
	});
});

describe('SL3c N13: curved Wall hosting an Opening', () => {
	it('a cut across the bow and the void matches the compiled mesh, not a chord', () => {
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: [
				{ id: 'j1', point: [0, 0] as LayoutVec2 },
				{ id: 'j2', point: [4, 0] as LayoutVec2 },
			],
			walls: [
				{
					id: 'curve',
					levelId: 'floor',
					startJunctionId: 'j1',
					endJunctionId: 'j2',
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
			openings: [
				{
					id: 'curve-door',
					wallId: 'curve',
					kind: 'door',
					offset: 1.2,
					width: 0.8,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular',
				},
			],
		};
		const compiled = compile(document);
		const overrides: Partial<SectionParameters> = {
			origin: [2, 0.8],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 3,
		};
		expectSameBody(compiled, wallMeshes(compiled), overrides);
	});
});
