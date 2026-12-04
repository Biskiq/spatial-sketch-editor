/**
 * T2 P8 — the fixture mount authority's certification matrix.
 *
 * These are lattice cases, not a photographic proof: each exercises one rule of
 * the one predicate (frame → clipping → depth → normal → vertical-slab
 * coverage) against constructed facets, because the compiler does not emit a
 * Wall side band or a host lid on demand. The real compiler output is proved
 * separately by the editor's Wall-facet suite and the catalogue tests.
 */
import { describe, expect, it } from 'vitest';
import {
	certifyBodyClearance,
	certifyMountFootprint,
	MOUNT_CERTIFICATION,
	mountSurfaceFacets,
	overheadHostFacets,
	overheadMountFrame,
	wallSideMountFrame,
} from '@portfolio/layout-core/geometry';
import type {
	CompiledLayoutGeometry,
	LayoutVec2,
	MountBody,
	MountFacet,
	MountFootprint,
	MountFrame,
	MountVec3,
	MountWallSide,
} from '@portfolio/layout-core/geometry';

const LID = 2.4;

function rectangle(half: number): MountFootprint['outline'] {
	return [
		[-half, -half],
		[half, -half],
		[half, half],
		[-half, half],
	];
}

function overheadFrame(elevation = LID): MountFrame {
	return {
		basis: 'overhead',
		surface: 'room-lid:room-1',
		origin: [0, elevation, 0],
		normal: [0, -1, 0],
		tangent: [1, 0, 0],
		up: [0, 0, 1],
	};
}

function wallFrame(side: 'left' | 'right' = 'left'): MountFrame {
	return {
		basis: 'wall',
		surface: `wall-side:${side}:wall-1`,
		origin: [0, 1, side === 'left' ? 0.1 : -0.1],
		normal: [0, 0, side === 'left' ? 1 : -1],
		tangent: side === 'left' ? [1, 0, 0] : [-1, 0, 0],
		up: [0, 1, 0],
	};
}

function facet(
	surface: string,
	fromX: number,
	toX: number,
	fromZ: number,
	toZ: number,
	elevation = LID,
	normal: MountVec3 = [0, -1, 0],
): MountFacet {
	return {
		surface,
		owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
		polygon: [
			[fromX, elevation, fromZ],
			[toX, elevation, fromZ],
			[toX, elevation, toZ],
			[fromX, elevation, toZ],
		],
		normal,
	};
}

/** One Room's lid, compiled as one or more pieces at the same elevation. */
function lidSurface(
	roomId: string,
	pieces: readonly { readonly ring: readonly (readonly [number, number])[] }[],
): NonNullable<MarkGeometry['surfaces']>[number] {
	return {
		ref: { kind: 'room-lid', roomId },
		owner: { kind: 'room', id: roomId, floorId: 'floor-1' },
		facing: 'down',
		pieces: pieces.map((piece) => ({
			ring: piece.ring.map(([x, z]): LayoutVec2 => [x, z]),
			evaluation: { kind: 'flat', elevation: LID },
		})),
		digest: `lid-${roomId}`,
	};
}

