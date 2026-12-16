/**
 * X1 · presentation reads qualified scene-linear transport through the shared
 * read-only illumination field. These witnesses exercise the production D1
 * display (complete `directTotal`, separable bounce terms), the field sampler
 * and the presentation sampler together — never an authored-light evaluator.
 */
import { describe, expect, it } from 'vitest';
import type { Object3D } from 'three';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DiffuseLight, DiffuseSources } from '$lib/render/diffuse/types';
import { rectFromFrame } from '$lib/render/emitters/sampling';
import type { Vec3 } from '$lib/render/atmosphere/types';
import type { Site } from '$lib/render/skylight/atlas';
import { siteGrid, sitePosition, type OccupiedBounds } from '$lib/render/skylight/sampling';
import { fieldFromDisplay } from '$lib/render/illumination/display-field';
import type { IlluminationField } from '$lib/render/illumination/field';
import { sampleStyleIllumination } from '$lib/render/presentation/style/illumination';
import { styleIdentity, STYLE_PRESETS, type StyleBounceEmphasis } from '$lib/render/presentation/style/recipe';
import { card, group, lambert, sealedRoom } from '../../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../../e2e/d1-qualification/world';

const BACKDROP = () => card([100, 0, 100], [0, 1, 0], 0.1, lambert(0));

async function solveField(input: {
	readonly roots: Object3D[];
	readonly lights: readonly DiffuseLight[];
	readonly bounds: OccupiedBounds;
	readonly key: string;
	readonly budget?: number;
	readonly patch?: number;
	readonly rays?: number;
	readonly gatherRays?: number;
}): Promise<{ field: IlluminationField; samples: Map<string, ReturnType<IlluminationField['sample']>> }> {
	const world = opticalWorld(input.roots);
	await world.install();
	const grid = siteGrid(input.bounds, input.budget ?? 64);
	const origins: Vec3[] = Array.from({ length: grid.count }, (_, index) => sitePosition(grid, index));
	const sites: Site[] = origins.map((origin) => ({
		origin,
		active: true,
		depth: new Float32Array(0),
		hit: new Uint8Array(0),
	}));
	const sources: DiffuseSources = { sky: null, lights: input.lights, key: input.key };
	const engine = new DiffuseEngine({
		rays: input.rays ?? 128,
		maxRays: input.rays ?? 128,
		shadowRays: 16,
		offset: 0,
		seed: 4,
		patch: input.patch ?? 0.5,
		tolerance: 5e-3,
		maxSweeps: 512,
	});
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources,
		receivers: [],
		changes: world.take(),
		gatherRays: input.gatherRays ?? 4096,
		display: { level: 'fine', sites: origins, charts: null, sky: null, components: true },
	});
	if (result === 'cancelled') throw new Error('cancelled');
	expect(result.display?.components).toBeTruthy();
	const field = fieldFromDisplay({
		product: result.display!,
		grid,
		sites: origins,
		charts: null,
		key: sources.key,
		generation: 1,
		qualified: true,
		source: 'd1-test-display',
	});
	return { field, samples: new Map() };
}

const gridOf = (min: Vec3, max: Vec3) => ({ min, max });
const WHITE: Vec3 = [1, 1, 1];
const UP: Vec3 = [0, 1, 0];
const DOWN: Vec3 = [0, -1, 0];

describe('X1 · spotlight cone orientation', () => {
	const spot: DiffuseLight = {
		kind: 'point',
		key: 'spot',
		position: [0, 3.5, 0],
		intensity: [80, 80, 80],
		decay: 0,
		cone: { axis: DOWN, cosOuter: Math.cos(0.5), cosInner: Math.cos(0.4) },
	};

	it('lights the front receiver and leaves the rear receiver dark', async () => {
		const { field } = await solveField({
			roots: [group(BACKDROP())],
			lights: [spot],
			bounds: gridOf([-1, 0.2, -1], [1, 4.2, 1]),
			key: 'spot-front-rear',
			budget: 128,
		});
		const front = field.sample([0, 1, 0], UP);
		const rear = field.sample([0, 4, 0], DOWN);
		expect(front.direct[0]).toBeGreaterThan(1);
		expect(rear.direct[0]).toBe(0);
		expect(rear.firstDiffuse[0] + rear.higherDiffuse[0]).toBeLessThan(1e-6);
	});

	it('separates the cone boundary: inside the penumbra lit, outside dark', async () => {
		const { field } = await solveField({
			roots: [group(BACKDROP())],
			lights: [spot],
			bounds: gridOf([-2, 0, -2], [2, 4, 2]),
			key: 'spot-cone',
			budget: 128,
		});
		// Light is at y = 3.5; at y = 1 the cone outer half-angle 0.5 spans r = 2 * tan(0.5) ≈ 1.09.
		const insideNormal: Vec3 = [0.45, 0.89, 0];
		const inside = field.sample([1, 1, 0], insideNormal);
		const edge = field.sample([2, 1, 0], insideNormal);
		const farInside = field.sample([0, 1, 0], UP);
		expect(farInside.direct[0]).toBeGreaterThan(1);
		expect(inside.direct[0]).toBeGreaterThan(0);
		expect(edge.direct[0]).toBe(0);
	});
});

