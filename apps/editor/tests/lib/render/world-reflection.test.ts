import { compileWallFirstLayoutGeometry, pointInPolygon, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { layoutSurfaceFaceAnchor, resolveLayoutSurfaceReference, spaceOfSurface, type LayoutWallSide } from '@portfolio/layout-core/plan';
import { planCreateRegion } from '@portfolio/layout-core/room';
import { createEmptyWallFirstLayoutDocument, planWallChain, type LayoutRegionForm } from '@portfolio/layout-core/wall';
import { skyFromPreset } from '@portfolio/project-model/units';
import { describe, expect, it } from 'vitest';
import { buildScaleFixture, SCALE_FIXTURE_SEEDS } from '../../../../../packages/layout-core/tests/__fixtures__/layout-scale-fixtures';
import { captureFor } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { worldEnvironmentLook, worldEnvironmentPlateRadiance } from '$lib/render/world-environment';
import { reflectionAt, reflectionForSurface, worldReflectionSources } from '$lib/render/world-reflection';
import { worldReflectionTexture } from '$lib/render/materials/world-reflection-source';
import { libraryStudioEnvironmentPixels } from '$lib/render/materials/analytic-environment';

const document = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
const { geometry } = compileWallFirstLayoutGeometry(document);

function compiledRegion(roomOutline: LayoutVec2[], footprint: LayoutVec2[], form: LayoutRegionForm) {
	const baseline = createEmptyWallFirstLayoutDocument();
	const walls = planWallChain({
		baseline, points: roomOutline, close: true, height: 4,
		thickness: 0.2, capture: captureFor('p5-room-fixture'), levelId: baseline.levels[0]!.id,
	});
	if (walls.kind !== 'success') throw new Error('Room fixture was refused');
	const plan = planCreateRegion({
		baseline: walls.document, capture: captureFor('p5-region'),
		intent: { role: 'overhead', footprint, elevation: 1, thickness: 0.2 },
	});
	if (plan.kind !== 'success') throw new Error('Region fixture was refused');
	plan.document.regions[0]!.form = form;
	const result = compileWallFirstLayoutGeometry(plan.document);
	expect(result.issues).toEqual([]);
	const surface = { kind: 'region-face', regionId: plan.regionId, face: 'top' } as const;
	const region = result.geometry.regions[0]!;
	const reversed = { ...result.geometry, regions: [{ ...region, faces: [...region.faces].reverse() }] };
	return { layout: result.geometry, document: plan.document, surface, region, reversed };
}

describe('accepted World reflection inputs', () => {
	it('classifies strict merged Room volume, witnessed surfaces, unresolved boundaries and open sky', () => {
		const room = geometry.rooms.find((candidate) => candidate.overhead === 'closed' && !candidate.openSides)!;
		const [x, z] = room.floorPolygon.reduce(
			([x, z], [a, b]) => [x + a / room.floorPolygon.length, z + b / room.floorPolygon.length],
			[0, 0],
		);
		const y = (room.floorElevation + room.ceilingElevation) / 2;
		expect(reflectionAt(geometry, [x, y, z])).toBe('interior');
		expect(reflectionAt(geometry, [x, room.floorElevation, z])).toBeNull();
		const edge = room.floorPolygon[0]!;
		expect(reflectionAt(geometry, [edge[0], y, edge[1]])).toBeNull();
		expect(reflectionAt(geometry, [edge[0], y, edge[1]], new Set([room.roomId]))).toBe('interior');
		expect(reflectionAt(null, [x, y, z])).toBe('exterior');
		const roomOnly = { ...geometry, rooms: [{ ...room, overhead: 'open-to-sky' as const }] };
		expect(reflectionAt(roomOnly, [x, y, z])).toBe('exterior');
		expect(reflectionForSurface(geometry, { kind: 'room-floor', roomId: room.roomId })).toBe('interior');
		expect(reflectionForSurface(roomOnly, { kind: 'room-floor', roomId: room.roomId })).toBe('exterior');
		expect(reflectionForSurface(roomOnly, { kind: 'room-lid', roomId: room.roomId })).toBeNull();
	});

	it('matches the Layout face membership witness for both sides of each compiled Wall', () => {
		for (const wall of geometry.walls) {
			for (const side of ['left', 'right'] as const satisfies readonly LayoutWallSide[]) {
				const surface = { kind: 'wall-side' as const, wallId: wall.wallId, side };
				const membership = spaceOfSurface(document, surface);
				if (membership.kind === 'unique') expect(reflectionForSurface(geometry, surface)).toBe('interior');
				if (membership.kind === 'none') expect(reflectionForSurface(geometry, surface)).toBe('exterior');
			}
		}
	});

	it('uses an on-face witness for a concave Region wholly inside a concave Room', () => {
		const outline: LayoutVec2[] = [[0, 0], [12, 0], [12, 10], [8, 10], [8, 3], [4, 3], [4, 10], [0, 10]];
		const footprint: LayoutVec2[] = [[1, 1], [11, 1], [11, 9], [9, 9], [9, 2], [3, 2], [3, 9], [1, 9]];
		const { layout, document, surface } = compiledRegion(outline, footprint, { kind: 'flat' });
		const face = resolveLayoutSurfaceReference(layout, surface);
		if (face.kind !== 'resolved') throw new Error('No compiled top surface');
		expect(pointInPolygon([6, 5.25], layout.rooms[0]!.floorPolygon)).toBe(false);
		const [x, y, z] = layoutSurfaceFaceAnchor(face.faces[0]!)!;
		expect(pointInPolygon([x, z], footprint)).toBe(true);
		expect(y).toBeCloseTo(1.2);
		expect(spaceOfSurface(document, surface).kind).toBe('unique');
		expect(reflectionForSurface(layout, surface)).toBe('interior');
	});

	it('requires agreement across every compiled face and refuses spanning footprints', () => {
		const room: LayoutVec2[] = [[0, 0], [12, 0], [12, 10], [0, 10]];
		const footprint: LayoutVec2[] = [[1, 1], [11, 1], [11, 9], [9, 9], [9, 3], [3, 3], [3, 9], [1, 9]];
		const roof = (rise: number) => compiledRegion(room, footprint, {
			kind: 'gable', rise, azimuth: Math.PI / 2, ridgeOffset: 0,
		});
		const below = roof(1);
		expect(below.region.faces.filter((face) => face.surface === 'top').length).toBeGreaterThan(2);
		for (const layout of [below.layout, below.reversed]) {
			expect(reflectionForSurface(layout, below.surface)).toBe('interior');
			const [first] = layout.rooms;
			expect(reflectionForSurface({
				...layout, rooms: [first!, { ...first!, roomId: 'overlapping' }],
			}, below.surface)).toBeNull();
		}
		const mixed = roof(6);
		const face = resolveLayoutSurfaceReference(mixed.layout, mixed.surface);
		if (face.kind !== 'resolved') throw new Error('No compiled top surface');
		const picks = face.faces.map((face) => reflectionAt(mixed.layout, layoutSurfaceFaceAnchor(face)!));
		expect(new Set(picks)).toEqual(new Set(['interior', 'exterior']));
		for (const layout of [mixed.layout, mixed.reversed]) {
			expect(reflectionForSurface(layout, mixed.surface)).toBeNull();
		}
		const spans = compiledRegion(room, [[8, 2], [15, 2], [15, 6], [8, 6]], { kind: 'flat' });
		expect(reflectionForSurface(spans.layout, spans.surface)).toBeNull();
	});

	it('keys only consumed parameters and holds normalized Studio luminance through the Sky cycle', () => {
		const noon = skyFromPreset('daylight', 0);
		const base = worldReflectionSources(noon)!;
		expect(worldReflectionSources({ ...noon, exposure: 1, heading: 90 })).toEqual(base);
		expect(worldReflectionSources(null)).toBeNull();
		expect(worldReflectionSources(skyFromPreset('studio', 0))).toBeNull();
		const ramp = libraryStudioEnvironmentPixels();
		for (const time of [9, 12, 18, 23]) {
			const description = worldReflectionSources({ ...noon, time })!;
			const interior = worldReflectionTexture(description.interior);
			const exterior = worldReflectionTexture(description.exterior);
			expect(interior.image.width).toBe(128);
			expect(interior.image.height).toBe(64);
			const rgb = interior.image.data!;
			let error = 0;
			for (let i = 0; i < rgb.length; i += 4) {
				error = Math.max(error, Math.abs(rgb[i]! * 0.2126 + rgb[i + 1]! * 0.7152 + rgb[i + 2]! * 0.0722 - ramp[i]!));
			}
			expect(error).toBeLessThan(1e-6);
			expect(description.exterior.recipe).toBe('exterior-sky/1');
			if (description.exterior.recipe === 'exterior-sky/1') {
				expect(Array.from(exterior.image.data!.slice(0, 3))).toEqual(description.exterior.ground.map(Math.fround));
			}
			interior.dispose();
			exterior.dispose();
		}
	});

	it('follows the time-keyed ground colour while keeping explicit tint and replaying accepted bytes', () => {
		const golden = skyFromPreset('golden-hour', 0);
		const accepted = worldReflectionSources(golden)!;
		const transient = { ...golden, time: 23 };
		const plate = (sky: typeof golden) => worldEnvironmentPlateRadiance(worldEnvironmentLook(sky));
		expect(plate(transient)).toEqual(worldEnvironmentLook(transient)!.ground);
		expect(plate(transient)).not.toEqual(plate(golden));
		expect(worldReflectionSources(golden)?.exterior.key).toBe(accepted.exterior.key);
		expect(worldReflectionSources(transient)?.exterior.key).not.toBe(accepted.exterior.key);
		expect(plate(JSON.parse(JSON.stringify(transient)))).toEqual(plate(transient));
		expect(plate({ ...transient, groundColor: '#ff8989' })).not.toEqual(plate(transient));
	});
});
