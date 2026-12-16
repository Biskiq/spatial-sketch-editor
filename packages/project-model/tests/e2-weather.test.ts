import { expect, it } from 'vitest';
import {
	SCENE_UNIT_FORMAT_VERSION,
	RESOURCE_UNIT_FORMAT_VERSION,
	serializeProjectEnvelope,
	validateProjectEnvelope,
	verifyUnitContentRevisions,
	geographicSkyFrom,
	validateResourcePayload,
	validateCameraFreeScenePayload,
} from '@portfolio/project-model/units';
import {
	CRAFT_SURFACE_SPECIMENS,
	readRecipeWithHash,
	readRecipe,
	wetBsdf,
	evaluateCraftBsdf,
	craftBsdfPdf,
	sampleCraftBsdf,
	type CraftBsdf,
} from '@portfolio/project-model/materials';
import { createUnitProject } from './__fixtures__/unit-envelope';

it('preserves the stopped Observatory through canonical envelope bytes and refuses the preceding formats', async () => {
	const clouds = {
		base: 300,
		top: 700,
		coverage: 0.52,
		opticalDepth: 3,
		seed: 128,
		originX: -100,
		originZ: 57,
		phaseX: 148,
		phaseZ: 22,
		precipitation: 0.4,
	};
	const sky = geographicSkyFrom({
		clouds,
		site: { latitude: 42, longitude: -79, elevation: 20, northBearing: 0 },
		instant: { offsetMinutes: 0, utcSeconds: 1700000000 },
	});
	const fog = [
		{
			id: 'bank',
			yaw: 0.5,
			center: [1, 2, 3] as const,
			halfSize: [2, 1, 3] as const,
			density: 0.5,
			g: -0.2,
			albedo: [0.7, 0.8, 0.9] as const,
		},
	];
	const scene = {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		materials: [],
		textures: [],
		entities: [],
		fog,
		environment: { sky },
	};
	const source = await createUnitProject({ id: 'weather', name: 'Observatory', scene });
	const read = validateProjectEnvelope(JSON.parse(serializeProjectEnvelope(source)));
	if (!read.success) throw Error(JSON.stringify(read.issues));
	expect(read.envelope.units.scene.data).toEqual(scene);
	expect(await verifyUnitContentRevisions(read.envelope)).toEqual([]);
	for (const result of [
		validateCameraFreeScenePayload({ ...scene, formatVersion: SCENE_UNIT_FORMAT_VERSION - 2 }),
		validateResourcePayload({ resources: [], formatVersion: RESOURCE_UNIT_FORMAT_VERSION - 1 }),
	]) {
		expect(result.success).toBe(false);
		if (!result.success) expect(result.issues[0]?.code).toBe('unsupported_format_version');
	}
});
it('keys the wettable variant and keeps porous absorption out of the conductor', async () => {
	const dry = CRAFT_SURFACE_SPECIMENS.ceramic,
		wettable = { porous: true, uptake: 0.7 };
	const a = await readRecipeWithHash(dry),
		b = await readRecipeWithHash({ ...dry, wettable });
	if (!a.success || !b.success) throw Error('invalid wet recipe');
	expect(b.hash).not.toBe(a.hash);
	expect(b.recipe).toEqual({ ...dry, wettable });
	for (const saturation of [-0.001, 1.001, NaN])
		expect(readRecipe({ ...dry, wettable: { ...wettable, saturation } }).success).toBe(false);
	expect(readRecipe({ ...CRAFT_SURFACE_SPECIMENS.brass, wettable }).success).toBe(false);
	const metal: CraftBsdf = {
		base: [
			{
				kind: 'conductor',
				weight: 1,
				f0: [0.95, 0.6, 0.1],
				lobe: { roughness: 0.4, anisotropy: 0, swap: false },
			},
		],
	};
	const liquid = wetBsdf(metal, { ...wettable, porous: false }, 1);
	expect(liquid.base).toEqual(metal.base);
	expect(liquid.coat?.eta).toBe(1.333);
});
it('uses one area mixture for f, sampling and density', () => {
	const dry: CraftBsdf = { base: [{ kind: 'lambert', weight: 1, diffuse: [0.2, 0.4, 0.8] }] };
	const wet = { porous: true, uptake: 1 },
		film = wetBsdf(dry, wet, 1),
		mix = wetBsdf(dry, wet, 0.4);
	const wo = [0, 0, 1] as const,
		wi = [0, 0.6, 0.8] as const;
	const a = evaluateCraftBsdf(dry, wi, wo),
		b = evaluateCraftBsdf(film, wi, wo);
	// The physical-lobe decomposition sums diffuse and specular separately, so
	// the same area mixture can differ from this association by a few ULP.
	const mixture = evaluateCraftBsdf(mix, wi, wo);
	a.forEach((x, i) => {
		const expected = 0.6 * x + 0.4 * b[i]!;
		expect(Math.abs(mixture[i]! - expected)).toBeLessThanOrEqual(
			4 * Number.EPSILON * Math.max(Math.abs(mixture[i]!), Math.abs(expected)),
		);
	});
	for (const u of [0.1, 0.6, 0.9]) {
		const sample = sampleCraftBsdf(mix, wo, u, 0.31, 0.72)!;
		expect(sample.pdf).toBeCloseTo(craftBsdfPdf(mix, sample.wi, wo), 12);
		expect(sample.weight[0]).toBeCloseTo(
			(evaluateCraftBsdf(mix, sample.wi, wo)[0] * sample.wi[2]) / sample.pdf,
			12,
		);
	}
});

