import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import {
	compileWallFirstLayoutGeometryFresh,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	floorSupportSnapshotOf,
	overheadSupportSnapshotOf,
	queryFloorSupports,
	queryOverheadSupports,
} from '@portfolio/layout-core/room';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutRegion,
	type LayoutRegionForm,
} from '@portfolio/layout-core/wall';
import { evaluateLayoutPlan, evaluateLayoutSection } from '@portfolio/layout-core/world';
import { buildRegionMeshGeometry, regionSurfaceOf } from '$lib/render/layout/region-mesh-builder';
import { captureFor } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const GENERATION = { generationId: 'ml4-baseline' };
const box = (x0: number, z0: number, x1: number, z1: number): LayoutVec2[] => [
	[x0, z0],
	[x1, z0],
	[x1, z1],
	[x0, z1],
];

function fixture(regions: LayoutRegion[]) {
	const baseline = createEmptyWallFirstLayoutDocument();
	const result = planWallChain({
		baseline,
		levelId: 'floor',
		capture: captureFor('ml4-golden'),
		points: box(0, 0, 8, 6),
		close: true,
		height: 3,
	});
	if (result.kind !== 'success') throw new Error(result.rejection.message);
	const compiled = compileWallFirstLayoutGeometryFresh({ ...result.document, regions });
	expect(compiled.issues).toEqual([]);
	return compiled.geometry;
}

function region(
	role: LayoutRegion['role'],
	points: LayoutVec2[],
	elevation: number,
	form: LayoutRegionForm = { kind: 'flat' },
): LayoutRegion {
	return {
		id: role,
		role,
		form,
		elevation,
		levelId: 'floor',
		footprint: { kind: 'polygon', points },
		thickness: 0.25,
		intendedGaps: [],
	};
}

function sectionAt(compiled: ReturnType<typeof fixture>, z: number) {
	const result = evaluateLayoutSection(
		compiled,
		{
			origin: [4, z],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 6,
			depthMeters: 10,
			datumMeters: 0,
			sourceKindFilter: ['region'],
			reveal: [],
		},
		GENERATION,
	);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	return result.section.streams.cut;
}

/** Preserve every float64 bit, including signed zero, and the original emission order. */
function digest(data: unknown) {
	const bytes = Buffer.alloc(8);
	const ordered = JSON.stringify(data, (_, value) => {
		if (typeof value !== 'number') return value;
		bytes.writeDoubleBE(value);
		return bytes.toString('hex');
	});
	return createHash('sha256').update(ordered).digest('hex');
}

describe('ML4 sloped golden recorded on e079b580b (ML3 merge)', () => {
	it.each([
		['shed', { kind: 'shed', rise: 1.25, azimuth: 0 }],
		['centred gable', { kind: 'gable', rise: 1.25, azimuth: 0, ridgeOffset: 0 }],
		['off-centre gable', { kind: 'gable', rise: 1.25, azimuth: 0, ridgeOffset: 1.25 }],
	] as const)('keeps overhead witnesses, Section rings and mesh picks for %s', (_, form) => {
		const compiled = fixture([region('overhead', box(-1, -1, 9, 7), 3, form)]);
		const snapshot = overheadSupportSnapshotOf(compiled);
		const geometry = buildRegionMeshGeometry(compiled.regions[0]!);
		const material = new MeshBasicMaterial();
		const mesh = new Mesh(geometry, material);
		const ridge = form.kind === 'gable' ? 4 + form.ridgeOffset : 4;
		const xs = [-1, -0.999999, 0, 2, ridge - 1e-7, ridge, ridge + 1e-7, 7, 8, 9, 9.00001];
		const zs = [-1, -0.999999, 0, 1.125, 3, 6, 7, 7.00001];
		const observations = zs.flatMap((z) =>
			xs.map((x) => {
				const support = queryOverheadSupports(snapshot, { ...GENERATION, x, z, aboveElevation: 1 });
				const hit = new Raycaster(new Vector3(x, 1, z), new Vector3(0, 1, 0)).intersectObject(
					mesh,
				)[0];
				return {
					support,
					pick: hit && {
						point: hit.point.toArray(),
						normal: hit.face?.normal.toArray(),
						surface: regionSurfaceOf(geometry, hit.faceIndex!),
					},
				};
			}),
		);
		geometry.dispose();
		material.dispose();
		const sections = [-0.9, 1.125, 3, 6.9].map((z) => sectionAt(compiled, z));
		// Keep the bit-comparison compact. Separate digests identify the failing reader.
		expect({
			overhead: digest(observations.map(({ support }) => support)),
			picks: digest(observations.map(({ pick }) => pick)),
			sections: digest(sections),
		}).toMatchSnapshot();
	});
});

