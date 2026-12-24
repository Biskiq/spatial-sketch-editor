/**
 * Aimed bounces: they may only move noise, never light. Each scene is measured with and without
 * the guide against the same bright panels, which the closure reports as solved light.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, MeshStandardMaterial, PlaneGeometry } from 'three';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import type { DiffuseClosure } from '$lib/render/diffuse/engine';
import { flatSheets } from '$lib/render/optics/flat-sheet';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import {
	createBroadGuide,
	type BroadGuide,
	type GuideTargets,
} from '$lib/render/transport/broad-guide';
import { gatherBounce } from '$lib/render/transport/bounce-gather';
import { tracePathSample } from '$lib/render/transport/path';
import { sampler } from '$lib/render/transport/random';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import type { SkyInput } from '$lib/render/skylight/atlas';
import { uniformSky } from '../diffuse/fixtures';
import { context, estimate, panel, world, type Part, type Vec3 } from './fixtures';

/** A square facing down, `half` from middle to edge. */
type Panel = { readonly at: Vec3; readonly half: number; readonly radiance: number };

const surface = (over: Partial<SurfaceShading> = {}): SurfaceShading => ({
	rho: [0.6, 0.6, 0.6],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
	...over,
});

async function room(
	panels: readonly Panel[],
	shading: SurfaceShading,
	others: readonly Part[] = [],
	lit: { readonly lights?: DiffuseLight[]; readonly sky?: SkyInput; readonly bright?: SurfaceShading } = {},
) {
	const plain = new MeshStandardMaterial();
	const bright = new MeshStandardMaterial();
	const { scene } = await world([
		{ geometry: new PlaneGeometry(8, 8), material: plain, at: [0, 0, 0], uuid: 'floor' },
		...panels.map((p, i) => ({
			geometry: new PlaneGeometry(2 * p.half, 2 * p.half).rotateX(Math.PI),
			material: bright,
			at: p.at,
			uuid: `panel-${i}`,
		})),
		...others,
	]);
	const paths = [...scene.occurrences.keys()];
	const panelOf = new Map(
		panels.map((_, i) => [paths.find((path) => path.includes(`panel-${i}`))!, i]),
	);
	const targetOf = (hit: OpticalHit) => panelOf.get(hit.instancePath) ?? -1;
	const targets: GuideTargets = {
		count: panels.length,
		centres: Float64Array.from(panels.flatMap((p) => [...p.at])),
		normals: Float64Array.from(panels.flatMap(() => [0, 0, -1])),
		areas: Float64Array.from(panels, (p) => 4 * p.half ** 2),
		powers: Float64Array.from(panels, (p) => 4 * p.half ** 2 * p.radiance),
		targetOf,
		point: (i, u0, u1) => {
			const { at, half } = panels[i]!;
			return [at[0] + half * (2 * u0 - 1), at[1] + half * (2 * u1 - 1), at[2]];
		},
	};
	const closure: DiffuseClosure = {
		patches: panels.length,
		radiance: (hit) => {
			const i = targetOf(hit);
			const l = i < 0 ? 0 : panels[i]!.radiance;
			return [l, l, l];
		},
	};
	return { ctx: context(scene, lit.lights ?? [], new Map([
		[plain.uuid, shading],
		[bright.uuid, lit.bright ?? surface()],
		[WALL.uuid, surface()],
	]), { closure, ...(lit.sky ? { sky: lit.sky } : {}) }), scene, targets };
}

const down = [0, 0, -1] as const;

function compare(
	{ ctx }: Awaited<ReturnType<typeof room>>,
	guide: BroadGuide,
	count = 20_000,
) {
	const eye: Vec3 = [0, 0, 1];
	const lobe = estimate({ ...ctx, guide: null }, eye, down, 8 * count, 3);
	const aimed = estimate({ ...ctx, guide }, eye, down, count, 5);
	return {
		lobe: lobe.mean[1]!,
		aimed: aimed.mean[1]!,
		z: (aimed.mean[1]! - lobe.mean[1]!) / Math.hypot(aimed.sigma[1]!, lobe.sigma[1]!),
		/** How much less one sample varies. */
		gain: (8 * lobe.sigma[1]! ** 2) / aimed.sigma[1]! ** 2,
	};
}

const small: readonly Panel[] = [
	{ at: [0.9, 0.2, 1.4], half: 0.06, radiance: 400 },
	{ at: [-0.7, -0.6, 1.8], half: 0.2, radiance: 9 },
];

const WALL = new MeshStandardMaterial();

const pane = (roughness = 0): Part => ({
	geometry: new PlaneGeometry(3, 3).rotateY(Math.PI / 2),
	material: createThinPaneMaterial({ colour: '#ffffff', roughness }).material,
	at: [0.5, 0, 1.5],
	uuid: 'pane',
});