describe('mount certification — overhead coverage', () => {
	it('certifies one covering lid', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [facet('room-lid:room-1', -0.5, 0.5, -0.5, 0.5)],
		});
		expect(verdict.kind).toBe('certified');
		if (verdict.kind === 'certified') {
			expect(verdict.witnessCount).toBe(1);
			expect(verdict.coverageMeters2).toBeCloseTo(0.25, 6);
		}
	});

	it('accepts a shared zero-area seam between compiled facets', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [
				facet('room-lid:room-1', -0.5, 0, -0.5, 0.5),
				facet('room-lid:room-1', 0, 0.5, -0.5, 0.5),
			],
		});
		expect(verdict.kind).toBe('certified');
		if (verdict.kind === 'certified') expect(verdict.witnessCount).toBe(2);
	});

	it('refuses an enclosed hole the corners and centre miss', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [
				facet('room-lid:room-1', -0.5, -0.05, -0.5, 0.5),
				facet('room-lid:room-1', 0.05, 0.5, -0.5, 0.5),
				facet('room-lid:room-1', -0.05, 0.05, -0.5, -0.05),
				facet('room-lid:room-1', -0.05, 0.05, 0.05, 0.5),
			],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('enclosed-hole');
	});

	it('refuses a narrow gap between two compiled facets', () => {
		const gap = 0.005;
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [
				facet('room-lid:room-1', -0.5, -gap / 2, -0.5, 0.5),
				facet('room-lid:room-1', gap / 2, 0.5, -0.5, 0.5),
			],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('narrow-gap');
	});

	it('refuses a footprint the host covers only partly', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [facet('room-lid:room-1', -0.5, 0, -0.5, 0.5)],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('incomplete-coverage');
	});

	it('refuses multiply covered interiors at the same plane', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [
				facet('room-lid:room-1', -0.5, 0.5, -0.5, 0.5),
				facet('room-lid:room-1', -0.4, 0.4, -0.4, 0.4),
			],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('overlapping-interior');
	});

	it('refuses a facet whose normal is not the mount normal', () => {
		// 36.9° from the mount normal, but only 4.5 mm deep over the contact,
		// so the depth slab admits it and the normal is what refuses.
		const normal: MountVec3 = [0, -0.8, 0.6];
		const point = (u: number, v: number): MountVec3 => [u, LID + 0.75 * v, v];
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [
				{
					surface: 'region-top:region-1',
					owner: { kind: 'region', id: 'region-1', floorId: 'floor-1' },
					polygon: [
						point(-0.5, -0.006),
						point(0.5, -0.006),
						point(0.5, 0.006),
						point(-0.5, 0.006),
					],
					normal,
				},
			],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('wrong-normal');
	});

	it('refuses a folded surface at the same plane', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [facet('region-underside:region-1', -0.5, 0.5, -0.5, 0.5, LID, [0, 1, 0])],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('folded-surface');
	});

	it('ignores a vertical lintel or reveal that projects to a line', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [
				facet('room-lid:room-1', -0.5, 0.5, -0.5, 0.5),
				{
					surface: 'opening-lintel:opening-1',
					owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
					polygon: [
						[-0.5, 2.0, -0.5],
						[0.5, 2.0, -0.5],
						[0.5, 2.8, -0.5],
						[-0.5, 2.8, -0.5],
					],
					normal: [0, 0, 1],
				},
			],
		});
		expect(verdict.kind).toBe('certified');
	});

	it('refuses a facet that partly crosses the contact slab', () => {
		const frame = wallFrame();
		const verdict = certifyMountFootprint({
			frame,
			footprint: { outline: rectangle(0.25) },
			facets: [
				{
					surface: frame.surface,
					owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
					polygon: [
						[-0.5, 0.5, 0.06],
						[0.5, 0.5, 0.06],
						[0.5, 1.5, 0.12],
						[-0.5, 1.5, 0.12],
					],
					normal: [0, -0.06, 1],
				},
			],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('excess-depth');
	});

	it('refuses a missing host facet field', () => {
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('host-does-not-cover');
	});

	it('reads a small projected intersection as a hole, not a corner touch', () => {
		// Four facets leave a 0.1 m square hole strictly inside the contact.
		// Every corner of the footprint and its centre stay covered, so only
		// the sweep can find it.
		const verdict = certifyMountFootprint({
			frame: overheadFrame(),
			footprint: { outline: rectangle(0.25) },
			facets: [
				facet('room-lid:room-1', -0.5, 0.05, -0.5, 0.5),
				facet('room-lid:room-1', 0.15, 0.5, -0.5, 0.5),
				facet('room-lid:room-1', 0.05, 0.15, -0.5, -0.05),
				facet('room-lid:room-1', 0.05, 0.15, 0.05, 0.5),
			],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('enclosed-hole');
	});
});

describe('mount frames — Wall sides', () => {
	const wall: MountWallSide = {
		segmentId: 'wall-1',
		thickness: 0.2,
		samples: [
			{
				point: [0, 0],
				distance: 0,
				t: 0,
				normal: [0, 1],
				tangent: [1, 0],
			},
			{
				point: [1, 0],
				distance: 1,
				t: 1,
				normal: [0, 1],
				tangent: [1, 0],
			},
		],
	};

	it('resolves the canonical left face with X along increasing chainage', () => {
		const resolution = wallSideMountFrame(wall, 0, { side: 'left', point: [0.5, 1.2, 0] });
		expect(resolution.kind).toBe('resolved');
		if (resolution.kind !== 'resolved') return;
		expect(resolution.frame.surface).toBe('wall-side:left:wall-1');
		expect(resolution.frame.origin[2]).toBeCloseTo(0.1, 9);
		expect(resolution.frame.normal).toEqual([0, 0, 1]);
		expect(resolution.frame.tangent[0]).toBeCloseTo(1, 9);
	});

	it('resolves the right face with X reversed', () => {
		const resolution = wallSideMountFrame(wall, 0, { side: 'right', point: [0.5, 1.2, 0] });
		expect(resolution.kind).toBe('resolved');
		if (resolution.kind !== 'resolved') return;
		expect(resolution.frame.surface).toBe('wall-side:right:wall-1');
		expect(resolution.frame.origin[2]).toBeCloseTo(-0.1, 9);
		expect(resolution.frame.normal).toEqual([0, 0, -1]);
		expect(resolution.frame.tangent[0]).toBeCloseTo(-1, 9);
	});

	it('measures the Wall contact in chainage × height, not in plan', () => {
		const resolution = wallSideMountFrame(wall, 0, { side: 'left', point: [0.5, 1.2, 0] });
		if (resolution.kind !== 'resolved') throw new Error('the wall frame was refused');
		const verdict = certifyMountFootprint({
			frame: resolution.frame,
			// An asymmetric mount: wider above the datum than below it.
			footprint: {
				outline: [
					[-0.2, -0.4],
					[0.3, -0.4],
					[0.3, 0.2],
					[-0.2, 0.2],
				],
			},
			facets: [
				{
					surface: resolution.frame.surface,
					owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
					polygon: [
						[-1.5, 0, 0.1],
						[1.5, 0, 0.1],
						[1.5, 3, 0.1],
						[-1.5, 3, 0.1],
					],
					normal: [0, 0, 1],
				},
			],
		});
		expect(verdict.kind).toBe('certified');
	});

	it('refuses a Wall contact that reaches past the face', () => {
		const resolution = wallSideMountFrame(wall, 0, { side: 'left', point: [0.5, 1.2, 0] });
		if (resolution.kind !== 'resolved') throw new Error('the wall frame was refused');
		const verdict = certifyMountFootprint({
			frame: resolution.frame,
			footprint: { outline: [[-0.2, -0.4], [0.3, -0.4], [0.3, 2], [-0.2, 2]] },
			facets: [
				{
					surface: resolution.frame.surface,
					owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
					polygon: [
						[-1.5, 0, 0.1],
						[1.5, 0, 0.1],
						[1.5, 3, 0.1],
						[-1.5, 3, 0.1],
					],
					normal: [0, 0, 1],
				},
			],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('incomplete-coverage');
	});

	it('refuses a wall with no finite thickness', () => {
		const resolution = wallSideMountFrame(
			{ segmentId: 'wall-1', thickness: 0, samples: wall.samples },
			0,
			{ side: 'left', point: [0.5, 1.2, 0] },
		);
		expect(resolution.kind).toBe('refused');
	});
});

describe('mount certification — body clearance', () => {
	const floor = facet('room-floor:room-1', -2, 2, -2, 2, 0, [0, 1, 0]);
	const lid = facet('room-lid:room-1', -2, 2, -2, 2, LID);
	const body = (minY: number, maxY: number): MountBody => ({
		footprint: rectangle(0.25),
		minY,
		maxY,
	});

	it('clears a body between a floor and the lid it hangs from', () => {
		const verdict = certifyBodyClearance({
			body: body(0.5, LID),
			facets: [floor, lid],
			contact: { surface: 'room-lid:room-1', frame: overheadFrame(), footprint: { outline: rectangle(0.25) } },
		});
		expect(verdict.kind).toBe('clear');
	});

	it('refuses a body five millimetres through a floor', () => {
		const verdict = certifyBodyClearance({
			body: body(-0.005, 1.5),
			facets: [floor, lid],
			contact: null,
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('floor-penetration');
	});

	it('refuses a body through a floor', () => {
		const verdict = certifyBodyClearance({
			body: body(-0.02, 1.5),
			facets: [floor, lid],
			contact: null,
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('floor-penetration');
	});

	it('refuses a body through an overhead underside', () => {
		const verdict = certifyBodyClearance({
			body: body(0.5, LID + 0.2),
			facets: [floor, lid],
			contact: null,
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('overhead-penetration');
	});

	it('permits only the certified canopy contact within its depth', () => {
		const verdict = certifyBodyClearance({
			body: body(0.5, LID + 0.005),
			facets: [floor, lid],
			contact: {
				surface: 'room-lid:room-1',
				frame: overheadFrame(),
				footprint: { outline: rectangle(0.3) },
			},
		});
		expect(verdict.kind).toBe('clear');
	});

	it('refuses a body twenty millimetres through the lid even at the contact', () => {
		const verdict = certifyBodyClearance({
			body: body(0.5, LID + 0.02),
			facets: [floor, lid],
			contact: {
				surface: 'room-lid:room-1',
				frame: overheadFrame(),
				footprint: { outline: rectangle(0.3) },
			},
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('overhead-penetration');
	});

	it('reads the sloped floor only under the body footprint', () => {
		// The floor rises from 0 m at z = -1 to 2 m at z = 1. Under the body at
		// z ≈ -0.9 it is ≈ 0.1 m, but the whole facet reaches 2 m.
		const sloped: MountFacet = {
			surface: 'room-floor:room-1',
			owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
			polygon: [
				[-1, 0, -1],
				[1, 0, -1],
				[1, 2, 1],
				[-1, 2, 1],
			],
			normal: [0, Math.SQRT1_2, -Math.SQRT1_2],
			sloped: true,
		};
		const verdict = certifyBodyClearance({
			body: {
				footprint: [
					[-0.1, -0.9],
					[0.1, -0.9],
					[0.1, -0.8],
					[-0.1, -0.8],
				],
				minY: 0.2,
				maxY: 0.8,
			},
			facets: [sloped],
			contact: null,
		});
		expect(verdict.kind).toBe('clear');
	});

	it('refuses a body through the high side of that sloped floor', () => {
		const sloped: MountFacet = {
			surface: 'room-floor:room-1',
			owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
			polygon: [
				[-1, 0, -1],
				[1, 0, -1],
				[1, 2, 1],
				[-1, 2, 1],
			],
			normal: [0, Math.SQRT1_2, -Math.SQRT1_2],
			sloped: true,
		};
		const verdict = certifyBodyClearance({
			body: {
				footprint: [
					[-0.1, 0.8],
					[0.1, 0.8],
					[0.1, 0.9],
					[-0.1, 0.9],
				],
				minY: 1.5,
				maxY: 2.1,
			},
			facets: [sloped],
			contact: null,
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('floor-penetration');
	});

	it('never reads a Wall contact as a floor exemption', () => {
		// The sconce's contact is a vertical face; it can never excuse its body
		// crossing the floor underneath it.
		const verdict = certifyBodyClearance({
			body: body(-0.02, 1.5),
			facets: [floor, lid],
			contact: {
				surface: 'wall-side:left:wall-1',
				frame: wallFrame(),
				footprint: { outline: rectangle(0.25) },
			},
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('floor-penetration');
	});

	it('keeps Wall solids out of body clearance', () => {
		const verdict = certifyBodyClearance({
			body: body(0.5, LID),
			facets: [floor, facet('wall-side:left:wall-1', -1, 1, 0, 0, 1, [0, 0, 1])],
			contact: null,
		});
		expect(verdict.kind).toBe('clear');
	});
});

describe('overhead host facets and the surface stage', () => {
	const geometry = {
		regions: [],
		surfaces: [
			{
				ref: { kind: 'room-lid', roomId: 'room-1' } as const,
				owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
				facing: 'down',
				pieces: [
					{ ring: rectangle(0.5).map(([x, z]) => [x, z] as const), evaluation: { kind: 'flat', elevation: LID } as const },
				],
				digest: 'd1',
			},
			{
				ref: { kind: 'room-floor', roomId: 'room-1' } as const,
				owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
				facing: 'up',
				pieces: [
					{ ring: rectangle(0.5).map(([x, z]) => [x, z] as const), evaluation: { kind: 'flat', elevation: 0 } as const },
				],
				digest: 'd2',
			},
		],
		surfaceRevision: 's1',
	} as MarkGeometry;

	it('resolves the nearest downward host and records its own elevation', () => {
		const result = overheadHostFacets(geometry, {
			generationId: 'g1',
			x: 0,
			z: 0,
			aboveElevation: 0,
		});
		expect(result.kind).toBe('facets');
		if (result.kind !== 'facets') return;
		expect(result.elevation).toBe(LID);
		expect(result.facets[0]?.elevation).toBe(LID);
		expect(result.facets[0]?.surface).toBe('room-lid:room-1');
	});

	it('enumerates the whole host, not only the piece under the pointer', () => {
		// One Room's lid, compiled as two pieces with a shared seam. The pointer
		// is inside the left piece, and the canopy spans the seam.
		const seam = {
			regions: [],
			surfaces: [
				lidSurface('room-1', [
					{ ring: [[-0.5, -0.5], [0, -0.5], [0, 0.5], [-0.5, 0.5]] },
					{ ring: [[0, -0.5], [0.5, -0.5], [0.5, 0.5], [0, 0.5]] },
				]),
			],
			surfaceRevision: 's2',
		} as MarkGeometry;
		const result = overheadHostFacets(seam, {
			generationId: 'g1',
			x: -0.05,
			z: 0,
			aboveElevation: 0,
		});
		if (result.kind !== 'facets') throw new Error(JSON.stringify(result));
		expect(result.facets).toHaveLength(2);
		const frame = overheadMountFrame(result.facets[0]!, [-0.05, result.elevation, 0]);
		expect(frame).not.toBeNull();
		if (frame === null) return;
		const verdict = certifyMountFootprint({
			frame,
			footprint: { outline: rectangle(0.2) },
			facets: result.facets,
		});
		expect(verdict.kind).toBe('certified');
		if (verdict.kind === 'certified') expect(verdict.witnessCount).toBe(2);
	});

	it('never merges two unrelated coplanar hosts', () => {
		// Two Rooms' lids at the same elevation. Only room-2 is overhead at the
		// pointer, so room-1's lid is not part of the certified contact: merging
		// the two coplanar hosts would wrongly cover the footprint.
		const split = {
			regions: [],
			surfaces: [
				lidSurface('room-1', [{ ring: [[-0.5, -0.5], [0, -0.5], [0, 0.5], [-0.5, 0.5]] }]),
				lidSurface('room-2', [{ ring: [[0, -0.5], [0.5, -0.5], [0.5, 0.5], [0, 0.5]] }]),
			],
			surfaceRevision: 's3',
		} as MarkGeometry;
		const result = overheadHostFacets(split, {
			generationId: 'g1',
			x: 0.1,
			z: 0,
			aboveElevation: 0,
		});
		if (result.kind !== 'facets') throw new Error(JSON.stringify(result));
		expect(result.facets).toHaveLength(1);
		expect(result.facets[0]?.surface).toBe('room-lid:room-2');
		const frame = overheadMountFrame(result.facets[0]!, [0.1, result.elevation, 0]);
		expect(frame).not.toBeNull();
		if (frame === null) return;
		const verdict = certifyMountFootprint({
			frame,
			footprint: { outline: rectangle(0.25) },
			facets: result.facets,
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('incomplete-coverage');
	});

	it('refuses a stale generation', () => {
		const result = overheadHostFacets(geometry, {
			generationId: 'g2',
			evidenceGenerationId: 'g1',
			x: 0,
			z: 0,
			aboveElevation: 0,
		});
		expect(result.kind).toBe('stale-generation');
	});

	it('builds the overhead mount frame in the facet plane', () => {
		const result = overheadHostFacets(geometry, {
			generationId: 'g1',
			x: 0,
			z: 0,
			aboveElevation: 0,
		});
		if (result.kind !== 'facets') throw new Error('no host');
		const frame = overheadMountFrame(result.facets[0]!, [0, 0.5, 0]);
		expect(frame).not.toBeNull();
		if (frame === null) return;
		expect(frame.origin).toEqual([0, LID, 0]);
		expect(frame.normal).toEqual([0, -1, 0]);
		expect(Math.abs(dot3(frame.up, frame.tangent))).toBeLessThan(1e-9);
		// The approved level basis, not the facet's own longest edge.
		expect(frame.tangent).toEqual([1, 0, 0]);
		expect(frame.up).toEqual([0, 0, 1]);
	});

	it('keeps one pose when the compiler retriangulates the same lid', () => {
		// The same lid emitted in the opposite winding and rotated order. A
		// triangulation-dependent axis would turn the fixture here.
		const reversed = {
			regions: [],
			surfaces: [
				lidSurface('room-1', [
					{ ring: [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]] },
				]),
			],
			surfaceRevision: 's4',
		} as MarkGeometry;
		const forward = overheadHostFacets(geometry, {
			generationId: 'g1',
			x: 0,
			z: 0,
			aboveElevation: 0,
		});
		const backward = overheadHostFacets(reversed, {
			generationId: 'g1',
			x: 0,
			z: 0,
			aboveElevation: 0,
		});
		if (forward.kind !== 'facets' || backward.kind !== 'facets') {
			throw new Error('the host was refused');
		}
		const first = overheadMountFrame(forward.facets[0]!, [0, forward.elevation, 0]);
		const second = overheadMountFrame(backward.facets[0]!, [0, backward.elevation, 0]);
		expect(first).not.toBeNull();
		expect(second).not.toBeNull();
		if (first === null || second === null) return;
		expect(second.origin).toEqual(first.origin);
		expect(second.normal).toEqual(first.normal);
		expect(second.tangent).toEqual(first.tangent);
		expect(second.up).toEqual(first.up);
	});

	it('flattens the surface stage without inventing a datum', () => {
		const facets = mountSurfaceFacets(geometry);
		expect(facets).toHaveLength(2);
		expect(facets.map((entry) => entry.surface)).toEqual([
			'room-lid:room-1',
			'room-floor:room-1',
		]);
		expect(facets[1]!.normal).toEqual([0, 1, 0]);
	});
});

type MarkGeometry = Pick<CompiledLayoutGeometry, 'surfaces' | 'regions' | 'surfaceRevision'>;

function normalize(value: MountVec3): MountVec3 {
	const size = Math.hypot(value[0], value[1], value[2]);
	return [value[0] / size, value[1] / size, value[2] / size];
}

function dot3(a: MountVec3, b: MountVec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

it('pins the approved tolerances', () => {
	expect(MOUNT_CERTIFICATION.marginMeters).toBe(1e-6);
	expect(MOUNT_CERTIFICATION.depthMeters).toBe(0.01);
	expect(MOUNT_CERTIFICATION.normalCosine).toBeCloseTo(Math.cos((5 * Math.PI) / 180), 12);
	expect(MOUNT_CERTIFICATION.arithmeticMeters).toBe(1e-9);
	// The area guard is the metre guard squared, never a length.
	expect(MOUNT_CERTIFICATION.areaMeters2).toBe(1e-18);
});

describe('dimensionally appropriate intersections and limiting endpoints', () => {
	const frame: MountFrame = {
		basis: 'overhead',
		surface: 'room-lid:room-1',
		origin: [0, 3, 0],
		normal: [0, -1, 0],
		tangent: [1, 0, 0],
		up: [0, 0, 1],
	};

	it('splits at sliver-edge intersections with area denominator below 1e-9 m²', () => {
		// Two narrow triangles whose edges cross with |ru*sv - rv*su| ≈ 2e-11 m² (< 1e-9, > 1e-18),
		// leaving a tiny uncovered sliver inside [-0.1, 0.1] × [-0.1, 0.1].
		const leftHalf: MountFacet = {
			surface: 'room-lid:room-1',
			owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
			polygon: [
				[-0.2, 3, -0.2],
				[0, 3, -0.2],
				[0, 3, 0.2],
				[-0.2, 3, 0.2],
			],
			normal: [0, -1, 0],
		};
		const rightLower: MountFacet = {
			surface: 'room-lid:room-1',
			owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
			polygon: [
				[0, 3, -0.2],
				[0.2, 3, -0.2],
				[0.2, 3, 0],
				[0, 3, 5e-6],
			],
			normal: [0, -1, 0],
		};
		const rightUpper: MountFacet = {
			surface: 'room-lid:room-1',
			owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
			polygon: [
				[0, 3, 0],
				[0.2, 3, -5e-6],
				[0.2, 3, 0.2],
				[0, 3, 0.2],
			],
			normal: [0, -1, 0],
		};
		const verdict = certifyMountFootprint({
			frame,
			footprint: {
				outline: [
					[-0.1, -0.1],
					[0.1, -0.1],
					[0.1, 0.1],
					[-0.1, 0.1],
				],
			},
			facets: [leftHalf, rightLower, rightUpper],
		});
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') {
			expect(verdict.code).toBe('overlapping-interior');
		}
	});

	it('clears a ceiling fixture with a small canopy contact and wider hanging shade above the floor', () => {
		const lid: MountFacet = {
			surface: 'room-lid:room-1',
			owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
			polygon: [
				[-2, 3, -2],
				[2, 3, -2],
				[2, 3, 2],
				[-2, 3, 2],
			],
			normal: [0, -1, 0],
		};
		const floor: MountFacet = {
			surface: 'room-floor:room-1',
			owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
			polygon: [
				[-2, 0, -2],
				[2, 0, -2],
				[2, 0, 2],
				[-2, 0, 2],
			],
			normal: [0, 1, 0],
		};
		const contact = certifyMountFootprint({
			frame,
			footprint: {
				outline: [
					[-0.004, -0.004],
					[0.004, -0.004],
					[0.004, 0.004],
					[-0.004, 0.004],
				],
			},
			facets: [lid],
		});
		expect(contact.kind).toBe('certified');
		const clearance = certifyBodyClearance({
			body: {
				footprint: [
					[-0.28, -0.29],
					[0.29, -0.29],
					[0.29, 0.28],
					[-0.28, 0.28],
				],
				minY: 1.65,
				maxY: 3.0,
			},
			facets: [floor, lid],
			contact: {
				surface: 'room-lid:room-1',
				frame,
				footprint: {
					outline: [
						[-0.004, -0.004],
						[0.004, -0.004],
						[0.004, 0.004],
						[-0.004, 0.004],
					],
				},
			},
		});
		expect(clearance.kind).toBe('clear');
	});
});