it('keeps the single-Level Plan outline and Section of an uncut concave dais', () => {
	const outline: LayoutVec2[] = [
		[1, 1],
		[5, 1],
		[5, 2],
		[2, 2],
		[2, 5],
		[1, 5],
	];
	const compiled = fixture([region('floor', outline, 0.4)]);
	const plan = evaluateLayoutPlan(
		compiled,
		{
			cutHeightMeters: 1,
			depthMeters: 2,
			lateralSpanHalfWidthMeters: null,
			sourceKindFilter: ['region'],
			reveal: [],
		},
		{ ...GENERATION, target: [4, 3], datumMeters: 0 },
	);
	if (plan.kind !== 'evaluated') throw new Error(JSON.stringify(plan));
	expect(plan.plan.fragments.map(({ geometry }) => geometry)).toEqual([
		{ kind: 'polygon', polygon: outline },
	]);
	const face = compiled.regions[0]?.faces.find(({ surface }) => surface === 'top');
	expect(face?.polygon.map(([x, , z]) => [x, z]).sort()).toEqual([...outline].sort());
	const section = sectionAt(compiled, 3);
	expect(section).toHaveLength(1);
	expect(section[0]?.geometry).toMatchObject({ kind: 'polygon' });
});

// The matching pre-stage values are frozen in __fixtures__/physical-surface-g0-before.json.
describe('ML4 G0 intentional changes', () => {
	it.each([
		['datum inlay', [region('floor', box(1, 1, 4, 4), 0)]],
		['whole floor', [region('floor', box(-1, -1, 9, 7), 0)]],
		['coincident lid', [region('overhead', box(-1, -1, 9, 7), 3)]],
		[
			'touching carriers',
			[region('floor', box(1, 1, 4, 4), 2), region('overhead', box(1, 1, 4, 4), 2)],
		],
		['mezzanine', [region('floor', box(1, 1, 4, 4), 2)]],
	] as const)('records the staged %s witness', (_, regions) => {
		const compiled = fixture([...regions]);
		const input = { ...GENERATION, x: 2, z: 2 };
		const floor = queryFloorSupports(floorSupportSnapshotOf(compiled), input);
		const overhead = queryOverheadSupports(overheadSupportSnapshotOf(compiled), {
			...input,
			aboveElevation: 1,
		});
		expect({
			roomFloor: compiled.rooms[0]?.floorPolygon,
			roomLid: compiled.rooms[0]?.ceilingPolygon,
			carrierFaces: compiled.regions.map(({ faces }) =>
				faces.map(({ surface, polygon }) => [surface, polygon[0]?.[1]]),
			),
			floor:
				floor.kind === 'candidates' &&
				floor.candidates.map(({ elevation, witnesses }) => [
					elevation,
					witnesses.map(({ source }) => source.kind),
				]),
			overhead:
				overhead.kind === 'candidates' &&
				overhead.candidates.map(({ elevation, witnesses }) => [
					elevation,
					witnesses.map(({ source }) => source.kind),
				]),
		}).toMatchSnapshot();
	});
});
