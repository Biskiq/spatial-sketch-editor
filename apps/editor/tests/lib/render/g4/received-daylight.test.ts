/** G4 Stage 6b WS8 · gathered daylight read at the point the eye sees. */
import { describe, expect, it } from 'vitest';
import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import {
	createDaylightMeans,
	createDaylightSampler,
	daylightIrradiance,
	type SeenPoint,
} from '$lib/render/g4/received-daylight';
import {
	gatherCell,
	gatherSheetsSteps,
	gatherStream,
	newGatherWork,
	type DistantSource,
} from '$lib/render/g4/receiver-gather';
import type { ReconstructedReceiverField } from '$lib/render/g4/receiver-reconstruction';
import { projectSpectralBundle } from '$lib/render/g4/wavelength-lanes';
import { drainSteps } from '$lib/render/optics/cooperative';

const RHO = [0.6, 0.4, 0.2] as const;
const matte: SurfaceShading = {
	rho: [...RHO],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

/** A frosted skylight over a floor, lit by the sun. */
async function skylight() {
	const part = (material: Material, size: number, y: number, id: string) => {
		Object.defineProperty(material, 'uuid', { value: `${id}-mat`, writable: true });
		const mesh = new Mesh(new PlaneGeometry(size, size), material);
		mesh.uuid = id;
		mesh.position.set(0, y, 0);
		mesh.rotation.set(-Math.PI / 2, 0, 0);
		mesh.updateMatrixWorld();
		return mesh;
	};
	const pane = createThinPaneMaterial({ colour: '#e8c0a0', roughness: 0.04 }).material;
	const parts = [
		part(pane, 1, 1.5, 'pane'),
		part(new MeshStandardMaterial({ side: FrontSide }), 2, 0, 'floor'),
	];
	const read = createOpticalCapture();
	const scene = new OpticalScene();
	let captured: Awaited<ReturnType<typeof read>> | null = null;
	const install = async (acceptance: number) => {
		const epoch = { project: 'daylight', source: 1, assets: 0, acceptance };
		captured = await read(parts, epoch, captured?.lease ?? null);
		expect(scene.install(captured.update).status).toBe('installed');
	};
	await install(1);
	const movePane = (x: number) => {
		parts[0]!.position.x = x;
		parts[0]!.updateMatrixWorld();
		return install(2);
	};
	const [sun] = admitForwardSources([
		{
			kind: 'distant',
			sourceId: 'sun',
			cone: { kind: 'cone', direction: [0.36, 0.8, 0.48], angularRadius: 0.01 },
			irradiance: [90, 80, 60],
			calibration: 'exact-normal-irradiance',
		},
	]).admitted;
	if (sun?.kind !== 'distant') throw new Error('the sun is not gathered');
	return { scene, sun, movePane };
}

const field = (source: DistantSource, gainFactor = 1) =>
	({
		cellIds: ['a', 'b'],
		sources: { sun: { gainFactor } },
		daylight: {
			sources: [
				{
					source,
					irradiance: Float64Array.of(1, 2, 3, 4, 5, 6),
					shown: Float64Array.of(0.1, 0.2, 0.3, 0.4, 0.5, 0.6),
				},
			],
		},
	}) as unknown as ReconstructedReceiverField;

const seenAt = (x: number, z: number, lambda: number | null = null): SeenPoint => ({
	hit: { position: [x, 0, z], positionError: 1e-7 } as unknown as OpticalHit,
	side: [0, 1, 0],
	frame: [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
	wo: [0, 0, 1],
	shading: matte,
	lambda,
});

/** Mean and its standard error, per channel. */
function stats(samples: readonly (readonly number[])[]) {
	return [0, 1, 2].map((c) => {
		const mean = samples.reduce((sum, s) => sum + s[c]!, 0) / samples.length;
		const spread = samples.reduce((sum, s) => sum + (s[c]! - mean) ** 2, 0);
		return { mean, variance: spread / (samples.length * (samples.length - 1)) };
	});
}

describe('points on a cell', () => {
	it('fall on each of its triangles as often as it is large, also when only some are of one size', async () => {
		const { scene, sun } = await skylight();
		const sheets = drainSteps(gatherSheetsSteps(scene));
		const areas = [0.5, 1, 1.5, 1].map((area) => area / 30);
		// Side by side: the light of the pane falls on the first two, and beside the others.
		const corners = areas.flatMap((area, i): [number, number, number][] => {
			const x = [-0.65, -0.4, 0.1, 0.35][i]!;
			return [[x, 0, -0.9], [x, 0, -0.9 + (2 * area) / 0.2], [x + 0.2, 0, -0.9]];
		});
		let total = 0;
		const cell = {
			normal: [0, 1, 0] as [number, number, number],
			corners,
			cumulativeArea: Float64Array.from(areas, (area) => (total += area)),
		};
		const arrives = (samples: number, runs: number) =>
			stats(
				Array.from({ length: runs }, (_, i) => {
					const sum = [0, 0, 0];
					gatherCell({ scene }, sheets, sun, cell, samples, gatherStream(3, i, 1, 0), newGatherWork(), (l) => {
						const rgb = projectSpectralBundle(l.payload('basis', 'radiometric-extensive'));
						for (let c = 0; c < 3; c++) sum[c]! += rgb[c]! / samples;
					});
					return sum;
				}),
			)[1]!;
		// One point at a time has no grid to place it on.
		const [one, grid] = [arrives(1, 24_000), arrives(16, 1500)];
		expect(Math.abs(grid.mean / one.mean - 1)).toBeLessThan(4 * Math.sqrt(one.variance + grid.variance) / one.mean);
		expect(Math.sqrt(one.variance + grid.variance) / one.mean).toBeLessThan(0.02);
	});
});

describe('gathered daylight at seen points', () => {
	it('averages to the mean of the cell, for whole paths and for single wavelengths', async () => {
		const { scene, sun } = await skylight();
		const sheets = drainSteps(gatherSheetsSteps(scene));
		const cell = {
			normal: [0, 1, 0] as [number, number, number],
			corners: [
				[-1, 0, 1], [1, 0, 1], [1, 0, -1],
				[-1, 0, 1], [1, 0, -1], [-1, 0, -1],
			] as [number, number, number][],
			cumulativeArea: Float64Array.of(2, 4),
		};
		const irradiance = stats(
			Array.from({ length: 6000 }, (_, i) => {
				const sum = [0, 0, 0];
				gatherCell({ scene }, sheets, sun, cell, 1, gatherStream(3, i, 1, 0), newGatherWork(), (l) => {
					const rgb = projectSpectralBundle(l.payload('basis', 'radiometric-extensive'));
					for (let c = 0; c < 3; c++) sum[c]! += rgb[c]!;
				});
				return sum;
			}),
		);
		const reader = createDaylightSampler(field(sun), scene)!;
		const read = (lambdaOf: (u: number) => number | null, count: number) =>
			stats(
				Array.from({ length: count }, (_, i) => {
					const random = gatherStream(5, i, 1, 0);
					const point = seenAt(2 * random() - 1, 2 * random() - 1, lambdaOf(random()));
					return reader.at(point, random)[0]?.radiance ?? [0, 0, 0];
				}),
			);
		for (const seen of [read(() => null, 6000), read((u) => 380 + 400 * u, 40_000)])
			for (let c = 0; c < 3; c++) {
				// A matte floor returns its spectral reflectance, so allow the sRGB product a little room.
				const expected = (irradiance[c]!.mean * RHO[c]!) / Math.PI;
				const error = Math.sqrt(
					irradiance[c]!.variance * (RHO[c]! / Math.PI) ** 2 + seen[c]!.variance,
				);
				expect(Math.abs(seen[c]!.mean - expected)).toBeLessThan(4 * error + 0.05 * expected);
			}
	}, 60_000);

	it('shows a sharp edge inside a cell', async () => {
		const { scene, sun } = await skylight();
		const reader = createDaylightSampler(field(sun), scene)!;
		// The pane ends at x = 0.5; the sun moves its edge by −1.5 · 0.36 / 0.8.
		const edge = 0.5 - (1.5 * 0.36) / 0.8;
		const lit = (x: number) =>
			stats(
				Array.from({ length: 400 }, (_, i) => {
					const seen = reader.at(seenAt(x, -(1.5 * 0.48) / 0.8), gatherStream(9, i, 1, 0));
					return seen[0]?.radiance ?? [0, 0, 0];
				}),
			)[1]!.mean;
		expect(lit(edge + 0.05)).toBeLessThan(0.02 * lit(edge - 0.05));
	});

	it('reads the sheets where they are now, not where the scene once had them', async () => {
		const { scene, sun, movePane } = await skylight();
		const lit = (x: number) => {
			const reader = createDaylightSampler(field(sun), scene)!;
			return stats(
				Array.from({ length: 200 }, (_, i) => {
					const seen = reader.at(seenAt(x, -(1.5 * 0.48) / 0.8), gatherStream(9, i, 1, 0));
					return seen[0]?.radiance ?? [0, 0, 0];
				}),
			)[1]!.mean;
		};
		const middle = -(1.5 * 0.36) / 0.8;
		const before = lit(middle);
		expect(before).toBeGreaterThan(0);
		await movePane(2);
		expect(lit(middle)).toBe(0);
		expect(lit(middle + 2)).toBeCloseTo(before, 6);
	});

	it('follows the gain of its source, in the samples and in the cell means', async () => {
		const { scene, sun } = await skylight();
		const [once, twice] = [1, 2].map((gain) => field(sun, gain));
		const point = seenAt(-0.6, -0.9);
		const sample = (f: ReconstructedReceiverField) =>
			createDaylightSampler(f, scene)!.at(point, gatherStream(1, 2, 3, 4))[0]!.radiance;
		expect(sample(once!)[0]).toBeGreaterThan(0);
		for (let c = 0; c < 3; c++) expect(sample(twice!)[c]).toBeCloseTo(2 * sample(once!)[c]!, 12);
		expect(daylightIrradiance(twice!)!('b')).toEqual([8, 10, 12]);
		expect(createDaylightMeans(twice!, () => 'a')!.at(point, Math.random)[0]!.radiance).toEqual([
			0.2, 0.4, 0.6,
		]);
		expect(createDaylightMeans(once!, () => null)!.at(point, Math.random)).toEqual([]);
	});

	it('gives no reader for a field without gathered light', async () => {
		const { scene, sun } = await skylight();
		const { daylight: _, ...plain } = field(sun);
		expect(createDaylightSampler(plain, scene)).toBeNull();
		expect(createDaylightMeans(plain, () => 'a')).toBeNull();
		expect(daylightIrradiance(plain)).toBeNull();
	});
});
