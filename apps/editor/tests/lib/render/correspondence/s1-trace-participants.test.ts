/**
 * S1 · the shared trace reader over real participants.
 *
 * Each participant is a real rendered geometry: a native Form from the kernel
 * through `buildFormGeometry`, a Layout Wall from the production builder
 * through `toWallBufferGeometry`, a Layout Region with a Void from the
 * production region builder, and an imported primitive with material runs.
 * Every drawn triangle is probed with a real ray against the real optical
 * tree. The hit point (CPU truth) and the rendered triangle's own winding are
 * the independent references; the reader's answer must agree with them, and
 * its derivatives must agree with a finite difference of its own positions.
 */
import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, MeshBasicMaterial, Ray, Triangle, Vector3 } from 'three';
import { evaluatePiercedProfile, extrudeProfile, type FormChartFrame, type ProfileAnchor } from '@portfolio/geometry-core';
import {
	compileLayoutDocumentFreshly,
	compileWallFirstLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { toWallBufferGeometry } from '$lib/render/wall-geometry-adapter';
import { layoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import {
	LAYOUT_REGION_EVALUATOR,
	LAYOUT_WALL_EVALUATOR,
	layoutRegionAnswer,
	layoutRegionChart,
	layoutWallAnswer,
} from '$lib/render/correspondence/layout-surface-answers';
import {
	IMPORT_EVALUATOR,
	importedSurfaceAnswer,
	type ImportedOccurrence,
} from '$lib/render/correspondence/import-correspondence';
import {
	FORM_EVALUATOR,
	formSurfaceAnswer,
	traceParticipant,
	type TraceParticipant,
} from '$lib/render/correspondence/trace-participants';
import {
	packTraceRecords,
	resolveTraceHit,
	type SurfaceEvaluator,
	type TraceHitRecord,
} from '$lib/render/correspondence/trace-correspondence';
import { buildStudyProject, STUDY_IDS } from '../../../e2e/lf1-study/study-recipe';

const ARTWORK = '11111111-1111-4111-8111-111111111111';
const PLACE = new Matrix4().makeRotationY(0.6).setPosition(4, 0.5, -3);

function build(
	evaluator: string,
	geometry: BufferGeometry,
	multiMaterial: boolean,
	evaluate: SurfaceEvaluator,
	matrix = PLACE,
): TraceParticipant {
	const built = traceParticipant({
		instancePath: `/s1/${evaluator}`,
		meshRevision: 'r1',
		evaluator,
		geometry,
		multiMaterial,
		matrixWorld: matrix.elements,
		evaluate,
	});
	if ('kind' in built) throw new Error(built.code);
	return built;
}

type Probe = {
	readonly record: TraceHitRecord;
	/** CPU truth: world hit point and the rendered triangle's world winding normal. */
	readonly hitWorld: Vector3;
	readonly windingWorld: Vector3;
};

/** Probe every owned triangle at an interior point with a ray along its winding normal. */
function probeAll(built: TraceParticipant, matrix = PLACE): { probes: Probe[]; missed: number } {
	const position = built.traced.getAttribute('position');
	const index = built.traced.getIndex()!;
	const probes: Probe[] = [];
	let missed = 0;
	const { occurrence } = built;
	const slotOf = new Uint32Array(occurrence.primitive.triangleCount);
	occurrence.slotOrder.forEach((owned, slot) => {
		slotOf[owned] = slot;
	});
	for (let owned = 0; owned < occurrence.primitive.triangleCount; owned += 1) {
		const corners = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(position, index.getX(owned * 3 + k)));
		const triangle = new Triangle(corners[0], corners[1], corners[2]);
		if (triangle.getArea() < 1e-8) continue;
		const target = corners[0]!.clone().multiplyScalar(0.5).addScaledVector(corners[1]!, 0.3).addScaledVector(corners[2]!, 0.2);
		const normal = triangle.getNormal(new Vector3());
		const hit = built.bvh.raycastFirst(new Ray(target.clone().addScaledVector(normal, 1e-4), normal.clone().negate()), DoubleSide);
		if (hit === null || occurrence.primitive.sourceTriangle[hit.faceIndex!] !== occurrence.primitive.sourceTriangle[owned]) {
			missed += 1;
			continue;
		}
		const hitOwned = hit.faceIndex!;
		const hitCorners = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(position, index.getX(hitOwned * 3 + k)));
		const w = new Triangle(hitCorners[0], hitCorners[1], hitCorners[2]).getBarycoord(hit.point, new Vector3())!;
		const record = resolveTraceHit([occurrence], {
			objectIndex: 0,
			slot: slotOf[hitOwned]!,
			barycentric: [w.x, w.y, w.z],
		});
		if (!('answer' in record)) throw new Error(record.code);
		const world = hitCorners.map((corner) => corner.clone().applyMatrix4(matrix));
		probes.push({
			record,
			hitWorld: hit.point.clone().applyMatrix4(matrix),
			windingWorld: world[1]!.clone().sub(world[0]!).cross(world[2]!.clone().sub(world[0]!)).normalize(),
		});
	}
	return { probes, missed };
}

