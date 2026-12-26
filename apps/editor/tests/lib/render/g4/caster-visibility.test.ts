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
		// Low east sun (8.2h): towards (+0.85, +0.35, +0.39)
		const excluded = certifiedExcludedCastersForSource(
			fix.scene,
			sunSource([0.85, 0.35, 0.39], 0.00465),
			exhibits,
			cache,
		);
		// Brass form, glass orb, mirror panel, and mirror sphere are blocked from low east sun;
		// glass block is lit through pane-east (thin-sheet) and must NOT be excluded!
		expect(excluded.has('["scene-entity","exhibit-brass-form",null,0]')).toBe(true);
		expect(excluded.has('["scene-entity","exhibit-glass-orb",null,0]')).toBe(true);
		expect(excluded.has('["scene-entity","exhibit-mirror-sphere",null,0]')).toBe(true);
		expect(excluded.has('["scene-entity","exhibit-glass-block",null,0]')).toBe(false);
	});
});