describe('X1 · direct emitters are never bounce orders', () => {
	const emissive: { name: string; light: DiffuseLight }[] = [
		{
			name: 'spot',
			light: {
				kind: 'point',
				key: 'spot',
				position: [0, 2.5, 0],
				intensity: [120, 120, 120],
				decay: 0,
				cone: { axis: DOWN, cosOuter: Math.cos(0.6), cosInner: Math.cos(0.45) },
			},
		},
		{
			name: 'point',
			light: { kind: 'point', key: 'point', position: [0, 2.5, 0], intensity: [40, 40, 40], decay: 1 },
		},
		{
			name: 'area',
			light: {
				kind: 'rect',
				key: 'area',
				emitter: rectFromFrame([0, 2.5, 0], [1, 0, 0], [0, 0, -1], 0.5, 0.5),
				radiance: [12, 12, 12],
				shadow: true,
			},
		},
	];

	it.each(emissive)('places $name illumination in direct with no fabricated bounce', async ({ light }) => {
		const { field } = await solveField({
			roots: [group(BACKDROP())],
			lights: [light],
			bounds: gridOf([-1, 0, -1], [1, 2, 1]),
			key: `direct-${light.kind}`,
			budget: 64,
		});
		const terms = field.sample([0, 1, 0], UP);
		expect(terms.direct[0]).toBeGreaterThan(0.1);
		expect(terms.firstDiffuse[0]).toBe(0);
		expect(terms.higherDiffuse[0]).toBe(0);
	});
});

describe('X1 · occlusion, interreflection and artistic gains', () => {
	async function roomField() {
		const room = sealedRoom([4, 2.5, 4], lambert(0.8));
		const blocker = card([2, 1.2, 2], [-1, 0, 0], 0.8, lambert(0.1));
		return solveField({
			roots: [room, blocker],
			lights: [{ kind: 'point', key: 'lamp', position: [1, 1.2, 2], intensity: [120, 110, 100], decay: 1 }],
			bounds: gridOf([0, 0, 0], [3.5, 2.4, 3.5]),
			key: 'sealed-room',
			budget: 128,
			patch: 0.5,
			rays: 256,
			gatherRays: 8192,
		});
	}

	it('separates occluded direct shadow from genuine indirect illumination', async () => {
		const { field } = await roomField();
		const normal: Vec3 = [-1, 0, 0];
		const occluded = field.sample([3, 1, 2], normal);
		const open = field.sample([3, 1, 1], normal);
		expect(open.direct[0]).toBeGreaterThan(0.5);
		expect(occluded.direct[0]).toBeLessThan(open.direct[0] * 0.1);
		expect(occluded.firstDiffuse[0]).toBeGreaterThan(0.005);
		expect(occluded.higherDiffuse[0]).toBeGreaterThan(0);
		expect(occluded.sky[0]).toBe(0);
	});

	it('applies first and higher diffuse gains exactly once on real terms', async () => {
		const { field } = await roomField();
		const normal: Vec3 = [-1, 0, 0];
		const terms = field.sample([3, 1, 2], normal);
		const bounce = STYLE_PRESETS.painterly.bounce!;
		const physical = sampleStyleIllumination(field, [3, 1, 2], normal);
		const painterly = sampleStyleIllumination(field, [3, 1, 2], normal, bounce);
		const baseRgb = terms.direct.map((v, i) => v + terms.firstDiffuse[i]! + terms.higherDiffuse[i]!) as [
			number,
			number,
			number,
		];
		const styledRgb = terms.direct.map(
			(v, i) => v + bounce.firstDiffuse * terms.firstDiffuse[i]! + bounce.higherDiffuse * terms.higherDiffuse[i]!,
		) as [number, number, number];
		const lum = (rgb: readonly [number, number, number]) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
		expect(physical.luminance).toBeCloseTo(lum(baseRgb), 6);
		expect(painterly.luminance).toBeCloseTo(lum(styledRgb), 6);
		expect(painterly.luminance).toBeGreaterThan(physical.luminance);
		const stronger: StyleBounceEmphasis = { kind: 'artistic', firstDiffuse: 2, higherDiffuse: 2 };
		const once = sampleStyleIllumination(field, [3, 1, 2], normal, stronger);
		const expectedOnce = lum(
			terms.direct.map((v, i) => v + 2 * terms.firstDiffuse[i]! + 2 * terms.higherDiffuse[i]!) as [
				number,
				number,
				number,
			],
		);
		expect(once.luminance).toBeCloseTo(expectedOnce, 6);
	});

	it('leaves the optical field and its key untouched across presentation choices', async () => {
		const { field } = await roomField();
		const normal: Vec3 = [-1, 0, 0];
		const point: Vec3 = [3, 1, 2];
		const before = field.sample(point, normal);
		const key = field.key;
		sampleStyleIllumination(field, point, normal, STYLE_PRESETS.painterly.bounce);
		sampleStyleIllumination(field, point, normal);
		const after = field.sample(point, normal);
		expect(after).toEqual(before);
		expect(field.key).toBe(key);
		expect(styleIdentity(STYLE_PRESETS.painterly)).not.toBe(styleIdentity(null));
	});

	it('returns darkness when no qualified field exists instead of inventing light', () => {
		const missing = sampleStyleIllumination(null, [0, 0, 0], WHITE, STYLE_PRESETS.painterly.bounce);
		expect(missing.luminance).toBe(0);
		expect(missing.tint).toEqual([1, 1, 1]);
	});
});
