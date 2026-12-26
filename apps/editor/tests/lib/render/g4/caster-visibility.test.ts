import { describe, expect, it } from 'vitest';
import type { OpticalScene } from '$lib/render/optics/scene';
import type { AdmittedForwardSource } from '$lib/render/g4/forward-source-admission';
import {
	buildOpaqueBlockerCache,
	buildOpaqueBlockerCacheSteps,
	certifiedDistantOcclusion,
	certifiedDistantOcclusionSteps,
	certifiedExcludedCastersForSource,
} from '$lib/render/g4/caster-visibility';
import type { SurfaceShading } from '$lib/render/optics/types';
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

	it('never merges nearly coplanar panels with a small depth offset (z=1.999996 vs z=2.000004)', () => {
		// Reviewer witness: adjacent panels 8e-6 m apart in z must never merge into one plane.
		const scene = {
			occurrences: new Map<string, unknown>([
				['left', makeQuadOcc(-5, 0, -5, 5, 1.999996, 'opaque')],
				['right', makeQuadOcc(0, 5, -5, 5, 2.000004, 'opaque')],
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

	it('never discards a positive-area microscopic uncovered sliver (1e-8 m gap)', () => {
		const scene = {
			occurrences: new Map<string, unknown>([
				['left', makeQuadOcc(-5, 0, -5, 5, 2, 'opaque')],
				['right', makeQuadOcc(1e-8, 5, -5, 5, 2, 'opaque')],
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

	it('preserves required screening when direct occlusion exists alongside an unoccluded reflective pane', () => {
		// Reviewer P0 witness: diffuse blocker blocks direct sun to mirror, while smooth pane reflects sun onto it.
		const pureDiffuse: SurfaceShading = {
			albedo: [0.5, 0.5, 0.5],
			f0: [0, 0, 0],
			roughness: 1,
			metalness: 0,
			labels: [],
		} as unknown as SurfaceShading;
		const shading = new Map<string, SurfaceShading>([['diffuse-mat', pureDiffuse]]);
		const blocker = {
			...makeQuadOcc(-5, 5, -5, 5, 2, 'opaque'),
			materials: [{ id: 'diffuse-mat', surface: { kind: 'opaque' }, coverage: null, side: 2 }],
		};
		const pane = makeQuadOcc(6, 8, -2, 2, 0, 'thin-sheet');
		const mirror = makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0]);
		const scene = {
			occurrences: new Map<string, unknown>([
				['blocker', blocker],
				['pane', pane],
				['mirror', mirror],
			]),
		} as unknown as OpticalScene;
		const cert = certifiedDistantOcclusion(scene, sunSource([0, 0, 1], 0.00465047), ['mirror'], {
			shading,
		});
		expect(cert.directOccluded.has('mirror')).toBe(true);
		// Because `pane` is an unoccluded redirector, `mirror` MUST remain in required strata (`unreachable` is false)!
		expect(cert.unreachable.has('mirror')).toBe(false);

		// Without the unoccluded pane (only pure-diffuse blocker), `mirror` is provably totally unreachable.
		const darkScene = {
			occurrences: new Map<string, unknown>([
				['blocker', blocker],
				['mirror', mirror],
			]),
		} as unknown as OpticalScene;
		const darkCert = certifiedDistantOcclusion(
			darkScene,
			sunSource([0, 0, 1], 0.00465047),
			['mirror'],
			{ shading },
		);
		expect(darkCert.unreachable.has('mirror')).toBe(true);
	});

	it('bounds per-step cooperative work on a 16,128-triangle curved sphere (no quadratic stall)', () => {
		// Reviewer P2 witness: 16,128 triangles with distinct normals (64 lat x 126 lon * 2 tris).
		const lat = 64;
		const lon = 126;
		const verts: number[] = [];
		const idx: number[] = [];
		for (let i = 0; i <= lat; i++) {
			const phi = (i * Math.PI) / lat;
			for (let j = 0; j <= lon; j++) {
				const theta = (j * 2 * Math.PI) / lon;
				verts.push(
					Math.sin(phi) * Math.cos(theta) * 2,
					Math.cos(phi) * 2,
					Math.sin(phi) * Math.sin(theta) * 2 + 5,
				);
			}
		}
		for (let i = 0; i < lat; i++) {
			for (let j = 0; j < lon; j++) {
				const a = i * (lon + 1) + j;
				const b = a + lon + 1;
				idx.push(a, b, a + 1, b, b + 1, a + 1);
			}
		}
		const sphere = {
			bounds: { min: { x: -2, y: -2, z: 3 }, max: { x: 2, y: 2, z: 7 } },
			mesh: { data: { position: new Float32Array(verts), index: new Uint32Array(idx) } },
			record: { world: IDENTITY },
			materials: [{ surface: { kind: 'opaque' }, coverage: null, side: 2 }],
		};
		const scene = {
			occurrences: new Map<string, unknown>([
				['sphere', sphere],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;

		let maxStepMs = 0;
		let steps = 0;
		const cacheGen = buildOpaqueBlockerCacheSteps(scene);
		let cacheRes: readonly import('$lib/render/g4/caster-visibility').OpaqueBlockerTri[] = [];
		for (;;) {
			const t0 = performance.now();
			const n = cacheGen.next();
			const dt = performance.now() - t0;
			if (dt > maxStepMs) maxStepMs = dt;
			steps++;
			if (n.done) {
				cacheRes = n.value;
				break;
			}
		}
		expect(cacheRes.length).toBeGreaterThan(15_000);

		const certGen = certifiedDistantOcclusionSteps(scene, sunSource([0, 0, 1], 0.00465047), ['caster'], {
			cachedOpaqueTris: cacheRes,
		});
		for (;;) {
			const t0 = performance.now();
			const n = certGen.next();
			const dt = performance.now() - t0;
			if (dt > maxStepMs) maxStepMs = dt;
			steps++;
			if (n.done) break;
		}
		expect(steps).toBeGreaterThan(20);
		expect(maxStepMs).toBeLessThan(20);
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

	it('preserves translation invariance for a 1 um square opening translated 100 m along X and Y', () => {
		// Reviewer P1 witness: 4 opaque panels surrounding a 1 um square opening at origin vs translated (+100, +100) via world matrix.
		const makeTranslatedQuad = (
			minX: number,
			maxX: number,
			minY: number,
			maxY: number,
			z: number,
			tx: number,
			ty: number,
		) => ({
			...makeQuadOcc(minX, maxX, minY, maxY, z, 'opaque'),
			bounds: {
				min: { x: tx + minX, y: ty + minY, z: z - 0.01 },
				max: { x: tx + maxX, y: ty + maxY, z: z + 0.01 },
			},
			record: { world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, 0, 1] as const },
		});
		const buildApertureScene = (tx: number, ty: number, closed: boolean) => {
			const h = closed ? 0 : 5e-7; // 1 um square opening when open; closed when h = 0
			const occs = new Map<string, unknown>([
				['left', makeTranslatedQuad(-5, -h, -5, 5, 2, tx, ty)],
				['right', makeTranslatedQuad(h, 5, -5, 5, 2, tx, ty)],
				['caster', makeBoxOcc([tx - 0.5, ty - 0.5, -1], [tx + 0.5, ty + 0.5, 0])],
			]);
			if (!closed) {
				occs.set('bottom', makeTranslatedQuad(-h, h, -5, -h, 2, tx, ty));
				occs.set('top', makeTranslatedQuad(-h, h, h, 5, 2, tx, ty));
			}
			return { occurrences: occs } as unknown as OpticalScene;
		};

		const atOrigin = certifiedExcludedCastersForSource(
			buildApertureScene(0, 0, false),
			sunSource([0, 0, 1], 0.00465047),
			['caster'],
		);
		const translatedOpen = certifiedExcludedCastersForSource(
			buildApertureScene(100, 100, false),
			sunSource([0, 0, 1], 0.00465047),
			['caster'],
		);
		const translatedClosed = certifiedExcludedCastersForSource(
			buildApertureScene(100, 100, true),
			sunSource([0, 0, 1], 0.00465047),
			['caster'],
		);
		expect(atOrigin.has('caster')).toBe(false);
		expect(translatedOpen.has('caster')).toBe(false);
		expect(translatedClosed.has('caster')).toBe(true);
	});

	it('bounds every uninterrupted generator step well below 32 ms on a 101,760-triangle sphere', () => {
		// Reviewer P1 watchdog witness: 160 lat x 318 lon * 2 = 101,760 triangles with distinct normals.
		const lat = 160;
		const lon = 318;
		const verts: number[] = [];
		const idx: number[] = [];
		for (let i = 0; i <= lat; i++) {
			const phi = (i * Math.PI) / lat;
			for (let j = 0; j <= lon; j++) {
				const theta = (j * 2 * Math.PI) / lon;
				verts.push(
					Math.sin(phi) * Math.cos(theta) * 2,
					Math.cos(phi) * 2,
					Math.sin(phi) * Math.sin(theta) * 2 + 5,
				);
			}
		}
		for (let i = 0; i < lat; i++) {
			for (let j = 0; j < lon; j++) {
				const a = i * (lon + 1) + j;
				const b = a + lon + 1;
				idx.push(a, b, a + 1, b, b + 1, a + 1);
			}
		}
		const sphere = {
			bounds: { min: { x: -2, y: -2, z: 3 }, max: { x: 2, y: 2, z: 7 } },
			mesh: { data: { position: new Float32Array(verts), index: new Uint32Array(idx) } },
			record: { world: IDENTITY },
			materials: [{ surface: { kind: 'opaque' }, coverage: null, side: 2 }],
		};
		const scene = {
			occurrences: new Map<string, unknown>([
				['sphere', sphere],
				['caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;

		let maxStepMs = 0;
		const cacheGen = buildOpaqueBlockerCacheSteps(scene);
		let cacheRes: readonly import('$lib/render/g4/caster-visibility').OpaqueBlockerTri[] = [];
		for (;;) {
			const t0 = performance.now();
			const n = cacheGen.next();
			const dt = performance.now() - t0;
			if (dt > maxStepMs) maxStepMs = dt;
			if (n.done) {
				cacheRes = n.value;
				break;
			}
		}
		expect(cacheRes.length).toBeGreaterThan(100_000);

		const certGen = certifiedDistantOcclusionSteps(scene, sunSource([0, 0, 1], 0.00465047), ['caster'], {
			cachedOpaqueTris: cacheRes,
		});
		for (;;) {
			const t0 = performance.now();
			const n = certGen.next();
			const dt = performance.now() - t0;
			if (dt > maxStepMs) maxStepMs = dt;
			if (n.done) break;
		}
		expect(maxStepMs).toBeLessThan(20);
	});

	it('looks up opaque redirector shading by drawableId (not only mat.id)', () => {
		// Reviewer P2 witness: production shading is keyed by drawableId, while mat.id differs.
		const pureDiffuse: SurfaceShading = {
			albedo: [0.5, 0.5, 0.5],
			f0: [0, 0, 0],
			roughness: 1,
			metalness: 0,
			labels: [],
		} as unknown as SurfaceShading;
		const glossy: SurfaceShading = {
			albedo: [0.5, 0.5, 0.5],
			f0: [0.04, 0.04, 0.04],
			roughness: 0.4,
			metalness: 0,
			labels: [],
		} as unknown as SurfaceShading;
		const diffuseShading = new Map<string, SurfaceShading>([['drawable-wall', pureDiffuse]]);
		const glossyShading = new Map<string, SurfaceShading>([['drawable-wall', glossy]]);
		const wall = {
			...makeQuadOcc(-5, 5, -5, 5, 2, 'opaque'),
			materials: [
				{
					id: 'optical-mat-uuid-different',
					drawableId: 'drawable-wall',
					surface: { kind: 'opaque' },
					coverage: null,
					side: 2,
				},
			],
		};
		const scene = {
			occurrences: new Map<string, unknown>([
				['wall', wall],
				['mirror', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0])],
			]),
		} as unknown as OpticalScene;

		const diffuseCert = certifiedDistantOcclusion(scene, sunSource([0, 0, 1], 0.00465047), ['mirror'], {
			shading: diffuseShading,
		});
		const glossyCert = certifiedDistantOcclusion(scene, sunSource([0, 0, 1], 0.00465047), ['mirror'], {
			shading: glossyShading,
		});
		expect(diffuseCert.unreachable.has('mirror')).toBe(true);
		expect(glossyCert.unreachable.has('mirror')).toBe(false);
	});

	it('bounds uninterrupted candidate-rejection work on 96 opaque slats plus an 8,192-triangle adjacent subdivided panel', () => {
		// Reviewer P1 watchdog witness: 96 coplanar opaque slats fragmenting the uncovered region,
		// followed by an adjacent 64x64 subdivided panel (8,192 triangles) on the same plane.
		const occs = new Map<string, unknown>();
		const slats = 96;
		const pitch = 1.0 / slats;
		const slatWidth = pitch * 0.5;
		for (let i = 0; i < slats; i++) {
			const x0 = -0.5 + i * pitch;
			occs.set(`slat-${i}`, makeQuadOcc(x0, x0 + slatWidth, -1, 1, 2, 'opaque'));
		}
		// Adjacent subdivided panel on the exact same plane z = 2 (64 x 64 grid = 8,192 tris) covering x ∈ [0.49, 2.5].
		const gx = 64;
		const gy = 64;
		const verts: number[] = [];
		const idx: number[] = [];
		for (let iy = 0; iy <= gy; iy++) {
			const y = -1 + (2 * iy) / gy;
			for (let ix = 0; ix <= gx; ix++) {
				const x = 0.49 + (2.01 * ix) / gx;
				verts.push(x, y, 2);
			}
		}
		for (let iy = 0; iy < gy; iy++) {
			for (let ix = 0; ix < gx; ix++) {
				const a = iy * (gx + 1) + ix;
				const b = a + gx + 1;
				idx.push(a, a + 1, b, a + 1, b + 1, b);
			}
		}
		occs.set('subdivided-panel', {
			bounds: { min: { x: 0.49, y: -1, z: 1.99 }, max: { x: 2.5, y: 1, z: 2.01 } },
			mesh: { data: { position: new Float32Array(verts), index: new Uint32Array(idx) } },
			record: { world: IDENTITY },
			materials: [{ surface: { kind: 'opaque' }, coverage: null, side: 2 }],
		});
		occs.set('caster', makeBoxOcc([-0.5, -0.5, -1], [0.5, 0.5, 0]));
		const scene = { occurrences: occs } as unknown as OpticalScene;

		let maxStepMs = 0;
		const cacheGen = buildOpaqueBlockerCacheSteps(scene);
		let cacheRes: readonly import('$lib/render/g4/caster-visibility').OpaqueBlockerTri[] = [];
		for (;;) {
			const t0 = performance.now();
			const n = cacheGen.next();
			const dt = performance.now() - t0;
			if (dt > maxStepMs) maxStepMs = dt;
			if (n.done) {
				cacheRes = n.value;
				break;
			}
		}
		expect(cacheRes.length).toBe(slats * 2 + gx * gy * 2);

		const certGen = certifiedDistantOcclusionSteps(scene, sunSource([0, 0, 1], 0.00465047), ['caster'], {
			cachedOpaqueTris: cacheRes,
		});
		let cert: import('$lib/render/g4/caster-visibility').DistantOcclusionCertificate | null = null;
		for (;;) {
			const t0 = performance.now();
			const n = certGen.next();
			const dt = performance.now() - t0;
			if (dt > maxStepMs) maxStepMs = dt;
			if (n.done) {
				cert = n.value;
				break;
			}
		}
		// Must stay non-occluded (slats leave gaps!) AND every step well below 32 ms watchdog.
		expect(cert!.directOccluded.has('caster')).toBe(false);
		expect(maxStepMs).toBeLessThan(16);
	});
});
