/** G4 Stage 6b WS8 · gathered light does not depend on who computes its blocks. */
import { describe, expect, it } from 'vitest';
import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import { createGatheredLight, type GatherHelper } from '$lib/render/g4/gathered-light';
import type { GatherBlock, GatherRequest } from '$lib/render/g4/gather-block';
import type { GatheredDeposit } from '$lib/render/g4/production-u-store';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { createTileHelpers, type TileWorkerLike } from '$lib/render/transport/tile-helpers';
import { serveTiles, type TileMessage, type TilePort } from '$lib/render/transport/tile-worker';

/** Cells along each side of the floor. */
const N = 24;
const gloss: SurfaceShading = {
	rho: [0.6, 0.4, 0.2],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.6,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

/** A glossy floor and wall under a frosted skylight, with the sun and a sky above it. */
async function room() {
	const part = (material: Material, size: number, at: [number, number, number], tilt: number) => {
		const mesh = new Mesh(new PlaneGeometry(size, size), material);
		mesh.position.set(...at);
		mesh.rotation.set(tilt, 0, 0);
		mesh.receiveShadow = true;
		mesh.updateMatrixWorld();
		return mesh;
	};
	const pane = createThinPaneMaterial({ colour: '#e8c0a0', roughness: 0.04 }).material;
	const floor = new MeshStandardMaterial({ side: FrontSide });
	const captured = await createOpticalCapture()(
		[
			part(pane, 1, [0, 1.5, 0], -Math.PI / 2),
			part(floor, 2, [0, 0, 0], -Math.PI / 2),
			part(floor, 2, [0, 1, -1], 0),
		],
		{ project: 'gathered', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	expect(scene.install(captured.update).status).toBe('installed');
	const { admitted } = admitForwardSources([
		{
			kind: 'distant',
			sourceId: 'sun',
			cone: { kind: 'cone', direction: [0.36, 0.8, 0.48], angularRadius: 0.01 },
			irradiance: [90, 80, 60],
			calibration: 'exact-normal-irradiance',
		},
		{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [3, 4, 5] } },
	]);
	const materials = [...scene.occurrences.values()].flatMap((o) => o.materials);
	const matte = materials.find((m) => m?.surface.kind === 'opaque')!.id;
	const cells = Array.from({ length: N * N }, (_, k) => {
		const [i, j] = [k % N, Math.floor(k / N)];
		const at = (a: number, b: number): [number, number] => [(a * 2) / N - 1, (b * 2) / N - 1];
		return {
			cellId: `c${String(k).padStart(4, '0')}`,
			isLeaf: true,
			polygon: [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)],
			chartAreaScaleM2: 1,
			coveredAreaM2: (2 / N) ** 2,
		};
	});
	return {
		ctx: { scene },
		mesh: { cells } as unknown as ReceiverMesh,
		bindings: [
			{
				patchKey: 'floor',
				material: matte,
				frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 0, -1], normal: [0, 1, 0] },
			},
		] as unknown as V1PatchChartBinding[],
		leafPatchKeys: Object.fromEntries(cells.map((cell) => [cell.cellId, 'floor'])),
		sheets: drainSteps(gatherSheetsSteps(scene)),
		sources: admitted.filter(isGatheredSource),
		seed: 5,
		shadingByMaterialId: new Map([[matte, gloss]]),
		reflected: { sourceIds: new Set(['sun']), shading: new Map([[floor.uuid, gloss]]) },
	};
}
type Room = Awaited<ReturnType<typeof room>>;

async function gather(input: Room, helpers?: () => readonly GatherHelper[]) {
	const samples: GatheredDeposit[] = [];
	const light = createGatheredLight({
		...input,
		onSample: (deposit) => samples.push(deposit),
		...(helpers ? { helpers } : {}),
	});
	light.ask(8, 2);
	const steps = light.finishSteps();
	for (let step = steps.next(); !step.done; step = steps.next())
		await new Promise((resolve) => setTimeout(resolve));
	return { fields: light.sourceIds.map((id) => light.read(id)), samples, work: light.work };
}

describe('gathered light', () => {
	it('is the same whoever computes its blocks', async () => {
		const input = await room();
		const alone = await gather(input);
		expect(alone.fields.map((field) => field?.samplesPerCell)).toEqual([16, 16]);
		for (const field of alone.fields) expect(Math.max(...field!.density)).toBeGreaterThan(0);
		expect(new Set(alone.samples.map((s) => s.sourceId))).toEqual(new Set(['sun', 'sky']));

		// Real workers' code, answering late and out of order; the second one leaves half-way.
		let asked = 0;
		const spawn = (): TileWorkerLike => {
			const port: TilePort = {
				onmessage: null,
				postMessage: (data) => setTimeout(() => worker.onmessage?.({ data }), asked % 3),
			};
			const worker: TileWorkerLike = {
				onmessage: null,
				onerror: null,
				terminate: () => (port.onmessage = null),
				postMessage: (data: TileMessage) => {
					if (data.kind === 'gather-block') asked++;
					port.onmessage?.({ data: structuredClone(data) });
				},
			};
			serveTiles(port);
			return worker;
		};
		const capacity = createOpticalCapacity();
		const pool = createTileHelpers({ spawn, capacity });
		const setup = createGatheredLight(input).setup;
		const task = pool.beginGather(input.ctx.scene, setup, () => {});
		while (task.ready().length < 2) await new Promise((resolve) => setTimeout(resolve));
		expect(capacity.stats().used.cpu).toBeGreaterThan(0);
		let leaving = 6;
		const helped = await gather(input, () => {
			const [first, second] = task.ready();
			if (!first || !second) return first ? [first] : [];
			return [
				first,
				{
					get room() {
						return second.room;
					},
					gather: (request: GatherRequest): Promise<GatherBlock | null> =>
						leaving-- > 0 ? second.gather(request) : Promise.resolve(null),
				},
			];
		});
		expect(asked).toBeGreaterThan(6);
		expect(helped.fields).toEqual(alone.fields);
		expect(helped.samples).toEqual(alone.samples);
		task.end();
		pool.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});
});
