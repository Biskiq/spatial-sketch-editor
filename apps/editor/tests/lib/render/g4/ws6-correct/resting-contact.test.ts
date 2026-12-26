import { BoxGeometry, DoubleSide, Mesh, PlaneGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import type { DiffuseJob } from '$lib/render/diffuse/host';
import { createDiffuseHost } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { getRegisteredReceiverMeshSupport } from '$lib/render/g4/receiver-coverage';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { lambert } from '../../diffuse/fixtures';
import { opticalWorld } from '../../diffuse/world';
import { opaqueShading, PRODUCTION_OPTIONS } from '../stage-6a-fixtures';
import { buildExhibitionFull } from '../ws5-inventory/fixtures';

/** One estimate scatters by 5% (120 seeds), so a pair differs by 7%; allow 4 sigma. */
const PAIR_TOLERANCE = 0.28;

const E = 10;
const EDGE = 0.5;
const SUN = [0.2, 0.96, 0.196] as const;
const sunLength = Math.hypot(...SUN);
const sun = SUN.map((v) => v / sunLength) as [number, number, number];

/** Unpolarised dielectric reflectance, air to n = 1.5. */
function fresnel(cosine: number): number {
	const t = Math.sqrt(1 - (1 - cosine * cosine) / 2.25);
	const rs = (cosine - 1.5 * t) / (cosine + 1.5 * t);
	const rp = (1.5 * cosine - t) / (1.5 * cosine + t);
	return (rs * rs + rp * rp) / 2;
}

/**
 * Light on the open floor and on the floor under a glass block that stands on it, in watts. The
 * block's footprint is centred at (x, z).
 */
async function restingBlockFlux(x: number, z: number, faceDown = false) {
	// The names seed the paths: with new ones each run, a pair would miss its limit once in 200.
	const floorMaterial = Object.assign(lambert(0.5, DoubleSide), { uuid: 'floor-material' });
	const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
	floor.uuid = 'floor';
	floor.rotation.x = faceDown ? Math.PI / 2 : -Math.PI / 2;
	const glass = createOpticalSolidMaterial({
		transmittance: [1, 1, 1],
		distance: 1,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0,
	});
	Object.assign(glass, { uuid: 'glass' });
	const block = new Mesh(new BoxGeometry(EDGE, EDGE, EDGE), glass);
	block.uuid = 'block';
	block.position.set(x, EDGE / 2, z);
	const world = opticalWorld([floor, block]);
	await world.install();
	const host = createDiffuseHost(world.scene);
	host.installed(world.take());
	const sources: DiffuseSources = {
		sky: null,
		key: 'sun',
		lights: [{ kind: 'distant', key: 'sun', direction: sun, irradiance: [E, E, E] }],
	};
	const reflectance: DiffuseJob['reflectance'] = [[floorMaterial.uuid, { rho: [0.5, 0.5, 0.5] }]];
	const epoch = () => world.scene.epoch()!;
	const field = { options: PRODUCTION_OPTIONS, reflectance, sources };
	await host.run(1, epoch(), { ...field, receivers: [], gatherRays: 0 });
	const outcome = await produceCaustic(
		world.scene,
		host,
		2,
		epoch(),
		{
			...field,
			revision: 'resting-contact',
			shading: [
				[floorMaterial.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })],
				[glass.uuid, opaqueShading()],
			],
			budget: { replicates: 8, rootsPerReplicate: 512, cellSizeM: 0.125 },
		},
		() => false,
	);
	if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
	const { mesh, field: density } = outcome.candidate;
	const flux = { open: 0, under: 0, underArea: 0 };
	for (const cell of mesh.cells) {
		if (!cell.isLeaf) continue;
		const watts = (density.cells[cell.cellId]?.combinedValues[1] ?? 0) * cell.coveredAreaM2;
		if (cell.barrierGroup.includes('under-dielectric')) {
			flux.under += watts;
			flux.underArea += cell.coveredAreaM2;
		} else flux.open += watts;
	}
	return flux;
}

describe('WS6 receivers under a resting solid', () => {
	it('publishes, and keeps light that lands under the block off the exposed floor', async () => {
		// The two lit side faces mirror this much onto the open floor.
		const mirrored = E * EDGE * EDGE * (sun[0] * fresnel(sun[0]) + sun[2] * fresnel(sun[2]));
		// Footprint edges on cell edges: no cell is partly covered.
		const aligned = await restingBlockFlux(0.25, 0.25);
		// Footprint edges inside cells: partly covered cells surround the block.
		const offset = await restingBlockFlux(0.3, 0.2);
		expect(aligned.open).toBeGreaterThan(0.9 * mirrored);
		expect(offset.open).toBeGreaterThan(0.9 * mirrored);
		// The rectangle rule put 1.86 W here: the light under the block.
		expect(Math.abs(offset.open - aligned.open)).toBeLessThan(PAIR_TOLERANCE * aligned.open);
		// The sun entering the top and the two lit sides is guided to the floor below.
		const entering =
			E * EDGE * EDGE * sun.reduce((sum, cosine) => sum + cosine * (1 - fresnel(cosine)), 0);
		for (const { under, underArea } of [aligned, offset]) {
			expect(underArea).toBeCloseTo(EDGE * EDGE, 5);
			expect(under).toBeGreaterThan(0.9 * entering);
			expect(under).toBeLessThan(1.05 * entering);
		}
	}, 60_000);

	it('receives the same light on the back of a two-sided surface', async () => {
		const front = await restingBlockFlux(0.25, 0.25);
		const back = await restingBlockFlux(0.25, 0.25, true);
		expect(Math.abs(back.open - front.open)).toBeLessThan(PAIR_TOLERANCE * front.open);
		expect(Math.abs(back.under - front.under)).toBeLessThan(0.05 * front.under);
	}, 60_000);

	it('indexes every receiver chart of the exhibition, contact cuts included', async () => {
		const { scene } = await buildExhibitionFull();
		const geometry = buildV1ReceiverGeometry({
			scene,
			partitionGeneration: 'exhibition',
			coverageRevision: 'exhibition',
			contactRevision: 'exhibition',
			patchSizeM: 1,
			cellSizeM: 0.5,
			maxLeaves: 8192,
		});
		if (!geometry.ok) throw new Error(geometry.message);
		const support = getRegisteredReceiverMeshSupport(geometry.mesh)!;
		expect(support.diagnostics.map((entry) => entry.reason)).toEqual([]);
		expect(support.indexes.length).toBeGreaterThan(0);
	}, 60_000);
});
