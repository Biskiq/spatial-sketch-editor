import { describe, expect, it } from 'vitest';
import type { OpticalScene } from '$lib/render/optics/scene';
import type { AdmittedForwardSource } from '$lib/render/g4/forward-source-admission';
import {
	buildOpaqueBlockerCache,
	certifiedExcludedCastersForSource,
} from '$lib/render/g4/caster-visibility';
import { buildExhibitionFull } from './ws5-inventory/fixtures';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;

function makeQuadOcc(
	minX: number,
	maxX: number,
	minY: number,
	maxY: number,
	z: number,
	kind: 'opaque' | 'thin-sheet' = 'opaque',
) {
	const position = new Float32Array([
		minX, minY, z,
		maxX, minY, z,
		maxX, maxY, z,
		minX, maxY, z,
	]);
	const index = new Uint32Array([0, 1, 2, 0, 2, 3]);
	return {
		bounds: { min: { x: minX, y: minY, z: z - 0.01 }, max: { x: maxX, y: maxY, z: z + 0.01 } },
		mesh: { data: { position, index } },
		record: { world: IDENTITY },
		materials: [
			kind === 'opaque'
				? { surface: { kind: 'opaque' } }
				: { surface: { kind: 'thin-sheet', transmission: [0.9, 0.9, 0.9], roughness: 0 } },
		],
	};
}

function makeBoxOcc(min: [number, number, number], max: [number, number, number]) {
	return {
		bounds: {
			min: { x: min[0], y: min[1], z: min[2] },
			max: { x: max[0], y: max[1], z: max[2] },
		},
		mesh: { data: { position: new Float32Array(0), index: new Uint32Array(0) } },
		record: { world: IDENTITY },
		materials: [{ surface: { kind: 'dielectric' } }],
	};
}

function sunSource(towards: [number, number, number], angularRadius = 0.00465): AdmittedForwardSource {
	return {
		sourceId: 'sun',
		kind: 'distant',
		cone: { kind: 'cone', direction: towards, angularRadius },
	} as unknown as AdmittedForwardSource;
}