/** Independent comparisons; returns the worst errors measured. */
function measure(built: TraceParticipant, probes: readonly Probe[], positionTolerance: number) {
	let position = 0;
	let derivative = 0;
	let tangent = 0;
	for (const { record, hitWorld, windingWorld } of probes) {
		const answer = record.answer;
		if (answer.kind === 'refused') throw new Error(`${record.sourceTriangle}: ${answer.code}`);
		position = Math.max(position, new Vector3(...record.worldPosition!).distanceTo(hitWorld));
		const normal = new Vector3(...record.worldNormal!);
		const [a, b] = [new Vector3(...record.worldDPda!), new Vector3(...record.worldDPdb!)];
		// The owner's outward normal agrees with the rendered winding (no mirror here).
		expect(normal.dot(windingWorld)).toBeGreaterThan(1 - 1e-5);
		tangent = Math.max(tangent, Math.abs(a.dot(normal)), Math.abs(b.dot(normal)));
		expect(Math.sign(a.clone().cross(b).dot(normal))).toBe(record.worldChartParity);
		// Finite difference along the triangle: Δp = dPda Δa + dPdb Δb.
		const w = record.barycentric;
		const shifted: [number, number, number] = [w[0] * 0.9 + 0.1 / 3, w[1] * 0.9 + 0.1 / 3, w[2] * 0.9 + 0.1 / 3];
		const other = built.occurrence.evaluate(record.sourceTriangle, shifted, record.materialIndex);
		if (other.kind === 'refused') throw new Error(other.code);
		const dp = new Vector3(...other.position).sub(new Vector3(...answer.position));
		const da = other.intrinsic[0] - answer.intrinsic[0];
		const db = other.intrinsic[1] - answer.intrinsic[1];
		const local = new Vector3(...answer.dPda).multiplyScalar(da).addScaledVector(new Vector3(...answer.dPdb), db);
		derivative = Math.max(derivative, local.distanceTo(dp) / Math.max(1e-9, dp.length()));
	}
	expect(position).toBeLessThan(positionTolerance);
	expect(derivative).toBeLessThan(1e-6);
	expect(tangent).toBeLessThan(1e-6);
	return { position, derivative, tangent };
}

const outline: ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 2, v: 0, smooth: false },
	{ key: 3, u: 2.4, v: 1, smooth: true },
	{ key: 4, u: 2, v: 2, smooth: false },
	{ key: 5, u: 0, v: 2, smooth: true },
];

