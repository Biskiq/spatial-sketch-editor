import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { spaceOfSurface, type LayoutWallSide } from '@portfolio/layout-core/plan';
import { skyFromPreset } from '@portfolio/project-model/units';
import { describe, expect, it } from 'vitest';
import { buildScaleFixture, SCALE_FIXTURE_SEEDS } from '../../../../../packages/layout-core/tests/__fixtures__/layout-scale-fixtures';
import { colorHex, worldEnvironmentLook } from '$lib/render/world-environment';
import { reflectionAt, reflectionForSurface, worldReflectionSources } from '$lib/render/world-reflection';
import { worldReflectionTexture } from '$lib/render/materials/world-reflection-source';
import { libraryStudioEnvironmentPixels } from '$lib/render/materials/analytic-environment';

const document = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
const { geometry } = compileWallFirstLayoutGeometry(document);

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
			expect(Array.from(exterior.image.data!.slice(0, 3))).toEqual(description.exterior.ground.map(Math.fround));
			interior.dispose();
			exterior.dispose();
		}
	});

	it('follows the time-keyed ground colour while keeping explicit tint and replaying accepted bytes', () => {
		const golden = skyFromPreset('golden-hour', 0);
		const accepted = worldReflectionSources(golden)!;
		const transient = { ...golden, time: 23 };
		expect(worldEnvironmentLook(transient)?.plate).toBe(colorHex(worldEnvironmentLook(transient)!.ground));
		expect(worldEnvironmentLook(transient)?.plate).not.toBe(worldEnvironmentLook(golden)?.plate);
		expect(worldReflectionSources(golden)?.exterior.key).toBe(accepted.exterior.key);
		expect(worldReflectionSources(transient)?.exterior.key).not.toBe(accepted.exterior.key);
		expect(worldEnvironmentLook(JSON.parse(JSON.stringify(transient)))?.plate).toBe(worldEnvironmentLook(transient)?.plate);
		expect(worldEnvironmentLook({ ...transient, groundColor: '#ff8989' })?.plate).not.toBe(worldEnvironmentLook(transient)?.plate);
	});
});