describe('certifiedExcludedCastersForSource', () => {
	it('excludes a caster completely behind a solid opaque wall for a distant sun', () => {
		const scene = {
			occurrences: new Map<string, unknown>([
				['wall', makeQuadOcc(-5, 5, -5, 5, 2, 'opaque')],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1]),
			['caster'],
			buildOpaqueBlockerCache(scene),
		);
		expect(excluded.has('caster')).toBe(true);
	});

	it('never excludes a caster behind a wall with a cutout opening', () => {
		// Two wall pieces leaving a gap in x ∈ [-0.2, 0.2]
		const scene = {
			occurrences: new Map<string, unknown>([
				['wall-left', makeQuadOcc(-5, -0.2, -5, 5, 2, 'opaque')],
				['wall-right', makeQuadOcc(0.2, 5, -5, 5, 2, 'opaque')],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1]),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(false);
	});

	it('never excludes a caster behind a transmissive thin-sheet pane', () => {
		const scene = {
			occurrences: new Map<string, unknown>([
				['pane', makeQuadOcc(-5, 5, -5, 5, 2, 'thin-sheet')],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1]),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(false);
	});

	it('refuses exclusion when the finite sun cone expands past the wall edge', () => {
		// Wall extends to x = 0.505, caster extends to x = 0.5; at distance 10 m, sun cone (tan ≈ 0.0047) expands by ~0.047 m > 0.005 m
		const scene = {
			occurrences: new Map<string, unknown>([
				['wall', makeQuadOcc(-5, 0.505, -5, 5, 10, 'opaque')],
				['caster', makeBoxOcc([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1], 0.00465),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(false);
	});

	it('does not inflate cone margin from a nearly-parallel non-overlapping wall', () => {
		// Sun nearly along +z with tiny +x component; side wall at x=5 has huge infinite-plane intersection
		// distance (~500m), but actual vertices are within z ∈ [0, 5], so the front wall at z=2 still certifies occlusion.
		const sideWallPos = new Float32Array([
			5, -5, 0,
			5, 5, 0,
			5, 5, 5,
			5, -5, 5,
		]);
		const sideWall = {
			bounds: { min: { x: 4.99, y: -5, z: 0 }, max: { x: 5.01, y: 5, z: 5 } },
			mesh: { data: { position: sideWallPos, index: new Uint32Array([0, 1, 2, 0, 2, 3]) } },
			record: { world: IDENTITY },
			materials: [{ surface: { kind: 'opaque' } }],
		};
		const scene = {
			occurrences: new Map<string, unknown>([
				['front-wall', makeQuadOcc(-1, 1, -1, 1, 2, 'opaque')],
				['side-wall', sideWall],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0.01, 0, 0.99995], 0.00465),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(true);
	});

	it('certifies occluded exhibits on the real Exhibition World for low sun', async () => {
		const fix = await buildExhibitionFull();
		const cache = buildOpaqueBlockerCache(fix.scene);
		const exhibits = [...fix.scene.occurrences.keys()].filter((k) => k.includes('exhibit-'));
		// High-angle east sun hitting the ceiling lids above interior exhibits while reaching glass-block through pane-east
		const excluded = certifiedExcludedCastersForSource(
			fix.scene,
			sunSource([0.65, 0.72, 0.24], 0.00465047),
			exhibits,
			cache,
		);
		expect(excluded.has('["scene-entity","exhibit-brass-form",null,0]')).toBe(true);
		expect(excluded.has('["scene-entity","exhibit-glass-orb",null,0]')).toBe(true);
		expect(excluded.has('["scene-entity","exhibit-mirror-sphere",null,0]')).toBe(true);
	});

	it('never excludes a caster behind staggered multi-plane opaque panels (parallax gap)', () => {
		// Reviewer witness: near panel at z=2 covers x >= 0.006, far panel at z=10 covers x <= 0.006.
		// A solar ray (radius 0.00465047) with slope 0.002 from x=0 clears both planes.
		const scene = {
			occurrences: new Map<string, unknown>([
				['near-panel', makeQuadOcc(0.006, 5, -5, 5, 2, 'opaque')],
				['far-panel', makeQuadOcc(-5, 0.006, -5, 5, 10, 'opaque')],
				['caster', makeBoxOcc([-0.001, -0.001, -0.001], [0.001, 0.001, 0.001])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1], 0.00465047),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(false);
	});

	it('never excludes a caster behind an alpha-tested opaque material (coverage !== null)', () => {
		const alphaWall = {
			...makeQuadOcc(-5, 5, -5, 5, 2, 'opaque'),
			materials: [{ surface: { kind: 'opaque' }, coverage: { kind: 'alpha-test' }, side: 2 }],
		};
		const scene = {
			occurrences: new Map<string, unknown>([
				['alpha-wall', alphaWall],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1], 0.00465047),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(false);
	});

	it('never merges nearly coplanar panels with a small depth offset into one plane', () => {
		// Two panels offset by 5 mm in z (z=2.000 vs z=2.005) meeting at x=0: must not merge into one plane.
		const scene = {
			occurrences: new Map<string, unknown>([
				['left', makeQuadOcc(-5, 0, -5, 5, 2.0, 'opaque')],
				['right', makeQuadOcc(0, 5, -5, 5, 2.005, 'opaque')],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1], 0.00465047),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(false);
	});

	it('never excludes a caster behind a coplanar wall with a tiny uncovered sliver', () => {
		// Two coplanar panels at z=2 leaving a 0.1 mm sliver at x ∈ [0, 0.0001]
		const scene = {
			occurrences: new Map<string, unknown>([
				['left', makeQuadOcc(-5, 0, -5, 5, 2, 'opaque')],
				['right', makeQuadOcc(0.0001, 5, -5, 5, 2, 'opaque')],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, 1], 0.00465047),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(false);
	});

	it('excludes a caster beneath a one-sided opaque ceiling lid (matches forward-transport blockBackfaces: true)', () => {
		// One-sided FrontSide ceiling facing down (-Z): forward-transport.ts traces with blockBackfaces: true.
		const oneSidedLid = {
			...makeQuadOcc(-5, 5, -5, 5, -2, 'opaque'),
			materials: [{ surface: { kind: 'opaque' }, coverage: null, side: 0, blockBothSides: false }],
		};
		const scene = {
			occurrences: new Map<string, unknown>([
				['lid', oneSidedLid],
				['caster', makeBoxOcc([-0.5, -0.5, 0], [0.5, 0.5, 1])],
			]),
		} as unknown as OpticalScene;
		const excluded = certifiedExcludedCastersForSource(
			scene,
			sunSource([0, 0, -1], 0.00465047),
			['caster'],
		);
		expect(excluded.has('caster')).toBe(true);
	});
});