describe('S1 · shared reader over real participants', () => {
	it('native Form: every drawn triangle answers its kernel role, side and hints', () => {
		const frame: FormChartFrame = { plane: 'plan', extent: 1.5, scale: [1.2, 1, 0.8] };
		const profile = evaluatePiercedProfile({
			outer: outline,
			holes: [
				{
					key: 7,
					outline: [
						{ key: 71, u: 0.5, v: 0.5, smooth: false },
						{ key: 72, u: 1, v: 0.5, smooth: false },
						{ key: 73, u: 1, v: 1, smooth: false },
						{ key: 74, u: 0.5, v: 1, smooth: false },
					],
				},
			],
		});
		const mesh = extrudeProfile({ profile, ...frame });
		const built = build(FORM_EVALUATOR, buildFormGeometry(mesh, 'plan'), false, formSurfaceAnswer(mesh, frame));
		const { probes, missed } = probeAll(built);
		expect(missed).toBe(0);
		expect(probes).toHaveLength(mesh.indices.length / 3);
		measure(built, probes, 1e-5);
		const sides = new Set(probes.map((probe) => (probe.record.answer as { orientedSide: string }).orientedSide));
		expect(sides).toEqual(new Set(['base', 'top', 'outward', 'hole']));
		const hole = probes.find((probe) => (probe.record.answer as { roleKey: string }).roleKey.startsWith('side:7:'))!;
		const answer = hole.record.answer as { hints: { segment?: unknown; defined: readonly string[] } };
		expect(answer.hints.defined).toContain('segment');
		expect(answer.hints.segment).toBeDefined();
		const packed = packTraceRecords(probes.map((probe) => probe.record));
		expect(packed.evaluators).toEqual([FORM_EVALUATOR]);
		expect(new Set(packed.kind)).toEqual(new Set([0]));
	});

	it('Layout Wall: authored sides persist; reveals answer evaluable revision-local charts', async () => {
		const { project } = await buildStudyProject({ projectId: 'project-s1-participants', artworkAssetId: ARTWORK });
		const layout = project.units.layout.data as LayoutDocumentFields;
		const wallId = layout.openings.find((opening) => opening.id === STUDY_IDS.window)!.wallId;
		const chart = layoutWallChart(compileWallFirstLayoutGeometry(layout).geometry, wallId);
		if ('kind' in chart) throw new Error(chart.code);
		const rendered = toWallBufferGeometry(chart.mesh, () => ({ material: new MeshBasicMaterial() }));
		const built = build(LAYOUT_WALL_EVALUATOR, rendered.geometry, true, (t, w) => layoutWallAnswer(chart, t, w));
		const { probes } = probeAll(built);
		// Every drawn triangle is accounted for: probed, or occluded by a coincident neighbour.
		expect(probes.length).toBeGreaterThan(built.occurrence.primitive.triangleCount * 0.9);
		measure(built, probes, 1e-5);
		const kinds = new Map<string, Set<string>>();
		for (const { record } of probes) {
			const answer = record.answer as { kind: string; orientedSide: string; chartKind: string };
			kinds.set(answer.kind, (kinds.get(answer.kind) ?? new Set()).add(`${answer.chartKind}:${answer.orientedSide}`));
			// Material identity is the builder's own group for that triangle.
			const group = chart.mesh.materialGroups.findIndex(
				(candidate) => record.sourceTriangle * 3 >= candidate.start && record.sourceTriangle * 3 < candidate.start + candidate.count,
			);
			expect(record.materialIndex).toBe(group);
		}
		expect(kinds.get('persistent')).toEqual(new Set(['wall-development:left', 'wall-development:right']));
		expect([...kinds.get('revision-local')!].every((entry) => entry.startsWith('triangle-local:'))).toBe(true);
		rendered.dispose();
	});

	it('Layout Region: top and underside persist with resolved orientation; void edges stay revision-local', () => {
		const box = (x0: number, z0: number, x1: number, z1: number): LayoutVec2[] => [
			[x0, z0],
			[x1, z0],
			[x1, z1],
			[x0, z1],
		];
		const document: LayoutDocumentFields = {
			units: 'meters',
			formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
			levels: [
				{ id: 'ground', name: 'Ground', elevation: 0 },
				{ id: 'upper', name: 'Upper', elevation: 4 },
			],
			junctions: [],
			walls: [],
			rooms: [],
			openings: [],
			objects: [],
			regions: [
				{
					id: 's1-slab',
					levelId: 'upper',
					role: 'floor',
					footprint: { kind: 'polygon', points: box(0, 0, 12, 8) },
					elevation: 0,
					thickness: 0.25,
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
			voids: [
				{
					id: 'V-s1',
					levelId: 'upper',
					contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
					cuts: ['s1-slab'],
					span: { bottom: -0.3, top: 0.05 },
				},
			],
		};
		const { geometry, issues } = compileLayoutDocumentFreshly(document);
		expect(issues).toEqual([]);
		const region = layoutRegionChart(geometry.regions[0]!);
		const built = build(LAYOUT_REGION_EVALUATOR, region.geometry, true, (t, w) => layoutRegionAnswer(region, t, w));
		const { probes, missed } = probeAll(built);
		expect(missed).toBe(0);
		measure(built, probes, 1e-5);
		const by = (side: string) =>
			probes.filter((probe) => (probe.record.answer as { orientedSide: string }).orientedSide === side);
		for (const { record } of by('top')) {
			expect(record.answer).toMatchObject({ kind: 'persistent', chartKind: 'plan-x-minus-z', chartParity: 1 });
			expect(record.worldNormal![1]).toBeGreaterThan(0.999);
		}
		for (const { record } of by('underside')) {
			expect(record.answer).toMatchObject({ kind: 'persistent', chartKind: 'plan-x-minus-z', chartParity: -1 });
			expect(record.worldNormal![1]).toBeLessThan(-0.999);
		}
		expect(by('top').length).toBeGreaterThan(0);
		expect(by('underside').length).toBe(by('top').length);
		const edges = by('edge');
		expect(edges.length).toBeGreaterThan(0);
		const provenance = new Set(edges.map((probe) => (probe.record.answer as { hints: { provenance: string } }).hints.provenance));
		expect([...provenance].some((entry) => entry.startsWith('void:V-s1:'))).toBe(true);
		expect([...provenance].some((entry) => entry.startsWith('carrier'))).toBe(true);
		for (const { record } of edges) expect(record.answer).toMatchObject({ kind: 'revision-local', chartKind: 'triangle-local' });
		// Trimmed coverage: no drawn triangle covers the Void interior.
		expect(built.bvh.raycastFirst(new Ray(new Vector3(6, 10, 4), new Vector3(0, -1, 0)), DoubleSide)).toBeNull();
		expect(built.bvh.raycastFirst(new Ray(new Vector3(2, 10, 2), new Vector3(0, -1, 0)), DoubleSide)).not.toBeNull();
	});

	it('imported primitive: material runs become draw groups; answers keep island and material', () => {
		// prettier-ignore
		const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 3, 0, 0, 4, 0, 0, 4, 1, 0, 3, 1, 0, 4.5, 0.5, 0.5];
		const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 5, 6, 8];
		const materialGroups = [0, 0, 2, 2, 5];
		const occurrence: ImportedOccurrence = {
			pin: 'sha256:s1',
			matrixWorld: PLACE.elements,
			primitives: [{ mesh: 0, primitive: 1, indices, positions, materialGroups }],
		};
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
		geometry.setIndex(new BufferAttribute(new Uint32Array(indices), 1));
		geometry.addGroup(0, 6, 0);
		geometry.addGroup(6, 6, 2);
		geometry.addGroup(12, 3, 5);
		const built = build(IMPORT_EVALUATOR, geometry, true, (t, w) => importedSurfaceAnswer(occurrence, 0, 1, t, w));
		const { probes, missed } = probeAll(built);
		expect(missed).toBe(0);
		measure(built, probes, 1e-5);
		for (const { record } of probes) {
			expect(record.materialIndex).toBe(materialGroups[record.sourceTriangle]);
			expect((record.answer as { hints: { provenance: string } }).hints.provenance).toBe(
				`0:1:material-${materialGroups[record.sourceTriangle]}`,
			);
		}
		expect(new Set(packTraceRecords(probes.map((probe) => probe.record)).roles).size).toBe(3);
	});
});