describe('aimed bounces', () => {
	it('find the light of small bright patches without changing how much there is', async () => {
		const scene = await room(small, surface());
		const result = compare(scene, createBroadGuide(scene.targets, scene.scene));
		expect(result.lobe).toBeGreaterThan(0);
		expect(Math.abs(result.z)).toBeLessThan(4);
		expect(result.gain).toBeGreaterThan(20);
	});

	it('leave the light of a surface that also reflects as it was', async () => {
		const scene = await room(small, surface({ f0: [0.3, 0.3, 0.3], roughness: 0.55 }));
		const result = compare(scene, createBroadGuide(scene.targets, scene.scene));
		expect(Math.abs(result.z)).toBeLessThan(4);
		expect(result.gain).toBeGreaterThan(5);
	});

	it('see through a pane and see patches mirrored in it', async () => {
		// The strong patch stands behind the pane; the other is seen in front of it and in it.
		const scene = await room(small, surface(), [pane()]);
		const sheets = [...flatSheets(scene.scene)];
		expect(sheets).toHaveLength(1);
		const mirrored = compare(scene, createBroadGuide(scene.targets, scene.scene, sheets));
		const direct = compare(scene, createBroadGuide(scene.targets, scene.scene));
		expect(Math.abs(mirrored.z)).toBeLessThan(4);
		expect(Math.abs(direct.z)).toBeLessThan(4);
		expect(mirrored.gain).toBeGreaterThan(10);
	});

	it('aim at an image alone when the patch itself is hidden', async () => {
		const wall: Part = {
			geometry: new BoxGeometry(0.01, 2, 1.2),
			material: WALL,
			at: [-0.3, 0, 1.6],
			uuid: 'wall',
		};
		const scene = await room([{ at: [-0.5, 0, 0.9], half: 0.05, radiance: 900 }], surface(), [
			pane(),
			wall,
		]);
		const guide = createBroadGuide(scene.targets, scene.scene, [...flatSheets(scene.scene)]);
		expect(Math.abs(compare(scene, guide).z)).toBeLessThan(4);
	});

	it('cost noise and no light when the guide is wrong', async () => {
		const scene = await room(small, surface());
		// Told that the faint patch holds all the light.
		const powers = Float64Array.of(0, 1);
		const guide = createBroadGuide({ ...scene.targets, powers }, scene.scene);
		const result = compare(scene, guide);
		expect(Math.abs(result.z)).toBeLessThan(4);
		// Light it overlooks counts at most 1 / (1 − share) times: half the samples at double weight.
		expect(result.gain).toBeGreaterThan(0.3);
	});

	it('choose each route as often as they say', async () => {
		const scene = await room(small, surface(), [pane()]);
		const guide = createBroadGuide(scene.targets, scene.scene, [...flatSheets(scene.scene)]);
		const place = guide.at([0.1, 0.1, 0], [0, 0, 1])!;
		const count = 100_000;
		const seen = new Map<number, number>();
		for (let i = 0; i < count; i++) {
			const route = place.pick((i + 0.5) / count);
			seen.set(route, (seen.get(route) ?? 0) + 1);
		}
		expect(seen.size).toBeGreaterThan(2);
		let sum = 0;
		for (const [route, times] of seen) {
			expect(times / count).toBeCloseTo(place.chance(route), 3);
			sum += place.chance(route);
		}
		expect(sum).toBeCloseTo(1, 6);
	});

	it('depend on the place alone, not on which places came before', async () => {
		const scene = await room(small, surface());
		const [one, other] = [0, 1].map(() => createBroadGuide(scene.targets, scene.scene));
		for (let i = 0; i < 40; i++) other!.at([i / 13 - 1.5, 0.3, 0], [0, 0, 1]);
		const chances = [one, other].map((guide) => {
			const place = guide!.at([0.31, 0.12, 0], [0, 0, 1])!;
			return [place.chance(0), place.chance(1)];
		});
		expect(chances[0]).toEqual(chances[1]);
	});
});

/** The first broad bounce followed by several short rays instead of by the path itself. */
function gathered({ ctx }: Awaited<ReturnType<typeof room>>, guide: BroadGuide, count: number) {
	const traced = { ...ctx, guide };
	const [sum, square] = [[0, 0, 0], [0, 0, 0]];
	for (let i = 0; i < count; i++) {
		const path = { origin: [0, 0, 1] as Vec3, direction: down, stack: [], stratum: i, rotation: 0.3 };
		const own = tracePathSample(traced, { ...path, leaveBroad: true }, sampler(5, 0, i));
		expect(own.left).not.toBeNull();
		const rays = gatherBounce(
			{ ctx: traced, caustic: null },
			own.left!,
			{ shared: 4, caustic: 0 },
			(ray) => sampler(6, ray, i),
			i,
			0.3,
		);
		for (let c = 0; c < 3; c++) {
			const light = own.radiance[c]! + rays.ordinary.diffuse.light[c]! + rays.ordinary.specular.light[c]!;
			sum[c]! += light / count;
			square[c]! += (light * light) / count;
		}
	}
	return { mean: sum, sigma: square.map((v, c) => Math.sqrt((v - sum[c]! ** 2) / count)) };
}

describe('gathered bounces', () => {
	const lamp = panel(2.6, [3, 2, 1], 1.5, 0.4);
	const dull = surface({ f0: [0.3, 0.3, 0.3], roughness: 0.55 });
	it.each([
		['matte under sky and a lamp', surface(), [], surface()],
		['dull under sky and a lamp', dull, [], surface()],
		['dull beside a pane', dull, [pane()], surface()],
		['dull beside a frosted pane', dull, [pane(0.4)], surface()],
		['dull below patches that also reflect', dull, [], surface({ f0: [0.5, 0.4, 0.3], roughness: 0.3 })],
	] as const)('bring the light of the full paths: %s', async (_, floor, others, bright) => {
		const scene = await room(small, floor, others, { lights: [lamp], sky: uniformSky(2), bright });
		const guide = createBroadGuide(scene.targets, scene.scene, [...flatSheets(scene.scene)]);
		const full = estimate({ ...scene.ctx, guide: null }, [0, 0, 1], down, 160_000, 3);
		const rays = gathered(scene, guide, 20_000);
		for (let c = 0; c < 3; c++) {
			const z = (rays.mean[c]! - full.mean[c]!) / Math.hypot(rays.sigma[c]!, full.sigma[c]!);
			expect(Math.abs(z)).toBeLessThan(4);
			expect(rays.sigma[c]! / rays.mean[c]!).toBeLessThan(0.02);
		}
	});
});
