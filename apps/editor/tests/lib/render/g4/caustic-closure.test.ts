/**
 * G4 Stage 6b WS8 · the caustic light of every patch, solved once. In a closed matte room whose
 * walls all send out the same light of their own, the bounces are a geometric series: every wall
 * ends at `own / (1 - reflectance)`, whatever the shape of the room.
 */
import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial, PlaneGeometry } from 'three';
import { openCausticPatches, solveCaustic, type CausticSource } from '$lib/render/g4/caustic-closure';
import { traceEyePathSample } from '$lib/render/g4/eye-transport';
import type { CausticQProvider } from '$lib/render/g4/q-receiver';
import type { DaylightReader } from '$lib/render/g4/received-daylight';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import type { GuideTargets } from '$lib/render/transport/broad-guide';
import { sampler } from '$lib/render/transport/random';
import type { TraceContext } from '$lib/render/transport/context';
import { context, world, type Vec3 } from '../transport/fixtures';

const RHO = [0.6, 0.4, 0.2] as const;
const OWN = [3, 2, 1] as const;
const matte: SurfaceShading = {
	rho: [...RHO],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

const plane = (half: number, normal: Vec3) => {
	const geometry = new PlaneGeometry(2 * half, 2 * half);
	const [x, y, z] = normal;
	if (y !== 0) geometry.rotateX((-y * Math.PI) / 2);
	else if (x !== 0) geometry.rotateY((x * Math.PI) / 2);
	else if (z < 0) geometry.rotateX(Math.PI);
	return geometry;
};

const SPLIT = 6;
const SIDES: readonly Vec3[] = [
	[1, 0, 0],
	[-1, 0, 0],
	[0, 1, 0],
	[0, -1, 0],
	[0, 0, 1],
	[0, 0, -1],
];
const freeAxes = (normal: Vec3) => [0, 1, 2].filter((axis) => normal[axis] === 0);

/**
 * A cube with `SPLIT` x `SPLIT` patches a side, and a slab just above its floor, which hides part
 * of the floor from every path.
 */
async function room(surface: SurfaceShading = matte) {
	const material = new MeshStandardMaterial();
	const slab = { normal: [0, 1, 0] as Vec3, half: 0.6, at: [0.1, -0.99, 0.1] as Vec3 };
	const { scene } = await world([
		...SIDES.map((normal, i) => ({
			geometry: plane(1, normal),
			material,
			at: normal.map((n) => 0 - n) as unknown as Vec3,
			uuid: `side-${i}`,
		})),
		{ geometry: plane(slab.half, slab.normal), material, at: slab.at, uuid: 'slab' },
	]);
	const patches = [
		...SIDES.flatMap((normal) =>
			Array.from({ length: SPLIT ** 2 }, (_, k) => {
				const at = normal.map((n) => 0 - n);
				const [a, b] = freeAxes(normal);
				at[a!] = (2 * (k % SPLIT) + 1) / SPLIT - 1;
				at[b!] = (2 * Math.floor(k / SPLIT) + 1) / SPLIT - 1;
				return { normal, half: 1 / SPLIT, at: at as unknown as Vec3 };
			}),
		),
		slab,
	];
	const paths = [...scene.occurrences.keys()];
	const sideOf = new Map(SIDES.map((_, i) => [paths.find((p) => p.includes(`side-${i}`))!, i]));
	const targetOf = (hit: OpticalHit) => {
		const side = sideOf.get(hit.instancePath);
		if (side === undefined) return patches.length - 1;
		const [u, v] = freeAxes(SIDES[side]!).map((axis) =>
			Math.min(SPLIT - 1, Math.max(0, Math.floor(((hit.position[axis]! + 1) / 2) * SPLIT))),
		);
		return side * SPLIT ** 2 + v! * SPLIT + u!;
	};
	const targets: GuideTargets = {
		count: patches.length,
		centres: Float64Array.from(patches.flatMap(({ at }) => [...at])),
		normals: Float64Array.from(patches.flatMap(({ normal }) => [...normal])),
		areas: Float64Array.from(patches, ({ half }) => 4 * half * half),
		powers: new Float64Array(patches.length),
		targetOf,
		point: (i, u0, u1) => {
			const { at, half, normal } = patches[i]!;
			const [a, b] = freeAxes(normal);
			const point: [number, number, number] = [...at];
			point[a!] = at[a!]! + half * (2 * u0 - 1);
			point[b!] = at[b!]! + half * (2 * u1 - 1);
			return point;
		},
	};
	const shading = new Map(
		[...scene.occurrences.values()].flatMap(({ materials }) =>
			materials.flatMap((m) => (m?.drawableId ? [[m.drawableId, surface] as const] : [])),
		),
	);
	return { ctx: context(scene, [], shading), targets };
}

/** Mean exitance of the patches that anything can see, over the exact answer. */
function level(exitance: Float64Array): number[] {
	return OWN.map((own, c) => {
		let sum = 0;
		let seen = 0;
		for (let i = 0; i < exitance.length / 3; i++) {
			if (exitance[i * 3 + c] === 0) continue;
			sum += exitance[i * 3 + c]!;
			seen++;
		}
		return sum / seen / (own / (1 - RHO[c]!));
	});
}

/** Every point of every wall holds the same light, part of it gathered daylight. */
const glow = (daylight: number): CausticQProvider =>
	({
		isAvailable: () => true,
		query: () => ({
			ok: true,
			radiance: OWN.map((e) => e / Math.PI),
			localExitance: OWN,
			daylightExitance: OWN.map((e) => daylight * e),
			// The solve must not add D1's answer to its own.
			bounceExitance: [50, 50, 50],
			totalExitance: OWN,
			patchKey: 'wall',
			patchIndex: 0,
			cellId: 'cell',
			chartKey: 'chart',
			chartPoint: [0, 0],
			labels: [],
			qualified: true,
		}),
	}) as unknown as CausticQProvider;

const reader = (share: number): DaylightReader => ({
	at: () => [
		{
			sourceId: 'sun',
			radiance: OWN.map((e) => (share * e) / Math.PI) as [number, number, number],
		},
	],
});

async function solve(
	ctx: TraceContext,
	source: CausticSource,
	targets: GuideTargets,
	means: DaylightReader | null = null,
) {
	const solved = await solveCaustic({
		patches: openCausticPatches(ctx, source, targets, means),
		targets,
		scene: ctx.scene,
		due: () => false,
		pause: async () => true,
	});
	return solved!;
}

describe('the caustic light of every patch, solved once', () => {
	it('sums all bounces of a closed room, with part of a wall hidden', async () => {
		const { ctx, targets } = await room();
		const solved = await solve(ctx, { qProvider: glow(0) }, targets);
		for (const ratio of level(solved.exitance)) expect(Math.abs(ratio - 1)).toBeLessThan(0.03);
	});

	it('counts gathered daylight once, wherever it is read', async () => {
		const { ctx, targets } = await room();
		const daylight = reader(0.5);
		const whole = { qProvider: glow(0.5), daylight };
		for (const means of [null, reader(0.5)]) {
			const solved = await solve(ctx, whole, targets, means);
			for (const ratio of level(solved.exitance)) expect(Math.abs(ratio - 1)).toBeLessThan(0.03);
		}
		const dark = await solve(
			ctx,
			{ qProvider: glow(0.5), daylight: { at: () => [] } },
			targets,
		);
		for (const ratio of level(dark.exitance)) expect(Math.abs(ratio - 0.5)).toBeLessThan(0.015);
	});

	it('is read once where cloth also has a sheen', async () => {
		const cloth: SurfaceShading = {
			...matte,
			rho: [0.5, 0.5, 0.5],
			sheen: [0.6, 0.6, 0.6],
			sheenRoughness: 0.4,
		};
		const { ctx } = await room(cloth);
		let reads = 0;
		const closure = { radiance: () => (reads++, [1, 1, 1] as [number, number, number]) };
		for (let k = 0; k < 256; k++) {
			reads = 0;
			traceEyePathSample({
				ctx,
				qProvider: glow(0),
				origin: [0, 0, 0],
				direction: [0.6, 0.48, 0.64],
				sampler: sampler(3, 0, k),
				pixelOwner: 'eye',
				stratum: k,
				rotation: 0,
				stack: [],
				closure,
			});
			// What the cloth sends out holds the reflection by its sheen already.
			expect(reads).toBeLessThanOrEqual(1);
		}
	});

	it('does not count a surface that no receiver can hold as answered', async () => {
		const unknown: SurfaceShading = { ...matte, metalness: 1 };
		const { ctx } = await room(unknown);
		const seen = traceEyePathSample({
			ctx,
			qProvider: glow(0),
			origin: [0, 0, 0],
			direction: [0.6, 0.48, 0.64],
			sampler: sampler(3, 0, 1),
			pixelOwner: 'eye',
			stratum: 0,
			rotation: 0,
			stack: [],
		});
		expect(seen.labels).toContain('missing-response:unsupported-response-family');
		expect(seen.qualified).toBe(false);
	});

	it('gives an eye path the light of the whole series', async () => {
		const { ctx, targets } = await room();
		const source = { qProvider: glow(0) };
		const { closure } = await solve(ctx, source, targets);
		const sum = [0, 0, 0];
		const paths = 2048;
		for (let k = 0; k < paths; k++) {
			const seen = traceEyePathSample({
				...source,
				ctx,
				origin: [0, 0, 0],
				direction: [0.6, 0.48, 0.64],
				sampler: sampler(3, 0, k),
				pixelOwner: 'eye',
				stratum: k,
				rotation: 0,
				stack: [],
				closure,
			});
			for (let c = 0; c < 3; c++) sum[c]! += seen.radiance[c]! / paths;
		}
		for (let c = 0; c < 3; c++)
			expect(Math.abs((sum[c]! * Math.PI * (1 - RHO[c]!)) / OWN[c]! - 1)).toBeLessThan(0.03);
	});
});