it('integrates wet directional reflectance with the actual sampling density', () => {
	const lobe = { roughness: 0.4, anisotropy: 0, swap: false };
	const bases: CraftBsdf[] = [
		{ base: [{ kind: 'dielectric', weight: 1, eta: 1.5, lobe, diffuse: [0.75, 0.4, 0.2] }] },
		{ base: [{ kind: 'conductor', weight: 1, lobe, f0: [0.95, 0.6, 0.1] }] },
	];
	for (const dry of bases)
		for (const amount of [0, 0.4, 1])
			for (const z of [1, 0.5, 0.1]) {
				const porous = dry === bases[0],
					b = wetBsdf(dry, { porous, uptake: 1 }, amount);
				const wo = [Math.sqrt(1 - z * z), 0, z] as const;
				const sum = [0, 0, 0];
				let mismatch = 0;
				const n = 4096;
				for (let i = 0; i < n; i++) {
					const s = sampleCraftBsdf(
						b,
						wo,
						(i + 0.5) / n,
						(i * 0.754877666 + 0.5) % 1,
						(i * 0.569840296 + 0.5) % 1,
					);
					if (!s) continue;
					const pdf = craftBsdfPdf(b, s.wi, wo),
						f = evaluateCraftBsdf(b, s.wi, wo);
					mismatch = Math.max(mismatch, Math.abs(pdf - s.pdf));
					s.weight.forEach((v, k) => {
						mismatch = Math.max(mismatch, Math.abs(v - (f[k]! * s.wi[2]) / pdf));
						sum[k] += v / n;
					});
				}
				console.log({ porous, amount, z, sum, mismatch });
				expect(mismatch).toBeLessThan(1e-9);
				expect(sum.every((x) => x > 0 && x <= 1)).toBe(true);
			}
}, 60000);

it('admits fog by its own semantic bounds, independent of any renderer grid', () => {
	const bank = (id: string, center: readonly [number, number, number], yaw = 0) => ({
		id,
		yaw,
		center,
		halfSize: [0.001, 3, 400] as const,
		density: 2,
		g: 0.9,
		albedo: [1, 1, 1] as const,
	});
	const scene = (fog: unknown) => ({
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		materials: [],
		textures: [],
		entities: [],
		fog,
	});
	// Thin, rotated and far-apart banks are each valid; adding a distant bank
	// cannot invalidate an existing one.
	const valid = [bank('a', [0, 0, 0], Math.PI / 4), bank('b', [900000, 50, -900000])];
	expect(validateCameraFreeScenePayload(scene(valid)).success).toBe(true);
	expect(
		validateCameraFreeScenePayload(
			scene(Array.from({ length: 32 }, (_, i) => bank(`f${i}`, [i * 30000, 0, 0]))),
		).success,
	).toBe(true);
	for (const fog of [
		Array.from({ length: 33 }, (_, i) => bank(`f${i}`, [i, 0, 0])),
		[bank('a', [0, 0, 0]), bank('a', [5, 0, 0])],
		[{ ...bank('a', [0, 0, 0]), halfSize: [0.0009, 1, 1] }],
		[{ ...bank('a', [0, 0, 0]), density: 100.5 }],
		[{ ...bank('a', [0, 0, 0]), g: 0.995 }],
	]) {
		const result = validateCameraFreeScenePayload(scene(fog));
		expect(result.success).toBe(false);
		if (!result.success) expect(result.issues[0]?.code).toBe('invalid_fog');
	}
});
